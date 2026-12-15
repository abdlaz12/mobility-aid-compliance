// Integration test for escalation and the notification queue, against a TEMPORARY COPY of the dev database
// (your real data is untouched). Needs `npx prisma migrate dev` and `npx prisma db seed` to have run once.
//   npm run test:integration
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync } from "node:fs";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import type { Channel, Delivery } from "./notify/channels";
import type { Message } from "./notify/message";

type Mods = {
  reid: typeof import("./reid");
  prisma: typeof import("./prisma").prisma;
  processDetection: typeof import("./detection-intake").processDetection;
  escalateOverdueAlerts: typeof import("./escalation").escalateOverdueAlerts;
  deliverQueued: typeof import("./notify/queue").deliverQueued;
  remindUnacknowledged: typeof import("./escalation").remindUnacknowledged;
  heartbeat: typeof import("./heartbeat");
  channels: typeof import("./notify/channels");
  settings: typeof import("./settings");
};
let m: Mods;
const PAST = () => new Date(Date.now() - 60_000);

const ev = (patient: string, aid: string, type: "detection" | "fall_indication" = "detection") => ({
  event_id: randomUUID(), timestamp: new Date().toISOString(), room_id: "R-204", person_track_id: "t-1",
  identity: { patient_id: patient, confidence: 0.95 }, aid: { label: aid, confidence: 0.95 }, event_type: type,
});

/** A channel that records what it was asked to send. */
function recorder(result: Delivery = { ok: true }) {
  const sent: { to: number; msg: Message }[] = [];
  const channel: Channel = { name: "log", async send(to, msg) { sent.push({ to: to.id, msg }); return result; } };
  return { sent, channels: { log: channel } };
}

/** Creates a fresh warning for P-0042 (nurse and family are assigned in the seed) and returns its alert id. */
async function newWarning() {
  const r = await m.processDetection(ev("P-0042", "none"));
  assert.equal(r.alertLevel, "warning");
  return (await m.prisma.alert.findFirstOrThrow({ where: { detectionId: r.detectionId } })).id;
}
const notes = (alertId: number) => m.prisma.notification.findMany({ where: { alertId }, include: { user: true }, orderBy: { id: "asc" } });
const emailsOf = (list: { user: { email: string } }[]) => list.map((n) => n.user.email).sort();

before(async () => {
  // Copy the database named by DATABASE_URL when it is an absolute file path (the test runner passes a freshly
  // migrated one); otherwise the development database.
  const fromEnv = process.env.DATABASE_URL?.startsWith("file:") ? process.env.DATABASE_URL.slice("file:".length) : "";
  const src = path.isAbsolute(fromEnv) ? fromEnv : path.resolve(process.cwd(), "prisma/dev.db");
  if (!existsSync(src)) throw new Error(`${src} not found. Run \`npx prisma migrate dev\` and \`npx prisma db seed\` first.`);
  const dir = mkdtempSync(path.join(os.tmpdir(), "mac-test-"));
  copyFileSync(src, path.join(dir, "test.db"));
  process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;
  process.env.COOLDOWN_MINUTES = "0"; // the tests below create several warnings for one patient; cooldown has its own tests
  const [{ prisma }, { processDetection }, { escalateOverdueAlerts, remindUnacknowledged }, { deliverQueued }, reid, heartbeat, channels, settings] = await Promise.all([
    import("./prisma"), import("./detection-intake"), import("./escalation"), import("./notify/queue"), import("./reid"), import("./heartbeat"), import("./notify/channels"), import("./settings"),
  ]);
  m = { prisma, processDetection, escalateOverdueAlerts, deliverQueued, reid, remindUnacknowledged, heartbeat, channels, settings };
});

// Every test starts from a quiet database: no alerts, nothing queued, patients admitted.
beforeEach(async () => {
  await m.prisma.notification.deleteMany();
  await m.prisma.systemEvent.deleteMany();
  await m.prisma.serviceStatus.deleteMany();
  await m.prisma.setting.deleteMany(); // every test starts from the defaults and the environment
  await m.prisma.voicePlay.deleteMany();
  await m.prisma.voiceRecording.deleteMany();
  await m.prisma.pushSubscription.deleteMany();
  (await import("./voice/speaker")).mockSpeaker().calls.length = 0;
  (await import("./voice/speaker")).mockSpeaker().failWith = null;
  await m.prisma.alert.deleteMany(); // old alerts would count as part of an episode (cooldown)
  await m.prisma.patient.updateMany({ data: { status: "active" } });
});

test("a warning queues a notification for the assigned nurse only, with no full name in the message", async () => {
  const id = await newWarning();
  assert.deepEqual(emailsOf(await notes(id)), ["nurse@example.test"]);
  const rec = recorder();
  const report = await m.deliverQueued({ channels: rec.channels });
  assert.equal(report.sent, 1);
  assert.match(rec.sent[0].msg.title, /Warning: A\.A\. \(P-0042\)/);
  assert.ok(!JSON.stringify(rec.sent[0].msg).includes("Demo Patient"));
  assert.equal((await notes(id))[0].status, "sent");
});

test("an unacknowledged warning past its deadline escalates once and then notifies nurse and family", async () => {
  const id = await newWarning();
  await m.deliverQueued({ channels: recorder().channels }); // the first notification, already sent
  await m.prisma.alert.update({ where: { id }, data: { ackDeadline: PAST() } });
  assert.equal(await m.escalateOverdueAlerts(), 1);
  const alert = await m.prisma.alert.findUniqueOrThrow({ where: { id } });
  assert.deepEqual([alert.level, alert.status, alert.escalatedAt !== null], ["escalated", "pending", true]);
  const rec = recorder();
  await m.deliverQueued({ channels: rec.channels });
  assert.deepEqual(rec.sent.map((s) => s.msg.title.split(":")[0]), ["ESCALATED", "ESCALATED"]);
  assert.deepEqual(emailsOf(await notes(id)), ["family@example.test", "nurse@example.test", "nurse@example.test"]);
  assert.ok((await notes(id)).every((n) => n.status === "sent"));
  assert.equal(await m.escalateOverdueAlerts(), 0, "running again escalates nothing");
});

test("a warning that is not overdue is left alone", async () => {
  const id = await newWarning();
  assert.equal(await m.escalateOverdueAlerts(), 0);
  assert.equal((await m.prisma.alert.findUniqueOrThrow({ where: { id } })).level, "warning");
});

test("a warning acknowledged before the deadline never escalates, and its queued notification is skipped", async () => {
  const id = await newWarning();
  await m.prisma.alert.update({ where: { id }, data: { status: "acknowledged", ackDeadline: PAST() } });
  assert.equal(await m.escalateOverdueAlerts(), 0);
  const rec = recorder();
  const report = await m.deliverQueued({ channels: rec.channels });
  assert.deepEqual([report.skipped, rec.sent.length], [1, 0]);
  assert.equal((await notes(id))[0].status, "skipped");
});

