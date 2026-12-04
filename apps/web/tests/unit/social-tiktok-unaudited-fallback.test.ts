import { describe, expect, it } from "vitest";
import { isTiktokUnauditedError, tiktokInboxInitBody, tiktokInboxInitUrl } from "@/lib/social/video-api-core";
import { classifyPublishError } from "@/lib/social/errors";

describe("wave 65 — TikTok unaudited app fallbacks", () => {
  it("recognises the unaudited-client refusal by code or message", () => {
    expect(isTiktokUnauditedError("unaudited_client_can_only_post_to_private_accounts", "")).toBe(true);
    expect(isTiktokUnauditedError("", "Please review our integration guidelines at https://developers.tiktok.com/doc/content-sharing-guidelines/")).toBe(true);
    expect(isTiktokUnauditedError("spam_risk", "too many posts")).toBe(false);
  });
  it("inbox body and url", () => {
    expect(tiktokInboxInitUrl()).toContain("/v2/post/publish/inbox/video/init/");
    expect(tiktokInboxInitBody(5000).source_info).toMatchObject({ source: "FILE_UPLOAD", video_size: 5000, total_chunk_count: 1 });
  });
  it("the raw TikTok texts are a permission problem, not retried", () => {
    expect(classifyPublishError("Please review our integration guidelines at https://developers.tiktok.com/doc/content-sharing-guidelines/")).toBe("permission");
    expect(classifyPublishError("Please review our URL ownership verification rules")).toBe("permission");
  });
});
