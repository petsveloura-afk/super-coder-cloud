// Pure helpers of the WhatsApp QR bridge (unit-tested with node --test).
import { createHmac, timingSafeEqual } from "node:crypto";

/** Account ids are UUIDs (channel_accounts.id) — also used as directory names. */
export function validSessionId(id) {
  return typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);
}

/** Only the web app's own callback URL is accepted. */
export function validCallback(url, appUrl) {
  if (typeof url !== "string" || !/^https?:\/\/\S+\/api\/channels\/(?:whatsapp_qr|telegram_user)\/[a-f0-9]{48}$/.test(url)) return false;
  if (!appUrl) return true;
  try {
    return new URL(url).origin === new URL(appUrl).origin;
  } catch {
    return false;
  }
}

export function sign(secret, body, now = Date.now()) {
  const ts = String(now);
  const sig = createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
  return { "X-SCC-Timestamp": ts, "X-SCC-Signature": sig };
}

export function authorized(header, secret) {
  if (!secret || secret.length < 24) return false;
  const given = Buffer.from(String(header ?? "").replace(/^Bearer\s+/i, ""));
  const expected = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** "972501234567@s.whatsapp.net" → "972501234567" (null for groups, broadcasts, newsletters). */
export function phoneFromJid(jid) {
  if (typeof jid !== "string") return null;
  const m = jid.match(/^(\d{6,20})(?::\d+)?@s\.whatsapp\.net$/);
  return m ? m[1] : null;
}

export function jidFromPhone(digits) {
  const d = String(digits ?? "").replace(/[^\d]/g, "");
  return /^\d{6,20}$/.test(d) ? `${d}@s.whatsapp.net` : null;
}

/**
 * WhatsApp's newer "LID" addressing: "123456789012345@lid" (a private id that is NOT a phone number).
 * Returns the digits (null for anything else).
 */
export function lidFromJid(jid) {
  if (typeof jid !== "string") return null;
  const m = jid.match(/^(\d{5,20})(?::\d+)?@lid$/);
  return m ? m[1] : null;
}

/**
 * The customer's phone number from every place WhatsApp may carry it (key fields differ between versions),
 * or from the LID → phone map the bridge learned (`lidToPn`: Map|object). Null when it is really unknown.
 */
export function phoneFromKey(key, lidToPn = null) {
  const k = key ?? {};
  for (const c of [k.remoteJid, k.senderPn, k.remoteJidAlt, k.participantPn, k.participantAlt, k.participant]) {
    const p = phoneFromJid(c ?? "");
    if (p) return p;
  }
  const lid = lidFromJid(k.remoteJid ?? "") ?? lidFromJid(k.participant ?? "");
  if (lid && lidToPn) {
    const hit = typeof lidToPn.get === "function" ? lidToPn.get(lid) : lidToPn[lid];
    if (hit && /^\d{6,20}$/.test(hit)) return hit;
  }
  return null;
}

/**
 * WhatsApp wraps a message in several envelopes (disappearing chats, view-once, a document with a caption,
 * an edited message …). The real content is inside — peeled here so nothing is silently dropped.
 */
export function unwrapMessage(message) {
  let m = message;
  for (let i = 0; i < 6 && m && typeof m === "object"; i++) {
    const inner = m.ephemeralMessage?.message ?? m.viewOnceMessage?.message ?? m.viewOnceMessageV2?.message ?? m.viewOnceMessageV2Extension?.message ?? m.documentWithCaptionMessage?.message ?? m.editedMessage?.message ?? null;
    if (!inner) break;
    m = inner;
  }
  // an edit carries the new text inside protocolMessage.editedMessage
  const edited = m?.protocolMessage?.editedMessage;
  if (edited && typeof edited === "object") return unwrapMessage(edited);
  return m;
}

/** Text of an incoming WhatsApp message (text, captions, buttons, lists, locations). */
export function messageText(message) {
  if (!message || typeof message !== "object") return "";
  const m = unwrapMessage(message) ?? message;
  return (
    m.conversation ??
    m.extendedTextMessage?.text ??
    m.imageMessage?.caption ??
    m.videoMessage?.caption ??
    m.documentMessage?.caption ??
    m.buttonsResponseMessage?.selectedDisplayText ??
    m.listResponseMessage?.title ??
    m.templateButtonReplyMessage?.selectedDisplayText ??
    m.buttonsResponseMessage?.selectedButtonId ??
    m.listResponseMessage?.singleSelectReply?.selectedRowId ??
    (m.locationMessage ? `📍 ${m.locationMessage.degreesLatitude},${m.locationMessage.degreesLongitude}` : extraMessageText(m))
  );
}

/**
 * Further things a customer can send that used to be dropped silently (so the agent never answered them):
 * a native-flow / interactive button reply, a shared contact card, a live location, a poll, a product / order.
 * Returns "" when the message really carries nothing readable.
 */
export function extraMessageText(m) {
  try {
    const nf = m.interactiveResponseMessage?.nativeFlowResponseMessage;
    if (nf?.paramsJson) {
      try {
        const j = JSON.parse(nf.paramsJson);
        const t = j?.title ?? j?.display_text ?? j?.id ?? "";
        if (t) return String(t);
      } catch {
        /* not JSON */
      }
    }
    const body = m.interactiveResponseMessage?.body?.text;
    if (body) return String(body);
    if (m.contactMessage) return `👤 ${m.contactMessage.displayName ?? ""}${m.contactMessage.vcard ? ` ${String(m.contactMessage.vcard).replace(/\r?\n/g, " ").slice(0, 300)}` : ""}`.trim();
    if (m.contactsArrayMessage) return `👤 ${(m.contactsArrayMessage.contacts ?? []).map((c) => c?.displayName).filter(Boolean).join(", ") || m.contactsArrayMessage.displayName || ""}`.trim();
    if (m.liveLocationMessage) return `📍 ${m.liveLocationMessage.degreesLatitude},${m.liveLocationMessage.degreesLongitude}`;
    if (m.pollCreationMessage || m.pollCreationMessageV2 || m.pollCreationMessageV3) {
      const p = m.pollCreationMessage ?? m.pollCreationMessageV2 ?? m.pollCreationMessageV3;
      return `📊 ${p?.name ?? ""}`.trim();
    }
    if (m.productMessage?.product?.title) return `🛍️ ${m.productMessage.product.title}`;
    if (m.orderMessage) return `🛒 ${m.orderMessage.message ?? m.orderMessage.orderTitle ?? ""}`.trim();
  } catch {
    /* a strange payload never breaks the bridge */
  }
  return "";
}

export function messageMedia(message) {
  if (!message || typeof message !== "object") return null;
  const m = unwrapMessage(message) ?? message;
  for (const t of ["imageMessage", "videoMessage", "audioMessage", "documentMessage", "stickerMessage"]) {
    if (m[t]) return { type: t.replace("Message", ""), name: m[t].fileName ?? undefined };
  }
  if (m.ptvMessage) return { type: "video", name: undefined }; // a round video note
  return null;
}

/**
 * Converts a Baileys WAMessage into the bridge callback payload,
 * or null when it must be ignored (own messages, groups, status, empty).
 */
export function toInboundEvent(msg, lidToPn = null) {
  const key = msg?.key ?? {};
  if (key.fromMe) return null;
  const remote = key.remoteJid ?? "";
  if (!remote || remote.endsWith("@g.us") || remote === "status@broadcast" || remote.endsWith("@broadcast") || remote.endsWith("@newsletter")) return null;
  // newer WhatsApp "LID" addressing: the phone number is carried separately (or learned earlier)
  let from = phoneFromKey(key, lidToPn);
  let lid = false;
  if (!from) {
    // a customer who only has a LID: WhatsApp still delivers the message AND accepts a reply to that LID,
    // so the conversation is kept under the LID digits (before: the message was dropped and the agent never answered)
    const l = lidFromJid(remote);
    if (!l) return null;
    from = l;
    lid = true;
  }
  const text = messageText(msg.message);
  const media = messageMedia(msg.message);
  if (!text && !media) return null;
  const ev = { type: "message", id: key.id ?? null, from, name: msg.pushName ?? null, text: String(text).slice(0, 8000), isGroup: false, media };
  if (lid) ev.lid = true;
  return ev;
}

/**
 * Wave 12 — a message the account owner typed himself on his phone (WhatsApp
 * app / WhatsApp Web) in a private chat. The web app records it in the
 * conversation and the AI agent steps back so the owner leads that chat.
 * Messages the bridge itself sent (`sentIds`) and the owner's own "message
 * yourself" chat are ignored. Returns null when it must be ignored.
 */
export function toOwnerEvent(msg, sentIds = new Set(), ownPhone = null, lidToPn = null) {
  const key = msg?.key ?? {};
  if (!key.fromMe) return null;
  if (key.id && (sentIds.has(key.id) || isBridgeMessageId(key.id))) return null;
  const remote = key.remoteJid ?? "";
  if (!remote || remote.endsWith("@g.us") || remote.endsWith("@broadcast") || remote.endsWith("@newsletter")) return null;
  // same rule as inbound messages: a LID-only chat is kept under the LID digits so the agent steps back there too
  const to = phoneFromKey({ ...key, participant: undefined }, lidToPn) ?? lidFromJid(remote) ?? null;
  if (!to || (ownPhone && to === ownPhone)) return null;
  // protocol messages (reactions, deletes, edits, receipts) carry no text for the customer
  const m = msg.message ?? {};
  if (m.protocolMessage || m.reactionMessage) return null;
  const text = messageText(m);
  const media = messageMedia(m);
  if (!text && !media) return null;
  return { type: "owner_message", id: key.id ?? null, to, text: String(text).slice(0, 8000), media };
}

/** A bounded set of message ids (the newest `max` are kept). */
export class RecentIds {
  constructor(max = 500) {
    this.max = max;
    this.set = new Set();
  }
  add(id) {
    if (!id) return;
    this.set.add(id);
    if (this.set.size > this.max) this.set.delete(this.set.values().next().value);
  }
  has(id) {
    return this.set.has(id);
  }
}

/**
 * WhatsApp-style message id for messages the bridge sends (known before the send).
 * The id starts with a fixed marker (3EB0 + 5CC), so a message the bridge sent is still recognised as ITS OWN after a
 * restart / deploy — before, the list of sent ids lived in memory only, and the echo of an answer sent just before a
 * restart looked like "the owner typed on his phone" and silenced the agent in that chat.
 */
export const BRIDGE_ID_PREFIX = "3EB05CC";
export function newMessageId() {
  const hex = Array.from({ length: 13 }, () => Math.floor(Math.random() * 16).toString(16)).join("").toUpperCase();
  return `${BRIDGE_ID_PREFIX}${hex}`;
}
export function isBridgeMessageId(id) {
  return typeof id === "string" && id.startsWith(BRIDGE_ID_PREFIX);
}

/** Wave 16 — media the web app can understand (voice notes → text, images → description). */
export const MEDIA_MAX_BYTES = 6 * 1024 * 1024;
export function wantsMediaData(type, mime, name) {
  if (type === "audio" || type === "image" || type === "voice" || type === "photo") return true;
  // wave 16: PDF / text documents are read by the agent
  return type === "document" && (/^application\/pdf|^text\/plain/.test(mime ?? "") || /\.(pdf|txt)$/i.test(name ?? ""));
}
/** MIME type of a Baileys message's media part (null when unknown). */
export function messageMime(message) {
  if (!message || typeof message !== "object") return null;
  const m = unwrapMessage(message) ?? message;
  for (const t of ["audioMessage", "imageMessage", "documentMessage"]) if (m[t]) return m[t].mimetype ?? null;
  return null;
}
/** Adds base64 data + mime to an event when the buffer is small enough (never throws). */
export function attachMediaData(ev, buffer, mime) {
  if (!ev?.media || !buffer || !buffer.length || buffer.length > MEDIA_MAX_BYTES) return ev;
  return { ...ev, media: { ...ev.media, data: Buffer.from(buffer).toString("base64"), mime: mime ?? (ev.media.type === "image" || ev.media.type === "photo" ? "image/jpeg" : "audio/ogg") } };
}

/**
 * wave 20 — phone number for "link with phone number" (pairing code): digits with the country code.
 * Israeli local numbers (05x…) get 972. Returns null when it can't be a phone number.
 */
export function pairPhone(raw, defaultCc = "972") {
  let d = String(raw ?? "").replace(/[^\d+]/g, "");
  if (d.startsWith("+")) d = d.slice(1);
  else if (d.startsWith("00")) d = d.slice(2);
  else if (/^0\d{8,10}$/.test(d)) d = `${defaultCc}${d.slice(1)}`;
  d = d.replace(/\D/g, "");
  return /^[1-9]\d{7,14}$/.test(d) ? d : null;
}

/** wave 20 — "ABCD1234" → "ABCD-1234" (how WhatsApp shows it). */
export function formatPairCode(code) {
  const c = String(code ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
}

/**
 * wave 21 — a long answer reads like a person typing: up to 3 WhatsApp bubbles, split on blank
 * lines (a numbered choice list stays together). Short answers stay one message.
 */
export function splitBubbles(text, { minTotal = 380, target = 450, max = 3 } = {}) {
  const t = String(text ?? "").trim();
  if (t.length <= minTotal) return [t];
  const paras = t.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  if (paras.length < 2) return [t];
  const out = [];
  let cur = "";
  for (const p of paras) {
    if (cur && cur.length + p.length + 2 > target && out.length < max - 1) {
      out.push(cur);
      cur = p;
    } else cur = cur ? `${cur}\n\n${p}` : p;
  }
  if (cur) out.push(cur);
  return out;
}

/** wave 21 — how long "typing…" shows before a bubble (ms): natural, never slow. */
export function typingPauseMs(text) {
  return Math.min(1800, 450 + Math.round(String(text ?? "").length * 9));
}


/**
 * Wave 22 — a voice note from the web app (the agent's spoken answer): base64 → Buffer (≤ 3 MB),
 * and whether it can go out as a real "voice message" (OGG/Opus → push-to-talk bubble in WhatsApp,
 * voice note in Telegram) or only as an audio file (MP3).
 */
export const MAX_VOICE_BYTES = 3 * 1024 * 1024;
export function decodeVoice(b64, mime) {
  if (typeof b64 !== "string" || !b64 || b64.length > Math.ceil((MAX_VOICE_BYTES * 4) / 3) + 8) return null;
  if (!/^[A-Za-z0-9+/=\s]+$/.test(b64)) return null;
  const buf = Buffer.from(b64, "base64");
  if (!buf.length || buf.length > MAX_VOICE_BYTES) return null;
  const m = String(mime ?? "").toLowerCase();
  const ogg = /ogg|opus/.test(m) || (buf.length > 4 && buf.subarray(0, 4).toString("latin1") === "OggS");
  return { buf, ogg, mime: ogg ? "audio/ogg; codecs=opus" : "audio/mpeg" };
}


/* ------------------------------------------------------------------ reliability helpers (additive) */

/** Reconnect delay (ms): quick first retries, then up to a minute; "replaced by another device" waits longer so two instances never fight. */
export function reconnectDelayMs(retries, code = null) {
  const n = Math.max(1, Number(retries) || 1);
  // 515 = WhatsApp asks for a restart right after pairing / a server move → at once
  if (code === 515) return 400;
  const base = Math.min(60_000, 1000 * 2 ** Math.min(n, 6));
  // 440 = the same account was opened somewhere else (e.g. the previous deploy is still running)
  return code === 440 ? Math.max(base, 20_000) : base;
}

/** Rejects after `ms` — a half-dead WhatsApp socket must never hang a request forever. */
export function withTimeout(promise, ms, label = "timeout") {
  let t;
  const timeout = new Promise((_, reject) => {
    t = setTimeout(() => reject(Object.assign(new Error(label), { code: 504 })), ms); // cleared as soon as the promise settles
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(t));
}

/** Inbound messages that are still "live" (a few minutes old at most): WhatsApp sometimes hands them over as "append". */
export function isFreshMessage(msg, maxAgeSec = 180, nowMs = Date.now()) {
  const ts = Number(msg?.messageTimestamp ?? 0);
  if (!ts) return true; // no timestamp: treat as fresh (the web app deduplicates by message id)
  return nowMs / 1000 - ts <= maxAgeSec;
}


/* ------------------------------------------------------------------ log hygiene + decrypt-storm protection (additive) */

/**
 * Chats the bridge never answers: groups, the status feed (status@broadcast), broadcast lists and channels (newsletters).
 * Given to WhatsApp's library as `shouldIgnoreJid`, such a message is acknowledged WITHOUT being decrypted. Before, a number
 * that sits in a few groups made the library try (and fail) to decrypt every group / status message, and each failure
 * produced error logs, retry requests and session rewrites — a flood that slowed the bridge and hid the real customer messages.
 * Private chats (@s.whatsapp.net and the private-id form @lid) are never ignored.
 */
export function ignoreNonPrivateJid(jid) {
  return typeof jid === "string" && /@(g\.us|broadcast|newsletter)$/.test(jid);
}

/**
 * Console lines the signal library (libsignal) prints on every session change. `console.info("Closing session:", sessionEntry)`
 * dumps the WHOLE session object — including its PRIVATE keys — into the service logs, hundreds of times a minute during a
 * retry storm (Railway then drops lines: "rate limit of 500 logs/sec reached"). They carry no information the bridge needs.
 */
const NOISE_DROP = [
  /^Closing session/i,
  /^Opening session/i,
  /^Removing old closed session/i,
  /^Migrating session/i,
  /^Session already (closed|open)/i,
  /^Closing (open|stale open) session/i,
  /^Decrypted message with closed session/i,
];
/** error lines that stay visible, but only as a short sample (never the stack, never an object) */
const NOISE_SAMPLE = [/^Failed to decrypt message with any known session/i, /^Session error:/i, /^V1 session storage migration error/i];

export function classifyConsoleNoise(args) {
  const first = args?.[0];
  if (typeof first !== "string") return null;
  if (NOISE_DROP.some((r) => r.test(first))) return "drop";
  if (NOISE_SAMPLE.some((r) => r.test(first))) return "sample";
  return null;
}

export const noiseStats = { dropped: 0, sampled: 0, suppressed: 0, lastSummaryAt: 0 };

/**
 * Installs the filter on `con` (idempotent). Dropped lines are only counted; one summary line per minute says how many.
 * A "sample" line (a real decrypt failure) is printed as ONE short line at most every `sampleEveryMs`.
 * Returns a function that restores the original console methods (used by tests).
 */
export function installConsoleNoiseFilter(con = console, { summaryEveryMs = 60_000, sampleEveryMs = 30_000, now = () => Date.now() } = {}) {
  if (con.__sccNoiseFilter) return con.__sccNoiseFilter.restore;
  const orig = { log: con.log, info: con.info, warn: con.warn, error: con.error };
  let lastSample = 0;
  let pending = 0;
  const wrap = (name) =>
    function (...args) {
      const kind = classifyConsoleNoise(args);
      if (!kind) return orig[name].apply(con, args);
      if (kind === "drop") {
        noiseStats.dropped++;
        pending++;
        return undefined;
      }
      noiseStats.sampled++;
      const t = now();
      if (t - lastSample >= sampleEveryMs) {
        lastSample = t;
        return orig.warn.call(con, `wa-bridge: signal library: ${String(args[0]).split("\n")[0].slice(0, 160)} (sampled; repeats are counted, not printed)`);
      }
      noiseStats.suppressed++;
      pending++;
      return undefined;
    };
  con.log = wrap("log");
  con.info = wrap("info");
  con.warn = wrap("warn");
  con.error = wrap("error");
  const timer = setInterval(() => {
    if (pending > 0) {
      orig.warn.call(con, `wa-bridge: ${pending} repeated signal-library lines were suppressed in the last ${Math.round(summaryEveryMs / 1000)}s (no session data is printed)`);
      pending = 0;
    }
    noiseStats.lastSummaryAt = now();
  }, summaryEveryMs);
  timer.unref?.();
  const restore = () => {
    clearInterval(timer);
    con.log = orig.log;
    con.info = orig.info;
    con.warn = orig.warn;
    con.error = orig.error;
    delete con.__sccNoiseFilter;
  };
  Object.defineProperty(con, "__sccNoiseFilter", { value: { restore }, configurable: true, enumerable: false });
  return restore;
}

/**
 * A log destination for pino that can never flood the platform's log pipe (Railway drops everything above 500 lines/second —
 * and the lines it drops are the ones that matter). The same message is printed `burst` times per window, the rest is counted
 * and summarised once; a hard cap per second protects against many different messages at once. Fatal lines always pass.
 */
export function createThrottledLogStream(out = process.stdout, { burst = 5, windowMs = 30_000, maxPerSecond = 150, now = () => Date.now(), timers = true } = {}) {
  const seen = new Map();
  let secStart = 0;
  let secCount = 0;
  let capDropped = 0;
  const emit = (level, msg) => out.write(`${JSON.stringify({ level, time: now(), msg })}\n`);
  const flush = () => {
    const t = now();
    for (const [k, v] of seen) {
      if (t - v.start >= windowMs) {
        if (v.suppressed > 0) emit(40, `${k.slice(k.indexOf("|") + 1)} — repeated ${v.suppressed} more times in the last ${Math.round(windowMs / 1000)}s (not printed)`);
        seen.delete(k);
      }
    }
    if (capDropped > 0) {
      emit(40, `log rate cap: ${capDropped} lines were not printed`);
      capDropped = 0;
    }
  };
  const stream = {
    write(line) {
      const s = String(line);
      const level = Number(/"level":(\d+)/.exec(s)?.[1] ?? 30);
      const t = now();
      if (level < 60) {
        const msg = /"msg":"((?:[^"\\]|\\.)*)"/.exec(s)?.[1] ?? "";
        const key = `${level}|${msg}`;
        let v = seen.get(key);
        if (!v || t - v.start >= windowMs) {
          if (v?.suppressed > 0) emit(40, `${msg} — repeated ${v.suppressed} more times (not printed)`);
          v = { start: t, count: 0, suppressed: 0 };
          seen.set(key, v);
        }
        v.count++;
        if (v.count > burst) {
          v.suppressed++;
          return;
        }
        if (t - secStart >= 1000) {
          secStart = t;
          secCount = 0;
        }
        if (++secCount > maxPerSecond) {
          capDropped++;
          return;
        }
        if (seen.size > 500) seen.clear();
      }
      out.write(s.length > 6000 ? `${s.slice(0, 6000)}…\n` : s);
    },
    flush,
  };
  if (timers) {
    const timer = setInterval(flush, Math.min(windowMs, 15_000));
    timer.unref?.();
  }
  return stream;
}
