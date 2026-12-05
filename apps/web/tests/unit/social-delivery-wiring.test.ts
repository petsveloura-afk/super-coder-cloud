import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const dict = (l: string) => JSON.parse(read(`../../lib/i18n/dictionaries/${l}.json`)) as { social: Record<string, string> };

describe("smart delivery — wiring (read-only checks of the source)", () => {
  it("the old publishing code is still there and the new steps are added next to it", () => {
    const s = read("../../lib/social/publish.ts");
    for (const keep of ["_rerouted", "networkCanCarry", "publishVideoPlatform", "publishRichPost", "claim_due_social_posts", "countable"]) expect(s).toContain(keep);
    for (const added of ["smartRerouteTargets", "describeDelivery", "SOCIAL_SMART_REROUTE"]) expect(s).toContain(added);
  });
  it("the background video keeps the owner's networks; the TikTok inbox answer is no longer swallowed", () => {
    expect(read("../../lib/social/brain.ts")).toContain("keepOwnerChoice(p.platforms, platforms)");
    expect(read("../../lib/social/brain.ts")).toContain('p.platforms.includes("tiktok")');
    expect(read("../../lib/social/video-api.ts")).toContain("inboxNote");
    expect(read("../../lib/social/video-api.ts")).toContain("tiktokPublishFile(token, p)");
  });
  it("the board and the publish-now message name the network that failed", () => {
    expect(read("../../components/social/social-client.tsx")).toContain("platformHintKey(net, r.error)");
    expect(read("../../app/[locale]/(dashboard)/social/actions.ts")).toContain("platformHintKey(badEntry[0]");
  });
  it("every new text exists in he / en / ar", () => {
    for (const l of ["he", "en", "ar"]) {
      const d = dict(l).social;
      for (const k of ["errTiktokAudit", "errYoutubePermission", "errVideoToken", "reroutedNote", "errTiktokDraftsFull"]) expect(typeof d[k]).toBe("string");
      expect(d.reroutedNote).toContain("{networks}");
    }
  });
  it("the new env variable is documented", () => {
    expect(read("../../../../.env.example")).toContain("SOCIAL_SMART_REROUTE=");
  });
});
