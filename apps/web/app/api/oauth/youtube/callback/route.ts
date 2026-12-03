import { type NextRequest } from "next/server";
import { getOrgContext } from "@/lib/auth";
import { isLocale } from "@/lib/i18n/config";
import { finishVideoOAuth } from "@/lib/social/video-oauth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** OAuth redirect target of youtube: checks the state cookie (timingSafeEqual), stores the encrypted tokens, returns to Integrations. */
export async function GET(request: NextRequest) {
  const cookie = request.cookies.get("scc_oauth_video")?.value ?? "";
  const cl = cookie.split(".")[2] ?? "";
  const ctx = await getOrgContext(isLocale(cl) ? cl : "he");
  return finishVideoOAuth(request, "youtube", ctx);
}
