import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  YOUTUBE_DAILY_QUOTA,
  YOUTUBE_UNIT_COST,
  freshComments,
  needsRefresh,
  parseTiktokComments,
  parseTokenResponse,
  parseYoutubeCommentThreads,
  planYoutubeQuota,
  publishVisibility,
  quotaStatus,
  resolveConnectModel,
  shapeVideoText,
  tiktokAuthorizeUrl,
  tiktokTokenBody,
  videoRedirectUri,
  youtubeAuthorizeUrl,
  youtubeTokenBody,
} from "@/lib/social/video-platforms-core";

const sqlPath = join(__dirname, "../../../../supabase/migrations/20261113000001_video_platforms.sql");

describe("upgrade round 3 — connection model (central vs per user)", () => {
  it("no admin row → per_user: exactly the current behaviour, nothing changes until the admin acts", () => {
    expect(resolveConnectModel("youtube", null)).toEqual({ model: "per_user", reason: "not_configured", quotaShared: false });
    expect(resolveConnectModel("tiktok", {}).model).toBe("per_user");
    expect(resolveConnectModel("tiktok", { mode: "weird" }).model).toBe("per_user");
  });
  it("central needs BOTH client id and a stored secret, otherwise it falls back to per_user", () => {
    expect(resolveConnectModel("tiktok", { mode: "central", client_id: "abc", hasSecret: false })).toMatchObject({ model: "per_user", reason: "central_incomplete" });
    expect(resolveConnectModel("tiktok", { mode: "central", client_id: " ", hasSecret: true }).model).toBe("per_user");
    expect(resolveConnectModel("tiktok", { mode: "central", client_id: "abc", hasSecret: true })).toEqual({ model: "central", reason: "central_ready", quotaShared: false });
  });
  it("central YouTube is flagged as sharing one project quota", () => {
    expect(resolveConnectModel("youtube", { mode: "central", client_id: "x", hasSecret: true }).quotaShared).toBe(true);
  });
  it("off and per_user are honoured", () => {
    expect(resolveConnectModel("youtube", { mode: "off" }).model).toBe("off");
    expect(resolveConnectModel("youtube", { mode: "per_user" })).toMatchObject({ model: "per_user", reason: "admin_per_user" });
  });
});

describe("YouTube quota planning", () => {
  it("fits requests in order and defers the rest", () => {
    const plan = planYoutubeQuota(
      [
        { method: "comments.insert", count: 10 }, // 500
        { method: "commentThreads.list", count: 100 }, // 100
        { method: "videos.insert", count: 10 }, // 16000 — only some fit
      ],
      0,
    );
    expect(plan.allowed.find((a) => a.method === "comments.insert")?.count).toBe(10);
    expect(plan.allowed.find((a) => a.method === "videos.insert")?.count).toBe(Math.floor((YOUTUBE_DAILY_QUOTA - 600) / YOUTUBE_UNIT_COST["videos.insert"]));
    expect(plan.deferred.find((d) => d.method === "videos.insert")?.count).toBeGreaterThan(0);
    expect(plan.usedAfter).toBeLessThanOrEqual(YOUTUBE_DAILY_QUOTA);
  });
  it("keeps a reserve and never goes negative", () => {
    const plan = planYoutubeQuota([{ method: "search.list", count: 1000 }], 9_950, { reserve: 0 });
    expect(plan.allowed).toEqual([]);
    expect(plan.deferred[0]?.count).toBe(1000);
    const withReserve = planYoutubeQuota([{ method: "commentThreads.list", count: 9000 }], 0, { reserve: 2000 });
    expect(withReserve.usedAfter).toBe(8000);
  });
  it("status levels", () => {
    expect(quotaStatus(0).level).toBe("ok");
    expect(quotaStatus(8000).level).toBe("warn");
    expect(quotaStatus(9600).level).toBe("critical");
  });
});

