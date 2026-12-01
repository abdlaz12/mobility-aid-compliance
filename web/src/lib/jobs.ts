import { deliverQueued, type DeliveryReport } from "@/lib/notify/queue";
import { escalateOverdueAlerts, remindUnacknowledged } from "@/lib/escalation";
import { checkMonitoring } from "@/lib/heartbeat";

/** One pass of the background work: escalate, remind, watch the model service, then deliver what is queued. */
export async function runJobs(now: Date = new Date()): Promise<{ escalated: number; reminded: number; monitoring: "opened" | "none"; delivery: DeliveryReport }> {
  const escalated = await escalateOverdueAlerts(now);
  const reminded = await remindUnacknowledged(now);
  const monitoring = await checkMonitoring(now);
  const delivery = await deliverQueued({ now });
  return { escalated, reminded, monitoring, delivery };
}
