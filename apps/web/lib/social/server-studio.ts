import "server-only";
import { randomUUID } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { MOTION_PALETTES } from "./motion-core";
import { MOODS, seedFrom } from "./storyboard-core";
import { VIDEO_DIRECTOR_SYSTEM, fallbackPlan, parseVideoPlan, planSeconds, planTimeline, videoDirectorUser, type VideoPlan } from "./video-plan-core";
import { canvasLib, renderStudioMp4 } from "./server-studio-core";
import type { VideoPlatform } from "./video-platforms-core";

/**
 * Wave 69 — the Motion Studio video made on the server for posts that have no video of their own (agent drafts, scheduled TikTok / YouTube
 * posts): the director reads the post and writes the scenes, every scene gets a picture from the platform's FREE image chain (no credits),
 * and the video is rendered with animated captions, camera moves, transitions, music and sound effects (server-studio-core).
 * It never throws: { ok: false, error } lets the caller fall back to the stock clip that was used before.
 *   STUDIO_SERVER_VIDEO=off   switches it off      STUDIO_VIDEO_HD=1   renders 1080p instead of 720p   STUDIO_FX=off   drops the wave-70 finish (icons, sweeps, particles, confetti)
 */
type Post = { id: string; organization_id: string; body: string };
type Result = { ok: true; url: string } | { ok: false; error: string };

export const studioEnabled = (): boolean => (process.env.STUDIO_SERVER_VIDEO ?? "").trim().toLowerCase() !== "off" && canvasLib() !== null;

/** one render at a time: the server also serves the web app */
let lockTail: Promise<unknown> = Promise.resolve();
function withRenderLock<T>(maxWaitMs: number, fn: () => Promise<T>): Promise<T | "busy"> {
  const prev = lockTail;
  let release!: () => void;
  const mine = new Promise<void>((r) => (release = r));
  lockTail = prev.then(() => mine);
  return Promise.race([prev.then(() => "go" as const), new Promise<"busy">((r) => setTimeout(() => r("busy"), maxWaitMs))]).then(async (w) => {
    if (w === "busy") {
      release();
      return "busy" as const;
    }
    try {
      return await fn();
    } finally {
      release();
    }
  });
}

/** a different camera angle for every scene, so the pictures of one video never look alike */
const SHOTS = ["wide establishing shot", "close-up detail shot", "medium shot, subject in action", "top-down overhead shot", "low angle hero shot", "macro detail shot"];

/** wave 70: extra direction for the director — every scene a concrete, photographable subject tied to the post's topic, punchy captions */
const DIRECTOR_EXTRA =
  "\n\nProduction notes: the first scene must stop the scroll within two seconds. Every scene's visual must be a concrete, photographable subject that clearly belongs to THIS post's topic (a person, an object, a place, a screen) — never an abstract or generic stock scene — and the scenes must differ from each other (different subject, setting or angle). Keep captions short and punchy (at most six words), in the post's own language, and end with the call to action. Keep the JSON format exactly as specified above.";

const ctaFor = (body: string): string => (/[؀-ۿ]/.test(body) && !/[֐-׿]/.test(body) ? "راسلونا الآن" : /[֐-׿]/.test(body) ? "שלחו לנו הודעה" : "Send us a message");

async function pictureBytes(url: string): Promise<Buffer | null> {
  try {
    const { fetchPublicHttps } = await import("@/lib/net/safe-fetch");
    const res = await fetchPublicHttps(url, { signal: AbortSignal.timeout(25_000), cache: "no-store" });
    if (!res.ok) return null;
    const b = Buffer.from(await res.arrayBuffer());
    return b.length > 1000 && b.length < 25_000_000 ? b : null;
  } catch {
    return null;
  }
}

async function directedPlan(admin: ReturnType<typeof createAdminClient>, post: Post, cta: string): Promise<{ plan: VideoPlan; brand: string }> {
  const [{ data: org }, { data: social }] = await Promise.all([
    admin.from("organizations").select("name").eq("id", post.organization_id).maybeSingle(),
    admin.from("social_settings").select("brand_voice").eq("organization_id", post.organization_id).maybeSingle(),
  ]);
  const brand = ((org?.name as string | null) ?? "").trim();
  const { brandColors, topicForImage } = await import("./studio-image");
  const colors = await brandColors(post.organization_id).catch(() => [] as string[]);
  const o = { cta, brand };
  let plan: VideoPlan;
  try {
    const { generateRouted } = await import("@/lib/ai/router");
    const r = await generateRouted({
      system: VIDEO_DIRECTOR_SYSTEM,
      messages: [{ role: "user", content: videoDirectorUser({ post: post.body, business: brand || null, brandVoice: (social?.brand_voice as string | null) ?? null, brandColors: colors, cta }) + DIRECTOR_EXTRA }],
      json: true,
      temperature: 0.7,
      maxTokens: 1400,
      budgetMs: 20_000,
      maxCalls: 3,
      hint: "strong",
    });
    plan = parseVideoPlan(r.text, post.body, o);
  } catch (e) {
    console.warn("[studio] director failed, using the post's own sentences:", (e as Error).message.slice(0, 120));
    plan = fallbackPlan(post.body, o);
  }
  plan = { ...plan, scenes: await Promise.all(plan.scenes.map(async (s) => (s.visual ? s : { ...s, visual: await topicForImage(s.caption).catch(() => s.caption) }))) };
  return { plan, brand };
}

