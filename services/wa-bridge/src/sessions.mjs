// WhatsApp sessions (one per connected business account), persisted on disk.
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import QRCode from "qrcode";
import { RecentIds, attachMediaData, formatPairCode, jidFromPhone, lidFromJid, pairPhone, phoneFromJid, phoneFromKey, splitBubbles, typingPauseMs, messageMime, newMessageId, sign, toInboundEvent, toOwnerEvent, validSessionId, wantsMediaData } from "./util.mjs";
import { decodeVoice } from "./util.mjs"; // wave 22
import { isFreshMessage, reconnectDelayMs, withTimeout } from "./util.mjs"; // reliability upgrade
import { ignoreNonPrivateJid } from "./util.mjs"; // decrypt-storm protection

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Remembers what was just sent (bounded) so a WhatsApp re-send request can be answered. Never throws. */
function rememberSent(session, result) {
  try {
    const id = result?.key?.id;
    if (!id || !result?.message) return;
    const store = session.sentMsgs ?? (session.sentMsgs = new Map());
    store.set(id, result.message);
    if (store.size > 300) store.delete(store.keys().next().value);
  } catch {
    /* best effort */
  }
}

/** WhatsApp answered "no" (nothing was delivered): bad-request / item-not-found / not-acceptable … — as opposed to a timeout or a cut connection */
export function sendRefused(e) {
  const code = e?.output?.statusCode ?? e?.data ?? null;
  if (code === 400 || code === 404 || code === 406) return true;
  return /bad-request|item-not-found|not-acceptable|invalid.?jid|forbidden|recipient/i.test(String(e?.message ?? ""));
}

export class SessionManager {
  /**
   * @param {object} o
   * @param {string} o.dataDir     persistent directory (Railway volume, e.g. /data)
   * @param {string} o.secret      shared secret (WA_BRIDGE_SECRET) used to sign callbacks
   * @param {object} o.baileys     { makeWASocket, useMultiFileAuthState, DisconnectReason, Browsers, fetchLatestBaileysVersion }
   * @param {Function} [o.fetchImpl]
   * @param {object} [o.logger]
   */
  constructor({ dataDir, secret, baileys, fetchImpl = fetch, logger = console, ownerDelayMs = 1500, pauseScale = 1, reconnectDelay = reconnectDelayMs }) {
    /** wave 21: 0 in tests (no real "typing…" pauses between bubbles) */
    this.pauseScale = pauseScale;
    this.reconnectDelay = reconnectDelay;
    /** wave 12: owner messages are checked after a short delay so the bridge's own sends are recognised */
    this.ownerDelayMs = ownerDelayMs;
    this.dataDir = dataDir;
    this.secret = secret;
    this.baileys = baileys;
    this.fetch = fetchImpl;
    this.log = logger;
    /** @type {Map<string, {sock:any,status:string,qr:string|null,phone:string|null,name:string|null,callback:string,stopped:boolean,retries:number,error:string|null}>} */
    this.sessions = new Map();
    /** reliability upgrade: how long a send waits for a session that is just reconnecting (ms) */
    this.sendWaitMs = 12_000;
    /** reliability upgrade: callbacks the web app could not take yet are kept and retried this long (ms) */
    this.outboxTtlMs = 30 * 60_000;
  }

  dir(id) {
    return path.join(this.dataDir, "sessions", id);
  }

  status(id) {
    const s = this.sessions.get(id);
    if (!s) return null;
    // wave 20: "code" = waiting for the 8-character code to be typed in WhatsApp on the phone
    return { status: s.status, qr: s.status === "qr" ? s.qr : null, phone: s.phone, name: s.name, error: s.error, code: s.status === "code" ? (s.code ?? null) : null };
  }

  async start(id, callback, { waitMs = 8000 } = {}) {
    if (!validSessionId(id)) throw Object.assign(new Error("invalid_id"), { code: 400 });
    await mkdir(this.dir(id), { recursive: true });
    await writeFile(path.join(this.dir(id), "meta.json"), JSON.stringify({ callback }), "utf8");
    const existing = this.sessions.get(id);
    // wave 20: switching back from "link with phone number" to the QR code
    if (existing && !existing.stopped && existing.mode === "code" && existing.status === "code") {
      existing.mode = "qr";
      existing.code = null;
      existing.status = existing.qr ? "qr" : "starting";
    }
    if (existing && !existing.stopped && ["connected", "qr", "starting"].includes(existing.status)) {
      existing.callback = callback;
      return this.status(id);
    }
    await this.connect(id, callback);
    const until = Date.now() + waitMs;
    while (Date.now() < until) {
      const st = this.sessions.get(id)?.status;
      if (st === "qr" || st === "connected" || st === "logged_out") break;
      await wait(150);
    }
    return this.status(id);
  }

