import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { commentIntent } from "@/lib/channels/meta-pages-core";
import { runAISystem } from "@/lib/ai/run-system";
import { loadSocialSettings } from "./comments";
import { freshAccessToken, saveVideoAccount, type VideoAccount } from "./video-accounts";
import { freshComments, type NormalizedComment, type VideoPlatform } from "./video-platforms-core";

/**
 * Round 3 — TikTok / YouTube comments into the SAME comments board as Facebook / Instagram:
 *   stored once (record_social_comment, which also fires the "social.comment" automation trigger),
 *   spam is held for review (when enabled), the agent drafts a short public reply in the business's voice,
 *   and the reply is published when auto-reply is on (never for complaints; never under a reply, only under top-level comments).
 * Settings are the existing social_settings — nothing new to configure.
 */
const PLATFORM_NAME: Record<VideoPlatform, string> = { youtube: "YouTube", tiktok: "TikTok" };
/** first sync of an account looks back this far only, so connecting never floods the board or auto-replies to old comments */
const FIRST_SYNC_LOOKBACK_MS = 3 * 86_400_000;
/** a business syncs at most this often (YouTube quota is per Google Cloud project) */
const MIN_SYNC_GAP_MS = 8 * 60_000;
/** central mode: all businesses share one project, so the day is budgeted (1 unit per list call) */
const CENTRAL_DAILY_LIST_CALLS = 8_000;

async function centralBudgetOk(): Promise<boolean> {
  try {
    const day = new Date().toISOString().slice(0, 10);
    const { data } = await createAdminClient().rpc("public_rate_limit", { p_bucket: `yt:list:${day}`, p_limit: CENTRAL_DAILY_LIST_CALLS, p_window_seconds: 86_400 });
    return data !== false;
  } catch {
    return true;
  }
}

export async function handleVideoComment(acc: VideoAccount, token: string, c: NormalizedComment): Promise<"stored" | "duplicate" | "skipped"> {
  const orgId = acc.organizationId;
  const admin = createAdminClient();
  // our own channel's replies are not customer comments
  if (acc.config.channel_id && c.authorId === acc.config.channel_id) return "skipped";
  const intent = commentIntent(c.body);
  const { data: rec } = await admin.rpc("record_social_comment", {
    p_org: orgId,
    p_platform: c.platform,
    p_comment_id: c.commentId,
    p_post_id: c.postId,
    p_parent_id: c.parentId,
    p_author_id: c.authorId,
    p_author_name: c.authorName,
    p_body: c.body,
    p_sentiment: intent,
  });
  const r = (rec ?? {}) as { ok?: boolean; duplicate?: boolean; id?: string };
  if (!r.ok || !r.id) return "skipped";
  if (r.duplicate) return "duplicate";
  const settings = await loadSocialSettings(orgId);
  const api = await import("./video-api");

  if (intent === "spam" && settings.hide_spam && c.platform === "youtube") {
    const h = await api.youtubeModerate(token, c.commentId, "heldForReview");
    if (h.ok) await admin.from("social_comments").update({ status: "hidden" }).eq("id", r.id);
    return "stored";
  }
  if (!settings.comment_drafts) return "stored";
  const { data: agent } = await admin.from("ai_agents").select("id, name, instructions, language, provider, model").eq("organization_id", orgId).eq("enabled", true).order("created_at").limit(1).maybeSingle();
  if (!agent) return "stored";
  const { data: org } = await admin.from("organizations").select("name").eq("id", orgId).maybeSingle();
  const system = [
    `You manage the ${PLATFORM_NAME[c.platform]} comments of "${(org?.name as string | undefined) ?? ""}". Business information:\n${String(agent.instructions ?? "").slice(0, 4000)}`,
    settings.brand_voice ? `Brand voice: ${settings.brand_voice.slice(0, 600)}` : "",
    "Write ONE short public reply (max 2 sentences) in the commenter's language. Warm, human, on-brand. Never invent prices or facts that are not in the business information; for prices/details invite them to message the business. For complaints: apologise and invite them to contact the business directly. No hashtags. Output only the reply.",
  ].filter(Boolean).join("\n\n");
  const out = await runAISystem({ orgId, feature: "social", agentId: agent.id as string, provider: agent.provider as "openai" | "anthropic" | "gemini", model: agent.model as string, system, messages: [{ role: "user", content: `${c.authorName ?? "Someone"} commented: ${c.body.slice(0, 1500)}` }], temperature: 0.6, maxTokens: 200 });
  if (!out.ok || !out.text.trim()) return "stored";
  const draft = out.text.trim().replace(/^["“]|["”]$/g, "").slice(0, c.platform === "tiktok" ? 150 : 1000);
  await admin.from("social_comments").update({ ai_draft: draft }).eq("id", r.id);
  if (settings.comment_auto_reply && intent !== "negative" && !c.parentId) {
    const rep = c.platform === "youtube" ? await api.youtubeReply(token, c.commentId, draft) : acc.config.business_id && c.postId ? await api.tiktokReply(token, acc.config.business_id, c.postId, c.commentId, draft) : { ok: false };
    if (rep.ok) await admin.from("social_comments").update({ status: "auto_replied", reply_text: draft, replied_at: new Date().toISOString() }).eq("id", r.id);
  }
  return "stored";
}

