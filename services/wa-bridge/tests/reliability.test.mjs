import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SessionManager } from "../src/sessions.mjs";
import { BRIDGE_ID_PREFIX, RecentIds, isBridgeMessageId, isFreshMessage, messageText, newMessageId, reconnectDelayMs, toInboundEvent, toOwnerEvent, withTimeout } from "../src/util.mjs";

const SECRET = "s".repeat(32);
const ID = "11111111-2222-4333-8444-555555555555";
const CB = `https://app.example.com/api/channels/whatsapp_qr/${"a".repeat(48)}`;
const quiet = { error() {}, warn() {}, debug() {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeBaileys({ failAuthTimes = 0 } = {}) {
  const sockets = [];
  let authCalls = 0;
  return {
    sockets,
    DisconnectReason: { loggedOut: 401 },
    Browsers: { ubuntu: (n) => [n, "Chrome", "1"] },
    async useMultiFileAuthState() {
      authCalls++;
      if (authCalls > 1 && authCalls <= 1 + failAuthTimes) throw new Error("disk hiccup");
      return { state: { creds: {} }, saveCreds: async () => {} };
    },
    makeWASocket() {
      const ev = new EventEmitter();
      const sock = {
        ev,
        user: { id: "972501112222:5@s.whatsapp.net", name: "Biz" },
        sent: [],
        ended: false,
        async sendMessage(jid, content) {
          sock.sent.push({ jid, content });
          return { key: { id: `OUT${sock.sent.length}` } };
        },
        async sendPresenceUpdate() {},
        end() {
          sock.ended = true;
        },
      };
      sockets.push(sock);
      return sock;
    },
  };
}

async function connected({ fetchImpl, baileys = fakeBaileys() } = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "wab-rel-"));
  const mgr = new SessionManager({ dataDir, secret: SECRET, baileys, pauseScale: 0, ownerDelayMs: 5, reconnectDelay: () => 20, fetchImpl, logger: quiet });
  const p = mgr.start(ID, CB, { waitMs: 300 });
  await sleep(30);
  baileys.sockets[0].ev.emit("connection.update", { connection: "open" });
  await p;
  await sleep(30);
  return { dataDir, mgr, baileys, sock: baileys.sockets[0] };
}

test("bridge-owned ids are recognised after a restart (no list in memory needed)", () => {
  const id = newMessageId();
  assert.match(id, /^3EB0[0-9A-F]{16}$/);
  assert.ok(id.startsWith(BRIDGE_ID_PREFIX));
  assert.equal(isBridgeMessageId(id), true);
  assert.equal(isBridgeMessageId("3EB0ABCDEF0123456789"), false);
  const echo = { key: { fromMe: true, id, remoteJid: "972509998888@s.whatsapp.net" }, message: { conversation: "היי, כאן הסוכן" } };
  assert.equal(toOwnerEvent(echo, new RecentIds(10)), null);
  const typed = { key: { fromMe: true, id: "ABCDEF", remoteJid: "972509998888@s.whatsapp.net" }, message: { conversation: "אני כותב בעצמי" } };
  assert.equal(toOwnerEvent(typed, new RecentIds(10))?.type, "owner_message");
});

test("things customers send that used to be dropped are now read", () => {
  assert.match(messageText({ contactMessage: { displayName: "דנה כהן" } }), /דנה כהן/);
  assert.match(messageText({ liveLocationMessage: { degreesLatitude: 32.1, degreesLongitude: 34.8 } }), /32\.1,34\.8/);
  assert.match(messageText({ pollCreationMessage: { name: "מתי נוח?" } }), /מתי נוח/);
  assert.equal(messageText({ interactiveResponseMessage: { nativeFlowResponseMessage: { paramsJson: JSON.stringify({ title: "כן, תודה" }) } } }), "כן, תודה");
  const ev = toInboundEvent({ key: { id: "C1", remoteJid: "972501234567@s.whatsapp.net" }, message: { contactMessage: { displayName: "Dana" } } });
  assert.equal(ev?.type, "message");
  assert.equal(toInboundEvent({ key: { id: "V1", remoteJid: "972501234567@s.whatsapp.net" }, message: { ptvMessage: {} } })?.media?.type, "video");
  // nothing readable → still ignored, exactly as before
  assert.equal(toInboundEvent({ key: { id: "X", remoteJid: "972501234567@s.whatsapp.net" }, message: { senderKeyDistributionMessage: {} } }), null);
});

test("reconnect delays, timeouts and fresh-message helper", async () => {
  assert.equal(reconnectDelayMs(1, 515), 400);
  assert.equal(reconnectDelayMs(1), 2000);
  assert.equal(reconnectDelayMs(20), 60_000);
  assert.ok(reconnectDelayMs(1, 440) >= 20_000);
  await assert.rejects(withTimeout(new Promise(() => {}), 20, "slow"), /slow/);
  assert.equal(await withTimeout(Promise.resolve(7), 50), 7);
  assert.equal(isFreshMessage({ messageTimestamp: Math.floor(Date.now() / 1000) - 10 }), true);
  assert.equal(isFreshMessage({ messageTimestamp: Math.floor(Date.now() / 1000) - 4000 }), false);
});

