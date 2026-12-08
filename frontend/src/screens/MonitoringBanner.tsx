import { useAuth } from "../auth/AuthContext";
import { Notice } from "../components/ui";
import { useData } from "../data/store";
import { time } from "../lib/format";

/** The one failure that would otherwise be silent: when the detection service stops reporting, nobody is being monitored. */
export function MonitoringBanner() {
  const { user } = useAuth();
  const { monitoring } = useData();
  if (!user || monitoring.state === "ok") return null;
  const care = user.role !== "family";
  if (monitoring.state === "unknown") {
    return care && user.role === "admin"
      ? <Notice tone="info" title="The detection service has not reported yet">Monitoring starts when it sends its first report.</Notice>
      : null;
  }
  return (
    <Notice tone="warning" title="Monitoring is paused">
      {care
        ? `The detection service has not reported since ${monitoring.lastSeenAt ? time(monitoring.lastSeenAt) : "an unknown time"}. Patients are not being monitored and no new alerts can appear. Check on patients directly. Admins and nurses were notified.`
        : "The system that watches over your family member is not reporting right now, so new alerts cannot appear. The care team has been told."}
    </Notice>
  );
}

/** Prototype only: lets a reviewer see the paused state. Removed when the frontend joins the backend. */
export function MonitoringPrototypeTool() {
  const { monitoring, setMonitoring, live } = useData();
  if (live) return null; // with the real backend the state comes from the model service, not from a button
  return (
    <details className="mt-6 rounded-xl border border-dashed border-border-strong p-3 text-xs text-muted">
      <summary className="min-h-11 cursor-pointer py-3 font-semibold">Prototype tools</summary>
      <button type="button" onClick={() => setMonitoring(monitoring.state === "paused" ? "ok" : "paused")}
        className="min-h-11 rounded-lg border border-border-strong bg-surface px-4 text-sm font-semibold text-fg">
        {monitoring.state === "paused" ? "Simulate: the detection service reports again" : "Simulate: the detection service goes quiet"}
      </button>
    </details>
  );
}
