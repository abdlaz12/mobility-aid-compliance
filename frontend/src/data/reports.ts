// Mock trend and weekly-report data (FR9.4, FR9.3). The numbers are invented but deterministic: a day always gives
// the same counts, so the trend and the report of the same week agree. The rules mirror the backend (docs/api.md):
// days are Monday to Sunday, compliance counts only judged observations, family see alert counts only.
import { PATIENTS, mockNow, visiblePatientIds } from "./mock";
import type { Role } from "./types";

export type TrendDay = { date: string; compliant: number; nonCompliant: number; notJudged: number; rate: number | null; alerts: number };
export type WeekRow = {
  patient: { id: number; code: string; initials: string };
  compliant: number; nonCompliant: number; notJudged: number; rate: number | null;
  alerts: number; escalated: number; emergencies: number; acknowledged: number; medianMinutes: number | null;
};
export type WeekReport = {
  start: string; end: string;
  summary: { patients: number; rate: number | null; alerts: number; escalated: number; emergencies: number; outages: number; outageMinutes: number };
  rows: WeekRow[];
};

const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0) / 2 ** 32; };
export const addDays = (key: string, n: number) => new Date(Date.parse(key + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
export const mondayOf = (key: string) => addDays(key, -((new Date(key + "T00:00:00Z").getUTCDay() + 6) % 7));
export const todayKey = () => mockNow().toISOString().slice(0, 10);
export const rate = (c: number, n: number) => (c + n === 0 ? null : Math.round((c / (c + n)) * 1000) / 10);

function day(patientId: number, date: string): TrendDay {
  const r = (k: string) => hash(`${patientId}|${date}|${k}`);
  const weekend = [0, 6].includes(new Date(date + "T00:00:00Z").getUTCDay());
  const total = date === todayKey() ? 8 : Math.round(r("n") * (weekend ? 4 : 14));
  const base = patientId === 1 ? 0.72 : 0.9; // patient A forgets the walker more often than B forgets the cane
  const compliant = Math.round(total * Math.min(1, Math.max(0.35, base + (r("c") - 0.5) * 0.3)));
  const nonCompliant = total - compliant;
  return { date, compliant, nonCompliant, notJudged: Math.round(r("r") * 2), rate: rate(compliant, nonCompliant), alerts: Math.min(nonCompliant, Math.round(r("a") * 2 + (nonCompliant > 4 ? 1 : 0))) };
}

/** The last `days` days, oldest first, today last. Family get the alert counts only. */
export function trendFor(role: Role, patientId: number, days: number): TrendDay[] {
  const today = todayKey();
  return Array.from({ length: days }, (_, i) => {
    const d = day(patientId, addDays(today, -(days - 1 - i)));
    return role === "family" ? { ...d, compliant: 0, nonCompliant: 0, notJudged: 0, rate: null } : d;
  });
}

/** The last complete week unless a Monday is given. Null for family (they have no weekly report). */
export function weekReport(role: Role, userId: number, weekStart?: string): WeekReport | null {
  if (role === "family") return null;
  const start = mondayOf(weekStart ?? addDays(todayKey(), -7));
  const dates = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const rows: WeekRow[] = PATIENTS.filter((p) => visiblePatientIds(userId, role).includes(p.id)).map((p) => {
    const ds = dates.map((d) => day(p.id, d));
    const sum = (f: (x: TrendDay) => number) => ds.reduce((t, x) => t + f(x), 0);
    const alerts = sum((x) => x.alerts);
    const escalated = Math.round(alerts * 0.25 * hash(`${p.id}|${start}|e`) * 2);
    const acknowledged = Math.max(0, alerts - Math.round(hash(`${p.id}|${start}|u`) * 1.4));
    return {
      patient: { id: p.id, code: p.code, initials: p.initials },
      compliant: sum((x) => x.compliant), nonCompliant: sum((x) => x.nonCompliant), notJudged: sum((x) => x.notJudged),
      rate: rate(sum((x) => x.compliant), sum((x) => x.nonCompliant)),
      alerts, escalated: Math.min(escalated, alerts), emergencies: 0, acknowledged,
      medianMinutes: acknowledged ? Math.round((1 + hash(`${p.id}|${start}|m`) * 5) * 10) / 10 : null,
    };
  });
  const c = rows.reduce((t, r) => t + r.compliant, 0), n = rows.reduce((t, r) => t + r.nonCompliant, 0);
  const outage = hash(`${start}|o`) > 0.6;
  return {
    start, end: addDays(start, 6),
    summary: { patients: rows.length, rate: rate(c, n), alerts: rows.reduce((t, r) => t + r.alerts, 0), escalated: rows.reduce((t, r) => t + r.escalated, 0), emergencies: 0, outages: outage ? 1 : 0, outageMinutes: outage ? 12 : 0 },
    rows,
  };
}

export function reportCsv(r: WeekReport): string {
  const head = "week_start,week_end,patient_code,initials,compliance_percent,compliant,non_compliant,not_judged,alerts,escalated,emergencies,acknowledged,median_minutes_to_acknowledge";
  const lines = r.rows.map((p) => [r.start, r.end, p.patient.code, p.patient.initials, p.rate ?? "", p.compliant, p.nonCompliant, p.notJudged, p.alerts, p.escalated, p.emergencies, p.acknowledged, p.medianMinutes ?? ""].join(","));
  return [head, ...lines].join("\n") + "\n";
}
