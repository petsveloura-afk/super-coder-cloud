"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getOrgContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { dbErrorKey, type ActionState } from "@/lib/action-state";

/**
 * Wave 19 — one-click connections (Facebook Page + Instagram with one Meta login).
 * The popup gives a code; the Pages (and their tokens) never reach the browser: when the
 * business manages several Pages, the list comes back sealed (AES-GCM, 10 minutes) and the
 * chosen Page is opened on the server.
 */
const loc = (l: string) => (l === "ar" || l === "en" ? l : "he");

export interface MetaPageChoice {
  id: string;
  name: string;
  instagram: string | null;
}

export async function connectMetaPagesAction(input: { locale: string; code: string; redirectUri?: string }): Promise<ActionState<{ choose?: MetaPageChoice[]; sealed?: string }>> {
  const locale = loc(input.locale);
  const ctx = await getOrgContext(locale);
  if (!ctx.can("integrations.manage")) return { error: "errors.forbidden" };
  if (!z.string().trim().min(10).max(2000).safeParse(input.code).success) return { error: "integrations.meta.cancelled" };
  const { encryptionReady, sealSecrets } = await import("@/lib/channels/secrets");
  if (!encryptionReady()) return { error: "integrations.channels.encryptionMissing" };
  const { pagesFromLoginCode } = await import("@/lib/channels/meta-pages");
  const r = await pagesFromLoginCode(input.code.trim(), input.redirectUri);
  if (!r.ok) return { error: "integrations.meta.failed", messageParams: { detail: r.error ?? "" } };
  if (!r.pages.length) return { error: "integrations.meta.noPages" };
  if (input.redirectUri && r.pages.length > 8) r.pages = r.pages.slice(0, 8);
  if (r.pages.length === 1) return savePage<{ choose?: MetaPageChoice[]; sealed?: string }>(locale, ctx.org.id, ctx.userId, r.pages[0]!);
  const sealed = sealSecrets({ pages: JSON.stringify(r.pages), at: String(Date.now()), org: ctx.org.id });
  return { ok: true, data: { choose: r.pages.map((p) => ({ id: p.id, name: p.name, instagram: p.instagram?.username ?? (p.instagram ? "Instagram" : null) })), sealed } };
}

export async function chooseMetaPageAction(input: { locale: string; sealed: string; pageId: string }): Promise<ActionState> {
  const locale = loc(input.locale);
  const ctx = await getOrgContext(locale);
  if (!ctx.can("integrations.manage")) return { error: "errors.forbidden" };
  if (!/^\d{3,40}$/.test(input.pageId)) return { error: "validation.invalidId" };
  const { openSecrets } = await import("@/lib/channels/secrets");
  let pages: { id: string; name: string; token: string; instagram: { id: string; username: string | null } | null }[] = [];
  let ownApp = "";
  let profile: { id: string; name: string; via?: string } | null = null;
  try {
    const box = openSecrets(input.sealed);
    if (box.org !== ctx.org.id || Date.now() - Number(box.at) > 10 * 60_000) return { error: "integrations.meta.expired" };
    pages = JSON.parse(box.pages ?? "[]");
    ownApp = box.own_app ?? "";
    // connected by link / QR: the Facebook profile that approved travels sealed with the Pages
    if (/^\d{3,40}$/.test(box.profile_id ?? "")) profile = { id: box.profile_id!, name: (box.profile_name ?? "").slice(0, 160), via: "device" };
  } catch {
    return { error: "integrations.meta.expired" };
  }
  const page = pages.find((p) => p.id === input.pageId);
  if (!page) return { error: "validation.invalidId" };
  // the Pages came from the business's own Meta app — stored the same way, marked with that app
  if (/^\d{5,30}$/.test(ownApp)) {
    const { saveOwnPage } = await import("@/lib/channels/meta-own-save");
    const s = await saveOwnPage(ctx.org.id, ctx.userId, page, ownApp);
    if (!s.ok) return { error: "common.error" };
    revalidatePath(`/${locale}/integrations`);
    revalidatePath(`/${locale}/inbox`);
    return { ok: true, message: s.both ? "integrations.meta.connectedBoth" : "integrations.meta.connectedPage", messageParams: { page: page.name, ig: page.instagram?.username ?? "" } };
  }
  return savePage(locale, ctx.org.id, ctx.userId, page, profile);
}

