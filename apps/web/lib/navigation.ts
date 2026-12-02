import type { Permission } from "@scc/shared/permissions";
import type { TKey } from "@/lib/i18n/translate";
import { bestScore } from "@/lib/search-core";

export type NavSection = "core" | "growth" | "ops";

export interface NavItem {
  key: string;
  label: TKey;
  section: NavSection;
  /** null → implemented and live. A number → scheduled build phase (shown honestly as not implemented). */
  phase: number | null;
  permission?: Permission;
  /** Only shown to platform administrators (not an org permission). */
  platformOnly?: boolean;
  /** Only shown when this feature flag is on for the business (new features stay invisible until enabled). */
  flag?: string;
  /**
   * display grouping inside the menu (the section itself is unchanged): "ai" items are shown together under "AI & agents",
   * "system" items (connections, health, team, billing, tools, settings) under "System & settings" — so the operations list
   * stays short and everything that runs the account itself sits in one predictable place.
   */
  group?: NavDisplayGroup;
}

export type NavDisplayGroup = "ai" | "system";

/** the menu groups in display order: a group key is a section, or a display group ("ai" between core and growth, "system" last) */
export type NavGroupKey = NavSection | NavDisplayGroup;
export const NAV_GROUPS: NavGroupKey[] = ["core", "ai", "growth", "ops", "system"];
/** the items of one menu group (display-group items leave their section's list and form their own group) */
export function itemsOfGroup<T extends { section: NavSection; group?: NavDisplayGroup }>(items: T[], g: NavGroupKey): T[] {
  return g === "ai" || g === "system" ? items.filter((i) => i.group === g) : items.filter((i) => i.section === g && !i.group);
}

export const NAV_ITEMS: NavItem[] = [
  { key: "overview", label: "nav.overview", section: "core", phase: null, permission: "analytics.read" },
  { key: "crm", label: "nav.crm", section: "core", phase: null, permission: "contacts.read" },
  { key: "companies", label: "nav.companies", section: "core", phase: null, permission: "companies.read" },
  { key: "pipelines", label: "nav.pipelines", section: "core", phase: null, permission: "deals.read" },
  { key: "tasks", label: "nav.tasks", section: "core", phase: null, permission: "tasks.read" },
  { key: "inbox", label: "nav.inbox", section: "core", phase: null, permission: "inbox.read" },
  { key: "automations", label: "nav.automations", section: "growth", phase: null, permission: "automations.manage" },
  { key: "ai-agents", label: "nav.aiAgents", section: "growth", phase: null, permission: "ai.use", group: "ai" },
  // wave 19: the AI team (marketing, sales manager, daily brief, collections) + social (comments, posts, reviews)
  { key: "agents", label: "nav.agents", section: "growth", phase: null, permission: "ai.use", group: "ai" },
  // wave 54: the AI Operator — say what should happen, approve, done
  { key: "operator", label: "nav.operator", section: "growth", phase: null, permission: "ai.use", group: "ai" },
  // the digital team (behind the feature flag team_v1)
  { key: "ai-team", label: "nav.aiTeam", section: "growth", phase: null, permission: "ai.use", flag: "team_v1", group: "ai" },
  // wave 57: the phone agent in one place (number, voice, transfer, test call, calls)
  { key: "phone", label: "nav.phone", section: "growth", phase: null, permission: "ai.use", group: "ai" },
  { key: "social", label: "nav.social", section: "growth", phase: null, permission: "inbox.read" },
  { key: "campaigns", label: "nav.campaigns", section: "growth", phase: null, permission: "campaigns.manage" },
  { key: "websites", label: "nav.websites", section: "growth", phase: null, permission: "websites.manage" },
  { key: "forms", label: "nav.forms", section: "growth", phase: null, permission: "forms.manage" },
  { key: "appointments", label: "nav.appointments", section: "ops", phase: null, permission: "appointments.read" },
  { key: "analytics", label: "nav.analytics", section: "ops", phase: null, permission: "analytics.read" },
  { key: "support", label: "nav.support", section: "ops", phase: null, permission: "tickets.read" },
  { key: "finance", label: "nav.finance", section: "ops", phase: null, permission: "finance.read" },
  { key: "integrations", label: "nav.integrations", section: "ops", phase: null, permission: "integrations.manage", group: "system" },
  // upgrade spec A1: Mission Control — what is connected, what failed, what needs action
  { key: "health", label: "nav.health", section: "ops", phase: null, permission: "settings.manage", group: "system" },
  { key: "team", label: "nav.team", section: "ops", phase: null, permission: "members.read", group: "system" },
  { key: "billing", label: "nav.billing", section: "ops", phase: null, permission: "billing.read", group: "system" },
  // wave 23: the user guide (29 steps with marked screenshots and search) — every member
  // wave 24: business calculators (VAT, margin, loan, break-even, ROI…) — every member
  { key: "calculators", label: "nav.calculators", section: "ops", phase: null, group: "system" },
  { key: "guide", label: "nav.guide", section: "ops", phase: null, group: "system" },
  { key: "settings", label: "nav.settings", section: "ops", phase: null, group: "system" },
  { key: "admin", label: "nav.admin", section: "ops", phase: null, platformOnly: true, group: "system" },
];

