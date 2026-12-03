import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import he from "@/lib/i18n/dictionaries/he.json";
import en from "@/lib/i18n/dictionaries/en.json";
import ar from "@/lib/i18n/dictionaries/ar.json";

const root = join(__dirname, "../..");
const web = (p: string) => readFileSync(join(root, p), "utf8");
const flat = (o: unknown, pre = ""): string[] =>
  o && typeof o === "object" ? Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => flat(v, `${pre}${k}.`)) : [pre.slice(0, -1)];
const video = (d: unknown) => flat((d as { market: { video: unknown } }).market.video).sort();

describe("round 4 — YouTube / TikTok connection screen (wiring)", () => {
  const m = web("components/integrations/marketplace.tsx");
  const page = web("app/[locale]/(dashboard)/integrations/page.tsx");
  it("the marketplace shows a YouTube and a TikTok tile in the social category, next to the other networks", () => {
    expect(m).toContain('key: "youtube"');
    expect(m).toContain('key: "tiktok"');
    expect(m).toMatch(/cat: "social" as const, key: "youtube"/);
    expect(m).toMatch(/cat: "social" as const, key: "tiktok"/);
  });
  it("the tile connects through the existing OAuth routes and saves keys / disconnects through the existing actions", () => {
    expect(m).toContain("/api/oauth/${platform}/start?locale=${locale}");
    expect(m).toContain("saveVideoOwnAppAction");
    expect(m).toContain("disconnectVideoFormAction");
    expect(web("app/[locale]/(dashboard)/integrations/video-actions.ts")).toContain("export async function disconnectVideoFormAction");
  });
  it("the result of the OAuth return (?video=) is shown as a message", () => {
    expect(m).toContain('sp.get("video")');
    expect(m).toContain("market.video.result.");
  });
  it("the page loads the state server-side and never sends secrets to the browser", () => {
    expect(page).toContain("resolvePlatformModel");
    expect(page).toContain("loadVideoAccount");
    const block = page.slice(page.indexOf("let video"), page.indexOf("video = { youtube, tiktok }"));
    // secrets are only ever read inside Boolean(...) — never assigned as a value that goes to the client
    expect(block).not.toMatch(/:\s*acc\??\.secrets\./);
    expect(block).not.toMatch(/secrets\s*:/);
    expect(block).toContain("Boolean(acc && acc.status");
  });
  it("every text key the tile uses exists identically in he / en / ar", () => {
    expect(video(he)).toEqual(video(en));
    expect(video(en)).toEqual(video(ar));
    const used = [...m.matchAll(/market\.video\.([A-Za-z.]+)/g)].map((x) => x[1]!.replace(/\.$/, ""));
    const have = new Set(video(en));
    for (const k of used) {
      if (k === "result" || k === "") continue;
      const ok = have.has(k) || [...have].some((h) => h.startsWith(`${k}.`));
      expect(ok, `missing key market.video.${k}`).toBe(true);
    }
    for (const s of ["connected", "cancelled", "failed", "forbidden", "off", "needs_app"]) expect(have.has(`result.${s}`)).toBe(true);
    for (const p of ["youtube", "tiktok"]) for (const f of ["title", "body"]) expect(have.has(`${p}.${f}`)).toBe(true);
  });
  it("the old integrations.video keys stay exactly as the round-3 test expects", () => {
    expect(Object.keys((en as { integrations: { video: object } }).integrations.video).sort()).toEqual(["cancelled", "connected", "failed", "forbidden", "invalid", "needsApp", "off", "saveFailed"]);
  });
});
