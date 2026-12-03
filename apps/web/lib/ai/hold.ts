import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendToConversation } from "@/lib/channels/send-message";
import { formatForChannel, type AutopilotChannel } from "./autopilot-core";
import { holdDecision, holdMessage, humanAnsweredSinceLastCustomer, type OutRow } from "./hold-core";

/** true when a person (team member, owner on his phone, an unmarked echo from another device) answered after the customer's last message */
export async function humanAnsweredNow(conversationId: string): Promise<boolean> {
  try {
    const { data } = await createAdminClient()
      .from("messages")
      .select("direction, status, sent_by, ai_agent_id, created_at, meta")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false })
      .limit(12);
    return humanAnsweredSinceLastCustomer((data ?? []) as OutRow[]);
  } catch {
    return false;
  }
}

/** the conversation is with a person right now (ai_mode is not "auto") */
export async function conversationAiMode(conversationId: string): Promise<string | null> {
  try {
    const { data } = await createAdminClient().from("conversations").select("ai_mode").eq("id", conversationId).maybeSingle();
    return ((data as { ai_mode?: string | null } | null)?.ai_mode as string | null) ?? null;
  } catch {
    return null;
  }
}

export interface HoldOutcome {
  sent: boolean;
  text?: string;
  /** why nothing was sent (a person answered, a hold went out recently, the customer only said thanks…) */
  skipped?: string;
}

/**
 * The single place that may send the "I'm on it" line. It looks at the real state first: a person answered → silence (the
 * person owns it); a hold already went out in the last 15 minutes → silence; the customer only said "thanks" → silence.
 */
export async function sendHoldIfNeeded(input: { orgId: string; conversationId: string; agentId: string; locale: string; channel: string; customerText: string | null | undefined }): Promise<HoldOutcome> {
  const admin = createAdminClient();
  const [humanAnswered, aiMode, { data: recent }] = await Promise.all([
    humanAnsweredNow(input.conversationId),
    conversationAiMode(input.conversationId),
    admin
      .from("messages")
      .select("id")
      .eq("conversation_id", input.conversationId)
      .eq("direction", "out")
      .eq("meta->>fallback", "true")
      .gt("created_at", new Date(Date.now() - 15 * 60_000).toISOString())
      .limit(1)
      .maybeSingle(),
  ]);
  const verdict = holdDecision({ humanAnswered, aiMode, recentHold: Boolean(recent), customerText: input.customerText });
  if (!verdict.send) return { sent: false, skipped: verdict.reason };
  const text = formatForChannel(holdMessage(input.locale), input.channel as AutopilotChannel);
  await sendToConversation(input.orgId, input.conversationId, text, undefined, { aiAgentId: input.agentId, meta: { fallback: true } });
  return { sent: true, text };
}
