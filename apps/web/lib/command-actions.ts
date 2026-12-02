/**
 * Wave 17 — Ctrl+K quick actions (pure, unit-tested): typing in the global search shows
 * matching actions ("new quote", "inbox", "campaign"…) above the contact search.
 * Labels are i18n keys (cmd.<key>); keywords cover he / en / ar typing.
 */
import { normalizeSearch, scoreText } from "@/lib/search-core";

export interface CommandAction {
  key: string;
  href: string;
  perm?: string;
  keywords: string[];
}

export const COMMAND_ACTIONS: CommandAction[] = [
  { key: "newContact", href: "/crm?new=1", perm: "contacts.write", keywords: ["ליד", "לקוח", "איש קשר", "contact", "lead", "عميل", "جهة"] },
  { key: "newTask", href: "/tasks?new=1", perm: "tasks.write", keywords: ["משימה", "תזכורת", "task", "todo", "مهمة"] },
  { key: "newQuote", href: "/finance/new?kind=quote", perm: "finance.write", keywords: ["הצעת מחיר", "הצעה", "quote", "عرض سعر"] },
  { key: "newInvoice", href: "/finance/new?kind=invoice", perm: "finance.write", keywords: ["חשבונית", "invoice", "فاتورة"] },
  { key: "newCampaign", href: "/campaigns/new", perm: "campaigns.manage", keywords: ["קמפיין", "דיוור", "תפוצה", "campaign", "broadcast", "حملة"] },
  { key: "newAutomation", href: "/automations/new", perm: "automations.manage", keywords: ["אוטומציה", "automation", "workflow", "أتمتة"] },
  { key: "newForm", href: "/forms/new", perm: "forms.manage", keywords: ["טופס", "form", "نموذج"] },
  { key: "newSite", href: "/websites/new", perm: "websites.manage", keywords: ["אתר", "דף נחיתה", "website", "landing", "موقع"] },
  { key: "inbox", href: "/inbox", perm: "inbox.read", keywords: ["הודעות", "שיחות", "וואטסאפ", "inbox", "messages", "whatsapp", "رسائل"] },
  { key: "appointments", href: "/appointments", keywords: ["פגישה", "יומן", "תור", "meeting", "calendar", "موعد"] },
  { key: "pipelines", href: "/pipelines", keywords: ["עסקאות", "צנרת", "deals", "pipeline", "صفقات"] },
  { key: "analytics", href: "/analytics", keywords: ["דוחות", "נתונים", "roi", "reports", "analytics", "تقارير"] },
  { key: "aiAgents", href: "/ai-agents", keywords: ["סוכן", "בוט", "ai", "agent", "bot", "وكيل"] },
  { key: "support", href: "/support", keywords: ["פנייה", "תמיכה", "ticket", "support", "دعم"] },
  { key: "kb", href: "/support/kb", keywords: ["מאגר ידע", "שאלות", "kb", "knowledge", "faq", "معرفة"] },
  { key: "integrations", href: "/integrations", perm: "integrations.manage", keywords: ["חיבור", "אינטגרציה", "פיקסל", "integration", "pixel", "تكامل"] },
  { key: "settings", href: "/settings", keywords: ["הגדרות", "settings", "إعدادات"] },
  { key: "health", href: "/health", perm: "settings.manage", keywords: ["מצב", "תקלות", "בריאות", "בדיקה", "health", "status", "errors", "حالة"] },
  { key: "calculators", href: "/calculators", keywords: ["מחשבון", "מעמ", "מע\"מ", "רווח", "הלוואה", "calculator", "vat", "margin", "حاسبة"] },
  { key: "billing", href: "/billing", keywords: ["מנוי", "חבילה", "תשלום", "billing", "plan", "اشتراك"] },
];

/** the module a command opens (first path segment: "/crm?new=1" → "crm") — used to favour what was opened recently */
export function commandModule(href: string): string {
  return href.replace(/^\//, "").split(/[/?#]/)[0] ?? "";
}

/**
 * Actions matching the typed text (label or keyword), best first, max `limit`.
 * Upgrade: language-aware matching (Hebrew niqqud / final letters / prefixes, Arabic spelling variants, small typos — see
 * search-core), a whole typed phrase that starts with a keyword still matches ("הצעת מחיר חדשה"), and — only as a tie-break
 * inside the same quality tier — modules the person opened recently (`recent`, newest first) come first.
 */
export function matchCommands(q: string, label: (key: string) => string, can: (perm: string) => boolean, limit = 6, recent: readonly string[] = []): CommandAction[] {
  const n = normalizeSearch(q);
  if (n.length < 2) return [];
  const scored: { a: CommandAction; s: number }[] = [];
  for (const a of COMMAND_ACTIONS) {
    if (a.perm && !can(a.perm)) continue;
    const byLabel = scoreText(q, label(a.key));
    let byKeyword = 0;
    for (const k of a.keywords) {
      const nk = normalizeSearch(k);
      let sc = scoreText(q, k);
      // the person typed more than the keyword ("הצעת מחיר חדשה"): still a hit on that keyword
      if (!sc && nk.length >= 2 && n.startsWith(nk)) sc = 70;
      if (sc > byKeyword) byKeyword = sc;
    }
    // a hit on the visible label beats the same quality of hit on a hidden keyword
    let s = Math.max(byLabel, byKeyword > 0 ? byKeyword - 3 : 0);
    if (!s) continue;
    const at = recent.indexOf(commandModule(a.href));
    if (at >= 0) s += Math.max(0, 4 - at);
    scored.push({ a, s });
  }
  return scored.sort((x, y) => y.s - x.s).slice(0, limit).map((x) => x.a);
}
