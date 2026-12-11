import { describe, expect, it } from "vitest";
import { isClosingAck, shouldResumeAfterIdle } from "@/lib/ai/idle-resume-core";

const H = 3_600_000;
const now = Date.parse("2026-12-11T12:00:00Z");
const ago = (h: number) => new Date(now - h * H).toISOString();

describe("idle resume — never interrupts a person, never revives a finished chat", () => {
  it("stays out while the person was active recently", () => {
    expect(shouldResumeAfterIdle({ note: "owner_phone", ownerTakeoverAt: ago(0.5), now })).toBe(false);
    expect(shouldResumeAfterIdle({ note: "owner_phone", ownerTakeoverAt: ago(11), now })).toBe(false);
    // a team member wrote from the app later than the owner → the latest activity counts
    expect(shouldResumeAfterIdle({ note: "owner_phone", ownerTakeoverAt: ago(20), lastHumanAt: ago(1), now })).toBe(false);
  });
  it("comes back only after the quiet time", () => {
    expect(shouldResumeAfterIdle({ note: "owner_phone", ownerTakeoverAt: ago(13), now })).toBe(true);
    expect(shouldResumeAfterIdle({ note: "owner_phone", ownerTakeoverAt: ago(5), profileHours: 4, now })).toBe(true);
    expect(shouldResumeAfterIdle({ note: "owner_phone", ownerTakeoverAt: ago(500), profileHours: 0, now })).toBe(false);
  });
  it("a pause pressed by hand, and an unknown last activity, never resume by themselves", () => {
    expect(shouldResumeAfterIdle({ note: "manual_pause", lastHumanAt: ago(100), now })).toBe(false);
    expect(shouldResumeAfterIdle({ note: null, now })).toBe(false);
  });
  it("legal / forbidden / angry / credits stay with a person", () => {
    for (const note of ["critical:legal", "banned_phrase", "angry_customer", "plan_limit", "ai_credits"]) expect(shouldResumeAfterIdle({ note, ownerTakeoverAt: ago(100), now })).toBe(false);
  });
});

describe("closing lines do not bring the agent back", () => {
  it("recognises thanks / ok / emoji", () => {
    for (const t of ["תודה", "תודה רבה!", "אוקיי תודה", "סבבה 👍", "👍", "ok", "Thanks!", "thank you", "شكرا", "יום טוב", "מעולה, תודה."]) expect(isClosingAck(t), t).toBe(true);
  });
  it("a real question or request is not a closing line", () => {
    for (const t of ["תודה, ומה השעות?", "כמה עולה?", "אני רוצה לקבוע תור", "ok but I need a refund", "מתי אתם פתוחים", "", null]) expect(isClosingAck(t as string | null), String(t)).toBe(false);
  });
});