  async connect(id, callback) {
    const { makeWASocket, useMultiFileAuthState, Browsers, fetchLatestBaileysVersion } = this.baileys;
    const prev = this.sessions.get(id);
    const session = prev ?? { sock: null, status: "starting", qr: null, phone: null, name: null, callback, stopped: false, retries: 0, error: null };
    // reliability upgrade: a replaced socket is retired — it must never keep delivering events (duplicates) or hold a dead connection
    if (prev?.sock) {
      const old = prev.sock;
      old.__retired = true;
      try {
        old.ev?.removeAllListeners?.();
      } catch {
        /* ignore */
      }
      try {
        old.end?.(undefined);
      } catch {
        /* already closed */
      }
    }
    session.saveId = id;
    session.status = "starting";
    session.callback = callback;
    session.sentIds = session.sentIds ?? new RecentIds(500);
    // the last messages sent, kept so WhatsApp can ask for a re-send (see getMessage below)
    session.sentMsgs = session.sentMsgs ?? new Map();
    session.stopped = false;
    this.sessions.set(id, session);

    // LID chats: the customer's reply address + the LID → phone numbers learned so far (survive restarts)
    await this.loadJids(id, session);
    const { state, saveCreds } = await useMultiFileAuthState(this.dir(id));
    let version;
    try {
      version = fetchLatestBaileysVersion ? (await fetchLatestBaileysVersion()).version : undefined;
    } catch {
      version = undefined;
    }
    // Baileys' documented production setup: signal keys are cached in memory (far fewer disk reads / writes while many messages
    // arrive or WhatsApp asks for re-sends). Falls back to the plain state when the helper is not available.
    let auth = state;
    try {
      const cacheable = this.baileys.makeCacheableSignalKeyStore;
      if (typeof cacheable === "function" && state?.keys) auth = { creds: state.creds, keys: cacheable(state.keys, this.baileys.logger) };
    } catch {
      auth = state;
    }
    const sock = makeWASocket({
      auth,
      version,
      // groups, the status feed, broadcast lists and channels are never answered by the agent: they are acknowledged WITHOUT being
      // decrypted, so a failed decrypt there can no longer flood the logs / trigger re-send storms that slow down real customer chats
      shouldIgnoreJid: ignoreNonPrivateJid,
      printQRInTerminal: false,
      browser: Browsers ? Browsers.ubuntu("Super Coder Cloud") : undefined,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      logger: this.baileys.logger,
      // When a phone could not decrypt a message it asks WhatsApp for a re-send. Without this callback the re-send
      // cannot happen and the customer sees "Waiting for this message. This may take a while" (often on the 2nd / 3rd bubble).
      getMessage: async (key) => session.sentMsgs?.get(key?.id) ?? undefined,
    });
    session.sock = sock;
    session.lastEventAt = Date.now();
    session.seenIn = session.seenIn ?? new RecentIds(2000);
    await this.loadOutbox(id, session);
    sock.ev.on("creds.update", saveCreds);
    sock.ev.on("connection.update", (u) => {
      // wave 20: a replaced socket (new code / reconnect) never drives the current session
      if (this.sessions.get(id)?.sock !== sock || sock.__retired) return;
      session.lastEventAt = Date.now();
      this.onConnectionUpdate(id, u).catch((e) => {
        this.log.error?.("connection.update failed", e?.message);
        // a failed update (e.g. the app was unreachable while posting "connected") must never leave the session without a retry
        if (u?.connection === "close" && !session.stopped) this.scheduleReconnect(id);
      });
    });
    // WhatsApp tells the phone number behind a LID in contact / mapping updates — remembered for later messages
    for (const evName of ["contacts.upsert", "contacts.update", "chats.phoneNumberShare", "lid-mapping.update"]) {
      sock.ev.on(evName, (payload) => {
        try {
          this.learnLidMappings(session, payload);
        } catch {
          /* best effort */
        }
      });
    }
    sock.ev.on("messages.upsert", ({ messages, type }) => {
      if (this.sessions.get(id)?.sock !== sock || sock.__retired) return; // a retired socket never delivers
      session.lastEventAt = Date.now();
      // learn LID → phone from every message key before anything else reads it
      for (const m of messages ?? []) this.learnFromKey(session, m?.key);
      // wave 12: what the owner types himself on the phone → recorded, the agent steps back
      if (type === "notify" || type === "append") {
        for (const m of messages ?? []) {
          if (!m?.key?.fromMe) continue;
          const ts = Number(m.messageTimestamp ?? 0);
          if (ts && Date.now() / 1000 - ts > 300) continue; // history sync, not a live message
          setTimeout(() => {
            const ev = toOwnerEvent(m, session.sentIds, session.phone, session.lidToPn);
            if (ev) this.rememberReplyJid(id, session, ev.to, m.key?.remoteJid);
            // wave 21: when it was written (the app tells an automatic greeting from a person by the timing)
            if (ev) this.post(id, { ...ev, ts: ts || null }).catch(() => {});
          }, this.ownerDelayMs).unref?.();
        }
      }
      // reliability upgrade: a customer message that WhatsApp hands over as "append" (not "notify") used to be dropped silently
      // → "the agent does not answer". Fresh ones are processed like the others (the web app deduplicates by message id).
      if (type !== "notify" && type !== "append") return;
      for (const m of messages ?? []) {
        if (type === "append" && (m?.key?.fromMe || !isFreshMessage(m))) continue;
        const ev = toInboundEvent(m, session.lidToPn);
        if (!ev) {
          // not silent any more: a dropped customer message used to look like "the agent does not answer"
          if (m?.key && !m.key.fromMe && m.message && !/@(g\.us|broadcast|newsletter)$/.test(m.key.remoteJid ?? "")) this.log.debug?.("wa-bridge: inbound message ignored", m.key.remoteJid, Object.keys(m.message ?? {}).join(","));
          continue;
        }
        // the same message never goes to the app twice from here (notify + append, or a decrypt retry)
        if (ev.id) {
          if (session.seenIn.has(ev.id)) continue;
          session.seenIn.add(ev.id);
        }
        session.lastInboundAt = Date.now();
        this.rememberReplyJid(id, session, ev.from, m.key?.remoteJid);
        // wave 21: remember the customer's latest message → blue ticks when the agent answers
        session.lastIn = session.lastIn ?? new Map();
        session.lastIn.set(ev.from, m.key);
        if (session.lastIn.size > 2000) session.lastIn.delete(session.lastIn.keys().next().value);
        ev.ts = Number(m.messageTimestamp ?? 0) || null;
        // wave 16: voice notes and images are downloaded (≤ 6 MB) so the agent can understand them
        this.withMedia(m, ev)
          .then((full) => this.post(id, full))
          .catch(() => this.post(id, ev).catch(() => {}));
      }
    });
    return session;
  }

