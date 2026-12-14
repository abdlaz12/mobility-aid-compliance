import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAuth } from "../auth/AuthContext";
import { api, ApiError } from "../api/client";
import { DataCtx, type AckResult, type Data } from "./store";
import type { TrendDay, WeekReport } from "./reports";
import type { Alert, VoicePlay, DeliveryRow, DetectionRow, Monitoring, PatientCard, ReviewItem, SessionUser } from "./types";

const POLL_MS = 5000;

// What the backend sends (docs/api.md). Only the parts the screens use are typed.
type NotificationDto = { channel: DeliveryRow["channel"]; status: DeliveryRow["status"]; attempts: number; trigger: DeliveryRow["trigger"]; error?: string | null; recipient?: { name: string; role: "nurse" | "family" } };
type TrendDto = { series: { date: string; compliantObservations?: number; nonCompliantObservations?: number; notJudged?: number; complianceRate?: number | null; alerts: number }[] };
type ReportDto = {
  week: { start: string; end: string };
  summary: { patients: number; complianceRate: number | null; alerts: number; escalated: number; emergencies: number; monitoringOutages: number; outageMinutes: number };
  patients: { patient: { id: number; code: string; initials: string }; compliantObservations: number; nonCompliantObservations: number; notJudged: number; complianceRate: number | null; alerts: number; escalated: number; emergencies: number; acknowledged: number; medianMinutesToAcknowledge: number | null }[];
};

const toTrend = (d: TrendDto): TrendDay[] =>
  d.series.map((r) => ({ date: r.date, compliant: r.compliantObservations ?? 0, nonCompliant: r.nonCompliantObservations ?? 0, notJudged: r.notJudged ?? 0, rate: r.complianceRate ?? null, alerts: r.alerts }));

const toReport = (d: ReportDto): WeekReport => ({
  start: d.week.start, end: d.week.end,
  summary: { patients: d.summary.patients, rate: d.summary.complianceRate, alerts: d.summary.alerts, escalated: d.summary.escalated, emergencies: d.summary.emergencies, outages: d.summary.monitoringOutages, outageMinutes: d.summary.outageMinutes },
  rows: d.patients.map((p) => ({
    patient: p.patient, compliant: p.compliantObservations, nonCompliant: p.nonCompliantObservations, notJudged: p.notJudged, rate: p.complianceRate,
    alerts: p.alerts, escalated: p.escalated, emergencies: p.emergencies, acknowledged: p.acknowledged, medianMinutes: p.medianMinutesToAcknowledge,
  })),
});

// Family never learn to whom a message went. The row keeps its shape, with an empty name that no screen of theirs shows.
const toDelivery = (n: NotificationDto): DeliveryRow => ({
  channel: n.channel, status: n.status, attempts: n.attempts, trigger: n.trigger, error: n.error ?? null,
  recipient: n.recipient ?? { name: "", role: "nurse" },
});

/**
 * The same data the mock offers, from the real backend. The lists (alerts, patients, review queue, monitoring) are
 * fetched every few seconds; details (messages of one alert, one patient's detections, trends, reports) are fetched
 * when a screen asks for them. Every rule about who may see what is enforced by the server, not here.
 */
