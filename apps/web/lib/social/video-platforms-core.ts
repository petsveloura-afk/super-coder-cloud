/**
 * Upgrade round 3 — TikTok + YouTube (pure, unit-tested, no I/O, no imports).
 *
 *   connection model  central | per_user | off — who owns the API credentials of a platform
 *   quota budget      YouTube Data API units are per Google Cloud project; this plans what fits in a day
 *   OAuth builders    the authorize URLs and token request bodies (the route handlers do the fetching)
 *   parsers           defensive readers of YouTube / TikTok comment responses → one normalized shape
 *
 * Everything here is additive: nothing imports it yet except the new routes / cron of this round, and no existing
 * behaviour changes when the platform_apps table is empty (the default model is per_user = the current design).
 */

export type VideoPlatform = "tiktok" | "youtube";
export const VIDEO_PLATFORMS: readonly VideoPlatform[] = ["tiktok", "youtube"] as const;

export type ConnectModel = "central" | "per_user" | "off";

export function isVideoPlatform(v: unknown): v is VideoPlatform {
  return v === "tiktok" || v === "youtube";
}

/* ------------------------------------------------------------------ connection model */

export interface PlatformAppRow {
  mode?: string | null;
  client_id?: string | null;
  /** true when an encrypted secret is stored (the secret itself never reaches this core) */
  hasSecret?: boolean | null;
}

export interface ResolvedModel {
  model: ConnectModel;
  /** why the model is what it is — shown in the admin card and logged */
  reason: "not_configured" | "admin_off" | "admin_per_user" | "central_ready" | "central_incomplete";
  /** central mode on YouTube shares one 10k-unit/day project across every business */
  quotaShared: boolean;
}

/**
 * The admin's row (or nothing) → the model the business screens use.
 *   no row / unknown mode → per_user  (exactly how it works today; nothing changes until the admin acts)
 *   central without both client id and secret → per_user (never show a one-click button that cannot work)
 */
export function resolveConnectModel(platform: VideoPlatform, row: PlatformAppRow | null | undefined): ResolvedModel {
  const quotaShared = platform === "youtube";
  if (!row || !row.mode) return { model: "per_user", reason: "not_configured", quotaShared: false };
  if (row.mode === "off") return { model: "off", reason: "admin_off", quotaShared: false };
  if (row.mode === "central") {
    const ready = Boolean((row.client_id ?? "").trim()) && Boolean(row.hasSecret);
    if (!ready) return { model: "per_user", reason: "central_incomplete", quotaShared: false };
    return { model: "central", reason: "central_ready", quotaShared };
  }
  if (row.mode === "per_user") return { model: "per_user", reason: "admin_per_user", quotaShared: false };
  return { model: "per_user", reason: "not_configured", quotaShared: false };
}

/* ------------------------------------------------------------------ YouTube quota */

/**
 * Units per YouTube Data API method. The default daily allowance of a Google Cloud project is 10,000 units.
 * These numbers are Google's published costs at the time of writing; they live in ONE table so a change on
 * Google's side is a one-line edit here (and the admin can see the plan in the card).
 */
export const YOUTUBE_DAILY_QUOTA = 10_000;
export const YOUTUBE_UNIT_COST = {
  "channels.list": 1,
  "videos.list": 1,
  "commentThreads.list": 1,
  "comments.list": 1,
  "comments.insert": 50,
  "comments.setModerationStatus": 50,
  "comments.delete": 50,
  "videos.insert": 1600,
  "search.list": 100,
} as const;
export type YoutubeMethod = keyof typeof YOUTUBE_UNIT_COST;

export interface QuotaPlan {
  allowed: { method: YoutubeMethod; count: number; units: number }[];
  deferred: { method: YoutubeMethod; count: number; units: number }[];
  usedAfter: number;
  remaining: number;
}

/**
 * Greedy, order-preserving: the request list is ordered by importance (the caller puts replies before syncs);
 * each request takes as many calls as still fit and the rest are deferred to tomorrow. A reserve is kept so a
 * customer's urgent reply is never starved by background syncing.
 */
