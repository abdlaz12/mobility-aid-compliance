import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDays, addDays, complianceRate, countObservations, dayKey, isDayKey, mondayOf, prescribedAt, weeklyReportCsv, type Obs, type Rx } from "./reports";

const TZ = "America/Toronto";
const at = (s: string) => new Date(s);

test("days are cut at local midnight, not UTC", () => {
  // 02:30 UTC on the 2nd is 21:30 on the 1st in Toronto (winter, UTC-5)
  assert.equal(dayKey(at("2026-01-02T02:30:00Z"), TZ), "2026-01-01");
  assert.equal(dayKey(at("2026-01-02T05:00:00Z"), TZ), "2026-01-02");
  // daylight saving: 03:30 UTC on 2026-07-02 is 23:30 on the 1st (UTC-4)
  assert.equal(dayKey(at("2026-07-02T03:30:00Z"), TZ), "2026-07-01");
});

test("calendar arithmetic and weeks start on Monday", () => {
  assert.equal(addDays("2026-02-28", 1), "2026-03-01");
  assert.equal(addDays("2026-01-01", -1), "2025-12-31");
  assert.equal(mondayOf("2026-12-02"), "2026-11-30"); // a Wednesday
  assert.equal(mondayOf("2026-11-29"), "2026-11-23"); // a Sunday belongs to the week before
  assert.equal(mondayOf("2026-11-30"), "2026-11-30");
  assert.equal(isDayKey("2026-02-30"), false);
  assert.equal(isDayKey("2026-2-3"), false);
  assert.equal(isDayKey("2026-12-02"), true);
});

const rx: Rx[] = [
  { aid: "cane", validFrom: at("2026-11-01T00:00:00Z"), validTo: at("2026-11-10T12:00:00Z") },
  { aid: "walker", validFrom: at("2026-11-10T12:00:00Z"), validTo: null },
];

test("the prescription in force at the moment of the detection is used", () => {
  assert.equal(prescribedAt(rx, at("2026-11-05T00:00:00Z")), "cane");
  assert.equal(prescribedAt(rx, at("2026-11-10T12:00:00Z")), "walker"); // boundary belongs to the new one
  assert.equal(prescribedAt(rx, at("2026-10-01T00:00:00Z")), null);
});

test("observations are judged against the prescription of that time; reviews and falls are not judged", () => {
  const o = (when: string, aid: string, needsReview = false, eventType = "detection"): Obs => ({ at: at(when), aid, needsReview, eventType });
  const days = countObservations(
    [
      o("2026-11-12T15:00:00Z", "walker"), // compliant
      o("2026-11-12T16:00:00Z", "none"), // not compliant
      o("2026-11-12T17:00:00Z", "none"), // not compliant
      o("2026-11-12T18:00:00Z", "walker", true), // low confidence: not judged
      o("2026-11-12T19:00:00Z", "none", false, "fall_indication"), // an alert, not an observation
      o("2026-11-05T15:00:00Z", "cane"), // compliant under the earlier prescription
      o("2026-11-05T16:00:00Z", "walker"), // wrong under the earlier prescription
      o("2026-10-20T15:00:00Z", "walker"), // nothing prescribed yet: not judged
    ],
    rx, TZ,
  );
  assert.deepEqual(days.get("2026-11-12"), { compliant: 1, nonCompliant: 2, review: 1 });
  assert.deepEqual(days.get("2026-11-05"), { compliant: 1, nonCompliant: 1, review: 0 });
  assert.deepEqual(days.get("2026-10-20"), { compliant: 0, nonCompliant: 0, review: 1 });
});

test("compliance rate has one decimal and is null when nothing was judged", () => {
  assert.equal(complianceRate({ compliant: 1, nonCompliant: 2 }), 33.3);
  assert.equal(complianceRate({ compliant: 5, nonCompliant: 0 }), 100);
  assert.equal(complianceRate({ compliant: 0, nonCompliant: 0 }), null);
});

test("csv holds code and initials only, quotes awkward cells and ends with a newline", () => {
  const csv = weeklyReportCsv({
    week: { start: "2026-11-23", end: "2026-11-29" }, timeZone: TZ,
    summary: { patients: 1, complianceRate: 50, alerts: 1, escalated: 0, emergencies: 0, monitoringOutages: 0, outageMinutes: 0 },
    patients: [{ patient: { id: 1, code: 'P-"1",x', initials: "A.B.", status: "active" }, compliantObservations: 1, nonCompliantObservations: 1, notJudged: 0, complianceRate: 50, alerts: 1, escalated: 0, emergencies: 0, acknowledged: 1, medianMinutesToAcknowledge: 2.5 }],
  });
  const lines = csv.trimEnd().split("\n");
  assert.equal(lines.length, 2);
  assert.ok(lines[1].includes('"P-""1"",x"'));
  assert.ok(!csv.toLowerCase().includes("name"));
  assert.ok(csv.endsWith("\n"));
});

test("days: absent is 14, a whole number from 1 to 90 is kept, everything else is an error", () => {
  assert.equal(parseDays(null), 14);
  assert.equal(parseDays(undefined), 14);
  assert.equal(parseDays("1"), 1);
  assert.equal(parseDays("90"), 90);
  for (const bad of ["0", "91", "abc", "-3", "1.5", "", "007x"]) assert.throws(() => parseDays(bad), /days must be/, bad);
});
