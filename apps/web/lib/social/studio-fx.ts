/**
 * Wave 70 — the "studio finish" of the server-rendered Motion Studio video.
 *
 * It is drawn ON TOP of every frame that video-render.renderFrame already painted (pictures, camera moves, captions, brand tag,
 * progress bar, call-to-action card), so nothing of the existing drawing is replaced or removed. It adds:
 *   • a pop-in icon badge for the topic of every scene (landing page, discount, chart, chat, clock …) with a ring burst
 *   • a flash + shock ring on the very first frames (the hook grabs the eye)
 *   • a light sweep on every cut
 *   • soft floating light particles and a cinematic vignette all the way through
 *   • a confetti burst when the call-to-action arrives
 * Pure drawing maths: no imports of server code. Never throws out of draw() — on any error the effect switches itself off and the
 * video continues exactly as it was without it.  STUDIO_FX=off switches it off.
 */
type Ctx = CanvasRenderingContext2D;
type Maker = { createCanvas: (w: number, h: number) => { getContext: (t: "2d") => unknown } };

export type FxOptions = {
  w: number;
  h: number;
  scenes: readonly object[];
  length: number;
  palette: { a: string; b: string; text: string };
  accent: string;
  seed: number;
};

export type FxSpan = { start: number; end: number; kind: string; text: string };

const START_KEYS = ["start", "t0", "at", "begin", "from", "startSec", "startTime", "t", "time"];
const END_KEYS = ["end", "t1", "to", "until", "endSec", "endTime"];
const DUR_KEYS = ["dur", "duration", "len", "d", "seconds", "length"];

const pick = (r: Record<string, unknown>, keys: string[]): number | null => {
  for (const k of keys) {
    const v = r[k];
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return null;
};

/** when every scene starts and ends — read from the plan's own timing, or split evenly when the plan has no readable timing */
export function sceneSpans(scenes: readonly object[], length: number): FxSpan[] {
  const raw = scenes.map((s) => {
    const r = s as Record<string, unknown>;
    return {
      kind: typeof r.kind === "string" ? r.kind : "",
      text: [r.caption, r.visual].filter((x): x is string => typeof x === "string").join(" "),
      start: pick(r, START_KEYS),
      end: pick(r, END_KEYS),
      dur: pick(r, DUR_KEYS),
    };
  });
  if (!raw.length) return [];
  const starts = raw.map((r) => r.start);
  const readable = starts.every((v) => v !== null) && starts.every((v, i) => i === 0 || (v as number) >= (starts[i - 1] as number)) && (starts[0] as number) >= 0 && (starts[starts.length - 1] as number) <= length;
  if (readable) {
    return raw.map((r, i) => {
      const start = r.start as number;
      const next = i + 1 < raw.length ? (raw[i + 1]!.start as number) : null;
      const end = i + 1 < raw.length ? (r.end ?? next ?? length) : (r.end ?? (r.dur !== null ? start + r.dur : length));
      return { start, end: Math.min(length, Math.max(start + 0.2, end)), kind: r.kind, text: r.text };
    });
  }
  const step = length / raw.length;
  return raw.map((r, i) => ({ start: i * step, end: (i + 1) * step, kind: r.kind, text: r.text }));
}

export type IconName = "percent" | "browser" | "rocket" | "chart" | "clock" | "chat" | "star" | "bulb" | "shield" | "cart" | "gift" | "heart" | "check" | "phone" | "target" | "bolt";

const ICON_RULES: [IconName, RegExp][] = [
  ["percent", /%|הנחה|מבצע|discount|sale|offer|خصم|عرض/i],
  ["browser", /דף נחיתה|אתר|עיצוב|landing|website|web ?site|webpage|design|موقع|صفحة|تصميم/i],
  ["chart", /המרות|לידים|מכירות|תוצאות|צמיחה|גרף|conversion|leads?|sales|results|growth|analytics|dashboard|roi|مبيعات|نتائج|نمو/i],
  ["bolt", /מהיר|מיידי|אוטומ|fast|instant|quick|automat|سريع|فوري/i],
  ["clock", /זמן|שעות|דקות|time|hours|minutes|deadline|وقت|ساعة/i],
  ["chat", /הודעה|שלחו|צור קשר|וואטסאפ|שיחה|message|contact|chat|whatsapp|dm|راسل|رسالة|تواصل/i],
  ["shield", /אמין|בטוח|אחריות|הגנה|trust|secure|safe|guarantee|ضمان|آمن|ثقة/i],
  ["cart", /חנות|קנ|רכיש|shop|store|buy|cart|متجر|شراء/i],
  ["gift", /מתנה|חג|חנוכה|gift|holiday|present|هدية|عيد/i],
  ["heart", /לקוח|אהב|קהילה|customer|client|love|community|عميل|عملاء|حب/i],
  ["phone", /אפליקצי|נייד|סמארטפון|app|mobile|phone|تطبيق|جوال/i],
  ["target", /ממוקד|יעד|קהל|target|focus|goal|audience|هدف|جمهور/i],
  ["rocket", /השק|מיזם|סטארט|launch|startup|boost|mvp|انطلاق|إطلاق/i],
  ["bulb", /רעיון|חכם|פתרון|idea|smart|solution|tip|فكرة|ذكي|حل/i],
  ["star", /מקצועי|איכות|מנצח|פרימיום|professional|quality|premium|best|top|جودة|احترافي|أفضل/i],
  ["check", /הצלחה|מוכן|סיום|success|done|ready|ok|نجاح|جاهز/i],
];
const DEFAULT_ICONS: IconName[] = ["star", "bolt", "check", "target", "bulb", "rocket"];

/** the icon that matches the topic of a scene; never the same icon twice in a row */
export function topicIcon(text: string, index: number, previous: IconName | null, seed: number): IconName {
  const hits = ICON_RULES.filter(([, re]) => re.test(text)).map(([n]) => n);
  const fresh = hits.find((n) => n !== previous);
  if (fresh) return fresh;
  for (let k = 0; k < DEFAULT_ICONS.length; k++) {
    const n = DEFAULT_ICONS[(seed + index + k) % DEFAULT_ICONS.length]!;
    if (n !== previous) return n;
  }
  return "star";
}

/* ----------------------------------------------------------------------------------------------- helpers */
/** save / restore that always balances, even when the drawing inside throws */
const scoped = (c: Ctx, fn: () => void): void => {
  c.save();
  try {
    fn();
  } finally {
    c.restore();
  }
};
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const easeOutBack = (x: number) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
};
const easeOutCubic = (x: number) => 1 - Math.pow(1 - x, 3);

