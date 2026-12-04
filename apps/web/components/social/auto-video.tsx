"use client";

import { useRef, useState } from "react";
import { Clapperboard, Music2 } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n/client";
import { Button } from "@/components/ui/primitives";
import { MOTION_PALETTES, baseMime, canvasSize, pickRecorderType, type MotionAspect } from "@/lib/social/motion-core";
import { buildMusic, buildStoryboard, pickMood, sceneAt, seedFrom, videoSeconds } from "@/lib/social/storyboard-core";
import { createMusic } from "@/lib/social/music-engine";
import { drawFrame, putBlob, type Opts } from "@/components/social/motion-studio";
import { FreeVideoStudio } from "@/components/social/free-video-studio";
import { AiVideoPanel } from "@/components/social/ai-video-panel";
import { aiImageProAction, createMediaUploadAction } from "@/app/[locale]/(dashboard)/social/studio-actions";

/**
 * Wave 63 — "Create a professional video" for TikTok / YouTube posts.
 * The post's own sentences become the scenes (hook → key points → call to action); every scene gets a picture made from ITS sentence, so each shot matches
 * the topic; the scenes move (camera, headline, call-to-action card), cut on the beat of a generated soundtrack that fits the mood of the post
 * (offer, calm, premium, playful, friendly) — recorded together in the browser (MP4 where supported) and attached to the post.
 * The music is synthesized (royalty-free). TikTok's own sound library cannot be used by any app through TikTok's publishing API.
 */

const loadImage = (src: string): Promise<HTMLImageElement | null> =>
  new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });

const AUDIO_TYPES = ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4;codecs=avc1,mp4a.40.2", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus"];

function QuickAutoVideo(p: { body: string; image: string; brand?: string; aspect: MotionAspect; hasVideo: boolean; onVideo: (url: string) => void; onImage?: (url: string) => void }) {
  const { t, locale } = useI18n();
  const [music, setMusic] = useState(true);
  const [busy, setBusy] = useState<null | { phase: "pics" | "rec" | "up"; n: number; total?: number }>(null);
  const cancel = useRef(false);
  const mood = pickMood(p.body);
  const canMake = p.body.trim().length >= 10 && !busy;

  const make = async () => {
    cancel.current = false;
    try {
      if (typeof MediaRecorder === "undefined") return void toast.error(t("social.motion.unsupported"));
      const cta = t("social.motion.ctaDefault");
      const probe = buildStoryboard(p.body, { cta, brand: p.brand, bpm: mood.bpm });
      const seconds = videoSeconds(probe.length);
      const scenes = buildStoryboard(p.body, { seconds, cta, brand: p.brand, bpm: mood.bpm });
      // 1. a picture for every scene, made from that scene's own sentence (the post's picture, if it has one, opens the video)
      const urls: string[] = [];
      for (let i = 0; i < scenes.length; i++) {
        setBusy({ phase: "pics", n: i + 1, total: scenes.length });
        let url = i === 0 ? p.image : "";
        if (!url && scenes[i]!.kind !== "cta") {
          const r = await aiImageProAction({ locale, topic: scenes[i]!.topic, postText: p.body.slice(0, 600), platform: "instagram" });
          url = r.data?.images?.[0]?.url ?? "";
          if (url && i === 0) p.onImage?.(url);
        }
        urls.push(url || urls[urls.length - 1] || p.image || "");
      }
      const imgs = await Promise.all(urls.map((u) => (u ? loadImage(u) : Promise.resolve(null))));
      // 2. the canvas, the soundtrack and the recorder
      const { w, h } = canvasSize(p.aspect);
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const off = document.createElement("canvas");
      off.width = w;
      off.height = h;
      const ctx = canvas.getContext("2d");
      const octx = off.getContext("2d");
      if (!ctx || !octx || typeof canvas.captureStream !== "function") return void toast.error(t("social.motion.unsupported"));
      const seed = seedFrom(p.body);
      const track = music ? createMusic(buildMusic(mood, seconds, seed), mood, seconds) : null;
      const stream = canvas.captureStream(30);
      const mixed = new MediaStream([...stream.getVideoTracks(), ...(track ? track.stream.getAudioTracks() : [])]);
      const mime = (track ? AUDIO_TYPES.find((x) => MediaRecorder.isTypeSupported(x)) : undefined) ?? pickRecorderType((x) => MediaRecorder.isTypeSupported(x));
      if (!mime) return void toast.error(t("social.motion.unsupported"));
      const recorder = new MediaRecorder(mixed, { mimeType: mime, videoBitsPerSecond: 6_000_000 });
      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      const stopped = new Promise<void>((resolve) => (recorder.onstop = () => resolve()));
      const pal = MOTION_PALETTES[seed % MOTION_PALETTES.length]!;
      const font = getComputedStyle(document.body).fontFamily || "system-ui, sans-serif";
      const optsFor = (i: number): Opts => {
        const s = scenes[i]!;
        const last = s.kind === "cta";
        return { template: "kenburns", palette: pal, headline: last ? (p.brand || s.caption) : s.caption, sub: "", cta: last ? cta : "", brand: last ? (p.brand ?? "") : "", font, seed: seed + i };
      };
      // a scene is drawn from 8 % to 88 % of its own timeline (headline in, no fade-out of its own)
      const drawScene = (c: CanvasRenderingContext2D, i: number, prog: number) => drawFrame(c, w, h, imgs[i] ?? null, 0.08 + 0.8 * prog, optsFor(i));
      // 3. record: video + music together
      setBusy({ phase: "rec", n: 0 });
      recorder.start(250);
      track?.start();
      const t0 = performance.now();
      const FADE = 0.35;
      await new Promise<void>((resolve) => {
        const step = (now: number) => {
          if (cancel.current) return resolve();
          const tt = Math.min(seconds, (now - t0) / 1000);
          const { index, p: prog } = sceneAt(scenes, tt);
          drawScene(ctx, index, prog);
          // a short cross-fade into the next scene, on the beat
          const s = scenes[index]!;
          const next = scenes[index + 1];
          if (next && s.end - tt < FADE) {
            drawScene(octx, index + 1, 0);
            ctx.globalAlpha = 1 - (s.end - tt) / FADE;
            ctx.drawImage(off, 0, 0);
            ctx.globalAlpha = 1;
          }
          if (index === scenes.length - 1 && seconds - tt < 0.6) {
            ctx.fillStyle = `rgba(0,0,0,${1 - (seconds - tt) / 0.6})`;
            ctx.fillRect(0, 0, w, h);
          }
          setBusy({ phase: "rec", n: Math.round((tt / seconds) * 100) });
          if (tt < seconds) requestAnimationFrame(step);
          else resolve();
        };
        requestAnimationFrame(step);
      });
      recorder.stop();
      await stopped;
      track?.stop();
      stream.getTracks().forEach((x) => x.stop());
      if (cancel.current) return;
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
    <div className="space-y-2 rounded-xl border border-accent/30 bg-surface/60 p-3 text-[13px]" data-testid="auto-video">
      <div className="flex flex-wrap items-center gap-2">
        <Clapperboard className="h-4 w-4 text-accent" aria-hidden />
        <p className="font-medium">{t("social.autoVideo.title")}</p>
        <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11.5px] text-accent">{t(`social.autoVideo.mood_${mood.key}`)}</span>
      </div>
      <p className="text-[12px] text-muted">{t(p.hasVideo ? "social.autoVideo.hasVideo" : "social.autoVideo.hint")}</p>
      <label className="inline-flex items-center gap-2 text-[12.5px]">
        <input type="checkbox" checked={music} onChange={(e) => setMusic(e.target.checked)} disabled={Boolean(busy)} />
        <Music2 className="h-3.5 w-3.5" aria-hidden /> {t("social.autoVideo.music")}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" onClick={() => void make()} disabled={!canMake} loading={Boolean(busy)} data-testid="auto-video-make">
          <Clapperboard className="h-4 w-4" /> {t(p.hasVideo ? "social.autoVideo.again" : "social.autoVideo.make")}
        </Button>
        {busy ? (
          <span className="text-[12px] text-muted">{busy.phase === "pics" ? t("social.autoVideo.pics", { n: busy.n, total: busy.total ?? 0 }) : t(busy.phase === "rec" ? "social.motion.recording" : "social.motion.uploading", { n: busy.n })}</span>
        ) : null}
      </div>
      <p className="text-[11.5px] text-subtle">{t("social.autoVideo.soundNote")}</p>
    </div>
  );
}


