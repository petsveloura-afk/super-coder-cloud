import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadAccountById } from "./accounts";
import { MAX_PUBLISH_ATTEMPTS, classifyPublishError, publishRetryDelayMs } from "./errors";

/** a post claimed as "publishing" that never finished (function cut off) is put back in the queue after this long */
const STUCK_MS = 10 * 60_000;

/** Wave 19 — scheduled social posts that are due → Facebook Page / Instagram (claimed once). */
export async function publishDuePosts(budgetMs = 20_000): Promise<{ claimed: number; published: number; failed: number; retried: number; recovered: number }> {
  const started = Date.now();
  const admin = createAdminClient();
  // wave 35: nothing stays stuck in "publishing" if a previous run was cut off
  const { data: stuck } = await admin.from("social_posts").update({ status: "scheduled", updated_at: new Date().toISOString() }).eq("status", "publishing").lt("updated_at", new Date(Date.now() - STUCK_MS).toISOString()).select("id");
  const recovered = stuck?.length ?? 0;
  const { data, error } = await admin.rpc("claim_due_social_posts", { p_limit: 10 });
  if (error) return { claimed: 0, published: 0, failed: 0, retried: 0, recovered };
  const rows = (data ?? []) as { id: string; organization_id: string; platforms: string[]; body: string; image_url: string | null; results?: Record<string, unknown> | null; link_url?: string | null; video_url?: string | null; cta_type?: string | null; cta_value?: string | null; first_comment?: string | null; source?: string | null }[];
  // hygiene (additive): what an AI agent wrote goes out as plain text — networks print markdown ("**bold**") literally
  const { outgoingText, cleanPostBody } = await import("./post-hygiene-core");
  // wave 51 — posts with a link / button / video / first comment take the rich path (old posts: unchanged path)
  const { isRichPost } = await import("./post-core");
  const orgLang = new Map<string, string>();
  const { publishPost } = await import("@/lib/channels/meta-pages");
  let published = 0;
  let failed = 0;
  let retried = 0;
  for (const p of rows) {
    if (Date.now() - started > budgetMs) {
      await admin.from("social_posts").update({ status: "scheduled" }).eq("id", p.id);
      continue;
    }
    // hygiene guard (additive): an agent "post" that is only the employee's notes / a report about a post never goes out —
    // it goes back to the owner as a draft with the reason (nothing is deleted)
    if (p.source === "agent" && !cleanPostBody(p.body).ok) {
      await admin.from("social_posts").update({ status: "draft", results: { ...(p.results ?? {}), hygiene: "not_a_post" } }).eq("id", p.id);
      continue;
    }
    // wave A1 (additive): an agent post that is not ready for customers (unfilled placeholder, raw JSON, leaked instructions…) is held as a
    // draft with the reason — OUTBOUND_GUARD=off|clean disables the hold (default enforce)
    if (p.source === "agent") {
      try {
        const { assessCustomerText, outboundGuardMode, heldRecord } = await import("@/lib/ai/outbound-guard-core");
        if (outboundGuardMode(process.env.OUTBOUND_GUARD) === "enforce") {
          const a = assessCustomerText(outgoingText(p.body, "agent"));
          if (!a.ok) {
            await admin.from("social_posts").update({ status: "draft", results: { ...(p.results ?? {}), hygiene: "not_ready", held: heldRecord(a, p.body) } }).eq("id", p.id);
            continue;
          }
        }
      } catch {
        /* the post continues as before */
      }
    }
    const { data: accs } = await admin.from("channel_accounts").select("id, kind").eq("organization_id", p.organization_id).in("kind", ["messenger", "instagram"]);
    const byKind = new Map(((accs ?? []) as { id: string; kind: string }[]).map((a) => [a.kind, a.id]));
    const results: Record<string, unknown> = {};
    let ok = 0;
    // wave 63: one attempt per network (the same code as before, now callable again for the smart fallback below)
    const attempt = async (platform: "facebook" | "instagram"): Promise<void> => {
      // round 3 (additive): YouTube / TikTok are published by their own module — scheduling, retries and the
      // published / partial / failed status below are shared with every other platform
      if ((platform as string) === "youtube" || (platform as string) === "tiktok") {
        const { publishVideoPlatform } = await import("./video-publish");
        const vr = await publishVideoPlatform(p, platform as unknown as "youtube" | "tiktok", outgoingText(p.body, p["source"]));
        results[platform] = vr;
        if (vr.ok) ok++;
        return;
      }
      const accId = byKind.get(platform === "instagram" ? "instagram" : "messenger");
      const acc = accId ? await loadAccountById(accId) : null;
      if (!acc?.secrets.page_token) {
        results[platform] = { ok: false, error: "not_connected" };
        return;
      }
      let r: { ok: boolean; id?: string; error?: string };
      if (isRichPost(p)) {
        if (!orgLang.has(p.organization_id)) {
          const { data: org } = await admin.from("organizations").select("locale").eq("id", p.organization_id).maybeSingle();
          orgLang.set(p.organization_id, String((org as { locale?: string } | null)?.locale ?? "he"));
        }
        const { publishRichPost } = await import("@/lib/channels/meta-pages");
        r = await publishRichPost({
          platform,
          pageId: acc.config.page_id ?? "",
          igId: acc.config.ig_id ?? null,
          igUsername: acc.config.username || null,
          pageToken: acc.secrets.page_token,
          text: outgoingText(p.body, p.source),
          imageUrl: p.image_url,
          videoUrl: p.video_url ?? null,
          linkUrl: p.link_url ?? null,
          cta: p.cta_type ? { type: p.cta_type, value: p.cta_value ?? null } : null,
          firstComment: p.first_comment ?? null,
          lang: orgLang.get(p.organization_id) ?? "he",
        });
      } else {
        r = await publishPost({ platform, pageId: acc.config.page_id ?? "", igId: acc.config.ig_id ?? null, pageToken: acc.secrets.page_token, text: outgoingText(p.body, p.source), imageUrl: p.image_url });
      }
      results[platform] = r.ok ? r : { ...r, kind: classifyPublishError(r.error) };
      if (r.ok) ok++;
    };
    for (const platform of p.platforms as ("facebook" | "instagram")[]) await attempt(platform);
    // wave 63 — smart: a network that is not connected never makes the post fail. If NONE of the chosen networks is connected, the post goes to the
    // connected networks that can carry it as it is (picture / video); the networks that were skipped are kept in the result, marked as skipped.
    const notConnectedNow = () => Object.entries(results).filter(([, r]) => (r as { ok?: boolean; error?: string }).ok === false && /not_connected/i.test(String((r as { error?: string }).error ?? "")));
    if (ok === 0 && notConnectedNow().length === p.platforms.length) {
      try {
        const { NETWORKS, connectedNetworks, networkCanCarry } = await import("./networks-core");
        const { data: all } = await admin.from("channel_accounts").select("kind, status").eq("organization_id", p.organization_id).in("kind", ["messenger", "instagram", "tiktok", "youtube"]);
        const have = connectedNetworks((all ?? []) as { kind: string; status?: string | null }[]);
        const media = { hasImage: Boolean(p.image_url), hasVideo: Boolean(p.video_url) };
        const tried = new Set<string>(p.platforms);
        for (const n of NETWORKS) {
          if (tried.has(n) || !have.has(n) || !networkCanCarry(n, media)) continue;
          await attempt(n as "facebook" | "instagram");
          (results as Record<string, unknown>)._rerouted = [...(((results as Record<string, unknown>)._rerouted as string[] | undefined) ?? []), n];
        }
      } catch {
        /* the post continues as before */
      }
    }
    // smart delivery (additive): an agent / autopilot post whose chosen network needs the owner (login / permission — e.g. TikTok not audited yet)
    // goes on to the connected networks that can carry it as it is. Manual posts keep exactly what the owner chose.
    // SOCIAL_SMART_REROUTE=off disables this extra step.
    if (ok === 0) {
      try {
        const { smartRerouteTargets } = await import("./delivery-core");
        const { connectedNetworks: connectedNow } = await import("./networks-core");
        const { data: all2 } = await admin.from("channel_accounts").select("kind, status").eq("organization_id", p.organization_id).in("kind", ["messenger", "instagram", "tiktok", "youtube"]);
        const plan = smartRerouteTargets({
          source: p.source,
          attempted: results,
          connected: connectedNow((all2 ?? []) as { kind: string; status?: string | null }[]),
          media: { hasImage: Boolean(p.image_url), hasVideo: Boolean(p.video_url) },
          mode: process.env.SOCIAL_SMART_REROUTE,
        });
        for (const n of plan.targets) {
          await attempt(n as "facebook" | "instagram");
          (results as Record<string, unknown>)._rerouted = [...(((results as Record<string, unknown>)._rerouted as string[] | undefined) ?? []), n];
        }
        if (plan.targets.length) (results as Record<string, unknown>)._reroute_reason = plan.reason;
      } catch {
        /* the post continues as before */
      }
    }
    // networks that are simply not connected are skipped, not failed: they do not count against the post
    for (const [k] of notConnectedNow()) results[k] = { ...(results[k] as object), skipped: true, kind: "not_connected" };
    // wave 61: the same post also goes to the business's Telegram channel (extra destination — never changes the status)
    const tgChat = (p as { telegram_chat?: string | null }).telegram_chat;
    if (tgChat && ok > 0 && !(p.results as { telegram?: { ok?: boolean } } | null | undefined)?.telegram?.ok) {
      const { publishTelegram } = await import("./brain");
      results.telegram = await publishTelegram(p.organization_id, tgChat, { body: outgoingText(p.body, p.source), image_url: p.image_url, video_url: p.video_url ?? null }).catch((e) => ({ ok: false, error: (e as Error).message }));
    }
    // wave 63: skipped (not connected) networks do not count against the post; with nothing connected anywhere it still ends "failed" with the reason
    const attemptedKeys = Object.keys(results).filter((k) => !k.startsWith("_") && k !== "telegram");
    const countable = attemptedKeys.filter((k) => !(results[k] as { skipped?: boolean }).skipped).length;
    const status = countable === 0 ? "failed" : ok === countable ? "published" : ok > 0 ? "partial" : "failed";
    // smart delivery (additive): one honest state per network, shown on the post card (never changes the status)
    try {
      const { describeDelivery } = await import("./delivery-core");
      (results as Record<string, unknown>)._delivery = describeDelivery(results);
    } catch {
      /* the post continues as before */
    }
    const attempts = Number((p.results as { _attempts?: number } | null | undefined)?._attempts ?? 0) + 1;
    const failedKinds = Object.values(results).filter((r) => (r as { ok?: boolean; skipped?: boolean }).ok === false && !(r as { skipped?: boolean }).skipped).map((r) => (r as { kind?: string }).kind);
    // temporary trouble on every platform → try again in a few minutes (never when something was already posted: no duplicates)
    if (status === "failed" && failedKinds.length > 0 && failedKinds.every((k) => k === "transient") && attempts < MAX_PUBLISH_ATTEMPTS) {
      retried++;
      await admin.from("social_posts").update({ status: "scheduled", scheduled_at: new Date(Date.now() + publishRetryDelayMs(attempts)).toISOString(), results: { ...results, _attempts: attempts }, updated_at: new Date().toISOString() }).eq("id", p.id);
      continue;
    }
    if (ok) published++;
    else failed++;
    await admin.from("social_posts").update({ status, results: { ...results, _attempts: attempts }, updated_at: new Date().toISOString() }).eq("id", p.id);
  }
  return { claimed: rows.length, published, failed, retried, recovered };
}