  /* ---- LID support: where to reply, and which phone number a LID belongs to ---- */

  async loadJids(id, session) {
    session.jids = session.jids ?? new Map();
    session.lidToPn = session.lidToPn ?? new Map();
    try {
      const saved = JSON.parse(await readFile(path.join(this.dir(id), "jids.json"), "utf8"));
      for (const [d, j] of Object.entries(saved?.jids ?? {})) if (/^\d{5,20}$/.test(d) && typeof j === "string") session.jids.set(d, j);
      for (const [l, p] of Object.entries(saved?.lidToPn ?? {})) if (/^\d{5,20}$/.test(l) && /^\d{6,20}$/.test(String(p))) session.lidToPn.set(l, String(p));
    } catch {
      /* first start */
    }
  }

  saveJids(id, session) {
    if (session.jidsTimer) return;
    session.jidsTimer = setTimeout(() => {
      session.jidsTimer = null;
      const cap = (m) => Object.fromEntries([...m.entries()].slice(-3000));
      mkdir(this.dir(id), { recursive: true })
        .then(() => writeFile(path.join(this.dir(id), "jids.json"), JSON.stringify({ jids: cap(session.jids), lidToPn: cap(session.lidToPn) }), "utf8"))
        .catch(() => {});
    }, 2000);
    session.jidsTimer.unref?.();
  }

  /** The reply address of a chat that is kept under LID digits (a phone-number chat needs no entry). */
  rememberReplyJid(id, session, digits, remoteJid) {
    if (!digits || !remoteJid || !lidFromJid(remoteJid) || lidFromJid(remoteJid) !== digits) return;
    session.jids = session.jids ?? new Map();
    if (session.jids.get(digits) === remoteJid) return;
    session.jids.set(digits, remoteJid);
    this.saveJids(id, session);
  }

  learnPair(session, lid, pn) {
    const l = lidFromJid(lid ?? "") ?? (/^\d{5,20}$/.test(String(lid ?? "")) ? String(lid) : null);
    const p = phoneFromJid(pn ?? "") ?? (/^\d{6,20}$/.test(String(pn ?? "")) ? String(pn) : null);
    if (!l || !p) return;
    session.lidToPn = session.lidToPn ?? new Map();
    if (session.lidToPn.get(l) === p) return;
    session.lidToPn.set(l, p);
    if (session.lidToPn.size > 5000) session.lidToPn.delete(session.lidToPn.keys().next().value);
    if (session.saveId) this.saveJids(session.saveId, session);
  }

