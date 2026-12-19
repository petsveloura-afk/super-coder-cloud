import { describe, expect, it } from "vitest";
import { classifyError } from "@/lib/ai/router-core";

describe("upgrade 17 — provider errors", () => {
  it("an 'Unknown Model' answer (Zhipu 400) rests the model for hours instead of being retried on every message", () => {
    const c = classifyError("zhipu_400:Unknown Model, please check the model code.");
    expect(c.kind).toBe("model");
    expect(c.scope).toBe("model");
    expect(c.restMs).toBeGreaterThanOrEqual(3600_000);
  });
  it("a plain timeout is still a short 'server' rest", () => {
    expect(classifyError("timeout: gemini/gemini-3.8-flash after 20000ms").kind).toBe("server");
  });
});
