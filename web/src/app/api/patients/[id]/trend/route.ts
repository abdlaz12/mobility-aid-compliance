import { handle } from "@/lib/http";
import { HttpError, requireApiUser } from "@/lib/dal";
import { patientTrend } from "@/lib/reports";

/** GET /api/patients/{id}/trend?days=14: compliance per local day (family: alert counts only). FR9.4. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return handle(async () => {
    const user = await requireApiUser();
    if (!/^\d{1,9}$/.test(id)) throw new HttpError(404, "Patient not found");
    return patientTrend(user, Number(id), new URL(req.url).searchParams.get("days"));
  });
}
