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
  if (!r.ok) return { ok: false, error: r.error, kind: toPublishKind(r.kind ?? "unknown") };
  const note = r.note ?? (vis.forced ? "private_until_audit" : undefined);
  // wave 66 — honest status: a private post or a draft in the TikTok inbox is NOT a published post, so it is never reported as published
  if (note === "tiktok_saved_to_drafts") return { ok: false, id: r.id, error: `טיקטוק: הסרטון נשמר בטיוטות של טיקטוק ולא פורסם [${r.status ?? ""}]. פתחו את אפליקציית טיקטוק ← תיבת הודעות / טיוטות ← פרסום. טיקטוק לא מאפשר להעביר טקסט לטיוטה, לכן העתיקו את טקסט הפוסט מכאן (אפליקציה שלא אושרה על ידי טיקטוק לא יכולה לפרסם ציבורית).`, kind: "other", note };
  if (note === "tiktok_pending") return { ok: false, id: r.id, error: `טיקטוק: הסרטון נשלח אבל טיקטוק עדיין לא אישר עיבוד (סטטוס: ${r.status ?? "unknown"}). בדקו באפליקציית טיקטוק ← תיבת הודעות (התראה "הסרטון מוכן") ובטיוטות. אם אחרי כמה דקות אין כלום, זה מצביע על דחייה בצד טיקטוק.`, kind: "other", note };
  if (note === "private_until_audit") return { ok: false, id: r.id, error: "טיקטוק: הסרטון הועלה כפרטי (רק אתם רואים אותו) כי האפליקציה עוד לא אושרה על ידי טיקטוק. לפרסום ציבורי יש להגיש את האפליקציה לאישור, או לשנות ידנית ל\"ציבורי\" באפליקציית טיקטוק.", kind: "other", note };
  return { ok: true, id: r.id };
}