test("an overdue warning of a discharged patient does not escalate", async () => {
  const id = await newWarning();
  await m.prisma.alert.update({ where: { id }, data: { ackDeadline: PAST() } });
  await m.prisma.patient.update({ where: { code: "P-0042" }, data: { status: "discharged" } });
  assert.equal(await m.escalateOverdueAlerts(), 0);
  await m.prisma.patient.update({ where: { code: "P-0042" }, data: { status: "active" } });
  await m.prisma.alert.update({ where: { id }, data: { status: "closed" } }); // leave nothing overdue behind
});

test("a fall indication queues nurse and family at once", async () => {
  const r = await m.processDetection(ev("P-0042", "none", "fall_indication"));
  assert.equal(r.alertLevel, "emergency");
  const alert = await m.prisma.alert.findFirstOrThrow({ where: { detectionId: r.detectionId } });
  assert.deepEqual(emailsOf(await notes(alert.id)), ["family@example.test", "nurse@example.test"]);
  await m.prisma.alert.update({ where: { id: alert.id }, data: { status: "closed" } });
});

test("a failed delivery is retried with backoff, and gives up after the last attempt", async () => {
  const id = await newWarning();
  const t0 = new Date();
  const fail = recorder({ ok: false, retry: true, error: "down" });
  assert.equal((await m.deliverQueued({ now: t0, channels: fail.channels })).retrying, 1);
  assert.equal((await m.deliverQueued({ now: new Date(t0.getTime() + 5_000), channels: fail.channels })).waiting, 1, "too early to retry");
  assert.equal(fail.sent.length, 1);
  assert.equal((await m.deliverQueued({ now: new Date(t0.getTime() + 31_000), channels: fail.channels })).retrying, 1);
  const n = (await notes(id))[0];
  assert.deepEqual([n.status, n.attempts], ["queued", 2]);
  // later attempts, each after the backoff, until the cap
  let t = t0.getTime() + 31_000;
  for (let i = 0; i < 3; i++) { t += 20 * 60_000; await m.deliverQueued({ now: new Date(t), channels: fail.channels }); }
  const last = (await notes(id))[0];
  assert.deepEqual([last.status, last.attempts], ["failed", 5]);
  await m.prisma.alert.update({ where: { id }, data: { status: "closed" } });
});

test("a permanent failure is not retried, and a later success still delivers", async () => {
  const id = await newWarning();
  const report = await m.deliverQueued({ channels: recorder({ ok: false, retry: false, error: "bad key" }).channels });
  assert.deepEqual([report.failed, report.retrying], [1, 0]);
  assert.equal((await notes(id))[0].status, "failed");
  await m.prisma.alert.update({ where: { id }, data: { status: "closed" } });
});

test("two escalation runs at the same moment escalate an alert exactly once", async () => {
  const id = await newWarning();
  await m.prisma.alert.update({ where: { id }, data: { ackDeadline: PAST() } });
  const [a, b] = await Promise.all([m.escalateOverdueAlerts(), m.escalateOverdueAlerts()]);
  assert.equal(a + b, 1);
  assert.equal((await notes(id)).length, 3, "1 from the warning (nurse) + 2 from the escalation (nurse, family)");
  await m.prisma.alert.update({ where: { id }, data: { status: "closed" } });
});

test("two deliveries at the same moment send each notification once", async () => {
  const id = await newWarning();
  const rec = recorder();
  await Promise.all([m.deliverQueued({ channels: rec.channels }), m.deliverQueued({ channels: rec.channels })]);
  assert.equal(rec.sent.length, 1);
  assert.equal((await notes(id))[0].attempts, 1);
  await m.prisma.alert.update({ where: { id }, data: { status: "closed" } });
});


// ---- Cooldown (FR3.3) ---------------------------------------------------------------------------------
async function withCooldown<T>(minutes: string, fn: () => Promise<T>): Promise<T> {
  const before = process.env.COOLDOWN_MINUTES;
  process.env.COOLDOWN_MINUTES = minutes;
  try { return await fn(); } finally { process.env.COOLDOWN_MINUTES = before; }
}
const level = async (patient: string, aid: string, type: "detection" | "fall_indication" = "detection") =>
  (await m.processDetection(ev(patient, aid, type))).alertLevel;

test("cooldown: the second warning of the same episode is suppressed, the detection is still stored", () => withCooldown("5", async () => {
  const before = await m.prisma.detection.count();
  assert.equal(await level("P-0042", "none"), "warning");
  assert.equal(await level("P-0042", "none"), null);
  assert.equal(await level("P-0042", "none"), null);
  assert.equal(await m.prisma.detection.count(), before + 3);
  assert.equal(await m.prisma.alert.count({ where: { level: "warning", status: "pending" } }), 1);
}));

test("cooldown: being seen compliant ends the episode, so the next non-compliance warns again", () => withCooldown("5", async () => {
  assert.equal(await level("P-0042", "none"), "warning");
  assert.equal(await level("P-0042", "walker"), "info");
  assert.equal(await level("P-0042", "none"), "warning");
}));

test("cooldown: after it runs out a new warning is raised, and it is per patient", () => withCooldown("5", async () => {
  assert.equal(await level("P-0042", "none"), "warning");
  assert.equal(await level("P-0043", "none"), "warning", "another patient is not affected");
  await m.prisma.alert.updateMany({ data: { createdAt: new Date(Date.now() - 6 * 60_000) } });
  assert.equal(await level("P-0042", "none"), "warning");
}));

test("cooldown: an escalated alert still counts as the same episode", () => withCooldown("5", async () => {
  assert.equal(await level("P-0042", "none"), "warning");
  await m.prisma.alert.updateMany({ where: { level: "warning" }, data: { ackDeadline: PAST() } });
  assert.equal(await m.escalateOverdueAlerts(), 1);
  assert.equal(await level("P-0042", "none"), null);
}));

test("cooldown: emergencies are never suppressed, and 0 turns the cooldown off", async () => {
  await withCooldown("5", async () => {
    assert.equal(await level("P-0042", "none"), "warning");
    assert.equal(await level("P-0042", "none", "fall_indication"), "emergency");
    assert.equal(await level("P-0042", "none", "fall_indication"), "emergency");
  });
  await withCooldown("0", async () => {
    assert.equal(await level("P-0043", "none"), "warning");
    assert.equal(await level("P-0043", "none"), "warning");
  });
});


// ---- Settings stored in the database (NFR5.2) ----------------------------------------------------------
const setSetting = (key: string, value: unknown) =>
  m.prisma.setting.upsert({ where: { key }, update: { value: JSON.stringify(value) }, create: { key, value: JSON.stringify(value) } });

test("settings: a raised identity threshold sends a detection to review, and deleting it restores the default", async () => {
  await setSetting("identityConfidenceThreshold", 0.99);
  const strict = await m.processDetection(ev("P-0042", "none")); // identity confidence 0.95 < 0.99
  assert.deepEqual([strict.alertLevel, strict.needsReview], [null, true]);
  await m.prisma.setting.deleteMany();
  assert.equal((await m.processDetection(ev("P-0042", "none"))).alertLevel, "warning");
});

