import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  NETWORKS,
  canonicalNetwork,
  connectedNetworks,
  missingMedia,
  normalizeExtraNetworks,
  normalizeNetworks,
  parseNetworkArg,
  parseNetworks,
  resolvePostTargets,
  textLimit,
} from "@/lib/social/networks-core";
import { OP_TOOLS, operatorSystemPrompt, parsePlan } from "@/lib/operator/operator-core";
import { PLATFORM_LIMIT } from "@/lib/social/post-edits-core";

const root = join(__dirname, "../..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

describe("wave 62 — social networks: one shared logic", () => {
  it("knows the four networks and every spelling people use", () => {
    expect(NETWORKS).toEqual(["facebook", "instagram", "tiktok", "youtube"]);
    expect(canonicalNetwork("טיקטוק")).toBe("tiktok");
    expect(canonicalNetwork("TikTok")).toBe("tiktok");
    expect(canonicalNetwork("יוטיוב")).toBe("youtube");
    expect(canonicalNetwork("YouTube")).toBe("youtube");
    expect(canonicalNetwork("פייסבוק")).toBe("facebook");
    expect(canonicalNetwork("אינסטגרם")).toBe("instagram");
    expect(canonicalNetwork("تيكتوك")).toBe("tiktok");
    expect(canonicalNetwork("you")).toBeNull();
    expect(canonicalNetwork("hello")).toBeNull();
  });

  it("normalizes lists, strings and junk", () => {
    expect(normalizeNetworks(["tiktok", "Facebook", "x", "tiktok"])).toEqual(["facebook", "tiktok"]);
    expect(normalizeNetworks("youtube, tiktok")).toEqual(["tiktok", "youtube"]);
    expect(normalizeNetworks(null)).toEqual([]);
    expect(normalizeExtraNetworks(["facebook", "tiktok", "youtube"])).toEqual(["tiktok", "youtube"]);
  });

  it("reads the networks out of a Hebrew / English instruction (prefixes included)", () => {
    expect(parseNetworks("תעלה פוסט לטיקטוק").named).toEqual(["tiktok"]);
    expect(parseNetworks("תפרסם בפייסבוק ובטיקטוק וליוטיוב").named).toEqual(["facebook", "tiktok", "youtube"]);
    expect(parseNetworks("post this on TikTok and YouTube").named).toEqual(["tiktok", "youtube"]);
    expect(parseNetworks("תפרסם בכל הרשתות")).toEqual({ named: [], all: true });
    expect(parseNetworks("post on all networks").all).toBe(true);
    expect(parseNetworks("תשלח מחר הודעה ליוסי").named).toEqual([]);
    expect(parseNetworkArg("all").all).toBe(true);
    expect(parseNetworkArg("tiktok,youtube")).toEqual({ requested: ["tiktok", "youtube"], all: false });
    expect(parseNetworkArg(undefined)).toEqual({ requested: [], all: false });
  });

  it("nothing asked → Facebook, exactly as before", () => {
    const t = resolvePostTargets({ requested: [], connected: new Set() });
    expect(t.platforms).toEqual(["facebook"]);
    expect(t.draftOnly).toBe(false);
  });

  it("an explicitly named network is kept even if it is not connected yet (reported, never dropped)", () => {
    const t = resolvePostTargets({ requested: ["tiktok"], connected: new Set(["facebook"]), media: { hasVideo: true } });
    expect(t.platforms).toEqual(["tiktok"]);
    expect(t.notConnected).toEqual(["tiktok"]);
  });

  it("a draft keeps TikTok / YouTube while the video is missing; a scheduled post only goes where it can publish", () => {
    const draft = resolvePostTargets({ requested: ["facebook", "tiktok"], media: {}, forSchedule: false });
    expect(draft.platforms).toEqual(["facebook", "tiktok"]);
    const sched = resolvePostTargets({ requested: ["facebook", "tiktok"], media: {}, forSchedule: true });
    expect(sched.platforms).toEqual(["facebook"]);
    expect(sched.skipped).toEqual([{ network: "tiktok", reason: "needs_video" }]);
  });

  it("\"all networks\" with no Facebook connected still posts on the other connected networks", () => {
    const t = resolvePostTargets({ requested: [], all: true, connected: new Set(["tiktok", "youtube", "instagram"]), media: { hasVideo: true } });
    expect(t.platforms).toEqual(["instagram", "tiktok", "youtube"]);
    expect(t.draftOnly).toBe(false);
  });

  it("\"all networks\" skips the ones that cannot carry the post and says why", () => {
    const t = resolvePostTargets({ requested: [], all: true, connected: new Set(["facebook", "instagram", "tiktok"]), media: {} });
    expect(t.platforms).toEqual(["facebook"]);
    expect(t.skipped.map((x) => x.network).sort()).toEqual(["instagram", "tiktok"]);
  });

  it("\"all networks\" with nothing connected is saved as a Facebook draft — nothing is lost", () => {
    const t = resolvePostTargets({ requested: [], all: true, connected: new Set(), media: {} });
    expect(t).toMatchObject({ platforms: ["facebook"], draftOnly: true });
  });

  it("connected networks come from channel_accounts rows (messenger = Facebook, disabled does not count)", () => {
    const c = connectedNetworks([{ kind: "messenger" }, { kind: "tiktok", status: "active" }, { kind: "youtube", status: "disabled" }, { kind: "whatsapp" }]);
    expect([...c].sort()).toEqual(["facebook", "tiktok"]);
  });

  it("media rules and text limits", () => {
    expect(missingMedia(["facebook", "instagram", "tiktok", "youtube"], {})).toEqual([
      { network: "instagram", reason: "needs_media" },
      { network: "tiktok", reason: "needs_video" },
      { network: "youtube", reason: "needs_video" },
    ]);
    expect(missingMedia(["instagram", "tiktok"], { hasVideo: true })).toEqual([]);
    expect(textLimit(["facebook", "tiktok"])).toBe(2200);
    expect(PLATFORM_LIMIT.youtube).toBe(5000);
  });
});

describe("wave 62 — the AI operator posts to every network", () => {
  const ctx = { lang: "he" as const, timeZone: "Asia/Jerusalem", nowText: "x", me: "Tom", members: [], stages: [], channels: ["email"], currency: "ILS" };

  it("still documents every tool, and now tells the model TikTok / YouTube are real networks", () => {
    const s = operatorSystemPrompt({ ...ctx, business: "Super Coder" });
    for (const t of OP_TOOLS) expect(s).toContain(`- ${t} →`);
    expect(s).toContain("tiktok");
    expect(s).toContain("youtube");
    expect(s).toContain("Super Coder");
    expect(operatorSystemPrompt(ctx)).not.toContain("The business is");
  });

  it("a plan with a TikTok post keeps its networks and video", () => {
    const plan = parsePlan(JSON.stringify({ reply: "ok", actions: [{ tool: "draft_post", args: { body: "פוסט חדש", platforms: ["tiktok", "youtube"], video_url: "https://x.test/v.mp4" } }] }));
    expect(plan.actions).toHaveLength(1);
    expect(plan.actions[0]!.args.platforms).toBe("tiktok, youtube");
    expect(plan.actions[0]!.args.video_url).toBe("https://x.test/v.mp4");
    expect(parseNetworkArg(plan.actions[0]!.args.platforms).requested).toEqual(["tiktok", "youtube"]);
  });
});

describe("wave 62 — wiring (additive, nothing removed)", () => {
  it("the operator, agents, team tool, autopilot and posts board use the shared logic", () => {
    expect(read("app/[locale]/(dashboard)/operator/actions.ts")).toContain("resolvePostTargets");
    expect(read("lib/agents/run.ts")).toContain("resolvePostTargets");
    expect(read("lib/team/tools.ts")).toContain("resolvePostTargets");
    expect(read("lib/team/engine-core.ts")).toContain("parseNetworks");
    expect(read("lib/social/brain.ts")).toContain("loadExtraNetworks");
    expect(read("app/[locale]/(dashboard)/social/actions.ts")).toContain('"tiktok", "youtube"');
  });

  it("the old Facebook-only paths are still there as the default", () => {
    expect(read("lib/team/tools.ts")).toContain('let nets: string[] = ["facebook"]');
    expect(read("lib/agents/run.ts")).toContain('planned.filter((x) => x === "facebook")');
  });

  it("the migration only adds", () => {
    const sql = read("../../supabase/migrations/20261114000001_social_networks_everywhere.sql");
    expect(sql).toContain("add column if not exists extra_networks");
    expect(sql).not.toMatch(/drop\s+(table|column)|delete\s+from|truncate/i);
  });

  it("every warning the operator can raise exists in he / en / ar", () => {
    for (const l of ["he", "en", "ar"]) {
      const d = JSON.parse(read(`lib/i18n/dictionaries/${l}.json`));
      for (const k of ["networkNotConnected", "networkNeedsVideo", "networkNeedsMedia", "noNetworkConnected"]) expect(d.operator.warn[k], `${l} operator.warn.${k}`).toBeTruthy();
      expect(d.social.videoNetworkNeedsVideo, `${l} social.videoNetworkNeedsVideo`).toBeTruthy();
      expect(d.social.brain.videoNetsHint, `${l} social.brain.videoNetsHint`).toBeTruthy();
    }
  });
});
