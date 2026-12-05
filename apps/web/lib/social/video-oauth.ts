import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Permission } from "@scc/shared/permissions";
import { publicBase } from "@/lib/env";
import { isLocale } from "@/lib/i18n/config";
import { encryptionReady } from "@/lib/channels/secrets";
import { GOOGLE_TOKEN_URL, TIKTOK_TOKEN_URL, parseTokenResponse, tiktokAuthorizeUrl, tiktokTokenBody, videoRedirectUri, youtubeAuthorizeUrl, youtubeTokenBody, type VideoPlatform } from "./video-platforms-core";
import { classifyVideoError } from "./video-api-core";
import { loadVideoAccount, resolvePlatformModel, saveVideoAccount } from "./video-accounts";

/**
 * Round 3 — "Connect YouTube / TikTok" (OAuth). The route files check the signed-in person's permission and call these.
 *   central  → the admin's app: one click for the business
 *   per_user → the business's own app keys (saved first in the integrations screen), the same screen as before
 * The state is a random value kept in a short-lived httpOnly cookie and compared in constant time; the tokens never
 * reach the browser. Results come back to /integrations?video=<status>&platform=<p>.
 */
const COOKIE = "scc_oauth_video";

/**
 * The redirect_uri sent to TikTok / Google must be EXACTLY the registered address: the public origin only.
 * publicBase() can return the full request URL (path + query) when the request already carries the public host,
 * which turned the callback address into garbage and made the token exchange fail after the person had approved.
 */
function appOrigin(request: NextRequest): string {
  try {
    return new URL(publicBase(request)).origin;
  } catch {
    return publicBase(request);
  }
}

const backUrl = (request: NextRequest, locale: string) => new URL(`/${locale}/integrations`, publicBase(request));

function finish(request: NextRequest, locale: string, platform: VideoPlatform, status: string, detail?: string) {
  const back = backUrl(request, locale);
  back.searchParams.set("video", status);
  back.searchParams.set("platform", platform);
  if (detail) back.searchParams.set("detail", detail.slice(0, 160));
  const res = NextResponse.redirect(back);
  res.cookies.set(COOKIE, "", { path: "/api/oauth", maxAge: 0 });
  return res;
}

export async function startVideoOAuth(request: NextRequest, platform: VideoPlatform, ctx: { org: { id: string }; can: (p: Permission) => boolean }): Promise<NextResponse> {
  const l = request.nextUrl.searchParams.get("locale");
  const locale = isLocale(l) ? l : "he";
  if (!ctx.can("integrations.manage")) return finish(request, locale, platform, "forbidden");
  const m = await resolvePlatformModel(platform);
  if (m.model === "off") return finish(request, locale, platform, "off");
  let clientId: string | null = null;
  let source: "central" | "own" = "own";
  if (m.model === "central" && m.app.clientId) {
    clientId = m.app.clientId;
    source = "central";
  } else {
    const acc = await loadVideoAccount(ctx.org.id, platform);
    clientId = acc?.secrets.client_id ?? null;
  }
  if (!clientId) return finish(request, locale, platform, "needs_app");
  const state = randomBytes(24).toString("hex");
  const redirect = videoRedirectUri(appOrigin(request), platform);
  const url = platform === "youtube" ? youtubeAuthorizeUrl(clientId, redirect, state) : tiktokAuthorizeUrl(clientId, redirect, state);
  const res = NextResponse.redirect(url);
  res.cookies.set(COOKIE, `${state}.${platform}.${locale}.${ctx.org.id}.${source}`, { httpOnly: true, secure: true, sameSite: "lax", path: "/api/oauth", maxAge: 600 });
  return res;
}

