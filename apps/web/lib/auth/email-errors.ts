/** True when Supabase Auth failed because its verification / reset email could not be sent. */
export function isEmailDeliveryError(err: { message?: string; code?: string } | null | undefined): boolean {
  if (!err) return false;
  if (err.code === "email_address_not_authorized" || err.code === "over_email_send_rate_limit") return true;
  return /error sending .*(e-?mail|link)|email address .*not authorized|email rate limit/i.test(err.message ?? "");
}
