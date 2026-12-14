// Shapes of the data, the same as the backend API returns (see docs/api.md), so that replacing the mock
// data with real calls later changes nothing in the screens. Times are ISO strings in UTC.
export type Role = "admin" | "nurse" | "family";
export type SessionUser = { id: number; name: string; email: string; role: Role };

export type Level = "info" | "warning" | "escalated" | "emergency";
export type AlertStatus = "pending" | "acknowledged" | "closed";
export type PatientState = "emergency" | "escalated" | "warning" | "ok" | "no_data";

export type Alert = {
  id: number; level: Level; status: AlertStatus; createdAt: string; ackDeadline: string | null;
  escalatedAt: string | null; acknowledgedAt: string | null; closedAt: string | null;
  patient: { id: number; code: string; name: string; initials: string };
  detection: { roomId: string; aidLabel: string; aidConfidence: number; timestamp: string };
  acknowledgedBy: { name: string } | null;
  /** Reminders sent while nobody acknowledged an escalated or emergency alert (the backend sends at most 3). */
  reminderCount: number; lastReminderAt: string | null;
};
export type PatientCard = {
  id: number; code: string; name: string; initials: string; room: string | null; prescribedAid: string | null;
  pendingAlerts: number; state: PatientState; lastDetection: { aidLabel: string; roomId: string; timestamp: string } | null;
};
export type ReviewItem = {
  id: number; roomId: string; aidLabel: string; aidConfidence: number; identityConfidence: number; timestamp: string;
  patient: { code: string; initials: string } | null;
};
export type Delivery = { channel: "log" | "pushover" | "none"; status: "queued" | "sent" | "failed" | "skipped"; attempts: number };
// The backend does not yet say WHO each delivery went to (docs/frontend-backlog.md, B). The design shows it, so the mock has it.
export type DeliveryRow = Delivery & { recipient: { name: string; role: "nurse" | "family" }; trigger: "intake" | "escalation" | "reminder"; /** Why the last attempt failed. For the care team only, never for family. */ error?: string | null };
/** Is monitoring running? `paused`: the detection service stopped reporting. `unknown`: it has never reported. */
export type Monitoring = { state: "ok" | "paused" | "unknown"; lastSeenAt: string | null; /** The detections come from a simulation or from stand-in models, not from real models. */ simulated?: boolean };
export type DetectionRow = {
  id: number; patientId: number | null; roomId: string; aidLabel: string; aidConfidence: number; identityConfidence: number;
  timestamp: string; needsReview: boolean;
};
export type Settings = {
  identityConfidenceThreshold: number; aidConfidenceThreshold: number; cooldownMinutes: number; ackTimeoutMinutes: number; reminderMinutes: number; heartbeatTimeoutMinutes: number;
  /** FR6 (stretch): the recorded voice of a loved one on the corridor speaker. */
  voiceEnabled: boolean; voiceIdentityThreshold: number; voiceRepeatMinutes: number; voiceMaxPlays: number;
  routing: { warning: ("nurse" | "family")[]; escalated: ("nurse" | "family")[]; emergency: ("nurse" | "family")[] };
};
/** A recording of a person close to the patient. The audio itself is never part of a list. */
export type VoiceRecording = { id: number; label: string; mime: string; sizeBytes: number; createdAt: string; plays: number };
/** That a reminder was played (or failed) for an alert. Never says which recording or whose voice. */
export type VoicePlay = { at: string; location: string; status: "played" | "failed"; error?: string | null };
export type UserRow = { id: number; name: string; email: string; role: Role; isActive: boolean; patientCount: number; hasPushoverKey: boolean };
export type ReidSample = { id: number; aid: string; isAssisted: boolean; embeddingRef: string; createdAt: string };
export type PatientAdmin = {
  id: number; code: string; name: string; initials: string; age: number | null; status: "active" | "discharged";
  room: string | null; prescribedAid: string | null;
  consent: { by: "patient" | "substitute"; at: string } | null; reid: { sampleCount: number; lastAddedAt: string | null };
  prescriptions: { aid: string; validFrom: string; validTo: string | null }[];
  contacts: { id: number; type: "nurse" | "family"; name: string; email: string }[];
};
