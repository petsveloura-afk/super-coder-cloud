/**
 * Upgrade round 3, stage 2 — request builders and error classifiers for the YouTube Data API and TikTok
 * (pure, unit-tested, no I/O, no imports). The server modules (video-api.ts) only do the fetching.
 */
import type { VideoPlatform } from "./video-platforms-core";

export const YOUTUBE_API = "https://www.googleapis.com/youtube/v3";
export const YOUTUBE_UPLOAD_API = "https://www.googleapis.com/upload/youtube/v3/videos";
export const TIKTOK_API = "https://open.tiktokapis.com";
export const TIKTOK_BUSINESS_API = "https://business-api.tiktok.com/open_api/v1.3";

const enc = encodeURIComponent;
const q = (p: Record<string, string | number | undefined>) =>
  Object.entries(p)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${enc(k)}=${enc(String(v))}`)
    .join("&");

/* ---------------------------------------------------------------- YouTube */

export const youtubeChannelUrl = () => `${YOUTUBE_API}/channels?${q({ part: "snippet", mine: "true" })}`;

/** all comment threads of the channel's videos, newest first (1 quota unit per page) */
export function youtubeThreadsUrl(channelId: string, pageToken?: string, maxResults = 50): string {
  return `${YOUTUBE_API}/commentThreads?${q({ part: "snippet,replies", allThreadsRelatedToChannelId: channelId, order: "time", maxResults: Math.max(1, Math.min(100, maxResults)), textFormat: "plainText", pageToken })}`;
}

export const youtubeReplyUrl = () => `${YOUTUBE_API}/comments?${q({ part: "snippet" })}`;
export const youtubeReplyBody = (parentId: string, text: string) => ({ snippet: { parentId, textOriginal: text.slice(0, 10_000) } });

/** heldForReview hides it from the public, rejected removes it, published restores it */
export const youtubeModerationUrl = (commentId: string, status: "heldForReview" | "rejected" | "published") =>
  `${YOUTUBE_API}/comments/setModerationStatus?${q({ id: commentId, moderationStatus: status })}`;

export const youtubeUploadInitUrl = () => `${YOUTUBE_UPLOAD_API}?${q({ uploadType: "resumable", part: "snippet,status" })}`;
export function youtubeUploadInitBody(title: string, description: string, privacy: string, lang?: string) {
  return {
    snippet: { title: title.slice(0, 100), description: description.slice(0, 5000), ...(lang ? { defaultLanguage: lang, defaultAudioLanguage: lang } : {}) },
    status: { privacyStatus: privacy, selfDeclaredMadeForKids: false },
  };
}

/** channels.list → the connected channel */
export function parseYoutubeChannel(json: unknown): { id: string; title: string; handle: string | null } | null {
  const items = (json as { items?: unknown[] } | null)?.items;
  const first = Array.isArray(items) ? (items[0] as { id?: unknown; snippet?: { title?: unknown; customUrl?: unknown } } | undefined) : undefined;
  if (!first || typeof first.id !== "string") return null;
  return { id: first.id, title: typeof first.snippet?.title === "string" ? first.snippet.title.slice(0, 160) : "", handle: typeof first.snippet?.customUrl === "string" ? first.snippet.customUrl.slice(0, 120) : null };
}

/** videos.insert resumable upload: the session address arrives in the Location header, the result carries the video id */
export const parseYoutubeVideoId = (json: unknown): string | null => {
  const id = (json as { id?: unknown } | null)?.id;
  return typeof id === "string" && id ? id : null;
};
export const youtubeWatchUrl = (id: string) => `https://www.youtube.com/watch?v=${enc(id)}`;

/* ---------------------------------------------------------------- TikTok */

// "username" needs the extra user.info.profile scope; with only user.info.basic TikTok rejects the whole call, so ask for the basic fields only
export const tiktokUserInfoUrl = () => `${TIKTOK_API}/v2/user/info/?${q({ fields: "open_id,display_name" })}`;
export const tiktokPublishInitUrl = () => `${TIKTOK_API}/v2/post/publish/video/init/`;
export const tiktokPublishStatusUrl = () => `${TIKTOK_API}/v2/post/publish/status/fetch/`;

/** Direct Post by URL. The video address must be on a domain verified in the TikTok developer portal. */
export function tiktokPublishInitBody(caption: string, privacyLevel: string, videoUrl: string) {
  return {
    post_info: { title: caption.slice(0, 2200), privacy_level: privacyLevel, disable_comment: false, disable_duet: false, disable_stitch: false },
    source_info: { source: "PULL_FROM_URL", video_url: videoUrl },
  };
}

export function parseTiktokUser(json: unknown): { openId: string; name: string; username: string | null } | null {
  const u = ((json as { data?: { user?: Record<string, unknown> } } | null)?.data?.user ?? null) as Record<string, unknown> | null;
  if (!u || typeof u.open_id !== "string") return null;
  return { openId: u.open_id, name: typeof u.display_name === "string" ? u.display_name.slice(0, 160) : "", username: typeof u.username === "string" ? u.username.slice(0, 120) : null };
}

export const parseTiktokPublishId = (json: unknown): string | null => {
  const id = (json as { data?: { publish_id?: unknown } } | null)?.data?.publish_id;
  return typeof id === "string" && id ? id : null;
};

