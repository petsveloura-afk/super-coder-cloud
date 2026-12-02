/**
 * Public runtime configuration. Only NEXT_PUBLIC_* values live here; server
 * secrets are read in lib/supabase/admin.ts and integration adapters only.
 */
export const publicEnv = {
  appUrl: process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000",
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
  supabaseAnonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
  googleAuthEnabled: process.env.NEXT_PUBLIC_GOOGLE_AUTH_ENABLED === "true",
};

export function isSupabaseConfigured(): boolean {
  return Boolean(publicEnv.supabaseUrl && publicEnv.supabaseAnonKey);
}

export function missingPublicEnv(): string[] {
  const missing: string[] = [];
  if (!publicEnv.supabaseUrl) missing.push("NEXT_PUBLIC_SUPABASE_URL");
  if (!publicEnv.supabaseAnonKey) missing.push("NEXT_PUBLIC_SUPABASE_ANON_KEY");
  if (!process.env.NEXT_PUBLIC_APP_URL) missing.push("NEXT_PUBLIC_APP_URL");
  return missing;
}

/**
 * Only allow same-origin relative redirects ("/x"), never "//evil" or absolute URLs.
 *
 * Hardened (security upgrade): browsers and the WHATWG URL parser silently drop TAB / LF / CR from inside a URL, so
 * "/<TAB>/evil.com" (from ?next=/%09/evil.com) used to pass the old prefix check and then resolve to "//evil.com" —
 * an open redirect after sign-in. Control characters and backslashes are now refused anywhere in the value, and the
 * result must resolve to the same origin when parsed the way a browser parses it. Valid paths are returned unchanged.
 */
export function safeRedirectPath(value: string | null | undefined, fallback: string): string {
  if (!value || value.length > 2048) return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return fallback;
  // control characters (incl. TAB / LF / CR / NUL / DEL / C1), line separators and backslashes never belong in an internal path
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029\\]/.test(value)) return fallback;
  try {
    const probe = new URL(value, "http://same-origin.invalid");
    if (probe.origin !== "http://same-origin.invalid") return fallback;
  } catch {
    return fallback;
  }
  return value;
}

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/i;

/**
 * Base URL for building redirects. Behind Railway's proxy, `request.url` can be the
 * container's internal address (http://localhost:8080), which sends users to a dead link.
 * If the request looks internal, fall back to the public NEXT_PUBLIC_APP_URL; otherwise keep
 * the request's own origin (so custom domains keep working).
 */
export function publicBase(request: { url: string }): string {
  try {
    if (!LOCAL_HOST.test(new URL(request.url).hostname)) return request.url;
  } catch {
    /* fall through */
  }
  const app = process.env.NEXT_PUBLIC_APP_URL;
  try {
    if (app && !LOCAL_HOST.test(new URL(app).hostname)) return app;
  } catch {
    /* fall through */
  }
  return request.url;
}