describe("OAuth builders", () => {
  it("YouTube: offline access, forced consent, both scopes, encoded state", () => {
    const u = new URL(youtubeAuthorizeUrl("cid", videoRedirectUri("https://app.example.com/", "youtube"), "s t&te"));
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("prompt")).toBe("consent");
    expect(u.searchParams.get("state")).toBe("s t&te");
    expect(u.searchParams.get("scope")).toContain("youtube.upload");
    expect(u.searchParams.get("redirect_uri")).toBe("https://app.example.com/api/oauth/youtube/callback");
  });
  it("TikTok: uses client_key and comma separated scopes", () => {
    const u = new URL(tiktokAuthorizeUrl("ck", "https://app.example.com/api/oauth/tiktok/callback", "st"));
    expect(u.hostname).toBe("www.tiktok.com");
    expect(u.searchParams.get("client_key")).toBe("ck");
    expect(u.searchParams.get("scope")).toBe("user.info.basic,video.publish,video.upload");
  });
  it("token bodies", () => {
    expect(youtubeTokenBody("refresh", { clientId: "a", clientSecret: "b", refreshToken: "r" })).toBe("client_id=a&client_secret=b&refresh_token=r&grant_type=refresh_token");
    expect(tiktokTokenBody("code", { clientKey: "k", clientSecret: "s", code: "c", redirectUri: "https://x/y" })).toContain("grant_type=authorization_code");
  });
  it("token responses (Google shape, TikTok nested shape, missing token, kept refresh token)", () => {
    const now = 1_000_000;
    expect(parseTokenResponse({ access_token: "a", expires_in: 3600, refresh_token: "r", scope: "x" }, now)).toEqual({ accessToken: "a", refreshToken: "r", expiresAt: now + 3_600_000, scope: "x" });
    expect(parseTokenResponse({ data: { access_token: "a2", expires_in: 60 } }, now, "old")?.refreshToken).toBe("old");
    expect(parseTokenResponse({ error: "invalid_grant" }, now)).toBeNull();
    expect(parseTokenResponse(null, now)).toBeNull();
  });
  it("refresh is due slightly before expiry; unknown expiry never forces it", () => {
    expect(needsRefresh(null, 5)).toBe(false);
    expect(needsRefresh(1_000_000, 1_000_000 - 119_000)).toBe(true);
    expect(needsRefresh(1_000_000, 1_000_000 - 500_000)).toBe(false);
  });
});

describe("comment parsers", () => {
  const yt = {
    nextPageToken: "NEXT",
    items: [
      {
        snippet: { videoId: "vid1", topLevelComment: { id: "c1", snippet: { textOriginal: "כמה זה עולה?", authorDisplayName: "דנה", authorChannelId: { value: "UC1" }, publishedAt: "2026-12-01T10:00:00Z" } } },
        replies: { comments: [{ id: "c1.r1", snippet: { textDisplay: "Hi<br>there &amp; you", authorDisplayName: "Owner", publishedAt: "2026-12-01T11:00:00Z" } }] },
      },
      { snippet: { topLevelComment: { id: "c2", snippet: { textOriginal: "" } } } },
    ],
  };
  it("YouTube threads → normalized comments with reply parent, plain text, next page", () => {
    const r = parseYoutubeCommentThreads(yt);
    expect(r.nextPageToken).toBe("NEXT");
    expect(r.comments.map((c) => c.commentId)).toEqual(["c1", "c1.r1"]);
    expect(r.comments[1]).toMatchObject({ parentId: "c1", postId: "vid1", body: "Hi\nthere & you", platform: "youtube" });
    expect(r.comments[0]).toMatchObject({ authorId: "UC1", authorName: "דנה", parentId: null });
  });
  it("YouTube: garbage in → empty out, never throws", () => {
    expect(parseYoutubeCommentThreads(null)).toEqual({ comments: [], nextPageToken: null });
    expect(parseYoutubeCommentThreads({ items: [1, "x", null] }).comments).toEqual([]);
  });
  it("TikTok: forgiving about shape and field names, seconds → ms", () => {
    const r = parseTiktokComments({ data: { comments: [{ comment_id: "t1", text: "יפה!", username: "u", create_time: 1_764_000_000, video_id: "v9" }, { id: "t2", content: "x", parent_comment_id: "t1" }, { text: "no id" }], cursor: 12, has_more: true } });
    expect(r.comments.map((c) => c.commentId)).toEqual(["t1", "t2"]);
    expect(r.comments[0]?.publishedAt).toBe(1_764_000_000_000);
    expect(r.comments[1]?.parentId).toBe("t1");
    expect(r.cursor).toBe("12");
    expect(r.hasMore).toBe(true);
    expect(parseTiktokComments({ data: { list: [{ comment_id: "z", text: "k" }] } }, "vid").comments[0]?.postId).toBe("vid");
    expect(parseTiktokComments(undefined).comments).toEqual([]);
  });
  it("freshComments: since-filter, de-dup, oldest first", () => {
    const base = { platform: "youtube" as const, postId: null, parentId: null, authorId: null, authorName: null, body: "b" };
    const list = [
      { ...base, commentId: "b", publishedAt: 300 },
      { ...base, commentId: "a", publishedAt: 100 },
      { ...base, commentId: "b", publishedAt: 300 },
      { ...base, commentId: "c", publishedAt: 200 },
      { ...base, commentId: "d", publishedAt: null },
    ];
    expect(freshComments(list, 150).map((c) => c.commentId)).toEqual(["d", "c", "b"]);
    expect(freshComments(list, null, new Set(["a"])).map((c) => c.commentId)).toEqual(["d", "c", "b"]);
  });
});