test("a message handed over as \"append\" reaches the app once; old history does not", async () => {
  const posts = [];
  const { dataDir, sock } = await connected({ fetchImpl: async (u, i) => (posts.push(JSON.parse(i.body)), new Response("{}")) });
  const now = Math.floor(Date.now() / 1000);
  sock.ev.emit("messages.upsert", { type: "append", messages: [{ key: { id: "AP1", remoteJid: "972509998888@s.whatsapp.net" }, messageTimestamp: now, message: { conversation: "שלום" } }] });
  sock.ev.emit("messages.upsert", { type: "notify", messages: [{ key: { id: "AP1", remoteJid: "972509998888@s.whatsapp.net" }, messageTimestamp: now, message: { conversation: "שלום" } }] });
  sock.ev.emit("messages.upsert", { type: "append", messages: [{ key: { id: "OLD", remoteJid: "972509998888@s.whatsapp.net" }, messageTimestamp: now - 86_400, message: { conversation: "ישן" } }] });
  await sleep(60);
  const inbound = posts.filter((p) => p.type === "message");
  assert.equal(inbound.length, 1);
  assert.equal(inbound[0].id, "AP1");
  await rm(dataDir, { recursive: true, force: true });
});

test("a failed reconnect is retried (the session never stays dead)", async () => {
  const baileys = fakeBaileys({ failAuthTimes: 2 });
  const { dataDir, mgr, sock } = await connected({ fetchImpl: async () => new Response("{}"), baileys });
  sock.ev.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 428 } } } });
  await sleep(400);
  assert.ok(baileys.sockets.length >= 2, "a new socket was created after the failures");
  const s = mgr.sessions.get(ID);
  assert.equal(s.stopped, false);
  baileys.sockets.at(-1).ev.emit("connection.update", { connection: "open" });
  await sleep(40);
  assert.equal(mgr.status(ID).status, "connected");
  assert.equal(sock.ended, true, "the replaced socket was retired");
  await rm(dataDir, { recursive: true, force: true });
});

test("a retired socket never delivers a second copy of a message", async () => {
  const posts = [];
  const baileys = fakeBaileys();
  const { dataDir, sock } = await connected({ fetchImpl: async (u, i) => (posts.push(JSON.parse(i.body)), new Response("{}")), baileys });
  sock.ev.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 428 } } } });
  await sleep(150);
  const fresh = baileys.sockets.at(-1);
  fresh.ev.emit("connection.update", { connection: "open" });
  await sleep(30);
  const m = { type: "notify", messages: [{ key: { id: "ONCE", remoteJid: "972509998888@s.whatsapp.net" }, message: { conversation: "היי" } }] };
  sock.ev.emit("messages.upsert", m); // the old socket
  fresh.ev.emit("messages.upsert", m);
  await sleep(60);
  assert.equal(posts.filter((p) => p.type === "message").length, 1);
  await rm(dataDir, { recursive: true, force: true });
});

test("a customer message the app could not take yet is kept and delivered later", async () => {
  const posts = [];
  let down = true;
  const { dataDir, mgr, sock } = await connected({ fetchImpl: async (u, i) => (down ? new Response("{}", { status: 503 }) : (posts.push(JSON.parse(i.body)), new Response("{}"))) });
  mgr.deliver = mgr.deliver.bind(mgr);
  const orig = mgr.deliver;
  // quick attempts only in the test
  mgr.deliver = async (id, payload) => {
    const s = mgr.sessions.get(id);
    const res = await mgr.fetch(s.callback, { method: "POST", body: JSON.stringify(payload) });
    return res.ok ? "ok" : "retry";
  };
  sock.ev.emit("messages.upsert", { type: "notify", messages: [{ key: { id: "LATE1", remoteJid: "972509998888@s.whatsapp.net" }, message: { conversation: "מחיר?" } }] });
  await sleep(60);
  assert.equal(mgr.sessions.get(ID).outbox.length, 1);
  down = false;
  await mgr.flushOutbox(ID);
  assert.equal(mgr.sessions.get(ID).outbox.length, 0);
  assert.equal(posts.find((p) => p.type === "message")?.id, "LATE1");
  mgr.deliver = orig;
  await rm(dataDir, { recursive: true, force: true });
});

test("an answer waits for a session that is reconnecting instead of failing at once", async () => {
  const { dataDir, mgr, sock } = await connected({ fetchImpl: async () => new Response("{}") });
  const s = mgr.sessions.get(ID);
  s.status = "starting";
  setTimeout(() => (s.status = "connected"), 120);
  const id = await mgr.send(ID, "972509998888", "שלום, הנה התשובה");
  assert.ok(id);
  assert.equal(sock.sent.at(-1).jid, "972509998888@s.whatsapp.net");
  s.status = "starting";
  mgr.sendWaitMs = 50;
  await assert.rejects(mgr.send(ID, "972509998888", "x"), /not_connected/);
  await rm(dataDir, { recursive: true, force: true });
});