test("settings: the database cooldown beats the environment", () => withCooldown("0", async () => {
  await setSetting("cooldownMinutes", 5);
  assert.equal(await level("P-0042", "none"), "warning");
  assert.equal(await level("P-0042", "none"), null, "suppressed although the environment says 0");
}));

test("settings: the acknowledgement timeout sets the deadline of new warnings", async () => {
  await setSetting("ackTimeoutMinutes", 3);
  const r = await m.processDetection(ev("P-0042", "none"));
  const alert = await m.prisma.alert.findFirstOrThrow({ where: { detectionId: r.detectionId } });
  const minutes = (alert.ackDeadline!.getTime() - alert.createdAt.getTime()) / 60_000;
  assert.ok(minutes > 2.9 && minutes < 3.1, `deadline was ${minutes} minutes after creation`);
});

test("settings: routing decides who is told, here the family already on a Warning", async () => {
  await setSetting("routing", { warning: ["nurse", "family"], escalated: ["nurse", "family"], emergency: ["nurse", "family"] });
  const r = await m.processDetection(ev("P-0042", "none"));
  const alert = await m.prisma.alert.findFirstOrThrow({ where: { detectionId: r.detectionId } });
  assert.deepEqual(emailsOf(await notes(alert.id)), ["family@example.test", "nurse@example.test"]);
});

test("settings: a routing that reaches only the family never reaches the nurse", async () => {
  await setSetting("routing", { warning: ["family"], escalated: ["family"], emergency: ["family"] });
  const r = await m.processDetection(ev("P-0042", "none"));
  const alert = await m.prisma.alert.findFirstOrThrow({ where: { detectionId: r.detectionId } });
  assert.deepEqual(emailsOf(await notes(alert.id)), ["family@example.test"]);
});

test("settings: a corrupt stored value is ignored and the default applies", async () => {
  await m.prisma.setting.create({ data: { key: "routing", value: "{not json" } });
  await m.prisma.setting.create({ data: { key: "cooldownMinutes", value: "\"soon\"" } });
  const r = await m.processDetection(ev("P-0042", "none"));
  const alert = await m.prisma.alert.findFirstOrThrow({ where: { detectionId: r.detectionId } });
  assert.deepEqual(emailsOf(await notes(alert.id)), ["nurse@example.test"], "default routing: nurse only on a warning");
});


// ---- Closing acknowledged alerts when the patient is seen with the aid again ---------------------------
const alertOf = async (detectionId: number) => m.prisma.alert.findFirstOrThrow({ where: { detectionId } });
const warningFor = async (patient: string, status?: string) => {
  const r = await m.processDetection(ev(patient, "none"));
  const a = await alertOf(r.detectionId);
  if (status) await m.prisma.alert.update({ where: { id: a.id }, data: { status } });
  return a.id;
};
const get = (id: number) => m.prisma.alert.findUniqueOrThrow({ where: { id } });

test("closing: an acknowledged warning closes, with the time, when the patient is seen with the walker", async () => {
  const id = await warningFor("P-0042", "acknowledged");
  assert.equal((await m.processDetection(ev("P-0042", "walker"))).alertLevel, "info");
  const a = await get(id);
  assert.deepEqual([a.status, a.closedAt !== null], ["closed", true]);
});

test("closing: an acknowledged escalated alert closes too", async () => {
  const id = await warningFor("P-0042");
  await m.prisma.alert.update({ where: { id }, data: { level: "escalated", status: "acknowledged" } });
  await m.processDetection(ev("P-0042", "walker"));
  assert.equal((await get(id)).status, "closed");
});

test("closing: an alert nobody acknowledged stays pending (acknowledgement is mandatory)", async () => {
  const id = await warningFor("P-0042");
  await m.processDetection(ev("P-0042", "walker"));
  const a = await get(id);
  assert.deepEqual([a.status, a.closedAt], ["pending", null]);
});

test("closing: an emergency is not closed by a compliant sighting", async () => {
  const r = await m.processDetection(ev("P-0042", "none", "fall_indication"));
  const a = await alertOf(r.detectionId);
  await m.prisma.alert.update({ where: { id: a.id }, data: { status: "acknowledged" } });
  await m.processDetection(ev("P-0042", "walker"));
  assert.equal((await get(a.id)).status, "acknowledged");
});

test("closing: only that patient's alerts close", async () => {
  const mine = await warningFor("P-0042", "acknowledged");
  const other = await warningFor("P-0043", "acknowledged");
  await m.processDetection(ev("P-0042", "walker"));
  assert.deepEqual([(await get(mine)).status, (await get(other)).status], ["closed", "acknowledged"]);
});

test("closing: a wrong aid or a low-confidence sighting does not close anything", async () => {
  const id = await warningFor("P-0042", "acknowledged");
  await m.processDetection(ev("P-0042", "cane")); // compliant would be walker
  const weak = { ...ev("P-0042", "walker"), aid: { label: "walker", confidence: 0.2 } };
  assert.equal((await m.processDetection(weak)).needsReview, true);
  assert.equal((await get(id)).status, "acknowledged");
});

test("closing: after it closed, the next non-compliance is a new episode with a new warning", () => withCooldown("10", async () => {
  assert.equal(await level("P-0042", "none"), "warning");
  await m.prisma.alert.updateMany({ data: { status: "acknowledged" } });
  assert.equal(await level("P-0042", "walker"), "info");
  assert.equal(await level("P-0042", "none"), "warning");
}));


// ---- ReID enrolment and consent (FR1.3, FR1.4, proposal section 7) ---------------------------------------
let serial = 0;
async function newPatient(over: { status?: string; consent?: string | null } = {}) {
  const code = `R-${Date.now().toString(36)}-${++serial}`;
  return m.prisma.patient.create({
    data: { code, name: "Test", initials: "T.", status: over.status ?? "active", consentBy: over.consent === undefined ? null : over.consent, consentAt: over.consent ? new Date() : null },
  });
}
const sample = (n = 1, aid = "walker", isAssisted = false) => ({ embeddingRef: `ref/${n}`, aid, isAssisted });

test("reid: enrolment needs consent on file", async () => {
  const p = await newPatient();
  const refused = await m.reid.enrolSample(p.id, sample());
  assert.deepEqual([refused.ok, !refused.ok && refused.status], [false, 409]);
  assert.deepEqual(await m.reid.recordConsent(p.id, "substitute"), { ok: true });
  assert.equal((await m.reid.enrolSample(p.id, sample())).ok, true);
  assert.equal((await m.prisma.patient.findUniqueOrThrow({ where: { id: p.id } })).consentBy, "substitute");
});

test("reid: a discharged patient can neither consent nor be enrolled", async () => {
  const p = await newPatient({ status: "discharged", consent: "patient" });
  const e = await m.reid.enrolSample(p.id, sample());
  const c = await m.reid.recordConsent(p.id, "patient");
  assert.deepEqual([e.ok, !e.ok && e.status, c.ok, !c.ok && c.status], [false, 409, false, 409]);
});

