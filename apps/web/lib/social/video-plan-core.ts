/**
 * Wave 64 — the director of the free video studio (pure, unit-tested, no I/O).
 *
 *   VIDEO_DIRECTOR_SYSTEM / videoDirectorUser   the brief for the (free, routed) text model: read the post, write the whole video
 *   parseVideoPlan                              the model's JSON → a SAFE plan (clamped, validated, with defaults for everything)
 *   fallbackPlan                                a good plan with no model at all (the post's own sentences) — the studio never fails for lack of AI
 *   planTimeline                                scene times snapped to the beat of the music, word-by-word caption timings
 *   buildSfx                                    sound effects at the cuts (whoosh), the opening (hit) and before the call to action (riser)
 */
import { buildStoryboard, pickMood, sentencesOf, type Mood } from "./storyboard-core";

export type Motion = "zoom_in" | "zoom_out" | "pan_left" | "pan_right" | "push";
export type Transition = "fade" | "slide" | "zoom" | "wipe" | "flash";
export const MOTIONS: Motion[] = ["zoom_in", "zoom_out", "pan_left", "pan_right", "push"];
export const TRANSITIONS: Transition[] = ["fade", "slide", "zoom", "wipe", "flash"];
const MOOD_KEYS: Mood[] = ["energetic", "calm", "premium", "playful", "friendly"];

export interface PlanScene {
  kind: "hook" | "point" | "cta";
  caption: string;
  /** words of the caption that get the accent color and a bigger pop */
  emphasis: string[];
  /** what the picture shows — English, concrete, photographable (the free engines understand English best); "" = built from the caption */
  visual: string;
  motion: Motion;
  transition: Transition;
}

export interface VideoPlan {
  mood: Mood;
  palette: { a: string; b: string; text: string } | null;
  /** one sentence that keeps every shot in the same visual world (added to each picture request) */
  world: string;
  scenes: PlanScene[];
  /** where the plan came from */
  source: "ai" | "fallback";
}

export const VIDEO_DIRECTOR_SYSTEM = [
  "You are the creative director of a top social-media marketing studio. You turn ONE social post into a short vertical marketing video (TikTok / Reels / Shorts) that sells the post's exact message.",
  "Rules:",
  "- Everything must be 100% about the post's own topic, product, offer and audience. Never add claims, prices, dates or facts that are not in the post.",
  "- Write the captions in the SAME language as the post. Short, punchy, one idea each (max 8 words, max 60 characters). The first scene is a scroll-stopping HOOK; the last scene is a clear CALL TO ACTION.",
  "- 4 to 6 scenes. Scenes in between show the benefits / steps / proof taken from the post, in order.",
  "- For each scene write `visual`: ONE concrete, photographable shot in ENGLISH (subject, setting, light) that illustrates that exact caption. No text, no logos, no people's faces close-up unless the post is about people.",
  "- `world`: ONE English sentence describing the consistent look of the whole video (setting, colors, mood) so all shots feel like one film.",
  "- `emphasis`: 1-2 words copied exactly from that caption that carry the idea (they are shown in the accent color).",
  "- `motion` one of zoom_in, zoom_out, pan_left, pan_right, push. `transition` (into the NEXT scene) one of fade, slide, zoom, wipe, flash. Vary them.",
  "- `mood` one of energetic, calm, premium, playful, friendly — the music style that fits the post.",
  '- `palette` optional {"a":"#RRGGBB","b":"#RRGGBB","text":"#RRGGBB"} (two gradient colors + text color) matching the post / brand.',
  'Answer with JSON ONLY: {"mood":"","palette":{},"world":"","scenes":[{"kind":"hook|point|cta","caption":"","emphasis":[""],"visual":"","motion":"","transition":""}]}',
].join("\n");

export function videoDirectorUser(i: { post: string; business?: string | null; brandVoice?: string | null; brandColors?: string[]; cta?: string | null; seconds?: number }): string {
  return [
    `POST:\n${String(i.post ?? "").slice(0, 1800)}`,
    i.business ? `BUSINESS: ${i.business}` : "",
    i.brandVoice ? `BRAND VOICE: ${i.brandVoice}` : "",
    i.brandColors?.length ? `BRAND COLORS: ${i.brandColors.slice(0, 3).join(", ")}` : "",
    i.cta ? `CALL TO ACTION (use its meaning for the last scene): ${i.cta}` : "",
    `LENGTH: about ${i.seconds ?? 15} seconds.`,
  ]
    .filter(Boolean)
    .join("\n");
}

