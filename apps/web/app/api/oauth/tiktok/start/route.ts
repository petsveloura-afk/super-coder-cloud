import { type NextRequest } from "next/server";
import { getOrgContext } from "@/lib/auth";
import { isLocale } from "@/lib/i18n/config";
import { startVideoOAuth } from "@/lib/social/video-oauth";

export const dynamic = "force-dynamic";

/** GET /api/oauth/tiktok/start?locale=he — "Connect tiktok" (the signed-in person must be allowed to manage integrations). */
export async function GET(request: NextRequest) {
  const l = request.nextUrl.searchParams.get("locale");
  const ctx = await getOrgContext(isLocale(l) ? l : "he");
  return startVideoOAuth(request, "tiktok", ctx);
}
