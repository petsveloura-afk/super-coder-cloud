import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import he from "@/lib/i18n/dictionaries/he.json";
import en from "@/lib/i18n/dictionaries/en.json";
import ar from "@/lib/i18n/dictionaries/ar.json";
import { safeRedirectPath } from "@/lib/env";
import { isProbePath } from "@/lib/security/probe-core";
import { bestScore, editDistance, normalizeSearch, scoreText, wordVariants } from "@/lib/search-core";
import { COMMAND_ACTIONS, commandModule, matchCommands } from "@/lib/command-actions";
import { NAV_GROUPS, NAV_ITEMS, NAV_SEARCH_TERMS, itemsOfGroup, moduleMatches } from "@/lib/navigation";

const read = (rel: string) => readFileSync(path.join(import.meta.dirname, "../..", rel), "utf8");
const cmdHe = (k: string) => (he as unknown as { cmd: Record<string, string> }).cmd[k]!;

describe("security — open redirect after sign-in", () => {
  it("refuses control characters that browsers silently drop (TAB / LF / CR) — the /%09/evil.com bypass", () => {
    for (const bad of ["/\t/evil.com", "/\n/evil.com", "/\r/evil.com", "/\t\\evil.com", "/he/\u0000/x", "/\u2028/evil.com", "/he\\..\\evil"]) {
      expect(safeRedirectPath(bad, "/fallback"), JSON.stringify(bad)).toBe("/fallback");
    }
  });
  it("no accepted value can ever leave the site, however it is parsed", () => {
    const candidates = ["/he/overview", "//evil.com", "/\\evil.com", "/\t/evil.com", "/ /evil.com", "/%09/evil.com", "/%2f/evil.com", "https://evil.com", "javascript:alert(1)", "/\u200b/evil.com", "/he/crm?next=//evil.com"];
    for (const c of candidates) {
      const out = safeRedirectPath(c, "/he/overview");
      expect(new URL(out, "https://app.example.com").origin, JSON.stringify(c)).toBe("https://app.example.com");
    }
  });
  it("valid internal paths are returned unchanged (query, hash, encoded Hebrew)", () => {
    for (const ok of ["/he/crm", "/he/crm?q=%D7%90%D7%91%D7%92&page=2", "/en/billing#plans", "/ar/tasks?new=1"]) expect(safeRedirectPath(ok, "/x")).toBe(ok);
    expect(safeRedirectPath("/" + "a".repeat(3000), "/x")).toBe("/x");
  });
});

describe("security — scanner probes", () => {
  it("answers the new scanner families with 404", () => {
    for (const p of ["/boaform/admin/formLogin", "/HNAP1/", "/owa/auth/logon.aspx", "/remote/login", "/vendor/phpunit/x", "/_profiler/phpinfo", "/telescope/requests", "/graphql", "/swagger-ui/index.html", "/server.pem", "/deploy.sh", "/dump.sqlite3", "/he/..%5Cwindows", "/he/%252e%252e/etc", "/he/crm%00"]) {
      expect(isProbePath(p), p).toBe(true);
    }
  });
  it("catches the NUL byte the old %00 pattern could never see (the path is decoded before the check)", () => {
    expect(isProbePath("/he/crm%00")).toBe(true);
    expect(isProbePath("/he/crm%09")).toBe(true);
  });
  it("never touches a real page or a customer's published website slug (new names are first-segment only)", () => {
    for (const p of ["/", "/he", "/he/overview", "/ar/crm", "/en/billing/checkout", "/he/docs", "/he/s/horizon", "/he/s/console", "/he/s/telescope", "/he/f/owa", "/he/book/vendor", "/he/legal/privacy", "/he/crm/%D7%90%D7%91%D7%92"]) {
      expect(isProbePath(p), p).toBe(false);
    }
  });
});