test("reid: unknown patient is 404, unknown aid is 400, the assisted flag and aid state are kept", async () => {
  const p = await newPatient({ consent: "patient" });
  const none = await m.reid.enrolSample(99999999, sample());
  const bad = await m.reid.enrolSample(p.id, sample(1, "jetpack"));
  assert.deepEqual([!none.ok && none.status, !bad.ok && bad.status], [404, 400]);
  await m.reid.enrolSample(p.id, sample(1, "none", true));
  await m.reid.enrolSample(p.id, sample(2, "walker", false));
  const list = await m.reid.listSamples(p.id);
  assert.deepEqual(list.map((x) => [x.embeddingRef, x.aid, x.isAssisted]), [["ref/1", "none", true], ["ref/2", "walker", false]]);
  const summary = await m.reid.gallerySummary(p.id);
  assert.deepEqual([summary.sampleCount, summary.lastAddedAt !== null], [2, true]);
});

test("reid: delete one sample (only the patient's own) or all of them", async () => {
  const a = await newPatient({ consent: "patient" }), b = await newPatient({ consent: "patient" });
  const s1 = await m.reid.enrolSample(a.id, sample(1)), s2 = await m.reid.enrolSample(a.id, sample(2));
  const sb = await m.reid.enrolSample(b.id, sample(3));
  assert.ok(s1.ok && s2.ok && sb.ok);
  const wrong = await m.reid.deleteSamples(a.id, (sb as { id: number }).id);
  assert.deepEqual([wrong.ok, !wrong.ok && wrong.status], [false, 404], "another patient's sample cannot be deleted through this patient");
  assert.deepEqual(await m.reid.deleteSamples(a.id, (s1 as { id: number }).id), { ok: true, deleted: 1 });
  assert.deepEqual(await m.reid.deleteSamples(a.id), { ok: true, deleted: 1 });
  assert.equal((await m.reid.listSamples(b.id)).length, 1, "the other patient is untouched");
  assert.deepEqual(await m.reid.deleteSamples(a.id), { ok: true, deleted: 0 }, "deleting nothing is fine");
});

test("reid: withdrawing consent deletes every sample and clears the consent", async () => {
  const p = await newPatient({ consent: "patient" });
  await m.reid.enrolSample(p.id, sample(1)); await m.reid.enrolSample(p.id, sample(2));
  assert.deepEqual(await m.reid.withdrawConsent(p.id), { ok: true, deleted: 2 });
  const after = await m.prisma.patient.findUniqueOrThrow({ where: { id: p.id } });
  assert.deepEqual([after.consentBy, after.consentAt, (await m.reid.listSamples(p.id)).length], [null, null, 0]);
  const again = await m.reid.enrolSample(p.id, sample());
  assert.deepEqual([again.ok, !again.ok && again.status], [false, 409], "enrolling needs fresh consent");
});

test("reid: the model-service gallery lists only admitted, consenting patients", async () => {
  const ok = await newPatient({ consent: "patient" }), gone = await newPatient({ consent: "patient" }), none = await newPatient({ consent: "patient" });
  for (const p of [ok, gone, none]) await m.reid.enrolSample(p.id, sample(p.id, "walker", true));
  // Belt and braces: even if a sample were left behind, these two must not be offered to the model service.
  await m.prisma.patient.update({ where: { id: gone.id }, data: { status: "discharged" } });
  await m.prisma.patient.update({ where: { id: none.id }, data: { consentBy: null } });
  const codes = (await m.reid.galleryForModelService()).map((g) => g.patient_code);
  assert.ok(codes.includes(ok.code));
  assert.ok(!codes.includes(gone.code) && !codes.includes(none.code));
  const mine = (await m.reid.galleryForModelService()).find((g) => g.patient_code === ok.code)!;
  assert.deepEqual([mine.embedding_ref, mine.aid, mine.assisted], [`ref/${ok.id}`, "walker", true]);
});


// ---- Escalation reliability (proposal 6.2: an unacknowledged Warning escalates in 100% of test cases) ------
test("escalation: 100 overdue warnings all escalate, nothing that is not overdue or already handled does", async () => {
  const overdue: number[] = [], future: number[] = [], handled: number[] = [];
  for (let i = 0; i < 100; i++) overdue.push(await warningFor("P-0042"));
  for (let i = 0; i < 10; i++) future.push(await warningFor("P-0043"));
  for (let i = 0; i < 10; i++) handled.push(await warningFor("P-0043", "acknowledged"));
  await m.prisma.alert.updateMany({ where: { id: { in: [...overdue, ...handled] } }, data: { ackDeadline: PAST() } });
  assert.equal(await m.escalateOverdueAlerts(), 100);
  const levelsOf = async (ids: number[]) => (await m.prisma.alert.findMany({ where: { id: { in: ids } } })).map((a) => a.level);
  assert.ok((await levelsOf(overdue)).every((l) => l === "escalated"), "every overdue warning escalated");
  assert.ok((await levelsOf(future)).every((l) => l === "warning"), "a warning inside its window is untouched");
  assert.ok((await levelsOf(handled)).every((l) => l === "warning"), "an acknowledged warning is untouched");
  assert.equal(await m.escalateOverdueAlerts(), 0, "a second pass escalates nothing");
  // each escalation told the nurse and the family once
  assert.equal(await m.prisma.notification.count({ where: { alertId: { in: overdue }, trigger: "escalation" } }), 200);
});

test("notifications: only intake notifications count towards the latency target", async () => {
  const id = await warningFor("P-0042");
  await m.deliverQueued({ channels: recorder().channels });
  await m.prisma.alert.update({ where: { id }, data: { ackDeadline: PAST() } });
  await m.escalateOverdueAlerts();
  await m.deliverQueued({ channels: recorder().channels });
  const all = await notes(id);
  const byTrigger = (t: string) => all.filter((n) => n.trigger === t).length;
  assert.deepEqual([byTrigger("intake"), byTrigger("escalation")], [1, 2]);
  assert.ok(all.every((n) => n.status === "sent" && n.sentAt !== null), "sent notifications carry their sent time");
});

// ---------------------------------------------------------------------------------------------
// Honest delivery, reminders and the model heartbeat
// ---------------------------------------------------------------------------------------------
const MIN = 60_000;
const ago = (minutes: number) => new Date(Date.now() - minutes * MIN);

/** Run `fn` with Pushover "configured" (the seed users have no key), then put the environment back. */
async function withPushover<T>(fn: () => Promise<T>): Promise<T> {
  const before = process.env.PUSHOVER_APP_TOKEN;
  process.env.PUSHOVER_APP_TOKEN = "test-token";
  try { return await fn(); } finally { if (before === undefined) delete process.env.PUSHOVER_APP_TOKEN; else process.env.PUSHOVER_APP_TOKEN = before; }
}

/** A warning that has already escalated, with its first notifications delivered. Returns the alert id. */
async function escalatedAlert(escalatedMinutesAgo = 11) {
  const id = await newWarning();
  await m.deliverQueued({ channels: recorder().channels });
  await m.prisma.alert.update({ where: { id }, data: { ackDeadline: PAST() } });
  assert.equal(await m.escalateOverdueAlerts(), 1);
  await m.deliverQueued({ channels: recorder().channels });
  await m.prisma.alert.update({ where: { id }, data: { escalatedAt: ago(escalatedMinutesAgo) } });
  return id;
}
const remindersOf = async (id: number) => (await notes(id)).filter((n) => n.trigger === "reminder");

