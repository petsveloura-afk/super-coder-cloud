import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { createStudioFx, rgba, sceneSpans, topicIcon } from "../../lib/social/studio-fx";

const scenes = [
  { kind: "hook", caption: "10% הנחה על דף נחיתה", visual: "designer at a laptop", start: 0, end: 3 },
  { kind: "point", caption: "ממיר גולשים ללקוחות", visual: "analytics dashboard", start: 3, end: 7 },
  { kind: "cta", caption: "שלחו לנו הודעה", visual: "", start: 7, end: 10 },
];

describe("wave 70 — studio finish", () => {
  it("reads the plan's own timing, and splits evenly when the plan has none", () => {
    expect(sceneSpans(scenes, 10).map((s) => [s.start, s.end])).toEqual([[0, 3], [3, 7], [7, 10]]);
    const bare = scenes.map(({ kind, caption, visual }) => ({ kind, caption, visual }));
    const even = sceneSpans(bare, 9);
    expect(even.map((s) => s.kind)).toEqual(["hook", "point", "cta"]);
    expect(even[0]!.end).toBeCloseTo(3);
    expect(even[2]!.end).toBeCloseTo(9);
    expect(sceneSpans([], 5)).toEqual([]);
  });
  it("picks an icon that matches the topic, never the same one twice in a row", () => {
    expect(topicIcon("10% הנחה על דף נחיתה", 0, null, 1)).toBe("percent");
    expect(topicIcon("דף נחיתה מקצועי", 0, null, 1)).toBe("browser");
    expect(topicIcon("שלחו לנו הודעה", 0, null, 1)).toBe("chat");
    expect(topicIcon("free shipping on every order and a discount", 0, null, 1)).toBe("percent");
    expect(topicIcon("free shipping on every order and a discount", 1, "percent", 1)).not.toBe("percent");
    expect(topicIcon("xyz qwerty", 0, "star", 1)).not.toBe("star");
  });
  it("hex colours become rgba, anything else falls back to white", () => {
    expect(rgba("#ff0000", 0.5)).toBe("rgba(255,0,0,0.5)");
    expect(rgba("nope", 0.5)).toBe("rgba(255,255,255,0.5)");
  });
  it("draws something on the frame, never throws, and a broken canvas switches it off quietly", () => {
    const cv = createRequire(import.meta.url)("@napi-rs/canvas") as { createCanvas: (w: number, h: number) => { getContext: (t: "2d") => unknown; data: () => Buffer } };
    const w = 360;
    const h = 640;
    const fx = createStudioFx(cv, { w, h, scenes, length: 10, palette: { a: "#1e3a8a", b: "#7c3aed", text: "#ffffff" }, accent: "#ffd23f", seed: 3 });
    const canvas = cv.createCanvas(w, h);
    const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
    ctx.fillStyle = "#101020";
    ctx.fillRect(0, 0, w, h);
    const before = Buffer.from(canvas.data());
    for (const t of [0.1, 1.2, 3.5, 5, 7.3, 9.9]) fx.draw(ctx, t);
    expect(Buffer.from(canvas.data()).equals(before)).toBe(false);
    const broken = { save: () => undefined, restore: () => undefined } as unknown as CanvasRenderingContext2D;
    expect(() => fx.draw(broken, 1)).not.toThrow();
    expect(() => fx.draw(broken, 2)).not.toThrow();
  });
});
