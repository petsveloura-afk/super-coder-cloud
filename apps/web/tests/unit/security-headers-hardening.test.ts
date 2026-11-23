import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

type Rule = { source: string; headers: { key: string; value: string }[] };

async function rules(): Promise<Rule[]> {
  return (await nextConfig.headers!()) as Rule[];
}
const header = (r: Rule, key: string) => r.headers.find((h) => h.key === key)?.value ?? "";

describe("security headers hardening (additive)", () => {
  it("every page keeps the baseline headers", async () => {
    const all = (await rules()).find((r) => r.source === "/:path*")!;
    for (const k of ["Content-Security-Policy", "X-Frame-Options", "X-Content-Type-Options", "Strict-Transport-Security", "Referrer-Policy", "Cross-Origin-Opener-Policy"]) {
      expect(header(all, k), k).not.toBe("");
    }
    expect(header(all, "Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(header(all, "Content-Security-Policy")).toContain("object-src 'none'");
  });

  it("denies unused powerful browser features globally and on billing pages", async () => {
    const rs = await rules();
    const global = header(rs.find((r) => r.source === "/:path*")!, "Permissions-Policy");
    const billing = header(rs.find((r) => r.source === "/:locale(he|ar|en)/billing")!, "Permissions-Policy");
    for (const pp of [global, billing]) {
      for (const f of ["camera=()", "microphone=()", "geolocation=()", "usb=()", "serial=()", "hid=()", "bluetooth=()", "display-capture=()"]) {
        expect(pp, f).toContain(f);
      }
    }
    // PayPal's card form must keep working on billing only
    expect(billing).toContain('payment=(self "https://www.paypal.com")');
    expect(global).toContain("payment=()");
  });

  it("keeps embeddable pages embeddable and everything else frame-locked", async () => {
    const rs = await rules();
    const form = rs.find((r) => r.source.includes("/f/:slug"))!;
    expect(header(form, "Content-Security-Policy")).toContain("frame-ancestors *");
    const live = rs.find((r) => r.source.includes("site-live"))!;
    expect(header(live, "Content-Security-Policy")).toContain("frame-ancestors 'self'");
  });
});