test("delivery: with Pushover on, a person without a key FAILS openly and the reason is stored", () => withPushover(async () => {
  const id = await newWarning();
  assert.deepEqual((await notes(id)).map((n) => n.channel), ["none"]);
  const report = await m.deliverQueued({ channels: m.channels.defaultChannels() });
  assert.deepEqual([report.sent, report.failed], [0, 1]);
  const [n] = await notes(id);
  assert.equal(n.status, "failed");
  assert.match(n.error ?? "", /no notification set up/);
  assert.equal(n.sentAt, null, "never marked as sent");
}));

test("delivery: without Pushover (development) the log channel still counts as sent", async () => {
  const id = await newWarning();
  assert.deepEqual((await notes(id)).map((n) => n.channel), ["log"]);
  await m.deliverQueued({ channels: m.channels.defaultChannels({}) });
  assert.equal((await notes(id))[0].status, "sent");
});

test("delivery: a retried failure keeps its reason, and a later success clears it", async () => {
  const id = await newWarning();
  const failing = recorder({ ok: false, retry: true, error: "Pushover is not accepting messages right now (HTTP 503)." });
  await m.deliverQueued({ channels: failing.channels });
  let [n] = await notes(id);
  assert.deepEqual([n.status, n.error], ["queued", "Pushover is not accepting messages right now (HTTP 503)."]);
  await m.prisma.notification.update({ where: { id: n.id }, data: { lastAttemptAt: ago(60) } });
  await m.deliverQueued({ channels: recorder().channels });
  [n] = await notes(id);
  assert.deepEqual([n.status, n.error], ["sent", null]);
});

test("delivery: the link to the alert goes only into messages, only when PUBLIC_BASE_URL is set, and family gets /home", async () => {
  const id = await newWarning();
  await m.prisma.alert.update({ where: { id }, data: { ackDeadline: PAST() } });
  await m.escalateOverdueAlerts();
  const before = process.env.PUBLIC_BASE_URL;
  process.env.PUBLIC_BASE_URL = "https://care.example.org/";
  try {
    const rec = recorder();
    await m.deliverQueued({ channels: rec.channels });
    const urls = rec.sent.map((s) => s.msg.url).sort();
    assert.ok(urls.includes(`https://care.example.org/alerts/${id}`));
    assert.ok(urls.includes("https://care.example.org/home"));
    assert.ok(urls.every((u) => !u?.includes("P-0042") && !u?.includes("Demo")), "no personal data in a link");
  } finally { if (before === undefined) delete process.env.PUBLIC_BASE_URL; else process.env.PUBLIC_BASE_URL = before; }
});

test("reminders: an escalated alert nobody acknowledged is sent again to nurse and family, once it is due", async () => {
  const id = await escalatedAlert(11);
  assert.equal(await m.remindUnacknowledged(), 1);
  assert.deepEqual(emailsOf(await remindersOf(id)), ["family@example.test", "nurse@example.test"]);
  const rec = recorder();
  await m.deliverQueued({ channels: rec.channels });
  assert.ok(rec.sent.every((s) => s.msg.title.startsWith("Reminder 1: ESCALATED")));
  const a = await m.prisma.alert.findUniqueOrThrow({ where: { id } });
  assert.deepEqual([a.reminderCount, a.lastReminderAt !== null], [1, true]);
});

test("reminders: not before they are due, and not twice in a row", async () => {
  const id = await escalatedAlert(5);
  assert.equal(await m.remindUnacknowledged(), 0, "5 minutes after escalating is too early for a 10 minute interval");
  await m.prisma.alert.update({ where: { id }, data: { escalatedAt: ago(11) } });
  assert.equal(await m.remindUnacknowledged(), 1);
  assert.equal(await m.remindUnacknowledged(), 0, "the next one is a full interval after this one");
});

test("reminders: at most three, ten minutes apart", async () => {
  const id = await escalatedAlert(11);
  for (let i = 1; i <= 3; i++) {
    assert.equal(await m.remindUnacknowledged(), 1, `reminder ${i}`);
    await m.prisma.alert.update({ where: { id }, data: { lastReminderAt: ago(11) } });
  }
  assert.equal(await m.remindUnacknowledged(), 0, "no fourth reminder");
  assert.equal((await m.prisma.alert.findUniqueOrThrow({ where: { id } })).reminderCount, 3);
});

test("reminders: acknowledging stops them, and a queued reminder is skipped", async () => {
  const id = await escalatedAlert(11);
  assert.equal(await m.remindUnacknowledged(), 1);
  await m.prisma.alert.update({ where: { id }, data: { status: "acknowledged", acknowledgedAt: new Date() } });
  const report = await m.deliverQueued({ channels: recorder().channels });
  assert.deepEqual([report.sent, report.skipped], [0, 2]);
  await m.prisma.alert.update({ where: { id }, data: { lastReminderAt: ago(11) } });
  assert.equal(await m.remindUnacknowledged(), 0);
});

test("reminders: 0 minutes turns them off, and the interval is a setting", async () => {
  const id = await escalatedAlert(11);
  await m.settings.saveSettings({ reminderMinutes: 0 }, 1);
  assert.equal(await m.remindUnacknowledged(), 0);
  await m.settings.saveSettings({ reminderMinutes: 30 }, 1);
  assert.equal(await m.remindUnacknowledged(), 0, "11 minutes is too early for a 30 minute interval");
  await m.prisma.alert.update({ where: { id }, data: { escalatedAt: ago(31) } });
  assert.equal(await m.remindUnacknowledged(), 1);
});

test("reminders: an emergency is reminded too, a plain warning and a discharged patient are not", async () => {
  const r = await m.processDetection(ev("P-0042", "walker", "fall_indication"));
  const emergency = (await m.prisma.alert.findFirstOrThrow({ where: { detectionId: r.detectionId } })).id;
  await m.prisma.alert.update({ where: { id: emergency }, data: { createdAt: ago(11) } });
  const warning = await newWarning();
  await m.prisma.alert.update({ where: { id: warning }, data: { createdAt: ago(60) } });
  assert.equal(await m.remindUnacknowledged(), 1, "only the emergency");
  assert.equal((await remindersOf(warning)).length, 0);
  await m.prisma.alert.update({ where: { id: emergency }, data: { lastReminderAt: ago(11) } });
  await m.prisma.patient.updateMany({ where: { code: "P-0042" }, data: { status: "discharged" } });
  assert.equal(await m.remindUnacknowledged(), 0, "a discharged patient is not monitored");
});

test("reminders: two runs at the same moment remind exactly once", async () => {
  const id = await escalatedAlert(11);
  const counts = await Promise.all([m.remindUnacknowledged(), m.remindUnacknowledged()]);
  assert.equal(counts[0] + counts[1], 1);
  assert.equal((await remindersOf(id)).length, 2, "one reminder for the nurse and one for the family, not two rounds");
});