/**
 * Wave 64 — the editor's video maker for TikTok / YouTube posts, three ways to make the video:
 *   free      the professional studio — no credits (a few free videos a month, admin unlimited)
 *   pictures  the quick maker with AI pictures (uses image credits) — the wave 63 way, unchanged
 *   credits   the AI video engine (credits)
 */
export function AutoVideoPanel(p: { body: string; image: string; brand?: string; aspect: MotionAspect; hasVideo: boolean; onVideo: (url: string) => void; onImage?: (url: string) => void }) {
  const { t } = useI18n();
  const [mode, setMode] = useState<"free" | "pictures" | "credits">("free");
  return (
    <div className="space-y-2 rounded-xl border border-accent/30 bg-surface/60 p-3 text-[13px]" data-testid="auto-video">
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label={t("social.autoVideo.title")}>
        {(["free", "pictures", "credits"] as const).map((m) => (
          <button key={m} type="button" role="tab" aria-selected={mode === m} onClick={() => setMode(m)} className={`rounded-full border px-3 py-1 text-[12.5px] transition ${mode === m ? "border-accent bg-accent-soft font-semibold text-accent" : "border-line text-muted hover:text-fg"}`}>
            {t(`social.autoVideo.mode_${m}`)}
          </button>
        ))}
      </div>
      {mode === "free" ? <FreeVideoStudio {...p} onNeedCredits={() => setMode("credits")} /> : null}
      {mode === "pictures" ? <QuickAutoVideo {...p} /> : null}
      {mode === "credits" ? <AiVideoPanel body={p.body} ig={p.aspect !== "16:9"} onVideo={p.onVideo} /> : null}
    </div>
  );
}
