"use client";

import { useEffect, useRef, useState } from "react";
import { Clapperboard, Gift, Music2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n/client";
import { Button, Select } from "@/components/ui/primitives";
import { MOTION_PALETTES, baseMime, canvasSize, pickRecorderType, type MotionAspect } from "@/lib/social/motion-core";
import { MOODS, buildMusic, pickMood, seedFrom } from "@/lib/social/storyboard-core";
import { buildSfx, planSeconds, planTimeline, timelineEnd } from "@/lib/social/video-plan-core";
import { createMusic } from "@/lib/social/music-engine";
import { renderFrame, type RenderState } from "@/lib/social/video-render";
import { putBlob } from "@/components/social/motion-studio";
import { createMediaUploadAction } from "@/app/[locale]/(dashboard)/social/studio-actions";
import { freeSceneImageAction, freeVideoPlanAction, freeVideoQuotaAction } from "@/app/[locale]/(dashboard)/social/free-video-actions";
import type { FreeQuota } from "@/lib/social/free-video-core";

/**
 * Wave 64 — the free professional video studio. No credits: the director (free routed AI) reads the post and writes the whole video —
 * hook, key scenes, call to action, a picture for every scene that matches ITS sentence (free AI tiers / real photos / a designed card),
 * camera moves, kinetic captions, transitions on the beat, music that fits the mood and sound effects at the cuts — rendered and
 * recorded in the browser, then attached to the post. A few free videos each month (admin: unlimited); beyond that the person can
 * choose the credits engine (AI video) from the switch above.
 */
const AUDIO_TYPES = ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4;codecs=avc1,mp4a.40.2", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus"];

const loadImage = (src: string): Promise<HTMLImageElement | null> =>
  new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });

const luminance = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
};

