import { NextResponse } from "next/server";
import { handle } from "@/lib/http";
import { HttpError, requireApiUser } from "@/lib/dal";
import { weeklyReport, weeklyReportCsv } from "@/lib/reports";

/** GET /api/reports/weekly?week=YYYY-MM-DD&format=csv: one week, Monday to Sunday, for the patients the user may see. FR9.3. */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const format = q.get("format");
  if (format !== null && format !== "json" && format !== "csv") return NextResponse.json({ error: "format must be json or csv" }, { status: 400 });
  if (format === "csv") {
    try {
      const report = await weeklyReport(await requireApiUser(), q.get("week"));
      return new NextResponse(weeklyReportCsv(report), {
        headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="weekly-report-${report.week.start}.csv"`, "Cache-Control": "no-store" },
      });
    } catch (e) {
      if (e instanceof HttpError) return NextResponse.json({ error: e.message }, { status: e.status });
      throw e;
    }
  }
  return handle(async () => weeklyReport(await requireApiUser(), q.get("week")));
}
