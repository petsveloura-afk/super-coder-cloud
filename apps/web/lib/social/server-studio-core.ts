import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { MOODS, buildMusic, type Mood } from "./storyboard-core";
import { buildSfx, timelineEnd, type TimedScene } from "./video-plan-core";
import { renderFrame, type RenderState } from "./video-render";
import { synthSoundtrack, toWav } from "./server-audio";
import { ensureFfmpeg } from "./video-normalize";
import { createStudioFx, type StudioFx } from "./studio-fx";

/**
 * Wave 69 — renders the Motion Studio video on the SERVER, with the very same drawing code as the browser (video-render.renderFrame):
 * camera moves, colour grade, word-by-word kinetic captions (Hebrew / Arabic right to left), progress bar, brand tag, call-to-action card and
 * the transitions — plus the synthesized soundtrack and sound effects (server-audio). Frames go straight into ffmpeg as raw pixels, so the
 * result is a true constant-30-fps H.264 + AAC MP4 that TikTok / YouTube accept as-is.
 */
export const FPS = 30;

type CanvasLib = {
  createCanvas: (w: number, h: number) => { getContext: (t: "2d") => unknown; data: () => Buffer };
  loadImage: (src: Buffer) => Promise<unknown>;
  GlobalFonts: { registerFromPath: (p: string, family?: string) => unknown };
};

let lib: CanvasLib | null | undefined;
let fontsDone = false;
export const STUDIO_FONT = "StudioSans, StudioArabic, sans-serif";

export function canvasLib(): CanvasLib | null {
  if (lib !== undefined) return lib;
  try {
    const req = createRequire(path.join(process.cwd(), "package.json"));
    lib = req("@napi-rs/canvas") as CanvasLib;
    if (!fontsDone) {
      fontsDone = true;
      const reg = (pkg: string, files: string[], family: string) => {
        try {
          const dir = path.join(path.dirname(req.resolve(`${pkg}/package.json`)), "files");
          for (const f of files) if (existsSync(path.join(dir, f))) lib!.GlobalFonts.registerFromPath(path.join(dir, f), family);
        } catch {
          /* the font package is optional: the renderer then falls back to the system sans-serif */
        }
      };
      reg("@fontsource-variable/heebo", ["heebo-hebrew-wght-normal.woff2", "heebo-latin-wght-normal.woff2", "heebo-latin-ext-wght-normal.woff2"], "StudioSans");
      reg("@fontsource-variable/noto-sans-arabic", ["noto-sans-arabic-arabic-wght-normal.woff2", "noto-sans-arabic-latin-wght-normal.woff2"], "StudioArabic");
    }
  } catch {
    lib = null;
  }
  return lib;
}

export interface StudioRenderInput {
  scenes: TimedScene[];
  /** one picture (JPEG/PNG/WebP bytes) per scene; null = the renderer paints the brand gradient */
  images: (Buffer | null)[];
  mood: Mood;
  palette: { a: string; b: string; text: string };
  brand: string;
  cta: string;
  seed: number;
  width: number;
  height: number;
  music?: boolean;
  /** wave 70: the studio finish (topic icons, light sweeps, particles, confetti, vignette) drawn over every frame; false or STUDIO_FX=off = off */
  fx?: boolean;
  /** hard limit for the whole render */
  budgetMs?: number;
}

const luminance = (hex: string) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 0;
  const n = parseInt(m[1]!, 16);
  return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
};

export const ffmpegVideoArgs = (o: { w: number; h: number; wav: string | null; out: string }): string[] => [
  "-v", "error", "-y",
  "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${o.w}x${o.h}`, "-framerate", String(FPS), "-i", "pipe:0",
  ...(o.wav ? ["-i", o.wav] : ["-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono"]),
  "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-profile:v", "high", "-pix_fmt", "yuv420p", "-r", String(FPS),
  "-c:a", "aac", "-b:a", "160k", "-ar", "44100", "-shortest", "-movflags", "+faststart", o.out,
];

/** renders the whole video and returns the MP4 bytes; throws a short Error on failure / budget overrun */
export async function renderStudioMp4(input: StudioRenderInput): Promise<Buffer> {
  const cv = canvasLib();
  if (!cv) throw new Error("canvas_unavailable");
  const { width: w, height: h } = input;
  const length = timelineEnd(input.scenes);
  if (!input.scenes.length || length < 3) throw new Error("plan_empty");
  const deadline = Date.now() + (input.budgetMs ?? 150_000);
  const imgs = await Promise.all(input.images.map((b) => (b ? cv.loadImage(b).catch(() => null) : Promise.resolve(null))));
  const canvas = cv.createCanvas(w, h);
  const off = cv.createCanvas(w, h);
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  const octx = off.getContext("2d") as CanvasRenderingContext2D;
  const st: RenderState = {
    w,
    h,
    scenes: input.scenes,
    imgs: imgs as RenderState["imgs"],
    palette: input.palette,
    accent: luminance(input.palette.b) > 0.65 ? "#e11d48" : "#ffd23f",
    font: STUDIO_FONT,
    brand: input.brand,
    cta: input.cta,
    seed: input.seed,
  };

  let fx: StudioFx | null = null;
  if (input.fx !== false && (process.env.STUDIO_FX ?? "").trim().toLowerCase() !== "off") {
    try {
      fx = createStudioFx(cv, { w, h, scenes: input.scenes, length, palette: input.palette, accent: st.accent, seed: input.seed });
    } catch {
      fx = null; // never blocks the render
    }
  }

  const dir = await mkdtemp(path.join(tmpdir(), "scc-studio-"));
  try {
    let wav: string | null = null;
    if (input.music !== false) {
      const spec = MOODS[input.mood];
      wav = path.join(dir, "sound.wav");
      await writeFile(wav, toWav(synthSoundtrack(buildMusic(spec, length, input.seed), spec.lead, length, buildSfx(input.scenes))));
    }
    const out = path.join(dir, "video.mp4");
    const bin = await ensureFfmpeg();
    const child = spawn(bin, ffmpegVideoArgs({ w, h, wav, out }), { stdio: ["pipe", "ignore", "pipe"] });
    let err = "";
    child.stderr?.on("data", (d) => {
      err = (err + String(d)).slice(-500);
    });
    const done = new Promise<number | null>((resolve, reject) => {
      child.on("error", (e) => reject(new Error(`ffmpeg_start: ${e.message.slice(0, 120)}`)));
      child.on("close", (code) => resolve(code));
    });
    // a closed pipe (ffmpeg died) must surface as the ffmpeg error, not as an unhandled EPIPE
    child.stdin.on("error", () => undefined);
    const frames = Math.round(length * FPS);
    try {
      for (let i = 0; i < frames; i++) {
        if (i % 10 === 0 && Date.now() > deadline) throw new Error("render_timeout");
        renderFrame(ctx, octx, st, Math.min(length, i / FPS), length);
        fx?.draw(ctx, Math.min(length, i / FPS));
        const px = Buffer.from(canvas.data());
        if (px.length !== w * h * 4) throw new Error("bad_frame_size");
        if (!child.stdin.write(px)) await new Promise<void>((r) => child.stdin.once("drain", () => r()));
      }
      child.stdin.end();
    } catch (e) {
      child.kill("SIGKILL");
      await done.catch(() => undefined);
      throw e;
    }
    const code = await done;
    if (code !== 0) throw new Error(`ffmpeg_failed: ${err.replace(/\s+/g, " ").trim().slice(-160)}`);
    const mp4 = await readFile(out);
    if (mp4.length < 20_000) throw new Error("render_too_small");
    return mp4;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
