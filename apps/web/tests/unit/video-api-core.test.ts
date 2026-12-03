import { describe, expect, it } from "vitest";
import {
  classifyVideoError, isRetryable, parseTiktokPublishId, parseTiktokUser, parseYoutubeChannel, parseYoutubeVideoId,
  tiktokPublishInitBody, toPublishKind, youtubeModerationUrl, youtubeReplyBody, youtubeThreadsUrl, youtubeUploadInitBody, youtubeWatchUrl,
} from "@/lib/social/video-api-core";

describe("round 3 stage 2 — request builders", () => {
  it("YouTube threads url: channel scoped, newest first, page size clamped, token encoded", () => {
    const u = new URL(youtubeThreadsUrl("UC123", "a b/c", 500));
    expect(u.searchParams.get("allThreadsRelatedToChannelId")).toBe("UC123");
    expect(u.searchParams.get("order")).toBe("time");
    expect(u.searchParams.get("maxResults")).toBe("100");
    expect(u.searchParams.get("pageToken")).toBe("a b/c");
    expect(new URL(youtubeThreadsUrl("UC123")).searchParams.has("pageToken")).toBe(false);
  });
  it("reply, moderation and upload bodies respect the limits", () => {
    expect(youtubeReplyBody("p1", "hi")).toEqual({ snippet: { parentId: "p1", textOriginal: "hi" } });
    expect(new URL(youtubeModerationUrl("c1", "heldForReview")).searchParams.get("moderationStatus")).toBe("heldForReview");
    const b = youtubeUploadInitBody("t".repeat(300), "d".repeat(9000), "private", "he");
    expect(b.snippet.title.length).toBe(100);
    expect(b.snippet.description.length).toBe(5000);
    expect(b.status).toEqual({ privacyStatus: "private", selfDeclaredMadeForKids: false });
    expect(b.snippet).toMatchObject({ defaultLanguage: "he" });
  });
  it("TikTok init body pulls from the URL with the caption capped", () => {
    const b = tiktokPublishInitBody("x".repeat(3000), "SELF_ONLY", "https://cdn.example.com/v.mp4");
    expect(b.post_info.title.length).toBe(2200);
    expect(b.source_info).toEqual({ source: "PULL_FROM_URL", video_url: "https://cdn.example.com/v.mp4" });
  });
});

describe("response readers", () => {
  it("channel, video id, watch url", () => {
    expect(parseYoutubeChannel({ items: [{ id: "UC1", snippet: { title: "My shop", customUrl: "@shop" } }] })).toEqual({ id: "UC1", title: "My shop", handle: "@shop" });
    expect(parseYoutubeChannel({ items: [] })).toBeNull();
    expect(parseYoutubeChannel(null)).toBeNull();
    expect(parseYoutubeVideoId({ id: "vid" })).toBe("vid");
    expect(parseYoutubeVideoId({})).toBeNull();
    expect(youtubeWatchUrl("a&b")).toBe("https://www.youtube.com/watch?v=a%26b");
  });
  it("TikTok user and publish id", () => {
    expect(parseTiktokUser({ data: { user: { open_id: "o1", display_name: "Shop", username: "shop" } } })).toEqual({ openId: "o1", name: "Shop", username: "shop" });
    expect(parseTiktokUser({ data: {} })).toBeNull();
    expect(parseTiktokPublishId({ data: { publish_id: "p1" } })).toBe("p1");
    expect(parseTiktokPublishId({ error: { code: "x" } })).toBeNull();
  });
});

describe("error classification", () => {
  it("dead token → reauth; quota → quota; unaudited → permission; 5xx → transient; 400 → invalid", () => {
    expect(classifyVideoError("youtube", 400, { error: "invalid_grant" })).toBe("reauth");
    expect(classifyVideoError("youtube", 401, {})).toBe("reauth");
    expect(classifyVideoError("youtube", 403, { error: { errors: [{ reason: "quotaExceeded" }] } })).toBe("quota");
    expect(classifyVideoError("tiktok", 403, { error: { code: "unaudited_client_can_only_post_to_private_accounts" } })).toBe("permission");
    expect(classifyVideoError("youtube", 503, {})).toBe("transient");
    expect(classifyVideoError("tiktok", 429, {})).toBe("transient");
    expect(classifyVideoError("youtube", 400, { error: "bad" })).toBe("invalid");
    expect(classifyVideoError("youtube", 0, null)).toBe("transient");
  });
  it("only transient errors are retried", () => {
    expect(isRetryable("transient")).toBe(true);
    for (const k of ["reauth", "quota", "permission", "invalid", "unknown"] as const) expect(isRetryable(k)).toBe(false);
  });
});

describe("publish pipeline mapping", () => {
  it("maps video error classes onto the classes the pipeline already understands", () => {
    expect(toPublishKind("reauth")).toBe("token");
    expect(toPublishKind("permission")).toBe("permission");
    expect(toPublishKind("transient")).toBe("transient");
    expect(toPublishKind("quota")).toBe("other");
    expect(toPublishKind("invalid")).toBe("other");
  });
});
