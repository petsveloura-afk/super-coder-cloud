import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const src = readFileSync("lib/ai/autopilot.ts", "utf8");

describe("round 4 — the agent never waits on its own claim or answers over a person", () => {
  it("in-run retries (quiet retry, quiet loop, retry ladder) skip the claim their own run holds", () => {
    expect(src).toContain("lastInRow?.id && !input.ownsClaim");
    const calls = src.match(/handleInboundWithAI\(\{ conversationId: conv\.id as string, retry: true[^}]*\}\)/g) ?? [];
    expect(calls.length).toBe(3);
    for (const c of calls) expect(c).toContain("ownsClaim: true");
  });
  it("the claim still exists for every other caller (webhook, cron, bridge tick, watchdog)", () => {
    expect(src).toContain('"ai_claim_reply"');
    expect(src).toContain('claimed === false');
  });
  it("the retry loops stop when a person answered", () => {
    expect(src).toContain('again.reason === "human_answered"');
    expect(src).toContain('quietAgain.reason === "human_answered"');
  });
  it("every holding line goes through the one gate; the old inline send is gone", () => {
    expect((src.match(/sendHoldIfNeeded\(/g) ?? []).length).toBe(3);
    expect(src).not.toContain("busyMessage(locale)");
  });
  it("a person who answered or took over while the answer was written stops the send, before the send", () => {
    const i = src.indexOf("await humanAnsweredNow(conv.id as string)");
    expect(i).toBeGreaterThan(src.indexOf('"ai_claim_reply"'));
    expect(i).toBeLessThan(src.indexOf("const text = formatForChannel(tools.text || handoffMessage(locale), ch);"));
  });
});