  learnFromKey(session, key) {
    if (!key) return;
    const lid = lidFromJid(key.remoteJid ?? "") ?? lidFromJid(key.participant ?? "");
    if (!lid) return;
    const pn = phoneFromKey({ ...key, remoteJid: undefined, participant: undefined });
    if (pn) this.learnPair(session, lid, pn);
  }

  learnLidMappings(session, payload) {
    const list = Array.isArray(payload) ? payload : payload ? [payload] : [];
    for (const c of list) {
      if (!c || typeof c !== "object") continue;
      // contacts: { id: "…@s.whatsapp.net", lid: "…@lid" } or { id: "…@lid", phoneNumber: "…@s.whatsapp.net" };
      // mapping updates: { lid, pn }
      const lid = c.lid ?? (lidFromJid(c.id ?? "") ? c.id : null);
      const pn = c.pn ?? c.phoneNumber ?? (phoneFromJid(c.id ?? "") ? c.id : null);
      if (lid && pn) this.learnPair(session, lid, pn);
    }
  }

  /** Where a reply to `to` (digits) goes: a LID chat is answered at its LID, everything else at the phone number. */
  replyJid(session, to) {
    const digits = String(to ?? "").replace(/[^\d]/g, "");
    return session?.jids?.get(digits) ?? jidFromPhone(digits);
  }

  async onConnectionUpdate(id, u) {
    const s = this.sessions.get(id);
    if (!s) return;
    if (u.qr) {
      // the image first, then the status — so a caller never sees "qr" without the picture
      s.qr = await QRCode.toDataURL(u.qr, { margin: 1, width: 320 });
      // wave 20: while a phone-number code is shown, the rotating QR stays in the background
      s.status = s.mode === "code" && s.code ? "code" : "qr";
    }
    if (u.connection === "open") {
      s.status = "connected";
      s.qr = null;
      s.code = null;
      s.mode = null;
      s.retries = 0;
      s.error = null;
      s.phone = phoneFromJid(s.sock?.user?.id ?? "") ?? (s.sock?.user?.id ?? "").split(":")[0].split("@")[0] ?? null;
      s.name = s.sock?.user?.name ?? null;
      await this.post(id, { type: "status", status: "connected", phone: s.phone, name: s.name });
    }
    if (u.connection === "close") {
      const code = u.lastDisconnect?.error?.output?.statusCode;
      const loggedOut = code === (this.baileys.DisconnectReason?.loggedOut ?? 401);
      if (loggedOut) {
        s.status = "logged_out";
        s.stopped = true;
        await rm(this.dir(id), { recursive: true, force: true }).catch(() => {});
        await this.post(id, { type: "status", status: "logged_out" });
        return;
      }
      if (s.stopped) return;
      s.status = "starting";
      s.lastCloseCode = code ?? null;
      if (code === 440) s.error = "connection_replaced";
      this.scheduleReconnect(id, code ?? null);
    }
  }

  /**
   * Reliability upgrade — ONE place that reconnects. Before, a single failed reconnect (the disk, WhatsApp or the network
   * hiccuped at that moment) left the session in "starting" forever and nothing ever tried again → the agent stopped
   * answering until the next deploy. Now every failure schedules the next attempt (backoff up to a minute), forever.
   */
  scheduleReconnect(id, code = null) {
    const s = this.sessions.get(id);
    if (!s || s.stopped || s.reconnectTimer) return;
    s.retries = (s.retries ?? 0) + 1;
    const delay = this.reconnectDelay(s.retries, code);
    s.reconnectTimer = setTimeout(async () => {
      s.reconnectTimer = null;
      if (s.stopped || this.sessions.get(id) !== s) return;
      try {
        await this.connect(id, s.callback);
      } catch (e) {
        s.error = e?.message ?? "reconnect_failed";
        s.status = "starting";
        this.log.error?.(`wa-bridge: reconnect of ${id} failed (attempt ${s.retries}): ${s.error}`);
        this.scheduleReconnect(id, code);
      }
    }, delay);
    s.reconnectTimer.unref?.();
  }

