import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SessionManager } from "../src/sessions.mjs";
import { classifyConsoleNoise, createThrottledLogStream, ignoreNonPrivateJid, installConsoleNoiseFilter } from "../src/util.mjs";

test("ignoreNonPrivateJid: groups / status / broadcast / channels are skipped, private chats never", () => {
  for (const j of ["120363025246125486@g.us", "status@broadcast", "12345@broadcast", "120363@newsletter"]) assert.equal(ignoreNonPrivateJid(j), true, j);
  for (const j of ["972501234567@s.whatsapp.net", "972501234567:12@s.whatsapp.net", "123456789012345@lid", "", null, undefined, "@s.whatsapp.net"]) assert.equal(ignoreNonPrivateJid(j), false, String(j));
});

test("classifyConsoleNoise: session dumps are dropped, decrypt errors are sampled, everything else passes", () => {
  assert.equal(classifyConsoleNoise(["Closing session:", { privKey: Buffer.alloc(32) }]), "drop");
  assert.equal(classifyConsoleNoise(["Opening session:", {}]), "drop");
  assert.equal(classifyConsoleNoise(["Removing old closed session:", {}]), "drop");
  assert.equal(classifyConsoleNoise(["Session already closed", {}]), "drop");
  assert.equal(classifyConsoleNoise(["Closing open session in favor of incoming prekey bundle"]), "drop");
  assert.equal(classifyConsoleNoise(["Failed to decrypt message with any known session..."]), "sample");
  assert.equal(classifyConsoleNoise(["Session error:Error: Bad MAC", "stack…"]), "sample");
  assert.equal(classifyConsoleNoise(["wa-bridge: send refused", "x"]), null);
  assert.equal(classifyConsoleNoise([{ a: 1 }]), null);
  assert.equal(classifyConsoleNoise([]), null);
});

test("installConsoleNoiseFilter: private keys never reach the output, normal lines do, restore works", () => {
  const out = [];
  const fake = { log: (...a) => out.push(["log", ...a]), info: (...a) => out.push(["info", ...a]), warn: (...a) => out.push(["warn", ...a]), error: (...a) => out.push(["error", ...a]) };
  let t = 1_000_000;
  const restore = installConsoleNoiseFilter(fake, { summaryEveryMs: 3_600_000, sampleEveryMs: 30_000, now: () => t });
  fake.info("Closing session:", { privKey: Buffer.from("secret-key-bytes") });
  fake.info("Opening session:", { privKey: Buffer.from("secret-key-bytes") });
  fake.error("Failed to decrypt message with any known session...");
  fake.error("Session error:Error: Bad MAC", "STACK");
  t += 31_000;
  fake.error("Session error:Error: Bad MAC", "STACK");
  fake.log("wa-bridge listening on :8080");
  fake.error("wa-bridge: unhandled rejection", "boom");
  const text = JSON.stringify(out.map((l) => l.map(String)));
  assert.ok(!/secret-key-bytes|privKey|Closing session|Opening session/.test(text), "no session data in the output");
  assert.ok(!text.includes("STACK"), "no stacks");
  assert.equal(out.filter((l) => l[0] === "warn").length, 2, "one sampled decrypt line per window");
  assert.ok(out.some((l) => l[1] === "wa-bridge listening on :8080"));
  assert.ok(out.some((l) => l[1] === "wa-bridge: unhandled rejection"));
  restore();
  fake.info("Closing session:", "x");
  assert.equal(out.at(-1)[1], "Closing session:", "restored");
});

test("createThrottledLogStream: a repeating error is printed a few times and then summarised; fatal always passes; caps per second", () => {
  const lines = [];
  let t = 5_000_000;
  const s = createThrottledLogStream({ write: (l) => lines.push(l) }, { burst: 3, windowMs: 30_000, maxPerSecond: 1000, now: () => t, timers: false });
  for (let i = 0; i < 500; i++) s.write(`{"level":50,"time":${t},"msg":"failed to decrypt message","err":{"message":"Bad MAC"}}\n`);
  assert.equal(lines.length, 3);
  s.write('{"level":60,"msg":"fatal thing"}\n');
  assert.equal(lines.length, 4);
  t += 31_000;
  s.flush();
  const summary = lines.at(-1);
  assert.match(summary, /failed to decrypt message — repeated 497 more times/);
  // different messages are not mixed up
  s.write('{"level":50,"msg":"another error"}\n');
  assert.match(lines.at(-1), /another error/);
  // the hard cap per second
  const lines2 = [];
  let t2 = 9_000_000;
  const s2 = createThrottledLogStream({ write: (l) => lines2.push(l) }, { burst: 1_000_000, maxPerSecond: 10, now: () => t2, timers: false });
  for (let i = 0; i < 100; i++) s2.write(`{"level":50,"msg":"m${i}"}\n`);
  assert.equal(lines2.length, 10);
  s2.flush();
  assert.match(lines2.at(-1), /log rate cap: 90 lines/);
});

test("SessionManager: the socket is created with shouldIgnoreJid (no decrypt of groups / status) and cached signal keys", async () => {
  let opts = null;
  const baileys = {
    DisconnectReason: { loggedOut: 401 },
    Browsers: { ubuntu: (n) => [n, "Chrome", "1"] },
    logger: {},
    makeCacheableSignalKeyStore: (keys) => ({ wrapped: keys }),
    async useMultiFileAuthState() {
      return { state: { creds: { c: 1 }, keys: { k: 1 } }, saveCreds: async () => {} };
    },
    makeWASocket(o) {
      opts = o;
      return { ev: new EventEmitter(), end() {} };
    },
  };
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "wab-hyg-"));
  const mgr = new SessionManager({ dataDir, secret: "s".repeat(32), baileys, fetchImpl: async () => new Response("{}"), logger: { error() {}, warn() {}, debug() {} } });
  await mgr.start("11111111-2222-4333-8444-555555555555", `https://app.example.com/api/channels/whatsapp_qr/${"a".repeat(48)}`, { waitMs: 50 });
  assert.equal(typeof opts.shouldIgnoreJid, "function");
  assert.equal(opts.shouldIgnoreJid("1203@g.us"), true);
  assert.equal(opts.shouldIgnoreJid("972501234567@s.whatsapp.net"), false);
  assert.deepEqual(opts.auth.keys, { wrapped: { k: 1 } });
  assert.deepEqual(opts.auth.creds, { c: 1 });
});

test("SessionManager: without the cache helper the plain auth state is used (older / mocked Baileys)", async () => {
  let opts = null;
  const state = { creds: {}, keys: {} };
  const baileys = {
    DisconnectReason: { loggedOut: 401 },
    async useMultiFileAuthState() {
      return { state, saveCreds: async () => {} };
    },
    makeWASocket(o) {
      opts = o;
      return { ev: new EventEmitter(), end() {} };
    },
  };
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "wab-hyg2-"));
  const mgr = new SessionManager({ dataDir, secret: "s".repeat(32), baileys, fetchImpl: async () => new Response("{}"), logger: { error() {}, warn() {}, debug() {} } });
  await mgr.start("11111111-2222-4333-8444-555555555556", `https://app.example.com/api/channels/whatsapp_qr/${"b".repeat(48)}`, { waitMs: 50 });
  assert.equal(opts.auth, state);
});
