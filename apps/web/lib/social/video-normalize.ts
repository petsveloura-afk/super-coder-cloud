import "server-only";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Wave 67 — TikTok rejects a video whose frame rate is not a steady 23–60 fps ("frame_rate_check_failed"). A video recorded in the browser
 * (MediaRecorder / canvas) has a variable frame rate and no frame-rate header, so it is normalised first: H.264 + AAC MP4, constant 30 fps,
 * even dimensions, yuv420p, "faststart". Never throws: returns null when ffmpeg is not available or fails — the caller then sends the original.
 */
let ensuring: Promise<string> | null = null;

/**
 * The ffmpeg binary comes from the ffmpeg-static package. Some installs do not run package scripts (pnpm 10 skips them unless allowed),
 * so when the binary is missing it is fetched once, at run time, with the package's own installer. Falls back to a system "ffmpeg".
 */
export function ensureFfmpeg(): Promise<string> {
  ensuring ??= (async () => {
    const req = createRequire(path.join(process.cwd(), "package.json"));
    let bin: string | null = null;
    try {
      bin = req("ffmpeg-static") as string | null;
    } catch {
      bin = null;
    }
    if (bin && existsSync(bin)) return bin;
    if (bin) {
      try {
        const installJs = path.join(path.dirname(req.resolve("ffmpeg-static/package.json")), "install.js");
        await new Promise<void>((resolve) => execFile(process.execPath, [installJs], { cwd: path.dirname(installJs), timeout: 120_000 }, () => resolve()));
        if (existsSync(bin)) return bin;
      } catch {
        /* fall through */
      }
    }
    ensuring = null; // try again on the next video
    return "ffmpeg";
  })();
  return ensuring;
}

export const FFMPEG_NORMALIZE_ARGS = (input: string, output: string): string[] => [
  "-v", "error", "-y", "-i", input,
  "-vf", "fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p",
  "-r", "30", "-fps_mode", "cfr",
  "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-profile:v", "high",
  "-c:a", "aac", "-b:a", "128k", "-ar", "44100",
  "-movflags", "+faststart", output,
];

export type NormalizeResult = { status: "ok"; buffer: Buffer } | { status: "no_ffmpeg" | "timeout" | "unreadable"; detail: string };

/** wave 68 — the same conversion, but says WHY it did not happen: no ffmpeg on this server, a timeout, or a file ffmpeg itself cannot read (a broken video) */
export async function normalizeVideoDetailed(input: Buffer, timeoutMs = 150_000): Promise<NormalizeResult> {
  let dir: string | null = null;
  try {
    dir = await mkdtemp(path.join(tmpdir(), "scc-vid-"));
    const inFile = path.join(dir, "in.bin");
    const outFile = path.join(dir, "out.mp4");
    await writeFile(inFile, input);
    const bin = await ensureFfmpeg();
    const run = await new Promise<{ code: number | null; err: string; spawnError?: string; timedOut?: boolean }>((resolve) => {
      let err = "";
      const child = spawn(bin, FFMPEG_NORMALIZE_ARGS(inFile, outFile), { stdio: ["ignore", "ignore", "pipe"] });
      child.stderr?.on("data", (d) => {
        err = (err + String(d)).slice(-600);
      });
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve({ code: null, err, timedOut: true });
      }, timeoutMs);
      child.on("error", (e) => {
        clearTimeout(timer);
        resolve({ code: null, err, spawnError: e.message });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code, err });
      });
    });
    if (run.spawnError) return { status: "no_ffmpeg", detail: run.spawnError.slice(0, 160) };
    if (run.timedOut) return { status: "timeout", detail: "ffmpeg timed out" };
    if (run.code !== 0) return { status: "unreadable", detail: run.err.replace(/\s+/g, " ").trim().slice(-200) || `ffmpeg exit ${run.code}` };
    const out = await readFile(outFile);
    return out.length > 1000 ? { status: "ok", buffer: out } : { status: "unreadable", detail: "ffmpeg produced an empty file" };
  } catch (e) {
    return { status: "no_ffmpeg", detail: (e as Error).message.slice(0, 160) };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function normalizeVideoForTiktok(input: Buffer, timeoutMs = 150_000): Promise<Buffer | null> {
  const r = await normalizeVideoDetailed(input, timeoutMs);
  return r.status === "ok" ? r.buffer : null;
}
