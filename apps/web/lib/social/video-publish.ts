import "server-only";
import { freshAccessToken, loadPlatformApp, loadVideoAccount } from "./video-accounts";
import { toPublishKind } from "./video-api-core";
import { publishVisibility, shapeVideoText, type VideoPlatform } from "./video-platforms-core";

/**
 * Round 3 — one scheduled social post → YouTube / TikTok. Called by publishDuePosts for the platforms it does not
 * handle itself, so scheduling, retries, "partial" status and the owner's hygiene / outbound guards stay exactly the same.
 * Both platforms need a video: a post without video_url is reported as "video_required" (never silently skipped).
 */
export async function publishVideoPlatform(
  post: { id: string; organization_id: string; body: string; video_url?: string | null },
  platform: VideoPlatform,
  text: string,
): Promise<{ ok: boolean; id?: string; url?: string; error?: string; kind?: string; note?: string }> {
  const acc = await loadVideoAccount(post.organization_id, platform);
  if (!acc || acc.status === "disabled") return { ok: false, error: "not_connected", kind: "not_connected" };
  // wave 63: no video yet → one is made for the post's topic right now instead of failing
  let videoUrl = post.video_url ?? null;
  if (!videoUrl) {
    const { autoVideoForPost } = await import("./auto-video");
    const made = await autoVideoForPost(post, platform);
    if (made.ok) videoUrl = made.url;
  }
  if (!videoUrl) return { ok: false, error: "video_required", kind: "other" };
  const t = await freshAccessToken(acc);
  if (!t.ok || !t.token) return { ok: false, error: t.error ?? "token", kind: toPublishKind(t.kind ?? "reauth") };
  const audited = acc.config.app === "central" ? (await loadPlatformApp(platform)).audited : acc.config.audited === "1";
  const vis = publishVisibility(platform, audited, "public");
  const shaped = shapeVideoText(platform, text);
  const api = await import("./video-api");
  if (platform === "youtube") {
    const r = await api.youtubeUpload(t.token, { videoUrl, title: shaped.title, description: shaped.description, privacy: vis.visibility });
    return r.ok ? { ok: true, id: r.id, url: r.url, ...(vis.forced ? { note: "private_until_audit" } : {}) } : { ok: false, error: r.error, kind: toPublishKind(r.kind ?? "unknown") };
  }
  const r = await api.tiktokPublishFromUrl(t.token, { videoUrl, caption: shaped.title, privacyLevel: vis.visibility });
  return r.ok ? { ok: true, id: r.id, ...(r.note ? { note: r.note } : vis.forced ? { note: "private_until_audit" } : {}) } : { ok: false, error: r.error, kind: toPublishKind(r.kind ?? "unknown") };
}
