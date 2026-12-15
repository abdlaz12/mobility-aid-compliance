import { test } from "node:test";
import assert from "node:assert/strict";
import { channelNameFor } from "./notify/channels";
import { vapidFromEnv, webPushChannel, type PushDeps, type StoredSub } from "./notify/webpush";
import { parseSubscription } from "./push";

const vapid = { publicKey: "pub", privateKey: "priv", subject: "mailto:team@example.org" };
const sub = (n: number): StoredSub => ({ endpoint: `https://push.example.test/${n}`, p256dh: "k", auth: "a" });
const msg = { title: "Warning: A.A. (P-0042)", body: "Room R-204 · aid detected: none", priority: 0 as const, url: "https://care.example.org/alerts/12" };

function deps(subs: StoredSub[], fail: Record<string, number | "network"> = {}) {
  const removed: string[] = [], sent: { endpoint: string; payload: string; urgent: boolean }[] = [];
  const d: PushDeps = {
    list: async () => subs,
    remove: async (e) => { removed.push(e); },
    async send(s, payload, urgent) {
      const f = fail[s.endpoint];
      if (f === "network") throw new Error("socket hang up");
      if (f) throw Object.assign(new Error("x"), { statusCode: f });
      sent.push({ endpoint: s.endpoint, payload, urgent });
    },
  };
  return { d, removed, sent };
}

test("vapid keys come from the environment only; without both, Web Push is off", () => {
  assert.equal(vapidFromEnv({}), null);
  assert.equal(vapidFromEnv({ VAPID_PUBLIC_KEY: "a" }), null);
  assert.deepEqual(vapidFromEnv({ VAPID_PUBLIC_KEY: "a", VAPID_PRIVATE_KEY: "b", VAPID_SUBJECT: "mailto:t@example.org" }), { publicKey: "a", privateKey: "b", subject: "mailto:t@example.org" });
});

test("channel choice: web push first, then pushover, otherwise it fails openly, and the log in development", () => {
  const both = { VAPID_PUBLIC_KEY: "a", VAPID_PRIVATE_KEY: "b", PUSHOVER_APP_TOKEN: "t" };
  assert.equal(channelNameFor({ id: 1, pushoverUserKey: "k", hasPush: true }, both), "web_push");
  assert.equal(channelNameFor({ id: 1, pushoverUserKey: "k", hasPush: false }, both), "pushover");
  assert.equal(channelNameFor({ id: 1, pushoverUserKey: null, hasPush: false }, both), "none");
  assert.equal(channelNameFor({ id: 1, pushoverUserKey: null, hasPush: true }, { VAPID_PUBLIC_KEY: "a", VAPID_PRIVATE_KEY: "b" }), "web_push");
  assert.equal(channelNameFor({ id: 1, pushoverUserKey: null, hasPush: false }, { VAPID_PUBLIC_KEY: "a", VAPID_PRIVATE_KEY: "b" }), "none");
  assert.equal(channelNameFor({ id: 1, pushoverUserKey: "k", hasPush: true }, {}), "log");
});

test("a send reaches every device, carries only the minimal message and a path, and urgent alerts are high urgency", async () => {
  const { d, sent } = deps([sub(1), sub(2)]);
  const r = await webPushChannel(vapid, d).send({ id: 1, pushoverUserKey: null }, { ...msg, priority: 1 });
  assert.deepEqual(r, { ok: true });
  assert.equal(sent.length, 2);
  assert.deepEqual(JSON.parse(sent[0]!.payload), { title: msg.title, body: msg.body, url: "/alerts/12", urgent: true });
  assert.equal(sent[0]!.urgent, true);
});

test("one device failing is fine when another received it", async () => {
  const { d } = deps([sub(1), sub(2)], { "https://push.example.test/1": "network" });
  assert.deepEqual(await webPushChannel(vapid, d).send({ id: 1, pushoverUserKey: null }, msg), { ok: true });
});

test("a removed permission (404 or 410) deletes the subscription and says so", async () => {
  const { d, removed } = deps([sub(1)], { "https://push.example.test/1": 410 });
  const r = await webPushChannel(vapid, d).send({ id: 1, pushoverUserKey: null }, msg);
  assert.deepEqual(removed, ["https://push.example.test/1"]);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.retry, false);
  assert.match(!r.ok ? r.error : "", /no longer accepts/);
});

test("network errors and 5xx are retried, a refusal is not, no device fails openly", async () => {
  const net = await webPushChannel(vapid, deps([sub(1)], { "https://push.example.test/1": "network" }).d).send({ id: 1, pushoverUserKey: null }, msg);
  assert.deepEqual([net.ok, !net.ok && net.retry], [false, true]);
  const five = await webPushChannel(vapid, deps([sub(1)], { "https://push.example.test/1": 503 }).d).send({ id: 1, pushoverUserKey: null }, msg);
  assert.equal(!five.ok && five.retry, true);
  const denied = await webPushChannel(vapid, deps([sub(1)], { "https://push.example.test/1": 403 }).d).send({ id: 1, pushoverUserKey: null }, msg);
  assert.deepEqual([denied.ok, !denied.ok && denied.retry], [false, false]);
  const none = await webPushChannel(vapid, deps([]).d).send({ id: 1, pushoverUserKey: null }, msg);
  assert.deepEqual([none.ok, !none.ok && none.retry], [false, false]);
});

test("error texts never contain the endpoint or the keys", async () => {
  const r = await webPushChannel(vapid, deps([sub(1)], { "https://push.example.test/1": 403 }).d).send({ id: 1, pushoverUserKey: null }, msg);
  assert.doesNotMatch(JSON.stringify(r), /push\.example\.test|priv/);
});

test("a subscription from the browser is checked", () => {
  const ok = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "BNc", auth: "xyz" } };
  assert.deepEqual(parseSubscription(ok), { ok: true, value: { endpoint: ok.endpoint, p256dh: "BNc", auth: "xyz" } });
  for (const bad of [null, {}, { endpoint: "http://insecure.example/x", keys: ok.keys }, { endpoint: "not a url", keys: ok.keys }, { endpoint: ok.endpoint }, { endpoint: ok.endpoint, keys: { p256dh: "x" } }, { endpoint: ok.endpoint, keys: { p256dh: "x".repeat(300), auth: "a" } }]) {
    assert.equal(parseSubscription(bad).ok, false, JSON.stringify(bad));
  }
});

test("with real VAPID keys and a real browser-style subscription, a request can be built and is encrypted", async () => {
  const { default: webpush } = await import("web-push");
  const { createECDH, randomBytes } = await import("node:crypto");
  const keys = webpush.generateVAPIDKeys();
  const ecdh = createECDH("prime256v1"); ecdh.generateKeys();
  const subscription = { endpoint: "https://push.example.test/real", keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") } };
  const body = JSON.stringify({ title: "Warning: A.A. (P-0042)", body: "Room R-204", url: "/alerts/1", urgent: false });
  const req = webpush.generateRequestDetails(subscription, body, { vapidDetails: { subject: "mailto:team@example.org", publicKey: keys.publicKey, privateKey: keys.privateKey }, TTL: 3600, urgency: "normal" });
  assert.equal(req.method, "POST");
  assert.match(String(req.headers.Authorization), /^vapid t=/);
  assert.equal(req.headers["Content-Encoding"], "aes128gcm");
  assert.equal(String(req.headers.TTL), "3600");
  assert.ok(Buffer.isBuffer(req.body) && !req.body.toString("utf8").includes("Warning"), "the body is encrypted");
});
