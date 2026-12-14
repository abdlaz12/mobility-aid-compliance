import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateVoice, type VoiceInput } from "./voice/policy";
import { parseNewRecording, sniff, MAX_AUDIO_BYTES } from "./voice/audio";
import { MockSpeaker, getSpeaker } from "./voice/speaker";
import { DEFAULTS, resolveSettings, parseSettingsUpdate, SETTING_KEYS } from "./settings";

const NOW = new Date("2026-12-14T12:00:00Z");
const base: VoiceInput = {
  enabled: true, needsReview: false, patientActive: true, consent: true, hasRecording: true,
  identityConfidence: 0.95, identityThreshold: 0.8, voiceThreshold: 0.9,
  episode: { status: "pending", level: "warning", plays: 0, lastPlayAt: null }, maxPlays: 3, repeatMinutes: 5, now: NOW,
};
const why = (o: Partial<VoiceInput>) => { const d = evaluateVoice({ ...base, ...o }); return d.play ? "play" : d.reason; };

test("voice policy: plays when every rule allows it", () => assert.equal(why({}), "play"));

test("voice policy: each rule errs towards silence", () => {
  assert.equal(why({ enabled: false }), "voice reminders are off");
  assert.equal(why({ needsReview: true }), "detection needs review");
  assert.equal(why({ patientActive: false }), "patient discharged");
  assert.equal(why({ consent: false }), "no consent on file");
  assert.equal(why({ hasRecording: false }), "no recording");
  assert.equal(why({ episode: null }), "no open warning for this patient");
});

test("voice policy: the identity score must reach the voice threshold, which can never be lower than the alert threshold", () => {
  assert.equal(why({ identityConfidence: 0.89 }), "identity score below the voice threshold");
  assert.equal(why({ identityConfidence: 0.9 }), "play");
  // An alert threshold raised above the voice threshold wins: a stricter alert rule is never loosened by the voice one.
  assert.equal(why({ identityThreshold: 0.97, voiceThreshold: 0.5, identityConfidence: 0.95 }), "identity score below the voice threshold");
  assert.equal(why({ identityThreshold: 0.5, voiceThreshold: 0.5, identityConfidence: 0.5 }), "play");
});

test("voice policy: only an open, unacknowledged warning plays", () => {
  for (const status of ["acknowledged", "closed"]) assert.equal(why({ episode: { status, level: "warning", plays: 0, lastPlayAt: null } }), "no open warning for this patient");
  assert.equal(why({ episode: { status: "pending", level: "info", plays: 0, lastPlayAt: null } }), "no open warning for this patient");
  assert.equal(why({ episode: { status: "pending", level: "emergency", plays: 0, lastPlayAt: null } }), "no open warning for this patient", "a fall is for people, not for a recording");
  assert.equal(why({ episode: { status: "pending", level: "escalated", plays: 1, lastPlayAt: new Date(NOW.getTime() - 6 * 60_000) } }), "play");
});

test("voice policy: repeat interval and maximum", () => {
  const at = (minutes: number, plays: number) => ({ episode: { status: "pending", level: "warning", plays, lastPlayAt: new Date(NOW.getTime() - minutes * 60_000) } });
  assert.equal(why(at(4.9, 1)), "repeat interval not over");
  assert.equal(why(at(5, 1)), "play");
  assert.equal(why(at(60, 3)), "maximum plays reached");
  assert.equal(why({ ...at(60, 1), maxPlays: 2 }), "play");
});

test("audio: a real-looking file is accepted, junk and wrong claims are refused", () => {
  const wav = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WAVE"), Buffer.alloc(32)]);
  const ok = parseNewRecording({ label: " Daughter ", mime: "audio/wav", data: wav.toString("base64"), recorderConsent: true });
  assert.equal(ok.ok && ok.value.label, "Daughter");
  assert.equal(sniff(new Uint8Array(wav)), "audio/wav");
  const bad = (o: Record<string, unknown>) => { const r = parseNewRecording({ label: "Son", mime: "audio/wav", data: wav.toString("base64"), recorderConsent: true, ...o }); return r.ok ? "ok" : r.error; };
  assert.match(bad({ recorderConsent: false }), /agreed/);
  assert.match(bad({ recorderConsent: undefined }), /agreed/);
  assert.match(bad({ label: "" }), /Label/);
  assert.match(bad({ label: "x".repeat(61) }), /Label/);
  assert.match(bad({ mime: "image/png" }), /mime/);
  assert.match(bad({ mime: "audio/mpeg" }), /does not look like/, "a wav file claiming to be mp3");
  assert.match(bad({ data: Buffer.from("<script>alert(1)</script>....").toString("base64") }), /does not look like/);
  assert.match(bad({ data: "not base64!" }), /base64/);
  assert.match(bad({ data: "" }), /base64/);
  assert.match(bad({ data: Buffer.alloc(MAX_AUDIO_BYTES + 1, 1).toString("base64") }), /base64|between/);
});

test("speaker: the mock records calls and can fail; an unknown kind is an error, off is no speaker", async () => {
  const s = new MockSpeaker();
  assert.deepEqual(await s.play({ id: 1, mime: "audio/wav", sizeBytes: 9, audio: new Uint8Array(9) }, "H-2"), { ok: true });
  assert.deepEqual(s.calls.map((c) => [c.recordingId, c.location]), [[1, "H-2"]]);
  s.failWith = "no sound card";
  assert.deepEqual(await s.play({ id: 1, mime: "audio/wav", sizeBytes: 9, audio: new Uint8Array(9) }, "H-2"), { ok: false, error: "no sound card" });
  assert.equal(getSpeaker({ VOICE_SPEAKER: "off" }), null);
  assert.throws(() => getSpeaker({ VOICE_SPEAKER: "bluetooth" }), /Unknown VOICE_SPEAKER/);
  assert.equal(getSpeaker({})?.name, "mock");
});

test("settings: voice defaults are off and cautious, the environment and the database can change them", () => {
  assert.deepEqual([DEFAULTS.voiceEnabled, DEFAULTS.voiceIdentityThreshold, DEFAULTS.voiceRepeatMinutes, DEFAULTS.voiceMaxPlays], [false, 0.9, 5, 3]);
  assert.equal(resolveSettings([], { VOICE_ENABLED: "true" }).voiceEnabled, true);
  assert.equal(resolveSettings([{ key: "voiceEnabled", value: "false" }], { VOICE_ENABLED: "true" }).voiceEnabled, false, "database beats environment");
  assert.equal(resolveSettings([{ key: "voiceMaxPlays", value: "99" }], {}).voiceMaxPlays, 3, "a stored value out of range is ignored");
  assert.ok(["voiceEnabled", "voiceMaxPlays", "reminderMinutes", "heartbeatTimeoutMinutes", "routing"].every((k) => SETTING_KEYS.includes(k)));
});

test("settings: updates are validated", () => {
  assert.equal(parseSettingsUpdate({ voiceEnabled: true, voiceMaxPlays: 2 }).ok, true);
  for (const bad of [{ voiceEnabled: "yes" }, { voiceEnabled: 1 }, { voiceMaxPlays: 0 }, { voiceMaxPlays: 11 }, { voiceRepeatMinutes: 0 }, { voiceIdentityThreshold: 1.1 }]) {
    assert.equal(parseSettingsUpdate(bad).ok, false, JSON.stringify(bad));
  }
});
