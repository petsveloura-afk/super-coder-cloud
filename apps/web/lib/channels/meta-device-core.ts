/**
 * Facebook "Login for Devices" (pure, unit-tested) — connect a Facebook profile + its Pages by a link or a QR
 * instead of a popup: the screen shows a short code and a QR; the business scans it with the phone that is
 * already signed in to Facebook, approves, and this screen continues by itself. It is an ADDITIONAL way next to
 * the one-click popup, the full-page flow and the business's own Meta app — none of those change.
 *
 * Meta's official flow:
 *   POST /device/login        {access_token: APP_ID|CLIENT_TOKEN, scope}  → {code, user_code, verification_uri, expires_in, interval}
 *   POST /device/login_status {access_token: APP_ID|CLIENT_TOKEN, code}   → {access_token} once approved, else an error:
 *        1349174 pending · 1349172 too fast · 1349152 expired · 1349173 declined
 * One-time platform setting: Meta app → Facebook Login → Settings → "Login from Devices" ON, and a Client token
 * (App settings → Advanced) in META_CLIENT_TOKEN.
 */

/** What the business grants — the same Pages + Instagram permissions as the popup configuration, plus the profile. */
export const DEVICE_SCOPES = [
  "public_profile",
  "pages_show_list",
  "pages_messaging",
  "pages_manage_metadata",
  "pages_read_engagement",
  "pages_manage_engagement",
  "pages_manage_posts",
  "business_management",
  "instagram_basic",
  "instagram_manage_messages",
  "instagram_manage_comments",
  "instagram_content_publish",
] as const;

export interface DeviceStart {
  /** the secret device code the server polls with (never shown) */
  code: string;
  /** the short code the person types / sees, e.g. "ABCD1234" */
  userCode: string;
  verificationUri: string;
  /** seconds between polls */
  interval: number;
  /** seconds until the code stops working */
  expiresIn: number;
}

const FB_HOST = /^(?:www\.|m\.)?facebook\.com$/i;

/** Only facebook.com over https is ever shown / linked (a poisoned response can't send people elsewhere). */
export function safeVerificationUri(uri: unknown): string | null {
  if (typeof uri !== "string") return null;
  try {
    const u = new URL(uri);
    return u.protocol === "https:" && FB_HOST.test(u.hostname) && !u.username && !u.password ? `https://www.facebook.com${u.pathname}` : null;
  } catch {
    return null;
  }
}

export const clampInterval = (n: unknown): number => {
  const v = Number(n);
  return Number.isFinite(v) ? Math.min(15, Math.max(3, Math.round(v))) : 5;
};

export function parseDeviceStart(data: unknown): DeviceStart | null {
  const d = (data ?? {}) as Record<string, unknown>;
  const uri = safeVerificationUri(d.verification_uri);
  const code = typeof d.code === "string" ? d.code : "";
  const userCode = typeof d.user_code === "string" ? d.user_code.trim() : "";
  if (!uri || !/^[A-Za-z0-9_-]{8,200}$/.test(code) || !/^[A-Za-z0-9-]{3,16}$/.test(userCode)) return null;
  const exp = Number(d.expires_in);
  return { code, userCode, verificationUri: uri, interval: clampInterval(d.interval), expiresIn: Number.isFinite(exp) ? Math.min(1800, Math.max(60, Math.round(exp))) : 420 };
}

/** What the QR encodes: the Facebook device page with the code already filled in. */
export function deviceQrTarget(start: Pick<DeviceStart, "userCode" | "verificationUri">): string {
  const base = safeVerificationUri(start.verificationUri) ?? "https://www.facebook.com/device";
  return `${base}?user_code=${encodeURIComponent(start.userCode)}`;
}

export type DevicePoll =
  | { state: "approved"; token: string }
  | { state: "pending" }
  | { state: "slow" }
  | { state: "expired" }
  | { state: "declined" }
  | { state: "error"; detail: string };

/** Classifies one /device/login_status answer. */
export function classifyDevicePoll(data: unknown): DevicePoll {
  const d = (data ?? {}) as { access_token?: unknown; error?: { code?: number; error_subcode?: number; message?: string } };
  if (typeof d.access_token === "string" && d.access_token.length >= 10) return { state: "approved", token: d.access_token };
  const sub = Number(d.error?.error_subcode);
  if (sub === 1349174) return { state: "pending" };
  if (sub === 1349172) return { state: "slow" };
  if (sub === 1349152) return { state: "expired" };
  if (sub === 1349173) return { state: "declined" };
  return { state: "error", detail: String(d.error?.message ?? "device_login_failed").slice(0, 300) };
}

/** `APP_ID|CLIENT_TOKEN` — the only credential the device endpoints accept. */
export function deviceAppToken(appId: string | undefined, clientToken: string | undefined): string | null {
  return /^\d{5,30}$/.test(appId ?? "") && /^[a-f0-9]{20,64}$/i.test(clientToken ?? "") ? `${appId}|${clientToken}` : null;
}

/** "ABCD1234" → "ABCD-1234" for reading aloud / typing. */
export function prettyUserCode(code: string): string {
  const c = code.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
}
