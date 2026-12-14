// FR6 (stretch, mock speaker): recordings of a person close to the patient, and playing them while a warning is open.
// Design and risks: docs/decisions.md (2026-12-02 and 2026-12-14). Recordings are personal data: admin only, never in an
// alert or history response, deleted with the consent and with the discharge (like ReID samples).
import { prisma } from "@/lib/prisma";
import type { Settings } from "@/lib/settings";
import { evaluateVoice } from "@/lib/voice/policy";
import { getSpeaker } from "@/lib/voice/speaker";
import { MAX_RECORDINGS_PER_PATIENT, type NewRecording } from "@/lib/voice/audio";
import type { Failure } from "@/lib/reid";

const fail = (status: Failure["status"], error: string): Failure => ({ ok: false, status, error });
const SPEAKER_TIMEOUT_MS = 2000; // a stuck speaker must never hold up intake

/** What the admin sees: metadata only, never the audio. */
export async function listRecordings(patientId: number) {
  const rows = await prisma.voiceRecording.findMany({
    where: { patientId }, orderBy: { id: "asc" },
    select: { id: true, label: true, mime: true, sizeBytes: true, recorderConsentAt: true, createdAt: true, _count: { select: { plays: true } } },
  });
  const plays = await prisma.voicePlay.findMany({ where: { patientId }, orderBy: { id: "desc" }, take: 10, select: { id: true, alertId: true, location: true, speaker: true, status: true, error: true, createdAt: true } });
  return { recordings: rows.map(({ _count, ...r }) => ({ ...r, plays: _count.plays })), recentPlays: plays, maxRecordings: MAX_RECORDINGS_PER_PATIENT };
}

export async function addRecording(patientId: number, input: NewRecording): Promise<{ ok: true; id: number } | Failure> {
  const p = await prisma.patient.findUnique({ where: { id: patientId }, select: { status: true, consentBy: true } });
  if (!p) return fail(404, "Patient not found");
  if (p.status !== "active") return fail(409, "A discharged patient cannot have recordings. Reactivate the patient first.");
  if (!p.consentBy) return fail(409, "Record the patient's consent before adding a voice recording.");
  if ((await prisma.voiceRecording.count({ where: { patientId } })) >= MAX_RECORDINGS_PER_PATIENT) return fail(409, `A patient can have at most ${MAX_RECORDINGS_PER_PATIENT} recordings. Delete one first.`);
  const row = await prisma.voiceRecording.create({
    data: { patientId, label: input.label, mime: input.mime, sizeBytes: input.audio.length, audio: new Uint8Array(input.audio), recorderConsentAt: new Date() },
    select: { id: true },
  });
  return { ok: true, id: row.id };
}

/** One recording, or all of the patient's. */
export async function deleteRecordings(patientId: number, recordingId?: number): Promise<{ ok: true; deleted: number } | Failure> {
  const p = await prisma.patient.findUnique({ where: { id: patientId }, select: { id: true } });
  if (!p) return fail(404, "Patient not found");
  const { count } = await prisma.voiceRecording.deleteMany({ where: { patientId, ...(recordingId !== undefined ? { id: recordingId } : {}) } });
  if (recordingId !== undefined && count === 0) return fail(404, "Recording not found");
  return { ok: true, deleted: count };
}

export async function getRecordingAudio(patientId: number, recordingId: number): Promise<{ mime: string; audio: Uint8Array } | null> {
  const r = await prisma.voiceRecording.findFirst({ where: { id: recordingId, patientId }, select: { mime: true, audio: true } });
  return r ? { mime: r.mime, audio: r.audio } : null;
}

/** For the alert detail (care team): that a reminder was played, where and when. Never which recording or whose voice. */
export async function playsForAlert(alertId: number) {
  return prisma.voicePlay.findMany({ where: { alertId }, orderBy: { id: "asc" }, select: { createdAt: true, location: true, status: true, error: true } });
}

export type VoiceContext = {
  patientId: number;
  detectionId: number;
  /** The open warning this detection belongs to (the alert it just created, or the one it was suppressed by). */
  alertId: number | null;
  identityConfidence: number;
  needsReview: boolean;
  location: string;
  settings: Settings;
  now?: Date;
};

/** Plays the patient's recording when every rule allows it. Never throws: an alert must not depend on a speaker. */
export async function maybePlayVoice(ctx: VoiceContext): Promise<{ played: boolean; reason: string }> {
  try {
    if (!ctx.settings.voiceEnabled) return { played: false, reason: "voice reminders are off" };
    const speaker = getSpeaker();
    if (!speaker) return { played: false, reason: "no speaker configured" };
    const [patient, recordings] = await Promise.all([
      prisma.patient.findUnique({ where: { id: ctx.patientId }, select: { status: true, consentBy: true } }),
      prisma.voiceRecording.findMany({ where: { patientId: ctx.patientId }, orderBy: { id: "asc" }, select: { id: true, mime: true, sizeBytes: true, audio: true } }),
    ]);
    const alert = ctx.alertId === null ? null : await prisma.alert.findUnique({ where: { id: ctx.alertId }, select: { status: true, level: true } });
    const past = ctx.alertId === null ? [] : await prisma.voicePlay.findMany({ where: { alertId: ctx.alertId }, orderBy: { id: "desc" }, select: { createdAt: true } });
    const now = ctx.now ?? new Date();
    const decision = evaluateVoice({
      enabled: ctx.settings.voiceEnabled, needsReview: ctx.needsReview, patientActive: patient?.status === "active", consent: !!patient?.consentBy,
      hasRecording: recordings.length > 0, identityConfidence: ctx.identityConfidence, identityThreshold: ctx.settings.identityConfidenceThreshold,
      voiceThreshold: ctx.settings.voiceIdentityThreshold,
      episode: alert ? { status: alert.status, level: alert.level, plays: past.length, lastPlayAt: past[0]?.createdAt ?? null } : null,
      maxPlays: ctx.settings.voiceMaxPlays, repeatMinutes: ctx.settings.voiceRepeatMinutes, now,
    });
    if (!decision.play) return { played: false, reason: decision.reason };

    const rec = recordings[past.length % recordings.length]; // several recordings take turns, so the same words are not repeated
    const result = await Promise.race([
      speaker.play({ id: rec.id, mime: rec.mime, sizeBytes: rec.sizeBytes, audio: rec.audio }, ctx.location),
      new Promise<{ ok: false; error: string }>((resolve) => setTimeout(() => resolve({ ok: false, error: "the speaker did not answer in time" }), SPEAKER_TIMEOUT_MS)),
    ]);
    await prisma.voicePlay.create({
      data: {
        patientId: ctx.patientId, alertId: ctx.alertId, detectionId: ctx.detectionId, recordingId: rec.id, location: ctx.location, speaker: speaker.name,
        status: result.ok ? "played" : "failed", error: result.ok ? null : result.error.slice(0, 200), identityConfidence: ctx.identityConfidence, createdAt: now,
      },
    });
    return { played: result.ok, reason: result.ok ? "played" : result.error };
  } catch (e) {
    console.error("[voice] failed:", e instanceof Error ? e.message : e);
    return { played: false, reason: "error" };
  }
}

