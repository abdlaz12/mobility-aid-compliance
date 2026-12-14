// Validation of an uploaded recording. The audio arrives as base64 in a JSON body, like every other write in the API.

export const MAX_AUDIO_BYTES = 2 * 1024 * 1024; // 2 MB: a reminder of a few seconds, not a recording of a conversation
export const MAX_RECORDINGS_PER_PATIENT = 3;
const TYPES = ["audio/mpeg", "audio/wav", "audio/x-wav", "audio/ogg", "audio/webm", "audio/mp4"] as const;

type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/** What the first bytes say the file is, so a renamed image or script is not stored as audio. */
export function sniff(b: Uint8Array): string | null {
  const s = (from: number, text: string) => text.split("").every((c, i) => b[from + i] === c.charCodeAt(0));
  if (b.length < 12) return null;
  if (s(0, "RIFF") && s(8, "WAVE")) return "audio/wav";
  if (s(0, "OggS")) return "audio/ogg";
  if (s(0, "ID3") || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return "audio/mpeg";
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "audio/webm";
  if (s(4, "ftyp")) return "audio/mp4";
  return null;
}

export type NewRecording = { label: string; mime: string; audio: Buffer; recorderConsent: true };

export function parseNewRecording(raw: Record<string, unknown>): Result<NewRecording> {
  const label = typeof raw.label === "string" ? raw.label.trim() : "";
  if (label.length < 1 || label.length > 60) return fail("Label is required (up to 60 characters). Use the relationship, for example Daughter, not a full name.");
  if (raw.recorderConsent !== true) return fail("The person who made the recording must have agreed to its use (recorderConsent: true).");
  const mime = typeof raw.mime === "string" ? raw.mime.toLowerCase() : "";
  if (!(TYPES as readonly string[]).includes(mime)) return fail(`mime must be one of ${TYPES.join(", ")}.`);
  const data = typeof raw.data === "string" ? raw.data : "";
  if (!data || data.length > Math.ceil((MAX_AUDIO_BYTES * 4) / 3) + 8 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 !== 0) {
    return fail(`data must be base64 audio of at most ${MAX_AUDIO_BYTES / (1024 * 1024)} MB.`);
  }
  const audio = Buffer.from(data, "base64");
  if (audio.length === 0 || audio.length > MAX_AUDIO_BYTES) return fail(`The recording must be between 1 byte and ${MAX_AUDIO_BYTES / (1024 * 1024)} MB.`);
  const kind = sniff(audio);
  const family = (m: string) => (m === "audio/x-wav" ? "audio/wav" : m);
  if (!kind || kind !== family(mime)) return fail("The file does not look like the audio type it says it is.");
  return { ok: true, value: { label, mime, audio, recorderConsent: true } };
}
