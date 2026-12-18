import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { publicEnv } from "@/lib/env";

/**
 * Refreshes the Supabase auth session inside proxy.ts and returns the user.
 * Uses getClaims(): with asymmetric JWT signing keys (default for new Supabase
 * projects) the token signature is verified locally against the cached JWKS —
 * no Auth round-trip per request. With a symmetric secret it falls back to a
 * server check (same as getUser). Expired tokens are refreshed first.
 */
export async function updateSession(request: NextRequest, response: NextResponse) {
  let res = response;
  const supabase = createServerClient(publicEnv.supabaseUrl, publicEnv.supabaseAnonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        const headers = new Headers(res.headers);
        res = NextResponse.next({ request, headers });
        for (const { name, value, options } of cookiesToSet) res.cookies.set(name, value, options);
      },
    },
  });
  // The user is verified below by getClaims() (signature check). The two-step-sign-in level read after it goes through getSession()
  // inside the library, and the library then prints "Using the user object as returned from supabase.auth.getSession() ... could be
  // insecure" on EVERY request (about 18,000 error lines a week in the service log). Nothing here trusts that object for access,
  // so the warning is switched off for this client only.
  (supabase.auth as unknown as { suppressGetSessionWarning?: boolean }).suppressGetSessionWarning = true;
  const { data } = await supabase.auth.getClaims();
  const sub = data?.claims?.sub;
  const user = typeof sub === "string" && sub ? { id: sub } : null;
  // spec I1: a user who turned on two-step sign-in must enter the code before the app opens (local check, no network)
  let needsMfa = false;
  if (user) {
    try {
      const { data: a } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      needsMfa = a?.nextLevel === "aal2" && a.currentLevel !== "aal2";
    } catch {
      needsMfa = false;
    }
  }
  return { response: res, user, needsMfa };
}