const hex = (v: unknown): string | null => (typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v.trim()) ? v.trim().toLowerCase() : null);
const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/[\s,.;:!?-]+$/u, "")}…`);
const strip = (s: unknown) =>
  String(s ?? "")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[\p{Extended_Pictographic}️‍]/gu, " ")
    .replace(/[*_~`>#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** a JSON object out of a model answer (code fences / chatter around it tolerated) */
function jsonOf(text: string): Record<string, unknown> | null {
  const t = String(text ?? "").replace(/```(?:json)?/gi, "");
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const j = JSON.parse(t.slice(a, b + 1));
    return j && typeof j === "object" && !Array.isArray(j) ? (j as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const pick = <T extends string>(v: unknown, all: readonly T[], fallback: T): T => (typeof v === "string" && (all as readonly string[]).includes(v) ? (v as T) : fallback);

export function parseVideoPlan(raw: string, post: string, o: { cta?: string; brand?: string } = {}): VideoPlan {
  const j = jsonOf(raw);
  const list = Array.isArray(j?.scenes) ? (j!.scenes as unknown[]) : [];
  const scenes: PlanScene[] = [];
  for (const [i, s] of list.entries()) {
    if (!s || typeof s !== "object") continue;
    const r = s as Record<string, unknown>;
    const caption = cut(strip(r.caption), 70);
    if (caption.length < 2) continue;
    const emphasis = (Array.isArray(r.emphasis) ? r.emphasis : []).map(strip).filter((w) => w && caption.includes(w)).slice(0, 2);
    scenes.push({
      kind: i === 0 ? "hook" : r.kind === "cta" ? "cta" : "point",
      caption,
      emphasis,
      visual: cut(strip(r.visual), 180),
      motion: pick(r.motion, MOTIONS, MOTIONS[i % MOTIONS.length]!),
      transition: pick(r.transition, TRANSITIONS, TRANSITIONS[i % TRANSITIONS.length]!),
    });
    if (scenes.length >= 6) break;
  }
  if (scenes.length < 2) return fallbackPlan(post, o);
  // the last scene is always the call to action
  scenes[scenes.length - 1]!.kind = "cta";
  const pal = (j?.palette ?? null) as Record<string, unknown> | null;
  const a = hex(pal?.a);
  const b = hex(pal?.b);
  const text = hex(pal?.text);
  return {
    mood: pick(j?.mood, MOOD_KEYS, pickMood(post).key),
    palette: a && b ? { a, b, text: text ?? "#ffffff" } : null,
    world: cut(strip(j?.world), 220),
    scenes,
    source: "ai",
  };
}

/** a complete plan from the post's own sentences — used when no model answered */
export function fallbackPlan(post: string, o: { cta?: string; brand?: string } = {}): VideoPlan {
  const story = buildStoryboard(post, { seconds: 18, cta: o.cta, brand: o.brand, maxPoints: 4 });
  const sentences = sentencesOf(post);
  let scenes: PlanScene[] = story.map((s, i) => ({
    kind: s.kind,
    caption: cut(strip(s.caption), 70) || cut(strip(sentences[0] ?? post), 70),
    emphasis: [],
    visual: "",
    motion: MOTIONS[i % MOTIONS.length]!,
    transition: TRANSITIONS[i % TRANSITIONS.length]!,
  }));
  if (scenes.length < 2) {
    const base = scenes[0]?.caption || cut(strip(post), 70) || "…";
    scenes = [
      { kind: "hook", caption: base, emphasis: [], visual: "", motion: "zoom_in", transition: "fade" },
      { kind: "cta", caption: strip(o.cta) || strip(o.brand) || base, emphasis: [], visual: "", motion: "zoom_out", transition: "fade" },
    ];
  }
  scenes[scenes.length - 1]!.kind = "cta";
  return { mood: pickMood(post).key, palette: null, world: "", scenes, source: "fallback" };
}

/* ------------------------------------------------------------------ timeline */

export interface TimedScene extends PlanScene {
  start: number;
  end: number;
  /** when each word of the caption appears (seconds from the video start) */
  words: { text: string; at: number; emphasized: boolean }[];
}

export function planTimeline(plan: VideoPlan, o: { seconds: number; bpm: number }): TimedScene[] {
  const n = plan.scenes.length;
  const beat = 60 / o.bpm;
  const seconds = Math.max(6, Math.min(60, o.seconds));
  const weights = plan.scenes.map((s, i) => (i === 0 ? 1.2 : s.kind === "cta" ? 1.15 : 1) * (0.8 + Math.min(1, s.caption.length / 60) * 0.4));
  const sum = weights.reduce((a, b) => a + b, 0);
  const lens = weights.map((w) => Math.max(beat * 2, Math.round((seconds * w) / sum / beat) * beat));
  const used = lens.slice(0, -1).reduce((a, b) => a + b, 0);
  lens[n - 1] = Math.max(beat * 2, seconds - used);
  let t = 0;
  return plan.scenes.map((s, i) => {
    const start = Math.round(t * 1000) / 1000;
    const end = Math.round((t + lens[i]!) * 1000) / 1000;
    t += lens[i]!;
    const words = s.caption.split(/\s+/).filter(Boolean);
    const gap = Math.min(0.3, (lens[i]! * 0.5) / Math.max(1, words.length));
    return {
      ...s,
      start,
      end,
      words: words.map((w, k) => ({ text: w, at: Math.round((start + 0.2 + k * gap) * 1000) / 1000, emphasized: s.emphasis.some((e) => e.split(/\s+/).includes(w) || w.includes(e)) })),
    };
  });
}

export const timelineEnd = (sc: TimedScene[]) => (sc.length ? sc[sc.length - 1]!.end : 0);

/** the length of the video: time to read every caption (~2.6 s each), kept in the range the networks like */
export function planSeconds(plan: VideoPlan, wanted?: number): number {
  if (wanted) return Math.max(6, Math.min(60, wanted));
  return Math.max(10, Math.min(34, Math.round(plan.scenes.length * 3.1 + 1)));
}

/* ------------------------------------------------------------------ sound effects */

export interface SfxEvent {
  t: number;
  d: number;
  kind: "whoosh" | "hit" | "riser" | "pop";
  g: number;
}

export function buildSfx(scenes: TimedScene[]): SfxEvent[] {
  const out: SfxEvent[] = [];
  if (!scenes.length) return out;
  out.push({ t: 0, d: 0.5, kind: "hit", g: 0.55 });
  scenes.forEach((s, i) => {
    const next = scenes[i + 1];
    if (next) {
      // the whoosh leads into the cut so the ear and the eye land together
      out.push({ t: Math.max(0, s.end - 0.32), d: 0.5, kind: "whoosh", g: 0.32 });
      if (next.kind === "cta") out.push({ t: Math.max(0, s.end - 1.3), d: 1.3, kind: "riser", g: 0.28 });
    }
    const emph = s.words.find((w) => w.emphasized);
    if (emph) out.push({ t: emph.at, d: 0.18, kind: "pop", g: 0.3 });
  });
  const last = scenes[scenes.length - 1]!;
  out.push({ t: last.start + 0.05, d: 0.6, kind: "hit", g: 0.5 });
  return out.filter((e) => e.t < timelineEnd(scenes)).sort((a, b) => a.t - b.t);
}

/** the scene on screen at time t with its progress, plus the next one while a transition is running */
export function frameAt(scenes: TimedScene[], t: number, transition = 0.45): { index: number; p: number; next: number | null; tp: number } {
  if (!scenes.length) return { index: 0, p: 0, next: null, tp: 0 };
  let index = scenes.findIndex((s) => t >= s.start && t < s.end);
  if (index < 0) index = scenes.length - 1;
  const s = scenes[index]!;
  const p = Math.max(0, Math.min(1, (t - s.start) / Math.max(0.001, s.end - s.start)));
  const next = index + 1 < scenes.length && s.end - t < transition ? index + 1 : null;
  return { index, p, next, tp: next === null ? 0 : Math.max(0, Math.min(1, 1 - (s.end - t) / transition)) };
}