/* ---- idempotent sends: a retry with the same requestId never doubles a bubble ---- */
test("send: a retry with the same requestId reuses the WhatsApp message id (WhatsApp drops the repeat)", async () => {
  const { mgr, sock } = await connected();
  let calls = 0;
  const orig = sock.sendMessage;
  sock.sendMessage = async (jid, content, opts) => {
    calls++;
    sock.sent.push({ jid, content, opts });
    if (calls === 1) throw new Error("send_timeout"); // the answer may or may not have gone out
    return { key: { id: opts.messageId } };
  };
  await assert.rejects(mgr.send(ID, "972509998888", "תשובה", null, "req-aaaa-1111"), /send_timeout/);
  await mgr.send(ID, "972509998888", "תשובה", null, "req-aaaa-1111");
  assert.equal(sock.sent.length, 2);
  assert.equal(sock.sent[0].opts.messageId, sock.sent[1].opts.messageId);
  sock.sendMessage = orig;
  await mgr.stop?.(ID);
});

test("send: a bubble that already went out is not sent again on retry; without requestId nothing changes", async () => {
  const { mgr, sock } = await connected();
  const long = "שורה ראשונה ארוכה מספיק כדי להתפצל. ".repeat(40) + "\n\n" + "פסקה שנייה ארוכה. ".repeat(40) + "\n\n" + "פסקה שלישית ארוכה. ".repeat(40);
  let calls = 0;
  sock.sendMessage = async (jid, content, opts) => {
    calls++;
    sock.sent.push({ jid, content, opts });
    if (calls === 2) throw new Error("send_timeout");
    return { key: { id: opts.messageId } };
  };
  await assert.rejects(mgr.send(ID, "972509998888", long, null, "req-bbbb-2222"));
  const before = sock.sent.length;
  await mgr.send(ID, "972509998888", long, null, "req-bbbb-2222");
  const texts = sock.sent.map((x) => x.content.text);
  // bubble 1 was sent exactly once across both attempts
  assert.equal(texts.filter((t) => t === texts[0]).length, 1);
  assert.ok(sock.sent.length >= before);
  // no requestId → behaves exactly as before (new id each time)
  const n = sock.sent.length;
  await mgr.send(ID, "972509998888", "שלום", null, null);
  await mgr.send(ID, "972509998888", "שלום", null, null);
  assert.notEqual(sock.sent[n].opts.messageId, sock.sent[n + 1].opts.messageId);
  assert.equal(mgr.sendRecord("x"), null);
});

/* ---- "bad-request" from WhatsApp: the bridge tries the next safe way before failing ---- */
test("send: a refused custom message id is retried with WhatsApp's own id, and remembered", async () => {
  const { mgr, sock } = await connected();
  sock.sendMessage = async (jid, content, opts) => {
    sock.sent.push({ jid, content, opts });
    if (opts?.messageId) throw Object.assign(new Error("bad-request"), { output: { statusCode: 400 } });
    return { key: { id: "WA-OWN-ID" } };
  };
  const id1 = await mgr.send(ID, "972509998888", "שלום");
  assert.equal(id1, "WA-OWN-ID");
  assert.equal(sock.sent.length, 2); // custom refused → default accepted
  await mgr.send(ID, "972509998888", "עוד אחת");
  assert.equal(sock.sent.length, 3); // from now on straight to the id WhatsApp accepts
  assert.equal(mgr.summary()[0].send_default_id, true);
  assert.equal(mgr.summary()[0].last_send_error, null);
});

test("send: a refused address falls back to the customer's other address; a timeout never does", async () => {
  const { mgr, sock } = await connected();
  const s = mgr.sessions.get(ID);
  s.lidToPn = new Map([["123456789012345", "972509998888"]]);
  s.jids = new Map([["972509998888", "123456789012345@lid"]]);
  sock.sendMessage = async (jid, content, opts) => {
    sock.sent.push({ jid });
    if (jid.endsWith("@lid")) throw new Error("bad-request");
    return { key: { id: opts?.messageId ?? "x" } };
  };
  await mgr.send(ID, "972509998888", "שלום");
  assert.ok(sock.sent.some((x) => x.jid === "972509998888@s.whatsapp.net"));
  assert.equal(s.jids.get("972509998888"), "972509998888@s.whatsapp.net"); // remembered
  // a timeout is ambiguous: no second address is tried
  const before = sock.sent.length;
  sock.sendMessage = async (jid) => {
    sock.sent.push({ jid });
    throw new Error("send_timeout");
  };
  await assert.rejects(mgr.send(ID, "972509998888", "x"), /send_timeout/);
  assert.equal(sock.sent.length, before + 1);
});
