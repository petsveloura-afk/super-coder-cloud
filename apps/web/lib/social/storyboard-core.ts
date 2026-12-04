/**
 * Wave 63 — the automatic video: storyboard + soundtrack (pure, unit-tested, no I/O, no imports).
 *
 *   buildStoryboard  the post text → scenes that follow ITS message: a hook (the first line), up to three key points taken from the
 *                    post's own sentences, and a call-to-action card — each with the scene description that the picture is made from,
 *                    so every shot matches the topic of the post
 *   pickMood         the post text → the mood of the music (offer / calm / premium / playful / friendly), he / en / ar keywords
 *   buildMusic       mood + length → a deterministic list of note events (bass, chords, lead, kick, hat) that the browser plays with
 *                    WebAudio and records into the video. The music is generated, so it is royalty-free and always fits the length.
 */

export type Mood = "energetic" | "calm" | "premium" | "playful" | "friendly";

export interface MoodSpec {
  key: Mood;
  bpm: number;
  /** semitone offsets of the scale, root = 0 */
  scale: number[];
  /** the root note (MIDI) */
  root: number;
  /** chord roots as scale degrees (0-based) */
  progression: number[];
  lead: OscillatorType;
  swing: number;
  drums: boolean;
}

type OscillatorType = "sine" | "square" | "sawtooth" | "triangle";

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const MINOR = [0, 2, 3, 5, 7, 8, 10];
const PENTA = [0, 2, 4, 7, 9];

export const MOODS: Record<Mood, MoodSpec> = {
  energetic: { key: "energetic", bpm: 124, scale: MAJOR, root: 57, progression: [0, 4, 5, 3], lead: "sawtooth", swing: 0, drums: true },
  calm: { key: "calm", bpm: 76, scale: PENTA, root: 53, progression: [0, 3, 4, 0], lead: "sine", swing: 0, drums: false },
  premium: { key: "premium", bpm: 92, scale: MINOR, root: 50, progression: [0, 5, 3, 4], lead: "triangle", swing: 0.08, drums: true },
  playful: { key: "playful", bpm: 112, scale: MAJOR, root: 60, progression: [0, 3, 4, 0], lead: "square", swing: 0.12, drums: true },
  friendly: { key: "friendly", bpm: 100, scale: MAJOR, root: 55, progression: [0, 4, 3, 4], lead: "triangle", swing: 0.05, drums: true },
};

const WORDS: [Mood, RegExp][] = [
  ["energetic", /מבצע|הנחה|חד\s*פעמי|רק\s*היום|השקה|חדש!|sale|discount|offer|deal|limited|launch|new\s+arrival|عرض|خصم|تخفيض|إطلاق|فرصة/i],
  ["premium", /יוקרה|פרימיום|בלעדי|מעצב|אלגנט|luxury|premium|exclusive|elegant|designer|boutique|vip|فاخر|حصري|راقي|أنيق/i],
  ["calm", /רוגע|ספא|מדיטציה|בריאות|טיפול|יוגה|שלווה|wellness|spa|relax|calm|yoga|health|therapy|mindful|استرخاء|صحة|هدوء|علاج/i],
  ["playful", /ילדים|כיף|משחק|יום\s*הולדת|חגיגה|מסיבה|kids|fun|party|birthday|play|celebrat|أطفال|متعة|حفلة|عيد\s*ميلاد|احتفال/i],
];

export function pickMood(text: string): MoodSpec {
  const t = String(text ?? "");
  for (const [m, re] of WORDS) if (re.test(t)) return MOODS[m];
  return MOODS.friendly;
}

/* ------------------------------------------------------------------ seeded randomness */

export function seedFrom(text: string): number {
  let h = 2166136261;
  for (const ch of String(text ?? "")) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619) >>> 0;
  return h || 1;
}

export function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export const midiToHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

/* ------------------------------------------------------------------ music */

export type VoiceKind = "kick" | "hat" | "bass" | "pad" | "lead";
export interface NoteEvent {
  /** seconds from the start */
  t: number;
  /** length in seconds */
  d: number;
  /** frequency (Hz); 0 for drums */
  f: number;
  v: VoiceKind;
  /** 0..1 */
  g: number;
}

/** degree (may exceed the scale length → next octave) → MIDI note */
function degreeNote(spec: MoodSpec, degree: number, octave = 0): number {
  const n = spec.scale.length;
  const oct = Math.floor(degree / n);
  const idx = ((degree % n) + n) % n;
  return spec.root + spec.scale[idx]! + 12 * (oct + octave);
}

/**
 * The whole track for `seconds`: 4-bar chord loop (pad + bass), a four-on-the-floor-ish kick and offbeat hats where the mood has drums, and a
 * lead melody that walks the scale in small steps. A short fade at the end is applied by the player (the events just stop).
 */
