// What a push notification says. NFR3.3: room, aid status, time and a patient reference (initials and
// code) only. The full name appears inside the authenticated dashboard and never in a notification.

export type AlertMessageInput = {
  level: string;
  initials: string;
  code: string;
  roomId: string;
  aidLabel: string;
  timestamp: Date;
  /** 0 for the first message; 1, 2, 3 for reminders of an alert nobody has acknowledged. */
  reminder?: number;
  /** Where the recipient can open the alert, for example https://care.example.org/alerts/12 . No personal data. */
  url?: string;
};

export type Message = { title: string; body: string; priority: 0 | 1; url?: string; urlTitle?: string };

const LABEL: Record<string, string> = { warning: "Warning", escalated: "ESCALATED", emergency: "EMERGENCY", info: "Info" };

export function buildMessage(i: AlertMessageInput): Message {
  const time = i.timestamp.toISOString().slice(11, 16);
  const strong = i.level === "escalated" || i.level === "emergency";
  const reminder = i.reminder && i.reminder > 0 ? `Reminder ${i.reminder}: ` : "";
  return {
    title: `${reminder}${LABEL[i.level] ?? i.level}: ${i.initials} (${i.code})`,
    body: `Room ${i.roomId} · aid detected: ${i.aidLabel} · ${time} UTC${i.reminder ? " · not acknowledged yet" : ""}`,
    // Pushover priority 2 needs retry and expire settings, so the strongest level used here is 1.
    priority: strong ? 1 : 0,
    ...(i.url ? { url: i.url, urlTitle: "Open the alert" } : {}),
  };
}

/** The care team is told when the model service stops reporting: nobody is being monitored while it is quiet. */
export function buildSystemMessage(kind: string, since: Date | null, url?: string): Message {
  const time = since ? `${since.toISOString().slice(11, 16)} UTC` : "an unknown time";
  if (kind === "model_offline") {
    return {
      title: "SYSTEM: monitoring paused",
      body: `The detection service has not reported since ${time}. Patients are NOT being monitored. Check on patients directly.`,
      priority: 1,
      ...(url ? { url, urlTitle: "Open the dashboard" } : {}),
    };
  }
  return { title: "SYSTEM: attention needed", body: `Event ${kind} since ${time}.`, priority: 1, ...(url ? { url, urlTitle: "Open the dashboard" } : {}) };
}
