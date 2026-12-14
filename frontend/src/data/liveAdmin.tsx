import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { AdminCtx, DEFAULT_SETTINGS, type Admin, type Person, type Result } from "./admin";
import type { PatientAdmin, ReidSample, Settings, UserRow, VoiceRecording } from "./types";

const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : "");

type PatientDto = Omit<PatientAdmin, "consent" | "reid" | "prescriptions" | "contacts"> & {
  consent: { by: "patient" | "substitute"; at: string } | null;
  reid: { sampleCount: number; lastAddedAt: string | null };
  prescriptions: { aid: string; validFrom: string; validTo: string | null }[];
  contacts: { id: number; type: "nurse" | "family"; name: string; email: string }[];
};
type UserDto = Omit<UserRow, "patientCount"> & { _count?: { contacts: number }; patientCount?: number };

const toPatient = (p: PatientDto): PatientAdmin => ({
  ...p,
  consent: p.consent && { by: p.consent.by, at: day(p.consent.at) },
  reid: { sampleCount: p.reid.sampleCount, lastAddedAt: p.reid.lastAddedAt ? day(p.reid.lastAddedAt) : null },
  prescriptions: p.prescriptions.map((r) => ({ aid: r.aid, validFrom: day(r.validFrom), validTo: r.validTo ? day(r.validTo) : null })),
});

/** Runs a change on the server. A refusal becomes the message the screen shows, never an exception. */
async function attempt(go: () => Promise<unknown>): Promise<Result> {
  try { await go(); return { ok: true }; }
  catch (e) { return { ok: false, error: e instanceof ApiError ? e.message : "The server could not be reached. Try again." }; }
}

const tempPassword = () => {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("");
};