async function syncYoutube(acc: VideoAccount, deadline: number): Promise<{ stored: number; error?: string }> {
  const t = await freshAccessToken(acc);
  if (!t.ok || !t.token) return { stored: 0, error: t.error };
  const channelId = acc.config.channel_id;
  if (!channelId) return { stored: 0, error: "no_channel" };
  const now = Date.now();
  const since = Number(acc.config.last_comment_ms) || now - FIRST_SYNC_LOOKBACK_MS;
  const api = await import("./video-api");
  const all: NormalizedComment[] = [];
  let page: string | undefined;
  for (let i = 0; i < 2 && Date.now() < deadline; i++) {
    if (acc.config.app === "central" && !(await centralBudgetOk())) return { stored: 0, error: "central_quota_budget" };
    const r = await api.youtubeListComments(t.token, channelId, page);
    if (!r.ok) return { stored: 0, error: r.error };
    all.push(...r.comments);
    const oldestOnPage = Math.min(...r.comments.map((c) => c.publishedAt ?? now));
    if (!r.next || oldestOnPage <= since) break;
    page = r.next;
  }
  const fresh = freshComments(all, since);
  let stored = 0;
  let newest = since;
  for (const c of fresh) {
    if (Date.now() > deadline) break;
    const res = await handleVideoComment(acc, t.token, c).catch(() => "skipped" as const);
    if (res === "stored") stored++;
    newest = Math.max(newest, c.publishedAt ?? newest);
  }
  await saveVideoAccount({ orgId: acc.organizationId, userId: null, platform: "youtube", name: acc.config.channel_title ?? "YouTube", status: "active", config: { ...acc.config, last_comment_ms: String(newest), last_sync_ms: String(now) }, secrets: acc.secrets });
  return { stored };
}

/**
 * TikTok comments exist only in TikTok's separate Business API (approval by TikTok). Until the business has entered
 * its approved business id the account is skipped with a clear reason. UNVERIFIED against a live approved app.
 */
async function syncTiktok(acc: VideoAccount, deadline: number): Promise<{ stored: number; error?: string }> {
  const businessId = acc.config.business_id;
  if (!businessId) return { stored: 0, error: "business_api_not_enabled" };
  const t = await freshAccessToken(acc);
  if (!t.ok || !t.token) return { stored: 0, error: t.error };
  const admin = createAdminClient();
  const { data: posts } = await admin.from("social_posts").select("results").eq("organization_id", acc.organizationId).contains("platforms", ["tiktok"]).in("status", ["published", "partial"]).order("scheduled_at", { ascending: false }).limit(10);
  const videoIds = ((posts ?? []) as { results?: { tiktok?: { video_id?: string } } | null }[]).map((p) => p.results?.tiktok?.video_id).filter((v): v is string => Boolean(v));
  const api = await import("./video-api");
  const now = Date.now();
  const since = Number(acc.config.last_comment_ms) || now - FIRST_SYNC_LOOKBACK_MS;
  let stored = 0;
  let newest = since;
  for (const vid of videoIds) {
    if (Date.now() > deadline) break;
    const r = await api.tiktokListComments(t.token, businessId, vid);
    if (!r.ok) return { stored, error: r.error };
    for (const c of freshComments(r.comments, since)) {
      const res = await handleVideoComment(acc, t.token, c).catch(() => "skipped" as const);
      if (res === "stored") stored++;
      newest = Math.max(newest, c.publishedAt ?? newest);
    }
  }
  await saveVideoAccount({ orgId: acc.organizationId, userId: null, platform: "tiktok", name: acc.config.channel_title ?? "TikTok", status: "active", config: { ...acc.config, last_comment_ms: String(newest), last_sync_ms: String(now) }, secrets: acc.secrets });
  return { stored };
}

/** the cron: every connected YouTube / TikTok account, oldest sync first, inside the time budget */
export async function syncVideoComments(budgetMs = 40_000): Promise<{ accounts: number; synced: number; stored: number; skipped: number; errors: string[] }> {
  const started = Date.now();
  const deadline = started + budgetMs;
  const admin = createAdminClient();
  const { data } = await admin.from("channel_accounts").select("id, organization_id, kind, status, config, secret_enc").in("kind", ["youtube", "tiktok"]).eq("status", "active").limit(200);
  const { openSecrets } = await import("@/lib/channels/secrets");
  const rows = ((data ?? []) as { id: string; organization_id: string; kind: VideoPlatform; status: string; config: Record<string, string> | null; secret_enc: string | null }[])
    .map((r): VideoAccount => {
      let secrets: Record<string, string> = {};
      try {
        secrets = openSecrets(r.secret_enc);
      } catch {
        secrets = {};
      }
      return { id: r.id, organizationId: r.organization_id, platform: r.kind, status: r.status, config: r.config ?? {}, secrets };
    })
    .sort((a, b) => Number(a.config.last_sync_ms ?? 0) - Number(b.config.last_sync_ms ?? 0));
  const out = { accounts: rows.length, synced: 0, stored: 0, skipped: 0, errors: [] as string[] };
  for (const acc of rows) {
    if (Date.now() > deadline - 3_000) break;
    if (Date.now() - Number(acc.config.last_sync_ms ?? 0) < MIN_SYNC_GAP_MS) {
      out.skipped++;
      continue;
    }
    const r = await (acc.platform === "youtube" ? syncYoutube(acc, deadline) : syncTiktok(acc, deadline)).catch((e) => ({ stored: 0, error: (e as Error).message }));
    if ("error" in r && r.error) {
      out.errors.push(`${acc.platform}:${r.error}`.slice(0, 80));
      // an unlinked / unapproved account is not retried every minute
      await admin.from("channel_accounts").update({ config: { ...acc.config, last_sync_ms: String(Date.now()) } }).eq("id", acc.id);
    } else out.synced++;
    out.stored += r.stored;
  }
  return out;
}
