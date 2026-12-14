import { useEffect, useState, type FormEvent } from "react";
import { LIVE } from "../../api/client";
import { Link, useParams } from "react-router-dom";
import { Button, Card, ConfirmDialog, EmptyState, Icon, Input, Notice, SectionHeader, Select, StatusBadge, Checkbox } from "../../components/ui";
import { AIDS, useAdmin, type Result } from "../../data/admin";
import type { PatientAdmin } from "../../data/types";
import { aidName } from "../../lib/format";
import { NotFound } from "../Placeholder";
import { textLink } from "../nurse/shared";

const TABS = ["Details", "Prescribed aid", "Caregivers", "ReID enrolment", "Voice reminder", "Danger zone"] as const;
type Tab = (typeof TABS)[number];
type Dialog = "delete-all" | "withdraw" | "discharge" | "reactivate" | { sample: number } | { voice: number } | null;
const AID_OPTIONS = AIDS.map(aidName);

export function PatientDetail() {
  const { id } = useParams();
  const admin = useAdmin();
  const patient = /^\d+$/.test(id ?? "") ? admin.patient(Number(id)) : null;
  const [tab, setTab] = useState<Tab>("Details");
  const [dialog, setDialog] = useState<Dialog>(null);
  const [flash, setFlash] = useState<{ tone: "success" | "warning"; text: string } | null>(null);
  const patientId = patient?.id;
  const { loadSamples, loadVoice } = admin;
  useEffect(() => { if (patientId !== undefined) { loadSamples(patientId); loadVoice(patientId); } }, [patientId, loadSamples, loadVoice]);
  if (!patient) return admin.loaded ? <NotFound /> : null;
  const samples = admin.samples(patient.id);
  const close = () => setDialog(null);
  const done = (text: string) => { setFlash({ tone: "success", text }); close(); };
  // A change the server refused is shown, not swallowed.
  const run = async (result: Result | Promise<Result>, text: string) => { const r = await result; if (r.ok) done(text); else { setFlash({ tone: "warning", text: r.error }); close(); } };

  return (
    <>
      <Link to="/admin/patients" className={`${textLink} mb-1 text-sm`}>‹ Patients</Link>
      <Card className="mb-5 flex flex-wrap items-center gap-4">
        <span className="grid size-14 shrink-0 place-items-center rounded-xl bg-primary-soft text-lg font-bold text-primary" aria-hidden="true">{patient.initials}</span>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold tracking-wide text-muted uppercase">Patient record</p>
          <h1 className="text-2xl font-bold tracking-tight">{patient.name}</h1>
          <p className="text-sm text-muted">{patient.code} · Room {patient.room ?? "—"} · {patient.prescribedAid ? `${aidName(patient.prescribedAid)} prescribed` : "No aid set"}</p>
        </div>
        <StatusBadge status={patient.status === "active" ? "Active" : "Discharged"} />
      </Card>

      {flash && <div className="mb-5"><Notice tone={flash.tone}>{flash.text}</Notice></div>}

      <div className="grid gap-5 md:grid-cols-[13rem_minmax(0,1fr)] md:items-start">
        <nav aria-label="Patient sections" className="flex gap-1 overflow-x-auto rounded-xl border border-border bg-surface p-2 md:grid">
          {TABS.map((t) => (
            <button key={t} type="button" aria-current={tab === t ? "page" : undefined} onClick={() => { setTab(t); setFlash(null); }}
              className={`flex min-h-11 shrink-0 items-center justify-between gap-3 rounded-lg px-3 text-left text-sm font-bold ${tab === t ? "bg-primary-soft text-primary" : "text-muted hover:bg-surface-subtle"}`}>
              {t}<span className="hidden md:inline" aria-hidden="true">›</span>
            </button>
          ))}
        </nav>

        <Card>
          {tab === "Details" && <DetailsTab patient={patient} key={patient.id} onSaved={() => done("Changes saved.")} />}
          {tab === "Prescribed aid" && <PrescriptionTab patient={patient} onChanged={(aid) => done(`Prescription changed to ${aidName(aid).toLowerCase()}.`)} />}
          {tab === "Caregivers" && <CaregiversTab patient={patient} onSaved={() => done("Caregivers saved.")} />}
          {tab === "ReID enrolment" && (
            <div className="grid gap-5">
              <SectionHeader title="ReID enrolment" description={`${samples.length} calibration sample${samples.length === 1 ? "" : "s"}${patient.reid.lastAddedAt ? `, last added ${patient.reid.lastAddedAt}` : ""}`} />
              <div className="flex items-start gap-3 rounded-xl bg-surface-subtle p-4 text-sm"><Icon name="lock" size={18} /><p><strong>Embeddings are biometric data.</strong> They are visible to admins only.</p></div>

              <ConsentPanel patient={patient} onWithdraw={() => setDialog("withdraw")} />
              {LIVE ? <Notice tone="info" title="Samples are recorded on the inference machine">Run <code>python -m mobility_pipeline enrol --patient {patient.code} --aid clip.npy</code> there. They then appear in this list, where you can delete them.</Notice> : <UploadPanel patient={patient} onAdded={(n) => done(`${n} calibration sample${n === 1 ? "" : "s"} added.`)} />}

              <h3 className="text-base font-semibold">Calibration samples</h3>
              {samples.length === 0 ? (
                <EmptyState title="No calibration samples">Add samples above once consent is recorded.</EmptyState>
              ) : (
                <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
                  {samples.map((s, i) => (
                    <li key={s.id} className="grid grid-cols-[1fr_auto] items-center gap-2 p-3 md:grid-cols-[6rem_1fr_1fr_1fr_auto]">
                      <strong>Sample {String(samples.length - i).padStart(2, "0")}</strong>
                      <span className="text-sm md:order-none"><span className="text-muted md:sr-only">Aid state: </span>{aidName(s.aid)}</span>
                      <span className="text-sm"><span className="text-muted md:sr-only">Assisted: </span>{s.isAssisted ? "Yes" : "No"}</span>
                      <span className="text-sm"><span className="text-muted md:sr-only">Added: </span>{s.createdAt}</span>
                      <Button variant="secondary" aria-label={`Delete sample ${String(samples.length - i).padStart(2, "0")}`} onClick={() => setDialog({ sample: s.id })} className="col-start-2 row-start-1 md:col-start-auto md:row-start-auto">Delete</Button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-4">
                <div><strong>Delete all embeddings</strong><p className="text-sm text-muted">Removes all ReID calibration data for this patient.</p></div>
                <Button variant="danger" disabled={samples.length === 0} onClick={() => setDialog("delete-all")}>Delete all embeddings</Button>
              </div>
            </div>
          )}
          {tab === "Voice reminder" && <VoiceTab patient={patient} onAdded={() => done("Recording added.")} onDelete={(rid) => setDialog({ voice: rid })} />}
          {tab === "Danger zone" && (
            <div className="grid gap-4">
              <SectionHeader title="Danger zone" description="These changes affect monitoring and alert delivery." />
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-4">
                <div className="max-w-prose"><h3 className="font-bold">Discharge patient</h3><p className="text-sm text-muted">Keeps the patient’s history, stops monitoring alerts, and deletes all ReID embeddings and voice recordings.</p></div>
                <Button variant="danger" disabled={patient.status === "discharged"} onClick={() => setDialog("discharge")}>Discharge patient</Button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-4">
                <div className="max-w-prose"><h3 className="font-bold">Reactivate patient</h3><p className="text-sm text-muted">Restarts monitoring and alerts using the current patient settings.</p></div>
                <Button variant="secondary" disabled={patient.status === "active"} onClick={() => setDialog("reactivate")}>Reactivate</Button>
              </div>
            </div>
          )}
        </Card>
      </div>

      <ConfirmDialog open={dialog === "delete-all"} title="Delete all embeddings?" confirmLabel="Delete all embeddings" onCancel={close}
        description={`This permanently deletes every ReID embedding and calibration sample for ${patient.name}. Identification will stop until new samples are enrolled. Patient history and alerts are not deleted.`}
        onConfirm={() => run(admin.deleteAllSamples(patient.id), "All embeddings were deleted.")} />
      <ConfirmDialog open={typeof dialog === "object" && dialog !== null && "voice" in dialog} title="Delete this recording?" confirmLabel="Delete recording" onCancel={close}
        description="This permanently deletes the recording. The log of when it was played is kept."
        onConfirm={() => run(typeof dialog === "object" && dialog && "voice" in dialog ? admin.deleteVoice(patient.id, dialog.voice) : { ok: true }, "Recording deleted.")} />
      <ConfirmDialog open={typeof dialog === "object" && dialog !== null && "sample" in dialog} title="Delete this sample?" confirmLabel="Delete sample" onCancel={close}
        description="This permanently deletes one calibration sample. Other samples are kept."
        onConfirm={() => run(typeof dialog === "object" && dialog ? "sample" in dialog ? admin.deleteSample(patient.id, dialog.sample) : { ok: true } : { ok: true }, "Sample deleted.")} />
      <ConfirmDialog open={dialog === "withdraw"} title="Withdraw consent?" confirmLabel="Withdraw consent" onCancel={close}
        description={`Monitoring and identification of ${patient.name} will stop, and every ReID embedding and calibration sample is permanently deleted. Consent has to be recorded again, and new samples enrolled, before identification can resume.`}
        onConfirm={() => run(admin.withdrawConsent(patient.id), "Consent withdrawn and embeddings deleted.")} />
      <ConfirmDialog open={dialog === "discharge"} title={`Discharge ${patient.name}?`} confirmLabel="Discharge patient" onCancel={close}
        description="The patient’s history and consent record are kept, monitoring and new alerts stop, and assigned caregivers keep access to past alerts. All ReID embeddings, calibration samples and voice recordings are permanently deleted."
        onConfirm={() => run(admin.discharge(patient.id), "Patient discharged and embeddings deleted.")} />
      <ConfirmDialog open={dialog === "reactivate"} title={`Reactivate ${patient.name}?`} confirmLabel="Reactivate patient" danger={false} onCancel={close}
        description="Monitoring and alerts will restart immediately using the current room, prescribed aid and caregiver assignments. Identification needs new calibration samples, because discharge deleted the old ones."
        onConfirm={() => run(admin.reactivate(patient.id), "Patient reactivated.")} />
    </>
  );

}

function DetailsTab({ patient: p, onSaved }: { patient: PatientAdmin; onSaved: () => void }) {
  const admin = useAdmin();
  const [err, setErr] = useState<Record<string, string>>({});
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const name = String(f.get("name") ?? "").trim();
    if (!name) return setErr({ name: "Enter the patient's full name." });
    const r = await admin.updatePatient(p.id, { name, initials: String(f.get("initials") ?? ""), age: String(f.get("age") ?? ""), room: String(f.get("room") ?? "") });
    if (r.ok) onSaved(); else setErr({ name: r.error });
  }
  return (
    <form onSubmit={save} noValidate className="grid gap-4">
      <SectionHeader title="Details" description={`Patient code ${p.code} cannot be changed.`} />
      <div className="grid gap-4 md:grid-cols-2">
        <Input name="name" label="Full name" defaultValue={p.name} error={err.name} />
        <Input name="initials" label="Initials (optional)" defaultValue={p.initials} maxLength={4} />
        <Input name="age" label="Age (optional)" type="number" defaultValue={p.age ?? ""} />
        <div>
          <Input name="room" label="Room" list="known-rooms" defaultValue={p.room ?? ""} autoComplete="off" hint={`Current room: ${p.room ?? "none"}. Type a new room to create it.`} />
          <datalist id="known-rooms">{admin.rooms.map((r) => <option key={r} value={r} />)}</datalist>
        </div>
      </div>
      <div className="flex justify-end"><Button type="submit">Save changes</Button></div>
    </form>
  );
}

function PrescriptionTab({ patient: p, onChanged }: { patient: PatientAdmin; onChanged: (aid: string) => void }) {
  const admin = useAdmin();
  const [choice, setChoice] = useState("");
  const [err, setErr] = useState("");
  const current = p.prescriptions.find((r) => r.validTo === null);
  return (
    <div className="grid gap-4">
      <SectionHeader title="Prescribed aid" description="Alerts compare the detected aid with the current prescription." />
      <div className="rounded-xl bg-primary-soft p-4"><p className="text-xs text-muted">Current</p><p className="text-xl font-bold">{p.prescribedAid ? aidName(p.prescribedAid) : "None"}</p>{current && <p className="text-xs text-muted">Since {current.validFrom}</p>}</div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-48 flex-1"><Select label="Change prescription" options={AID_OPTIONS} value={choice} onChange={(e) => { setChoice(e.target.value); setErr(""); }} error={err} /></div>
        <Button disabled={!choice} onClick={async () => { const r = await admin.changePrescription(p.id, choice.toLowerCase()); if (r.ok) onChanged(choice); else setErr(r.error); }}>Change prescription</Button>
      </div>
      <h3 className="text-base font-semibold">Prescription history</h3>
      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
        {p.prescriptions.map((r, i) => <li key={i} className="flex flex-wrap justify-between gap-2 p-3"><strong>{aidName(r.aid)}</strong><span className="text-sm text-muted">{r.validTo ? `${r.validFrom} to ${r.validTo}` : `${r.validFrom} · Current`}</span></li>)}
      </ul>
    </div>
  );
}

function CaregiversTab({ patient: p, onSaved }: { patient: PatientAdmin; onSaved: () => void }) {
  const admin = useAdmin();
  const [chosen, setChosen] = useState(() => new Set(p.contacts.map((c) => c.id)));
  const [err, setErr] = useState("");
  const assigned = new Set(p.contacts.map((c) => c.id));
  // Inactive people stay listed while they are assigned, so the admin can see and remove them.
  const people = admin.users.filter((u) => u.role !== "admin" && (u.isActive || assigned.has(u.id)));
  const toggle = (uid: number) => setChosen((s) => { const n = new Set(s); n.has(uid) ? n.delete(uid) : n.add(uid); return n; });
  const group = (role: "nurse" | "family", legend: string) => (
    <fieldset className="grid content-start gap-1 rounded-xl border border-border p-3">
      <legend className="px-1 text-sm font-bold">{legend}</legend>
      {people.filter((u) => u.role === role).map((u) => <Checkbox key={u.id} label={u.name} hint={u.isActive ? undefined : "Inactive: remove to save"} checked={chosen.has(u.id)} onChange={() => toggle(u.id)} />)}
    </fieldset>
  );
  return (
    <div className="grid gap-4">
      <SectionHeader title="Caregivers" description="Choose who is assigned to this patient." />
      <div className="grid gap-4 md:grid-cols-2">{group("nurse", "Nurses")}{group("family", "Family members")}</div>
      {err && <Notice tone="warning">{err}</Notice>}
      <div className="flex justify-end"><Button onClick={async () => { const r = await admin.setCaregivers(p.id, [...chosen]); if (r.ok) onSaved(); else setErr(r.error); }}>Save caregivers</Button></div>
    </div>
  );
}

function ConsentPanel({ patient: p, onWithdraw }: { patient: PatientAdmin; onWithdraw: () => void }) {
  const admin = useAdmin();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-4">
      <div>
        <h3 className="font-bold">Consent</h3>
        <p className="text-sm text-muted">{p.consent ? `Recorded from ${p.consent.by === "patient" ? "the patient" : "a substitute decision-maker"} on ${p.consent.at}.` : "No consent is recorded. Monitoring, identification and calibration samples are stopped."}</p>
      </div>
      {p.consent
        ? <Button variant="danger" onClick={onWithdraw}>Withdraw consent</Button>
        : <Button variant="secondary" onClick={() => void admin.recordConsent(p.id, "patient")}>Record consent from patient</Button>}
    </div>
  );
}

function UploadPanel({ patient: p, onAdded }: { patient: PatientAdmin; onAdded: (n: number) => void }) {
  const admin = useAdmin();
  const [aid, setAid] = useState(p.prescribedAid ? aidName(p.prescribedAid) : "None");
  const [assisted, setAssisted] = useState(false);
  const [files, setFiles] = useState(0);
  const [err, setErr] = useState("");
  return (
    <div className="grid gap-3 rounded-xl border border-border p-4">
      <div><h3 className="font-bold">Upload calibration samples</h3><p className="text-sm text-muted">Choose the patient’s aid state when each sample was recorded.</p></div>
      <Select label="Current aid state" options={AID_OPTIONS} value={aid} onChange={(e) => setAid(e.target.value)} />
      <Checkbox label="Recorded with a helper (assisted walking)" checked={assisted} onChange={(e) => setAssisted(e.target.checked)} />
      <label className="grid min-h-11 cursor-pointer gap-1 rounded-xl border border-dashed border-border-strong p-4 text-sm">
        <strong>Choose calibration samples</strong>
        <span className="text-muted">{files ? `${files} file${files === 1 ? "" : "s"} chosen` : "No camera images are shown in alerts or notifications."}</span>
        <input type="file" multiple className="sr-only" onChange={(e) => { setFiles(e.target.files?.length ?? 0); setErr(""); }} />
      </label>
      {err && <Notice tone="warning">{err}</Notice>}
      <div><Button disabled={!p.consent} onClick={async () => { const r = await admin.addSamples(p.id, aid.toLowerCase(), assisted, files); if (r.ok) onAdded(files); else setErr(r.error); }}>Add samples</Button></div>
    </div>
  );
}

function VoiceTab({ patient: p, onAdded, onDelete }: { patient: PatientAdmin; onAdded: () => void; onDelete: (id: number) => void }) {
  const admin = useAdmin();
  const list = admin.voice(p.id);
  const [label, setLabel] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const canAdd = p.consent !== null && p.status === "active";
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const r = await admin.addVoice(p.id, { label, recorderAgreed: agreed, file });
    setBusy(false);
    if (r.ok) { setLabel(""); setAgreed(false); setFile(null); setErr(""); onAdded(); } else setErr(r.error);
  };
  return (
    <div className="grid gap-4">
      <SectionHeader title="Voice reminder" description={`${list.length} of 3 recordings`} />
      <div className="flex items-start gap-3 rounded-xl bg-surface-subtle p-4 text-sm"><Icon name="lock" size={18} /><p><strong>Voice recordings are personal data.</strong> Only admins can hear or manage them. They play on the corridor speaker only while a warning for this patient is open and the patient is identified with high confidence. They are deleted on discharge or when consent is withdrawn. This is a stretch feature and no speaker is connected yet.</p></div>
      {!canAdd && <Notice tone="info">{p.status !== "active" ? "A discharged patient cannot have recordings." : "Record the patient’s consent first (ReID enrolment tab). Recordings need it."}</Notice>}
      {list.length === 0 ? <EmptyState title="No recordings">Add a short recording of someone the patient knows.</EmptyState> : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
          {list.map((r) => {
            const url = admin.voiceAudioUrl(p.id, r.id);
            return (
              <li key={r.id} className="grid gap-2 p-3 md:grid-cols-[1fr_auto_auto] md:items-center">
                <div><strong>{r.label}</strong><p className="text-xs text-muted">{r.mime} · {Math.max(1, Math.round(r.sizeBytes / 1024))} KB · added {r.createdAt} · played {r.plays} time{r.plays === 1 ? "" : "s"}</p></div>
                {url ? <audio controls preload="none" src={url} aria-label={`Preview recording from ${r.label}`} className="h-10 w-full md:w-64" /> : <span className="text-xs text-muted">No preview in the demo</span>}
                <Button variant="secondary" aria-label={`Delete recording from ${r.label}`} onClick={() => onDelete(r.id)}>Delete</Button>
              </li>
            );
          })}
        </ul>
      )}
      <form onSubmit={submit} className="grid gap-3 rounded-xl border border-border p-4">
        <div><h3 className="font-bold">Add a recording</h3><p className="text-sm text-muted">WAV, MP3, OGG or M4A, up to 2 MB.</p></div>
        <Input label="Who is speaking" hint="For example Daughter or Husband" value={label} maxLength={60} onChange={(e) => { setLabel(e.target.value); setErr(""); }} />
        <Checkbox label="The person who made this recording agreed that it can be played to this patient" checked={agreed} onChange={(e) => { setAgreed(e.target.checked); setErr(""); }} />
        <label className="grid min-h-11 cursor-pointer gap-1 rounded-xl border border-dashed border-border-strong p-4 text-sm">
          <strong>Choose audio file</strong>
          <span className="text-muted">{file ? file.name : "No file chosen"}</span>
          <input type="file" accept="audio/*" className="sr-only" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setErr(""); }} />
        </label>
        {err && <Notice tone="warning">{err}</Notice>}
        <div><Button type="submit" disabled={!canAdd || busy}>Add recording</Button></div>
      </form>
    </div>
  );
}
