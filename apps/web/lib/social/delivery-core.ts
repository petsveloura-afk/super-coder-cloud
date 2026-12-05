/**
 * Smart delivery — where a post goes, why, and what the owner is told (pure, unit-tested, no I/O).
 *
 * Added on top of networks-core / errors (nothing there is changed). Four small decisions, written once:
 *
 *   1. platformHintKey      — the plain-language explanation of a failure, FOR THE NETWORK THAT FAILED.
 *                             (Before: a TikTok "unaudited app" refusal showed the Facebook permission text.)
 *   2. keepOwnerChoice      — a post the owner made for TikTok / YouTube does not silently gain Facebook / Instagram
 *                             from the autopilot's default networks when its video is attached.
 *   3. smartRerouteTargets  — an AGENT post whose chosen network could not take it (login / permission) goes on to the
 *                             connected networks that can carry it. A manual post keeps exactly what the owner chose.
 *   4. describeDelivery     — one honest word per network (published / drafts / private / needs_owner / ...).
 */
import { classifyPublishError, publishHintKey } from "./errors";
import { NETWORKS, NETWORK_LABEL, networkCanCarry, type MediaState, type Network } from "./networks-core";

const VIDEO_NETS: readonly string[] = ["tiktok", "youtube"];
const META_NETS: readonly string[] = ["facebook", "instagram"];

/** i18n key of the explanation for a failure on THIS network (null = the raw text is all there is). */
export function platformHintKey(platform: string, error?: string | null): string | null {
  const kind = classifyPublishError(error);
  if (platform === "tiktok") {
    // TikTok keeps only a few pending drafts per day for an app that is not audited yet: a full drafts box refuses new ones
    if (/spam_risk|too_many_pending|pending_share|too many pending/i.test(String(error ?? ""))) return "social.errTiktokDraftsFull";
    if (kind === "permission") return "social.errTiktokAudit";
    if (kind === "token") return "social.errVideoToken";
  } else if (platform === "youtube") {
    if (kind === "permission") return "social.errYoutubePermission";
    if (kind === "token") return "social.errVideoToken";
  }
  return publishHintKey(kind);
}

/**
 * The networks a post carries after its picture / video was attached in the background.
 * `merged` is what the existing code computed (the post's networks + the autopilot's). When the owner chose only video
 * networks, the autopilot's Facebook / Instagram are not added to that choice; added video networks are kept.
 */
export function keepOwnerChoice(original: readonly string[], merged: readonly string[]): string[] {
  const orig = [...new Set((original ?? []).map(String))];
  const out = [...new Set((merged ?? []).map(String))];
  const ownerVideoOnly = orig.length > 0 && orig.some((n) => VIDEO_NETS.includes(n)) && !orig.some((n) => META_NETS.includes(n));
  if (!ownerVideoOnly) return out;
  const kept = out.filter((n) => orig.includes(n) || VIDEO_NETS.includes(n));
  return kept.length ? kept : orig;
}

type NetResult = { ok?: boolean; error?: string; skipped?: boolean; note?: string };

export interface RerouteInput {
  source?: string | null;
  /** results of the first attempts, by network (keys starting with "_" and "telegram" are ignored) */
  attempted: Record<string, unknown>;
  connected: ReadonlySet<Network>;
  media: MediaState;
  /** env SOCIAL_SMART_REROUTE — "off" turns this extra routing off */
  mode?: string | null;
}

const realKeys = (r: Record<string, unknown>) => Object.keys(r ?? {}).filter((k) => !k.startsWith("_") && k !== "telegram");

/**
 * Extra routing, deliberately narrow:
 *   • only a post written by an agent / the autopilot (a manual post goes exactly where its owner chose);
 *   • only when NOTHING was published and every attempted network is either not connected or needs the owner
 *     (login / permission) — a temporary error is retried instead, a video saved to TikTok drafts is already safe;
 *   • only to connected networks that were not tried and can carry the post as it is.
 */
export function smartRerouteTargets(inp: RerouteInput): { targets: Network[]; reason: "owner_action" | null } {
  const none = { targets: [] as Network[], reason: null };
  if (String(inp.mode ?? "").trim().toLowerCase() === "off") return none;
  if (inp.source !== "agent") return none;
  const keys = realKeys(inp.attempted);
  if (!keys.length) return none;
  let ownerAction = false;
  for (const k of keys) {
    const r = (inp.attempted[k] ?? {}) as NetResult;
    if (r.ok === true) return none;
    const kind = classifyPublishError(r.error);
    if (r.skipped || kind === "not_connected") continue;
    if (kind === "permission" || kind === "token") {
      ownerAction = true;
      continue;
    }
    return none;
  }
  if (!ownerAction) return none;
  const tried = new Set(keys);
  const targets = NETWORKS.filter((n) => !tried.has(n) && inp.connected.has(n) && networkCanCarry(n, inp.media));
  return targets.length ? { targets, reason: "owner_action" } : none;
}

export type DeliveryState = "published" | "drafts" | "private" | "pending" | "not_connected" | "needs_owner" | "failed";

/** one honest state per network, from the results the publisher stored */
export function describeDelivery(results: Record<string, unknown>): Record<string, DeliveryState> {
  const out: Record<string, DeliveryState> = {};
  for (const k of realKeys(results)) {
    const r = (results[k] ?? {}) as NetResult;
    const note = String(r.note ?? "");
    const err = String(r.error ?? "");
    if (r.ok === true) out[k] = "published";
    else if (note === "tiktok_saved_to_drafts") out[k] = "drafts";
    else if (note === "private_until_audit") out[k] = "private";
    else if (note === "tiktok_pending") out[k] = "pending";
    else if (r.skipped || classifyPublishError(err) === "not_connected") out[k] = "not_connected";
    else if (["permission", "token"].includes(classifyPublishError(err))) out[k] = "needs_owner";
    else out[k] = "failed";
  }
  return out;
}

/** "TikTok, YouTube" — the networks a post was routed to on top of its own choice (empty when none) */
export function reroutedLabel(results: unknown): string {
  const list = (results as { _rerouted?: unknown } | null | undefined)?._rerouted;
  if (!Array.isArray(list)) return "";
  return [...new Set(list.map(String))].filter((n): n is Network => (NETWORKS as readonly string[]).includes(n)).map((n) => NETWORK_LABEL[n]).join(", ");
}