export async function finishVideoOAuth(request: NextRequest, platform: VideoPlatform, ctx: { org: { id: string; name?: string }; userId: string; can: (p: Permission) => boolean }): Promise<NextResponse> {
  const cookie = request.cookies.get(COOKIE)?.value ?? "";
  const [state = "", cp = "", cl = "", orgId = "", source = "own"] = cookie.split(".");
  const locale = isLocale(cl) ? cl : "he";
  if (cp !== platform) return finish(request, locale, platform, "failed", "platform");
  const given = request.nextUrl.searchParams.get("state") ?? "";
  if (!state || given.length !== state.length || !timingSafeEqual(Buffer.from(given), Buffer.from(state))) return finish(request, locale, platform, "failed", "state");
  if (request.nextUrl.searchParams.get("error")) return finish(request, locale, platform, "cancelled");
  const code = request.nextUrl.searchParams.get("code");
  if (!code) return finish(request, locale, platform, "failed", "code");
  if (!ctx.can("integrations.manage") || ctx.org.id !== orgId) return finish(request, locale, platform, "forbidden");
  if (!encryptionReady()) return finish(request, locale, platform, "failed", "encryption_key_missing");

  const existing = await loadVideoAccount(orgId, platform);
  let clientId = "";
  let clientSecret = "";
  if (source === "central") {
    const m = await resolvePlatformModel(platform);
    clientId = m.app.clientId ?? "";
    clientSecret = m.app.clientSecret ?? "";
  } else {
    clientId = existing?.secrets.client_id ?? "";
    clientSecret = existing?.secrets.client_secret ?? "";
  }
  if (!clientId || !clientSecret) return finish(request, locale, platform, "needs_app");

  const redirect = videoRedirectUri(appOrigin(request), platform);
  const body = platform === "youtube" ? youtubeTokenBody("code", { clientId, clientSecret, code, redirectUri: redirect }) : tiktokTokenBody("code", { clientKey: clientId, clientSecret, code, redirectUri: redirect });
  let status = 0;
  let json: unknown = null;
  try {
    const res = await fetch(platform === "youtube" ? GOOGLE_TOKEN_URL : TIKTOK_TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Cache-Control": "no-cache" }, body, signal: AbortSignal.timeout(15_000), cache: "no-store" });
    status = res.status;
    json = await res.json().catch(() => null);
  } catch (e) {
    return finish(request, locale, platform, "failed", (e as Error).message);
  }
  const tokens = parseTokenResponse(json, Date.now(), existing?.secrets.refresh_token ?? null);
  if (!tokens) return finish(request, locale, platform, "failed", `token_${classifyVideoError(platform, status, json)}`);
  if (!tokens.refreshToken) return finish(request, locale, platform, "failed", "no_refresh_token");

  const api = await import("./video-api");
  const config: Record<string, string> = { ...(existing?.config ?? {}), app: source === "central" ? "central" : "own" };
  let title = platform === "youtube" ? "YouTube" : "TikTok";
  if (platform === "youtube") {
    const ch = await api.youtubeMyChannel(tokens.accessToken);
    if (!ch.ok || !ch.channel) return finish(request, locale, platform, "failed", ch.error ?? "no_channel");
    config.channel_id = ch.channel.id;
    config.channel_title = ch.channel.title;
    if (ch.channel.handle) config.handle = ch.channel.handle;
    title = ch.channel.title || title;
  } else {
    const me = await api.tiktokMe(tokens.accessToken);
    if (!me.ok || !me.user) return finish(request, locale, platform, "failed", me.error ?? "no_user");
    config.open_id = me.user.openId;
    config.channel_title = me.user.name;
    if (me.user.username) config.handle = me.user.username;
    title = me.user.name || title;
  }
  const secrets: Record<string, string> = {
    ...(source === "central" ? {} : { client_id: clientId, client_secret: clientSecret }),
    access_token: tokens.accessToken,
    refresh_token: tokens.refreshToken,
    ...(tokens.expiresAt ? { expires_at: String(tokens.expiresAt) } : {}),
  };
  const saved = await saveVideoAccount({ orgId, userId: ctx.userId, platform, name: title, status: "active", config, secrets });
  return saved.ok ? finish(request, locale, platform, "connected") : finish(request, locale, platform, "failed", "save");
}