export function FreeVideoStudio(p: { body: string; image: string; brand?: string; aspect: MotionAspect; hasVideo: boolean; onVideo: (url: string) => void; onImage?: (url: string) => void; onNeedCredits?: () => void }) {
  const { t, locale } = useI18n();
  const [quota, setQuota] = useState<FreeQuota | null>(null);
  const [music, setMusic] = useState(true);
  const [hd, setHd] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [busy, setBusy] = useState<null | { phase: "plan" | "pics" | "rec" | "up"; n: number; total?: number }>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const mood = pickMood(p.body);
  const { w, h } = canvasSize(p.aspect);

  useEffect(() => {
    void freeVideoQuotaAction({ locale }).then((r) => r.data && setQuota(r.data.quota));
  }, [locale]);

  const canMake = p.body.trim().length >= 10 && !busy && (quota ? quota.allowed : true);

  const make = async () => {
    try {
      if (typeof MediaRecorder === "undefined") return void toast.error(t("social.motion.unsupported"));
      const cta = t("social.motion.ctaDefault");
      // 1. the director writes the video from the post
      setBusy({ phase: "plan", n: 0 });
      const planned = await freeVideoPlanAction({ locale, body: p.body, cta, brand: p.brand, seconds: seconds || undefined });
      if (planned.error || !planned.data) {
        const k = planned.error ?? "social.autoVideo.failed";
        if (k === "social.autoVideo.freeUsedUp") p.onNeedCredits?.();
        return void toast.error(t(k));
      }
      const plan = planned.data.plan;
      setQuota(planned.data.quota);
      const spec = MOODS[plan.mood];
      const total = planSeconds(plan, seconds || undefined);
      const timed = planTimeline(plan, { seconds: total, bpm: spec.bpm });
      const length = timelineEnd(timed);
      // 2. a picture for every scene — free engines, two at a time
      const vertical = p.aspect !== "16:9";
      const urls: string[] = new Array(timed.length).fill("");
      let done = 0;
      const queue = timed.map((_, i) => i);
      const worker = async () => {
        for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
          if (i === 0 && p.image) urls[i] = p.image;
          else {
            const r = await freeSceneImageAction({ locale, visual: timed[i]!.visual || timed[i]!.caption, world: plan.world, vertical });
            urls[i] = r.data?.url ?? "";
            if (urls[i] && i === 0) p.onImage?.(urls[i]!);
          }
          done++;
          setBusy({ phase: "pics", n: done, total: timed.length });
        }
      };
      setBusy({ phase: "pics", n: 0, total: timed.length });
      await Promise.all([worker(), worker()]);
      const imgs = await Promise.all(urls.map((u) => (u ? loadImage(u) : Promise.resolve(null))));
      // 3. canvas, soundtrack, recorder
      const size = hd ? (vertical ? { w: 1080, h: p.aspect === "9:16" ? 1920 : 1350 } : { w: 1920, h: 1080 }) : { w, h };
      const canvas = canvasRef.current ?? document.createElement("canvas");
      canvas.width = size.w;
      canvas.height = size.h;
      const off = document.createElement("canvas");
      off.width = size.w;
      off.height = size.h;
      const ctx = canvas.getContext("2d");
      const octx = off.getContext("2d");
      if (!ctx || !octx || typeof canvas.captureStream !== "function") return void toast.error(t("social.motion.unsupported"));
      const seed = seedFrom(p.body);
      const pal = plan.palette ?? { ...MOTION_PALETTES[seed % MOTION_PALETTES.length]! };
      const st: RenderState = {
        w: size.w,
        h: size.h,
        scenes: timed,
        imgs,
        palette: { a: pal.a, b: pal.b, text: pal.text },
        accent: luminance(pal.b) > 0.65 ? "#e11d48" : "#ffd23f",
        font: getComputedStyle(document.body).fontFamily || "system-ui, sans-serif",
        brand: (p.brand ?? "").trim(),
        cta,
        seed,
      };
      const track = music ? createMusic(buildMusic(spec, length, seed), spec, length, buildSfx(timed)) : null;
      const stream = canvas.captureStream(30);
      const mixed = new MediaStream([...stream.getVideoTracks(), ...(track ? track.stream.getAudioTracks() : [])]);
      const mime = (track ? AUDIO_TYPES.find((x) => MediaRecorder.isTypeSupported(x)) : undefined) ?? pickRecorderType((x) => MediaRecorder.isTypeSupported(x));
      if (!mime) return void toast.error(t("social.motion.unsupported"));
      const recorder = new MediaRecorder(mixed, { mimeType: mime, videoBitsPerSecond: hd ? 10_000_000 : 6_000_000 });
      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      const stopped = new Promise<void>((resolve) => (recorder.onstop = () => resolve()));
      setBusy({ phase: "rec", n: 0 });
      recorder.start(250);
      track?.start();
      const t0 = performance.now();
      await new Promise<void>((resolve) => {
        const step = (now: number) => {
          const tt = Math.min(length, (now - t0) / 1000);
          renderFrame(ctx, octx, st, tt, length);
          setBusy({ phase: "rec", n: Math.round((tt / length) * 100) });
          if (tt < length) requestAnimationFrame(step);
          else resolve();
        };
        requestAnimationFrame(step);
      });
      recorder.stop();
      await stopped;
      track?.stop();
      stream.getTracks().forEach((x) => x.stop());
      const type = baseMime(mime);
      const blob = new Blob(chunks, { type });
      if (blob.size < 10_000) throw new Error("social.motion.failed");
      // 4. upload and attach
      setBusy({ phase: "up", n: 0 });
      const r = await createMediaUploadAction({ locale, type, size: blob.size });
      if (r.error || !r.data) throw new Error(r.error ?? "social.post.uploadFailed");
      await putBlob(r.data.signedUrl, blob, type, (n) => setBusy({ phase: "up", n }));
      p.onVideo(r.data.publicUrl);
      toast.success(t(type === "video/mp4" ? "social.autoVideo.done" : "social.autoVideo.doneWebm"));
    } catch (e) {
      const k = (e as Error).message;
      toast.error(t(k.startsWith("social.") ? k : "social.autoVideo.failed"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-2" data-testid="free-video-studio">
      <div className="flex flex-wrap items-center gap-2">
        <Gift className="h-4 w-4 text-accent" aria-hidden />
        <p className="font-medium">{t("social.autoVideo.freeTitle")}</p>
        <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11.5px] text-accent">{t(`social.autoVideo.mood_${mood.key}`)}</span>
        {quota ? (
          <span className="rounded-full border border-line px-2 py-0.5 text-[11.5px] text-muted" data-testid="free-video-left">
            {quota.unlimited ? t("social.autoVideo.unlimited") : t("social.autoVideo.left", { n: quota.left ?? 0, total: quota.allowance ?? 0 })}
          </span>
        ) : null}
      </div>
      <p className="text-[12px] text-muted">{t(p.hasVideo ? "social.autoVideo.hasVideo" : "social.autoVideo.freeHint")}</p>
      <div className="flex flex-wrap items-center gap-3 text-[12.5px]">
        <label className="inline-flex items-center gap-2">
          <input type="checkbox" checked={music} onChange={(e) => setMusic(e.target.checked)} disabled={Boolean(busy)} />
          <Music2 className="h-3.5 w-3.5" aria-hidden /> {t("social.autoVideo.musicSfx")}
        </label>
        <label className="inline-flex items-center gap-2">
          <input type="checkbox" checked={hd} onChange={(e) => setHd(e.target.checked)} disabled={Boolean(busy)} /> {t("social.autoVideo.hd")}
        </label>
        <label className="inline-flex items-center gap-2">
          {t("social.motion.length")}
          <Select className="h-8 w-24" value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} disabled={Boolean(busy)}>
            <option value={0}>{t("social.autoVideo.auto")}</option>
            {[12, 15, 20, 30, 45].map((s) => (
              <option key={s} value={s}>
                {s}s
              </option>
            ))}
          </Select>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" onClick={() => void make()} disabled={!canMake} loading={Boolean(busy)} data-testid="free-video-make">
          <Sparkles className="h-4 w-4" /> {t(p.hasVideo ? "social.autoVideo.again" : "social.autoVideo.freeMake")}
        </Button>
        {quota && !quota.allowed ? (
          <button type="button" className="text-[12.5px] font-semibold text-accent hover:underline" onClick={() => p.onNeedCredits?.()}>
            {t("social.autoVideo.useCredits")}
          </button>
        ) : null}
        {busy ? (
          <span className="text-[12px] text-muted">
            {busy.phase === "plan" ? t("social.autoVideo.planning") : busy.phase === "pics" ? t("social.autoVideo.pics", { n: busy.n, total: busy.total ?? 0 }) : t(busy.phase === "rec" ? "social.motion.recording" : "social.motion.uploading", { n: busy.n })}
          </span>
        ) : null}
      </div>
      <canvas ref={canvasRef} width={w} height={h} className={busy?.phase === "rec" ? "mx-auto block max-h-[420px] w-auto max-w-full rounded-xl border border-line" : "hidden"} aria-label={t("social.motion.preview")} />
      <p className="flex items-center gap-1 text-[11.5px] text-subtle">
        <Clapperboard className="h-3 w-3" aria-hidden /> {t("social.autoVideo.soundNote")}
      </p>
    </div>
  );
}
