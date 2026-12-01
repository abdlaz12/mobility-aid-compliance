// FR5.4: a Warning nobody acknowledged by its deadline becomes Escalated, and the family is told too.
// Then nobody may be forgotten: an Escalated or Emergency alert that is still unacknowledged is sent again.
import { prisma } from "@/lib/prisma";
import { enqueueForAlert } from "@/lib/notify/queue";
import { getSettings } from "@/lib/settings";

/** Safe to run often and from several processes: each alert escalates once. Returns how many it escalated. */
export async function escalateOverdueAlerts(now: Date = new Date()): Promise<number> {
  // A discharged patient is no longer monitored, so their open warnings are left alone.
  const where = { level: "warning", status: "pending", ackDeadline: { lte: now }, patient: { status: "active" } };
  const overdue = await prisma.alert.findMany({ where, select: { id: true } });
  let escalated = 0;
  for (const { id } of overdue) {
    // The same conditions again, in the update itself: if another run or a nurse got there first, count is 0.
    const { count } = await prisma.alert.updateMany({ where: { ...where, id }, data: { level: "escalated", escalatedAt: now } });
    if (count !== 1) continue;
    escalated++;
    await enqueueForAlert(id, "escalated", "escalation");
  }
  return escalated;
}

/** At most this many reminders per alert, so a forgotten alert cannot keep every phone buzzing all night. */
export const MAX_REMINDERS = 3;

/**
 * Send again, to the same people, an Escalated or Emergency alert that is still pending. The first reminder is due
 * `reminderMinutes` after the alert reached that level, the next ones that long after the previous reminder.
 * Safe to run often and from several processes: the counter is bumped in the update itself, so a reminder goes out once.
 * Returns how many alerts were reminded.
 */
export async function remindUnacknowledged(now: Date = new Date()): Promise<number> {
  const { reminderMinutes } = await getSettings();
  if (reminderMinutes <= 0) return 0;
  const gap = reminderMinutes * 60_000;
  const open = await prisma.alert.findMany({
    where: { status: "pending", level: { in: ["escalated", "emergency"] }, reminderCount: { lt: MAX_REMINDERS }, patient: { status: "active" } },
    select: { id: true, level: true, createdAt: true, escalatedAt: true, lastReminderAt: true, reminderCount: true },
  });
  let reminded = 0;
  for (const a of open) {
    const since = a.lastReminderAt ?? a.escalatedAt ?? a.createdAt;
    if (now.getTime() - since.getTime() < gap) continue;
    const { count } = await prisma.alert.updateMany({
      where: { id: a.id, status: "pending", reminderCount: a.reminderCount },
      data: { reminderCount: a.reminderCount + 1, lastReminderAt: now },
    });
    if (count !== 1) continue;
    reminded++;
    await enqueueForAlert(a.id, a.level, "reminder");
  }
  return reminded;
}
