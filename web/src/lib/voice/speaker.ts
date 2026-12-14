// The speaker is an output device behind one small interface (FR6, docs/decisions.md 2026-12-02). Only a mock exists:
// it records the call and plays nothing. A real device is a new class with the same `play`, chosen by VOICE_SPEAKER.

export type PlayableRecording = { id: number; mime: string; sizeBytes: number; audio: Uint8Array };
export type PlayResult = { ok: true } | { ok: false; error: string };

export interface Speaker {
  readonly name: string;
  /** Play the recording at the place where the speaker is (the room or hallway of the detection). */
  play(recording: PlayableRecording, location: string): Promise<PlayResult>;
}

export type MockCall = { recordingId: number; location: string; bytes: number; at: Date };

/** Remembers the last calls and can be told to fail, so the tests and the demo can see what would have been played. */
export class MockSpeaker implements Speaker {
  readonly name = "mock";
  calls: MockCall[] = [];
  failWith: string | null = null;

  async play(recording: PlayableRecording, location: string): Promise<PlayResult> {
    if (this.failWith) return { ok: false, error: this.failWith };
    this.calls.push({ recordingId: recording.id, location, bytes: recording.sizeBytes, at: new Date() });
    if (this.calls.length > 200) this.calls.shift();
    console.info(`[voice:mock] would play recording ${recording.id} (${recording.sizeBytes} bytes) at ${location}`);
    return { ok: true };
  }
}

const g = globalThis as unknown as { __mockSpeaker?: MockSpeaker };

/** One speaker per process (a global, because Next.js reloads modules in development). */
export function getSpeaker(env: Record<string, string | undefined> = process.env): Speaker | null {
  const kind = (env.VOICE_SPEAKER ?? "mock").toLowerCase();
  if (kind === "off" || kind === "none") return null;
  if (kind !== "mock") throw new Error(`Unknown VOICE_SPEAKER "${kind}". Only "mock" and "off" exist; no hardware is connected.`);
  return (g.__mockSpeaker ??= new MockSpeaker());
}

/** For tests and the demo: the mock speaker, created if needed. */
export function mockSpeaker(): MockSpeaker {
  return (g.__mockSpeaker ??= new MockSpeaker());
}