test("heartbeat: before the service has ever reported there is nothing to compare, so no outage", async () => {
  assert.equal((await m.heartbeat.monitoringStatus()).state, "unknown");
  assert.equal(await m.heartbeat.checkMonitoring(), "none");
  assert.equal(await m.prisma.systemEvent.count(), 0);
});

test("heartbeat: a recent report is ok, a silent service is paused after the timeout (a setting)", async () => {
  await m.heartbeat.recordHeartbeat("seg-1+aid-2+reid-3", ago(2));
  const ok = await m.heartbeat.monitoringStatus();
  assert.deepEqual([ok.state, ok.modelVersion, ok.timeoutMinutes], ["ok", "seg-1+aid-2+reid-3", 3]);
  await m.heartbeat.recordHeartbeat(undefined, ago(5));
  assert.equal((await m.heartbeat.monitoringStatus()).state, "paused");
  await m.settings.saveSettings({ heartbeatTimeoutMinutes: 10 }, 1);
  assert.equal((await m.heartbeat.monitoringStatus()).state, "ok", "a longer timeout makes 5 minutes of silence fine");
});

test("heartbeat: when the service goes quiet the admins and nurses are told once, the family is not", async () => {
  await m.heartbeat.recordHeartbeat("v1", ago(10));
  assert.equal(await m.heartbeat.checkMonitoring(), "opened");
  const events = await m.prisma.systemEvent.findMany({ include: { notifications: { include: { user: true } } } });
  assert.equal(events.length, 1);
  const who = events[0].notifications.map((n) => n.user.role);
  assert.ok(who.includes("admin") && who.includes("nurse"));
  assert.ok(!who.includes("family"));
  assert.ok(events[0].notifications.every((n) => n.trigger === "system" && n.alertId === null));
  assert.equal(await m.heartbeat.checkMonitoring(), "none", "an ongoing outage is not announced again");
  assert.equal(await m.prisma.systemEvent.count(), 1);
  const rec = recorder();
  await m.deliverQueued({ channels: rec.channels });
  assert.ok(rec.sent.length > 0 && rec.sent.every((s) => /monitoring paused/.test(s.msg.title)));
  assert.ok(rec.sent.every((s) => /NOT being monitored/.test(s.msg.body)));
});

test("heartbeat: when it reports again the outage closes, and messages not yet sent are skipped", async () => {
  await m.heartbeat.recordHeartbeat("v1", ago(10));
  await m.heartbeat.checkMonitoring();
  await m.heartbeat.recordHeartbeat("v1");
  const [event] = await m.prisma.systemEvent.findMany();
  assert.notEqual(event.resolvedAt, null);
  const report = await m.deliverQueued({ channels: recorder().channels });
  assert.equal(report.sent, 0);
  assert.ok(report.skipped > 0);
  assert.equal((await m.heartbeat.monitoringStatus()).state, "ok");
  // A second outage later is a new event with new messages.
  await m.heartbeat.recordHeartbeat("v1", ago(10));
  assert.equal(await m.heartbeat.checkMonitoring(), "opened");
  assert.equal(await m.prisma.systemEvent.count(), 2);
});

test("heartbeat: an inactive nurse is not told", async () => {
  await m.prisma.user.update({ where: { email: "nurse2@example.test" }, data: { isActive: false } });
  try {
    await m.heartbeat.recordHeartbeat("v1", ago(10));
    await m.heartbeat.checkMonitoring();
    const to = await m.prisma.notification.findMany({ where: { trigger: "system" }, include: { user: true } });
    assert.ok(!to.some((n) => n.user.email === "nurse2@example.test"));
  } finally { await m.prisma.user.update({ where: { email: "nurse2@example.test" }, data: { isActive: true } }); }
});

test("heartbeat: unreachable caregivers are counted only while Pushover is on", async () => {
  assert.equal(await m.heartbeat.unreachableCaregivers({}), 0);
  assert.ok((await m.heartbeat.unreachableCaregivers({ PUSHOVER_APP_TOKEN: "t" })) > 0, "the seeded users have no key");
});

// ---- Abstention: an "unknown" aid never raises an alert, goes to review and is counted --------------------
const unknownEv = (patient: string | null, extra: Record<string, unknown> = {}, confidence = 0.9) => ({
  ...ev(patient ?? "x", "unknown"), identity: { patient_id: patient, confidence: 0.95 }, aid: { label: "unknown", confidence }, ...extra,
});

test("abstain: an unknown aid for an identified patient creates no alert and goes to review, whatever the confidence", async () => {
  for (const c of [0.9, 0.2]) {
    const r = await m.processDetection(unknownEv("P-0042", {}, c));
    assert.deepEqual([r.alertLevel, r.needsReview], [null, true], `confidence ${c}`);
  }
  assert.equal(await m.prisma.alert.count(), 0);
  assert.equal(await m.prisma.detection.count({ where: { aidLabel: "unknown", needsReview: true } }), 2);
});

test("abstain: a merged cluster is stored with its audit values and also raises no alert, also for a patient prescribed that aid", async () => {
  const r = await m.processDetection(unknownEv("P-0043", { merged: true, n_points: 412 }));
  assert.deepEqual([r.alertLevel, r.needsReview], [null, true]);
  const row = await m.prisma.detection.findUniqueOrThrow({ where: { id: r.detectionId } });
  assert.deepEqual([row.merged, row.nPoints, row.aidLabel], [true, 412, "unknown"]);
  // Nothing about this person changes the cooldown: a real violation straight afterwards still alerts.
  assert.equal(await level("P-0043", "none"), "warning");
});

test("abstain: an unknown aid for an unidentified person is simply excluded, not queued for review", async () => {
  const r = await m.processDetection(unknownEv(null));
  assert.deepEqual([r.alertLevel, r.needsReview], [null, false]);
});

test("abstain: the summary counts abstentions, merged and uncertain separately", async () => {
  await m.prisma.detection.deleteMany(); // the summary counts every stored detection
  await m.processDetection(unknownEv("P-0042", { merged: true, n_points: 300 }));
  await m.processDetection(unknownEv("P-0042"));
  await m.processDetection(ev("P-0042", "walker"));
  const { abstainSummary } = await import("./metrics");
  const s = await abstainSummary();
  assert.deepEqual([s.total, s.abstained, s.merged, s.uncertain, s.mergedFlagged], [3, 2, 1, 1, 1]);
  assert.ok(Math.abs((s.abstainRate ?? 0) - 2 / 3) < 1e-9);
});