describe("smart search — normalization", () => {
  it("folds Hebrew niqqud, final letters, quotes in acronyms and maqaf", () => {
    expect(normalizeSearch("מע\"מ")).toBe("מעמ");
    expect(normalizeSearch("שָׁלוֹם")).toBe(normalizeSearch("שלום"));
    expect(normalizeSearch("לקוחות ךםןףץ")).toBe("לקוחות כמנפצ");
    expect(normalizeSearch("בית־ספר")).toBe("בית ספר");
  });
  it("folds Arabic spelling variants, tashkeel, tatweel and Arabic-Indic digits", () => {
    expect(normalizeSearch("إِعدادات")).toBe(normalizeSearch("اعدادات"));
    expect(normalizeSearch("فاتورة")).toBe(normalizeSearch("فاتوره"));
    expect(normalizeSearch("مـــهام")).toBe("مهام");
    expect(normalizeSearch("٢٠٢٦")).toBe("2026");
  });
  it("folds Latin case and accents, and never throws on odd input", () => {
    expect(normalizeSearch("  Café  CRM! ")).toBe("cafe crm");
    expect(normalizeSearch(undefined as unknown as string)).toBe("");
  });
});

describe("smart search — matching", () => {
  it("edit distance counts a swap of neighbours as one", () => {
    expect(editDistance("invoice", "invocie")).toBe(1);
    expect(editDistance("campaign", "campain")).toBe(1);
    expect(editDistance("abc", "xyz", 1)).toBeGreaterThan(1);
  });
  it("Hebrew prefixes are stripped only when a real stem remains", () => {
    expect(wordVariants("החשבוניות")).toContain("חשבוניות");
    expect(wordVariants("לקוחות")).toContain("קוחות");
    expect(wordVariants("שלום")).toContain("לום"); // harmless extra variant
    expect(wordVariants("הוא")).toEqual(["הוא"]); // too short — no stem
    expect(wordVariants("invoice")).toEqual(["invoice"]);
  });
  it("tiers: exact > starts with > word starts > contained > all words > typo", () => {
    const t = "New invoice for a customer";
    expect(scoreText("new invoice for a customer", t)).toBe(100);
    expect(scoreText("new inv", t)).toBe(90);
    expect(scoreText("invoice", t)).toBe(75);
    expect(scoreText("voice", t)).toBe(60);
    expect(scoreText("customer invoice", t)).toBe(50);
    expect(scoreText("invoce", t)).toBe(25);
    expect(scoreText("zzzz", t)).toBe(0);
  });
  it("typo tolerance never kicks in for very short words", () => {
    expect(scoreText("tsk", "task")).toBe(0);
    expect(bestScore("x", ["abc"])).toBe(0);
  });
});

describe("Ctrl+K — upgraded matching keeps every old behaviour", () => {
  const all = () => true;
  it("old contract: keyword prefix, label, permissions, too-short query", () => {
    expect(matchCommands("קמפ", (k) => k, all)[0]!.key).toBe("newCampaign");
    expect(matchCommands("quote", (k) => k, all).map((a) => a.key)).toContain("newQuote");
    expect(matchCommands("קמפ", (k) => k, () => false).map((a) => a.key)).not.toContain("newCampaign");
    expect(matchCommands("x", (k) => k, all)).toEqual([]);
    expect(matchCommands("מחשבון", (k) => k, all).map((a) => a.key)).toContain("calculators");
  });
  it("a whole phrase that starts with a keyword still matches", () => {
    expect(matchCommands("הצעת מחיר חדשה ללקוח", cmdHe, all).map((a) => a.key)).toContain("newQuote");
  });
  it("tolerates typos and Hebrew prefixes", () => {
    expect(matchCommands("invoce", (k) => k, all).map((a) => a.key)).toContain("newInvoice");
    expect(matchCommands("קמפין", cmdHe, all).map((a) => a.key)).toContain("newCampaign");
    expect(matchCommands("החשבונית", cmdHe, all).map((a) => a.key)).toContain("newInvoice");
    expect(matchCommands("מע\"מ", cmdHe, all).map((a) => a.key)).toContain("calculators");
  });
  it("recent modules win ties but never beat a clearly better match", () => {
    const base = matchCommands("הודעות", cmdHe, all).map((a) => a.key);
    expect(base[0]).toBe("inbox");
    // "inbox" typed exactly: asking for it first stays first even when another module is the most recent
    expect(matchCommands("inbox", (k) => k, all, 6, ["analytics", "inbox"])[0]!.key).toBe("inbox");
    // two equally good keyword matches: the recently opened module moves up
    const plain = matchCommands("ai", (k) => k, all).map((a) => a.key);
    const boosted = matchCommands("ai", (k) => k, all, 6, ["ai-agents"]).map((a) => a.key);
    expect(boosted[0]).toBe("aiAgents");
    expect(new Set(boosted)).toEqual(new Set(plain));
  });
  it("commandModule reads the module from an href", () => {
    expect(commandModule("/crm?new=1")).toBe("crm");
    expect(commandModule("/support/kb")).toBe("support");
    for (const a of COMMAND_ACTIONS) expect(commandModule(a.href)).toMatch(/^[a-z-]+$/);
  });
});

