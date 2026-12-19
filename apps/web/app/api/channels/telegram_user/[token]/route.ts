import { NextResponse, type NextRequest } from "next/server";
import { loadAccountByTokenChecked } from "@/lib/channels/accounts";
import { ingest } from "@/lib/channels/ingest";
import { verifyBridgeSignature } from "@/lib/channels/wa-bridge";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
// the AI agent answers in the background (after the response) and may wait for a busy provider
export const maxDuration = 120;

interface TgUserEvent {
  /** wave 21: when the phone sent it (seconds) */
  ts?: number | null;
  type: "message" | "status" | "owner_message";
  // owner_message (wave 12): the owner wrote it himself from his Telegram app
  to?: string;
  id?: string;
  from?: string; // Telegram user id
  name?: string | null;
  phone?: string | null;
  username?: string | null;
  text?: string;
  media?: { type: string; data?: string; mime?: string } | null;
  status?: "connected" | "logged_out";
}

/** POST /api/channels/telegram_user/{token} — signed callbacks for a personal Telegram account (bridge). */
export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[a-f0-9]{48}$/.test(token)) return NextResponse.json({ ok: false }, { status: 404 });
  const raw = await request.text();
  if (!verifyBridgeSignature(raw, request.headers.get("x-scc-timestamp"), request.headers.get("x-scc-signature"))) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  // a database hiccup answers 503 (the bridge keeps the message and retries); only a truly unknown token answers 404
  const loaded = await loadAccountByTokenChecked("telegram_user", token);
  if (loaded.failed) return NextResponse.json({ ok: false, error: "temporary" }, { status: 503 });
  const acc = loaded.account;
  if (!acc) return NextResponse.json({ ok: false }, { status: 404 });
  const ev = JSON.parse(raw || "{}") as TgUserEvent;

  if (ev.type === "status") {
    const connected = ev.status === "connected";
    await createAdminClient()
      .from("channel_accounts")
      .update({
        status: ev.status === "logged_out" ? "error" : "active",
        last_error: ev.status === "logged_out" ? "logged_out" : null,
        name: connected ? (ev.username ? `@${ev.username}` : ev.name || (ev.phone ? `+${ev.phone}` : "Telegram")) : acc.config.username ? `@${acc.config.username}` : "Telegram",
        config: { ...acc.config, state: ev.status ?? "unknown", ...(connected ? { phone: ev.phone ?? "", display_name: ev.name ?? "", username: ev.username ?? "" } : {}) },
        updated_at: new Date().toISOString(),
      })
      .eq("id", acc.id);
    return NextResponse.json({ ok: true });
  }

  // wave 12: the owner answered himself → recorded, the agent steps back in that chat
  if (ev.type === "owner_message" && ev.to && /^\d{3,20}$/.test(ev.to)) {
    // wave 21: an automatic greeting / away message or an echo of the agent's reply never stops the agent
    const { ingestOwnerMessageSmart } = await import("@/lib/channels/owner");
    await ingestOwnerMessageSmart({ kind: "telegram_user", token, chat: ev.to, text: ev.text ?? "", messageId: ev.id ?? null, sentAtSec: typeof ev.ts === "number" ? ev.ts : null, media: ev.media ? (({ data: _d, ...rest }) => (void _d, rest))(ev.media as { data?: string; type: string }) : null });
    return NextResponse.json({ ok: true });
  }

  if (ev.type === "message" && ev.from && /^\d{3,20}$/.test(ev.from)) {
    await ingest({
      kind: "telegram_user",
      token,
      chatId: ev.from,
      senderName: ev.name ?? (ev.username ? `@${ev.username}` : null),
      phone: ev.phone ? `+${ev.phone.replace(/^\+/, "")}` : null,
      text: (ev.text ?? "").slice(0, 8000),
      externalMessageId: ev.id ?? null,
      media: ev.media ?? null,
      chatType: "private",
    });
  }
  return NextResponse.json({ ok: true });
}
