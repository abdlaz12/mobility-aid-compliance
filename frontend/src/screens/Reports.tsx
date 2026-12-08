import { useState } from "react";
import { useAuth } from "../auth/AuthContext";
import { Button, Card, EmptyState, Notice, PageHeader } from "../components/ui";
import { addDays, mondayOf, reportCsv, todayKey, weekReport } from "../data/reports";

const th = "px-4 py-3 text-left text-xs font-semibold text-muted";
const td = "px-4 py-3 align-top";
const pct = (v: number | null) => (v === null ? "—" : `${v}%`);
const label = (k: string) => new Date(k + "T00:00:00Z").toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** FR9.3: one week at a time, for the patients the signed-in person may see. Admin and nurse only. */
export function Reports() {
  const { user } = useAuth();
  const lastComplete = mondayOf(addDays(todayKey(), -7));
  const [start, setStart] = useState(lastComplete);
  if (!user) return null;
  const report = weekReport(user.role, user.id, start);
  if (!report) return null;
  const download = () => {
    const url = URL.createObjectURL(new Blob([reportCsv(report)], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url; a.download = `weekly-report-${report.start}.csv`; a.click();
    URL.revokeObjectURL(url);
  };
  const s = report.summary;
  const tiles: [string, string][] = [
    ["Compliance", pct(s.rate)], ["Alerts", String(s.alerts)], ["Escalated", String(s.escalated)], ["Emergencies", String(s.emergencies)],
    ["Monitoring outages", s.outages ? `${s.outages} (${s.outageMinutes} min)` : "None"],
  ];

  return (
    <>
      <PageHeader eyebrow="Reports" title="Weekly report" description={`${label(report.start)} to ${label(report.end)} (Monday to Sunday)`}
        action={<Button variant="secondary" onClick={download}>Download CSV</Button>} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Button variant="secondary" onClick={() => setStart(addDays(start, -7))}>‹ Previous week</Button>
        <Button variant="secondary" onClick={() => setStart(addDays(start, 7))} disabled={start >= lastComplete}>Next week ›</Button>
      </div>
      <dl className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-5">
        {tiles.map(([k, v]) => <Card key={k} as="div" className="!p-4"><dt className="text-xs font-semibold text-muted">{k}</dt><dd className="mt-1 text-xl font-bold">{v}</dd></Card>)}
      </dl>
      {report.rows.length === 0 ? <EmptyState title="No patients to report on.">Patients assigned to you will appear here.</EmptyState> : (
        <>
          <div className="hidden overflow-hidden rounded-xl border border-border bg-surface md:block">
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">Weekly report per patient</caption>
              <thead className="bg-surface-subtle"><tr>{["Patient", "Compliance", "Observations judged", "Alerts", "Escalated", "Acknowledged", "Median time to acknowledge"].map((h) => <th key={h} scope="col" className={th}>{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-border">
                {report.rows.map((r) => (
                  <tr key={r.patient.id}>
                    <th scope="row" className={`${td} text-left font-semibold`}>{r.patient.code}<span className="block text-xs font-normal text-muted">{r.patient.initials}</span></th>
                    <td className={td}>{pct(r.rate)}</td><td className={td}>{r.compliant + r.nonCompliant}</td><td className={td}>{r.alerts}</td><td className={td}>{r.escalated}</td>
                    <td className={td}>{r.acknowledged} of {r.alerts}</td><td className={td}>{r.medianMinutes === null ? "—" : `${r.medianMinutes} min`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="grid gap-3 md:hidden">
            {report.rows.map((r) => (
              <li key={r.patient.id} className="grid gap-1 rounded-xl border border-border bg-surface p-4 text-sm">
                <b>{r.patient.code} · {r.patient.initials}</b>
                <span>Compliance {pct(r.rate)} of {r.compliant + r.nonCompliant} observations</span>
                <span>{r.alerts} alerts, {r.escalated} escalated, {r.acknowledged} acknowledged</span>
                <span className="text-muted">Median time to acknowledge: {r.medianMinutes === null ? "—" : `${r.medianMinutes} min`}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="mt-5"><Notice title="About these numbers">Only detections with enough confidence, made while a prescription was in force, are judged. The others are left out of the percentage instead of counted as failures. This page is built when you open it; nothing is sent automatically yet.</Notice></div>
    </>
  );
}
