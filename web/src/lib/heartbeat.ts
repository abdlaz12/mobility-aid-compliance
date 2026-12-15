// Is the model service alive? A pipeline that has stopped sends no events, and an empty room sends none either, so
// silence alone proves nothing. The service therefore reports in (POST /api/model/heartbeat), and any detection it
// sends counts as a report too. When the reports stop, the care team is told once, because while it is quiet
// nobody is being monitored and no alert can be raised.
import { prisma } from "@/lib/prisma";
import { getSettings } from "@/lib/settings";
import { enqueueForSystemEvent } from "@/lib/notify/queue";

const KEY = "model";

export async function recordHeartbeat(detail?: string, now: Date = new Date()): Promise<void> {
  await prisma.serviceStatus.upsert({
    where: { key: KEY },
    update: { seenAt: now, ...(detail !== undefined ? { detail: detail.slice(0, 64) } : {}) },
    create: { key: KEY, seenAt: now, detail: detail?.slice(0, 64) ?? null },
  });
  // Back again: close the outage. Notifications about it that have not gone out yet are skipped.
  await prisma.systemEvent.updateMany({ where: { kind: "model_offline", resolvedAt: null }, data: { resolvedAt: now } });
}

export type Monitoring = {
  /** ok: reporting. paused: silent for too long. unknown: it has never reported, so there is nothing to compare with. */
  state: "ok" | "paused" | "unknown";
  lastSeenAt: Date | null;
  modelVersion: string | null;
  timeoutMinutes: number;
};

export async function monitoringStatus(now: Date = new Date()): Promise<Monitoring> {
  const [row, settings] = await Promise.all([prisma.serviceStatus.findUnique({ where: { key: KEY } }), getSettings()]);
  const timeoutMinutes = settings.heartbeatTimeoutMinutes;
  if (!row) return { state: "unknown", lastSeenAt: null, modelVersion: null, timeoutMinutes };
  const quiet = now.getTime() - row.seenAt.getTime() > timeoutMinutes * 60_000;
  return { state: quiet ? "paused" : "ok", lastSeenAt: row.seenAt, modelVersion: row.detail, timeoutMinutes };
}

/** Background job: open an outage (once) when the service has gone quiet, and tell the care team. */
export async function checkMonitoring(now: Date = new Date()): Promise<"opened" | "none"> {
  const status = await monitoringStatus(now);
  if (status.state !== "paused") return "none";
  const open = await prisma.systemEvent.findFirst({ where: { kind: "model_offline", resolvedAt: null } });
  if (open) return "none";
  const event = await prisma.systemEvent.create({ data: { kind: "model_offline", openedAt: status.lastSeenAt!, detail: status.modelVersion } });
  await enqueueForSystemEvent(event.id);
  return "opened";
}

/** For the admin: caregivers who cannot be reached because a real channel is on but they have no device or key. */
export async function unreachableCaregivers(env: Record<string, string | undefined> = process.env): Promise<number> {
  const pushOn = Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY), pushoverOn = Boolean(env.PUSHOVER_APP_TOKEN);
  if (!pushOn && !pushoverOn) return 0;
  return prisma.user.count({
    where: {
      isActive: true, role: { in: ["nurse", "family"] },
      ...(pushoverOn ? { pushoverUserKey: null } : {}),
      ...(pushOn ? { pushSubscriptions: { none: {} } } : {}),
      contacts: { some: { patient: { status: "active" } } },
    },
  });
}
