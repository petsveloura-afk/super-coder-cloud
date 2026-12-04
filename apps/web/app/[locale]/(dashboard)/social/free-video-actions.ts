"use server";

import { z } from "zod";
import { getOrgContext } from "@/lib/auth";
import type { ActionState } from "@/lib/action-state";
import { freeQuota, freeVideoAllowance, monthStartIso, type FreeQuota } from "@/lib/social/free-video-core";
import { VIDEO_DIRECTOR_SYSTEM, fallbackPlan, parseVideoPlan, videoDirectorUser, type VideoPlan } from "@/lib/social/video-plan-core";

/**
 * Wave 64 — the free video studio's server side. It uses ONLY the platform's free engines: the routed text model for the director
 * (no credits) and the free image chain (free AI tiers + real photos + a designed brand card) for the pictures — nothing here reserves credits.
 * The allowance (a few free videos a month, admin unlimited) is counted in social_free_video_runs.
 */
const loc = (l: string) => (l === "ar" || l === "en" ? l : "he");

async function usedThisMonth(orgId: string): Promise<{ used: number; tracked: boolean }> {
  try {
    const { createAdminClient } = await import("@/lib/supabase/admin");
    const { count, error } = await createAdminClient().from("social_free_video_runs").select("id", { count: "exact", head: true }).eq("organization_id", orgId).gte("created_at", monthStartIso());
    if (error) return { used: 0, tracked: false };
    return { used: count ?? 0, tracked: true };
  } catch {
    return { used: 0, tracked: false };
  }
}

export async function freeVideoQuotaAction(input: { locale: string }): Promise<ActionState<{ quota: FreeQuota; creditsReady: boolean }>> {
  const ctx = await getOrgContext(loc(input.locale));
  if (!ctx.can("campaigns.manage")) return { error: "errors.forbidden" };
  const { used } = await usedThisMonth(ctx.org.id);
  const { videoChain } = await import("@/lib/ai/video-core");
  return { ok: true, data: { quota: freeQuota({ used, allowance: freeVideoAllowance(process.env), admin: ctx.isPlatformAdmin }), creditsReady: videoChain(process.env).length > 0 } };
}

const planSchema = z.object({ body: z.string().trim().min(10).max(5000), cta: z.string().trim().max(60).optional(), brand: z.string().trim().max(80).optional(), seconds: z.number().int().min(6).max(60).optional() });

/** the director: the post → the whole video plan (scenes, captions, pictures to make, music mood). Counts one free video. */
export async function freeVideoPlanAction(input: { locale: string; body: string; cta?: string; brand?: string; seconds?: number }): Promise<ActionState<{ plan: VideoPlan; quota: FreeQuota }>> {
  const ctx = await getOrgContext(loc(input.locale));
  if (!ctx.can("campaigns.manage") || !ctx.can("ai.use")) return { error: "errors.forbidden" };
  const p = planSchema.safeParse(input);
  if (!p.success) return { error: "validation.invalid" };
  const { used, tracked } = await usedThisMonth(ctx.org.id);
  const before = freeQuota({ used, allowance: freeVideoAllowance(process.env), admin: ctx.isPlatformAdmin });
  if (!before.allowed) return { error: "social.autoVideo.freeUsedUp" };

  const { createAdminClient } = await import("@/lib/supabase/admin");
  const admin = createAdminClient();
  if (process.env.SUPABASE_SERVICE_ROLE_KEY) {
    const { data: allowed } = await admin.rpc("public_rate_limit", { p_bucket: `freevideo:${ctx.org.id}`, p_limit: 8, p_window_seconds: 60 });
    if (allowed === false) return { error: "ai.busy" };
  }
  const [{ data: org }, { data: social }] = await Promise.all([
    admin.from("organizations").select("name").eq("id", ctx.org.id).maybeSingle(),
    admin.from("social_settings").select("brand_voice").eq("organization_id", ctx.org.id).maybeSingle(),
  ]);
  const { brandColors } = await import("@/lib/social/studio-image");
  const colors = await brandColors(ctx.org.id).catch(() => [] as string[]);
  const o = { cta: p.data.cta, brand: p.data.brand };

  let plan: VideoPlan;
  try {
    const { generateRouted } = await import("@/lib/ai/router");
    const r = await generateRouted({
      system: VIDEO_DIRECTOR_SYSTEM,
      messages: [{ role: "user", content: videoDirectorUser({ post: p.data.body, business: (org?.name as string | null) ?? null, brandVoice: (social?.brand_voice as string | null) ?? null, brandColors: colors, cta: p.data.cta, seconds: p.data.seconds }) }],
      json: true,
      temperature: 0.7,
      maxTokens: 1400,
      budgetMs: 20_000,
      maxCalls: 3,
      hint: "strong",
    });
    plan = parseVideoPlan(r.text, p.data.body, o);
  } catch (e) {
    console.error("free video director failed", (e as Error).message);
    plan = fallbackPlan(p.data.body, o);
  }
  // a scene without an English picture description gets one from its caption (free text call; any failure keeps the caption)
  const { topicForImage } = await import("@/lib/social/studio-image");
  plan = { ...plan, scenes: await Promise.all(plan.scenes.map(async (s) => (s.visual ? s : { ...s, visual: await topicForImage(s.caption).catch(() => s.caption) }))) };

  if (tracked || process.env.SUPABASE_SERVICE_ROLE_KEY) await admin.from("social_free_video_runs").insert({ organization_id: ctx.org.id, user_id: ctx.userId });
  return { ok: true, data: { plan, quota: freeQuota({ used: used + 1, allowance: freeVideoAllowance(process.env), admin: ctx.isPlatformAdmin }) } };
}

const sceneSchema = z.object({ visual: z.string().trim().min(2).max(300), world: z.string().trim().max(300).optional(), vertical: z.boolean() });

/** one scene's picture from the FREE chain (free AI tiers → real photos → a designed card); never reserves credits */
export async function freeSceneImageAction(input: { locale: string; visual: string; world?: string; vertical: boolean }): Promise<ActionState<{ url: string; provider: string }>> {
  const ctx = await getOrgContext(loc(input.locale));
  if (!ctx.can("campaigns.manage") || !ctx.can("ai.use")) return { error: "errors.forbidden" };
  const p = sceneSchema.safeParse(input);
  if (!p.success) return { error: "validation.invalid" };
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return { error: "social.studio.notConfigured" };
  const { createAdminClient } = await import("@/lib/supabase/admin");
  const { data: allowed } = await createAdminClient().rpc("public_rate_limit", { p_bucket: `freevideoimg:${ctx.org.id}`, p_limit: 40, p_window_seconds: 60 });
  if (allowed === false) return { error: "ai.busy" };
  const { chainFor } = await import("@/lib/social/image-providers-core");
  const { runFreeChain } = await import("@/lib/social/image-providers");
  const chain = chainFor(process.env);
  const providers = [...chain.before, ...chain.after];
  if (!providers.length) return { error: "social.studio.notConfigured" };
  const prompt = [p.data.visual, p.data.world, "professional marketing photograph, cinematic natural light, sharp focus, rich colors, shallow depth of field, clean composition, no text, no letters, no watermark, no logo"].filter(Boolean).join(". ");
  try {
    const r = await runFreeChain(ctx.org.id, prompt, p.data.vertical ? "instagram" : "facebook", providers, 40_000);
    return { ok: true, data: { url: r.url, provider: r.provider } };
  } catch (e) {
    console.error("free scene image failed", (e as Error).message.slice(0, 200));
    return { error: "social.autoVideo.pictureFailed" };
  }
}
