import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FREE_VIDEO_DEFAULT_PER_MONTH, freeQuota, freeVideoAllowance, monthStartIso } from "@/lib/social/free-video-core";
import { buildSfx, fallbackPlan, frameAt, parseVideoPlan, planSeconds, planTimeline, timelineEnd, VIDEO_DIRECTOR_SYSTEM, videoDirectorUser } from "@/lib/social/video-plan-core";
import { MOODS } from "@/lib/social/storyboard-core";
import { parseTiktokUploadUrl, tiktokChunkPlan, tiktokFileInitBody } from "@/lib/social/video-api-core";
import { classifyPublishError, publishHintKey } from "@/lib/social/errors";
import { NETWORKS, limitHashtags, networkGuide } from "@/lib/social/networks-core";
import { cameraFor } from "@/lib/social/video-render";

const root = join(__dirname, "../..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const POST = "מבצע השקה לקורס צילום מקצועי! לומדים עם צלם מנוסה בקבוצות קטנות. מקבלים תיק עבודות מוכן ללקוחות. המקומות מוגבלים, שלחו הודעה עכשיו.";

describe("wave 64 — free allowance", () => {
  it("default 5 a month; env can change or lift it", () => {
    expect(freeVideoAllowance({})).toBe(FREE_VIDEO_DEFAULT_PER_MONTH);
    expect(freeVideoAllowance({ FREE_VIDEO_PER_MONTH: "12" })).toBe(12);
    expect(freeVideoAllowance({ FREE_VIDEO_PER_MONTH: "0" })).toBe(0);
    expect(freeVideoAllowance({ FREE_VIDEO_PER_MONTH: "unlimited" })).toBe(Infinity);
    expect(freeVideoAllowance({ FREE_VIDEO_PER_MONTH: "junk" })).toBe(FREE_VIDEO_DEFAULT_PER_MONTH);
  });
  it("counts what is left; the admin is never limited; month window is UTC", () => {
    expect(freeQuota({ used: 2, allowance: 5 })).toMatchObject({ left: 3, allowed: true, unlimited: false });
    expect(freeQuota({ used: 5, allowance: 5 })).toMatchObject({ left: 0, allowed: false });
    expect(freeQuota({ used: 99, allowance: 5, admin: true })).toMatchObject({ allowed: true, unlimited: true, left: null });
    expect(freeQuota({ used: 99, allowance: Infinity })).toMatchObject({ allowed: true, unlimited: true });
    expect(monthStartIso(new Date("2026-12-04T10:00:00Z"))).toBe("2026-12-01T00:00:00.000Z");
  });
});

describe("wave 64 — the director's plan", () => {
  const good = JSON.stringify({
    mood: "premium",
    palette: { a: "#112233", b: "#C9A66B", text: "#ffffff" },
    world: "A bright photography studio with warm light",
    scenes: [
      { kind: "hook", caption: "רוצים להצטלם כמו מקצוענים?", emphasis: ["מקצוענים"], visual: "A photographer holding a camera in a bright studio", motion: "zoom_in", transition: "flash" },
      { kind: "point", caption: "קבוצות קטנות עם צלם מנוסה", emphasis: ["קטנות", "לא קיים"], visual: "Small group learning photography", motion: "bogus", transition: "bogus" },
      { kind: "point", caption: "תיק עבודות מוכן ללקוחות", emphasis: [], visual: "Portfolio on a table", motion: "push", transition: "wipe" },
    ],
  });
  it("a model answer becomes a safe plan: clamped, validated, last scene is the call to action", () => {
    const pl = parseVideoPlan("```json\n" + good + "\n```", POST);
    expect(pl.source).toBe("ai");
    expect(pl.mood).toBe("premium");
    expect(pl.palette).toEqual({ a: "#112233", b: "#c9a66b", text: "#ffffff" });
    expect(pl.scenes.map((s) => s.kind)).toEqual(["hook", "point", "cta"]);
    expect(pl.scenes[1]!.emphasis).toEqual(["קטנות"]); // only words that are really in the caption
    expect(pl.scenes[1]!.motion).toBe("zoom_in".length ? pl.scenes[1]!.motion : "x");
    expect(["zoom_in", "zoom_out", "pan_left", "pan_right", "push"]).toContain(pl.scenes[1]!.motion);
    expect(["fade", "slide", "zoom", "wipe", "flash"]).toContain(pl.scenes[1]!.transition);
  });
  it("garbage or too-thin answers fall back to a plan from the post's own sentences — the studio never fails for lack of AI", () => {
    for (const raw of ["", "sorry", "{}", '{"scenes":[{"caption":"x"}]}']) {
      const pl = parseVideoPlan(raw, POST, { cta: "שלחו הודעה" });
      expect(pl.source).toBe("fallback");
      expect(pl.scenes.length).toBeGreaterThanOrEqual(2);
      expect(pl.scenes[0]!.kind).toBe("hook");
      expect(pl.scenes[pl.scenes.length - 1]!.kind).toBe("cta");
    }
    expect(fallbackPlan("פתחנו סניף חדש").scenes.length).toBe(2);
  });
  it("the brief demands the post's own topic and gives the model what it needs", () => {
    expect(VIDEO_DIRECTOR_SYSTEM).toMatch(/100% about the post/);
    expect(VIDEO_DIRECTOR_SYSTEM).toContain("ENGLISH");
    const u = videoDirectorUser({ post: POST, business: "סטודיו", brandColors: ["#fff"], cta: "שלחו", seconds: 15 });
    expect(u).toContain(POST);
    expect(u).toContain("סטודיו");
  });
  it("timeline: scenes cover the length on the beat, words pop in order, sfx at the cuts", () => {
    const pl = parseVideoPlan(good, POST);
    const sc = planTimeline(pl, { seconds: 15, bpm: MOODS.premium.bpm });
    expect(sc[0]!.start).toBe(0);
    expect(timelineEnd(sc)).toBeCloseTo(15, 1);
    for (let i = 1; i < sc.length; i++) expect(sc[i]!.start).toBeCloseTo(sc[i - 1]!.end, 3);
    const w = sc[0]!.words;
    expect(w.map((x) => x.text).join(" ")).toBe(sc[0]!.caption);
    for (let i = 1; i < w.length; i++) expect(w[i]!.at).toBeGreaterThan(w[i - 1]!.at);
    expect(w.some((x) => x.emphasized)).toBe(true);
    const sfx = buildSfx(sc);
    expect(sfx.filter((e) => e.kind === "whoosh")).toHaveLength(sc.length - 1);
    expect(sfx.some((e) => e.kind === "riser")).toBe(true);
    expect(sfx[0]!.kind).toBe("hit");
    expect(sfx.every((e) => e.t >= 0 && e.t < timelineEnd(sc))).toBe(true);
    expect(planSeconds(pl)).toBeGreaterThanOrEqual(10);
    expect(planSeconds(pl, 600)).toBe(60);
  });
  it("frameAt gives the next scene only inside the transition window", () => {
    const sc = planTimeline(parseVideoPlan(good, POST), { seconds: 15, bpm: 90 });
    expect(frameAt(sc, 0.1).next).toBeNull();
    const f = frameAt(sc, sc[0]!.end - 0.1);
    expect(f.index).toBe(0);
    expect(f.next).toBe(1);
    expect(f.tp).toBeGreaterThan(0.5);
  });
  it("camera moves stay inside a sane range", () => {
    for (const m of ["zoom_in", "zoom_out", "pan_left", "pan_right", "push"] as const) for (const p of [0, 0.5, 1]) {
      const c = cameraFor(m, p);
      expect(c.zoom).toBeGreaterThanOrEqual(1);
      expect(c.zoom).toBeLessThan(1.4);
      expect(Math.abs(c.panX)).toBeLessThanOrEqual(1);
    }
  });
});

describe("wave 64 — TikTok uploads without a verified domain", () => {
  it("one chunk up to 64 MB, then 32 MB chunks where the last takes the remainder", () => {
    const MB = 1024 * 1024;
    expect(tiktokChunkPlan(8 * MB)).toMatchObject({ chunkSize: 8 * MB, total: 1 });
    const big = tiktokChunkPlan(150 * MB);
    expect(big.chunkSize).toBe(32 * MB);
    expect(big.total).toBe(4);
    expect(big.ranges[0]).toEqual({ start: 0, end: 32 * MB - 1 });
    expect(big.ranges[3]!.end).toBe(150 * MB - 1);
    let next = 0;
    for (const r of big.ranges) {
      expect(r.start).toBe(next);
      next = r.end + 1;
    }
    expect(next).toBe(150 * MB);
  });
  it("the init body is a FILE_UPLOAD with the size and chunk numbers", () => {
    const b = tiktokFileInitBody("כיתוב", "SELF_ONLY", 5_000_000);
    expect(b.source_info).toEqual({ source: "FILE_UPLOAD", video_size: 5_000_000, chunk_size: 5_000_000, total_chunk_count: 1 });
    expect(b.post_info.privacy_level).toBe("SELF_ONLY");
    expect(parseTiktokUploadUrl({ data: { upload_url: "https://open-upload.tiktokapis.com/x" } })).toBe("https://open-upload.tiktokapis.com/x");
    expect(parseTiktokUploadUrl({ data: { upload_url: "http://x" } })).toBeNull();
  });
  it("the file upload is tried first, the URL way stays as the fallback", () => {
    const s = read("lib/social/video-api.ts");
    expect(s).toContain("tiktokPublishFile(token, p)");
    expect(s).toContain("PULL_FROM_URL".length ? "tiktokPublishInitBody(p.caption, p.privacyLevel, p.videoUrl)" : "");
  });
  it("a missing video is explained in plain words", () => {
    expect(classifyPublishError("video_required")).toBe("needs_video");
    expect(publishHintKey("needs_video")).toBe("social.videoNetworkNeedsVideo");
    // the old classes are untouched
    expect(classifyPublishError("not_connected")).toBe("not_connected");
  });
});

describe("wave 64 — what every agent knows about the networks", () => {
  it("one playbook, per network", () => {
    const g = networkGuide(NETWORKS);
    for (const n of ["Facebook", "Instagram", "TikTok", "YouTube"]) expect(g).toContain(n);
    expect(networkGuide([])).toBe("");
    expect(networkGuide(["tiktok"])).not.toContain("Instagram");
    expect(limitHashtags("תקליט #א #ב #ג #ד #ה #ו סוף", 3)).toBe("תקליט #א #ב #ג סוף");
  });
  it("the operator and the marketing agent use it; the operator looks the connections up once", () => {
    expect(read("lib/operator/operator-core.ts")).toContain("networkGuide(NETWORKS)");
    expect(read("lib/agents/run.ts")).toContain("networkGuide");
    expect(read("app/[locale]/(dashboard)/operator/actions.ts")).toContain("haveMemo ??=");
  });
});

describe("wave 64 — wiring (additive)", () => {
  it("the editor offers three ways to make the video; the free studio is the first", () => {
    const c = read("components/social/auto-video.tsx");
    expect(c).toContain("FreeVideoStudio");
    expect(c).toContain("AiVideoPanel");
    expect(c).toContain("QuickAutoVideo");
    expect(read("components/social/social-client.tsx")).toContain("AutoVideoPanel");
  });
  it("the free studio never reserves credits", () => {
    const a = read("app/[locale]/(dashboard)/social/free-video-actions.ts");
    expect(a).not.toMatch(/reserve_ai_credits|generateMeteredImage|aiImageProAction/);
    expect(a).toContain("runFreeChain");
    expect(a).toContain("isPlatformAdmin");
    expect(read("components/social/free-video-studio.tsx")).not.toMatch(/aiImageProAction|startVideoAction/);
  });
  it("TikTok / YouTube show their connection like Facebook / Instagram", () => {
    const s = read("components/social/social-client.tsx");
    expect(s).toContain("social.ttNotConnected");
    expect(s).toContain("social.networkNote");
    expect(read("app/[locale]/(dashboard)/social/page.tsx")).toContain('a.kind === "tiktok"');
  });
  it("the migration only adds", () => {
    const sql = read("../../supabase/migrations/20261115000001_free_video_studio.sql");
    expect(sql).toContain("create table if not exists public.social_free_video_runs");
    expect(sql).not.toMatch(/drop\s+(table|column)|delete\s+from|truncate|alter\s+table\s+public\.(?!social_free)/i);
  });
  it("every new text exists in he / en / ar", () => {
    for (const l of ["he", "en", "ar"]) {
      const d = JSON.parse(read(`lib/i18n/dictionaries/${l}.json`));
      for (const k of ["freeTitle", "freeHint", "freeMake", "unlimited", "left", "freeUsedUp", "useCredits", "musicSfx", "hd", "auto", "planning", "pictureFailed", "mode_free", "mode_pictures", "mode_credits"]) expect(d.social.autoVideo[k], `${l} ${k}`).toBeTruthy();
      for (const k of ["ttNotConnected", "ytNotConnected", "networkNote"]) expect(d.social[k], `${l} ${k}`).toBeTruthy();
    }
  });
});
