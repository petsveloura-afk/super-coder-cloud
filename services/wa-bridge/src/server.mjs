// SUPER CODER CLOUD — WhatsApp QR bridge.
// Always-on service (Railway / any VM). Keeps WhatsApp sessions open, forwards
// incoming messages to the web app (signed) and sends replies.
//
// Env:
//   WA_BRIDGE_SECRET  shared secret (same value in Vercel), ≥ 24 chars — required
//   APP_URL           https://app.supercoder.agency — callbacks must point here
//   DATA_DIR          persistent directory for sessions (Railway volume) — default /data
//   PORT              default 8080
//   CRON_SECRET       optional: when set, the bridge also asks the web app every minute
//                     to read new e-mails and run queued automations (faster than GitHub cron)
import http from "node:http";
import { SessionManager } from "./sessions.mjs";
import { authorized, createThrottledLogStream, installConsoleNoiseFilter, noiseStats, sign, validCallback, validSessionId } from "./util.mjs";
import { upgradeToWebSocket } from "./ws.mjs";
import { VoiceSession } from "./voice-realtime.mjs";

/**
 * Wave 56 — live phone calls: Twilio Media Streams connect to wss://<bridge>/voice/stream.
 * The stream is authenticated by the HMAC parameters the web app puts in the TwiML.
 */
export function attachVoiceStream(server, { secret, appUrl, log = console.log }) {
  const sessions = new Set();
  server.on("upgrade", (req, socket) => {
    const path = new URL(req.url ?? "/", "http://bridge").pathname;
    if (path !== "/voice/stream" || !appUrl) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const ws = upgradeToWebSocket(req, socket, { maxPayload: 512 * 1024 });
    if (!ws) return;
    const s = new VoiceSession(ws, { secret, appUrl, log });
    sessions.add(s);
    ws.on("close", () => sessions.delete(s));
  });
  return sessions;
}

