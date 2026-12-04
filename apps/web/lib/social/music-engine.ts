/**
 * Wave 63 — plays the generated soundtrack (storyboard-core.buildMusic) with WebAudio into a MediaStream that the Motion recorder
 * mixes into the video. Browser only (no server-only, no imports of server code). The sound is synthesized here, so it is
 * royalty-free and exactly as long as the video. Never throws: returns null where the browser has no WebAudio.
 */
import type { MoodSpec, NoteEvent } from "./storyboard-core";
import type { SfxEvent } from "./video-plan-core";

export interface MusicHandle {
  /** the audio track(s) to add to the recorded stream */
  stream: MediaStream;
  /** starts every note now (call right when the recorder starts) */
  start: () => void;
  stop: () => void;
}

type AudioCtor = typeof AudioContext;

export function createMusic(events: NoteEvent[], spec: MoodSpec, seconds: number, sfx: SfxEvent[] = []): MusicHandle | null {
  if (typeof window === "undefined") return null;
  const AC: AudioCtor | undefined = window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext;
  if (!AC) return null;
  try {
    const ctx = new AC();
    const dest = ctx.createMediaStreamDestination();
    const master = ctx.createGain();
    master.gain.value = 0.85;
    master.connect(dest);
    // one second of white noise, reused by every hi-hat
    const noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const nd = noise.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    const nodes: AudioScheduledSourceNode[] = [];

    const env = (g: GainNode, at: number, d: number, peak: number, attack: number, release: number) => {
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(peak, at + Math.min(attack, d / 2));
      g.gain.setValueAtTime(peak, at + Math.max(attack, d - release));
      g.gain.linearRampToValueAtTime(0.0001, at + d + 0.02);
    };

    const play = (e: NoteEvent, t0: number) => {
      const at = t0 + e.t;
      if (e.v === "kick") {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = "sine";
        o.frequency.setValueAtTime(150, at);
        o.frequency.exponentialRampToValueAtTime(45, at + 0.12);
        g.gain.setValueAtTime(e.g, at);
        g.gain.exponentialRampToValueAtTime(0.0001, at + Math.max(0.12, e.d));
        o.connect(g).connect(master);
        o.start(at);
        o.stop(at + e.d + 0.05);
        nodes.push(o);
        return;
      }
      if (e.v === "hat") {
        const src = ctx.createBufferSource();
        src.buffer = noise;
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 7000;
        const g = ctx.createGain();
        g.gain.setValueAtTime(e.g, at);
        g.gain.exponentialRampToValueAtTime(0.0001, at + e.d);
        src.connect(hp).connect(g).connect(master);
        src.start(at);
        src.stop(at + e.d + 0.02);
        nodes.push(src);
        return;
      }
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      if (e.v === "bass") {
        o.type = "triangle";
        lp.frequency.value = 420;
        env(g, at, e.d, e.g, 0.01, 0.08);
      } else if (e.v === "pad") {
        o.type = "sawtooth";
        lp.frequency.value = 900;
        o.detune.value = (e.f % 7) - 3;
        env(g, at, e.d, e.g, Math.min(0.6, e.d / 3), 0.5);
      } else {
        o.type = spec.lead;
        lp.frequency.value = 3200;
        env(g, at, e.d, e.g, 0.015, 0.1);
      }
      o.frequency.setValueAtTime(e.f, at);
      o.connect(lp).connect(g).connect(master);
      o.start(at);
      o.stop(at + e.d + 0.1);
      nodes.push(o);
    };

    // wave 64 — sound effects: whoosh at the cuts, hit on the opening / call to action, riser before the call to action, pop on the key word
    const playSfx = (e: SfxEvent, t0: number) => {
      const at = t0 + e.t;
      const g = ctx.createGain();
      g.connect(master);
      if (e.kind === "whoosh" || e.kind === "riser") {
        const src = ctx.createBufferSource();
        src.buffer = noise;
        src.loop = true;
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.Q.value = e.kind === "riser" ? 4 : 1.4;
        bp.frequency.setValueAtTime(e.kind === "riser" ? 400 : 300, at);
        bp.frequency.exponentialRampToValueAtTime(e.kind === "riser" ? 6000 : 4200, at + e.d);
        g.gain.setValueAtTime(0.0001, at);
        g.gain.linearRampToValueAtTime(e.g, at + e.d * (e.kind === "riser" ? 0.95 : 0.5));
        g.gain.linearRampToValueAtTime(0.0001, at + e.d + (e.kind === "riser" ? 0.05 : 0));
        src.connect(bp).connect(g);
        src.start(at);
        src.stop(at + e.d + 0.1);
        nodes.push(src);
        return;
      }
      const o = ctx.createOscillator();
      o.type = "sine";
      if (e.kind === "hit") {
        o.frequency.setValueAtTime(120, at);
        o.frequency.exponentialRampToValueAtTime(38, at + e.d);
        g.gain.setValueAtTime(e.g, at);
        g.gain.exponentialRampToValueAtTime(0.0001, at + e.d);
      } else {
        o.frequency.setValueAtTime(620, at);
        o.frequency.exponentialRampToValueAtTime(980, at + e.d);
        g.gain.setValueAtTime(e.g, at);
        g.gain.exponentialRampToValueAtTime(0.0001, at + e.d);
      }
      o.connect(g);
      o.start(at);
      o.stop(at + e.d + 0.05);
      nodes.push(o);
    };

    return {
      stream: dest.stream,
      start: () => {
        void ctx.resume();
        const t0 = ctx.currentTime + 0.05;
        for (const e of events) play(e, t0);
        for (const e of sfx) playSfx(e, t0);
        // fade the whole track out in the last second
        master.gain.setValueAtTime(0.85, t0 + Math.max(0, seconds - 1));
        master.gain.linearRampToValueAtTime(0.0001, t0 + seconds);
      },
      stop: () => {
        for (const n of nodes) {
          try {
            n.stop();
          } catch {
            /* already stopped */
          }
        }
        void ctx.close().catch(() => undefined);
      },
    };
  } catch {
    return null;
  }
}