export function planYoutubeQuota(
  requests: { method: YoutubeMethod; count: number }[],
  usedToday: number,
  opts: { dailyQuota?: number; reserve?: number } = {},
): QuotaPlan {
  const daily = Math.max(0, Math.floor(opts.dailyQuota ?? YOUTUBE_DAILY_QUOTA));
  const reserve = Math.max(0, Math.floor(opts.reserve ?? 0));
  let used = Math.max(0, Math.floor(usedToday));
  const allowed: QuotaPlan["allowed"] = [];
  const deferred: QuotaPlan["deferred"] = [];
  for (const r of requests) {
    const cost = YOUTUBE_UNIT_COST[r.method];
    const want = Math.max(0, Math.floor(r.count));
    if (want === 0) continue;
    const room = Math.max(0, daily - reserve - used);
    const fit = Math.min(want, Math.floor(room / cost));
    if (fit > 0) {
      allowed.push({ method: r.method, count: fit, units: fit * cost });
      used += fit * cost;
    }
    if (fit < want) deferred.push({ method: r.method, count: want - fit, units: (want - fit) * cost });
  }
  return { allowed, deferred, usedAfter: used, remaining: Math.max(0, daily - used) };
}

/** a uniform "how much of the day is left" for the admin / business card */
export function quotaStatus(used: number, daily = YOUTUBE_DAILY_QUOTA): { used: number; daily: number; pct: number; level: "ok" | "warn" | "critical" } {
  const u = Math.max(0, Math.floor(used));
  const pct = daily > 0 ? Math.min(100, Math.round((u / daily) * 100)) : 100;
  return { used: u, daily, pct, level: pct >= 95 ? "critical" : pct >= 80 ? "warn" : "ok" };
}

/* ------------------------------------------------------------------ OAuth */

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const YOUTUBE_SCOPES = [
  "https://www.googleapis.com/auth/youtube.force-ssl", // read + reply + moderate comments, channel data
  "https://www.googleapis.com/auth/youtube.upload", // upload videos
] as const;

export const TIKTOK_AUTH_URL = "https://www.tiktok.com/v2/auth/authorize/";
export const TIKTOK_TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";
export const TIKTOK_SCOPES = ["user.info.basic", "video.publish", "video.upload"] as const;

const enc = encodeURIComponent;

function qs(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([k, v]) => `${enc(k)}=${enc(v)}`)
    .join("&");
}

/** the redirect address of a platform callback, from the platform's public address */
export function videoRedirectUri(appUrl: string, platform: VideoPlatform): string {
  return `${appUrl.replace(/\/$/, "")}/api/oauth/${platform}/callback`;
}

/** Google consent screen: offline access + forced consent so a refresh token is always returned */
export function youtubeAuthorizeUrl(clientId: string, redirectUri: string, state: string): string {
  return `${GOOGLE_AUTH_URL}?${qs({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: YOUTUBE_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  })}`;
}

/** TikTok Login Kit (Content Posting API): it calls the app id "client_key" */
export function tiktokAuthorizeUrl(clientKey: string, redirectUri: string, state: string): string {
  return `${TIKTOK_AUTH_URL}?${qs({
    client_key: clientKey,
    scope: TIKTOK_SCOPES.join(","),
    response_type: "code",
    redirect_uri: redirectUri,
    state,
  })}`;
}

export function youtubeTokenBody(kind: "code" | "refresh", p: { clientId: string; clientSecret: string; code?: string; refreshToken?: string; redirectUri?: string }): string {
  return kind === "code"
    ? qs({ client_id: p.clientId, client_secret: p.clientSecret, code: p.code ?? "", grant_type: "authorization_code", redirect_uri: p.redirectUri ?? "" })
    : qs({ client_id: p.clientId, client_secret: p.clientSecret, refresh_token: p.refreshToken ?? "", grant_type: "refresh_token" });
}

