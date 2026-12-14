import { handle } from "@/lib/http";
import { assertRole, HttpError, requireApiUser } from "@/lib/dal";
import { abstainSummary } from "@/lib/metrics";

/** GET /api/metrics/abstain?since=<ISO time>: how many events were abstentions (label unknown), merged or uncertain (admin only). */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  return handle(async () => {
    assertRole(await requireApiUser(), ["admin"]);
    const sinceRaw = q.get("since");
    const since = sinceRaw ? new Date(sinceRaw) : undefined;
    if (since && Number.isNaN(since.getTime())) throw new HttpError(400, "since must be an ISO date and time");
    return abstainSummary({ since });
  });
}
