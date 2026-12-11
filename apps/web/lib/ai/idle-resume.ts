import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { isClosingAck, shouldResumeAfterIdle } from "./idle-resume-core";

/**
 * Takes a conversation back for the agent when the person who had it has been silent for a long time and the customer wrote
 * again (see idle-resume-core). Returns true when the conversation is now in "auto" mode. Never throws.
 */
export async function resumeAfterIdle(input: {
  conversationId: string;
  organizationId: string;
  note: string | null | undefined;
  ownerTakeoverAt?: string | null;
  handoffAt?: string | null;
  lastHumanAt?: string | null;
  profileHours?: number | null;
}): Promise<boolean> {
  try {
    if (!shouldResumeAfterIdle({ ...input, envHours: process.env.AI_IDLE_RESUME_HOURS ?? null, now: Date.now() })) return false;
    const admin = createAdminClient();
    // the customer only said "thanks" / "ok" / 👍 → the conversation ended; the agent does not come back for that
    const { data: lastIn } = await admin.from("messages").select("body").eq("conversation_id", input.conversationId).eq("direction", "in").order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (isClosingAck((lastIn as { body?: string | null } | null)?.body)) return false;
    const { data } = await admin
      .from("conversations")
      .update({ ai_mode: "auto", handoff_at: null, owner_takeover_at: null, ai_note: "resumed_idle", ai_note_at: new Date().toISOString() })
      .eq("id", input.conversationId)
      .eq("ai_mode", "human")
      .select("id");
    if (!data?.length) return false;
    await admin
      .rpc("emit_event", { p_org: input.organizationId, p_type: "ai.resumed", p_entity_type: "conversation", p_entity_id: input.conversationId, p_payload: { conversation_id: input.conversationId, reason: "idle" } })
      .then(() => undefined, () => undefined);
    return true;
  } catch (e) {
    console.error("idle resume failed", (e as Error).message);
    return false;
  }
}
