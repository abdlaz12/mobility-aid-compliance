import { handle } from "@/lib/http";
import { getSystemStatus, requireApiUser } from "@/lib/dal";

/** GET /api/system/status: is monitoring running? `monitoring` is ok, paused or unknown. More detail for the care team. */
export async function GET() {
  return handle(async () => getSystemStatus(await requireApiUser()));
}
