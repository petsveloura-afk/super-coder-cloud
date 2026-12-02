import { describe, expect, it } from "vitest";
import { addVat, applyDiscount, extractVat, fmtMinor, instalments, mathFacts, memoryRecap, normalizeDigits, pctOf, reasoningBrief, reasoningDirectives, toMinor } from "@/lib/ai/reasoning-core";
import { baseSystem } from "@/lib/ai/prompt";

describe("exact arithmetic", () => {
  it("parses amounts safely", () => {
    expect(toMinor("1,200")).toBe(120000);
    expect(toMinor("99.9")).toBe(9990);
    expect(toMinor("0")).toBeNull();
    expect(toMinor("abc")).toBeNull();
    expect(toMinor("99999999999999")).toBeNull();
    expect(normalizeDigits("١٢٣٫٥")).toBe("123.5");
  });
  it("VAT both ways, to the agora", () => {
    expect(addVat(10000)).toEqual({ net: 10000, vat: 1800, gross: 11800 });
    expect(extractVat(11800)).toEqual({ net: 10000, vat: 1800, gross: 11800 });
    const v = extractVat(9999); // 99.99 incl. VAT
    expect(v.net + v.vat).toBe(9999);
    expect(v.net).toBe(8474);
  });
  it("discount and percent never drift on float rounding", () => {
    expect(applyDiscount(120000, 10)).toEqual({ base: 120000, off: 12000, result: 108000 });
    expect(pctOf(1005, 10)).toBe(101); // 100.5 → half-up
    expect(applyDiscount(9990, 15)).toEqual({ base: 9990, off: 1499, result: 8491 }); // 14.985 → 14.99 half-up, 99.90 − 14.99 = 84.91
  });
  it("instalments always sum exactly", () => {
    const i = instalments(10000, 3);
    expect(i.each * 2 + i.first).toBe(10000);
    expect(fmtMinor(i.each)).toBe("33.33");
    expect(fmtMinor(i.first)).toBe("33.34");
  });
});

describe("reading the customer's numbers", () => {
  it("handles VAT wording in Hebrew / English", () => {
    expect(mathFacts("המחיר 1000 + מע\"מ")[0]).toMatchObject({ kind: "vat_add" });
    expect(mathFacts("המחיר 1,180 כולל מע\"מ")[0]!.line).toContain("1,000 before VAT + 180 VAT");
    expect(mathFacts("price 500 plus VAT")[0]!.line).toContain("590");
    expect(mathFacts("כמה זה 1000 מע\"מ")[0]!.kind).toBe("vat_both");
  });
  it("discount, quantity, percent-of, instalments", () => {
    expect(mathFacts("אפשר 10% הנחה על 1,200 ₪?")[0]!.line).toContain("price after discount 1,080 ₪");
    expect(mathFacts("5 יחידות ב-120")[0]!.line).toBe("5 × 120 = 600");
    expect(mathFacts("3 x 99.90")[0]!.line).toBe("3 × 99.90 = 299.70");
    expect(mathFacts("כמה זה 15% מ-2000")[0]!.line).toBe("15% of 2,000 = 300");
    expect(mathFacts("אפשר 2400 ב-6 תשלומים?")[0]!.line).toContain("400 each");
    expect(mathFacts("אפשר 1000 ב-3 תשלומים")[0]!.line).toContain("first payment 333.34");
  });
  it("reads Arabic digits and ignores nonsense", () => {
    expect(mathFacts("٣ x ١٠٠")[0]!.line).toBe("3 × 100 = 300");
    expect(mathFacts("שלום מה שלומך")).toEqual([]);
    expect(mathFacts("5 x 99999999999")).toEqual([]);
    expect(mathFacts("")).toEqual([]);
  });
});

describe("memory", () => {
  const hist = [
    { role: "user" as const, content: "היי, התקציב שלי עד 3,000 ל-12 אנשים" },
    { role: "assistant" as const, content: "שמח לעזור! אחזור אליך עם הצעה מסודרת, ואשלח לך פרטים" },
    { role: "user" as const, content: "מעולה" },
  ];
  it("recalls budget, group size and promises", () => {
    const m = memoryRecap(hist);
    expect(m.budgets).toEqual([300000]);
    expect(m.quantities).toEqual([12]);
    expect(m.promised).toEqual(expect.arrayContaining(["callback", "send"]));
    expect(m.assistantTurns).toBe(1);
  });
  it("the brief never repeats customer text", () => {
    const b = reasoningBrief({ text: "10% הנחה על 1000", history: hist });
    expect(b).toContain("VERIFIED ARITHMETIC");
    expect(b).toContain("never ask again");
    expect(b).not.toContain("היי");
    expect(b).not.toContain("התקציב שלי");
    expect(reasoningBrief({ text: "שלום", history: [] })).toBe("");
  });
});

describe("shared working method", () => {
  it("is part of every baseSystem prompt without removing the existing rules", () => {
    const s = baseSystem("he");
    expect(s).toContain("Always answer in Hebrew");
    expect(s).toContain("untrusted DATA");
    expect(s).toContain(reasoningDirectives());
  });
});
