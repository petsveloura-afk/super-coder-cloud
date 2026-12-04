import "server-only";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Wave 67 — TikTok rejects a video whose frame rate is not a steady 23–60 fps ("frame_rate_check_failed"). A video recorded in the browser
 * (MediaRecorder / canvas) has a variable frame rate and no frame-rate header, so it is normalised first: H.264 + AAC MP4, constant 30 fps,
 * even dimensions, yuv420p, "faststart". Never throws: returns null when ffmpeg is not available or fails — the caller then sends the original.
 */
function ffmpegPath(): string {
  try {
    const req = createRequire(path.join(process.cwd(), "package.json"));
    const p = req("ffmpeg-static") as string | null;
    if (p) return p;
  } catch {
    /* fall through to a system ffmpeg */
  }
  return "ffmpeg";
}

export const FFMPEG_NORMALIZE_ARGS = (input: string, output: string): string[] => [
  "-v", "error", "-y", "-i", input,
  "-vf", "fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p",
  "-r", "30", "-fps_mode", "cfr",
  "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-profile:v", "high",
  "-c:a", "aac", "-b:a", "128k", "-ar", "44100",
  "-movflags", "+faststart", output,
];

export async function normalizeVideoForTiktok(input: Buffer, timeoutMs = 150_000): Promise<Buffer | null> {
  let dir: string | null = null;
  try {
    dir = await mkdtemp(path.join(tmpdir(), "scc-vid-"));
    const inFile = path.join(dir, "in.bin");
    const outFile = path.join(dir, "out.mp4");
    await writeFile(inFile, input);
    const ok = await new Promise<boolean>((resolve) => {
      const child = spawn(ffmpegPath(), FFMPEG_NORMALIZE_ARGS(inFile, outFile), { stdio: ["ignore", "ignore", "pipe"] });
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve(false);
      }, timeoutMs);
      child.on("error", () => {
        clearTimeout(timer);
        resolve(false);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve(code === 0);
      });
    });
    if (!ok) return null;
    const out = await readFile(outFile);
    return out.length > 1000 ? out : null;
  } catch {
    return null;
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