export function createServer({ manager, secret, appUrl, telegram = null }) {
  return http.createServer(async (req, res) => {
    const send = (status, data) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(data));
    };
    try {
      const url = new URL(req.url ?? "/", "http://bridge");
      if (req.method === "GET" && url.pathname === "/health") return send(200, { ok: true, sessions: manager.sessions.size, telegram: Boolean(telegram?.configured()), telegram_sessions: telegram?.summary?.() ?? null, voice_realtime: Boolean(appUrl) }); // wave 56: + live calls
      if (!authorized(req.headers.authorization, secret)) return send(401, { error: "unauthorized" });
      // reliability upgrade: what every WhatsApp session is doing right now (status, retries, last message in, last callback accepted by the app)
      if (req.method === "GET" && url.pathname === "/diagnostics") return send(200, { ok: true, appUrl: appUrl || null, sessions: manager.summary?.() ?? [], log_noise: { ...noiseStats } });
      // personal Telegram accounts: /tg/sessions/{id}[/start|send|logout|password]
      const tg = url.pathname.match(/^\/tg\/sessions\/([^/]+)(?:\/(start|send|logout|password|voice))?$/); // wave 22: + voice
      if (tg) {
        if (!telegram || !telegram.configured()) return send(503, { error: "tg_not_configured" });
        if (!validSessionId(tg[1])) return send(404, { error: "not_found" });
        const [, tid, tact] = tg;
        let tbody = {};
        if (req.method === "POST") {
          const chunks = [];
          let size = 0;
          for await (const c of req) {
            size += c.length;
            if (size > (tact === "voice" ? 4 * 1024 * 1024 : 64 * 1024)) return send(413, { error: "too_large" });
            chunks.push(c);
          }
          tbody = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
        }
        if (req.method === "GET" && !tact) {
          const st = telegram.status(tid);
          return st ? send(200, st) : send(404, { error: "not_found" });
        }
        if (req.method === "POST" && tact === "start") {
          if (!validCallback(tbody.callback, appUrl)) return send(400, { error: "invalid_callback" });
          return send(200, await telegram.start(tid, tbody.callback));
        }
        if (req.method === "POST" && tact === "voice") return send(200, { ok: true, id: await telegram.sendVoice(tid, tbody.to, tbody.audio, tbody.mime) });
        if (req.method === "POST" && tact === "password") return send(200, telegram.password(tid, tbody.password));
        if (req.method === "POST" && tact === "send") return send(200, { ok: true, id: await telegram.send(tid, tbody.to, tbody.text) });
        if (req.method === "POST" && tact === "logout") {
          await telegram.logout(tid);
          return send(200, { ok: true });
        }
        return send(405, { error: "method_not_allowed" });
      }
      const m = url.pathname.match(/^\/sessions\/([^/]+)(?:\/(start|send|logout|typing|pair|voice))?$/); // wave 22: + voice
      if (!m || !validSessionId(m[1])) return send(404, { error: "not_found" });
      const [, id, action] = m;
      let body = {};
      if (req.method === "POST") {
        const chunks = [];
        let size = 0;
        for await (const c of req) {
          size += c.length;
          if (size > (action === "voice" ? 4 * 1024 * 1024 : 64 * 1024)) return send(413, { error: "too_large" });
          chunks.push(c);
        }
        body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
      }
      if (req.method === "GET" && !action) {
        const st = manager.status(id);
        return st ? send(200, st) : send(404, { error: "not_found" });
      }
      if (req.method === "POST" && action === "start") {
        if (!validCallback(body.callback, appUrl)) return send(400, { error: "invalid_callback" });
        return send(200, await manager.start(id, body.callback));
      }
      // wave 20: link with phone number → { status: "code", code: "ABCD-1234" }
      if (req.method === "POST" && action === "pair") {
        if (!validCallback(body.callback, appUrl)) return send(400, { error: "invalid_callback" });
        return send(200, await manager.pair(id, body.callback, body.phone));
      }
      if (req.method === "POST" && action === "send") {
        const msgId = await manager.send(id, body.to, body.text, body.image ?? null, body.requestId ?? null);
        return send(200, { ok: true, id: msgId });
      }
      // wave 22: the agent's spoken answer (voice note)
      if (req.method === "POST" && action === "voice") {
        return send(200, { ok: true, id: await manager.sendVoice(id, body.to, body.audio, body.mime) });
      }
      if (req.method === "POST" && action === "typing") {
        return send(200, { ok: await manager.typing(id, body.to, body.on !== false) });
      }
      if (req.method === "POST" && action === "logout") {
        await manager.logout(id);
        return send(200, { ok: true });
      }
      return send(405, { error: "method_not_allowed" });
    } catch (e) {
      const code = typeof e?.code === "number" ? e.code : 500;
      return send(code, { error: e?.message ?? "error" });
    }
  });
}