export function tiktokTokenBody(kind: "code" | "refresh", p: { clientKey: string; clientSecret: string; code?: string; refreshToken?: string; redirectUri?: string }): string {
  return kind === "code"
    ? qs({ client_key: p.clientKey, client_secret: p.clientSecret, code: p.code ?? "", grant_type: "authorization_code", redirect_uri: p.redirectUri ?? "" })
    : qs({ client_key: p.clientKey, client_secret: p.clientSecret, refresh_token: p.refreshToken ?? "", grant_type: "refresh_token" });
}

export interface TokenSet {
  accessToken: string;
  refreshToken: string | null;
  /** epoch milliseconds, or null when the response carried no lifetime */
  expiresAt: number | null;
  scope: string | null;
}

/**
 * Google answers { access_token, expires_in, refresh_token?, scope }; TikTok answers the same fields at the top
 * level (v2) — and sometimes under "data". Both shapes are read; anything without an access token is null.
 * A refresh response without a refresh_token keeps the previous one (`previousRefresh`).
 */
export function parseTokenResponse(json: unknown, now: number, previousRefresh: string | null = null): TokenSet | null {
  const root = (json && typeof json === "object" ? (json as Record<string, unknown>) : {}) as Record<string, unknown>;
  const d = (root.data && typeof root.data === "object" ? (root.data as Record<string, unknown>) : root) as Record<string, unknown>;
  const access = typeof d.access_token === "string" ? d.access_token : "";
  if (!access) return null;
  const expiresIn = Number(d.expires_in);
  const refresh = typeof d.refresh_token === "string" && d.refresh_token ? d.refresh_token : previousRefresh;
  return {
    accessToken: access,
    refreshToken: refresh,
    expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? now + Math.floor(expiresIn) * 1000 : null,
    scope: typeof d.scope === "string" ? d.scope : null,
  };
}

/** refresh a little BEFORE expiry; no known expiry → refresh only when asked by a 401 */
export function needsRefresh(expiresAt: number | null | undefined, now: number, skewSeconds = 120): boolean {
  if (expiresAt == null) return false;
  return now >= expiresAt - skewSeconds * 1000;
}

/* ------------------------------------------------------------------ comments */

