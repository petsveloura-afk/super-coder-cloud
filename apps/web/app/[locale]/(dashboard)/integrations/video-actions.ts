"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getOrgContext } from "@/lib/auth";
import type { ActionState } from "@/lib/action-state";
import { isVideoPlatform } from "@/lib/social/video-platforms-core";

/**
 * Round 3 — the business's OWN TikTok / YouTube app keys (the per-user model). The keys are stored only as an
 * AES-GCM ciphertext in the business's channel account; they never come back to the browser. Connecting then goes
 * through /api/oauth/{youtube|tiktok}/start. When the platform admin runs a central app, none of this is needed.
 */
const loc = (l: string) => (l === "ar" || l === "en" ? l : "he");

const ownApp = z.object({
  locale: z.string().max(5),
  platform: z.string(),
  clientId: z.string().trim().min(8).max(300),
  clientSecret: z.string().trim().min(8).max(300),
  /** the business says its own app / project passed the platform's audit (posts may then be public) */
  audited: z.boolean().optional(),
  /** TikTok Business API id (comments) — only after TikTok approved the business's app */
  businessId: z.string().trim().max(120).optional(),
});

export async function saveVideoOwnAppAction(input: z.input<typeof ownApp>): Promise<ActionState> {
  const locale = loc(String(input.locale));
  const ctx = await getOrgContext(locale);
  if (!ctx.can("integrations.manage")) return { error: "errors.forbidden" };
  const parsed = ownApp.safeParse(input);
  if (!parsed.success || !isVideoPlatform(parsed.data.platform)) return { error: "integrations.video.invalid" };
  const d = parsed.data;
  const platform = d.platform as "youtube" | "tiktok";
  const { encryptionReady } = await import("@/lib/channels/secrets");
  if (!encryptionReady()) return { error: "integrations.channels.encryptionMissing" };
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return { error: "errors.generic" };
  const { resolvePlatformModel, loadVideoAccount, saveVideoAccount } = await import("@/lib/social/video-accounts");
  const m = await resolvePlatformModel(platform);
  if (m.model === "off") return { error: "integrations.video.off" };
  const existing = await loadVideoAccount(ctx.org.id, platform);
  const sameApp = existing?.secrets.client_id === d.clientId;
  // a different app invalidates the tokens of the old one: the business connects again
  const secrets: Record<string, string> = sameApp ? { ...existing!.secrets, client_secret: d.clientSecret } : { client_id: d.clientId, client_secret: d.clientSecret };
  const config: Record<string, string> = { ...(sameApp ? existing!.config : {}), app: "own", ...(d.audited ? { audited: "1" } : {}), ...(d.businessId ? { business_id: d.businessId } : {}) };
  if (!d.audited) delete config.audited;
  const r = await saveVideoAccount({ orgId: ctx.org.id, userId: ctx.userId, platform, name: platform === "youtube" ? "YouTube" : "TikTok", status: sameApp && secrets.refresh_token ? "active" : "disabled", config, secrets });
  if (!r.ok) return { error: "integrations.video.saveFailed" };
  revalidatePath(`/${locale}/integrations`);
  return { ok: true };
}

/** disconnect: tokens are deleted, the app keys stay (so reconnecting is one click); posts and comments already stored stay */
export async function disconnectVideoAction(input: { locale: string; platform: string }): Promise<ActionState> {
  const locale = loc(String(input.locale));
  const ctx = await getOrgContext(locale);
  if (!ctx.can("integrations.manage")) return { error: "errors.forbidden" };
  if (!isVideoPlatform(input.platform)) return { error: "integrations.video.invalid" };
  const { loadVideoAccount, saveVideoAccount } = await import("@/lib/social/video-accounts");
  const acc = await loadVideoAccount(ctx.org.id, input.platform);
  if (!acc) return { ok: true };
  const keep: Record<string, string> = {};
  if (acc.secrets.client_id) keep.client_id = acc.secrets.client_id;
  if (acc.secrets.client_secret) keep.client_secret = acc.secrets.client_secret;
  const config = { ...acc.config };
  delete config.last_comment_ms;
  const r = await saveVideoAccount({ orgId: ctx.org.id, userId: null, platform: input.platform, name: acc.config.channel_title ?? input.platform, status: "disabled", config, secrets: keep });
  if (!r.ok) return { error: "integrations.video.saveFailed" };
  revalidatePath(`/${locale}/integrations`);
  return { ok: true };
}

/** the same disconnect for the confirm button of the connection tiles (it submits a FormData); the caller is checked here too */
export async function disconnectVideoFormAction(fd: FormData): Promise<ActionState> {
  const locale = loc(String(fd.get("locale") ?? "he"));
  const ctx = await getOrgContext(locale);
  if (!ctx.can("integrations.manage")) return { error: "errors.forbidden" };
  return disconnectVideoAction({ locale, platform: String(fd.get("platform") ?? "") });
}