  /** What /health shows per session (no secrets, no phone numbers beyond the last 4 digits). */
  summary() {
    const out = [];
    for (const [id, s] of this.sessions) {
      out.push({
        id: `${id.slice(0, 8)}…`,
        status: s.status,
        retries: s.retries ?? 0,
        error: s.error ?? null,
        last_close_code: s.lastCloseCode ?? null,
        last_inbound_ago_s: s.lastInboundAt ? Math.round((Date.now() - s.lastInboundAt) / 1000) : null,
        last_callback_ok_ago_s: s.lastPostOkAt ? Math.round((Date.now() - s.lastPostOkAt) / 1000) : null,
        outbox: s.outbox?.length ?? 0,
        last_send_error: s.lastSendError ? { ago_s: Math.round((Date.now() - s.lastSendError.at) / 1000), message: s.lastSendError.message, status: s.lastSendError.status, to: s.lastSendError.to } : null,
        send_default_id: Boolean(s.defaultIdOnly),
        phone_tail: s.phone ? String(s.phone).slice(-4) : null,
      });
    }
    return out;
  }

  /**
   * Reliability upgrade — a watchdog (every minute): a session that says "connected" but whose socket is closed is rebuilt,
   * a session stuck in "starting" with no reconnect planned is rebuilt, and callbacks waiting in the outbox are retried.
   */
  startWatchdog(intervalMs = 60_000) {
    if (this.watchdog) return;
    this.watchdog = setInterval(() => {
      for (const [id, s] of this.sessions) {
        try {
          if (s.stopped) continue;
          const ws = s.sock?.ws;
          const closed = Boolean(ws && (ws.isClosed === true || ws.isClosing === true || ws.readyState === 2 || ws.readyState === 3));
          if (s.status === "connected" && closed) {
            this.log.warn?.(`wa-bridge: ${id} says connected but its socket is closed — reconnecting`);
            s.status = "starting";
            this.scheduleReconnect(id);
          } else if (s.status === "starting" && !s.reconnectTimer && Date.now() - (s.lastEventAt ?? 0) > 3 * 60_000 && s.sock && s.sock.authState?.creds?.account) {
            this.scheduleReconnect(id);
          }
          if (s.outbox?.length) this.flushOutbox(id).catch(() => {});
        } catch {
          /* the watchdog never throws */
        }
      }
    }, intervalMs);
    this.watchdog.unref?.();
  }

  /* ---- outbox: callbacks the web app could not take yet (kept on disk, bounded) ---- */

  async loadOutbox(id, session) {
    if (session.outbox) return;
    session.outbox = [];
    try {
      const saved = JSON.parse(await readFile(path.join(this.dir(id), "outbox.json"), "utf8"));
      const now = Date.now();
      for (const it of Array.isArray(saved) ? saved : []) if (it && typeof it === "object" && it.payload && now - Number(it.at ?? 0) < this.outboxTtlMs) session.outbox.push(it);
    } catch {
      /* none saved */
    }
  }

  saveOutbox(id, session) {
    if (session.outboxTimer) return;
    session.outboxTimer = setTimeout(() => {
      session.outboxTimer = null;
      mkdir(this.dir(id), { recursive: true })
        .then(() => writeFile(path.join(this.dir(id), "outbox.json"), JSON.stringify((session.outbox ?? []).slice(-200)), "utf8"))
        .catch(() => {});
    }, 1500);
    session.outboxTimer.unref?.();
  }

  async flushOutbox(id) {
    const s = this.sessions.get(id);
    if (!s?.outbox?.length || s.flushing) return;
    s.flushing = true;
    try {
      const now = Date.now();
      const keep = [];
      for (const it of s.outbox) {
        if (now - it.at > this.outboxTtlMs) continue;
        const ok = await this.deliver(id, it.payload);
        if (ok === "retry") keep.push(it);
      }
      s.outbox = keep;
      this.saveOutbox(id, s);
    } finally {
      s.flushing = false;
    }
  }

