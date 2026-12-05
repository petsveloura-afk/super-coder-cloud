import { afterEach, describe, expect, it, vi } from "vitest";
import { isEmailDeliveryError } from "@/lib/auth/email-errors";

const auth = { signUp: vi.fn(), resend: vi.fn(), resetPasswordForEmail: vi.fn(), signInWithPassword: vi.fn() };
const generateLink = vi.fn();
const send = vi.fn();
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth }) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ auth: { admin: { generateLink } } }) }));
vi.mock("@/lib/email/platform", () => ({ accountEmail: () => ({ subject: "s", html: "h", text: "t" }), sendPlatformEmail: send }));

const { signUpAction, forgotPasswordAction } = await import("@/app/[locale]/(auth)/actions");

const form = () => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ locale: "he", fullName: "Dana Levi", email: "dana@example.com", password: "abcdefgh12345" })) fd.set(k, v);
  return fd;
};
const sendError = { code: "unexpected_failure", message: "Error sending confirmation email", status: 500 };
const link = { data: { properties: { hashed_token: "tok" }, user: {} }, error: null };

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

describe("account emails: delivery", () => {
  it("recognises only delivery failures", () => {
    expect(isEmailDeliveryError(sendError)).toBe(true);
    expect(isEmailDeliveryError({ code: "email_address_not_authorized" })).toBe(true);
    expect(isEmailDeliveryError({ code: "weak_password", message: "Password is too weak" })).toBe(false);
  });

  it("Supabase cannot send → the platform sends the link", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "k");
    auth.signUp.mockResolvedValue({ data: {}, error: sendError });
    generateLink.mockResolvedValue(link);
    send.mockResolvedValue({ sent: true });
    expect(await signUpAction({}, form())).toMatchObject({ ok: true, message: "auth.checkEmailBody" });
    expect(send).toHaveBeenCalledOnce();
  });

  it("nothing can deliver → an error, never 'sent'", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "k");
    auth.signUp.mockResolvedValue({ data: {}, error: sendError });
    auth.resend.mockResolvedValue({ error: sendError });
    generateLink.mockResolvedValue(link);
    send.mockResolvedValue({ sent: false });
    expect(await signUpAction({}, form())).toMatchObject({ error: "auth.emailSendFailed" });
  });

  it("PLATFORM_ACCOUNT_EMAILS=on and nothing delivers → an error", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "k");
    vi.stubEnv("PLATFORM_ACCOUNT_EMAILS", "on");
    auth.resend.mockResolvedValue({ error: sendError });
    generateLink.mockResolvedValue(link);
    send.mockResolvedValue({ sent: false });
    expect(await signUpAction({}, form())).toMatchObject({ error: "auth.emailSendFailed" });
  });

  it("password reset reports a delivery failure", async () => {
    auth.resetPasswordForEmail.mockResolvedValue({ error: sendError });
    expect(await forgotPasswordAction({}, form())).toMatchObject({ error: "auth.emailSendFailed" });
  });

  it("Supabase works → unchanged behaviour", async () => {
    auth.signUp.mockResolvedValue({ data: { session: null }, error: null });
    expect(await signUpAction({}, form())).toMatchObject({ ok: true });
    expect(generateLink).not.toHaveBeenCalled();
  });
});
