/**
 * Reasoning layer for EVERY agent (pure, unit-tested). Added next to intelligence.ts / brain-pro.ts — nothing there
 * changed. Three things language models get wrong and a good human does not:
 *
 *   1. ARITHMETIC — prices, VAT, discounts, instalments are computed here with exact integer (agorot) arithmetic and handed
 *      to the model as verified figures, so it never does money maths in its head;
 *   2. MEMORY — amounts / quantities the customer already stated, and promises the assistant already made, are
 *      recalled so the agent stays consistent and never asks or promises twice;
 *   3. DISCIPLINE — a short, human working method (understand → check facts → answer first → one next step) shared by
 *      every part of the platform through baseSystem().
 *
 * The brief never contains customer text (no prompt-injection surface) — only numbers computed from it and our own guidance.
 */
import { IL_VAT } from "@/lib/calculators/core";

/* ------------------------------------------------------------------ exact arithmetic (integer minor units) */

const MAX_MINOR = 100_000_000_000; // 1e9 in agorot — beyond this we do not compute

const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";
export const normalizeDigits = (s: string): string => s.replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d))).replace(/٫/g, ".").replace(/٬/g, ",");

/** "1,200" / "1200.50" → 120050 (agorot); null when it is not a sane amount. */
export function toMinor(raw: string): number | null {
  const cleaned = raw.replace(/,/g, "");
  const m = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!m) return null;
  const minor = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || 0);
  return minor > 0 && minor <= MAX_MINOR ? minor : null;
}

/** minor × percent (percent with up to 2 decimals), rounded half-up, all integers. */
export function pctOf(minor: number, pct: number): number {
  const bp = Math.round(pct * 100);
  return Math.floor((minor * bp + 5_000) / 10_000);
}

export const fmtMinor = (minor: number): string => {
  const whole = Math.floor(minor / 100);
  const frac = minor % 100;
  return `${whole.toLocaleString("en-US")}${frac ? `.${String(frac).padStart(2, "0")}` : ""}`;
};

export function addVat(netMinor: number, ratePct = IL_VAT) {
  const vat = pctOf(netMinor, ratePct);
  return { net: netMinor, vat, gross: netMinor + vat };
}
export function extractVat(grossMinor: number, ratePct = IL_VAT) {
  const den = 10_000 + Math.round(ratePct * 100); // 1 + rate, in basis points
  const net = Math.floor((grossMinor * 20_000 + den) / (2 * den)); // gross × 10000 / den, half-up
  return { net, vat: grossMinor - net, gross: grossMinor };
}
export function applyDiscount(baseMinor: number, pct: number) {
  const off = pctOf(baseMinor, pct);
  return { base: baseMinor, off, result: baseMinor - off };
}
/** Equal instalments: the rounding remainder goes to the first payment so the sum is exact. */
export function instalments(totalMinor: number, n: number) {
  const each = Math.floor(totalMinor / n);
  const first = totalMinor - each * (n - 1);
  return { each, first, n, total: totalMinor };
}

/* ------------------------------------------------------------------ reading the customer's own numbers */

const NUM = String.raw`(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?`;
const num = (m: RegExpMatchArray | null, i = 1): number | null => (m?.[i] ? toMinor(`${m[i]}${m[i + 1] ? `.${m[i + 1]}` : ""}`) : null);
const AMOUNT_RE = new RegExp(`${NUM}(?!\\d)(?!\\s*%)`, "g");

function amounts(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(AMOUNT_RE)) {
    const v = toMinor(`${m[1]}${m[2] ? `.${m[2]}` : ""}`);
    if (v !== null) out.push(v);
  }
  return out;
}

export interface MathFact {
  kind: "vat_add" | "vat_extract" | "vat_both" | "discount" | "quantity" | "instalments" | "percent_of";
  /** one self-contained verified sentence (numbers only) */
  line: string;
}

