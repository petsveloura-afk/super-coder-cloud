import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { MOODS, buildMusic, seedFrom } from "@/lib/social/storyboard-core";
import { buildSfx, fallbackPlan, planSeconds, planTimeline, timelineEnd } from "@/lib/social/video-plan-core";
import { SAMPLE_RATE, synthSoundtrack, toWav } from "@/lib/social/server-audio";
import { FPS, ffmpegVideoArgs } from "@/lib/social/server-studio-core";

const body = "דף נחיתה מקצועי ב-10% הנחה. ממיר גולשים ללקוחות אמיתיים. חוסך זמן יקר. שלחו הודעה לקבלת הצעת מחיר.";
const plan = fallbackPlan(body, { cta: "שלחו לנו הודעה", brand: "Super Coder" });
const spec = MOODS[plan.mood];
const timed = planTimeline(plan, { seconds: planSeconds(plan), bpm: spec.bpm });
const length = timelineEnd(timed);

describe("wave 69 — server studio video", () => {
  it("the soundtrack is as long as the video, audible and never clips", () => {
    const pcm = synthSoundtrack(buildMusic(spec, length, seedFrom(body)), spec.lead, length, buildSfx(timed));
    expect(pcm.length).toBe(Math.ceil(length * SAMPLE_RATE));
    let peak = 0;
    for (const v of pcm) peak = Math.max(peak, Math.abs(v));
    expect(peak).toBeGreaterThan(0.2);
    expect(peak).toBeLessThanOrEqual(1);
    expect(Math.abs(pcm[pcm.length - 1] ?? 1)).toBeLessThan(0.01); // fades out, no click at the end
  });
  it("the WAV header is valid", () => {
    const w = toWav(new Float32Array(SAMPLE_RATE));
    expect(w.subarray(0, 4).toString()).toBe("RIFF");
    expect(w.subarray(8, 12).toString()).toBe("WAVE");
    expect(w.readUInt32LE(24)).toBe(SAMPLE_RATE);
    expect(w.length).toBe(44 + SAMPLE_RATE * 2);
  });
  it("ffmpeg gets raw RGBA frames at a constant 30 fps and makes H.264 + AAC", () => {
    const a = ffmpegVideoArgs({ w: 720, h: 1280, wav: "/x.wav", out: "/o.mp4" }).join(" ");
    expect(FPS).toBe(30);
    expect(a).toContain("-pix_fmt rgba -s 720x1280 -framerate 30");
    expect(a).toContain("libx264");
    expect(a).toContain("-c:a aac");
    expect(a).toContain("+faststart");
  });
  it("without music the video still gets a silent audio track", () => {
    expect(ffmpegVideoArgs({ w: 720, h: 1280, wav: null, out: "/o.mp4" }).join(" ")).toContain("anullsrc");
  });
  it("the plan always has a hook, points and a call to action", () => {
    expect(timed[0]!.kind).toBe("hook");
    expect(timed[timed.length - 1]!.kind).toBe("cta");
    expect(length).toBeGreaterThanOrEqual(10);
  });
});
