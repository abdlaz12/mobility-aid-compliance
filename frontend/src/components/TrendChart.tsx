import { useEffect, useId, useRef, useState } from "react";
import type { TrendDay } from "../data/reports";

const H = 240, L = 44, R = 12, T = 12, B = 30;
const fmtDay = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const readout = (d: TrendDay) => (d.rate === null ? `${fmtDay(d.date)}: nothing was judged` : `${fmtDay(d.date)}: ${d.rate}% compliant (${d.compliant} of ${d.compliant + d.nonCompliant} observations), ${d.alerts} ${d.alerts === 1 ? "alert" : "alerts"}`);

/**
 * One measure over time: the share of observations in which the patient had the prescribed aid. One series, so no
 * legend (the title names it). A day with nothing to judge leaves a gap instead of a zero. Every point can be reached
 * with the keyboard, and the same numbers are available as a table.
 */
export function TrendChart({ days, title }: { days: TrendDay[]; title: string }) {
  const [sel, setSel] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const id = useId();
  // Draw at the real width so text keeps its size on a phone instead of shrinking with the picture.
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(640);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setW(Math.max(280, Math.round(el.clientWidth)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [table]);
  const x = (i: number) => L + (days.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (days.length - 1));
  const y = (v: number) => T + ((100 - v) * (H - T - B)) / 100;
  // Break the line wherever a day has no value.
  const segments: { i: number; v: number }[][] = [];
  days.forEach((d, i) => { if (d.rate === null) segments.push([]); else { if (!segments.length) segments.push([]); segments[segments.length - 1]!.push({ i, v: d.rate }); } });
  const last = days.length - 1;
  const every = W < 420 ? Math.ceil(days.length / 5) : days.length > 16 ? 5 : days.length > 8 ? 2 : 1;
  // Label every few days, and always the last one, but never two labels close enough to touch.
  const labelled = (i: number) => i === last || (i % every === 0 && last - i >= every);
  const active = sel === null ? null : days[sel];
  const judged = days.filter((d) => d.rate !== null).length;

  return (
    <figure className="m-0">
      <figcaption className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold">{title}</span>
        <button type="button" onClick={() => setTable((t) => !t)} aria-pressed={table} className="min-h-11 rounded-lg px-3 text-sm font-semibold text-primary hover:bg-surface-subtle">{table ? "Show chart" : "Show as table"}</button>
      </figcaption>
      {table ? (
        <div className="overflow-hidden rounded-xl border border-border">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">{title}</caption>
            <thead className="bg-surface-subtle"><tr>{["Day", "With aid", "Without", "Rate", "Alerts"].map((h) => <th key={h} scope="col" className="px-2 py-3 text-left text-xs font-semibold text-muted md:px-4">{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-border">
              {days.map((d) => <tr key={d.date}><th scope="row" className="px-2 py-2.5 text-left font-medium md:px-4">{fmtDay(d.date)}</th><td className="px-2 py-2.5 md:px-4">{d.compliant}</td><td className="px-2 py-2.5 md:px-4">{d.nonCompliant}</td><td className="px-2 py-2.5 md:px-4">{d.rate === null ? "—" : `${d.rate}%`}</td><td className="px-2 py-2.5 md:px-4">{d.alerts}</td></tr>)}
            </tbody>
          </table>
        </div>
      ) : (
        <div ref={box}>
          <svg viewBox={`0 0 ${W} ${H}`} className="block w-full" height={H} role="group" aria-labelledby={`${id}-t`}>
            <title id={`${id}-t`}>{`${title}. ${judged} of ${days.length} days have data. Use Tab to move between days.`}</title>
            {[0, 25, 50, 75, 100].map((v) => (
              <g key={v}>
                <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeWidth="1" />
                <text x={L - 8} y={y(v) + 4} textAnchor="end" fontSize="12" fill="var(--text-muted)">{v}%</text>
              </g>
            ))}
            {days.map((d, i) => labelled(i) ? <text key={d.date} x={x(i)} y={H - 8} textAnchor="middle" fontSize="12" fill="var(--text-muted)">{d.date.slice(5)}</text> : null)}
            {segments.filter((s) => s.length > 1).map((s, k) => <polyline key={k} points={s.map((p) => `${x(p.i)},${y(p.v)}`).join(" ")} fill="none" stroke="var(--primary)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />)}
            {days.map((d, i) => d.rate === null ? null : (
              <g key={d.date}>
                {/* A 44 px target around an 8 px mark */}
                <circle cx={x(i)} cy={y(d.rate)} r="22" fill="transparent" tabIndex={0} role="img" aria-label={readout(d)} className="cursor-pointer outline-none"
                  onMouseEnter={() => setSel(i)} onFocus={() => setSel(i)} onClick={() => setSel(i)} onMouseLeave={() => setSel(null)} onBlur={() => setSel(null)} />
                {sel === i && <circle cx={x(i)} cy={y(d.rate)} r="10" fill="none" stroke="var(--focus)" strokeWidth="2" pointerEvents="none" />}
                <circle cx={x(i)} cy={y(d.rate)} r={sel === i ? 6 : 4} fill="var(--primary)" stroke="var(--surface)" strokeWidth="2" pointerEvents="none" />
              </g>
            ))}
          </svg>
          <p className="mt-2 min-h-6 text-sm text-muted" aria-live="polite">{active ? readout(active) : "Hover or focus a point to read the day."}</p>
        </div>
      )}
    </figure>
  );
}