/** wave 20: the bottom tab bar — what a business owner opens most on the phone (team + settings live in "More") */
export const MOBILE_PRIMARY = ["overview", "inbox", "crm", "ai-agents"] as const;
/** previous set, kept for reference */
export const MOBILE_PRIMARY_V1 = ["overview", "crm", "team", "settings"] as const;

export function findNavItem(key: string) {
  return NAV_ITEMS.find((i) => i.key === key);
}

/**
 * Upgrade: what people actually type when they look for a module (he / en / ar). The phone menu's finder matches these
 * as well as the visible name, so "לידים", "invoice" or "تقارير" find CRM, Finance and Analytics.
 */
export const NAV_SEARCH_TERMS: Record<string, string[]> = {
  overview: ["סקירה", "דשבורד", "לוח בקרה", "בית", "dashboard", "home", "لوحة"],
  crm: ["לקוחות", "לידים", "אנשי קשר", "contacts", "leads", "customers", "عملاء"],
  companies: ["חברות", "ארגונים", "companies", "accounts", "شركات"],
  pipelines: ["עסקאות", "מכירות", "צנרת", "deals", "sales", "pipeline", "صفقات"],
  tasks: ["משימות", "תזכורות", "todo", "tasks", "مهام"],
  inbox: ["הודעות", "שיחות", "וואטסאפ", "מייל", "chat", "messages", "whatsapp", "email", "رسائل"],
  automations: ["אוטומציות", "תהליכים", "workflow", "automation", "أتمتة"],
  "ai-agents": ["סוכן", "בוט", "צאט", "agent", "bot", "chatbot", "وكيل"],
  agents: ["שיווק", "סוכנים", "marketing", "agents"],
  operator: ["אופרטור", "עוזר", "operator", "assistant"],
  "ai-team": ["צוות דיגיטלי", "digital team"],
  phone: ["טלפון", "מרכזיה", "קולי", "call", "voice", "phone", "هاتف"],
  social: ["רשתות", "פייסבוק", "אינסטגרם", "תגובות", "ביקורות", "social", "facebook", "instagram", "reviews"],
  campaigns: ["קמפיינים", "דיוור", "תפוצה", "sms", "campaign", "broadcast"],
  websites: ["אתר", "אתרים", "דף נחיתה", "site", "website", "landing", "موقع"],
  forms: ["טפסים", "שאלון", "form", "survey", "نموذج"],
  appointments: ["פגישות", "יומן", "תורים", "calendar", "booking", "موعد"],
  analytics: ["דוחות", "נתונים", "סטטיסטיקה", "reports", "analytics", "roi", "تقارير"],
  support: ["תמיכה", "פניות", "קריאות שירות", "ticket", "help desk", "دعم"],
  finance: ["כספים", "חשבוניות", "הצעות מחיר", "הכנסות", "invoice", "quote", "payment", "فواتير"],
  integrations: ["חיבורים", "אינטגרציות", "api", "פיקסל", "webhook", "shopify", "integration"],
  health: ["בריאות", "תקלות", "סטטוס", "מצב", "status", "errors", "monitor"],
  team: ["צוות", "משתמשים", "הרשאות", "users", "roles", "permissions", "فريق"],
  billing: ["מנוי", "חבילה", "תשלום", "קרדיטים", "plan", "subscription", "credits", "اشتراك"],
  calculators: ["מחשבון", "מעמ", "רווח", "הלוואה", "calculator", "vat", "margin"],
  guide: ["מדריך", "עזרה", "הדרכה", "guide", "help", "tutorial", "دليل"],
  settings: ["הגדרות", "פרופיל", "settings", "profile", "إعدادات"],
  admin: ["ניהול", "מנהל", "admin", "platform"],
};

/** does a typed query find this module? (visible name, key, or any everyday synonym — language-aware, typo-tolerant) */
export function moduleMatches(query: string, label: string, key: string): boolean {
  return bestScore(query, [label, key, ...(NAV_SEARCH_TERMS[key] ?? [])]) > 0;
}
