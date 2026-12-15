import { useCallback, useEffect, useState } from "react";
import { ApiError } from "../api/client";
import { Button, Card, Notice, SectionHeader } from "../components/ui";
import { pushState, sendTest, turnOff, turnOn, type PushState } from "../lib/push";

const WHY: Record<Extract<PushState, { kind: "unsupported" }>["reason"], string> = {
  insecure: "Notifications need a secure (https) address. Open the website from the address your administrator gave you.",
  "ios-install": "On an iPhone, first add this website to the home screen: tap Share, then Add to Home Screen. Open it from the new icon, sign in, and come back to this page.",
  browser: "This browser cannot receive notifications. Use Chrome, Edge, Firefox or Safari on a recent phone.",
};

/** Turn notifications on for this phone. The website is installed on the home screen and receives the alerts itself. */
export function PushCard() {
  const [state, setState] = useState<PushState | null>(null);
  const [note, setNote] = useState<{ tone: "success" | "warning"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(() => pushState().then(setState).catch(() => setState({ kind: "server-off" })), []);
  useEffect(() => { void refresh(); }, [refresh]);

  const run = async (go: () => Promise<void>) => {
    setBusy(true); setNote(null);
    try { await go(); } catch (e) { setNote({ tone: "warning", text: e instanceof ApiError || e instanceof Error ? e.message : "Something went wrong. Try again." }); }
    setBusy(false);
    await refresh();
  };

  return (
    <Card className="grid gap-4">
      <SectionHeader title="Notifications on this phone" description="Alerts arrive as phone notifications, even when the website is closed." />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      {state === null && <p className="text-sm text-muted">Checking this device…</p>}
      {state?.kind === "unsupported" && <Notice tone="info">{WHY[state.reason]}</Notice>}
      {state?.kind === "server-off" && <Notice tone="info">Phone notifications are not set up on the server yet. Ask your administrator.</Notice>}
      {state?.kind === "blocked" && <Notice tone="warning">Notifications are blocked for this website. Allow them in your browser or phone settings, then come back here.</Notice>}
      {state?.kind === "off" && (
        <div className="grid gap-3">
          <p className="text-sm">Notifications are <strong>off</strong> on this device.</p>
          <div><Button disabled={busy} onClick={() => run(async () => { const r = await turnOn(); setNote(r === "on" ? { tone: "success", text: "Notifications are on. Send a test to check." } : { tone: "warning", text: "You did not allow notifications." }); })}>Turn on notifications</Button></div>
        </div>
      )}
      {state?.kind === "on" && (
        <div className="grid gap-3">
          <p className="text-sm">Notifications are <strong>on</strong> for this device.</p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => run(async () => { await sendTest(); setNote({ tone: "success", text: "A test was sent. It should appear in a few seconds." }); })}>Send a test</Button>
            <Button variant="secondary" disabled={busy} onClick={() => run(async () => { await turnOff(); setNote({ tone: "success", text: "Notifications are off for this device." }); })}>Turn off</Button>
          </div>
        </div>
      )}
      <p className="text-xs text-muted">A notification shows only the room, aid status, time and the patient’s initials and code. Never a name or an image.</p>
    </Card>
  );
}
