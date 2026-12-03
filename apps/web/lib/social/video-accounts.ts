import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { encryptionReady, openSecrets, sealSecrets } from "@/lib/channels/secrets";
import {
  GOOGLE_TOKEN_URL,
  TIKTOK_TOKEN_URL,
  needsRefresh,
  parseTokenResponse,
  resolveConnectModel,
  tiktokTokenBody,
  youtubeTokenBody,
  type ResolvedModel,
  type VideoPlatform,
} from "./video-platforms-core";
import { classifyVideoError, type VideoErrorKind } from "./video-api-core";

/**
 * Round 3 — TikTok / YouTube credentials and tokens.
 *   central  → the platform admin's app (platform_apps, secret encrypted) serves every business
 *   per_user → the business's own app keys live (encrypted) in its channel_accounts row, as before for other channels
 * A connected account remembers which of the two it was connected with (config.app = "central" | "own"), so switching
 * the admin's mode never breaks a connection that already works.
 */
export interface PlatformApp {
  platform: VideoPlatform;
  mode: string | null;
  clientId: string | null;
  clientSecret: string | null;
  hasSecret: boolean;
  audited: boolean;
  verifiedAt: string | null;
  lastCheck: string | null;
}

export async function loadPlatformApp(platform: VideoPlatform): Promise<PlatformApp> {
  const empty: PlatformApp = { platform, mode: null, clientId: null, clientSecret: null, hasSecret: false, audited: false, verifiedAt: null, lastCheck: null };
  try {
    if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return empty;
    const { data } = await createAdminClient().from("platform_apps").select("mode, client_id, secret_enc, audited, verified_at, last_check").eq("platform", platform).maybeSingle();
    if (!data) return empty;
    const row = data as { mode: string; client_id: string | null; secret_enc: string | null; audited?: boolean | null; verified_at: string | null; last_check?: string | null };
    let secret: string | null = null;
    try {
      secret = row.secret_enc ? (openSecrets(row.secret_enc).client_secret ?? null) : null;
    } catch {
      secret = null;
    }
    return { platform, mode: row.mode, clientId: row.client_id, clientSecret: secret, hasSecret: Boolean(row.secret_enc), audited: Boolean(row.audited), verifiedAt: row.verified_at, lastCheck: row.last_check ?? null };
  } catch {
    return empty;
  }
}

export async function resolvePlatformModel(platform: VideoPlatform): Promise<ResolvedModel & { app: PlatformApp }> {
  const app = await loadPlatformApp(platform);
  return { ...resolveConnectModel(platform, { mode: app.mode, client_id: app.clientId, hasSecret: app.hasSecret && Boolean(app.clientSecret) }), app };
}

export interface VideoAccount {
  id: string;
  organizationId: string;
  platform: VideoPlatform;
  status: string;
  config: Record<string, string>;
  secrets: Record<string, string>;
}

export async function loadVideoAccount(orgId: string, platform: VideoPlatform): Promise<VideoAccount | null> {
  const { data } = await createAdminClient().from("channel_accounts").select("id, organization_id, status, config, secret_enc").eq("organization_id", orgId).eq("kind", platform).maybeSingle();
  if (!data) return null;
  const row = data as { id: string; organization_id: string; status: string; config: Record<string, string> | null; secret_enc: string | null };
  let secrets: Record<string, string> = {};
  try {
    secrets = openSecrets(row.secret_enc);
  } catch {
    secrets = {};
  }
  return { id: row.id, organizationId: row.organization_id, platform, status: row.status, config: row.config ?? {}, secrets };
}

