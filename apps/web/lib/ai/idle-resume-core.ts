/**
 * Idle resume — the agent answers a customer who writes again after a long quiet time (pure, unit-tested; no I/O).
 *
 * Why: since "the agent stays out until a person presses return to agent" (resume_after_minutes = 0 by default), ONE message
 * typed by the owner on his phone — or one hand-over — left that customer without any answer FOREVER: a customer who wrote again
 * the next day, or a week later, "suddenly", met silence. A person who answered long ago is no longer in that chat.
 *
 * Rule: when the conversation is with a person (ai_mode = human), nobody from the business wrote for `idleHours` (default 12)
 * and the customer now writes again, the agent takes the conversation back. It never does so while the person is active
 * (the "resume after" setting still works as before), and never after a legal threat / threat of harm, a forbidden phrase,
 * an angry customer, or when the AI credits ran out.
 * Control: agent profile `idle_resume_hours` (0 = never) → env AI_IDLE_RESUME_HOURS → default 12.
 */

export const DEFAULT_IDLE_RESUME_HOURS = 12;

export interface IdleResumeInput {
  /** conversations.ai_note — why the conversation is with a person */
  note: string | null | undefined;
  /** conversations.owner_takeover_at */
  ownerTakeoverAt?: string | null;
  /** conversations.handoff_at */
  handoffAt?: string | null;
  /** conversations.last_human_at (a person's latest message in this conversation) */
  lastHumanAt?: string | null;
  /** agent profile idle_resume_hours (undefined / null = not chosen) */
  profileHours?: number | null;
  /** env AI_IDLE_RESUME_HOURS */
  envHours?: string | number | null;
  now: number;
}

/** Hours of silence before the agent returns; 0 = never. */
export function idleResumeHours(profileHours: number | null | undefined, envHours: string | number | null | undefined): number {
  const pick = (v: unknown): number | null => {
    if (v === undefined || v === null || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(24 * 60, n)) : null;
  };
  return pick(profileHours) ?? pick(envHours) ?? DEFAULT_IDLE_RESUME_HOURS;
}

/** Pause reasons that must stay with a person however long it has been quiet. */
export function idleResumeBlockedNote(note: string | null | undefined): boolean {
  const n = (note ?? "").trim();
  if (!n) return false;
  // manual_pause = a team member pressed "pause agent" on purpose: only "return to agent" ends it
  return /^critical/i.test(n) || /banned/i.test(n) || /limit|demo|credit|quota/i.test(n) || n === "angry_customer" || n === "manual_pause";
}

/**
 * A customer line that only closes the conversation ("תודה", "אוקיי", "thanks", "👍"…). After a long quiet time it must not bring the
 * agent back: the conversation ended, nobody asked anything. A real question in the same line ("תודה, ומה השעות?") is NOT a closing line.
 */
export function isClosingAck(text: string | null | undefined): boolean {
  const t = (text ?? "").toLowerCase().replace(/[\s.,!?:;"'()\-_~*]+/g, " ").trim();
  if (!t) return false;
  if (t.length > 40 || /[?؟]/.test(text ?? "")) return false;
  const withoutEmoji = t.replace(/[\p{Extended_Pictographic}\u200d\ufe0f]/gu, "").trim();
  if (!withoutEmoji) return true;
  const word = "(?:תודה|תודה רבה|תודה רבה רבה|תנקס|תודות|אוקיי|אוקי|אוק|סבבה|בסדר|בסדר גמור|מעולה|מצוין|יופי|אחלה|סגור|מובן|הבנתי|קיבלתי|שמעתי|נהדר|טוב|טוב תודה|ביי|להתראות|לילה טוב|יום טוב|שבוע טוב|שבת שלום|ok|okay|k|thanks|thank you|thx|ty|great|perfect|cool|got it|bye|good night|شكرا|شكراً|تمام|اوكي|أوكي|حاضر|مع السلامة)";
  return new RegExp(`^(?:${word})(?: (?:${word}))*$`, "u").test(withoutEmoji);
}

/** The latest time a person from the business was active in this conversation (ms), or null when unknown. */
export function lastPersonActivityMs(i: Pick<IdleResumeInput, "ownerTakeoverAt" | "handoffAt" | "lastHumanAt">): number | null {
  const times = [i.ownerTakeoverAt, i.handoffAt, i.lastHumanAt].map((t) => (t ? Date.parse(t) : NaN)).filter((n) => Number.isFinite(n));
  return times.length ? Math.max(...times) : null;
}

/** true when the agent should take the conversation back because the person has been silent long enough. */
export function shouldResumeAfterIdle(i: IdleResumeInput): boolean {
  const hours = idleResumeHours(i.profileHours, i.envHours);
  if (hours <= 0) return false;
  if (idleResumeBlockedNote(i.note)) return false;
  const last = lastPersonActivityMs(i);
  // no record of when a person was last active: we cannot tell "long ago" from "a moment ago" (a pause pressed by hand leaves no
  // trace) → the agent stays out; "return to agent" and the "resume after N minutes" setting still work
  if (last === null) return false;
  return i.now - last >= hours * 3_600_000;
}