export interface NormalizedComment {
  platform: VideoPlatform;
  commentId: string;
  postId: string | null;
  parentId: string | null;
  authorId: string | null;
  authorName: string | null;
  body: string;
  /** epoch ms or null */
  publishedAt: number | null;
}

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** YouTube comments are HTML-flavoured text; keep the plain text only */
export function plainText(s: string): string {
  return s
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

/** commentThreads.list?part=snippet,replies → top-level comments + inline replies, oldest data kept as is */
export function parseYoutubeCommentThreads(json: unknown): { comments: NormalizedComment[]; nextPageToken: string | null } {
  const root = rec(json);
  const items = Array.isArray(root.items) ? root.items : [];
  const out: NormalizedComment[] = [];
  const one = (c: Record<string, unknown>, id: unknown, parent: string | null, videoFallback: string | null) => {
    const sn = rec(c.snippet);
    const commentId = str(id, 120);
    const body = plainText(typeof sn.textOriginal === "string" ? sn.textOriginal : typeof sn.textDisplay === "string" ? sn.textDisplay : "");
    if (!commentId || !body) return;
    const t = Date.parse(typeof sn.publishedAt === "string" ? sn.publishedAt : "");
    out.push({
      platform: "youtube",
      commentId,
      postId: str(sn.videoId, 120) ?? videoFallback,
      parentId: parent,
      authorId: str(rec(rec(sn.authorChannelId)).value, 120),
      authorName: str(sn.authorDisplayName, 160),
      body: body.slice(0, 8000),
      publishedAt: Number.isFinite(t) ? t : null,
    });
  };
  for (const it of items) {
    const th = rec(it);
    const top = rec(rec(th.snippet).topLevelComment);
    const topId = str(top.id, 120);
    const video = str(rec(th.snippet).videoId, 120);
    one(top, top.id, null, video);
    const replies = Array.isArray(rec(th.replies).comments) ? (rec(th.replies).comments as unknown[]) : [];
    for (const r of replies) one(rec(r), rec(r).id, topId, video);
  }
  return { comments: out, nextPageToken: str(root.nextPageToken, 400) };
}

/**
 * TikTok comments exist only in the separate TikTok Business API (approval by TikTok required) and its response
 * shape is only partly documented publicly — so this reader is deliberately forgiving: it accepts
 * data.comments[] or data.list[] and several field spellings, and skips anything without an id and text.
 * UNVERIFIED against a live approved app (the round notes say so).
 */
export function parseTiktokComments(json: unknown, videoId: string | null = null): { comments: NormalizedComment[]; cursor: string | null; hasMore: boolean } {
  const d = rec(rec(json).data);
  const list = Array.isArray(d.comments) ? d.comments : Array.isArray(d.list) ? d.list : [];
  const out: NormalizedComment[] = [];
  for (const raw of list) {
    const c = rec(raw);
    const commentId = str(c.comment_id ?? c.id, 120);
    const body = typeof (c.text ?? c.content) === "string" ? String(c.text ?? c.content).trim() : "";
    if (!commentId || !body) continue;
    const ts = Number(c.create_time ?? c.created_at);
    out.push({
      platform: "tiktok",
      commentId,
      postId: str(c.video_id ?? c.item_id, 120) ?? videoId,
      parentId: str(c.parent_comment_id ?? c.reply_to_comment_id, 120),
      authorId: str(c.user_id ?? c.open_id, 120),
      authorName: str(c.username ?? c.display_name ?? c.user_name, 160),
      body: body.slice(0, 8000),
      publishedAt: Number.isFinite(ts) && ts > 0 ? (ts < 1e12 ? ts * 1000 : ts) : null,
    });
  }
  const cursorRaw = d.cursor;
  return { comments: out, cursor: cursorRaw == null ? null : String(cursorRaw).slice(0, 400), hasMore: d.has_more === true };
}

/** comments newer than the last sync, oldest first, de-duplicated by id — what the cron feeds to record_social_comment */
export function freshComments(all: NormalizedComment[], sinceMs: number | null, seen: ReadonlySet<string> = new Set()): NormalizedComment[] {
  const ids = new Set<string>();
  return all
    .filter((c) => {
      if (seen.has(c.commentId) || ids.has(c.commentId)) return false;
      ids.add(c.commentId);
      return sinceMs == null || c.publishedAt == null || c.publishedAt > sinceMs;
    })
    .sort((a, b) => (a.publishedAt ?? 0) - (b.publishedAt ?? 0));
}

/* ------------------------------------------------------------------ publishing limits */

/**
 * Audit-state of the app decides what a post may be: an unaudited YouTube project forces uploads to private, an
 * unaudited TikTok client can only post privately (SELF_ONLY). The admin says whether the app is audited.
 */
export function publishVisibility(platform: VideoPlatform, audited: boolean, wanted: "public" | "private" = "public"): { visibility: string; forced: boolean } {
  if (!audited) return { visibility: platform === "youtube" ? "private" : "SELF_ONLY", forced: wanted === "public" };
  const pub = platform === "youtube" ? "public" : "PUBLIC_TO_EVERYONE";
  const priv = platform === "youtube" ? "private" : "SELF_ONLY";
  return { visibility: wanted === "public" ? pub : priv, forced: false };
}

/** YouTube title ≤ 100 chars (no < >), description ≤ 5000; TikTok caption ≤ 2200 */
export function shapeVideoText(platform: VideoPlatform, text: string): { title: string; description: string } {
  const clean = text.replace(/\r\n/g, "\n").trim();
  if (platform === "tiktok") return { title: clean.slice(0, 2200), description: "" };
  const first = (clean.split("\n").find((l) => l.trim()) ?? "").replace(/[<>]/g, "").trim();
  return { title: first.slice(0, 100) || "Video", description: clean.replace(/[<>]/g, "").slice(0, 5000) };
}