  /**
   * wave 20 — "Link with phone number": WhatsApp shows an 8-character code field on the phone
   * (Linked devices → Link a device → Link with phone number instead). Works on the same phone
   * that shows the page, where scanning a QR is impossible.
   */
  async pair(id, callback, phoneRaw, { waitMs = 9000 } = {}) {
    if (!validSessionId(id)) throw Object.assign(new Error("invalid_id"), { code: 400 });
    const phone = pairPhone(phoneRaw);
    if (!phone) throw Object.assign(new Error("invalid_phone"), { code: 400 });
    let s = this.sessions.get(id);
    if (s && !s.stopped && s.status === "connected") return this.status(id);
    // a device that is already linked is never wiped (it may just be reconnecting)
    if (s?.sock?.authState?.creds?.account) return this.status(id);
    if (s) {
      s.stopped = true;
      try {
        s.sock?.end?.(undefined);
      } catch {
        /* ignore */
      }
      this.sessions.delete(id);
    }
    // a code only works for a fresh, unlinked device
    await rm(this.dir(id), { recursive: true, force: true }).catch(() => {});
    await mkdir(this.dir(id), { recursive: true });
    await writeFile(path.join(this.dir(id), "meta.json"), JSON.stringify({ callback }), "utf8");
    s = await this.connect(id, callback);
    s.mode = "code";
    s.code = null;
    // the socket is ready for the request once WhatsApp sent the first QR
    const until = Date.now() + waitMs;
    while (Date.now() < until && !s.qr && s.status !== "connected") await wait(150);
    if (s.status === "connected") return this.status(id);
    if (typeof s.sock?.requestPairingCode !== "function") throw Object.assign(new Error("pairing_unsupported"), { code: 501 });
    if (!s.qr) throw Object.assign(new Error("not_ready"), { code: 503 });
    const raw = await s.sock.requestPairingCode(phone);
    s.code = formatPairCode(raw);
    s.codePhone = phone;
    s.status = "code";
    return this.status(id);
  }

  /** every address the customer can be reached at, best first (the learned one, the phone-number one, the LID one) */
  replyJidCandidates(session, digits, first = null) {
    const out = [];
    const add = (j) => {
      if (j && !out.includes(j)) out.push(j);
    };
    add(first);
    add(session?.jids?.get(digits));
    const map = session?.lidToPn;
    const pnOfLid = map?.get?.(digits);
    if (pnOfLid) add(jidFromPhone(pnOfLid)); // digits is a LID → the phone address
    add(jidFromPhone(digits));
    if (map?.entries) for (const [lid, pn] of map.entries()) if (pn === digits) add(`${lid}@lid`); // digits is a phone → the LID address
    return out;
  }

  /**
   * One bubble. WhatsApp sometimes refuses a send with "bad-request" (a wrong address form for this customer, or a message id it does
   * not accept). A refusal means NOTHING was delivered, so it is safe to try the next way before giving up: the same address with
   * WhatsApp's own message id, then the customer's other address. A timeout is ambiguous and is never retried here (the caller's
   * retry reuses the same message id, so WhatsApp drops a repeat). What worked is remembered for the next message.
   */
  async sendBubble(id, s, digits, firstJid, content, rec, i) {
    const jids = this.replyJidCandidates(s, digits, firstJid);
    let lastErr = null;
    for (const j of jids) {
      for (const custom of s.defaultIdOnly ? [false] : [true, false]) {
        const messageId = custom ? (rec ? (rec.ids[i] ??= newMessageId()) : newMessageId()) : null;
        if (messageId) s.sentIds?.add(messageId);
        try {
          const r = await withTimeout(s.sock.sendMessage(j, content, messageId ? { messageId } : undefined), 25_000, "send_timeout");
          if (!custom) s.defaultIdOnly = true; // the custom id was refused, WhatsApp's own is accepted → use it from now on
          if (j !== jids[0]) {
            // another address worked where the first was refused → the next message goes there first
            s.jids = s.jids ?? new Map();
            s.jids.set(digits, j);
            this.saveJids(id, s);
          }
          s.lastSendError = null;
          if (rec) {
            rec.done = i + 1;
            rec.lastId = r?.key?.id ?? messageId ?? rec.lastId;
          }
          return r;
        } catch (e) {
          lastErr = e;
          s.lastSendError = { at: Date.now(), message: String(e?.message ?? e).slice(0, 200), status: e?.output?.statusCode ?? null, to: j.replace(/\d(?=\d{4})/g, "•") };
          this.log.error?.("wa-bridge: send refused", id.slice(0, 8), s.lastSendError.to, custom ? "custom-id" : "default-id", s.lastSendError.message);
          if (!sendRefused(e)) throw e; // timeout / connection loss: ambiguous, never tried again with another address
        }
      }
    }
    throw lastErr ?? new Error("send_failed");
  }

  /** per-request send progress (kept 10 minutes, bounded) — see send() */
  sendRecord(requestId) {
    if (typeof requestId !== "string" || !/^[\w-]{8,64}$/.test(requestId)) return null;
    this.sendLog = this.sendLog ?? new Map();
    const now = Date.now();
    for (const [k, v] of this.sendLog) if (now - v.at > 10 * 60_000) this.sendLog.delete(k);
    if (this.sendLog.size > 2000) this.sendLog.delete(this.sendLog.keys().next().value);
    let rec = this.sendLog.get(requestId);
    if (!rec) {
      rec = { at: now, done: 0, ids: [], lastId: null };
      this.sendLog.set(requestId, rec);
    }
    return rec;
  }