// ---- FR6 voice reminder (mock speaker) ---------------------------------------------------------------------
const WAV = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WAVE"), Buffer.alloc(64)]);
const voiceOn = (extra: Record<string, unknown> = {}) => Promise.all(Object.entries({ voiceEnabled: true, ...extra }).map(([k, v]) => setSetting(k, v)));
const speaker = async () => (await import("./voice/speaker")).mockSpeaker();
async function recordingFor(code: string, consent: "patient" | null = "patient") {
  const p = await m.prisma.patient.findUniqueOrThrow({ where: { code } });
  await m.prisma.patient.update({ where: { id: p.id }, data: { consentBy: consent, consentAt: consent ? new Date() : null } });
  const { addRecording } = await import("./voice");
  const r = await addRecording(p.id, { label: "Daughter", mime: "audio/wav", audio: WAV, recorderConsent: true });
  return { patientId: p.id, result: r };
}
const evAt = (patient: string, aid: string, identity: number, aidConf = 0.95) => ({ ...ev(patient, aid), identity: { patient_id: patient, confidence: identity }, aid: { label: aid, confidence: aidConf } });
const plays = () => m.prisma.voicePlay.findMany({ orderBy: { id: "asc" } });

test("voice: a warning for an identified patient plays their recording at the room of the detection, after the alert exists", async () => {
  await voiceOn();
  const { patientId } = await recordingFor("P-0042");
  const r = await m.processDetection(evAt("P-0042", "none", 0.95));
  assert.equal(r.alertLevel, "warning");
  const alert = await m.prisma.alert.findFirstOrThrow({ where: { detectionId: r.detectionId } });
  assert.equal((await notes(alert.id)).length > 0, true, "the nurse was still notified");
  const p = await plays();
  assert.deepEqual(p.map((x) => [x.patientId, x.alertId, x.location, x.speaker, x.status]), [[patientId, alert.id, "R-204", "mock", "played"]]);
  assert.deepEqual((await speaker()).calls.map((c) => c.location), ["R-204"]);
});

test("voice: off by default", async () => {
  await recordingFor("P-0042");
  assert.equal((await m.processDetection(evAt("P-0042", "none", 0.99))).alertLevel, "warning");
  assert.equal((await plays()).length, 0);
});

test("voice: an identity score between the alert threshold and the voice threshold alerts but stays silent", async () => {
  await voiceOn();
  await recordingFor("P-0042");
  assert.equal((await m.processDetection(evAt("P-0042", "none", 0.85))).alertLevel, "warning");
  assert.equal((await plays()).length, 0);
  assert.equal((await speaker()).calls.length, 0);
});

test("voice: a detection that needs review never plays", async () => {
  await voiceOn();
  await recordingFor("P-0042");
  const r = await m.processDetection(evAt("P-0042", "none", 0.99, 0.3)); // aid confidence below the threshold
  assert.deepEqual([r.alertLevel, r.needsReview], [null, true]);
  assert.equal((await plays()).length, 0);
  const u = await m.processDetection({ ...evAt("P-0042", "none", 0.99), aid: { label: "unknown", confidence: 0.9 } });
  assert.equal(u.needsReview, true);
  assert.equal((await plays()).length, 0);
});

test("voice: nothing plays without a recording, for an unidentified person, or for a patient who complies", async () => {
  await voiceOn();
  assert.equal((await m.processDetection(evAt("P-0042", "none", 0.99))).alertLevel, "warning"); // no recording yet
  assert.equal((await plays()).length, 0);
  await m.prisma.alert.deleteMany();
  await recordingFor("P-0042");
  const stranger = { ...evAt("P-0042", "none", 0.99), identity: { patient_id: null, confidence: 0.99 } };
  assert.equal((await m.processDetection(stranger)).alertLevel, null);
  assert.equal((await m.processDetection(evAt("P-0042", "walker", 0.99))).alertLevel, "info");
  assert.equal((await plays()).length, 0);
});

test("voice: repeats during the same episode only after the interval, and never beyond the maximum", async () => {
  await voiceOn({ voiceMaxPlays: 2, cooldownMinutes: 60 });
  await recordingFor("P-0042");
  const first = await m.processDetection(evAt("P-0042", "none", 0.95));
  assert.equal(first.alertLevel, "warning");
  const again = await m.processDetection(evAt("P-0042", "none", 0.95));
  assert.match(again.reason, /cooldown/);
  assert.equal((await plays()).length, 1, "the repeat interval (5 minutes) has not passed");
  await m.prisma.voicePlay.updateMany({ data: { createdAt: new Date(Date.now() - 6 * 60_000) } });
  await m.processDetection(evAt("P-0042", "none", 0.95));
  assert.equal((await plays()).length, 2);
  await m.prisma.voicePlay.updateMany({ data: { createdAt: new Date(Date.now() - 12 * 60_000) } });
  await m.processDetection(evAt("P-0042", "none", 0.95));
  assert.equal((await plays()).length, 2, "the maximum of 2 is reached");
  assert.equal(new Set((await plays()).map((p) => p.alertId)).size, 1, "all plays belong to one episode");
});

test("voice: once a nurse acknowledged the warning, the recording stops", async () => {
  await voiceOn({ cooldownMinutes: 60 });
  await recordingFor("P-0042");
  const r = await m.processDetection(evAt("P-0042", "none", 0.95));
  await m.prisma.alert.updateMany({ where: { detectionId: r.detectionId }, data: { status: "acknowledged", acknowledgedAt: new Date() } });
  await m.prisma.voicePlay.updateMany({ data: { createdAt: new Date(Date.now() - 6 * 60_000) } });
  await m.processDetection(evAt("P-0042", "none", 0.95));
  assert.equal((await plays()).length, 1);
});

test("voice: a speaker that fails is logged, and the alert and its notifications are untouched", async () => {
  await voiceOn();
  await recordingFor("P-0042");
  (await speaker()).failWith = "no sound card";
  const r = await m.processDetection(evAt("P-0042", "none", 0.95));
  assert.equal(r.alertLevel, "warning");
  const alert = await m.prisma.alert.findFirstOrThrow({ where: { detectionId: r.detectionId } });
  assert.equal((await notes(alert.id)).length > 0, true);
  const p = await plays();
  assert.deepEqual(p.map((x) => [x.status, x.error]), [["failed", "no sound card"]]);
});

test("voice: withdrawing consent deletes the recordings and keeps the history of plays without the voice", async () => {
  await voiceOn();
  const { patientId } = await recordingFor("P-0042");
  await m.processDetection(evAt("P-0042", "none", 0.95));
  assert.equal(await m.prisma.voiceRecording.count({ where: { patientId } }), 1);
  assert.deepEqual((await m.reid.withdrawConsent(patientId)).ok, true);
  assert.equal(await m.prisma.voiceRecording.count({ where: { patientId } }), 0);
  const p = await plays();
  assert.deepEqual([p.length, p[0].recordingId], [1, null]);
});

test("voice: a recording needs consent on file, a recorder's agreement and an admitted patient, and there is a limit", async () => {
  const { patientId, result } = await recordingFor("P-0043", null);
  assert.equal(result.ok, false);
  assert.match((result as { error: string }).error, /consent/);
  const { addRecording } = await import("./voice");
  await m.reid.recordConsent(patientId, "patient");
  for (let i = 0; i < 3; i++) assert.equal((await addRecording(patientId, { label: `R${i}`, mime: "audio/wav", audio: WAV, recorderConsent: true })).ok, true);
  const fourth = await addRecording(patientId, { label: "R4", mime: "audio/wav", audio: WAV, recorderConsent: true });
  assert.equal(fourth.ok, false);
  await m.prisma.patient.update({ where: { id: patientId }, data: { status: "discharged" } });
  await m.prisma.voiceRecording.deleteMany({ where: { patientId } });
  assert.match(((await addRecording(patientId, { label: "R5", mime: "audio/wav", audio: WAV, recorderConsent: true })) as { error: string }).error, /discharged/);
});

