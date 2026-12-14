import { handle, readJson } from "@/lib/http";
import { assertRole, HttpError, requireApiUser } from "@/lib/dal";
import { prisma } from "@/lib/prisma";
import { addRecording, deleteRecordings, listRecordings } from "@/lib/voice";
import { MAX_AUDIO_BYTES, parseNewRecording } from "@/lib/voice/audio";

type Ctx = { params: Promise<{ id: string }> };
const idOf = (raw: string) => {
  if (!/^\d{1,9}$/.test(raw)) throw new HttpError(404, "Patient not found");
  return Number(raw);
};
async function adminFor(raw: string) {
  assertRole(await requireApiUser(), ["admin"]);
  const id = idOf(raw);
  if (!(await prisma.patient.findUnique({ where: { id }, select: { id: true } }))) throw new HttpError(404, "Patient not found");
  return id;
}

/** GET /api/patients/{id}/voice: the patient's recordings (metadata only) and the latest plays (admin only). */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return handle(async () => listRecordings(await adminFor(id)));
}

/** POST /api/patients/{id}/voice: {label, mime, data (base64), recorderConsent: true}. Needs the patient's consent on file. */
export async function POST(request: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return handle(async () => {
    const patientId = await adminFor(id);
    if (Number(request.headers.get("content-length") ?? 0) > MAX_AUDIO_BYTES * 2) throw new HttpError(413, "The recording is too large.");
    const parsed = parseNewRecording(await readJson(request));
    if (!parsed.ok) throw new HttpError(400, parsed.error);
    const r = await addRecording(patientId, parsed.value);
    if (!r.ok) throw new HttpError(r.status, r.error);
    return { id: r.id };
  }, 201);
}

/** DELETE /api/patients/{id}/voice[?recordingId=n]: one recording, or all of the patient's. */
export async function DELETE(request: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return handle(async () => {
    const patientId = await adminFor(id);
    const raw = new URL(request.url).searchParams.get("recordingId");
    if (raw !== null && !/^\d{1,9}$/.test(raw)) throw new HttpError(400, "recordingId must be a whole number");
    const r = await deleteRecordings(patientId, raw === null ? undefined : Number(raw));
    if (!r.ok) throw new HttpError(r.status, r.error);
    return { deleted: r.deleted };
  });
}