/** The admin screens against the real backend. Every list is reloaded after a change, so the screens show what the server holds. */
export function LiveAdminProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [patients, setPatients] = useState<PatientAdmin[]>([]);
  const [users, setUsers] = useState<UserDto[]>([]);
  const [roomNames, setRoomNames] = useState<string[]>([]);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const [samples, setSamples] = useState<Record<number, ReidSample[]>>({});
  const [voice, setVoice] = useState<Record<number, VoiceRecording[]>>({});

  const reload = useCallback(async () => {
    const [p, u, r, s] = await Promise.all([
      api<{ patients: PatientDto[] }>("/api/patients?detail=1"),
      api<{ users: UserDto[] }>("/api/users"),
      api<{ name: string }[] | { rooms: { name: string }[] }>("/api/rooms"),
      api<{ settings: Settings }>("/api/settings"),
    ]);
    setPatients(p.patients.map(toPatient));
    setUsers(u.users);
    setRoomNames((Array.isArray(r) ? r : r.rooms).map((x) => x.name));
    setSettings(s.settings);
    setLoaded(true);
  }, []);

  useEffect(() => { if (isAdmin) reload().catch(() => {}); }, [isAdmin, reload]);

  const loadSamples = useCallback((id: number) => {
    api<{ samples: (Omit<ReidSample, "createdAt"> & { createdAt: string })[] }>(`/api/patients/${id}/reid`)
      .then((d) => setSamples((s) => ({ ...s, [id]: d.samples.map((x) => ({ ...x, aid: x.aid ?? "none", createdAt: day(x.createdAt) })).reverse() })))
      .catch(() => {});
  }, []);

  const loadVoice = useCallback((id: number) => {
    api<{ recordings: (Omit<VoiceRecording, "createdAt"> & { createdAt: string })[] }>(`/api/patients/${id}/voice`)
      .then((d) => setVoice((v) => ({ ...v, [id]: d.recordings.map((r) => ({ ...r, createdAt: day(r.createdAt) })) })))
      .catch(() => {});
  }, []);

  /** Run a change, then reload the lists (and one patient's samples when it touched them). */
  const change = useCallback(async (go: () => Promise<unknown>, patientId?: number): Promise<Result> => {
    const r = await attempt(go);
    if (r.ok) { await reload().catch(() => {}); if (patientId !== undefined) { loadSamples(patientId); loadVoice(patientId); } }
    return r;
  }, [reload, loadSamples, loadVoice]);

  const value = useMemo<Admin>(() => {
    const rows: UserRow[] = users.map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, isActive: u.isActive, hasPushoverKey: u.hasPushoverKey, patientCount: u.role === "admin" ? patients.length : (u.patientCount ?? u._count?.contacts ?? 0) }));
    const people: Person[] = users.map(({ id, name, email, role, isActive, hasPushoverKey }) => ({ id, name, email, role, isActive, hasPushoverKey }));
    const body = (d: { name: string; initials: string; age: string; room: string }) => ({ name: d.name.trim(), initials: d.initials.trim(), age: d.age.trim(), room: d.room.trim().toUpperCase() });
    return {
      patients,
      loaded,
      rooms: [...new Set([...roomNames, ...patients.flatMap((p) => (p.room ? [p.room] : []))])].sort(),
      patient: (id) => patients.find((p) => p.id === id) ?? null,
      samples: (id) => samples[id] ?? [],
      loadSamples,
      voice: (id) => voice[id] ?? [],
      loadVoice,
      voiceAudioUrl: (id, recId) => `/api/patients/${id}/voice/${recId}/audio`,
      addVoice: async (id, i) => {
        if (!i.file) return { ok: false, error: "Choose an audio file." };
        if (!i.recorderAgreed) return { ok: false, error: "The person who made the recording must have agreed to its use." };
        if (i.file.size > 2 * 1024 * 1024) return { ok: false, error: "The file is larger than 2 MB." };
        const buf = new Uint8Array(await i.file.arrayBuffer());
        let bin = "";
        for (let k = 0; k < buf.length; k += 0x8000) bin += String.fromCharCode(...buf.subarray(k, k + 0x8000));
        return change(() => api(`/api/patients/${id}/voice`, { method: "POST", body: { label: i.label.trim(), mime: i.file!.type, data: btoa(bin), recorderConsent: true } }), id);
      },
      deleteVoice: (id, recId) => change(() => api(`/api/patients/${id}/voice?recordingId=${recId}`, { method: "DELETE" }), id),
      users: rows,
      person: (id) => people.find((u) => u.id === id) ?? null,
      settings,
      addPatient: async (i) => {
        let id: number | undefined;
        const r = await change(async () => {
          const d = await api<{ patient: { id: number } }>("/api/patients", { method: "POST", body: { code: i.code.trim().toUpperCase(), name: i.name.trim(), initials: i.initials.trim(), age: i.age.trim(), room: i.room.trim().toUpperCase(), aid: i.aid, consent: i.consentBy } });
          id = d.patient.id;
        });
        return r.ok ? { ok: true, id } : r;
      },
      updatePatient: (id, d) => change(() => api(`/api/patients/${id}`, { method: "PATCH", body: body(d) })),
      changePrescription: (id, aid) => change(() => api(`/api/patients/${id}/prescriptions`, { method: "POST", body: { aid } })),
      setCaregivers: (id, userIds) => change(() => api(`/api/patients/${id}/contacts`, { method: "PUT", body: { userIds } })),
      // Samples are recorded where the models run (`enrol` in ml/pipeline); the website only lists and deletes them.
      addSamples: async () => ({ ok: false, error: "Calibration samples are recorded on the inference machine with the enrol command." }),
      deleteSample: (id, sampleId) => change(() => api(`/api/patients/${id}/reid?sampleId=${sampleId}`, { method: "DELETE" }), id),
      deleteAllSamples: (id) => change(() => api(`/api/patients/${id}/reid`, { method: "DELETE" }), id),
      withdrawConsent: (id) => change(() => api(`/api/patients/${id}`, { method: "PATCH", body: { consent: "withdrawn" } }), id),
      recordConsent: (id, by) => change(() => api(`/api/patients/${id}`, { method: "PATCH", body: { consent: by } })),
      discharge: (id) => change(() => api(`/api/patients/${id}`, { method: "PATCH", body: { status: "discharged" } }), id),
      reactivate: (id) => change(() => api(`/api/patients/${id}`, { method: "PATCH", body: { status: "active" } })),
      addUser: async (i) => {
        let id: number | undefined;
        const r = await change(async () => {
          const d = await api<{ user: { id: number } }>("/api/users", { method: "POST", body: { name: i.name.trim(), email: i.email.trim().toLowerCase(), role: i.role, password: i.password } });
          id = d.user.id;
        });
        return r.ok ? { ok: true, id } : r;
      },
      renameUser: (id, name) => change(() => api(`/api/users/${id}`, { method: "PATCH", body: { name: name.trim() } })),
      setActive: (id, active, actingId) => (!active && id === actingId ? { ok: false, error: "You cannot deactivate your own account." } : change(() => api(`/api/users/${id}`, { method: "PATCH", body: { isActive: active } }))),
      resetPassword: async (id) => {
        const password = tempPassword();
        const r = await attempt(() => api(`/api/users/${id}/password`, { method: "POST", body: { password } }));
        return r.ok ? { ok: true, password } : r;
      },
      // Only what changed is sent, so a value an admin never touched keeps following the environment and the defaults.
      saveSettings: async (next) => {
        const changed: Record<string, number | boolean> = {};
        for (const k of ["identityConfidenceThreshold", "aidConfidenceThreshold", "cooldownMinutes", "ackTimeoutMinutes", "reminderMinutes", "heartbeatTimeoutMinutes", "voiceEnabled", "voiceIdentityThreshold", "voiceRepeatMinutes", "voiceMaxPlays"] as const) if (next[k] !== settings[k]) changed[k] = next[k];
        if (!Object.keys(changed).length) return { ok: true };
        return change(() => api("/api/settings", { method: "PUT", body: changed }));
      },
    };
  }, [patients, users, roomNames, settings, samples, voice, loaded, loadSamples, loadVoice, change]);

  return <AdminCtx.Provider value={value}>{children}</AdminCtx.Provider>;
}
