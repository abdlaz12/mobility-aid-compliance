import { handle, readJson } from "@/lib/http";
import { createPatient, HttpError, listPatientDetails, listPatients, requireApiUser } from "@/lib/dal";
import { parseNewPatient } from "@/lib/patient-input";

/**
 * GET /api/patients: admin all, nurse assigned, family own (active patients).
 * GET /api/patients?detail=1 (admin only): every patient including discharged, with consent, ReID counts,
 * prescription history and caregivers, for the admin screens.
 */
export async function GET(request: Request) {
  return handle(async () => {
    const user = await requireApiUser();
    const detail = new URL(request.url).searchParams.get("detail");
    if (detail !== null && detail !== "1") throw new HttpError(400, "detail must be 1");
    return { patients: detail === "1" ? await listPatientDetails(user) : await listPatients(user) };
  });
}

/** POST /api/patients: register a patient (admin). */
export async function POST(request: Request) {
  return handle(async () => {
    const user = await requireApiUser();
    if (user.role !== "admin") throw new HttpError(403, "Not allowed for your role");
    const parsed = parseNewPatient(await readJson(request));
    if (!parsed.ok) throw new HttpError(400, parsed.error);
    return { patient: await createPatient(user, parsed.value) };
  }, 201);
}
