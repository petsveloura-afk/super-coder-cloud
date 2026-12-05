import "server-only";
import {
  classifyVideoError,
  parseTiktokPublishId,
  parseTiktokUser,
  parseYoutubeChannel,
  parseYoutubeVideoId,
  tiktokCommentListUrl,
  tiktokCommentReplyUrl,
  tiktokFileInitBody,
  tiktokInboxInitBody,
  tiktokInboxInitUrl,
  tiktokPublishStatusUrl,
  isTiktokUnauditedError,
  tiktokChunkPlan,
  parseTiktokUploadUrl,
  tiktokPublishInitBody,
  tiktokPublishInitUrl,
  tiktokUserInfoUrl,
  youtubeChannelUrl,
  youtubeModerationUrl,
  youtubeReplyBody,
  youtubeReplyUrl,
  youtubeThreadsUrl,
  youtubeUploadInitBody,
  youtubeUploadInitUrl,
  youtubeWatchUrl,
  type VideoErrorKind,
} from "./video-api-core";
import { parseTiktokComments, parseYoutubeCommentThreads, type NormalizedComment, type VideoPlatform } from "./video-platforms-core";

/** Round 3 — the only module that talks to YouTube / TikTok over the network. Never throws; always { ok, … }. */
export interface VideoCall {
  ok: boolean;
  status: number;
  json: unknown;
  error?: string;
  kind?: VideoErrorKind;
  code?: string;
}

const MAX_VIDEO_BYTES = 256 * 1024 * 1024;

async function call(platform: VideoPlatform, url: string, token: string, init: { method?: "GET" | "POST"; json?: unknown; timeoutMs?: number } = {}): Promise<VideoCall> {
  try {
    const res = await fetch(url, {
      method: init.method ?? (init.json !== undefined ? "POST" : "GET"),
      headers: { Authorization: `Bearer ${token}`, ...(init.json !== undefined ? { "Content-Type": "application/json; charset=UTF-8" } : {}) },
      body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
      signal: AbortSignal.timeout(init.timeoutMs ?? 15_000),
      cache: "no-store",
    });
    const json = await res.json().catch(() => null);
    // TikTok answers HTTP 200 with { error: { code: "ok" } } on success
    const tiktokErr = platform === "tiktok" ? (json as { error?: { code?: string; message?: string } } | null)?.error : undefined;
    const failed = !res.ok || Boolean(platform === "youtube" ? (json as { error?: unknown } | null)?.error : tiktokErr && tiktokErr.code && tiktokErr.code !== "ok");
    if (!failed) return { ok: true, status: res.status, json };
    const msg = (json as { error?: { message?: string } } | null)?.error?.message ?? tiktokErr?.message ?? `HTTP ${res.status}`;
    return { ok: false, status: res.status, json, error: String(msg).slice(0, 300), kind: classifyVideoError(platform, res.status, json), code: typeof tiktokErr?.code === "string" ? tiktokErr.code : undefined };
  } catch (e) {
    return { ok: false, status: 0, json: null, error: (e as Error).message, kind: "transient" };
  }
}

/* ------------------------------------------------------------------ YouTube */

export async function youtubeMyChannel(token: string): Promise<{ ok: boolean; channel?: { id: string; title: string; handle: string | null }; error?: string; kind?: VideoErrorKind }> {
  const r = await call("youtube", youtubeChannelUrl(), token);
  if (!r.ok) return { ok: false, error: r.error, kind: r.kind };
  const channel = parseYoutubeChannel(r.json);
  return channel ? { ok: true, channel } : { ok: false, error: "no_channel", kind: "invalid" };
}

export async function youtubeListComments(token: string, channelId: string, pageToken?: string): Promise<{ ok: boolean; comments: NormalizedComment[]; next: string | null; error?: string; kind?: VideoErrorKind }> {
  const r = await call("youtube", youtubeThreadsUrl(channelId, pageToken), token);
  if (!r.ok) return { ok: false, comments: [], next: null, error: r.error, kind: r.kind };
  const p = parseYoutubeCommentThreads(r.json);
  return { ok: true, comments: p.comments, next: p.nextPageToken };
}

/** a reply goes under the TOP-LEVEL comment (YouTube has two levels only) */
export async function youtubeReply(token: string, topLevelId: string, text: string): Promise<{ ok: boolean; id?: string; error?: string; kind?: VideoErrorKind }> {
  const r = await call("youtube", youtubeReplyUrl(), token, { json: youtubeReplyBody(topLevelId, text) });
  return r.ok ? { ok: true, id: (r.json as { id?: string } | null)?.id } : { ok: false, error: r.error, kind: r.kind };
}

