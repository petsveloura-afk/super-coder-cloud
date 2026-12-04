/**
 * Social networks — ONE shared brain (pure, unit-tested, no I/O, no imports).
 *
 * Every part of the platform that posts (the AI Operator, the marketing / content agents, the smart team, the
 * autopilot, the post editor) asks this module the same three questions, so they all behave the same way:
 *
 *   1. which networks exist and what does each one need           → NETWORKS, NETWORK_NEEDS
 *   2. which networks did the person / the instruction ask for     → parseNetworks (he / en / ar, "all networks")
 *   3. where does this post actually go                            → resolvePostTargets
 *
 * Rules (the owner's logic, written once):
 *   • A network that is named explicitly is ALWAYS kept — if it is not connected yet the publisher reports
 *     "not_connected" honestly on that network and the others still go out (status "partial"); nothing is dropped silently.
 *   • "All networks" means every network that is connected AND able to carry this post (e.g. no Facebook connected →
 *     the post still goes out on the others). If nothing is connected the post stays a draft on Facebook, never lost.
 *   • TikTok and YouTube need a video, Instagram needs a picture or a video, Facebook takes anything. A post that
 *     is only a draft keeps the networks the person asked for (a video can still be added); a post that is about to be
 *     SCHEDULED only goes where it can really be published, and the rest are reported as `skipped` with the reason.
 *
 * Additive: nothing here changes how Facebook / Instagram posts were published before.
 */

export type Network = "facebook" | "instagram" | "tiktok" | "youtube";
export const NETWORKS: readonly Network[] = ["facebook", "instagram", "tiktok", "youtube"] as const;

/** the networks whose publishing is done by the video module (they need a video file) */
export const VIDEO_NETWORKS: readonly Network[] = ["tiktok", "youtube"] as const;

export type NetworkNeed = "none" | "image_or_video" | "video";
export const NETWORK_NEEDS: Record<Network, NetworkNeed> = {
  facebook: "none",
  instagram: "image_or_video",
  tiktok: "video",
  youtube: "video",
};