async function main() {
  // reliability upgrade: a stray failure inside WhatsApp's library is logged — it must not take the whole bridge (and every
  // business's WhatsApp) down; the service restart policy still covers a real crash.
  process.on("unhandledRejection", (e) => console.error("wa-bridge: unhandled rejection", e?.message ?? e));
  // the signal library prints whole session objects (with PRIVATE keys) to the console on every session change — hundreds of lines a
  // minute during a retry storm. They are dropped (counted, one summary line a minute) before anything else starts.
  installConsoleNoiseFilter();
  const secret = process.env.WA_BRIDGE_SECRET ?? "";
  if (secret.length < 24) {
    console.error("WA_BRIDGE_SECRET must be set (at least 24 characters)");
    process.exit(1);
  }
  const appUrl = (process.env.APP_URL ?? "").replace(/\/$/, "");
  const baileysMod = await import("@whiskeysockets/baileys");
  const pino = (await import("pino")).default;
  const baileys = {
    makeWASocket: baileysMod.makeWASocket ?? baileysMod.default,
    useMultiFileAuthState: baileysMod.useMultiFileAuthState,
    DisconnectReason: baileysMod.DisconnectReason,
    Browsers: baileysMod.Browsers,
    fetchLatestBaileysVersion: baileysMod.fetchLatestBaileysVersion,
    // wave 16: voice notes / images for the agent
    downloadMediaMessage: baileysMod.downloadMediaMessage,
    makeCacheableSignalKeyStore: baileysMod.makeCacheableSignalKeyStore,
    // a throttled destination: the same message is printed a few times per 30s, the rest is counted (Railway drops lines above 500/s)
    logger: pino({ level: process.env.LOG_LEVEL ?? "warn" }, createThrottledLogStream(process.stdout)),
  };
  const manager = new SessionManager({ dataDir: process.env.DATA_DIR ?? "/data", secret, baileys });
  const restored = await manager.restoreAll();
  manager.startWatchdog?.(); // reliability upgrade: dead sockets are rebuilt, waiting callbacks are retried

  // personal Telegram accounts (optional): TELEGRAM_API_ID + TELEGRAM_API_HASH
  let telegram = null;
  const apiId = Number(process.env.TELEGRAM_API_ID ?? 0);
  const apiHash = process.env.TELEGRAM_API_HASH ?? "";
  if (apiId > 0 && /^[a-f0-9]{32}$/i.test(apiHash)) {
    const gram = await import("telegram");
    const { StringSession } = await import("telegram/sessions/index.js");
    const { NewMessage } = await import("telegram/events/index.js");
    const bigInt = (await import("big-integer")).default;
    const { TelegramUserManager } = await import("./telegram-user.mjs");
    telegram = new TelegramUserManager({
      dataDir: process.env.DATA_DIR ?? "/data",
      secret,
      api: { apiId, apiHash },
      // wave 22: CustomFile → voice notes from a Buffer
      lib: { TelegramClient: gram.TelegramClient, Api: gram.Api, StringSession, NewMessage, bigInt, CustomFile: (await import("telegram/client/uploads.js")).CustomFile },
    });
    const n = await telegram.restoreAll();
    console.log(`telegram user sessions restored: ${n}`);
    telegram.startWatchdog(); // wave 62: dropped / silently dead Telegram connections are rebuilt automatically
  }

  const port = Number(process.env.PORT ?? 8080);
  const server = createServer({ manager, secret, appUrl, telegram });
  attachVoiceStream(server, { secret, appUrl, log: (...a) => console.log(...a) }); // wave 56: live phone calls
  server.listen(port, () => console.log(`wa-bridge listening on :${port} (restored ${restored} sessions)`));

  // wave 21: a reliable heartbeat to the web app every 30s, signed with WA_BRIDGE_SECRET (no extra setup):
  // customers who got "on it…" while the AI was busy get their real answer within ~30 seconds,
  // and queued automations go out — GitHub's scheduled runs can be hours late.
  if (appUrl) {
    const beat = async () => {
      const body = JSON.stringify({ sessions: manager.sessions.size, at: Date.now() });
      try {
        await fetch(`${appUrl}/api/bridge/tick`, { method: "POST", headers: { "Content-Type": "application/json", ...sign(secret, body) }, body, signal: AbortSignal.timeout(55_000) });
      } catch {
        /* next beat */
      }
    };
    setTimeout(beat, 20_000).unref();
    setInterval(beat, 30_000).unref();
  }

  // optional heartbeat: faster e-mail reading + automation jobs
  const cron = process.env.CRON_SECRET ?? "";
  if (appUrl && cron) {
    let beats = 0;
    const tick = async () => {
      beats++;
      // the AI team clock and the AI agents run every 2nd / 3rd minute here too (they hold a database lock, so a
      // GitHub run and this one never overlap) — the schedule of GitHub alone can be hours late
      const paths = ["/api/channels/email/poll", "/api/jobs/dispatch", "/api/ai/followups"];
      if (beats % 2 === 0) paths.push("/api/cron/team");
      if (beats % 3 === 0) paths.push("/api/cron/agents");
      for (const p of paths) {
        try {
          await fetch(`${appUrl}${p}`, { method: "POST", headers: { Authorization: `Bearer ${cron}` }, signal: AbortSignal.timeout(55_000) });
        } catch {
          /* next tick */
        }
      }
    };
    setInterval(tick, 60_000).unref();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
