import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMessage, buildSystemMessage } from "./notify/message";
import { channelNameFor, defaultChannels, pushoverChannel, unreachableChannel } from "./notify/channels";
import { backoffMs, recipientTypes } from "./notify/queue";
import { DEFAULTS } from "./settings";

const input = { level: "warning", initials: "A.A.", code: "P-0042", roomId: "R-204", aidLabel: "none", timestamp: new Date("2026-11-03T14:22:05Z") };

test("message has room, aid, time and a patient reference, and no full name", () => {
  const m = buildMessage(input);
  assert.match(m.title, /Warning: A\.A\. \(P-0042\)/);
  assert.match(m.body, /Room R-204/);
  assert.match(m.body, /aid detected: none/);
  assert.match(m.body, /14:22 UTC/);
  // The builder is not even given a name, so it cannot leak one. Guard the inputs too:
  assert.deepEqual(Object.keys(input).sort(), ["aidLabel", "code", "initials", "level", "roomId", "timestamp"]);
});
test("message priority: escalated and emergency are urgent, warning is normal, never 2", () => {
  assert.equal(buildMessage(input).priority, 0);
  assert.equal(buildMessage({ ...input, level: "escalated" }).priority, 1);
  assert.equal(buildMessage({ ...input, level: "emergency" }).priority, 1);
});
test("who is told: nurses for a warning, nurses and family when escalated or emergency, nobody for info", () => {
  const r = DEFAULTS.routing;
  assert.deepEqual(recipientTypes("warning", r), ["nurse"]);
  assert.deepEqual(recipientTypes("escalated", r), ["nurse", "family"]);
  assert.deepEqual(recipientTypes("emergency", r), ["nurse", "family"]);
  assert.deepEqual(recipientTypes("info", r), []);
  assert.deepEqual(recipientTypes("warning", { ...r, warning: ["nurse", "family"] }), ["nurse", "family"], "routing is configurable");
});
test("backoff doubles from 30 s and is capped", () => {
  assert.deepEqual([1, 2, 3, 4].map(backoffMs), [30_000, 60_000, 120_000, 240_000]);
  assert.equal(backoffMs(30), 15 * 60_000);
});
test("channel choice: pushover only when both the app token and the user key exist", () => {
  assert.equal(channelNameFor({ id: 1, pushoverUserKey: "k" }, { PUSHOVER_APP_TOKEN: "t" }), "pushover");
  assert.equal(channelNameFor({ id: 1, pushoverUserKey: null }, { PUSHOVER_APP_TOKEN: "t" }), "none", "no key while Pushover is on: fails openly instead of pretending");
  assert.equal(channelNameFor({ id: 1, pushoverUserKey: "k" }, {}), "log");
});

const fakeFetch = (status: number) => {
  const calls: { url: string; body: URLSearchParams }[] = [];
  const f = (async (url: string, init: RequestInit) => { calls.push({ url, body: init.body as URLSearchParams }); return new Response("{}", { status }); }) as unknown as typeof fetch;
  return { f, calls };
};
const to = { id: 1, pushoverUserKey: "user-key" };

test("pushover: success sends only the minimal fields", async () => {
  const { f, calls } = fakeFetch(200);
  const r = await pushoverChannel("app-token", f).send(to, buildMessage(input));
  assert.deepEqual(r, { ok: true });
  assert.equal(calls[0].url, "https://api.pushover.net/1/messages.json");
  assert.deepEqual([...calls[0].body.keys()].sort(), ["message", "priority", "title", "token", "user"]);
  assert.ok(!calls[0].body.get("message")!.includes("Demo Patient"));
});
test("pushover: 4xx is permanent, 5xx and 429 are retried, network error is retried, missing key is permanent", async () => {
  const retry = async (s: number) => { const r = await pushoverChannel("t", fakeFetch(s).f).send(to, buildMessage(input)); return r.ok ? null : r.retry; };
  assert.equal(await retry(400), false);
  assert.equal(await retry(500), true);
  assert.equal(await retry(429), true);
  const boom = (async () => { throw new Error("down"); }) as unknown as typeof fetch;
  const net = await pushoverChannel("t", boom).send(to, buildMessage(input));
  assert.deepEqual(net.ok === false && net.retry, true);
  const noKey = await pushoverChannel("t", fakeFetch(200).f).send({ id: 1, pushoverUserKey: null }, buildMessage(input));
  assert.deepEqual(noKey.ok === false && noKey.retry, false);
});