function rng(seed: number): () => number {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const rgba = (hex: string, a: number): string => {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex ?? "").trim());
  if (!m) return `rgba(255,255,255,${a})`;
  const n = parseInt(m[1]!, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};

/* ----------------------------------------------------------------------------------------------- icons (unit space -1..1) */
function drawIcon(c: Ctx, name: IconName, accent: string): void {
  c.lineCap = "round";
  c.lineJoin = "round";
  c.lineWidth = 0.15;
  c.strokeStyle = "#ffffff";
  c.fillStyle = accent;
  const rr = (x: number, y: number, w: number, h: number, r: number) => {
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  };
  switch (name) {
    case "percent": {
      c.beginPath();
      c.moveTo(0.55, -0.62);
      c.lineTo(-0.55, 0.62);
      c.stroke();
      c.beginPath();
      c.arc(-0.42, -0.42, 0.24, 0, Math.PI * 2);
      c.fill();
      c.beginPath();
      c.arc(0.42, 0.42, 0.24, 0, Math.PI * 2);
      c.fill();
      break;
    }
    case "browser": {
      rr(-0.78, -0.6, 1.56, 1.2, 0.14);
      c.stroke();
      c.beginPath();
      c.moveTo(-0.78, -0.26);
      c.lineTo(0.78, -0.26);
      c.stroke();
      c.beginPath();
      c.arc(-0.56, -0.43, 0.06, 0, Math.PI * 2);
      c.arc(-0.38, -0.43, 0.06, 0, Math.PI * 2);
      c.fill();
      rr(-0.55, -0.05, 0.62, 0.42, 0.08);
      c.fill();
      c.beginPath();
      c.moveTo(0.28, -0.02);
      c.lineTo(0.55, -0.02);
      c.moveTo(0.28, 0.2);
      c.lineTo(0.5, 0.2);
      c.stroke();
      break;
    }
    case "rocket": {
      c.beginPath();
      c.moveTo(0, -0.85);
      c.quadraticCurveTo(0.42, -0.35, 0.3, 0.38);
      c.lineTo(-0.3, 0.38);
      c.quadraticCurveTo(-0.42, -0.35, 0, -0.85);
      c.closePath();
      c.stroke();
      c.beginPath();
      c.arc(0, -0.2, 0.15, 0, Math.PI * 2);
      c.fill();
      c.beginPath();
      c.moveTo(-0.3, 0.12);
      c.lineTo(-0.58, 0.5);
      c.lineTo(-0.3, 0.38);
      c.moveTo(0.3, 0.12);
      c.lineTo(0.58, 0.5);
      c.lineTo(0.3, 0.38);
      c.stroke();
      c.beginPath();
      c.moveTo(0, 0.52);
      c.lineTo(0, 0.86);
      c.stroke();
      break;
    }
    case "chart": {
      const bars: [number, number][] = [[-0.62, 0.35], [-0.2, 0.0], [0.22, -0.3]];
      for (const [x, y] of bars) {
        rr(x - 0.14, y, 0.28, 0.7 - y, 0.05);
        c.fill();
      }
      c.beginPath();
      c.moveTo(-0.7, -0.05);
      c.lineTo(-0.2, -0.45);
      c.lineTo(0.15, -0.18);
      c.lineTo(0.7, -0.7);
      c.stroke();
      c.beginPath();
      c.moveTo(0.42, -0.7);
      c.lineTo(0.7, -0.7);
      c.lineTo(0.7, -0.42);
      c.stroke();
      break;
    }
    case "clock": {
      c.beginPath();
      c.arc(0, 0, 0.78, 0, Math.PI * 2);
      c.stroke();
      c.beginPath();
      c.moveTo(0, -0.46);
      c.lineTo(0, 0);
      c.lineTo(0.34, 0.2);
      c.stroke();
      c.beginPath();
      c.arc(0, 0, 0.08, 0, Math.PI * 2);
      c.fill();
      break;
    }
    case "chat": {
      c.beginPath();
      c.moveTo(-0.62, -0.62);
      c.lineTo(0.62, -0.62);
      c.quadraticCurveTo(0.8, -0.62, 0.8, -0.44);
      c.lineTo(0.8, 0.2);
      c.quadraticCurveTo(0.8, 0.38, 0.62, 0.38);
      c.lineTo(-0.1, 0.38);
      c.lineTo(-0.45, 0.78);
      c.lineTo(-0.4, 0.38);
      c.lineTo(-0.62, 0.38);
      c.quadraticCurveTo(-0.8, 0.38, -0.8, 0.2);
      c.lineTo(-0.8, -0.44);
      c.quadraticCurveTo(-0.8, -0.62, -0.62, -0.62);
      c.closePath();
      c.stroke();
      for (const x of [-0.3, 0, 0.3]) {
        c.beginPath();
        c.arc(x, -0.12, 0.08, 0, Math.PI * 2);
        c.fill();
      }
      break;
    }
    case "star": {
      c.beginPath();
      for (let i = 0; i < 10; i++) {
        const r = i % 2 === 0 ? 0.86 : 0.38;
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const x = Math.cos(a) * r;
        const y = Math.sin(a) * r;
        if (i === 0) c.moveTo(x, y);
        else c.lineTo(x, y);
      }
      c.closePath();
      c.fill();
      c.stroke();
      break;
    }
    case "bulb": {
      c.beginPath();
      c.arc(0, -0.2, 0.5, Math.PI * 0.78, Math.PI * 2.22);
      c.lineTo(0.2, 0.44);
      c.lineTo(-0.2, 0.44);
      c.closePath();
      c.stroke();
      c.beginPath();
      c.moveTo(-0.18, 0.62);
      c.lineTo(0.18, 0.62);
      c.moveTo(-0.1, 0.8);
      c.lineTo(0.1, 0.8);
      c.stroke();
      c.beginPath();
      c.arc(0, -0.2, 0.18, 0, Math.PI * 2);
      c.fill();
      break;
    }
    case "shield": {
      c.beginPath();
      c.moveTo(0, -0.85);
      c.lineTo(0.7, -0.55);
      c.quadraticCurveTo(0.7, 0.4, 0, 0.88);
      c.quadraticCurveTo(-0.7, 0.4, -0.7, -0.55);
      c.closePath();
      c.stroke();
      c.beginPath();
      c.moveTo(-0.28, 0.0);
      c.lineTo(-0.06, 0.24);
      c.lineTo(0.3, -0.2);
      c.stroke();
      break;
    }
    case "cart": {
      c.beginPath();
      c.moveTo(-0.85, -0.6);
      c.lineTo(-0.55, -0.6);
      c.lineTo(-0.3, 0.3);
      c.lineTo(0.55, 0.3);
      c.lineTo(0.75, -0.3);
      c.lineTo(-0.5, -0.3);
      c.stroke();
      for (const x of [-0.2, 0.45]) {
        c.beginPath();
        c.arc(x, 0.62, 0.11, 0, Math.PI * 2);
        c.fill();
      }
      break;
    }
    case "gift": {
      rr(-0.62, -0.1, 1.24, 0.78, 0.08);
      c.stroke();
      rr(-0.7, -0.4, 1.4, 0.3, 0.06);
      c.stroke();
      c.beginPath();
      c.moveTo(0, -0.4);
      c.lineTo(0, 0.68);
      c.stroke();
      c.beginPath();
      c.moveTo(0, -0.4);
      c.quadraticCurveTo(-0.45, -0.95, -0.4, -0.5);
      c.moveTo(0, -0.4);
      c.quadraticCurveTo(0.45, -0.95, 0.4, -0.5);
      c.stroke();
      break;
    }
    case "heart": {
      c.beginPath();
      c.moveTo(0, 0.72);
      c.bezierCurveTo(-1.0, 0.0, -0.7, -0.8, 0, -0.34);
      c.bezierCurveTo(0.7, -0.8, 1.0, 0.0, 0, 0.72);
      c.closePath();
      c.fill();
      c.stroke();
      break;
    }
    case "check": {
      c.lineWidth = 0.22;
      c.beginPath();
      c.moveTo(-0.55, 0.05);
      c.lineTo(-0.15, 0.45);
      c.lineTo(0.6, -0.4);
      c.stroke();
      break;
    }
    case "phone": {
      rr(-0.38, -0.8, 0.76, 1.6, 0.14);
      c.stroke();
      c.beginPath();
      c.moveTo(-0.12, -0.62);
      c.lineTo(0.12, -0.62);
      c.stroke();
      c.beginPath();
      c.arc(0, 0.6, 0.07, 0, Math.PI * 2);
      c.fill();
      rr(-0.24, -0.4, 0.48, 0.6, 0.06);
      c.fill();
      break;
    }
    case "target": {
      for (const r of [0.8, 0.5]) {
        c.beginPath();
        c.arc(0, 0, r, 0, Math.PI * 2);
        c.stroke();
      }
      c.beginPath();
      c.arc(0, 0, 0.18, 0, Math.PI * 2);
      c.fill();
      break;
    }
    case "bolt": {
      c.beginPath();
      c.moveTo(0.18, -0.9);
      c.lineTo(-0.5, 0.1);
      c.lineTo(-0.02, 0.1);
      c.lineTo(-0.2, 0.9);
      c.lineTo(0.52, -0.16);
      c.lineTo(0.04, -0.16);
      c.closePath();
      c.fill();
      c.stroke();
      break;
    }
  }
}

