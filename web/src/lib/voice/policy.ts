// FR6 (stretch): when may the recorded voice of a loved one be played? A pure function, so every rule is testable.
// A wrong voice played to a patient is worse than a wrong alert to a nurse, so each rule below errs towards silence.

export type VoiceInput = {
  enabled: boolean;
  /** The detection went to manual review (low confidence, unknown aid ...). It never plays. */
  needsReview: boolean;
  patientActive: boolean;
  /** Consent of the patient (or substitute) is on file. */
  consent: boolean;
  hasRecording: boolean;
  identityConfidence: number;
  /** The alert threshold. Playback is never allowed below it, whatever the voice threshold says. */
  identityThreshold: number;
  voiceThreshold: number;
  /** The open episode: an alert for this patient that nobody has acknowledged yet. null when there is none. */
  episode: { status: string; level: string; plays: number; lastPlayAt: Date | null } | null;
  maxPlays: number;
  repeatMinutes: number;
  now: Date;
};

export type VoiceDecision = { play: true } | { play: false; reason: string };

export function evaluateVoice(i: VoiceInput): VoiceDecision {
  if (!i.enabled) return { play: false, reason: "voice reminders are off" };
  if (i.needsReview) return { play: false, reason: "detection needs review" };
  if (!i.patientActive) return { play: false, reason: "patient discharged" };
  if (!i.consent) return { play: false, reason: "no consent on file" };
  if (!i.hasRecording) return { play: false, reason: "no recording" };
  const threshold = Math.max(i.voiceThreshold, i.identityThreshold);
  if (i.identityConfidence < threshold) return { play: false, reason: "identity score below the voice threshold" };
  // Only an open episode: a nurse who acknowledged the alert has taken over, and a closed one is over.
  if (!i.episode || i.episode.status !== "pending" || !["warning", "escalated"].includes(i.episode.level)) {
    return { play: false, reason: "no open warning for this patient" };
  }
  if (i.episode.plays >= i.maxPlays) return { play: false, reason: "maximum plays reached" };
  if (i.episode.lastPlayAt && i.now.getTime() - i.episode.lastPlayAt.getTime() < i.repeatMinutes * 60_000) {
    return { play: false, reason: "repeat interval not over" };
  }
  return { play: true };
}