/** TikTok business comment endpoints (UNVERIFIED shapes — needs the separate Business API approval) */
export const tiktokCommentListUrl = (businessId: string, videoId: string, cursor?: string) =>
  `${TIKTOK_BUSINESS_API}/business/comment/list/?${q({ business_id: businessId, video_id: videoId, cursor, max_count: 50 })}`;
export const tiktokCommentReplyUrl = () => `${TIKTOK_BUSINESS_API}/business/comment/reply/create/`;

/* ---------------------------------------------------------------- errors */

export type VideoErrorKind = "reauth" | "quota" | "permission" | "transient" | "invalid" | "unknown";

/**
 * Any failed response → what to do about it:
 *   reauth     the token is dead (invalid_grant / 401) → the business must reconnect
 *   quota      the daily quota is used up → try tomorrow, never retry now
 *   permission the app is not approved for this action (audit / scope) → say so, do not retry
 *   transient  5xx / 429 / network → retry later
 *   invalid    the request itself is wrong (400) → do not retry
 */
export function classifyVideoError(platform: VideoPlatform, status: number, body: unknown): VideoErrorKind {
  const text = JSON.stringify(body ?? "").toLowerCase();
  if (status === 401 || text.includes("invalid_grant") || text.includes("access_token_invalid") || text.includes("invalid_token")) return "reauth";
  if (text.includes("quotaexceeded") || text.includes("dailylimitexceeded") || text.includes("rate_limit_exceeded") || text.includes("spam_risk_too_many_posts")) return platform === "tiktok" && status === 429 ? "transient" : "quota";
  if (status === 403 || text.includes("scope_not_authorized") || text.includes("unaudited_client") || text.includes("insufficientpermissions") || text.includes("forbidden")) return "permission";
  if (status === 429 || status >= 500 || status === 0) return "transient";
  if (status >= 400) return "invalid";
  return "unknown";
}

/** the post-retry policy of the existing pipeline understands "transient"; the rest are final */
export const isRetryable = (k: VideoErrorKind) => k === "transient";

/** the class names the existing publish pipeline (lib/social/errors.ts) and its screens already understand */
export function toPublishKind(k: VideoErrorKind): "permission" | "token" | "transient" | "other" {
  if (k === "reauth") return "token";
  if (k === "permission") return "permission";
  if (k === "transient") return "transient";
  return "other";
}

/* ------------------------------------------------------------------ wave 64 — TikTok direct file upload */

/**
 * "Direct Post by URL" only works for a video address on a domain verified in the TikTok developer portal — a storage address never is, so such
 * posts were refused. "Direct Post by FILE_UPLOAD" has no such rule: the video bytes are sent to TikTok in chunks.
 * TikTok's chunk rules: a video up to 64 MB goes in ONE chunk; a bigger one in chunks of 5–64 MB where the last chunk takes the remainder.
 */
export function tiktokChunkPlan(size: number): { chunkSize: number; total: number; ranges: { start: number; end: number }[] } {
  const n = Math.max(1, Math.floor(size));
  const MB = 1024 * 1024;
  const chunkSize = n <= 64 * MB ? n : 32 * MB;
  const total = Math.max(1, Math.floor(n / chunkSize));
  const ranges: { start: number; end: number }[] = [];
  for (let i = 0; i < total; i++) ranges.push({ start: i * chunkSize, end: i === total - 1 ? n - 1 : (i + 1) * chunkSize - 1 });
  return { chunkSize, total, ranges };
}

export function tiktokFileInitBody(caption: string, privacyLevel: string, size: number) {
  const plan = tiktokChunkPlan(size);
  return {
    post_info: { title: caption.slice(0, 2200), privacy_level: privacyLevel, disable_comment: false, disable_duet: false, disable_stitch: false },
    source_info: { source: "FILE_UPLOAD", video_size: Math.floor(size), chunk_size: plan.chunkSize, total_chunk_count: plan.total },
  };
}

export const parseTiktokUploadUrl = (json: unknown): string | null => {
  const u = (json as { data?: { upload_url?: unknown } } | null)?.data?.upload_url;
  return typeof u === "string" && /^https:\/\//.test(u) ? u : null;
};


/* ------------------------------------------------------------------ wave 65 — TikTok unaudited-app fallbacks */

/** Inbox upload ("save to TikTok drafts"): works for an app that is not audited yet, the owner taps "post" in the TikTok app (and can add a trending sound there). */
export const tiktokInboxInitUrl = () => `${TIKTOK_API}/v2/post/publish/inbox/video/init/`;

export function tiktokInboxInitBody(size: number) {
  const plan = tiktokChunkPlan(size);
  return { source_info: { source: "FILE_UPLOAD", video_size: Math.floor(size), chunk_size: plan.chunkSize, total_chunk_count: plan.total } };
}

/** TikTok refuses a non-private post of an app that is not audited ("unaudited_client_can_only_post_to_private_accounts" / "integration guidelines"). */
export const isTiktokUnauditedError = (code?: string | null, message?: string | null): boolean =>
  /unaudited_client|can_only_post_to_private|content-sharing-guidelines|integration guidelines/i.test(`${code ?? ""} ${message ?? ""}`);
