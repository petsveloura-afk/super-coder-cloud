/**
 * Round 4 — the agent never sends a clumsy "please wait" and always knows whether a person already answered
 * (pure helpers, unit-tested; no I/O).
 *
 * Two rules:
 *  1. A holding message goes out only when it really helps the customer: no person has answered since the
 *     customer's last message, the customer asked something (not just "thanks" / 👍), and no holding message
 *     was sent in the last 15 minutes.
 *  2. "A person answered" is decided from the stored outgoing messages themselves — a team member in the app
 *     (sent_by), the owner on his phone (meta.owner), or any outgoing message that is clearly not the agent
 *     and not an automatic one (an echo from Meta Business Suite / the phone that arrived without a marker).
 */

export interface OutRow {
  direction: string;
  status?: string | null;
  sent_by?: string | null;
  ai_agent_id?: string | null;
  created_at?: string | null;
  meta?: Record<string, unknown> | null;
}

/** meta keys that mark an outgoing message as automatic (never a person writing) */
const AUTOMATIC_META = ["fallback", "escalation", "system", "followup", "flow", "template", "schedule_id", "campaign", "broadcast", "sequence", "automation", "voice", "subscription", "order", "receipt_url", "credit_pack"];

/** true when this outgoing message was written by a person (not the agent, not an automatic message) */
export function isHumanOutbound(m: OutRow): boolean {
  if (m.direction !== "out") return false;
  if (m.status === "failed") return false;
  const meta = (m.meta ?? {}) as Record<string, unknown>;
  // an automatic greeting / away message sent from the owner's phone is shown in the chat but is not a person answering
  if (meta.owner === true && typeof meta.auto === "string" && meta.auto) return false;
  if (m.sent_by) return true;
  if (meta.owner === true) return true;
  if (m.ai_agent_id) return false;
  for (const k of AUTOMATIC_META) {
    const v = meta[k];
    if (v !== undefined && v !== null && v !== false && v !== "") return false;
  }
  // no agent, no automatic marker, no team member recorded: it came from outside our own sending (a person on another device)
  return meta.echo === true || meta.device !== undefined || meta.external === true;
}

/**
 * rows: the conversation's latest messages, NEWEST FIRST. A person answered when a human outgoing message is newer than the
 * customer's latest incoming message (or there is no incoming message at all but a person wrote).
 */
export function humanAnsweredSinceLastCustomer(rowsNewestFirst: OutRow[]): boolean {
  for (const m of rowsNewestFirst) {
    if (m.direction === "in") return false;
    if (isHumanOutbound(m)) return true;
  }
  return false;
}

const ACK_WORDS = new Set([
  "תודה", "תודה רבה", "תודה לך", "אוקיי", "אוקי", "אוק", "אישור", "סבבה", "מעולה", "יופי", "טוב", "בסדר", "הבנתי", "קיבלתי", "נהדר", "אחלה", "ברור", "שלום", "היי", "הי", "בוקר טוב", "ערב טוב", "ביי", "להתראות", "יום טוב",
  "thanks", "thank you", "thx", "ok", "okay", "k", "great", "perfect", "got it", "cool", "nice", "sure", "alright", "hi", "hello", "hey", "bye", "good morning", "good evening",
  "شكرا", "شكراً", "تمام", "حسنا", "حسناً", "اوكي", "أوكي", "ممتاز", "مرحبا", "اهلا", "أهلاً",
]);

/** "thanks", "ok", 👍, a lone greeting — nothing to wait for, so no holding message */
export function isAcknowledgmentOnly(text: string | null | undefined): boolean {
  const t = String(text ?? "")
    .toLowerCase()
    .replace(/[.!?,;:״"'׳()\-–—]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return true;
  if (!/[\p{L}\p{N}]/u.test(t)) return true; // emoji / punctuation only
  if (t.length > 30) return false;
  const stripped = t.replace(/[\p{Extended_Pictographic}\u200d\ufe0f]+/gu, "").replace(/\s+/g, " ").trim();
  return ACK_WORDS.has(stripped);
}

export interface HoldInput {
  /** a person from the team / the owner already answered after the customer's last message */
  humanAnswered: boolean;
  /** conversations.ai_mode right now */
  aiMode: string | null | undefined;
  /** a holding message was already sent in the last 15 minutes */
  recentHold: boolean;
  /** the customer's latest message */
  customerText: string | null | undefined;
}

export type HoldVerdict = { send: true } | { send: false; reason: "human_answered" | "human_mode" | "recent_hold" | "acknowledgment" };

export function holdDecision(i: HoldInput): HoldVerdict {
  if (i.humanAnswered) return { send: false, reason: "human_answered" };
  if (i.aiMode && i.aiMode !== "auto") return { send: false, reason: "human_mode" };
  if (i.recentHold) return { send: false, reason: "recent_hold" };
  if (isAcknowledgmentOnly(i.customerText)) return { send: false, reason: "acknowledgment" };
  return { send: true };
}

/** the one holding line the customer may see — calm, specific about what happens next, no promise of a time we cannot keep */
export function holdMessage(locale: string): string {
  if (locale === "en") return "Got it, thank you for reaching out 🙏 I'll come back to you here shortly with a proper answer.";
  if (locale === "ar") return "تم الاستلام، شكراً لتواصلك 🙏 سأعود إليك هنا بإجابة واضحة خلال وقت قصير.";
  return "קיבלתי את ההודעה, תודה שפנית 🙏 אחזור אליך כאן בהקדם עם תשובה מסודרת.";
}