  async send(id, to, text, image = null, requestId = null) {
    // idempotent retries: the web app repeats a send that timed out / hit a restart with the SAME requestId. Each bubble keeps its
    // own WhatsApp message id across the retries (WhatsApp drops a repeated id) and a bubble that already went out is never sent again.
    const rec = this.sendRecord(requestId);
    const s = this.sessions.get(id);
    if (!s || s.stopped) throw Object.assign(new Error("not_found"), { code: 404 });
    // reliability upgrade: a session that is reconnecting right now (a few seconds) gets the answer once it is back —
    // before, the answer failed at once with "not_connected" and the customer was never answered
    await this.waitConnected(s);
    if (s.status !== "connected") throw Object.assign(new Error("not_connected"), { code: 409 });
    const jid = this.replyJid(s, to);
    if (!jid) throw Object.assign(new Error("invalid_recipient"), { code: 400 });
    const body = String(text ?? "").slice(0, 4000);
    const img = typeof image === "string" && /^https:\/\/\S+$/.test(image) ? image : null;
    if (!body.trim() && !img) throw Object.assign(new Error("empty"), { code: 400 });
    // wave 21: the customer's message turns blue (read) the moment the agent answers
    const digits = String(to ?? "").replace(/[^\d]/g, "");
    const lastKey = s.lastIn?.get(digits);
    if (lastKey && typeof s.sock.readMessages === "function") {
      try {
        await withTimeout(s.sock.readMessages([lastKey]), 4000, "read_timeout");
      } catch {
        /* best effort — never holds the answer */
      }
    }
    // wave 21: a long text goes out as up to 3 natural bubbles with "typing…" between them
    const parts = img ? [body] : splitBubbles(body);
    let lastId = null;
    for (let i = 0; i < parts.length; i++) {
      if (rec && rec.done > i) {
        lastId = rec.lastId ?? lastId;
        continue;
      }
      if (i > 0) {
        try {
          await withTimeout(s.sock.sendPresenceUpdate?.("composing", jid), 3000, "presence_timeout");
        } catch {
          /* ignore */
        }
        await wait(typingPauseMs(parts[i]) * this.pauseScale);
      }
      const content = img ? { image: { url: img }, caption: body.slice(0, 1000) } : { text: parts[i] };
      const r = await this.sendBubble(id, s, digits, jid, content, rec, i);
      s.sentIds?.add(r?.key?.id);
      rememberSent(s, r);
      lastId = r?.key?.id ?? lastId;
      if (rec) {
        rec.done = i + 1;
        rec.lastId = lastId;
      }
    }
    if (parts.length > 1) {
      try {
        await s.sock.sendPresenceUpdate?.("paused", jid);
      } catch {
        /* ignore */
      }
    }
    return lastId;
  }

  /**
   * Wave 22 — the agent answers a voice note with a voice note: OGG/Opus goes out as a real
   * WhatsApp voice message (push-to-talk), MP3 as an audio file.
   */
  async sendVoice(id, to, audioB64, mime) {
    const s = this.sessions.get(id);
    if (!s || s.stopped) throw Object.assign(new Error("not_found"), { code: 404 });
    await this.waitConnected(s);
    if (s.status !== "connected") throw Object.assign(new Error("not_connected"), { code: 409 });
    const jid = this.replyJid(s, to);
    if (!jid) throw Object.assign(new Error("invalid_recipient"), { code: 400 });
    const v = decodeVoice(audioB64, mime);
    if (!v) throw Object.assign(new Error("invalid_audio"), { code: 400 });
    try {
      await s.sock.sendPresenceUpdate?.("recording", jid);
    } catch {
      /* ignore */
    }
    const messageId = newMessageId();
    s.sentIds?.add(messageId);
    const r = await withTimeout(s.sock.sendMessage(jid, { audio: v.buf, mimetype: v.mime, ptt: v.ogg }, { messageId }), 25_000, "send_timeout");
    s.sentIds?.add(r?.key?.id);
    rememberSent(s, r);
    try {
      await s.sock.sendPresenceUpdate?.("paused", jid);
    } catch {
      /* ignore */
    }
    return r?.key?.id ?? messageId;
  }

  /** Waits (bounded) for a session that is reconnecting; returns at once when it is connected or cannot come back. */
  async waitConnected(s, maxMs = this.sendWaitMs) {
    const until = Date.now() + maxMs;
    while (s && !s.stopped && s.status !== "connected" && s.status !== "logged_out" && Date.now() < until) await wait(250);
  }