test("channel choice: without Pushover everybody gets the log, key or not", () => {
  assert.equal(channelNameFor({ id: 1, pushoverUserKey: null }, {}), "log");
  assert.deepEqual(Object.keys(defaultChannels({})).sort(), ["log", "none"]);
  assert.deepEqual(Object.keys(defaultChannels({ PUSHOVER_APP_TOKEN: "t" })).sort(), ["log", "none", "pushover"]);
});
test("the unreachable channel always fails, without retry, and says why", async () => {
  const r = await unreachableChannel.send({ id: 1, pushoverUserKey: null }, buildMessage(input));
  assert.deepEqual([r.ok, r.ok ? null : r.retry], [false, false]);
  assert.match(r.ok ? "" : r.error, /no notification set up/);
});
test("a reminder says which one it is and that nobody has acknowledged yet", () => {
  const m = buildMessage({ ...input, level: "escalated", reminder: 2 });
  assert.match(m.title, /^Reminder 2: ESCALATED: A\.A\. \(P-0042\)$/);
  assert.match(m.body, /not acknowledged yet/);
  assert.equal(m.priority, 1);
  assert.doesNotMatch(buildMessage({ ...input, reminder: 0 }).title, /Reminder/);
});
test("a link to the alert is added only when given, and holds no personal data", () => {
  assert.equal(buildMessage(input).url, undefined);
  const m = buildMessage({ ...input, url: "https://care.example.org/alerts/12" });
  assert.deepEqual([m.url, m.urlTitle], ["https://care.example.org/alerts/12", "Open the alert"]);
});
test("the system message tells the care team monitoring is paused, with the time of the last report", () => {
  const m = buildSystemMessage("model_offline", new Date("2026-11-03T14:22:05Z"));
  assert.match(m.title, /monitoring paused/);
  assert.match(m.body, /14:22 UTC/);
  assert.match(m.body, /NOT being monitored/);
  assert.equal(m.priority, 1);
});

/** A fake Pushover: answers with the given status and JSON, and records what was sent. */
function fakePushover(status: number, json: unknown) {
  const calls: URLSearchParams[] = [];
  const impl = (async (_url: string, init: { body: URLSearchParams }) => {
    calls.push(init.body);
    return new Response(JSON.stringify(json), { status });
  }) as unknown as typeof fetch;
  return { calls, channel: pushoverChannel("SECRET-APP-TOKEN-123", impl) };
}
const person = { id: 1, pushoverUserKey: "USERKEY-VALUE-987" };

test("pushover: success sends title, body, priority and the link", async () => {
  const f = fakePushover(200, { status: 1 });
  const r = await f.channel.send(person, { ...buildMessage(input), url: "https://x.test/a/1", urlTitle: "Open the alert" });
  assert.equal(r.ok, true);
  assert.deepEqual([f.calls[0].get("url"), f.calls[0].get("url_title"), f.calls[0].get("priority")], ["https://x.test/a/1", "Open the alert", "0"]);
});
test("pushover: a 200 whose body says status 0 is a failure, not a success", async () => {
  const r = await fakePushover(200, { status: 0, errors: ["something"] }).channel.send(person, buildMessage(input));
  assert.equal(r.ok, false);
});
test("pushover: an invalid user key is permanent and the message never repeats the key", async () => {
  const r = await fakePushover(400, { status: 0, user: "invalid", errors: ["user identifier is not a valid user, group, or subscribed user key"] }).channel.send(person, buildMessage(input));
  assert.deepEqual([r.ok, r.ok ? null : r.retry], [false, false]);
  assert.match(r.ok ? "" : r.error, /does not recognise this person's key/);
  assert.ok(!(r.ok ? "" : r.error).includes("USERKEY-VALUE-987"));
});
test("pushover: a refused application token is permanent and names the setting to check", async () => {
  const r = await fakePushover(400, { status: 0, token: "invalid", errors: ["application token is invalid"] }).channel.send(person, buildMessage(input));
  assert.match(r.ok ? "" : r.error, /PUSHOVER_APP_TOKEN/);
  assert.ok(!(r.ok ? "" : r.error).includes("SECRET-APP-TOKEN-123"), "the token itself is never shown");
});
test("pushover: 429 and 5xx are retried, other 4xx are not", async () => {
  for (const [status, retry] of [[429, true], [500, true], [503, true], [400, false], [404, false]] as const) {
    const r = await fakePushover(status, { status: 0, errors: ["x"] }).channel.send(person, buildMessage(input));
    assert.deepEqual([status, r.ok ? null : r.retry], [status, retry]);
  }
});
test("pushover: a body that is not JSON does not crash the channel", async () => {
  const impl = (async () => new Response("<html>bad gateway</html>", { status: 502 })) as unknown as typeof fetch;
  const r = await pushoverChannel("SECRET-APP-TOKEN-123", impl).send(person, buildMessage(input));
  assert.deepEqual([r.ok, r.ok ? null : r.retry], [false, true]);
});
test("pushover: a network error is retried", async () => {
  const impl = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
  const r = await pushoverChannel("SECRET-APP-TOKEN-123", impl).send(person, buildMessage(input));
  assert.deepEqual([r.ok, r.ok ? null : r.retry], [false, true]);
});
test("pushover: a person without a key is a permanent failure, nothing is sent", async () => {
  const f = fakePushover(200, { status: 1 });
  const r = await f.channel.send({ id: 1, pushoverUserKey: null }, buildMessage(input));
  assert.deepEqual([r.ok, f.calls.length], [false, 0]);
});
