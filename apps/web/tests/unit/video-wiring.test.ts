import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import he from "@/lib/i18n/dictionaries/he.json";
import en from "@/lib/i18n/dictionaries/en.json";
import ar from "@/lib/i18n/dictionaries/ar.json";

const root = join(__dirname, "../..");
const repo = join(root, "../..");
const web = (p: string) => readFileSync(join(root, p), "utf8");
const top = (p: string) => readFileSync(join(repo, p), "utf8");

describe("round 3 stage 2 — wiring (read-only checks of the source)", () => {
  it("publishDuePosts hands YouTube / TikTok to the video module and keeps the old Meta path untouched", () => {
    const s = web("lib/social/publish.ts");
    expect(s).toContain('import("./video-publish")');
    expect(s).toContain('(platform as string) === "youtube"');
    // the previous Meta path is still there, unchanged
    expect(s).toContain('const accId = byKind.get(platform === "instagram" ? "instagram" : "messenger");');
    expect(s).toContain("publishRichPost");
    expect(s).toContain("claim_due_social_posts");
  });
  it("the OAuth routes prove who is calling and compare the state in constant time", () => {
    for (const p of ["youtube", "tiktok"]) {
      for (const leg of ["start", "callback"]) expect(web(`app/api/oauth/${p}/${leg}/route.ts`)).toContain("getOrgContext");
    }
    const o = web("lib/social/video-oauth.ts");
    expect(o).toContain("timingSafeEqual");
    expect(o).toContain("httpOnly: true");
    expect(o).toContain("integrations.manage");
    expect(o).not.toMatch(/access_token[^;\n]*searchParams\.set/); // tokens never go back to the browser
  });
  it("the cron route is secret-protected, recorded, and registered in the self clock", () => {
    const c = web("app/api/cron/video/route.ts");
    expect(c).toContain("CRON_SECRET");
    expect(c).toContain('cronRoute("video"');
    expect(web("lib/ops/self-clock-core.ts")).toContain('"/api/cron/video"');
    // the .github workflow step is an optional backup of the self clock, so it is not required here
  });
  it("app secrets are written only through the encrypted channel (never plain, never to the client)", () => {
    const a = web("lib/social/video-accounts.ts");
    expect(a).toContain("sealSecrets");
    const act = web("app/[locale]/(dashboard)/integrations/video-actions.ts");
    expect(act).toContain("integrations.manage");
    expect(act).toContain("encryptionReady");
  });
  it("the new i18n keys exist, identically, in he / en / ar", () => {
    const keys = (d: unknown) => Object.keys(((d as { integrations: { video: Record<string, string> } }).integrations.video)).sort();
    expect(keys(he)).toEqual(keys(en));
    expect(keys(en)).toEqual(keys(ar));
    expect(keys(en)).toEqual(["cancelled", "connected", "failed", "forbidden", "invalid", "needsApp", "off", "saveFailed"]);
  });
  it("the new tables are not exposed to clients", () => {
    const sql = top("supabase/migrations/20261113000001_video_platforms.sql") + top("supabase/migrations/20261113000002_platform_apps_audited.sql");
    expect(sql).toMatch(/revoke all on public\.platform_apps from anon, authenticated/);
    expect(sql).not.toMatch(/create policy[^;]*platform_apps/i);
  });
});