export async function studioVideoForPost(post: Post, platform: VideoPlatform, opts: { budgetMs?: number; waitMs?: number } = {}): Promise<Result> {
  if (!studioEnabled()) return { ok: false, error: "studio_off" };
  const started = Date.now();
  const budget = opts.budgetMs ?? 110_000;
  const run = await withRenderLock(opts.waitMs ?? 20_000, async (): Promise<Result> => {
    try {
      const admin = createAdminClient();
      const vertical = platform !== "youtube";
      const cta = ctaFor(post.body);
      const { plan, brand } = await directedPlan(admin, post, cta);
      const spec = MOODS[plan.mood];
      const timed = planTimeline(plan, { seconds: planSeconds(plan), bpm: spec.bpm });
      const seed = seedFrom(post.body);
      const pal = plan.palette ?? { ...MOTION_PALETTES[seed % MOTION_PALETTES.length]! };

      // a picture for every scene from the FREE chain (the post's own picture opens the video), three at a time
      const { data: row } = await admin.from("social_posts").select("image_url").eq("id", post.id).maybeSingle();
      const own = (row?.image_url as string | null) ?? null;
      const { chainFor } = await import("./image-providers-core");
      const { runFreeChain } = await import("./image-providers");
      const chain = chainFor(process.env);
      const providers = [...chain.before, ...chain.after];
      const images: (Buffer | null)[] = new Array(timed.length).fill(null);
      const queue = timed.map((_, i) => i);
      const worker = async () => {
        for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
          if (Date.now() - started > budget * 0.45) return; // keep the time for the render
          try {
            if (i === 0 && own) images[i] = await pictureBytes(own);
            if (!images[i] && providers.length) {
              const s = timed[i]!;
              const prompt = [s.visual || s.caption, plan.world, SHOTS[(i + seedFrom(post.body)) % SHOTS.length], "professional commercial photograph, cinematic natural light, sharp focus, rich vivid colors, shallow depth of field, clean composition, the subject clearly related to the topic, no text, no letters, no watermark, no logo"].filter(Boolean).join(". ");
              const r = await runFreeChain(post.organization_id, prompt, vertical ? "instagram" : "facebook", providers, 30_000);
              images[i] = await pictureBytes(r.url);
            }
          } catch (e) {
            console.warn("[studio] picture failed for scene", i, (e as Error).message.slice(0, 100));
          }
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      // not a single picture → a text-on-gradient video would be worse than the stock clip: let the caller use that
      if (!images.some(Boolean)) return { ok: false, error: "studio_no_pictures" };

      const hd = process.env.STUDIO_VIDEO_HD === "1";
      const size = vertical ? (hd ? { w: 1080, h: 1920 } : { w: 720, h: 1280 }) : hd ? { w: 1920, h: 1080 } : { w: 1280, h: 720 };
      const mp4 = await renderStudioMp4({ scenes: timed, images, mood: plan.mood, palette: { a: pal.a, b: pal.b, text: pal.text }, brand, cta, seed, width: size.w, height: size.h, budgetMs: Math.max(30_000, budget - (Date.now() - started)) });
      const path = `${post.organization_id}/${randomUUID()}.mp4`;
      const { error } = await admin.storage.from("social-media").upload(path, mp4, { contentType: "video/mp4", upsert: false, cacheControl: "31536000" });
      if (error) return { ok: false, error: `studio_store:${error.message}`.slice(0, 200) };
      const url = admin.storage.from("social-media").getPublicUrl(path).data.publicUrl;
      // attach it only when the post still has no video (never overwrite one the owner added)
      await admin.from("social_posts").update({ video_url: url, updated_at: new Date().toISOString() }).eq("id", post.id).is("video_url", null);
      console.info("[studio] video ready", JSON.stringify({ post: post.id, seconds: Math.round((Date.now() - started) / 1000), bytes: mp4.length, scenes: timed.length, pictures: images.filter(Boolean).length }));
      return { ok: true, url };
    } catch (e) {
      return { ok: false, error: (e as Error).message.slice(0, 200) };
    }
  });
  return run === "busy" ? { ok: false, error: "studio_busy" } : run;
}

/* ---------------------------------------------------------------- background (no one waits for it) */
const inflight = new Set<string>();
const attempts = new Map<string, number>();

/**
 * Starts the render in the background (the server process is long-lived) and returns at once. The finished video is written to the post
 * itself, so the next media-fill run finds it there. After two failed tries it returns "skipped" and the caller uses the stock clip.
 */
export function queueStudioVideo(post: Post, platform: VideoPlatform): "queued" | "running" | "skipped" {
  if (!studioEnabled()) return "skipped";
  if (inflight.has(post.id)) return "running";
  if ((attempts.get(post.id) ?? 0) >= 2) return "skipped";
  inflight.add(post.id);
  attempts.set(post.id, (attempts.get(post.id) ?? 0) + 1);
  void studioVideoForPost(post, platform, { waitMs: 10 * 60_000, budgetMs: 150_000 })
    .then((r) => {
      if (!r.ok) console.warn("[studio] background render failed:", r.error);
    })
    .catch(() => undefined)
    .finally(() => inflight.delete(post.id));
  return "queued";
}
