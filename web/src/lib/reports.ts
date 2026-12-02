// FR9.3 weekly reports and FR9.4 trends. Everything is computed from detections, prescriptions and alerts that
// already exist; nothing new is stored, so a report can always be reproduced and a correction (a changed
// prescription date, a reviewed detection) shows up the next time it is read.
import { prisma } from "@/lib/prisma";
import { assertRole, HttpError, patientScope, type SessionUser } from "@/lib/dal";

/** Reports are cut at local midnight. The deployment is one hospital, so one zone (setting REPORT_TIMEZONE). */
export function reportTimeZone(): string {
  const tz = process.env.REPORT_TIMEZONE || "America/Toronto";
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return tz;
  } catch {
    return "America/Toronto";
  }
}

/** Local calendar day of an instant, as YYYY-MM-DD. */
export function dayKey(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** Add days to a YYYY-MM-DD key (calendar arithmetic, no time zone involved). */
export function addDays(key: string, n: number): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Monday of the week that holds `key`. */
export function mondayOf(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday
  return addDays(key, -((dow + 6) % 7));
}

export function isDayKey(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z")) && new Date(s + "T00:00:00Z").toISOString().slice(0, 10) === s;
}

export type Rx = { aid: string; validFrom: Date; validTo: Date | null };
export type Obs = { at: Date; aid: string; needsReview: boolean; eventType: string };

/** The aid prescribed at an instant, or null when nothing was prescribed. */
export function prescribedAt(rx: Rx[], at: Date): string | null {
  const t = at.getTime();
  const hit = rx.filter((r) => r.validFrom.getTime() <= t && (r.validTo === null || t < r.validTo.getTime())).sort((a, b) => b.validFrom.getTime() - a.validFrom.getTime())[0];
  return hit ? hit.aid : null;
}

export type DayCounts = { compliant: number; nonCompliant: number; review: number };

/**
 * Sorts detections of one patient into compliant, non-compliant and "not judged". A detection counts only when a
 * person was identified with enough confidence (needsReview false), it is a plain detection (a fall indication is an
 * alert, not an observation of the aid) and a prescription existed at that moment.
 */
export function countObservations(obs: Obs[], rx: Rx[], tz: string): Map<string, DayCounts> {
  const days = new Map<string, DayCounts>();
  for (const o of obs) {
    const k = dayKey(o.at, tz);
    const c = days.get(k) ?? { compliant: 0, nonCompliant: 0, review: 0 };
    days.set(k, c);
    if (o.eventType !== "detection") continue;
    if (o.needsReview) { c.review++; continue; }
    const want = prescribedAt(rx, o.at);
    if (want === null) { c.review++; continue; }
    if (o.aid === want) c.compliant++; else c.nonCompliant++;
  }
  return days;
}

/** Share of judged observations that were compliant, in percent with one decimal; null when nothing was judged. */
export function complianceRate(c: { compliant: number; nonCompliant: number }): number | null {
  const n = c.compliant + c.nonCompliant;
  return n === 0 ? null : Math.round((c.compliant / n) * 1000) / 10;
}

/** `days` of a trend: absent means 14; anything else must be a whole number from 1 to 90 (a bad value is an error, not a silent default). */
export function parseDays(v: unknown): number {
  if (v === undefined || v === null) return 14;
  const n = typeof v === "string" && /^\d{1,2}$/.test(v) ? Number(v) : typeof v === "number" ? v : NaN;
  if (!Number.isInteger(n) || n < 1 || n > 90) throw new HttpError(400, "days must be a whole number from 1 to 90");
  return n;
}

async function observationsFor(patientIds: number[], from: Date, to: Date) {
  const [dets, rxs] = await Promise.all([
    prisma.detection.findMany({
      where: { patientId: { in: patientIds }, timestamp: { gte: from, lt: to } },
      select: { patientId: true, timestamp: true, aidLabel: true, needsReview: true, eventType: true },
    }),
    prisma.prescription.findMany({ where: { patientId: { in: patientIds } }, select: { patientId: true, validFrom: true, validTo: true, mobilityAid: { select: { name: true } } } }),
  ]);
  const byPatient = new Map<number, { obs: Obs[]; rx: Rx[] }>();
  for (const id of patientIds) byPatient.set(id, { obs: [], rx: [] });
  for (const d of dets) byPatient.get(d.patientId!)?.obs.push({ at: d.timestamp, aid: d.aidLabel, needsReview: d.needsReview, eventType: d.eventType });
  for (const r of rxs) byPatient.get(r.patientId)?.rx.push({ aid: r.mobilityAid.name, validFrom: r.validFrom, validTo: r.validTo });
  return byPatient;
}

/**
 * FR9.4: one patient, the last `days` local days (today included), one row per day, oldest first.
 * Admin and nurse see compliance; family see only how many alerts there were (they do not see the Info log or raw detections).
 */
export async function patientTrend(user: SessionUser, patientId: number, daysParam?: unknown) {
  const patient = await prisma.patient.findFirst({ where: { id: patientId, ...patientScope(user) }, select: { id: true, code: true, initials: true } });
  if (!patient) {
    const exists = user.role === "admin" ? false : (await prisma.patient.count({ where: { id: patientId } })) > 0;
    throw new HttpError(exists ? 403 : 404, exists ? "Not allowed" : "Patient not found");
  }
  const days = parseDays(daysParam);
  const tz = reportTimeZone();
  const today = dayKey(new Date(), tz);
  const first = addDays(today, -(days - 1));
  const from = new Date(Date.parse(first + "T00:00:00Z") - 36 * 3600_000);
  const to = new Date(Date.now() + 36 * 3600_000);
  const family = user.role === "family";
  const [byPatient, alerts] = await Promise.all([
    family ? Promise.resolve(new Map<number, { obs: Obs[]; rx: Rx[] }>()) : observationsFor([patientId], from, to),
    prisma.alert.findMany({ where: { patientId, level: { not: "info" }, createdAt: { gte: from, lt: to } }, select: { createdAt: true, level: true } }),
  ]);
  const counts = family ? new Map<string, DayCounts>() : countObservations(byPatient.get(patientId)!.obs, byPatient.get(patientId)!.rx, tz);
  const alertsPerDay = new Map<string, number>();
  for (const a of alerts) alertsPerDay.set(dayKey(a.createdAt, tz), (alertsPerDay.get(dayKey(a.createdAt, tz)) ?? 0) + 1);
  const series = Array.from({ length: days }, (_, i) => {
    const date = addDays(first, i);
    const c = counts.get(date) ?? { compliant: 0, nonCompliant: 0, review: 0 };
    return family
      ? { date, alerts: alertsPerDay.get(date) ?? 0 }
      : { date, compliantObservations: c.compliant, nonCompliantObservations: c.nonCompliant, notJudged: c.review, complianceRate: complianceRate(c), alerts: alertsPerDay.get(date) ?? 0 };
  });
  return { patient: { id: patient.id, code: patient.code, initials: patient.initials }, timeZone: tz, days, series };
}

const median = (xs: number[]) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return Math.round((s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) * 10) / 10;
};