/** one row per business and platform (unique organization_id + kind) */
export async function saveVideoAccount(p: { orgId: string; userId: string | null; platform: VideoPlatform; name: string; status: "active" | "error" | "disabled"; config: Record<string, string>; secrets: Record<string, string>; lastError?: string | null }): Promise<{ ok: boolean; id?: string; error?: string }> {
  if (!encryptionReady()) return { ok: false, error: "encryption_key_missing" };
  const { data, error } = await createAdminClient()
    .from("channel_accounts")
    .upsert(
      { organization_id: p.orgId, kind: p.platform, name: p.name.slice(0, 120), status: p.status, config: p.config, secret_enc: sealSecrets(p.secrets), last_error: p.lastError ?? null, ...(p.userId ? { created_by: p.userId } : {}), updated_at: new Date().toISOString() },
      { onConflict: "organization_id,kind" },
    )
    .select("id")
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  return { ok: true, id: (data as { id: string } | null)?.id };
}

/** the app keys this account must use: the admin's (central) or the business's own */
export async function credentialsFor(acc: Pick<VideoAccount, "platform" | "config" | "secrets">): Promise<{ clientId: string; clientSecret: string; source: "central" | "own" } | null> {
  if (acc.config.app === "central") {
    const app = await loadPlatformApp(acc.platform);
    return app.clientId && app.clientSecret ? { clientId: app.clientId, clientSecret: app.clientSecret, source: "central" } : null;
  }
  const id = acc.secrets.client_id;
  const secret = acc.secrets.client_secret;
  return id && secret ? { clientId: id, clientSecret: secret, source: "own" } : null;
}

export interface TokenResult {
  ok: boolean;
  token?: string;
  error?: string;
  kind?: VideoErrorKind;
}

/** a valid access token: refreshed (and stored) shortly before it expires; a dead login marks the account for reconnecting */
export async function freshAccessToken(acc: VideoAccount, opts: { force?: boolean } = {}): Promise<TokenResult> {
  const now = Date.now();
  const expiresAt = acc.secrets.expires_at ? Number(acc.secrets.expires_at) : null;
  if (acc.secrets.access_token && !opts.force && !needsRefresh(Number.isFinite(expiresAt as number) ? expiresAt : null, now)) return { ok: true, token: acc.secrets.access_token };
  const refresh = acc.secrets.refresh_token;
  if (!refresh) return acc.secrets.access_token && !opts.force ? { ok: true, token: acc.secrets.access_token } : { ok: false, error: "reconnect_required", kind: "reauth" };
  const creds = await credentialsFor(acc);
  if (!creds) return { ok: false, error: "app_credentials_missing", kind: "reauth" };
  const body = acc.platform === "youtube" ? youtubeTokenBody("refresh", { clientId: creds.clientId, clientSecret: creds.clientSecret, refreshToken: refresh }) : tiktokTokenBody("refresh", { clientKey: creds.clientId, clientSecret: creds.clientSecret, refreshToken: refresh });
  let status = 0;
  let json: unknown = null;
  try {
    const res = await fetch(acc.platform === "youtube" ? GOOGLE_TOKEN_URL : TIKTOK_TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Cache-Control": "no-cache" }, body, signal: AbortSignal.timeout(15_000), cache: "no-store" });
    status = res.status;
    json = await res.json().catch(() => null);
  } catch (e) {
    return { ok: false, error: (e as Error).message, kind: "transient" };
  }
  const tokens = parseTokenResponse(json, now, refresh);
  if (!tokens) {
    const kind = classifyVideoError(acc.platform, status, json);
    if (kind === "reauth") await createAdminClient().from("channel_accounts").update({ status: "error", last_error: "reconnect_required", updated_at: new Date().toISOString() }).eq("id", acc.id);
    return { ok: false, error: `token_refresh_failed_${status}`, kind };
  }
  const secrets = { ...acc.secrets, access_token: tokens.accessToken, refresh_token: tokens.refreshToken ?? refresh, ...(tokens.expiresAt ? { expires_at: String(tokens.expiresAt) } : {}) };
  acc.secrets = secrets;
  await createAdminClient().from("channel_accounts").update({ secret_enc: sealSecrets(secrets), status: "active", last_error: null, updated_at: new Date().toISOString() }).eq("id", acc.id);
  return { ok: true, token: tokens.accessToken };
}
