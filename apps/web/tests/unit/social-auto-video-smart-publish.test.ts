import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MOODS, buildMusic, buildStoryboard, midiToHz, pickMood, sceneAt, sentencesOf, seedFrom, videoSeconds } from "@/lib/social/storyboard-core";
import { pickVideoFile } from "@/lib/social/brain-core";

const root = join(__dirname, "../..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

const POST = "מבצע השקה לקורס צילום מקצועי! 🎉\nלומדים עם צלם מנוסה בקבוצות קטנות.\nמקבלים תיק עבודות מוכן ללקוחות.\nמספר המקומות מוגבל, שלחו הודעה עכשיו.\n#צילום #קורס https://example.com";

describe("wave 63 — storyboard follows the post", () => {
  it("cleans hashtags, links, emojis and keeps the sentences in order", () => {
    const s = sentencesOf(POST);
    expect(s[0]).toBe("מבצע השקה לקורס צילום מקצועי!");
    expect(s.join(" ")).not.toMatch(/#|https?:|🎉/);
    expect(s).toHaveLength(4);
  });

  it("hook → points → call to action, covering exactly the length, cuts on whole beats", () => {
    const sc = buildStoryboard(POST, { seconds: 16, cta: "שלחו הודעה", brand: "סטודיו", bpm: 100 });
    expect(sc.map((x) => x.kind)).toEqual(["hook", "point", "point", "point", "cta"]);
    expect(sc[0]!.start).toBe(0);
    expect(sc[sc.length - 1]!.end).toBeCloseTo(16, 2);
    for (let i = 1; i < sc.length; i++) expect(sc[i]!.start).toBeCloseTo(sc[i - 1]!.end, 3);
    // every picture is described from the post's own sentence — the topic of the shot is the topic of the post
    expect(sc[1]!.topic).toContain("מבצע השקה");
    expect(sc[1]!.topic).toContain("לומדים עם צלם");
    expect(sc.every((x) => x.caption.length <= 80)).toBe(true);
  });

  it("a one-line post still gives a valid video; no call to action → no cta scene", () => {
    const sc = buildStoryboard("פתחנו סניף חדש בתל אביב", { seconds: 9 });
    expect(sc.map((x) => x.kind)).toEqual(["hook"]);
    expect(sc[0]!.end).toBeCloseTo(9, 2);
  });

  it("finds the scene at a time", () => {
    const sc = buildStoryboard(POST, { seconds: 16, cta: "x" });
    expect(sceneAt(sc, 0).index).toBe(0);
    expect(sceneAt(sc, 15.9).index).toBe(sc.length - 1);
    const mid = sceneAt(sc, (sc[1]!.start + sc[1]!.end) / 2);
    expect(mid.index).toBe(1);
    expect(mid.p).toBeGreaterThan(0.4);
    expect(mid.p).toBeLessThan(0.6);
  });

  it("video length: long enough to read, never over a minute", () => {
    expect(videoSeconds(5)).toBeGreaterThanOrEqual(9);
    expect(videoSeconds(50)).toBeLessThanOrEqual(30);
    expect(videoSeconds(3, 600)).toBe(60);
  });
});

describe("wave 63 — the soundtrack", () => {
  it("the mood follows the topic (he / en / ar)", () => {
    expect(pickMood("מבצע השקה — הנחה 20%").key).toBe("energetic");
    expect(pickMood("Luxury designer collection").key).toBe("premium");
    expect(pickMood("טיפול ספא ורוגע").key).toBe("calm");
    expect(pickMood("حفلة عيد ميلاد للأطفال").key).toBe("playful");
    expect(pickMood("שירות מקצועי ואדיב").key).toBe("friendly");
  });

  it("music is deterministic, fits the length, stays in a sane range and has drums only where the mood has them", () => {
    const a = buildMusic(MOODS.energetic, 15, seedFrom("x"));
    const b = buildMusic(MOODS.energetic, 15, seedFrom("x"));
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(40);
    expect(Math.max(...a.map((e) => e.t + e.d))).toBeLessThanOrEqual(15.0001);
    expect(a.every((e) => e.g > 0 && e.g <= 1 && e.d > 0)).toBe(true);
    expect(a.some((e) => e.v === "kick")).toBe(true);
    expect(buildMusic(MOODS.calm, 12, 3).some((e) => e.v === "kick")).toBe(false);
    for (const e of a.filter((x) => x.v === "lead")) expect(e.f).toBeGreaterThan(100), expect(e.f).toBeLessThan(3000);
    expect(buildMusic(MOODS.friendly, 12, 1)).not.toEqual(buildMusic(MOODS.friendly, 12, 2));
    expect(midiToHz(69)).toBeCloseTo(440, 5);
  });
});

describe("wave 63 — smart publishing and the automatic video (wiring)", () => {
  it("a network that is not connected is skipped, not failed; with none connected the post is rerouted", () => {
    const s = read("lib/social/publish.ts");
    expect(s).toContain("skipped: true");
    expect(s).toContain("_rerouted");
    expect(s).toContain("networkCanCarry");
    expect(s).toContain("countable");
    // the original per-network publishing code is still there
    expect(s).toContain("publishVideoPlatform");
    expect(s).toContain("publishRichPost");
  });

  it("TikTok / YouTube without a video get one made for the topic at publish time", () => {
    expect(read("lib/social/video-publish.ts")).toContain("autoVideoForPost");
    expect(read("lib/social/auto-video.ts")).toContain("sceneForImage");
    expect(read("app/[locale]/(dashboard)/social/actions.ts")).toContain('media_pending: "video"');
    expect(read("lib/social/brain.ts")).toContain('p.platforms.includes("tiktok")');
  });

  it("scheduling never refuses a TikTok / YouTube post for a missing video, and says where it will go", () => {
    const s = read("app/[locale]/(dashboard)/social/actions.ts");
    expect(s).not.toContain('return { error: "social.videoNetworkNeedsVideo" }');
    expect(s).toContain("social.scheduledSmart");
  });

  it("the editor offers the professional video with music for TikTok / YouTube", () => {
    expect(read("components/social/social-client.tsx")).toContain("AutoVideoPanel");
    const c = read("components/social/auto-video.tsx");
    expect(c).toContain("createMusic");
    expect(c).toContain("buildStoryboard");
    expect(c).toContain("aiImageProAction");
  });

  it("TikTok clips are vertical, YouTube clips wide", () => {
    const files = [
      { link: "https://x.test/wide.mp4", width: 1920, height: 1080, file_type: "video/mp4" },
      { link: "https://x.test/tall.mp4", width: 1080, height: 1920, file_type: "video/mp4" },
    ];
    expect(pickVideoFile(files, "tiktok")).toBe("https://x.test/tall.mp4");
    expect(pickVideoFile(files, "youtube")).toBe("https://x.test/wide.mp4");
    expect(pickVideoFile(files, "instagram")).toBe("https://x.test/tall.mp4");
    expect(pickVideoFile(files, "facebook")).toBe("https://x.test/wide.mp4");
  });

  it("every new text exists in he / en / ar", () => {
    for (const l of ["he", "en", "ar"]) {
      const d = JSON.parse(read(`lib/i18n/dictionaries/${l}.json`));
      for (const k of ["title", "hint", "make", "music", "pics", "soundNote", "done", "failed", "mood_energetic", "mood_calm", "mood_premium", "mood_playful", "mood_friendly"]) expect(d.social.autoVideo[k], `${l} ${k}`).toBeTruthy();
      for (const k of ["scheduledSmart", "scheduledNoneConnected", "scheduledVideoAuto"]) expect(d.social[k], `${l} ${k}`).toBeTruthy();
    }
  });
});