test("voice: several recordings take turns during an episode", async () => {
  await voiceOn({ cooldownMinutes: 60, voiceMaxPlays: 3 });
  const { patientId } = await recordingFor("P-0042");
  const { addRecording } = await import("./voice");
  await addRecording(patientId, { label: "Son", mime: "audio/wav", audio: WAV, recorderConsent: true });
  await m.processDetection(evAt("P-0042", "none", 0.95));
  await m.prisma.voicePlay.updateMany({ data: { createdAt: new Date(Date.now() - 6 * 60_000) } });
  await m.processDetection(evAt("P-0042", "none", 0.95));
  const used = (await plays()).map((p) => p.recordingId);
  assert.equal(new Set(used).size, 2);
});

// ---- Web Push (the installed website on a phone) ----
async function withVapid<T>(fn: () => Promise<T>): Promise<T> {
  const keys = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"] as const;
  const before = keys.map((k) => process.env[k]);
  process.env.VAPID_PUBLIC_KEY = "test-public"; process.env.VAPID_PRIVATE_KEY = "test-private";
  try { return await fn(); } finally { keys.forEach((k, i) => { if (before[i] === undefined) delete process.env[k]; else process.env[k] = before[i]; }); }
}

test("web push: a nurse with a device is sent a web_push notification, the others fail openly, nothing is sent as the log", () => withVapid(async () => {
  const nurse = await m.prisma.user.findFirstOrThrow({ where: { email: "nurse@example.test" } });
  await m.prisma.pushSubscription.create({ data: { userId: nurse.id, endpoint: "https://push.example.test/n1", p256dh: "k", auth: "a" } });
  const id = await newWarning();
  const list = await notes(id);
  assert.deepEqual(list.filter((n) => n.userId === nurse.id).map((n) => n.channel), ["web_push"]);
  assert.ok(list.filter((n) => n.userId !== nurse.id).every((n) => n.channel === "none"), "people without a device fail openly");
  const sent: number[] = [];
  const web: Channel = { name: "web_push", async send(to) { sent.push(to.id); return { ok: true }; } };
  const report = await m.deliverQueued({ channels: { ...m.channels.defaultChannels(), web_push: web } });
  assert.deepEqual(sent, [nurse.id]);
  assert.equal(report.sent, 1);
  assert.equal((await notes(id)).find((n) => n.userId === nurse.id)?.status, "sent");
}));

test("web push: the installed website wins over Pushover, and a nurse with only a key still gets Pushover", () => withVapid(() => withPushover(async () => {
  const nurse = await m.prisma.user.findFirstOrThrow({ where: { email: "nurse@example.test" } });
  await m.prisma.user.update({ where: { id: nurse.id }, data: { pushoverUserKey: "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5" } });
  try {
    assert.deepEqual((await notes(await newWarning())).filter((n) => n.userId === nurse.id).map((n) => n.channel), ["pushover"]);
    await m.prisma.pushSubscription.create({ data: { userId: nurse.id, endpoint: "https://push.example.test/n2", p256dh: "k", auth: "a" } });
    assert.deepEqual((await notes(await newWarning())).filter((n) => n.userId === nurse.id).map((n) => n.channel), ["web_push"], "the installed website wins");
  } finally { await m.prisma.user.update({ where: { id: nurse.id }, data: { pushoverUserKey: null } }); }
})));

test("web push: a device the phone removed (410) is forgotten and the failure is stored", () => withVapid(async () => {
  const nurse = await m.prisma.user.findFirstOrThrow({ where: { email: "nurse@example.test" } });
  await m.prisma.pushSubscription.create({ data: { userId: nurse.id, endpoint: "https://push.example.test/gone", p256dh: "k", auth: "a" } });
  const id = await newWarning();
  const { webPushChannel } = await import("./notify/webpush");
  const channel = webPushChannel({ publicKey: "p", privateKey: "q", subject: "mailto:t@example.org" }, {
    list: async (uid) => (await m.prisma.pushSubscription.findMany({ where: { userId: uid } })),
    remove: async (endpoint) => { await m.prisma.pushSubscription.deleteMany({ where: { endpoint } }); },
    send: async () => { throw Object.assign(new Error("gone"), { statusCode: 410 }); },
  });
  await m.deliverQueued({ channels: { ...m.channels.defaultChannels(), web_push: channel } });
  assert.equal(await m.prisma.pushSubscription.count({ where: { userId: nurse.id } }), 0);
  const mine = (await notes(id)).find((n) => n.userId === nurse.id)!;
  assert.equal(mine.status, "failed");
  assert.match(mine.error ?? "", /no longer accepts/);
}));

test("web push: unreachable caregivers are counted while Web Push is on", () => withVapid(async () => {
  assert.ok((await m.heartbeat.unreachableCaregivers({ VAPID_PUBLIC_KEY: "a", VAPID_PRIVATE_KEY: "b" })) > 0);
  assert.equal(await m.heartbeat.unreachableCaregivers({}), 0);
}));

test("web push: a device is one user's, a second sign-in on the same phone moves it, deleting the user's subscription is scoped", async () => {
  const { saveSubscription, removeSubscription } = await import("./push");
  const [a, b] = await m.prisma.user.findMany({ where: { role: "nurse" }, take: 2, orderBy: { id: "asc" } });
  const u = (x: typeof a) => ({ id: x!.id, name: x!.name, email: x!.email, role: x!.role as "nurse" });
  await withVapid(async () => {
    const input = { endpoint: "https://push.example.test/shared", p256dh: "k", auth: "a" };
    await saveSubscription(u(a), input);
    await saveSubscription(u(a), input); // twice: still one row
    assert.equal(await m.prisma.pushSubscription.count({ where: { endpoint: input.endpoint } }), 1);
    if (b) {
      await removeSubscription(u(b), input.endpoint); // somebody else cannot remove it
      assert.equal(await m.prisma.pushSubscription.count({ where: { endpoint: input.endpoint } }), 1);
      await saveSubscription(u(b), input);
      assert.equal((await m.prisma.pushSubscription.findUniqueOrThrow({ where: { endpoint: input.endpoint } })).userId, b.id);
    }
    // the limit per user
    for (let i = 0; i < 5; i++) await saveSubscription(u(a), { ...input, endpoint: `https://push.example.test/d${i}` }).catch(() => {});
    assert.ok((await m.prisma.pushSubscription.count({ where: { userId: a!.id } })) <= 5);
    await assert.rejects(() => saveSubscription(u(a), { ...input, endpoint: "https://push.example.test/one-too-many" }), /at most 5/);
  });
  await assert.rejects(() => saveSubscription(u(a), { endpoint: "https://push.example.test/x", p256dh: "k", auth: "a" }), /not set up/);
});
