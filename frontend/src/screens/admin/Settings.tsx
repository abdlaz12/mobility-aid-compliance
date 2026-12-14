import { useEffect, useRef, useState } from "react";
import { AlertBadge, Button, Card, Icon, Input, Notice, PageHeader, SectionHeader } from "../../components/ui";
import { DEFAULT_SETTINGS, useAdmin } from "../../data/admin";
import type { Settings } from "../../data/types";

type Draft = { identity: string; aid: string; cooldown: string; ack: string; reminder: string; heartbeat: string; voiceOn: string; voiceId: string; voiceEvery: string; voiceMax: string };
const toDraft = (s: Settings): Draft => ({ identity: s.identityConfidenceThreshold.toFixed(2), aid: s.aidConfidenceThreshold.toFixed(2), cooldown: String(s.cooldownMinutes), ack: String(s.ackTimeoutMinutes), reminder: String(s.reminderMinutes), heartbeat: String(s.heartbeatTimeoutMinutes), voiceOn: s.voiceEnabled ? "on" : "off", voiceId: s.voiceIdentityThreshold.toFixed(2), voiceEvery: String(s.voiceRepeatMinutes), voiceMax: String(s.voiceMaxPlays) });

export function AdminSettings() {
  const { settings, saveSettings } = useAdmin();
  const [draft, setDraft] = useState<Draft>(() => toDraft(settings));
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState("");
  // The live settings arrive after the first render; show them as soon as they do.
  // An admin who already started typing keeps what they typed.
  const shown = useRef(toDraft(settings));
  useEffect(() => {
    const next = toDraft(settings);
    const before = JSON.stringify(shown.current); // read now: the updater below runs later
    setDraft((d) => (JSON.stringify(d) === before ? next : d));
    shown.current = next;
  }, [settings]);
  const defaults = toDraft(DEFAULT_SETTINGS);
  const stored = toDraft(settings);
  const dirty = (Object.keys(draft) as (keyof Draft)[]).some((k) => draft[k] !== stored[k]);

  const num = (v: string) => Number(v);
  const errors: Partial<Record<keyof Draft, string>> = {};
  for (const k of ["identity", "aid", "voiceId"] as const) if (!(num(draft[k]) >= 0 && num(draft[k]) <= 1) || draft[k] === "") errors[k] = "Enter a number from 0 to 1.";
  // Same limits as the backend: cooldown 0 to 1440 minutes (0 means no cooldown), acknowledgement timeout 1 to 1440.
  for (const [k, min] of [["cooldown", 0], ["ack", 1], ["reminder", 0], ["heartbeat", 1]] as const) if (draft[k] === "" || !Number.isInteger(num(draft[k])) || num(draft[k]) < min || num(draft[k]) > 1440) errors[k] = `Enter whole minutes from ${min} to 1440.`;
  if (!errors.voiceId && num(draft.voiceId) < Math.max(num(draft.identity), 0)) errors.voiceId = "Never below the identity confidence threshold. Enter at least " + num(draft.identity).toFixed(2) + ".";
  if (draft.voiceEvery === "" || !Number.isInteger(num(draft.voiceEvery)) || num(draft.voiceEvery) < 1 || num(draft.voiceEvery) > 1440) errors.voiceEvery = "Enter whole minutes from 1 to 1440.";
  if (draft.voiceMax === "" || !Number.isInteger(num(draft.voiceMax)) || num(draft.voiceMax) < 1 || num(draft.voiceMax) > 10) errors.voiceMax = "Enter a whole number from 1 to 10.";
  const valid = Object.keys(errors).length === 0;

  const field = (k: keyof Draft, label: string, extra: Record<string, string>, note: string) => {
    const changed = stored[k] !== defaults[k];
    return (
      <div className="grid gap-2">
        <Input label={label} value={draft[k]} onChange={(e) => { setDraft({ ...draft, [k]: e.target.value }); setSaved(false); }} error={errors[k]} hint={`Default ${defaults[k]}${note}${changed ? " · changed from default" : ""}`} inputMode="decimal" {...extra} />
        {draft[k] !== defaults[k] && <div><Button variant="secondary" onClick={() => { setDraft({ ...draft, [k]: defaults[k] }); setSaved(false); }} aria-label={`Reset ${label} to default`}>Reset to default</Button></div>}
      </div>
    );
  };

  const routing: [string, "warning" | "escalated" | "emergency" | "info"][] = [["Info", "info"], ["Warning", "warning"], ["Escalated", "escalated"], ["Emergency", "emergency"]];
  const tell = (level: string, who: "nurse" | "family") => level !== "info" && (settings.routing as Record<string, string[]>)[level]!.includes(who);

  return (
    <>
      <PageHeader eyebrow="Administration" title="Settings" description="Changes apply immediately without redeploying the website." />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
        {saved && <Notice tone="success">Settings saved.</Notice>}
        {failed && <Notice tone="warning">{failed}</Notice>}
        <Card>
          <SectionHeader title="Detection thresholds" description="Detections below either threshold go to manual review and create no alert." />
          <div className="grid gap-5 md:grid-cols-2">
            {field("identity", "Identity confidence threshold", {}, "")}
            {field("aid", "Aid confidence threshold", {}, "")}
            {field("cooldown", "Repeat-alert cooldown in minutes", {}, " minutes")}
            {field("ack", "Acknowledgement timeout in minutes", {}, " minutes. Warnings escalate after this time")}
          </div>
        </Card>
        <Card>
          <SectionHeader title="Reminders and monitoring" description="What happens when nobody reacts, and when the detection service goes quiet." />
          <div className="grid gap-5 md:grid-cols-2">
            {field("reminder", "Reminder interval in minutes", {}, " minutes. An escalated or emergency alert nobody acknowledged is sent again this often, at most 3 times. 0 turns reminders off")}
            {field("heartbeat", "Detection service offline after (minutes)", {}, " minutes. After this much silence, admins and nurses are told that monitoring is paused")}
          </div>
        </Card>
        <Card>
          <SectionHeader title="Voice reminders" description="A recording of someone close to the patient is played on the corridor speaker while a warning for that patient is open. Stretch feature: no speaker hardware is connected yet." />
          <label className="mb-5 flex items-center gap-3 text-sm font-semibold">
            <input type="checkbox" className="size-5" checked={draft.voiceOn === "on"} onChange={(e) => { setDraft({ ...draft, voiceOn: e.target.checked ? "on" : "off" }); setSaved(false); }} />
            Play voice reminders
          </label>
          <div className="grid gap-5 md:grid-cols-2">
            {field("voiceId", "Identity threshold for voice", {}, ". Voice plays only when the patient is identified at least this confidently. Never below the identity threshold above")}
            {field("voiceEvery", "Repeat interval in minutes", {}, " minutes")}
            {field("voiceMax", "Maximum plays per alert", {}, "")}
          </div>
          <p className="mt-3 text-xs text-muted">Detections waiting for review never play a voice. Recordings are added on each patient's page and are deleted on discharge or when consent is withdrawn.</p>
        </Card>
        <Card>
          <SectionHeader title="Alert routing" description="Who receives each alert level." />
          <div className="overflow-hidden rounded-xl border border-border">
            <table className="w-full border-collapse text-sm">
              <thead className="bg-surface-subtle"><tr><th scope="col" className="px-4 py-3 text-left text-xs font-semibold text-muted">Level</th><th scope="col" className="px-4 py-3 text-left text-xs font-semibold text-muted">Assigned nurse</th><th scope="col" className="px-4 py-3 text-left text-xs font-semibold text-muted">Family</th></tr></thead>
              <tbody className="divide-y divide-border">
                {routing.map(([label, key]) => (
                  <tr key={key}>
                    <th scope="row" className="px-4 py-3 text-left font-normal"><AlertBadge level={label as "Info"} /></th>
                    {(["nurse", "family"] as const).map((who) => (
                      <td key={who} className="px-4 py-3"><span className={`inline-flex items-center gap-1.5 ${tell(key, who) ? "font-semibold text-ok" : "text-muted"}`}><Icon name={tell(key, who) ? "check" : "close"} size={15} />{tell(key, who) ? "Notified" : "Nobody"}</span></td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-muted">Routing is fixed by the system and shown here for reference.</p>
        </Card>
        <Card>
          <SectionHeader title="Notification channel" />
          <div className="grid gap-3 md:grid-cols-2">
            {[["Pushover", "Available now", "Active", "check"], ["Web Push", "Planned", "Inactive", "clock"]].map(([n, d, s, i]) => (
              <div key={n} className="flex items-center gap-3 rounded-xl border border-border p-4"><span className="grid size-10 place-items-center rounded-lg bg-surface-subtle" aria-hidden="true"><Icon name={i as "check"} /></span><div className="flex-1"><p className="font-bold">{n}</p><p className="text-xs text-muted">{d}</p></div><span className="text-xs font-bold">{s}</span></div>
            ))}
          </div>
        </Card>
        <Card className="flex flex-wrap items-center justify-end gap-3">
          <Button variant="secondary" disabled={JSON.stringify(draft) === JSON.stringify(defaults)} onClick={() => { setDraft(defaults); setSaved(false); }}>Reset all to defaults</Button>
          <Button disabled={!dirty || !valid} onClick={async () => { const r = await saveSettings({ ...settings, identityConfidenceThreshold: num(draft.identity), aidConfidenceThreshold: num(draft.aid), cooldownMinutes: num(draft.cooldown), ackTimeoutMinutes: num(draft.ack), reminderMinutes: num(draft.reminder), heartbeatTimeoutMinutes: num(draft.heartbeat), voiceEnabled: draft.voiceOn === "on", voiceIdentityThreshold: num(draft.voiceId), voiceRepeatMinutes: num(draft.voiceEvery), voiceMaxPlays: num(draft.voiceMax) }); setSaved(r.ok); setFailed(r.ok ? "" : r.error); }}>Save settings</Button>
        </Card>
      </div>
    </>
  );
}
