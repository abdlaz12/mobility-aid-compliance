import { NextResponse } from "next/server";
import { assertRole, HttpError, requireApiUser } from "@/lib/dal";
import { getRecordingAudio } from "@/lib/voice";

/** GET /api/patients/{id}/voice/{recordingId}/audio: the audio itself, to preview it (admin only, never cached). */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string; recordingId: string }> }) {
  const { id, recordingId } = await ctx.params;
  try {
    assertRole(await requireApiUser(), ["admin"]);
    if (!/^\d{1,9}$/.test(id) || !/^\d{1,9}$/.test(recordingId)) throw new HttpError(404, "Recording not found");
    const r = await getRecordingAudio(Number(id), Number(recordingId));
    if (!r) throw new HttpError(404, "Recording not found");
    return new NextResponse(Buffer.from(r.audio), { headers: { "Content-Type": r.mime, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  } catch (e) {
    if (e instanceof HttpError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