export function buildMusic(spec: MoodSpec, seconds: number, seed = 1): NoteEvent[] {
  const total = Math.max(3, Math.min(90, seconds));
  const r = rng(seed);
  const beat = 60 / spec.bpm;
  const bar = beat * 4;
  const out: NoteEvent[] = [];
  const bars = Math.ceil(total / bar);
  let leadDegree = 4;
  for (let b = 0; b < bars; b++) {
    const t0 = b * bar;
    const chord = spec.progression[b % spec.progression.length]!;
    // pad: root + third + fifth of the chord, held for the bar
    for (const step of [0, 2, 4]) out.push({ t: t0, d: bar * 0.98, f: midiToHz(degreeNote(spec, chord + step, 0)), v: "pad", g: 0.06 });
    // bass: root on every beat (or on the 1 and the "and of 2" for the calm mood)
    for (let k = 0; k < 4; k++) {
      if (spec.key === "calm" && k % 2 === 1) continue;
      out.push({ t: t0 + k * beat, d: beat * 0.9, f: midiToHz(degreeNote(spec, chord, -2)), v: "bass", g: 0.2 });
    }
    // drums
    if (spec.drums) {
      for (let k = 0; k < 4; k++) {
        out.push({ t: t0 + k * beat, d: 0.12, f: 0, v: "kick", g: 0.5 });
        out.push({ t: t0 + k * beat + beat / 2 + spec.swing * beat, d: 0.05, f: 0, v: "hat", g: 0.1 });
      }
    }
    // lead: 8 eighth-notes, a step-wise walk with the occasional rest, keeps near the chord
    for (let k = 0; k < 8; k++) {
      if (r() < 0.22) continue;
      const jump = r() < 0.7 ? (r() < 0.5 ? 1 : -1) : r() < 0.5 ? 2 : -2;
      leadDegree = Math.max(2, Math.min(9, leadDegree + jump));
      if (k === 0) leadDegree = chord + 4;
      const swing = k % 2 === 1 ? spec.swing * beat : 0;
      out.push({ t: t0 + (k * beat) / 2 + swing, d: beat * 0.45, f: midiToHz(degreeNote(spec, leadDegree, 0)), v: "lead", g: 0.1 });
    }
  }
  return out.filter((e) => e.t < total).map((e) => ({ ...e, d: Math.min(e.d, total - e.t) })).sort((a, b) => a.t - b.t);
}

/* ------------------------------------------------------------------ storyboard */

export interface Scene {
  kind: "hook" | "point" | "cta";
  /** seconds */
  start: number;
  end: number;
  /** the line shown on screen (≤ 80 chars) */
  caption: string;
  /** what the picture shows: built from the sentence itself, so the shot matches the topic */
  topic: string;
}

const clean = (s: string) =>
  String(s ?? "")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/#[\p{L}\p{N}_]+/gu, " ")
    .replace(/[\p{Extended_Pictographic}️‍]/gu, " ")
    .replace(/[*_~`>]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** sentences of the post, in order, without hashtags / links / emojis; very short ones are dropped */
export function sentencesOf(text: string): string[] {
  const parts = String(text ?? "")
    .split(/\n+|(?<=[.!?…؟])\s+/u)
    .map(clean)
    .filter((x) => x.length >= 6);
  return [...new Set(parts)];
}

const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/[\s,.;:!?-]+$/u, "")}…`);

/**
 * Scenes that cover `seconds`: hook → up to `maxPoints` points → call to action. Durations follow the beat so cuts land on the music.
 */
export function buildStoryboard(text: string, o: { seconds?: number; cta?: string; brand?: string; bpm?: number; maxPoints?: number } = {}): Scene[] {
  const seconds = Math.max(6, Math.min(60, o.seconds ?? 15));
  const sentences = sentencesOf(text);
  const hook = sentences[0] ?? clean(text) ?? "";
  const rest = sentences.slice(1).filter((s) => s !== hook);
  const maxPoints = Math.max(0, Math.min(3, o.maxPoints ?? 3));
  const points = rest.slice(0, maxPoints);
  const cta = clean(o.cta ?? "") || "";
  const hasCta = Boolean(cta || o.brand);
  const beat = 60 / (o.bpm ?? 100);
  // scene lengths: the hook and the call to action a little longer, snapped to whole beats
  const weights = [1.25, ...points.map(() => 1), ...(hasCta ? [1.1] : [])];
  const sum = weights.reduce((a, b) => a + b, 0);
  const lens = weights.map((w) => Math.max(beat * 2, Math.round(((seconds * w) / sum) / beat) * beat));
  // fit exactly into `seconds` (the last scene takes the difference)
  const used = lens.slice(0, -1).reduce((a, b) => a + b, 0);
  lens[lens.length - 1] = Math.max(beat * 2, seconds - used);
  const scenes: Scene[] = [];
  let t = 0;
  const push = (kind: Scene["kind"], caption: string, topic: string, i: number) => {
    scenes.push({ kind, start: round(t), end: round(t + lens[i]!), caption: cut(caption, 80), topic: cut(topic, 220) });
    t += lens[i]!;
  };
  push("hook", hook, hook, 0);
  points.forEach((p, i) => push("point", p, `${hook}. ${p}`, i + 1));
  if (hasCta) push("cta", cta || (o.brand ?? ""), `${hook}. ${cta || o.brand || ""}`, lens.length - 1);
  return scenes;
}

const round = (x: number) => Math.round(x * 1000) / 1000;

/** which scene is on screen at time t (and how far into it, 0..1) */
export function sceneAt(scenes: Scene[], t: number): { index: number; p: number } {
  if (!scenes.length) return { index: 0, p: 0 };
  const i = scenes.findIndex((s) => t >= s.start && t < s.end);
  const index = i < 0 ? scenes.length - 1 : i;
  const s = scenes[index]!;
  return { index, p: Math.max(0, Math.min(1, (t - s.start) / Math.max(0.001, s.end - s.start))) };
}

/** the length of the video: long enough to read every caption (≈ 3 s each), within what the networks like (TikTok ≤ 60 s) */
export function videoSeconds(sceneCount: number, wanted?: number): number {
  const auto = Math.max(9, Math.min(30, sceneCount * 4 + 2));
  return Math.max(6, Math.min(60, wanted ?? auto));
}
