// Notification queue (NFR4.1, NFR4.2, NFR5.1). The alert and its notification rows are stored first;
// delivery happens afterwards and is retried, so a failed push never loses an alert.
import { prisma } from "@/lib/prisma";
import { channelNameFor, defaultChannels, type Channel } from "./channels";
import { buildMessage, buildSystemMessage, type Message } from "./message";
import { getSettings, type Routing } from "@/lib/settings";

export const MAX_ATTEMPTS = 5;

/** Wait before the next try: 30 s, 60 s, 2 min, 4 min (capped at 15 min). */
export const backoffMs = (attempts: number) => Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 15 * 60_000);

/** FR4.4: who is told for a level. Info is a silent log entry. The rest comes from the routing setting. */
export const recipientTypes = (level: string, routing: Routing): string[] =>
  level === "warning" || level === "escalated" || level === "emergency" ? routing[level] : [];

const recipient = (u: { id: number; pushoverUserKey: string | null; _count: { pushSubscriptions: number } }) => ({ id: u.id, pushoverUserKey: u.pushoverUserKey, hasPush: u._count.pushSubscriptions > 0 });

export type Trigger = "intake" | "escalation" | "reminder";

export async function enqueueForAlert(alertId: number, level: string, trigger: Trigger = "intake"): Promise<number> {
  const types = recipientTypes(level, (await getSettings()).routing);
  const alert = await prisma.alert.findUnique({ where: { id: alertId }, select: { patientId: true } });
  if (!types.length || !alert) return 0;
  const contacts = await prisma.patientContact.findMany({
    where: { patientId: alert.patientId, type: { in: types }, user: { isActive: true } },
    include: { user: { select: { id: true, pushoverUserKey: true, _count: { select: { pushSubscriptions: true } } } } },
  });
  for (const c of contacts) {
    await prisma.notification.create({ data: { alertId, userId: c.user.id, channel: channelNameFor(recipient(c.user)), trigger } });
  }
  return contacts.length;
}

/** The care team (active admins and nurses) hears about a system problem. Family is not told: they cannot act on it. */
export async function enqueueForSystemEvent(systemEventId: number): Promise<number> {
  const people = await prisma.user.findMany({
    where: { isActive: true, role: { in: ["admin", "nurse"] } },
    select: { id: true, pushoverUserKey: true, _count: { select: { pushSubscriptions: true } } },
  });
  for (const u of people) {
    await prisma.notification.create({ data: { systemEventId, userId: u.id, channel: channelNameFor(recipient(u)), trigger: "system" } });
  }
  return people.length;
}

export type DeliveryReport = { sent: number; failed: number; retrying: number; skipped: number; waiting: number };

/** Where a recipient can open an alert. Only set when the server knows its public address (PUBLIC_BASE_URL). */
const linkTo = (path: string) => {
  const base = process.env.PUBLIC_BASE_URL?.replace(/\/+$/, "");
  return base ? `${base}${path}` : undefined;
};

export async function deliverQueued(opts: { now?: Date; channels?: Record<string, Channel> } = {}): Promise<DeliveryReport> {
  const now = opts.now ?? new Date();
  const channels = opts.channels ?? defaultChannels();
  const report: DeliveryReport = { sent: 0, failed: 0, retrying: 0, skipped: 0, waiting: 0 };
  const queued = await prisma.notification.findMany({
    where: { status: "queued" },
    orderBy: { id: "asc" },
    take: 50,
    include: {
      user: { select: { id: true, role: true, pushoverUserKey: true } },
      alert: { include: { patient: { select: { initials: true, code: true } }, detection: { select: { roomId: true, aidLabel: true, timestamp: true } } } },
      systemEvent: true,
    },
  });
  for (const n of queued) {
    if (n.lastAttemptAt && now.getTime() - n.lastAttemptAt.getTime() < backoffMs(n.attempts)) { report.waiting++; continue; }
    // Claim the row. If two dispatchers run at once, only one of them wins and sends.
    const claim = await prisma.notification.updateMany({
      where: { id: n.id, status: "queued", attempts: n.attempts },
      data: { attempts: n.attempts + 1, lastAttemptAt: now },
    });
    if (claim.count === 0) continue;
    const finish = (status: string, error: string | null = null) =>
      prisma.notification.update({ where: { id: n.id }, data: { status, error, ...(status === "sent" ? { sentAt: new Date() } : {}) } });

    // What to say, and whether it is still worth saying.
    let message: Message;
    if (n.alert) {
      if (n.alert.status !== "pending") { await finish("skipped"); report.skipped++; continue; } // someone already acknowledged it
      message = buildMessage({
        level: n.alert.level, initials: n.alert.patient.initials, code: n.alert.patient.code,
        roomId: n.alert.detection.roomId, aidLabel: n.alert.detection.aidLabel, timestamp: n.alert.detection.timestamp,
        reminder: n.trigger === "reminder" ? n.alert.reminderCount : 0,
        url: linkTo(n.user.role === "family" ? "/home" : `/alerts/${n.alert.id}`),
      });
    } else if (n.systemEvent) {
      if (n.systemEvent.resolvedAt) { await finish("skipped"); report.skipped++; continue; } // it fixed itself before we could say so
      message = buildSystemMessage(n.systemEvent.kind, n.systemEvent.openedAt, linkTo("/dashboard"));
    } else {
      await finish("failed", "The notification points at nothing."); report.failed++; continue;
    }

    const channel = channels[n.channel];
    if (!channel) { await finish("failed", "No delivery channel is configured for this notification."); report.failed++; continue; }
    const result = await channel.send(n.user, message);
    if (result.ok) { await finish("sent"); report.sent++; continue; }
    console.warn(`[notify] ${n.channel} delivery failed for notification ${n.id}: ${result.error}`);
    if (!result.retry || n.attempts + 1 >= MAX_ATTEMPTS) { await finish("failed", result.error); report.failed++; }
    else { await prisma.notification.update({ where: { id: n.id }, data: { error: result.error } }); report.retrying++; }
  }
  return report;
}
