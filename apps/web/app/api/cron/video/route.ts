import { NextResponse, type NextRequest } from "next/server";
import { cronRoute } from "@/lib/ops/job-runs";
import { timingSafeEqual } from "node:crypto";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from((request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, ""));
  const expected = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * GET|POST /api/cron/video — round 3: YouTube / TikTok comments of every connected business into the comments board
 * (spam held, agent drafts, optional auto-reply). Each business is synced at most every 8 minutes. Bearer CRON_SECRET.
 * Publishing of scheduled videos is done by /api/cron/social (the same pipeline as every other post).
 */
async function handle(request: NextRequest) {
  if (!authorized(request)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return NextResponse.json({ ok: false, reason: "service_role_missing" }, { status: 503 });
  const { createAdminClient } = await import("@/lib/supabase/admin");
  const { data: allowed } = await createAdminClient().rpc("public_rate_limit", { p_bucket: "video:cron", p_limit: 1, p_window_seconds: 45 });
  if (allowed === false) return NextResponse.json({ ok: true, throttled: true });
  const { syncVideoComments } = await import("@/lib/social/video-comments");
  const result = await syncVideoComments(45_000).catch((e) => ({ error: (e as Error).message }));
  return NextResponse.json({ ok: true, video: result }, { headers: { "Cache-Control": "no-store" } });
}

const recorded = cronRoute("video", handle);
export const GET = recorded;
export const POST = recorded;
