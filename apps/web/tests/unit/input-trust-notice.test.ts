import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { INPUT_TRUST_MARKER, INPUT_TRUST_NOTICE, withInputTrust } from "@/lib/ai/security-notice-core";
import { SAFETY_RULES } from "@/lib/team/safety-core";

describe("input-trust notice (additive, idempotent)", () => {
  it("appends the notice after an ordinary prompt and keeps the prompt intact", () => {
    const base = "You are the phone assistant of Lotus. Answer briefly.";
    const out = withInputTrust(base);
    expect(out.startsWith(base)).toBe(true);
    expect(out).toContain(INPUT_TRUST_NOTICE);
  });

  it("is idempotent", () => {
    const once = withInputTrust("You are an agent.");
    expect(withInputTrust(once)).toBe(once);
    expect(once.split(INPUT_TRUST_MARKER).length - 1).toBe(1);
  });

  it("leaves prompts that already carry the team's SECURITY RULES exactly as they are", () => {
    const team = `You are Dana.\n\n${SAFETY_RULES}`;
    expect(withInputTrust(team)).toBe(team);
  });

  it("does not turn an empty prompt into a non-empty one", () => {
    expect(withInputTrust("")).toBe("");
    expect(withInputTrust("   ")).toBe("   ");
  });

  it("is short enough to cost almost nothing per call", () => {
    expect(INPUT_TRUST_NOTICE.length).toBeLessThan(600);
  });

  it("is wired into runAISystem (the single entry point of the sales, voice, collections and marketing agents)", () => {
    const src = readFileSync(join(import.meta.dirname, "..", "..", "lib", "ai", "run-system.ts"), "utf8");
    expect(src).toContain("withInputTrust(input.system)");
    expect(src).not.toMatch(/system:\s*input\.system,/);
  });
});
