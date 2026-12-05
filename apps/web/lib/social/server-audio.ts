import type { NoteEvent } from "./storyboard-core";
import type { SfxEvent } from "./video-plan-core";

/**
 * Wave 69 — the soundtrack of the Motion Studio, synthesized on the server (the browser version uses WebAudio, music-engine.ts).
 * The same notes (storyboard-core.buildMusic) and the same sound effects (video-plan-core.buildSfx) are mixed into PCM, so the video the
 * server renders sounds like the one the owner would record in the editor — royalty-free, exactly as long as the video. Pure maths: no
 * imports of server code, no binaries.
 */
type Wave = "sine" | "square" | "sawtooth" | "triangle";
export const SAMPLE_RATE = 44100;

const osc = (type: Wave, ph: number): number => {
  const x = ph - Math.floor(ph);
  switch (type) {
    case "sine":
      return Math.sin(2 * Math.PI * x);
    case "square":
      return x < 0.5 ? 1 : -1;
    case "sawtooth":
      return 2 * x - 1;
    default:
      return 4 * Math.abs(x - 0.5) - 1;
  }
};

/** a small state-variable filter (TPT) — lowpass / highpass / bandpass */
class Svf {
  private ic1 = 0;
  private ic2 = 0;
  constructor(private readonly sr: number) {}
  run(x: number, freq: number, q: number): { lp: number; bp: number; hp: number } {
    const g = Math.tan((Math.PI * Math.min(freq, this.sr * 0.45)) / this.sr);
    const k = 1 / q;
    const a1 = 1 / (1 + g * (g + k));
    const a2 = g * a1;
    const a3 = g * a2;
    const v3 = x - this.ic2;
    const v1 = a1 * this.ic1 + a2 * v3;
    const v2 = this.ic2 + a2 * this.ic1 + a3 * v3;
    this.ic1 = 2 * v1 - this.ic1;
    this.ic2 = 2 * v2 - this.ic2;
    return { lp: v2, bp: v1, hp: x - k * v1 - v2 };
  }
}

const expRamp = (a: number, b: number, p: number) => a * Math.pow(b / a, Math.min(1, Math.max(0, p)));
const lin = (a: number, b: number, p: number) => a + (b - a) * Math.min(1, Math.max(0, p));

/** WebAudio-like attack / hold / release envelope */
function envGain(n: number, d: number, peak: number, attack: number, release: number): number {
  const atk = Math.min(attack, d / 2);
  if (n < atk) return lin(0.0001, peak, n / Math.max(1e-6, atk));
  const holdEnd = Math.max(attack, d - release);
  if (n <= holdEnd) return peak;
  return lin(peak, 0.0001, (n - holdEnd) / Math.max(1e-6, d + 0.02 - holdEnd));
}

export function synthSoundtrack(events: NoteEvent[], lead: Wave, seconds: number, sfx: SfxEvent[] = [], sr = SAMPLE_RATE): Float32Array {
  const total = Math.max(1, Math.ceil(seconds * sr));
  const out = new Float32Array(total);
  let seed = 1234567;
  const noise = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 4294967296) * 2 - 1;
  };

  const add = (startSec: number, lenSec: number, fn: (n: number, tSec: number) => number) => {
    const i0 = Math.max(0, Math.floor(startSec * sr));
    const i1 = Math.min(total, Math.ceil((startSec + lenSec) * sr));
    for (let i = i0; i < i1; i++) out[i] = (out[i] ?? 0) + fn((i - i0) / sr, (i - i0) / sr);
  };

  for (const e of events) {
    if (e.t >= seconds) continue;
    if (e.v === "kick") {
      let ph = 0;
      const len = Math.max(0.12, e.d) + 0.05;
      add(e.t, len, (_n, t) => {
        const f = t < 0.12 ? expRamp(150, 45, t / 0.12) : 45;
        ph += f / sr;
        return Math.sin(2 * Math.PI * ph) * expRamp(Math.max(0.0001, e.g), 0.0001, t / Math.max(0.12, e.d));
      });
    } else if (e.v === "hat") {
      const f = new Svf(sr);
      add(e.t, e.d + 0.02, (_n, t) => f.run(noise(), 7000, 0.7).hp * expRamp(Math.max(0.0001, e.g), 0.0001, t / e.d));
    } else {
      const type: Wave = e.v === "bass" ? "triangle" : e.v === "pad" ? "sawtooth" : lead;
      const cutoff = e.v === "bass" ? 420 : e.v === "pad" ? 900 : 3200;
      const detune = e.v === "pad" ? Math.pow(2, ((e.f % 7) - 3) / 1200) : 1;
      const attack = e.v === "bass" ? 0.01 : e.v === "pad" ? Math.min(0.6, e.d / 3) : 0.015;
      const release = e.v === "bass" ? 0.08 : e.v === "pad" ? 0.5 : 0.1;
      const f = new Svf(sr);
      let ph = 0;
      add(e.t, e.d + 0.1, (_n, t) => {
        ph += (e.f * detune) / sr;
        return f.run(osc(type, ph), cutoff, 0.8).lp * envGain(t, e.d, e.g, attack, release);
      });
    }
  }

  for (const e of sfx) {
    if (e.t >= seconds) continue;
    if (e.kind === "whoosh" || e.kind === "riser") {
      const riser = e.kind === "riser";
      const f = new Svf(sr);
      add(e.t, e.d + 0.1, (_n, t) => {
        const p = t / e.d;
        const fc = riser ? expRamp(400, 6000, p) : expRamp(300, 4200, p);
        const up = e.d * (riser ? 0.95 : 0.5);
        const g = t < up ? lin(0.0001, e.g, t / up) : lin(e.g, 0.0001, (t - up) / Math.max(1e-6, e.d + (riser ? 0.05 : 0) - up));
        return f.run(noise(), fc, riser ? 4 : 1.4).bp * g * 2.2;
      });
    } else {
      let ph = 0;
      add(e.t, e.d + 0.05, (_n, t) => {
        const hit = e.kind === "hit";
        const fr = hit ? expRamp(120, 38, t / e.d) : expRamp(620, 980, t / e.d);
        ph += fr / sr;
        return Math.sin(2 * Math.PI * ph) * expRamp(Math.max(0.0001, e.g), 0.0001, t / e.d);
      });
    }
  }

  // master: 0.85, soft-clip, and a short fade-out so the video never ends on a click
  const fade = Math.min(0.5 * sr, total / 4);
  for (let i = 0; i < total; i++) {
    const tail = i > total - fade ? (total - i) / fade : 1;
    out[i] = Math.tanh((out[i] ?? 0) * 0.85 * 1.15) * tail;
  }
  return out;
}

/** 16-bit mono WAV file */
export function toWav(pcm: Float32Array, sr = SAMPLE_RATE): Buffer {
  const data = Buffer.alloc(pcm.length * 2);
  for (let i = 0; i < pcm.length; i++) data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round((pcm[i] ?? 0) * 32767))), i * 2);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sr, 24);
  h.writeUInt32LE(sr * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