  /** speed upgrade: "typing…" (composing) in the customer's WhatsApp while the agent thinks. Never throws. */
  async typing(id, to, on = true) {
    const s = this.sessions.get(id);
    if (!s || s.stopped || s.status !== "connected") return false;
    const jid = this.replyJid(s, to);
    if (!jid || typeof s.sock?.sendPresenceUpdate !== "function") return false;
    try {
      await s.sock.sendPresenceUpdate(on ? "composing" : "paused", jid);
      return true;
    } catch {
      return false;
    }
  }

  async logout(id) {
    const s = this.sessions.get(id);
    if (s) {
      s.stopped = true;
      try {
        await s.sock?.logout();
      } catch {
        try {
          s.sock?.end?.(undefined);
        } catch {
          /* ignore */
        }
      }
      this.sessions.delete(id);
    }
    await rm(this.dir(id), { recursive: true, force: true }).catch(() => {});
  }

  /** wave 16 — base64 media for voice notes / images; the plain event when not possible. */
  async withMedia(m, ev) {
    const download = this.baileys?.downloadMediaMessage;
    if (!ev?.media || !wantsMediaData(ev.media.type, messageMime(m.message), ev.media.name) || typeof download !== "function") return ev;
    try {
      const buffer = await download(m, "buffer", {});
      return attachMediaData(ev, buffer, messageMime(m.message));
    } catch {
      return ev;
    }
  }

  async post(id, payload) {
    const s = this.sessions.get(id);
    if (!s?.callback) return;
    const r = await this.deliver(id, payload);
    // reliability upgrade: a customer message the web app could not take (it was restarting / the database hiccuped) is kept
    // and retried by the watchdog for 30 minutes — before, it was dropped after 3 quick tries and the customer was never answered
    if (r === "retry" && (payload?.type === "message" || payload?.type === "owner_message" || payload?.type === "status")) {
      const slim = payload?.media?.data ? { ...payload, media: { ...payload.media, data: undefined, mime: undefined } } : payload; // file bytes are not kept
      s.outbox = s.outbox ?? [];
      s.outbox.push({ at: Date.now(), payload: slim });
      if (s.outbox.length > 200) s.outbox.shift();
      this.saveOutbox(id, s);
    }
  }

  /** One signed delivery with quick retries → "ok" | "drop" (the app refused it for good) | "retry" (try again later). */
  async deliver(id, payload) {
    const s = this.sessions.get(id);
    if (!s?.callback) return "drop";
    const body = JSON.stringify(payload);
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await this.fetch(s.callback, { method: "POST", headers: { "Content-Type": "application/json", ...sign(this.secret, body) }, body, signal: AbortSignal.timeout(20_000) });
        if (res.ok) {
          s.lastPostOkAt = Date.now();
          return "ok";
        }
        if (res.status >= 400 && res.status < 500 && ![408, 425, 429].includes(res.status)) {
          // the app refused it (bad signature / unknown token / wrong APP_URL) — the agent can never answer until this is fixed
          this.log.error?.(`wa-bridge: the web app answered ${res.status} to a "${payload?.type}" callback (check WA_BRIDGE_SECRET and APP_URL)`);
          s.error = `callback_${res.status}`;
          return "drop";
        }
      } catch (e) {
        this.log.warn?.(`wa-bridge: callback "${payload?.type}" failed (attempt ${attempt + 1}): ${e?.message ?? e}`);
      }
      await wait(1000 * (attempt + 1));
    }
    this.log.error?.(`wa-bridge: callback "${payload?.type}" was not delivered after 4 attempts — kept for a later retry`);
    return "retry";
  }

  /** Re-opens every saved session after a restart / deploy. */
  async restoreAll() {
    const root = path.join(this.dataDir, "sessions");
    await mkdir(root, { recursive: true });
    const ids = (await readdir(root)).filter(validSessionId);
    for (const id of ids) {
      try {
        await stat(path.join(root, id, "creds.json"));
        const meta = JSON.parse(await readFile(path.join(root, id, "meta.json"), "utf8"));
        try {
          await this.connect(id, meta.callback);
        } catch (e) {
          // the session is real (it has credentials) — a failed first connect is retried, never skipped until the next deploy
          this.log.error?.(`wa-bridge: restoring ${id} failed: ${e?.message ?? e} — will retry`);
          const sess = this.sessions.get(id);
          if (sess) {
            sess.error = e?.message ?? "restore_failed";
            sess.status = "starting";
            this.scheduleReconnect(id);
          }
        }
      } catch {
        // incomplete session (QR never scanned) — skip
      }
    }
    return ids.length;
  }
}