describe("publishing rules", () => {
  it("unaudited apps are forced private (and we say it was forced)", () => {
    expect(publishVisibility("youtube", false)).toEqual({ visibility: "private", forced: true });
    expect(publishVisibility("tiktok", false, "private")).toEqual({ visibility: "SELF_ONLY", forced: false });
  });
  it("audited apps publish publicly when asked", () => {
    expect(publishVisibility("youtube", true)).toEqual({ visibility: "public", forced: false });
    expect(publishVisibility("tiktok", true)).toEqual({ visibility: "PUBLIC_TO_EVERYONE", forced: false });
  });
  it("text limits per platform", () => {
    const long = "א".repeat(3000);
    expect(shapeVideoText("tiktok", long).title.length).toBe(2200);
    const yt = shapeVideoText("youtube", `<b>${"x".repeat(150)}</b>\nsecond`);
    expect(yt.title.length).toBe(100);
    expect(yt.title).not.toMatch(/[<>]/);
    expect(yt.description.length).toBeLessThanOrEqual(5000);
    expect(shapeVideoText("youtube", "   ").title).toBe("Video");
  });
});

describe("migration 20261113000001 is additive", () => {
  const sql = readFileSync(sqlPath, "utf8");
  it("never drops a table or column and enables RLS on the new table", () => {
    expect(sql).not.toMatch(/drop\s+table/i);
    expect(sql).not.toMatch(/drop\s+column/i);
    expect(sql).not.toMatch(/\btruncate\b/i);
    expect(sql).toMatch(/alter table public\.platform_apps enable row level security/);
    expect(sql).toMatch(/revoke all on public\.platform_apps from anon, authenticated/);
  });
  it("keeps every old platform / channel kind in the widened constraints", () => {
    for (const k of ["facebook", "instagram", "tiktok", "youtube"]) expect(sql).toContain(`'${k}'`);
    for (const k of ["whatsapp", "telegram", "sms", "whatsapp_qr", "email", "telegram_user", "messenger"]) expect(sql).toContain(`'${k}'`);
  });
  it("record_social_comment keeps its signature", () => {
    expect(sql).toMatch(/record_social_comment\(\s*p_org uuid, p_platform text, p_comment_id text, p_post_id text, p_parent_id text,\s*p_author_id text, p_author_name text, p_body text, p_sentiment text\s*\)/);
  });
});
