import { NextResponse, type NextRequest } from "next/server";
import { loadAccountByTokenChecked } from "@/lib/channels/accounts";
import { ingest } from "@/lib/channels/ingest";
import { verifyBridgeSignature } from "@/lib/channels/wa-bridge";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
// the AI agent answers in the background (after the response) and may wait for a busy provider
export const maxDuration = 120;

interface BridgeEvent {
  /** wave 21: when the phone sent it (seconds) */
  ts?: number | null;
  type: "message" | "status" | "owner_message";
  // owner_message (wave 12): the owner typed it himself on his phone
  to?: string;
  // message
  id?: string;
  from?: string; // digits (international, no +)
  name?: string | null;
  text?: string;
  isGroup?: boolean;
  /** the customer is known only by WhatsApp's private id (LID) — `from` is that id, not a phone number */
  lid?: boolean;
  media?: { type: string; name?: string; data?: string; mime?: string } | null;
  // status
  status?: "qr" | "connected" | "logged_out";
  phone?: string | null;
}

/** POST /api/channels/whatsapp_qr/{token} — signed callbacks from the WhatsApp QR bridge service. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[a-f0-9]{48}$/.test(token)) return NextResponse.json({ ok: false }, { status: 404 });
  const raw = await request.text();
  if (!verifyBridgeSignature(raw, request.headers.get("x-scc-timestamp"), request.headers.get("x-scc-signature"))) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  // a database hiccup answers 503 (the bridge keeps the message and retries); only a truly unknown token answers 404
  const loaded = await loadAccountByTokenChecked("whatsapp_qr", token);
  if (loaded.failed) return NextResponse.json({ ok: false, error: "temporary" }, { status: 503 });
  const acc = loaded.account;
  if (!acc) return NextResponse.json({ ok: false }, { status: 404 });
  let ev: BridgeEvent;
  try {
    ev = JSON.parse(raw || "{}") as BridgeEvent;
  } catch {
    return NextResponse.json({ ok: false, error: "bad_json" }, { status: 400 });
  }
  // reliability upgrade: a failure that is only temporary (the database hiccuped, a migration is running) answers 503, so the
  // bridge keeps the customer's message and delivers it again — before, the route said "ok" and the message was lost for good
  // (the customer was never answered). A permanent refusal (unknown account, invalid chat) still answers ok.
  const temporary = (error: { message?: string } | null | undefined) => Boolean(error) && !/not_found|invalid_|disabled|22023|P0002/i.test(error?.message ?? "");

  if (ev.type === "status") {
    const admin = createAdminClient();
    const connected = ev.status === "connected";
    await admin
      .from("channel_accounts")
      .update({
        status: ev.status === "logged_out" ? "error" : "active",
        last_error: ev.status === "logged_out" ? "logged_out" : null,
        name: connected && ev.phone ? `+${ev.phone}` : acc.config.phone ? `+${acc.config.phone}` : "WhatsApp",
        config: { ...acc.config, state: ev.status ?? "unknown", ...(connected ? { phone: ev.phone ?? "", display_name: ev.name ?? "" } : {}) },
        updated_at: new Date().toISOString(),
      })
      .eq("id", acc.id);
    // the owner just linked WhatsApp: the business's agent must answer here like on every other channel
    // (an agent that was ticked only for the official WhatsApp used to stay silent on a QR / phone-code connection)
    if (connected) {
      const { ensureAgentOnChannel } = await import("@/lib/ai/agent-channel");
      await ensureAgentOnChannel(acc.organization_id, "whatsapp_qr");
    }
    return NextResponse.json({ ok: true });
  }

  // wave 12: the owner answered himself from the phone → recorded, the agent steps back
  if (ev.type === "owner_message" && ev.to && /^\d{6,20}$/.test(ev.to)) {
    // wave 21: an automatic greeting / away message or an echo of the agent's reply never stops the agent
    const { ingestOwnerMessageSmart } = await import("@/lib/channels/owner");
    const ownerOut = await ingestOwnerMessageSmart({ kind: "whatsapp_qr", token, chat: ev.to, text: ev.text ?? "", messageId: ev.id ?? null, sentAtSec: typeof ev.ts === "number" ? ev.ts : null, media: ev.media ? (({ data: _d, ...rest }) => (void _d, rest))(ev.media as { data?: string; type: string }) : null });
    if (temporary(ownerOut?.error as { message?: string } | null)) return NextResponse.json({ ok: false, error: "temporary" }, { status: 503 });
    return NextResponse.json({ ok: true });
  }

  // 5 digits are allowed here as well: a WhatsApp private id (LID) can be that short, and it used to be dropped silently
  if (ev.type === "message" && ev.from && /^\d{5,20}$/.test(ev.from)) {
    const stored = await ingest({
      kind: "whatsapp_qr",
      token,
      chatId: ev.from,
      senderName: ev.name ?? null,
      // a LID is not a phone number — never store it as one
      phone: ev.lid ? null : `+${ev.from}`,
      text: (ev.text ?? "").slice(0, 8000),
      externalMessageId: ev.id ?? null,
      media: ev.media ?? null,
      chatType: ev.isGroup ? "group" : "private",
    });
    if (temporary(stored?.error as { message?: string } | null)) return NextResponse.json({ ok: false, error: "temporary" }, { status: 503 });
  }
  return NextResponse.json({ ok: true });
}