/* ----------------------------------------------------------------------------------------------- the layer */
export type StudioFx = { draw: (ctx: Ctx, t: number) => void };

type Mote = { x: number; y: number; r: number; speed: number; phase: number; a: number; warm: boolean };
type Piece = { vx: number; vy: number; w: number; h: number; spin: number; col: number; delay: number };

export function createStudioFx(cv: Maker, o: FxOptions): StudioFx {
  const { w, h } = o;
  const rand = rng(o.seed ^ 0x9e3779b9);
  const spans = sceneSpans(o.scenes, o.length);
  const icons: (IconName | null)[] = [];
  let prev: IconName | null = null;
  spans.forEach((s, i) => {
    if (s.kind === "cta") {
      icons.push(null);
      return;
    }
    const n = topicIcon(s.text, i, prev, o.seed);
    prev = n;
    icons.push(n);
  });
  const ctaSpan = spans.find((s) => s.kind === "cta") ?? null;

  const motes: Mote[] = Array.from({ length: 16 }, () => ({
    x: rand() * w,
    y: rand() * h,
    r: (0.012 + rand() * 0.03) * w,
    speed: (0.015 + rand() * 0.04) * h,
    phase: rand() * Math.PI * 2,
    a: 0.07 + rand() * 0.1,
    warm: rand() > 0.5,
  }));
  const confettiColors = [o.palette.a, o.palette.b, o.accent, "#ffffff"];
  const pieces: Piece[] = Array.from({ length: 44 }, () => ({
    vx: (rand() - 0.5) * 0.9 * w,
    vy: -(0.35 + rand() * 0.75) * h * 0.55,
    w: (0.014 + rand() * 0.014) * w,
    h: (0.022 + rand() * 0.02) * w,
    spin: (rand() - 0.5) * 14,
    col: Math.floor(rand() * confettiColors.length),
    delay: rand() * 0.12,
  }));

  // the vignette is painted once and copied onto every frame
  const vig = cv.createCanvas(w, h);
  const vctx = vig.getContext("2d") as Ctx;
  const vg = vctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.34, w / 2, h / 2, Math.hypot(w, h) * 0.52);
  vg.addColorStop(0, "rgba(0,0,0,0)");
  vg.addColorStop(1, "rgba(0,0,0,0.38)");
  vctx.fillStyle = vg;
  vctx.fillRect(0, 0, w, h);
  const vigImg = vig as unknown as CanvasImageSource;

  const R = w * 0.1; // badge radius
  let alive = true;

  const drawMotes = (c: Ctx, t: number) =>
    scoped(c, () => {
      c.globalCompositeOperation = "lighter";
      for (const m of motes) {
        const span = h + 2 * m.r;
        const y = ((((m.y - t * m.speed) % span) + span) % span) - m.r;
        const x = m.x + Math.sin(t * 0.7 + m.phase) * w * 0.03;
        const tw = 0.6 + 0.4 * Math.sin(t * 1.3 + m.phase);
        const g = c.createRadialGradient(x, y, 0, x, y, m.r);
        const col = m.warm ? o.accent : "#ffffff";
        g.addColorStop(0, rgba(col, m.a * tw));
        g.addColorStop(1, rgba(col, 0));
        c.fillStyle = g;
        c.beginPath();
        c.arc(x, y, m.r, 0, Math.PI * 2);
        c.fill();
      }
    });

  const drawHook = (c: Ctx, t: number) => {
    if (t > 0.9) return;
    scoped(c, () => {
      const flash = clamp01(1 - t / 0.35) * 0.32;
      if (flash > 0) {
        c.fillStyle = `rgba(255,255,255,${flash})`;
        c.fillRect(0, 0, w, h);
      }
      const p = clamp01(t / 0.9);
      c.strokeStyle = rgba(o.accent, (1 - p) * 0.8);
      c.lineWidth = w * 0.012 * (1 - p) + 1;
      c.beginPath();
      c.arc(w / 2, h * 0.42, easeOutCubic(p) * Math.hypot(w, h) * 0.5, 0, Math.PI * 2);
      c.stroke();
    });
  };

  const drawSweep = (c: Ctx, local: number) => {
    const D = 0.42;
    if (local < 0 || local > D) return;
    scoped(c, () => {
      const p = easeOutCubic(local / D);
      const bw = w * 0.5;
      c.globalCompositeOperation = "lighter";
      c.translate(-bw + p * (w + 2 * bw), h / 2);
      c.rotate(-0.32);
      const g = c.createLinearGradient(-bw / 2, 0, bw / 2, 0);
      const a = 0.2 * Math.sin(Math.PI * (local / D));
      g.addColorStop(0, "rgba(255,255,255,0)");
      g.addColorStop(0.5, `rgba(255,255,255,${a})`);
      g.addColorStop(1, "rgba(255,255,255,0)");
      c.fillStyle = g;
      c.fillRect(-bw / 2, -h, bw, h * 2);
    });
  };

  const drawBadge = (c: Ctx, name: IconName, local: number, span: number, index: number) => {
    const POP_AT = 0.18;
    const pop = clamp01((local - POP_AT) / 0.5);
    const out = clamp01((local - (span - 0.3)) / 0.3);
    if (pop <= 0 || out >= 1) return;
    scoped(c, () => {
      const scale = easeOutBack(pop) * (1 - easeOutCubic(out) * 0.6);
      const side = index % 2 === 0 ? 0.78 : 0.22;
      c.translate(w * side, h * 0.2 + Math.sin(local * 2.2 + index) * h * 0.006);
      c.globalAlpha = clamp01(pop * 3) * (1 - out);
      // ring burst
      const burst = clamp01((local - POP_AT) / 0.55);
      if (burst < 1) {
        c.strokeStyle = rgba(o.accent, (1 - burst) * 0.7);
        c.lineWidth = R * 0.12 * (1 - burst) + 1;
        c.beginPath();
        c.arc(0, 0, R * (1 + burst * 0.9) * scale, 0, Math.PI * 2);
        c.stroke();
      }
      c.rotate((1 - Math.min(1, pop)) * -0.35 + Math.sin(local * 1.6 + index) * 0.03);
      c.scale(scale, scale);
      // the badge
      c.shadowColor = rgba(o.accent, 0.75);
      c.shadowBlur = R * 0.55;
      const g = c.createLinearGradient(0, -R, 0, R);
      g.addColorStop(0, rgba(o.palette.a, 0.92));
      g.addColorStop(1, rgba(o.palette.b, 0.92));
      c.fillStyle = g;
      c.beginPath();
      c.arc(0, 0, R, 0, Math.PI * 2);
      c.fill();
      c.shadowBlur = 0;
      c.lineWidth = R * 0.07;
      c.strokeStyle = rgba("#ffffff", 0.9);
      c.stroke();
      // the icon
      scoped(c, () => {
        c.scale(R * 0.62, R * 0.62);
        drawIcon(c, name, o.accent);
      });
    });
  };

  const drawConfetti = (c: Ctx, local: number) => {
    const LIFE = 2.6;
    if (local < 0 || local > LIFE) return;
    const G = h * 1.1;
    scoped(c, () => {
      for (const p of pieces) {
        const tt = local - p.delay;
        if (tt <= 0) continue;
        const x = w / 2 + p.vx * tt;
        const y = h * 0.62 + p.vy * tt + 0.5 * G * tt * tt;
        const a = clamp01((LIFE - local) / 0.8);
        if (a <= 0 || y > h + 40) continue;
        scoped(c, () => {
          c.translate(x, y);
          c.rotate(p.spin * tt);
          c.scale(1, Math.cos(p.spin * tt * 1.3));
          c.globalAlpha = a;
          c.fillStyle = confettiColors[p.col] ?? "#ffffff";
          c.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        });
      }
    });
  };

  return {
    draw(c: Ctx, t: number) {
      if (!alive) return;
      try {
        drawMotes(c, t);
        const idx = spans.findIndex((s) => t >= s.start && t < s.end);
        const i = idx < 0 ? spans.length - 1 : idx;
        const s = spans[i];
        if (s) {
          const local = t - s.start;
          const icon = icons[i];
          if (icon) drawBadge(c, icon, local, s.end - s.start, i);
          if (i > 0) drawSweep(c, local);
        }
        drawHook(c, t);
        if (ctaSpan) drawConfetti(c, t - ctaSpan.start);
        c.drawImage(vigImg, 0, 0);
      } catch {
        alive = false; // the video goes on without the finish, exactly as before
      }
    },
  };
}