describe("menu — the new grouping loses nothing", () => {
  it("every module sits in exactly one group, in the intended display order", () => {
    expect(NAV_GROUPS).toEqual(["core", "ai", "growth", "ops", "system"]);
    const seen = NAV_GROUPS.flatMap((g) => itemsOfGroup(NAV_ITEMS, g).map((i) => i.key));
    expect(seen.length).toBe(NAV_ITEMS.length);
    expect(new Set(seen).size).toBe(NAV_ITEMS.length);
    expect(itemsOfGroup(NAV_ITEMS, "system").map((i) => i.key)).toEqual(["integrations", "health", "team", "billing", "calculators", "guide", "settings", "admin"]);
    expect(itemsOfGroup(NAV_ITEMS, "ops").map((i) => i.key)).toEqual(["appointments", "analytics", "support", "finance"]);
  });
  it("sections stay as they were (other code and tests rely on them) and the permissions are untouched", () => {
    for (const k of ["integrations", "health", "team", "billing", "calculators", "guide", "settings", "admin"]) expect(NAV_ITEMS.find((i) => i.key === k)!.section).toBe("ops");
    expect(NAV_ITEMS.find((i) => i.key === "health")).toMatchObject({ permission: "settings.manage" });
    expect(NAV_ITEMS.find((i) => i.key === "admin")).toMatchObject({ platformOnly: true });
  });
  it("the finder knows every module and finds them by everyday words in three languages", () => {
    expect(Object.keys(NAV_SEARCH_TERMS).sort()).toEqual(NAV_ITEMS.map((i) => i.key).sort());
    const label = (k: string) => (he as unknown as { nav: Record<string, string> }).nav[k] ?? k;
    expect(moduleMatches("לידים", label("crm"), "crm")).toBe(true);
    expect(moduleMatches("invoice", "x", "finance")).toBe(true);
    expect(moduleMatches("تقارير", "x", "analytics")).toBe(true);
    expect(moduleMatches("הגדרת", label("settings"), "settings")).toBe(true);
    expect(moduleMatches("qqqqqq", label("crm"), "crm")).toBe(false);
  });
  it("the new heading exists in every language", () => {
    for (const d of [he, en, ar] as unknown as { nav: Record<string, string> }[]) expect(d.nav.sectionSystem?.trim()).toBeTruthy();
  });
  it("the shell folds groups with an animated, inert wrapper and keeps the contract older tests rely on", () => {
    const s = read("components/layout/app-shell.tsx");
    expect(s).toContain('className="nav-fold"');
    expect(s).toContain("inert={!open}");
    expect(s).toContain("moduleMatches(filter");
    expect(s).toContain("aria-expanded={open}");
    const css = read("app/globals.css");
    const block = css.slice(css.indexOf("menu motion upgrade (additive)"));
    expect(block).toContain("prefers-reduced-motion: no-preference");
    expect(block).not.toMatch(/\btranslate:/);
  });
});
