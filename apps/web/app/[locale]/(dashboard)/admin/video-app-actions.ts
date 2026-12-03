"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getOrgContext } from "@/lib/auth";
import type { ActionState } from "@/lib/action-state";
import { isVideoPlatform } from "@/lib/social/video-platforms-core";

/**
 * Round 5 — platform admin: the ONE YouTube / TikTok app that serves every business ("central" = one-click connect
 * for customers, no keys on their side). The secret is stored only as an AES-GCM ciphertext (platform_apps.secret_enc)
 * and never comes back to the browser. Switching the mode never disconnects anyone: an account remembers which app
 * it was connected with (config.app).
 */
const loc = (l: string) => (l === "ar" || l === "en" ? l : "he");

const input = z.object({
  locale: z.string().max(5),
  platform: z.string(),
  mode: z.enum(["central", "per_user", "off"]),
  clientId: z.string().trim().max(300).optional(),
  /** empty = keep the stored secret */
  clientSecret: z.string().trim().max(300).optional(),
  audited: z.boolean().optional(),
});

export async function saveVideoPlatformAppAction(raw: z.input<typeof input>): Promise<ActionState> {
  const locale = loc(String(raw.locale));
  const ctx = await getOrgContext(locale);
  if (!ctx.isPlatformAdmin) return { error: "errors.forbidden" };
  const parsed = input.safeParse(raw);
  if (!parsed.success || !isVideoPlatform(parsed.data.platform)) return { error: "videoApps.invalid" };
  const d = parsed.data;
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return { error: "errors.generic" };
  const { encryptionReady, sealSecrets } = await import("@/lib/channels/secrets");
  const { createAdminClient } = await import("@/lib/supabase/admin");
  const admin = createAdminClient();
  const { data: existing } = await admin.from("platform_apps").select("client_id, secret_enc").eq("platform", d.platform).maybeSingle();
  const prev = (existing ?? null) as { client_id: string | null; secret_enc: string | null } | null;

  const clientId = d.clientId ? d.clientId : (prev?.client_id ?? null);
  let secretEnc = prev?.secret_enc ?? null;
  if (d.clientSecret) {
    if (d.clientSecret.length < 8) return { error: "videoApps.invalid" };
    if (!encryptionReady()) return { error: "integrations.channels.encryptionMissing" };
    secretEnc = sealSecrets({ client_secret: d.clientSecret });
  }
  // a one-click button that cannot work is never switched on
  if (d.mode === "central" && (!clientId || clientId.length < 8 || !secretEnc)) return { error: "videoApps.needKeys" };

  const { error } = await admin.from("platform_apps").upsert(
    { platform: d.platform, mode: d.mode, client_id: clientId, secret_enc: secretEnc, audited: Boolean(d.audited), updated_by: ctx.userId, updated_at: new Date().toISOString() },
    { onConflict: "platform" },
  );
  if (error) return { error: "videoApps.saveFailed" };
  revalidatePath(`/${locale}/admin`);
  revalidatePath(`/${locale}/integrations`);
  return { ok: true, message: d.mode === "central" ? "videoApps.savedCentral" : d.mode === "off" ? "videoApps.savedOff" : "videoApps.savedPerUser" };
}