export async function youtubeModerate(token: string, commentId: string, status: "heldForReview" | "rejected" | "published"): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(youtubeModerationUrl(commentId, status), { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Length": "0" }, signal: AbortSignal.timeout(15_000), cache: "no-store" });
    return res.status === 204 || res.ok ? { ok: true } : { ok: false, error: `HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * Resumable upload: the source video is streamed (never held whole in memory) from the public https address
 * straight into YouTube's upload session. Needs the source's Content-Length (max 256 MB).
 */
export async function youtubeUpload(token: string, p: { videoUrl: string; title: string; description: string; privacy: string; lang?: string }): Promise<{ ok: boolean; id?: string; url?: string; error?: string; kind?: VideoErrorKind }> {
  try {
    const { fetchPublicHttps } = await import("@/lib/net/safe-fetch");
    const src = await fetchPublicHttps(p.videoUrl, { signal: AbortSignal.timeout(55_000), cache: "no-store" });
    if (!src.ok || !src.body) return { ok: false, error: `video_fetch_failed_${src.status}`, kind: "invalid" };
    const len = Number(src.headers.get("content-length"));
    if (!Number.isFinite(len) || len <= 0) return { ok: false, error: "video_length_unknown", kind: "invalid" };
    if (len > MAX_VIDEO_BYTES) return { ok: false, error: "video_too_large", kind: "invalid" };
    const ctype = (src.headers.get("content-type") ?? "").startsWith("video/") ? (src.headers.get("content-type") as string) : "video/mp4";
    const init = await fetch(youtubeUploadInitUrl(), {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Length": String(len), "X-Upload-Content-Type": ctype },
      body: JSON.stringify(youtubeUploadInitBody(p.title, p.description, p.privacy, p.lang)),
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    if (!init.ok) {
      const j = await init.json().catch(() => null);
      return { ok: false, error: (j as { error?: { message?: string } } | null)?.error?.message ?? `HTTP ${init.status}`, kind: classifyVideoError("youtube", init.status, j) };
    }
    const session = init.headers.get("location");
    if (!session) return { ok: false, error: "no_upload_session", kind: "transient" };
    const put = await fetch(session, { method: "PUT", headers: { "Content-Length": String(len), "Content-Type": ctype }, body: src.body, duplex: "half", signal: AbortSignal.timeout(58_000), cache: "no-store" } as RequestInit & { duplex: "half" });
    const json = await put.json().catch(() => null);
    if (!put.ok) return { ok: false, error: (json as { error?: { message?: string } } | null)?.error?.message ?? `HTTP ${put.status}`, kind: classifyVideoError("youtube", put.status, json) };
    const id = parseYoutubeVideoId(json);
    return id ? { ok: true, id, url: youtubeWatchUrl(id) } : { ok: false, error: "no_video_id", kind: "unknown" };
  } catch (e) {
    return { ok: false, error: (e as Error).message, kind: "transient" };
  }
}

/* ------------------------------------------------------------------ TikTok */

export async function tiktokMe(token: string): Promise<{ ok: boolean; user?: { openId: string; name: string; username: string | null }; error?: string; kind?: VideoErrorKind }> {
  const r = await call("tiktok", tiktokUserInfoUrl(), token);
  if (!r.ok) return { ok: false, error: r.error, kind: r.kind };
  const user = parseTiktokUser(r.json);
  return user ? { ok: true, user } : { ok: false, error: "no_user", kind: "invalid" };
}

/**
 * Wave 64 — Direct Post by FILE_UPLOAD: the video is fetched here and sent to TikTok in chunks, so it works for any video address
 * (no verified domain needed). Never throws.
 */
/** wave 66 — TikTok processes the video after the upload: only PUBLISH_COMPLETE / SEND_TO_USER_INBOX mean it really arrived. Never throws. */
export async function tiktokWaitStatus(token: string, publishId: string, waitMs = 25_000): Promise<{ state: "complete" | "inbox" | "failed" | "pending"; reason?: string }> {
  const until = Date.now() + waitMs;
  let last = "pending";
  while (Date.now() < until) {
    const r = await call("tiktok", tiktokPublishStatusUrl(), token, { json: { publish_id: publishId }, timeoutMs: 10_000 });
    if (r.ok) {
      const d = (r.json as { data?: { status?: string; fail_reason?: string } } | null)?.data;
      last = String(d?.status ?? "pending");
      if (last === "PUBLISH_COMPLETE") return { state: "complete" };
      if (last === "SEND_TO_USER_INBOX") return { state: "inbox" };
      if (last === "FAILED") return { state: "failed", reason: String(d?.fail_reason ?? "unknown").slice(0, 120) };
    }
    await new Promise((res) => setTimeout(res, 3000));
  }
  return { state: "pending", reason: last };
}

export async function tiktokPublishFile(token: string, p: { videoUrl: string; caption: string; privacyLevel: string }): Promise<{ ok: boolean; id?: string; error?: string; kind?: VideoErrorKind; note?: string; status?: string }> {
  try {
    const { fetchPublicHttps } = await import("@/lib/net/safe-fetch");
    const src = await fetchPublicHttps(p.videoUrl, { signal: AbortSignal.timeout(40_000), cache: "no-store" });
    if (!src.ok) return { ok: false, error: `video_fetch_failed_${src.status}`, kind: "invalid" };
    let bytes = Buffer.from(await src.arrayBuffer());
    if (bytes.length < 1000) return { ok: false, error: "video_empty", kind: "invalid" };
    if (bytes.length > MAX_VIDEO_BYTES) return { ok: false, error: "video_too_large", kind: "invalid" };
    // wave 67: TikTok needs a steady 23-60 fps — the video is made into a constant-30-fps H.264 MP4 first (the original is sent if that is not possible)
    const { normalizeVideoDetailed } = await import("./video-normalize");
    const srcBytes = bytes.length;
    const nr = await normalizeVideoDetailed(bytes);
    let normalized = false;
    if (nr.status === "ok" && nr.buffer.length <= MAX_VIDEO_BYTES) {
      bytes = Buffer.from(nr.buffer);
      normalized = true;
    } else if (nr.status === "unreadable") {
      // ffmpeg is here and cannot read the file → the video itself is broken: say so instead of sending an empty draft to TikTok
      console.warn("[tiktok] video unreadable", nr.detail);
      return { ok: false, error: `video_unreadable: ${nr.detail}`, kind: "invalid" };
    }
    const diag: string[] = [`convert=${normalized ? "ok" : nr.status === "ok" ? "too_big" : nr.status}`, `src=${srcBytes}B`, `sent=${bytes.length}B`];
    // wave 65 — smart ladder for an app TikTok has not audited yet: asked privacy → private (SELF_ONLY) → TikTok drafts inbox
    let note: string | undefined;
    let viaInbox = false;
    let inboxNote = ""; // additive: what the drafts-inbox try answered (before, a failed inbox try left no trace)
    let init = await call("tiktok", tiktokPublishInitUrl(), token, { json: tiktokFileInitBody(p.caption, p.privacyLevel, bytes.length), timeoutMs: 20_000 });
    if (!init.ok && isTiktokUnauditedError(init.code, init.error) && p.privacyLevel !== "SELF_ONLY") {
      init = await call("tiktok", tiktokPublishInitUrl(), token, { json: tiktokFileInitBody(p.caption, "SELF_ONLY", bytes.length), timeoutMs: 20_000 });
      note = "private_until_audit";
    }
    if (!init.ok && isTiktokUnauditedError(init.code, init.error)) {
      // the account itself is public, or the app is unaudited: the video goes to the TikTok drafts instead of failing
      const inbox = await call("tiktok", tiktokInboxInitUrl(), token, { json: tiktokInboxInitBody(bytes.length), timeoutMs: 20_000 });
      if (!inbox.ok) inboxNote = `inbox: ${String(inbox.code ?? "")} ${String(inbox.error ?? "failed").slice(0, 160)}`.trim();
      if (inbox.ok) {
        init = inbox;
        viaInbox = true;
      }
    }
    // additive: the drafts-inbox try is repeated once after a short pause (a one-off TikTok hiccup must not cost the video) — never for a daily-limit answer
    if (!init.ok && inboxNote && !/spam_risk|too_many_pending|pending_share/i.test(inboxNote)) {
      await new Promise((res) => setTimeout(res, 2500));
      const again = await call("tiktok", tiktokInboxInitUrl(), token, { json: tiktokInboxInitBody(bytes.length), timeoutMs: 20_000 });
      if (again.ok) {
        init = again;
        viaInbox = true;
        inboxNote = "";
      } else inboxNote += ` | retry: ${String(again.code ?? "")} ${String(again.error ?? "failed").slice(0, 100)}`.trimEnd();
    }
    if (!init.ok && inboxNote) return { ok: false, error: `${init.error ?? ""} [${diag.join(" ")}; ${inboxNote}]`, kind: init.kind };
    if (!init.ok) return { ok: false, error: init.error, kind: init.kind };
    const id = parseTiktokPublishId(init.json);
    const uploadUrl = parseTiktokUploadUrl(init.json);
    if (!id || !uploadUrl) return { ok: false, error: "no_upload_url", kind: "unknown" };
    const ctype = normalized ? "video/mp4" : (src.headers.get("content-type") ?? "").startsWith("video/") ? (src.headers.get("content-type") as string) : "video/mp4";
    const plan = tiktokChunkPlan(bytes.length).ranges;
    for (let i = 0; i < plan.length; i++) {
      const r = plan[i]!;
      const last = i === plan.length - 1;
      const part = bytes.subarray(r.start, r.end + 1);
      const put = await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": ctype, "Content-Range": `bytes ${r.start}-${r.end}/${bytes.length}` },
        body: part,
        signal: AbortSignal.timeout(50_000),
        cache: "no-store",
      });
      diag.push(`put${i + 1}=${put.status}`);
      // 206 = more chunks are expected, 201 = the last chunk was accepted. Anything else on the last chunk means the video did NOT arrive complete.
      const accepted = last ? put.status === 201 || put.status === 200 : put.status === 206 || put.status === 201 || put.status === 200;
      if (!accepted) return { ok: false, error: `tiktok_upload_${put.status} (${diag.join(" ")})`, kind: put.status >= 500 ? "transient" : "invalid" };
    }
    const st = await tiktokWaitStatus(token, id);
    // wave 68 — the result states only what TikTok itself reported, and the status is logged for diagnosis
    console.info("[tiktok] publish", JSON.stringify({ diag: diag.join(" "), publish_id: id, via: viaInbox ? "inbox" : "direct", state: st.state, status: st.reason ?? null, privacy: p.privacyLevel }));
    if (st.state === "failed") return { ok: false, error: `tiktok_processing_failed: ${st.reason}`, kind: "invalid" };
    if (st.state === "inbox") note = "tiktok_saved_to_drafts";
    else if (st.state === "pending") note = "tiktok_pending";
    return { ok: true, id, ...(note ? { note } : {}), status: `${st.reason ?? st.state}; ${diag.join(" ")}` };
  } catch (e) {
    return { ok: false, error: (e as Error).message, kind: "transient" };
  }
}

/** Direct Post by URL — the video address must sit on a domain verified in the TikTok developer portal (kept as the second try) */
export async function tiktokPublishFromUrl(token: string, p: { videoUrl: string; caption: string; privacyLevel: string }): Promise<{ ok: boolean; id?: string; error?: string; kind?: VideoErrorKind; note?: string; status?: string }> {
  // wave 64: the file upload first (works without a verified domain); the URL way only if that one could not even start
  const viaFile = await tiktokPublishFile(token, p);
  if (viaFile.ok || !/^(video_fetch_failed|no_upload_url)/.test(viaFile.error ?? "")) return viaFile;
  const r = await call("tiktok", tiktokPublishInitUrl(), token, { json: tiktokPublishInitBody(p.caption, p.privacyLevel, p.videoUrl) });
  if (!r.ok) return { ok: false, error: r.error, kind: r.kind };
  const id = parseTiktokPublishId(r.json);
  return id ? { ok: true, id } : { ok: false, error: "no_publish_id", kind: "unknown" };
}

/** UNVERIFIED: TikTok Business API comments (needs the separate approval). Failure is normal and reported, never thrown. */
export async function tiktokListComments(token: string, businessId: string, videoId: string, cursor?: string): Promise<{ ok: boolean; comments: NormalizedComment[]; cursor: string | null; hasMore: boolean; error?: string; kind?: VideoErrorKind }> {
  const r = await call("tiktok", tiktokCommentListUrl(businessId, videoId, cursor), token);
  if (!r.ok) return { ok: false, comments: [], cursor: null, hasMore: false, error: r.error, kind: r.kind };
  const p = parseTiktokComments(r.json, videoId);
  return { ok: true, comments: p.comments, cursor: p.cursor, hasMore: p.hasMore };
}

export async function tiktokReply(token: string, businessId: string, videoId: string, commentId: string, text: string): Promise<{ ok: boolean; error?: string }> {
  const r = await call("tiktok", tiktokCommentReplyUrl(), token, { json: { business_id: businessId, video_id: videoId, comment_id: commentId, text: text.slice(0, 150) } });
  return r.ok ? { ok: true } : { ok: false, error: r.error };
}
