import { describe, expect, it } from "vitest";
import { holdDecision, holdMessage, humanAnsweredSinceLastCustomer, isAcknowledgmentOnly, isHumanOutbound } from "@/lib/ai/hold-core";
import { busyMessage } from "@/lib/ai/autopilot-core";

const out = (o: Record<string, unknown> = {}) => ({ direction: "out", status: "sent", sent_by: null, ai_agent_id: null, meta: {}, ...o });
const inn = () => ({ direction: "in" });

describe("isHumanOutbound", () => {
  it("a team member in the app is a person", () => expect(isHumanOutbound(out({ sent_by: "u1" }))).toBe(true));
  it("the owner on his phone is a person", () => expect(isHumanOutbound(out({ meta: { owner: true } }))).toBe(true));
  it("an automatic greeting from the phone is not", () => expect(isHumanOutbound(out({ meta: { owner: true, auto: "instant_reply" } }))).toBe(false));
  it("the agent and its holding line are not", () => {
    expect(isHumanOutbound(out({ ai_agent_id: "a1" }))).toBe(false);
    expect(isHumanOutbound(out({ ai_agent_id: "a1", meta: { fallback: true } }))).toBe(false);
  });
  it("automatic messages (follow-up, flow, system) are not", () => {
    expect(isHumanOutbound(out({ meta: { followup: true } }))).toBe(false);
    expect(isHumanOutbound(out({ meta: { system: "guardrail" } }))).toBe(false);
    expect(isHumanOutbound(out({}))).toBe(false);
  });
  it("an unmarked echo from another device is a person", () => expect(isHumanOutbound(out({ meta: { echo: true } }))).toBe(true));
  it("a failed send and an incoming message are not", () => {
    expect(isHumanOutbound(out({ sent_by: "u1", status: "failed" }))).toBe(false);
    expect(isHumanOutbound({ direction: "in", sent_by: "u1" })).toBe(false);
  });
});

describe("humanAnsweredSinceLastCustomer (newest first)", () => {
  it("a person wrote after the customer", () => expect(humanAnsweredSinceLastCustomer([out({ sent_by: "u1" }), inn()])).toBe(true));
  it("the customer wrote after the person → not answered", () => expect(humanAnsweredSinceLastCustomer([inn(), out({ sent_by: "u1" })])).toBe(false));
  it("only the agent answered", () => expect(humanAnsweredSinceLastCustomer([out({ ai_agent_id: "a" }), inn()])).toBe(false));
  it("a person answered even though the agent's hold line came later", () =>
    expect(humanAnsweredSinceLastCustomer([out({ ai_agent_id: "a", meta: { fallback: true } }), out({ meta: { owner: true } }), inn()])).toBe(true));
  it("empty conversation", () => expect(humanAnsweredSinceLastCustomer([])).toBe(false));
});

describe("isAcknowledgmentOnly", () => {
  it.each(["תודה!", "אוקיי 👍", "👍", "ok", "Thanks.", "شكراً", "  "])("%s needs no hold line", (t) => expect(isAcknowledgmentOnly(t)).toBe(true));
  it.each(["כמה עולה תספורת?", "מתי אתם פתוחים", "thanks, but what is the price?", "can you send the catalog"])("%s does", (t) => expect(isAcknowledgmentOnly(t)).toBe(false));
});

describe("holdDecision", () => {
  const base = { humanAnswered: false, aiMode: "auto", recentHold: false, customerText: "כמה זה עולה?" };
  it("sends when nothing speaks against it", () => expect(holdDecision(base)).toEqual({ send: true }));
  it("never after a person answered", () => expect(holdDecision({ ...base, humanAnswered: true })).toEqual({ send: false, reason: "human_answered" }));
  it("never while a person owns the conversation", () => expect(holdDecision({ ...base, aiMode: "human" })).toEqual({ send: false, reason: "human_mode" }));
  it("not twice in 15 minutes", () => expect(holdDecision({ ...base, recentHold: true })).toEqual({ send: false, reason: "recent_hold" }));
  it("not for a bare thanks", () => expect(holdDecision({ ...base, customerText: "תודה" })).toEqual({ send: false, reason: "acknowledgment" }));
});

describe("the holding line", () => {
  it("is calm, has no fake promise of minutes, and is the same text as busyMessage", () => {
    for (const l of ["he", "en", "ar"]) {
      expect(busyMessage(l)).toBe(holdMessage(l));
      expect(holdMessage(l)).not.toMatch(/\d+\s*(דקות|minutes|دقائق)/);
    }
    expect(holdMessage("he")).toContain("קיבלתי");
    expect(holdMessage("en")).toContain("Got it");
  });
});