export function LiveDataProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [patients, setPatients] = useState<PatientCard[]>([]);
  const [review, setReview] = useState<ReviewItem[]>([]);
  const [monitoring, setMonitoring] = useState<Monitoring>({ state: "unknown", lastSeenAt: null });
  const [updatedAt, setUpdatedAt] = useState(() => new Date().toISOString());
  const [loaded, setLoaded] = useState(false);
  const [deliveries, setDeliveries] = useState<Record<number, DeliveryRow[]>>({});
  const [detections, setDetections] = useState<Record<number, DetectionRow[]>>({});
  const [trends, setTrends] = useState<Record<string, TrendDay[]>>({});
  const [reports, setReports] = useState<Record<string, WeekReport>>({});
  const alive = useRef(true);
  // React StrictMode mounts, unmounts and mounts again in development, so the flag is set on every mount.
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const refresh = useCallback(async () => {
    if (!user) return;
    const care = user.role !== "family";
    try {
      const [a, p, s, r] = await Promise.all([
        api<{ alerts: Alert[] }>("/api/alerts"),
        api<{ patients: PatientCard[] }>("/api/patients"),
        api<{ monitoring: Monitoring["state"]; lastSeenAt?: string | null; modelVersion?: string | null }>("/api/system/status"),
        care ? api<{ detections: ReviewItem[] }>("/api/detections?needs_review=true") : Promise.resolve({ detections: [] as ReviewItem[] }),
      ]);
      if (!alive.current) return;
      setAlerts(a.alerts); setPatients(p.patients); setReview(r.detections);
      setMonitoring({ state: s.monitoring, lastSeenAt: s.lastSeenAt ?? null, simulated: /simulated|stub/i.test(s.modelVersion ?? "") });
      setUpdatedAt(new Date().toISOString());
      setLoaded(true);
    } catch { /* a failed refresh keeps the last data; the next one tries again */ }
  }, [user]);

  useEffect(() => {
    if (!user) { setLoaded(false); setAlerts([]); setPatients([]); setReview([]); setDeliveries({}); setDetections({}); setTrends({}); setReports({}); return; }
    void refresh();
    const t = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [user, refresh]);

  const [voicePlays, setVoicePlays] = useState<Record<number, VoicePlay[]>>({});
  const ensureAlert = useCallback((id: number) => {
    api<{ notifications?: NotificationDto[]; voicePlays?: { createdAt: string; location: string; status: "played" | "failed"; error?: string | null }[] }>(`/api/alerts/${id}`)
      .then((d) => {
        if (!alive.current) return;
        setDeliveries((m) => ({ ...m, [id]: (d.notifications ?? []).map(toDelivery) }));
        setVoicePlays((m) => ({ ...m, [id]: (d.voicePlays ?? []).map((p) => ({ at: p.createdAt, location: p.location, status: p.status, error: p.error ?? null })) }));
      })
      .catch(() => {});
  }, []);

  const ensurePatient = useCallback((id: number) => {
    api<{ detections?: Omit<DetectionRow, "patientId">[] }>(`/api/patients/${id}/history`)
      .then((d) => alive.current && setDetections((m) => ({ ...m, [id]: (d.detections ?? []).map((x) => ({ ...x, patientId: id })) })))
      .catch(() => {});
  }, []);

  const ensureTrend = useCallback((id: number, days: number) => {
    api<TrendDto>(`/api/patients/${id}/trend?days=${days}`)
      .then((d) => alive.current && setTrends((m) => ({ ...m, [`${id}:${days}`]: toTrend(d) })))
      .catch(() => {});
  }, []);

  const ensureReport = useCallback((weekStart?: string) => {
    api<ReportDto>(`/api/reports/weekly${weekStart ? `?week=${weekStart}` : ""}`)
      .then((d) => alive.current && setReports((m) => ({ ...m, [weekStart ?? ""]: toReport(d) })))
      .catch(() => {});
  }, []);

  const acknowledge = useCallback(async (alertId: number, _u: SessionUser): Promise<AckResult> => {
    const now = new Date().toISOString();
    try {
      await api(`/api/alerts/${alertId}/acknowledge`, { method: "POST" });
      void refresh();
      return { ok: true, at: now };
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        // Somebody was faster. Read who, from the alert as it stands now.
        await refresh();
        const fresh = await api<{ alerts: Alert[] }>("/api/alerts").catch(() => ({ alerts: [] as Alert[] }));
        const a = fresh.alerts.find((x) => x.id === alertId);
        return { ok: false, reason: "already", by: a?.acknowledgedBy?.name ?? "another nurse", at: a?.acknowledgedAt ?? now };
      }
      return { ok: false, reason: "notfound" };
    }
  }, [refresh]);

  const value = useMemo<Data>(() => ({
    live: true,
    loaded,
    updatedAt,
    monitoring,
    setMonitoring: () => {},
    patientsFor: () => patients,
    patientFor: (_u, id) => patients.find((p) => p.id === id) ?? null,
    alertsFor: () => [...alerts].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    alertFor: (_u, id) => alerts.find((a) => a.id === id) ?? null,
    deliveriesFor: (id) => deliveries[id] ?? [],
    reviewFor: () => review,
    voicePlaysFor: (id) => voicePlays[id] ?? [],
    detectionsFor: (_u, id) => detections[id] ?? [],
    acknowledge,
    ensureAlert,
    ensurePatient,
    trendFor: (_u, id, days) => trends[`${id}:${days}`] ?? null,
    ensureTrend,
    reportFor: (u, weekStart) => (u.role === "family" ? null : reports[weekStart ?? ""] ?? null),
    ensureReport,
    // The browser downloads the file itself, with the session cookie, so nothing is rebuilt on this side.
    downloadReport: (report) => { window.location.assign(`/api/reports/weekly?format=csv&week=${report.start}`); },
    armRace: () => {},
  }), [loaded, updatedAt, monitoring, patients, alerts, deliveries, voicePlays, review, detections, trends, reports, acknowledge, ensureAlert, ensurePatient, ensureTrend, ensureReport]);

  return <DataCtx.Provider value={value}>{children}</DataCtx.Provider>;
}
