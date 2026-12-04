/**
 * Wave 64 — the marketing-video renderer (browser canvas, no server code). One function draws any moment of the video:
 *   renderFrame(ctx, off, state, t)
 * Scenes: a picture with a real camera move (zoom in / out, pan, push), colour grade, soft scrims, floating light, kinetic captions that
 * pop word by word (the key words in the accent colour with an underline sweep), a story-style progress bar, the brand tag and a
 * call-to-action card. Between scenes: fade / slide / zoom / wipe / flash, cut on the beat. Works for Hebrew / Arabic (right to left) too.
 * It only reads the plan and the loaded pictures; the same function paints the live preview and the recording.
 */
import { coverRect, easeInOutCubic, easeOutBack, easeOutCubic, isRtl, seg, wrapLines } from "./motion-core";
import { frameAt, type Motion, type TimedScene } from "./video-plan-core";
import { rng } from "./storyboard-core";

export interface RenderState {
  w: number;
  h: number;
  scenes: TimedScene[];
  imgs: (HTMLImageElement | null)[];
  palette: { a: string; b: string; text: string };
  accent: string;
  font: string;
  brand: string;
  cta: string;
  seed: number;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** camera: zoom and pan (−1..1) of the picture for a motion at progress p */
export function cameraFor(motion: Motion, p: number): { zoom: number; panX: number; panY: number } {
  const e = easeInOutCubic(p);
  switch (motion) {
    case "zoom_out":
      return { zoom: 1.24 - 0.18 * e, panX: 0.15 * (1 - e), panY: -0.1 * (1 - e) };
    case "pan_left":
      return { zoom: 1.16, panX: 0.7 - 1.4 * e, panY: 0.05 };
    case "pan_right":
      return { zoom: 1.16, panX: -0.7 + 1.4 * e, panY: -0.05 };
    case "push":
      return { zoom: 1.0 + 0.32 * e, panX: 0, panY: -0.2 * e };
    default:
      return { zoom: 1.04 + 0.2 * e, panX: -0.2 + 0.4 * e, panY: 0.12 - 0.24 * e };
  }
}

function background(ctx: CanvasRenderingContext2D, st: RenderState, i: number, p: number, t: number) {
  const { w, h } = st;
  const s = st.scenes[i]!;
  const img = st.imgs[i] ?? null;
  if (img && img.naturalWidth) {
    const cam = cameraFor(s.motion, p);
    const r = coverRect(img.naturalWidth, img.naturalHeight, w, h, cam.zoom, cam.panX, cam.panY);
    ctx.drawImage(img, r.sx, r.sy, r.sw, r.sh, 0, 0, w, h);
    // colour grade: a soft wash of the brand colour so every shot belongs to the same film
    ctx.save();
    ctx.globalCompositeOperation = "soft-light";
    ctx.globalAlpha = 0.5;
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, st.palette.a);
    g.addColorStop(1, st.palette.b);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  } else {
    // no picture: an animated gradient with moving light shapes (still a designed scene, never a blank one)
    const ang = p * Math.PI * 0.8 + i;
    const g = ctx.createLinearGradient(w / 2 - Math.cos(ang) * w, h / 2 - Math.sin(ang) * h, w / 2 + Math.cos(ang) * w, h / 2 + Math.sin(ang) * h);
    g.addColorStop(0, st.palette.a);
    g.addColorStop(1, st.palette.b);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    const r = rng(st.seed + i * 17);
    for (let k = 0; k < 5; k++) {
      const x = r() * w + Math.sin(t * 0.6 + k) * w * 0.08;
      const y = r() * h + Math.cos(t * 0.5 + k * 2) * h * 0.06;
      const rad = (0.18 + r() * 0.28) * Math.min(w, h);
      const rg = ctx.createRadialGradient(x, y, 0, x, y, rad);
      rg.addColorStop(0, "rgba(255,255,255,0.22)");
      rg.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = rg;
      ctx.fillRect(0, 0, w, h);
    }
  }
  // scrims: legible text on any picture
  const top = ctx.createLinearGradient(0, 0, 0, h * 0.28);
  top.addColorStop(0, "rgba(0,0,0,0.45)");
  top.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = top;
  ctx.fillRect(0, 0, w, h * 0.28);
  const bot = ctx.createLinearGradient(0, h * 0.4, 0, h);
  bot.addColorStop(0, "rgba(0,0,0,0)");
  bot.addColorStop(1, "rgba(0,0,0,0.72)");
  ctx.fillStyle = bot;
  ctx.fillRect(0, h * 0.4, w, h * 0.6);
  // vignette
  const v = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.45, w / 2, h / 2, Math.max(w, h) * 0.75);
  v.addColorStop(0, "rgba(0,0,0,0)");
  v.addColorStop(1, "rgba(0,0,0,0.38)");
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, w, h);
  // floating light
  const r = rng(st.seed + i * 31);
  ctx.save();
  for (let k = 0; k < 12; k++) {
    const bx = r() * w;
    const by = ((r() * h - t * (12 + r() * 26)) % h + h) % h;
    const br = (0.006 + r() * 0.016) * Math.min(w, h);
    ctx.globalAlpha = 0.07 + r() * 0.12;
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(bx, by, br, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

interface Placed {
  text: string;
  x: number;
  y: number;
  wordW: number;
  at: number;
  emphasized: boolean;
}

/** lay the caption out in lines (right to left for Hebrew / Arabic), one placed word at a time */
function layoutCaption(ctx: CanvasRenderingContext2D, s: TimedScene, size: number, cx: number, cy: number, maxW: number, font: string): { placed: Placed[]; lh: number } {
  ctx.font = `900 ${size}px ${font}`;
  const rtl = isRtl(s.caption);
  ctx.direction = rtl ? "rtl" : "ltr";
  const lines = wrapLines(s.caption, maxW, (x) => ctx.measureText(x).width, 4);
  const lh = size * 1.22;
  const space = ctx.measureText(" ").width || size * 0.3;
  const placed: Placed[] = [];
  let wi = 0;
  const top = cy - ((lines.length - 1) * lh) / 2;
  lines.forEach((line, li) => {
    const ws = line.split(/\s+/).filter(Boolean);
    const widths = ws.map((x) => ctx.measureText(x).width);
    const total = widths.reduce((a, b) => a + b, 0) + space * Math.max(0, ws.length - 1);
    let x = rtl ? cx + total / 2 : cx - total / 2;
    ws.forEach((word, k) => {
      const tw = s.words[wi] ?? { at: s.start + 0.2, emphasized: false };
      const wx = rtl ? x - widths[k]! / 2 : x + widths[k]! / 2;
      placed.push({ text: word, x: wx, y: top + li * lh, wordW: widths[k]!, at: tw.at, emphasized: tw.emphasized });
      x += (rtl ? -1 : 1) * (widths[k]! + space);
      wi++;
    });
  });
  return { placed, lh };
}

function drawCaption(ctx: CanvasRenderingContext2D, st: RenderState, s: TimedScene, t: number, cy: number, size: number) {
  const { w } = st;
  const { placed, lh } = layoutCaption(ctx, s, size, w / 2, cy, w * 0.84, st.font);
  const rtl = isRtl(s.caption);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.direction = rtl ? "rtl" : "ltr";
  for (const pw of placed) {
    const k = easeOutBack(seg(t, pw.at, pw.at + 0.28));
    if (k <= 0.01) continue;
    const sc = (0.7 + 0.3 * Math.min(1.15, k)) * (pw.emphasized ? 1.1 : 1);
    ctx.save();
    ctx.globalAlpha = Math.min(1, k * 1.4);
    ctx.translate(pw.x, pw.y + (1 - Math.min(1, k)) * size * 0.4);
    ctx.scale(sc, sc);
    ctx.font = `900 ${size}px ${st.font}`;
    if (pw.emphasized) {
      // underline sweep under the key word
      const u = easeOutCubic(seg(t, pw.at + 0.1, pw.at + 0.5));
      ctx.fillStyle = st.accent;
      roundRect(ctx, -pw.wordW / 2, size * 0.46, pw.wordW * u, size * 0.1, size * 0.05);
      ctx.fill();
    }
    ctx.lineJoin = "round";
    ctx.lineWidth = size * 0.1;
    ctx.strokeStyle = "rgba(0,0,0,0.38)";
    ctx.strokeText(pw.text, 0, 0);
    ctx.shadowColor = "rgba(0,0,0,0.5)";
    ctx.shadowBlur = size * 0.35;
    ctx.fillStyle = pw.emphasized ? st.accent : "#ffffff";
    ctx.fillText(pw.text, 0, 0);
    ctx.restore();
  }
  return lh;
}

function drawCta(ctx: CanvasRenderingContext2D, st: RenderState, s: TimedScene, t: number) {
  const { w, h } = st;
  const k = easeOutBack(seg(t, s.start + 0.5, s.start + 0.95));
  if (k <= 0 || !st.cta) return;
  const size = Math.round(Math.min(w, h) * 0.05);
  ctx.save();
  ctx.font = `900 ${size}px ${st.font}`;
  ctx.direction = isRtl(st.cta) ? "rtl" : "ltr";
  const tw = Math.min(w * 0.82, ctx.measureText(st.cta).width + size * 3);
  const ph = size * 2.5;
  const pulse = 1 + Math.sin(t * 6) * 0.025;
  ctx.translate(w / 2, h * 0.76);
  ctx.scale(Math.max(0.01, k) * pulse, Math.max(0.01, k) * pulse);
  ctx.shadowColor = "rgba(0,0,0,0.4)";
  ctx.shadowBlur = 30;
  roundRect(ctx, -tw / 2, -ph / 2, tw, ph, ph / 2);
  const g = ctx.createLinearGradient(-tw / 2, 0, tw / 2, 0);
  g.addColorStop(0, st.accent);
  g.addColorStop(1, "#ffffff");
  ctx.fillStyle = g;
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.fillStyle = "#101018";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(st.cta, 0, size * 0.04, tw - size);
  ctx.restore();
  if (st.brand) {
    ctx.save();
    ctx.globalAlpha = Math.min(1, k);
    ctx.font = `700 ${Math.round(size * 0.8)}px ${st.font}`;
    ctx.direction = isRtl(st.brand) ? "rtl" : "ltr";
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffffff";
    ctx.shadowColor = "rgba(0,0,0,0.5)";
    ctx.shadowBlur = 12;
    ctx.fillText(st.brand, w / 2, h * 0.76 + ph * 0.95);
    ctx.restore();
  }
}

function drawScene(ctx: CanvasRenderingContext2D, st: RenderState, i: number, p: number, t: number) {
  const { w, h } = st;
  const s = st.scenes[i]!;
  const short = Math.min(w, h);
  ctx.save();
  background(ctx, st, i, p, t);
  const hook = s.kind === "hook";
  const cta = s.kind === "cta";
  drawCaption(ctx, st, s, t, hook ? h * 0.5 : cta ? h * 0.44 : h * 0.66, Math.round(short * (hook ? 0.092 : 0.074)));
  if (cta) drawCta(ctx, st, s, t);
  ctx.restore();
}

/** the overlay that stays on top of every scene: story progress bar and the brand tag */
function chrome(ctx: CanvasRenderingContext2D, st: RenderState, t: number, total: number) {
  const { w, h } = st;
  const n = st.scenes.length;
  const gap = w * 0.012;
  const barW = (w * 0.86 - gap * (n - 1)) / n;
  const y = h * 0.045;
  const th = Math.max(3, h * 0.0045);
  st.scenes.forEach((s, i) => {
    const x = w * 0.07 + i * (barW + gap);
    ctx.fillStyle = "rgba(255,255,255,0.28)";
    roundRect(ctx, x, y, barW, th, th / 2);
    ctx.fill();
    const f = Math.max(0, Math.min(1, (t - s.start) / Math.max(0.001, s.end - s.start)));
    if (f > 0) {
      ctx.fillStyle = "#ffffff";
      roundRect(ctx, x, y, barW * f, th, th / 2);
      ctx.fill();
    }
  });
  if (st.brand) {
    ctx.save();
    ctx.font = `800 ${Math.round(Math.min(w, h) * 0.034)}px ${st.font}`;
    ctx.direction = isRtl(st.brand) ? "rtl" : "ltr";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const tw = ctx.measureText(st.brand).width + Math.min(w, h) * 0.06;
    const ph = Math.min(w, h) * 0.07;
    ctx.fillStyle = "rgba(0,0,0,0.38)";
    roundRect(ctx, w / 2 - tw / 2, h * 0.075, tw, ph, ph / 2);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.fillText(st.brand, w / 2, h * 0.075 + ph / 2 + 1);
    ctx.restore();
  }
  // soft fade-out at the very end
  const rest = total - t;
  if (rest < 0.4) {
    ctx.fillStyle = `rgba(0,0,0,${1 - rest / 0.4})`;
    ctx.fillRect(0, 0, w, h);
  }
}

export function renderFrame(ctx: CanvasRenderingContext2D, off: CanvasRenderingContext2D, st: RenderState, t: number, total: number) {
  const { w, h } = st;
  const f = frameAt(st.scenes, t);
  drawScene(ctx, st, f.index, f.p, t);
  if (f.next !== null) {
    drawScene(off, st, f.next, 0, t);
    const e = easeInOutCubic(f.tp);
    const kind = st.scenes[f.index]!.transition;
    const oc = off.canvas;
    ctx.save();
    if (kind === "slide") {
      ctx.drawImage(oc, 0, (1 - e) * h);
    } else if (kind === "wipe") {
      ctx.beginPath();
      ctx.rect(0, 0, w * e, h);
      ctx.clip();
      ctx.drawImage(oc, 0, 0);
      ctx.restore();
      ctx.save();
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      ctx.fillRect(w * e - 3, 0, 6, h);
    } else if (kind === "zoom") {
      ctx.globalAlpha = e;
      const sc = 1.22 - 0.22 * e;
      ctx.translate(w / 2, h / 2);
      ctx.scale(sc, sc);
      ctx.drawImage(oc, -w / 2, -h / 2);
    } else if (kind === "flash") {
      if (e >= 0.5) ctx.drawImage(oc, 0, 0);
      ctx.fillStyle = `rgba(255,255,255,${Math.sin(Math.PI * e) * 0.85})`;
      ctx.fillRect(0, 0, w, h);
    } else {
      ctx.globalAlpha = e;
      ctx.drawImage(oc, 0, 0);
    }
    ctx.restore();
  }
  chrome(ctx, st, t, total);
}