async function savePage<T = undefined>(locale: string, orgId: string, userId: string, page: { id: string; name: string; token: string; instagram: { id: string; username: string | null } | null; igIssue?: string }, profile?: { id: string; name: string; via?: string } | null): Promise<ActionState<T>> {
  const { sealSecrets } = await import("@/lib/channels/secrets");
  const { subscribePage } = await import("@/lib/channels/meta-pages");
  const sub = await subscribePage(page.id, page.token);
  const supabase = await createClient();
  const upsert = async (kind: "messenger" | "instagram", config: Record<string, string>, name: string) => {
    const row = { config, secret_enc: sealSecrets({ page_token: page.token }), status: "active", last_error: sub.ok ? null : `subscribe: ${sub.error ?? ""}`.slice(0, 500), name: name.slice(0, 120), updated_at: new Date().toISOString() };
    const { data: existing } = await supabase.from("channel_accounts").select("id").eq("organization_id", orgId).eq("kind", kind).maybeSingle();
    return existing
      ? supabase.from("channel_accounts").update(row).eq("id", existing.id).eq("organization_id", orgId)
      : supabase.from("channel_accounts").insert({ ...row, organization_id: orgId, kind, created_by: userId });
  };
  // a Page without Instagram remembers why, so the integrations screen can show the exact fix (or the direct Instagram sign-in)
  const m = await upsert("messenger", { page_id: page.id, page_name: page.name, mode: "business_login", ...(profile?.id ? { fb_user_id: profile.id, fb_user_name: profile.name, ...(profile.via ? { via: profile.via } : {}) } : {}), ...(page.instagram ? {} : { ig_issue: page.igIssue ?? "not_linked" }) }, page.name || "Messenger");
  if (m.error) return { error: dbErrorKey(m.error) };
  // an Instagram account the business connected DIRECTLY (Instagram Login) is its own choice — the Facebook flow never replaces it
  const { data: direct } = await supabase.from("channel_accounts").select("id, config").eq("organization_id", orgId).eq("kind", "instagram").maybeSingle();
  const keepDirect = (direct?.config as { mode?: string } | null)?.mode === "instagram_login";
  if (page.instagram && !keepDirect) {
    const ig = await upsert("instagram", { ig_id: page.instagram.id, username: page.instagram.username ?? "", page_id: page.id, mode: "business_login" }, page.instagram.username ? `@${page.instagram.username}` : "Instagram");
    if (ig.error) return { error: dbErrorKey(ig.error) };
  }
  revalidatePath(`/${locale}/integrations`);
  revalidatePath(`/${locale}/inbox`);
  return { ok: true, message: page.instagram ? "integrations.meta.connectedBoth" : "integrations.meta.connectedPage", messageParams: { page: page.name, ig: page.instagram?.username ?? "" } };
}

export async function disconnectMetaPagesAction(fd: FormData): Promise<ActionState> {
  const locale = loc(String(fd.get("locale") ?? "he"));
  const ctx = await getOrgContext(locale);
  if (!ctx.can("integrations.manage")) return { error: "errors.forbidden" };
  const supabase = await createClient();
  const { data: acc } = await supabase.from("channel_accounts").select("id, config").eq("organization_id", ctx.org.id).eq("kind", "messenger").maybeSingle();
  if (acc) {
    const { loadAccountById } = await import("@/lib/social/accounts");
    const full = await loadAccountById(acc.id as string);
    if (full?.secrets.page_token && full.config.page_id) {
      const { unsubscribePage } = await import("@/lib/channels/meta-pages");
      await unsubscribePage(full.config.page_id, full.secrets.page_token).catch(() => undefined);
    }
  }
  // the Page and the Instagram that came with it go; an Instagram connected DIRECTLY stays (it has its own disconnect)
  const { error } = await supabase.from("channel_accounts").delete().eq("organization_id", ctx.org.id).eq("kind", "messenger");
  if (error) return { error: dbErrorKey(error) };
  const { data: ig } = await supabase.from("channel_accounts").select("id, config").eq("organization_id", ctx.org.id).eq("kind", "instagram").maybeSingle();
  if (ig && (ig.config as { mode?: string } | null)?.mode !== "instagram_login") {
    const { error: e2 } = await supabase.from("channel_accounts").delete().eq("id", ig.id as string).eq("organization_id", ctx.org.id);
    if (e2) return { error: dbErrorKey(e2) };
  }
  revalidatePath(`/${locale}/integrations`);
  return { ok: true, message: "integrations.channels.disconnected" };
}

/* ------------------------------------------------------------------ connect by link / QR (Facebook Login for Devices) */

