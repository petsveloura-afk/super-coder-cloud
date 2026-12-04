/**
 * Wave 64 — the free video studio's allowance (pure, unit-tested).
 * Every business gets a few FREE professional videos each month (no credits); the platform admin has no limit; beyond the allowance
 * the person can still choose to make a video with credits (the AI video engine) — a choice, never a forced charge.
 */
export const FREE_VIDEO_DEFAULT_PER_MONTH = 5;

/** allowance from the environment (FREE_VIDEO_PER_MONTH): a number ≥ 0, "unlimited" / "off-limit" → no limit; anything else → the default */
export function freeVideoAllowance(env: Record<string, string | undefined>): number {
  const raw = String(env.FREE_VIDEO_PER_MONTH ?? "").trim().toLowerCase();
  if (raw === "unlimited" || raw === "infinite" || raw === "-1") return Number.POSITIVE_INFINITY;
  const n = Number(raw);
  return raw !== "" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : FREE_VIDEO_DEFAULT_PER_MONTH;
}

/** the first instant of the current month (UTC) — the usage window */
export function monthStartIso(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

export interface FreeQuota {
  unlimited: boolean;
  allowance: number | null;
  used: number;
  left: number | null;
  allowed: boolean;
}

export function freeQuota(input: { used: number; allowance: number; admin?: boolean }): FreeQuota {
  const used = Math.max(0, Math.floor(input.used || 0));
  if (input.admin || !Number.isFinite(input.allowance)) return { unlimited: true, allowance: null, used, left: null, allowed: true };
  const left = Math.max(0, input.allowance - used);
  return { unlimited: false, allowance: input.allowance, used, left, allowed: left > 0 };
}