/**
 * FR9.3: the report of one week (Monday to Sunday, local time) for every patient the user may see.
 * `week` is any YYYY-MM-DD inside the week; by default the last complete week. Admin and nurse only.
 */
export async function weeklyReport(user: SessionUser, weekParam?: string | null) {
  assertRole(user, ["admin", "nurse"]);
  const tz = reportTimeZone();
  if (weekParam && !isDayKey(weekParam)) throw new HttpError(400, "week must be a date written YYYY-MM-DD");
  const start = mondayOf(weekParam ?? addDays(dayKey(new Date(), tz), -7));
  const end = addDays(start, 6);
  const inWeek = (d: Date) => { const k = dayKey(d, tz); return k >= start && k <= end; };
  const from = new Date(Date.parse(start + "T00:00:00Z") - 36 * 3600_000);
  const to = new Date(Date.parse(end + "T00:00:00Z") + 60 * 3600_000);

  const patients = await prisma.patient.findMany({ where: patientScope(user), orderBy: { code: "asc" }, select: { id: true, code: true, initials: true, status: true } });
  const ids = patients.map((p) => p.id);
  const [byPatient, alerts, outages] = await Promise.all([
    observationsFor(ids, from, to),
    prisma.alert.findMany({
      where: { patientId: { in: ids }, level: { not: "info" }, createdAt: { gte: from, lt: to } },
      select: { patientId: true, level: true, createdAt: true, acknowledgedAt: true, escalatedAt: true },
    }),
    user.role === "admin" || user.role === "nurse" ? prisma.systemEvent.findMany({ where: { kind: "model_offline", openedAt: { gte: from, lt: to } }, select: { openedAt: true, resolvedAt: true } }) : Promise.resolve([]),
  ]);

  const rows = patients.map((p) => {
    const { obs, rx } = byPatient.get(p.id)!;
    const c = { compliant: 0, nonCompliant: 0, review: 0 };
    for (const [k, v] of countObservations(obs.filter((o) => inWeek(o.at)), rx, tz)) {
      if (k < start || k > end) continue;
      c.compliant += v.compliant; c.nonCompliant += v.nonCompliant; c.review += v.review;
    }
    const mine = alerts.filter((a) => a.patientId === p.id && inWeek(a.createdAt));
    const ackMinutes = mine.filter((a) => a.acknowledgedAt).map((a) => (a.acknowledgedAt!.getTime() - a.createdAt.getTime()) / 60000).filter((x) => x >= 0);
    return {
      patient: { id: p.id, code: p.code, initials: p.initials, status: p.status },
      compliantObservations: c.compliant, nonCompliantObservations: c.nonCompliant, notJudged: c.review,
      complianceRate: complianceRate(c),
      alerts: mine.length,
      escalated: mine.filter((a) => a.level === "escalated" || a.escalatedAt).length,
      emergencies: mine.filter((a) => a.level === "emergency").length,
      acknowledged: ackMinutes.length,
      medianMinutesToAcknowledge: median(ackMinutes),
    };
  });
  const total = rows.reduce((t, r) => ({ c: t.c + r.compliantObservations, n: t.n + r.nonCompliantObservations, a: t.a + r.alerts, e: t.e + r.escalated, em: t.em + r.emergencies }), { c: 0, n: 0, a: 0, e: 0, em: 0 });
  const outageEvents = outages.filter((o) => inWeek(o.openedAt));
  return {
    week: { start, end }, timeZone: tz,
    summary: {
      patients: rows.length,
      complianceRate: complianceRate({ compliant: total.c, nonCompliant: total.n }),
      alerts: total.a, escalated: total.e, emergencies: total.em,
      monitoringOutages: outageEvents.length,
      outageMinutes: Math.round(outageEvents.reduce((s, o) => s + ((o.resolvedAt ?? new Date()).getTime() - o.openedAt.getTime()) / 60000, 0)),
    },
    patients: rows,
  };
}

const csvCell = (v: unknown) => { const s = v === null || v === undefined ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

/** The weekly report as CSV (patient reference only: code and initials, never the full name). */
export function weeklyReportCsv(r: Awaited<ReturnType<typeof weeklyReport>>): string {
  const head = ["week_start", "week_end", "patient_code", "initials", "compliance_percent", "compliant", "non_compliant", "not_judged", "alerts", "escalated", "emergencies", "acknowledged", "median_minutes_to_acknowledge"];
  const lines = r.patients.map((p) => [r.week.start, r.week.end, p.patient.code, p.patient.initials, p.complianceRate, p.compliantObservations, p.nonCompliantObservations, p.notJudged, p.alerts, p.escalated, p.emergencies, p.acknowledged, p.medianMinutesToAcknowledge].map(csvCell).join(","));
  return [head.join(","), ...lines].join("\n") + "\n";
}