/** Finds the calculations a customer asks for in ONE message and computes them exactly. Never throws. */
export function mathFacts(textRaw: string): MathFact[] {
  const text = normalizeDigits(textRaw).slice(0, 1500);
  const nums = amounts(text);
  const facts: MathFact[] = [];
  const ils = /₪|ש["״']?ח|שקל|\bnis\b|\bils\b|شيكل/i.test(text) ? " ₪" : "";
  const f = (n: number) => `${fmtMinor(n)}${ils}`;

  // percent of: "15% מ-2000", "15% of 2000"
  const pOf = new RegExp(`(\\d+(?:\\.\\d{1,2})?)\\s*%\\s*(?:מ-?|מתוך|of|من)\\s*${NUM}`, "i").exec(text);
  if (pOf) {
    const base = num(pOf, 2);
    if (base !== null) facts.push({ kind: "percent_of", line: `${pOf[1]}% of ${f(base)} = ${f(pctOf(base, Number(pOf[1])))}` });
  }

  // discount: "10% הנחה על 1,200" / "discount of 10% on 1200"
  const pct = /(\d+(?:\.\d{1,2})?)\s*%\s*(?:הנחה|discount|off|خصم)/i.exec(text) ?? /(?:הנחה|discount|خصم)\s*(?:של|of|بنسبة)?\s*(\d+(?:\.\d{1,2})?)\s*%/i.exec(text);
  if (pct && !pOf && nums.length) {
    const p = Number(pct[1]);
    if (p > 0 && p <= 100) {
      const d = applyDiscount(nums[0]!, p);
      facts.push({ kind: "discount", line: `${f(d.base)} with ${pct[1]}% discount: discount ${f(d.off)}, price after discount ${f(d.result)}` });
    }
  }

  // quantity × unit price: "5 x 120", "5 יחידות ב-120", "3 units at 99.90"
  const q = new RegExp(`(\\d{1,5})\\s*(?:x|×|\\*)\\s*${NUM}`, "i").exec(text) ?? new RegExp(`(\\d{1,5})\\s*(?:יחידות|יחידה|יח['׳]?|units?|pieces?|pcs|قطع[ةه]?)\\D{0,14}?${NUM}`, "i").exec(text);
  if (q) {
    const n = Number(q[1]);
    const unit = num(q, 2);
    if (unit !== null && n > 0 && n <= 100_000 && unit * n <= MAX_MINOR) facts.push({ kind: "quantity", line: `${n} × ${f(unit)} = ${f(unit * n)}` });
  }

  // VAT
  if (/מע["״']?מ|\bvat\b|ضريبة/i.test(text) && nums.length && !pOf) {
    const base = nums[0]!;
    const includes = /כולל\s*מע|(?:incl(?:uding|usive)?|with)\s*vat|vat\s*incl|شامل/i.test(text);
    const excludes = /לפני\s*מע|ללא\s*מע|\+\s*מע|(?:plus|\+)\s*vat|before\s*vat|(?:excl(?:uding|usive)?)\s*vat|vat\s*excl|بدون\s*ضريبة|قبل\s*الضريبة/i.test(text);
    if (includes && !excludes) {
      const v = extractVat(base);
      facts.push({ kind: "vat_extract", line: `${f(base)} INCLUDING ${IL_VAT}% VAT = ${f(v.net)} before VAT + ${f(v.vat)} VAT` });
    } else if (excludes && !includes) {
      const v = addVat(base);
      facts.push({ kind: "vat_add", line: `${f(base)} BEFORE ${IL_VAT}% VAT: VAT ${f(v.vat)}, total with VAT ${f(v.gross)}` });
    } else {
      const a = addVat(base);
      const e = extractVat(base);
      facts.push({ kind: "vat_both", line: `${IL_VAT}% VAT on ${f(base)} — if ${f(base)} is BEFORE VAT: total ${f(a.gross)}; if it already INCLUDES VAT: ${f(e.net)} + ${f(e.vat)} VAT. The wording is unclear, so state which one you mean (or ask) before giving a final price` });
    }
  }

  // instalments: "ב-6 תשלומים", "in 12 installments"
  const inst = /(\d{1,2})\s*(?:תשלומים|תשלום|payments|installments|instalments|دفعات|أقساط)/i.exec(text);
  if (inst && nums.length) {
    const n = Number(inst[1]);
    const base = nums.find((v) => v !== n * 100) ?? nums[0]!;
    if (n >= 2 && n <= 36) {
      const i = instalments(base, n);
      facts.push({ kind: "instalments", line: `${f(base)} in ${n} equal instalments: ${f(i.each)} each${i.first !== i.each ? ` (first payment ${f(i.first)} so the total is exact)` : ""}` });
    }
  }
  return facts.slice(0, 4);
}

/* ------------------------------------------------------------------ memory: what the customer said, what we promised */

export interface MemoryRecap {
  /** amounts the customer stated as a budget (agorot) */
  budgets: number[];
  quantities: number[];
  /** the assistant already promised something concrete (callback, sending, booking, price) */
  promised: ("callback" | "send" | "booking" | "price" | "check")[];
  /** number of assistant replies so far */
  assistantTurns: number;
}

const BUDGET_RE = new RegExp(`(?:תקציב|budget|ميزانية|עד|up to|around|בערך|בסביבות|حوالي)\\D{0,10}${NUM}`, "i");
const QTY_RE = /(\d{1,5})\s*(?:יחידות|יחידה|יח['׳]?|units?|pieces?|pcs|אנשים|משתתפים|people|guests|persons|أشخاص|قطع)/i;
const PROMISE_PATTERNS: [MemoryRecap["promised"][number], RegExp][] = [
  ["callback", /אחזור\s*אליך|נחזור\s*אליך|ניצור\s*קשר|i(?:'ll| will)\s*(?:call|get back|come back)|we(?:'ll| will)\s*(?:call|get back|contact)|سنتصل|سأعود/i],
  ["send", /אשלח\s*לך|נשלח\s*לך|שולח\s*לך|i(?:'ll| will)\s*send|we(?:'ll| will)\s*send|سأرسل|سنرسل/i],
  ["booking", /קבעתי|שריינתי|נקבע\s*ל|booked\s*you|i(?:'ve| have)\s*(?:booked|reserved)|you(?:'re| are)\s*booked|حجزت/i],
  ["price", /המחיר\s*(?:הוא|יהיה|עומד)|עולה\s*\d|the price is|it costs|costs\s*\d|السعر\s*(?:هو|يبلغ)/i],
  ["check", /אבדוק|נבדוק|אברר|let me check|i(?:'ll| will)\s*(?:check|find out)|سأتحقق|سأتأكد/i],
];

export function memoryRecap(history: { role: "user" | "assistant"; content: string }[]): MemoryRecap {
  const out: MemoryRecap = { budgets: [], quantities: [], promised: [], assistantTurns: 0 };
  const promised = new Set<MemoryRecap["promised"][number]>();
  for (const m of history.slice(-40)) {
    const text = normalizeDigits(m.content).slice(0, 2000);
    if (m.role === "user") {
      const b = BUDGET_RE.exec(text);
      const bv = b ? num(b) : null;
      if (bv !== null && bv >= 5_000) out.budgets.push(bv);
      const q = QTY_RE.exec(text);
      if (q && Number(q[1]) > 0) out.quantities.push(Number(q[1]));
    } else {
      out.assistantTurns++;
      for (const [k, re] of PROMISE_PATTERNS) if (re.test(text)) promised.add(k);
    }
  }
  out.budgets = out.budgets.slice(-2);
  out.quantities = out.quantities.slice(-2);
  out.promised = [...promised];
  return out;
}

const PROMISE_GUIDE: Record<MemoryRecap["promised"][number], string> = {
  callback: "you already said someone will get back to the customer — do not promise a new time that contradicts it; if they ask when, say you passed it on and the team will follow up",
  send: "you already said you would send something — if it is not in this chat yet, do not say it was sent; offer the next concrete step instead",
  booking: "you already confirmed a booking — never contradict its details; if the customer wants a change, treat it as a change request",
  price: "you already quoted a price — stay consistent with it; if something changed, say what changed and why",
  check: "you already said you would check something — close that loop in this reply (give the answer or say plainly what is still missing)",
};

/* ------------------------------------------------------------------ the brief + the shared working method */

/** Extra system-prompt section: verified arithmetic + remembered facts. Empty string when there is nothing to add. */
export function reasoningBrief(input: { text: string; history: { role: "user" | "assistant"; content: string }[] }): string {
  const facts = mathFacts(input.text);
  const mem = memoryRecap(input.history);
  const lines: string[] = [];
  if (facts.length) {
    lines.push("VERIFIED ARITHMETIC (computed exactly by the system from the numbers in the customer's message — use these figures, never recompute or round differently; if these numbers are not the business's real prices, check the business facts first):");
    for (const x of facts) lines.push(`- ${x.line}`);
  }
  const remembered: string[] = [];
  if (mem.budgets.length) remembered.push(`the customer mentioned a budget of about ${fmtMinor(mem.budgets[mem.budgets.length - 1]!)}`);
  if (mem.quantities.length) remembered.push(`the quantity / group size they mentioned: ${mem.quantities[mem.quantities.length - 1]}`);
  if (remembered.length) lines.push(`WHAT YOU ALREADY KNOW (never ask again): ${remembered.join("; ")}.`);
  for (const k of mem.promised) lines.push(`- Consistency: ${PROMISE_GUIDE[k]}.`);
  return lines.join("\n");
}

/**
 * The working method every agent shares (appended by baseSystem). Short on purpose: it changes how the answer is
 * built, not what the agent is allowed to do.
 */
export function reasoningDirectives(): string {
  return [
    "Working method (silent, never mention it):",
    "1) Understand what the person really needs and what is behind the words; notice their mood and urgency.",
    "2) Use only facts from the data you were given. For every number, name and date, check it against the data; if it is not there, say so and say what you need.",
    "3) Never do money maths in your head: use figures marked VERIFIED ARITHMETIC; otherwise show the calculation in one short line.",
    "4) Remember what was already said or promised in this conversation and stay consistent with it; never ask for something already given.",
    "5) Answer first, then the reason, then ONE clear next step. Be concrete and practical, speak like a thoughtful, experienced person — natural, warm, no filler and no robotic phrases.",
    "6) When you are unsure or the stakes are high (money, legal, health, irreversible actions), say what you are sure of, what you are not, and propose the safest next step.",
  ].join("\n");
}
