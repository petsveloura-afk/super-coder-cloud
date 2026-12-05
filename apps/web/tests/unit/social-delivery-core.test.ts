import { describe, expect, it } from "vitest";
import { describeDelivery, keepOwnerChoice, platformHintKey, reroutedLabel, smartRerouteTargets } from "@/lib/social/delivery-core";
import { classifyPublishError, publishHintKey } from "@/lib/social/errors";

const TT_AUDIT = "Please review our integration guidelines at https://developers.tiktok.com/doc/content-sharing-guidelines/";

describe("delivery — the explanation belongs to the network that failed", () => {
  it("a TikTok audit refusal no longer shows the Facebook text", () => {
    expect(publishHintKey(classifyPublishError(TT_AUDIT))).toBe("social.errPermission");
    expect(platformHintKey("tiktok", TT_AUDIT)).toBe("social.errTiktokAudit");
  });
  it("YouTube and the video logins have their own text", () => {
    expect(platformHintKey("youtube", "insufficientPermissions")).toBe("social.errYoutubePermission");
    expect(platformHintKey("tiktok", "token_revoked")).toBe("social.errVideoToken");
    expect(platformHintKey("youtube", "invalid oauth")).toBe("social.errVideoToken");
  });
  it("a full TikTok drafts box is named as such", () => {
    expect(platformHintKey("tiktok", `${TT_AUDIT} [convert=ok src=1B sent=1B; inbox: spam_risk_too_many_pending_share too many drafts]`)).toBe("social.errTiktokDraftsFull");
  });
  it("Facebook / Instagram are exactly as before", () => {
    for (const e of ["(#200) Requires pages_manage_posts permission", "Error validating access token", "fetch failed", "not_connected", "something odd", ""]) {
      expect(platformHintKey("facebook", e)).toBe(publishHintKey(classifyPublishError(e)));
      expect(platformHintKey("instagram", e)).toBe(publishHintKey(classifyPublishError(e)));
    }
  });
  it("other TikTok problems keep the generic mapping", () => {
    expect(platformHintKey("tiktok", "video_required")).toBe("social.videoNetworkNeedsVideo");
    expect(platformHintKey("tiktok", "something odd")).toBeNull();
  });
});

describe("delivery — the owner's choice survives the background video", () => {
  it("TikTok-only post does not gain Facebook from the autopilot", () => {
    expect(keepOwnerChoice(["tiktok"], ["tiktok", "facebook"])).toEqual(["tiktok"]);
    expect(keepOwnerChoice(["youtube"], ["youtube", "facebook", "instagram"])).toEqual(["youtube"]);
  });
  it("video networks added for a video are kept", () => {
    expect(keepOwnerChoice(["tiktok"], ["tiktok", "facebook", "youtube"])).toEqual(["tiktok", "youtube"]);
  });
  it("posts that include Facebook / Instagram, or have no choice, are unchanged", () => {
    expect(keepOwnerChoice(["facebook"], ["facebook", "instagram"])).toEqual(["facebook", "instagram"]);
    expect(keepOwnerChoice(["facebook", "tiktok"], ["facebook", "tiktok"])).toEqual(["facebook", "tiktok"]);
    expect(keepOwnerChoice([], ["facebook"])).toEqual(["facebook"]);
  });
});

describe("delivery — smart reroute is narrow", () => {
  const base = { connected: new Set(["instagram", "youtube"] as const), media: { hasVideo: true } };
  it("agent post, TikTok needs the owner, others connected → goes to them", () => {
    const r = smartRerouteTargets({ ...base, source: "agent", attempted: { tiktok: { ok: false, error: TT_AUDIT }, facebook: { ok: false, error: "not_connected" } } });
    expect(r.targets).toEqual(["instagram", "youtube"]);
    expect(r.reason).toBe("owner_action");
  });
  it("a manual post keeps exactly what the owner chose", () => {
    expect(smartRerouteTargets({ ...base, source: "manual", attempted: { tiktok: { ok: false, error: TT_AUDIT } } }).targets).toEqual([]);
  });
  it("a temporary error is retried, a TikTok draft is already safe, a success stays alone", () => {
    expect(smartRerouteTargets({ ...base, source: "agent", attempted: { tiktok: { ok: false, error: "fetch failed" } } }).targets).toEqual([]);
    expect(smartRerouteTargets({ ...base, source: "agent", attempted: { tiktok: { ok: false, error: "טיקטוק: הסרטון נשמר בטיוטות של טיקטוק" } } }).targets).toEqual([]);
    expect(smartRerouteTargets({ ...base, source: "agent", attempted: { tiktok: { ok: true }, facebook: { ok: false, error: "(#200) permission" } } }).targets).toEqual([]);
  });
  it("never to a network already tried or that cannot carry the post", () => {
    const r = smartRerouteTargets({ connected: new Set(["instagram", "youtube"] as const), media: { hasImage: true }, source: "agent", attempted: { youtube: { ok: false, error: "insufficientPermissions" } } });
    expect(r.targets).toEqual(["instagram"]);
  });
  it("SOCIAL_SMART_REROUTE=off turns it off", () => {
    expect(smartRerouteTargets({ ...base, mode: "off", source: "agent", attempted: { tiktok: { ok: false, error: TT_AUDIT } } }).targets).toEqual([]);
  });
});

describe("delivery — one honest word per network", () => {
  it("describes each outcome", () => {
    const d = describeDelivery({
      tiktok: { ok: false, note: "tiktok_saved_to_drafts", error: "x" },
      youtube: { ok: true },
      facebook: { ok: false, error: "not_connected" },
      instagram: { ok: false, error: "(#200) Requires permission" },
      _attempts: 1,
      telegram: { ok: true },
    });
    expect(d).toEqual({ tiktok: "drafts", youtube: "published", facebook: "not_connected", instagram: "needs_owner" });
  });
  it("labels the routed networks", () => {
    expect(reroutedLabel({ _rerouted: ["youtube", "instagram", "youtube"] })).toBe("YouTube, Instagram");
    expect(reroutedLabel({})).toBe("");
    expect(reroutedLabel(null)).toBe("");
  });
});
