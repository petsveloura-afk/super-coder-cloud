import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_IDLE_RESUME_HOURS, idleResumeBlockedNote, idleResumeHours, lastPersonActivityMs, shouldResumeAfterIdle } from "@/lib/ai/idle-resume-core";
import { bridgeSendRetryable } from "@/lib/channels/wa-bridge";

const read = (p: string) => readFileSync(join(__dirname, "../..", p), "utf8");
const readRoot = (p: string) => readFileSync(join(__dirname, "../../../..", p), "utf8");
const HOUR = 3_600_000;
const now = Date.parse("2026-12-11T12:00:00Z");
const ago = (h: number) => new Date(now - h * HOUR).toISOString();

describe("idle resume — a customer who writes again after a long quiet time is answered", () => {
  it("defaults to 12 hours, and the agent profile / env can change it (0 = never)", () => {
    expect(DEFAULT_IDLE_RESUME_HOURS).toBe(12);
    expect(idleResumeHours(undefined, undefined)).toBe(12);
    expect(idleResumeHours(null, "6")).toBe(6);
    expect(idleResumeHours(3, "6")).toBe(3);
    expect(idleResumeHours(0, "6")).toBe(0);
    expect(idleResumeHours(undefined, "abc")).toBe(12);
  });

  it("the owner typed from the phone a day ago → the agent comes back; ten minutes ago → the person still leads", () => {
    expect(shouldResumeAfterIdle({ note: "owner_phone", ownerTakeoverAt: ago(26), lastHumanAt: ago(26), now })).toBe(true);
    expect(shouldResumeAfterIdle({ note: "owner_phone", ownerTakeoverAt: ago(0.2), lastHumanAt: ago(0.2), now })).toBe(false);
    expect(shouldResumeAfterIdle({ note: "owner_phone", ownerTakeoverAt: ago(11), now })).toBe(false);
    expect(shouldResumeAfterIdle({ note: "owner_phone", ownerTakeoverAt: ago(13), now })).toBe(true);
  });

  it("the latest sign of a person decides (a later team reply restarts the clock)", () => {
    expect(shouldResumeAfterIdle({ note: "customer_asked", handoffAt: ago(30), lastHumanAt: ago(2), now })).toBe(false);
    expect(lastPersonActivityMs({ handoffAt: ago(30), lastHumanAt: ago(2) })).toBe(now - 2 * HOUR);
    expect(lastPersonActivityMs({})).toBeNull();
  });

  it("legal threats, forbidden phrases, an angry customer and missing AI credits stay with a person", () => {
    for (const note of ["critical:legal_or_threat", "guardrail_banned", "angry_customer", "plan_limit", "ai.demo"]) {
      expect(idleResumeBlockedNote(note)).toBe(true);
      expect(shouldResumeAfterIdle({ note, handoffAt: ago(100), now })).toBe(false);
    }
    expect(idleResumeBlockedNote("owner_phone")).toBe(false);
    expect(idleResumeBlockedNote("customer_asked")).toBe(false);
  });

  it("a business that chose 0 keeps the agent out for ever; no record of a person at all → the agent answers", () => {
    expect(shouldResumeAfterIdle({ note: "owner_phone", ownerTakeoverAt: ago(500), profileHours: 0, now })).toBe(false);
    expect(shouldResumeAfterIdle({ note: null, now })).toBe(false);
  });
});

describe("the WhatsApp answer is not lost on a temporary bridge hiccup", () => {
  it("a reconnecting session / network error / busy bridge is retryable; a missing session or a bad request is not", () => {
    expect(bridgeSendRetryable(409, "not_connected")).toBe(true);
    expect(bridgeSendRetryable(0, "fetch failed")).toBe(true);
    expect(bridgeSendRetryable(503, "")).toBe(true);
    expect(bridgeSendRetryable(504, "send_timeout")).toBe(true);
    expect(bridgeSendRetryable(404, "not_found")).toBe(false);
    expect(bridgeSendRetryable(400, "invalid_recipient")).toBe(false);
  });

  it("the wiring (existing rules are untouched, the new ones are added)", () => {
    const route = read("app/api/channels/whatsapp_qr/[token]/route.ts");
    expect(route).toContain('status: 503'); // temporary failure → the bridge keeps the message and sends it again
    expect(route).toContain("phone: ev.lid ? null"); // a LID is still never stored as a phone number
    expect(route).toContain("ensureAgentOnChannel(acc.organization_id, \"whatsapp_qr\")");
    const auto = read("lib/ai/autopilot.ts");
    expect(auto).toContain("resumeAfterIdle");
    expect(auto).toContain('!== "failed"'); // a failed answer is not "already answered"
    expect(auto).toContain("maybeResumeAgent"); // the original "resume after N minutes" rule is still there
    const guard = read("lib/conversations/guard.ts");
    expect(guard).toContain("guard_error"); // the safe side is kept …
    expect(guard).toContain("600"); // … after one more try
    const wa = read("lib/channels/wa-bridge.ts");
    expect(wa).toContain("bridgeSendRetryable");
  });

  it("the migration keeps both functions' rules and adds the new ones", () => {
    const sql = readRoot("supabase/migrations/20261211000001_whatsapp_reply_reliability.sql");
    expect(sql).toContain("messages_conversation_state");
    expect(sql).toContain("coalesce(new.meta ->> 'auto', '') = ''");
    expect(sql).toContain("ai_pending_replies");
    expect(sql).toContain("lm.status = 'failed'");
    expect(sql).toContain("< 3");
    expect(sql).not.toMatch(/drop (table|function)/i);
  });
});