export const NETWORK_LABEL: Record<Network, string> = { facebook: "Facebook", instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube" };

/** max characters a caption / description may have on each network */
export const NETWORK_TEXT_LIMIT: Record<Network, number> = { facebook: 63206, instagram: 2200, tiktok: 2200, youtube: 5000 };

/** the kind stored in channel_accounts for each network */
export const NETWORK_ACCOUNT_KIND: Record<Network, string> = { facebook: "messenger", instagram: "instagram", tiktok: "tiktok", youtube: "youtube" };

export function isNetwork(v: unknown): v is Network {
  return typeof v === "string" && (NETWORKS as readonly string[]).includes(v);
}

/** anything (array, "a,b" string, mixed case, "meta", "x") → a clean, ordered, de-duplicated list of known networks */
export function normalizeNetworks(v: unknown): Network[] {
  const parts = Array.isArray(v) ? v.map((x) => String(x ?? "")) : typeof v === "string" ? v.split(/[\s,;|/+]+/) : [];
  const out = new Set<Network>();
  for (const raw of parts) {
    const n = canonicalNetwork(raw);
    if (n) out.add(n);
  }
  return NETWORKS.filter((n) => out.has(n));
}

/** one word → a network (any of the spellings people and models use), or null */
export function canonicalNetwork(word: string): Network | null {
  const w = String(word ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  if (!w) return null;
  if (/^(facebook|fb|messenger|פייסבוק|פיסבוק|فيسبوك)$/.test(w)) return "facebook";
  if (/^(instagram|insta|ig|אינסטגרם|אינסטה|אינסטא|انستغرام|انستجرام|انستا)$/.test(w)) return "instagram";
  if (/^(tiktok|tik|tt|טיקטוק|טיק|תיקטוק|تيكتوك|تيك)$/.test(w)) return "tiktok";
  if (/^(youtube|yt|יוטיוב|יוטוב|יוטיוּב|يوتيوب)$/.test(w)) return "youtube";
  return null;
}

/** "all networks" in the three languages (also "everywhere", "all channels") */
const ALL_RE = /(?:^|[^\p{L}])(?:all\s+(?:the\s+)?(?:networks?|platforms?|channels?|socials?|social\s+media)|everywhere|every\s+network|בכל\s+הרשתות|בכל\s+ה?פלטפורמות|בכל\s+הערוצים|בכל\s+מקום|לכל\s+הרשתות|כל\s+הרשתות|כל\s+הפלטפורמות|ברשתות\s+החברתיות|בכל\s+הרשתות\s+החברתיות|كل\s+الشبكات|جميع\s+الشبكات|كل\s+المنصات|جميع\s+المنصات)(?:$|[^\p{L}])/iu;

export interface ParsedNetworks {
  /** the networks named in the text, in canonical order */
  named: Network[];
  /** the text asks for every network */
  all: boolean;
}

/** free text ("תעלה פוסט לטיקטוק וליוטיוב", "post on all networks") → which networks it names */
export function parseNetworks(text: string): ParsedNetworks {
  const src = String(text ?? "");
  const out = new Set<Network>();
  // Hebrew attaches the preposition to the word (לטיקטוק, בפייסבוק, ליוטיוב, וטיקטוק) — strip it before matching
  for (const tok of src.split(/[^\p{L}\p{N}]+/u)) {
    if (!tok) continue;
    const direct = canonicalNetwork(tok);
    if (direct) {
      out.add(direct);
      continue;
    }
    const stripped = tok.replace(/^[בלומשהכ]{1,2}(?=\p{L}{3,})/u, "");
    const n = stripped !== tok ? canonicalNetwork(stripped) : null;
    if (n) out.add(n);
  }
  return { named: NETWORKS.filter((n) => out.has(n)), all: ALL_RE.test(src) };
}

export interface MediaState {
  hasImage?: boolean;
  hasVideo?: boolean;
}

/** can this network carry a post that has this media? */
export function networkCanCarry(n: Network, m: MediaState): boolean {
  const need = NETWORK_NEEDS[n];
  if (need === "none") return true;
  if (need === "image_or_video") return Boolean(m.hasImage || m.hasVideo);
  return Boolean(m.hasVideo);
}

export type SkipReason = "needs_video" | "needs_media" | "not_connected";
export interface PostTargets {
  /** where the post is saved to go (never empty — falls back to Facebook so nothing is lost) */
  platforms: Network[];
  /** networks that were asked for but cannot get this post now, with the reason (shown to the person) */
  skipped: { network: Network; reason: SkipReason }[];
  /** networks that stay in the post although they are not connected yet (named explicitly) */
  notConnected: Network[];
  /** nothing could be published anywhere right now (the post stays a draft) */
  draftOnly: boolean;
}

export interface TargetInput {
  /** what was asked for: explicit networks and / or "all" */
  requested: Network[];
  all?: boolean;
  /** networks that have a working connection (null / undefined = unknown → nothing is filtered by connection) */
  connected?: ReadonlySet<Network> | readonly Network[] | null;
  media?: MediaState;
  /** the post is saved as a draft (keeps what was asked) or goes to the schedule (only what can really publish) */
  forSchedule?: boolean;
}

const asSet = (c: TargetInput["connected"]): Set<Network> | null => (c == null ? null : new Set(c));

/**
 * The single decision for "where does this post go".
 *   explicit networks  → kept (even if not connected / missing media on a draft)
 *   all networks       → connected networks that can carry the post
 *   nothing asked      → Facebook (the safe default every business has used until now)
 */
export function resolvePostTargets(inp: TargetInput): PostTargets {
  const connected = asSet(inp.connected);
  const media = inp.media ?? {};
  const isConnected = (n: Network) => (connected ? connected.has(n) : true);
  const skipped: PostTargets["skipped"] = [];
  const notConnected: Network[] = [];
  let platforms: Network[] = [];

  const reasonFor = (n: Network): SkipReason => (NETWORK_NEEDS[n] === "video" ? "needs_video" : "needs_media");

  if (inp.all) {
    for (const n of NETWORKS) {
      if (!isConnected(n)) continue; // "all" = the ones that are connected
      if (!networkCanCarry(n, media)) {
        skipped.push({ network: n, reason: reasonFor(n) });
        continue;
      }
      platforms.push(n);
    }
    // explicitly named ones are added on top of "all" even if not connected
    for (const n of inp.requested) if (!platforms.includes(n)) {
      if (!isConnected(n)) notConnected.push(n);
      if (networkCanCarry(n, media) || !inp.forSchedule) platforms.push(n);
      else skipped.push({ network: n, reason: reasonFor(n) });
    }
  } else if (inp.requested.length) {
    for (const n of inp.requested) {
      if (!isConnected(n)) notConnected.push(n);
      if (networkCanCarry(n, media) || !inp.forSchedule) platforms.push(n);
      else skipped.push({ network: n, reason: reasonFor(n) });
    }
  } else {
    platforms = ["facebook"];
  }
  platforms = NETWORKS.filter((n) => platforms.includes(n));
  const draftOnly = platforms.length === 0;
  if (draftOnly) platforms = ["facebook"];
  return { platforms, skipped, notConnected: NETWORKS.filter((n) => notConnected.includes(n) && platforms.includes(n)), draftOnly };
}

/** which connected networks does this list of channel_accounts rows give (kind → network; status "disabled" does not count) */
export function connectedNetworks(rows: { kind: string; status?: string | null }[]): Set<Network> {
  const out = new Set<Network>();
  for (const r of rows ?? []) {
    if (r.status === "disabled") continue;
    const n = r.kind === "messenger" ? "facebook" : r.kind;
    if (isNetwork(n)) out.add(n);
  }
  return out;
}

/** the validation the post editor / server action applies: what must a post have for the networks it goes to */
export function missingMedia(platforms: readonly Network[], m: MediaState): { network: Network; reason: SkipReason }[] {
  return platforms.filter((n) => !networkCanCarry(n, m)).map((n) => ({ network: n, reason: NETWORK_NEEDS[n] === "video" ? ("needs_video" as const) : ("needs_media" as const) }));
}

/** the smallest of the limits of the chosen networks (what the text must fit in to go everywhere) */
export function textLimit(platforms: readonly Network[]): number {
  const list = platforms.length ? platforms : (["facebook"] as Network[]);
  return Math.min(...list.map((n) => NETWORK_TEXT_LIMIT[n]));
}

/** extra networks (TikTok / YouTube) of an autopilot / agent setting → clean list (Facebook / Instagram stay in `platforms`) */
export function normalizeExtraNetworks(v: unknown): ("tiktok" | "youtube")[] {
  return normalizeNetworks(v).filter((n): n is "tiktok" | "youtube" => n === "tiktok" || n === "youtube");
}

const ALL_WORD = /^(?:all|everywhere|everything|הכל|כולן|כולם|הכול|الكل|جميعها)$/iu;

/** the `platforms` argument of a plan / tool ("tiktok, youtube" | ["facebook"] | "all" | "בכל הרשתות") → what it asks for */
export function parseNetworkArg(v: unknown): { requested: Network[]; all: boolean } {
  const text = Array.isArray(v) ? v.map(String).join(" ") : String(v ?? "");
  const parsed = parseNetworks(text);
  const all = parsed.all || text.split(/[\s,;|/+]+/).some((w) => ALL_WORD.test(w.trim()));
  return { requested: normalizeNetworks(text.length ? text : []), all };
}

/* ------------------------------------------------------------------ wave 64 — what every agent knows about writing for each network */

/** how each network works — the same rules for the operator, the marketing agent, the smart team and the editor */
export const NETWORK_PLAYBOOK: Record<Network, { format: string; rules: string }> = {
  facebook: {
    format: "any (text, picture, video, link)",
    rules: "conversational and warm, 2-5 short lines, one clear call to action (message / book / link), at most 2 hashtags; a picture or video lifts reach.",
  },
  instagram: {
    format: "picture or video (square / vertical)",
    rules: "first line is the hook (only ~125 characters show before \"more\"), line breaks for air, 5-10 relevant hashtags at the end, a clear call to action; needs a picture or video.",
  },
  tiktok: {
    format: "vertical 9:16 video, 9-60 seconds",
    rules: "the first words are a scroll-stopping hook (a question, a number or a promise); caption under 150 visible characters, 3-5 hashtags max; spoken-style, energetic, one idea; needs a video.",
  },
  youtube: {
    format: "video (Shorts: vertical up to 60 seconds; long: 16:9)",
    rules: "a title under 70 characters that promises the result with the main keyword; the first 2 lines of the description say what the viewer gets; 3-5 keywords/hashtags; needs a video.",
  },
};

/** the writing rules of the networks a post goes to, as a short block for an AI prompt ("" when none given) */
export function networkGuide(nets: readonly Network[]): string {
  const list = NETWORKS.filter((n) => nets.includes(n));
  if (!list.length) return "";
  return ["Write each post the way its network works:", ...list.map((n) => `- ${NETWORK_LABEL[n]} (${NETWORK_PLAYBOOK[n].format}): ${NETWORK_PLAYBOOK[n].rules}`)].join("\n");
}

/** at most `max` hashtags — the rest of the words stay (a caption with 30 tags looks like spam on TikTok / YouTube) */
export function limitHashtags(text: string, max: number): string {
  let seen = 0;
  return String(text ?? "")
    .replace(/(^|\s)#[\p{L}\p{N}_]+/gu, (m) => (++seen <= max ? m : ""))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}