export interface MetaDeviceStart {
  /** "ABCD-1234" */
  userCode: string;
  /** the link the QR encodes (Facebook's device page with the code filled in) */
  link: string;
  /** the plain device page, for typing the code by hand */
  page: string;
  /** when the code stops working (ms since epoch) */
  expiresAt: number;
  /** seconds between polls */
  interval: number;
  /** the encrypted device code — comes back with every poll, never readable in the browser */
  sealed: string;
}

export type MetaDevicePoll = {
  state: "pending" | "slow" | "expired" | "declined" | "connected" | "choose";
  choose?: MetaPageChoice[];
  sealed?: string;
  profile?: string;
};

/** Starts a device login: returns the code, the link and the data for the QR. */
export async function startMetaDeviceLoginAction(input: { locale: string }): Promise<ActionState<MetaDeviceStart>> {
  const locale = loc(input.locale);
  const ctx = await getOrgContext(locale);
  if (!ctx.can("integrations.manage")) return { error: "errors.forbidden" };
  const { encryptionReady, sealSecrets } = await import("@/lib/channels/secrets");
  if (!encryptionReady()) return { error: "integrations.channels.encryptionMissing" };
  const { metaDeviceConfigured, deviceLoginStart } = await import("@/lib/channels/meta-pages");
  if (!metaDeviceConfigured()) return { error: "metaDevice.notConfigured" };
  const { deviceQrTarget, prettyUserCode } = await import("@/lib/channels/meta-device-core");
  const r = await deviceLoginStart();
  if (!r.ok) return { error: "integrations.meta.failed", messageParams: { detail: r.error } };
  const expiresAt = Date.now() + r.start.expiresIn * 1000;
  const sealed = sealSecrets({ code: r.start.code, org: ctx.org.id, exp: String(expiresAt), kind: "device" });
  return { ok: true, data: { userCode: prettyUserCode(r.start.userCode), link: deviceQrTarget(r.start), page: r.start.verificationUri, expiresAt, interval: r.start.interval, sealed } };
}

/** One poll of a device login. Once the person approves on the phone, the Pages are opened (and saved) on the server. */
export async function pollMetaDeviceLoginAction(input: { locale: string; sealed: string }): Promise<ActionState<MetaDevicePoll>> {
  const locale = loc(input.locale);
  const ctx = await getOrgContext(locale);
  if (!ctx.can("integrations.manage")) return { error: "errors.forbidden" };
  const { encryptionReady, openSecrets, sealSecrets } = await import("@/lib/channels/secrets");
  if (!encryptionReady()) return { error: "integrations.channels.encryptionMissing" };
  let code = "";
  try {
    const box = openSecrets(input.sealed);
    if (box.kind !== "device" || box.org !== ctx.org.id) return { error: "integrations.meta.expired" };
    if (Date.now() > Number(box.exp)) return { ok: true, data: { state: "expired" } };
    code = box.code ?? "";
  } catch {
    return { error: "integrations.meta.expired" };
  }
  const { deviceLoginPoll, longLivedUserToken, facebookProfileOf, pagesFromUserToken } = await import("@/lib/channels/meta-pages");
  const poll = await deviceLoginPoll(code);
  if (poll.state === "pending" || poll.state === "slow" || poll.state === "expired" || poll.state === "declined") return { ok: true, data: { state: poll.state } };
  if (poll.state === "error") return { error: "integrations.meta.failed", messageParams: { detail: poll.detail } };
  // approved: user token → the profile + the Pages it shares
  const userToken = await longLivedUserToken(poll.token);
  const [profile, r] = await Promise.all([facebookProfileOf(userToken), pagesFromUserToken(userToken)]);
  if (!r.ok) return { error: "integrations.meta.failed", messageParams: { detail: r.error ?? "" } };
  if (!r.pages.length) return { error: "integrations.meta.noPages" };
  const prof = profile ? { ...profile, via: "device" } : null;
  if (r.pages.length === 1) {
    const saved = await savePage<MetaDevicePoll>(loc(input.locale), ctx.org.id, ctx.userId, r.pages[0]!, prof);
    if (saved.error) return saved;
    return { ok: true, message: saved.message, messageParams: saved.messageParams, data: { state: "connected", profile: profile?.name ?? "" } };
  }
  const pages = r.pages.slice(0, 8);
  const sealed = sealSecrets({ pages: JSON.stringify(pages), at: String(Date.now()), org: ctx.org.id, ...(profile ? { profile_id: profile.id, profile_name: profile.name } : {}) });
  return { ok: true, data: { state: "choose", sealed, profile: profile?.name ?? "", choose: pages.map((p) => ({ id: p.id, name: p.name, instagram: p.instagram?.username ?? (p.instagram ? "Instagram" : null) })) } };
}
