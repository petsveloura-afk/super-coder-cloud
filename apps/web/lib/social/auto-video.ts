import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import type { VideoPlatform } from "./video-platforms-core";

/**
 * Wave 63 — a post for TikTok / YouTube that has no video gets one made for its TOPIC, right when it is needed
 * (scheduling in the background, or the moment of publishing) — so "needs a video" is never a dead end.
 *
 *   1. the art director reads the post and describes the scene it is about (English, concrete)
 *   2. a real clip that matches that scene is found (Pexels / Pixabay — vertical for TikTok, wide for YouTube),
 *      copied into the business's own media folder and attached to the post
 *
 * The animated, music-backed video of the Motion Studio is rendered in the person's browser (see the post editor's
 * "Create a professional video" button) — a server cannot render canvas + audio without extra binaries.
 * Never throws: { ok: false, error } when no clip engine is configured / nothing fits.
 */
export async function autoVideoForPost(post: { id: string; organization_id: string; body: string }, platform: VideoPlatform): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  try {
    // wave 69: the studio video first (animated captions, camera moves, transitions, music + effects, pictures made for THIS post);
    // the stock clip below stays as the fallback, exactly as before
    const { studioVideoForPost } = await import("./server-studio");
    const studio = await studioVideoForPost(post, platform, { budgetMs: 100_000, waitMs: 20_000 });
    if (studio.ok) {
      await createAdminClient().from("social_posts").update({ media_pending: null }).eq("id", post.id);
      return { ok: true, url: studio.url };
    }
    console.warn("[studio] not used, falling back to the stock clip:", studio.error);
    const { stockVideoConfigured, stockVideoForPost } = await import("./stock-video");
    if (!stockVideoConfigured()) return { ok: false, error: "video_not_configured" };
    const [{ sceneForImage }, { videoQuery }] = await Promise.all([import("./studio-image"), import("./brain-core")]);
    const scene = await sceneForImage(post.body).catch(() => "");
    const query = videoQuery(scene, "business");
    const r = await stockVideoForPost(post.organization_id, query, platform);
    if (!r.ok) return { ok: false, error: r.error };
    // attach it to the post (only when the post still has none — never overwrite a video the owner added)
    await createAdminClient().from("social_posts").update({ video_url: r.url, media_pending: null, updated_at: new Date().toISOString() }).eq("id", post.id).is("video_url", null);
    return { ok: true, url: r.url };
  } catch (e) {
    return { ok: false, error: (e as Error).message.slice(0, 200) };
  }
}
