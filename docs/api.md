# API contract (draft)

Status: draft for Sprint 1. Request and response bodies for the intake follow `contracts/detection-event.schema.json`. All times are UTC (ISO 8601). Errors use standard HTTP status codes with a JSON body `{ "error": "message" }`.

## Authentication
- **Model service to intake:** a shared API key in the `Authorization: Bearer <key>` header. The key lives in an environment variable, never in the repository.
- **Users (dashboard):** session login (Auth.js, cookie). Every endpoint checks the user's role and patient scope on the **server** (admin, nurse, family). No session returns **401**, a role or patient not allowed returns **403**, a missing alert **404**, an alert that is not pending **409**.

## Detection intake
### `POST /api/detections`
Receives one detection event.
- **201** created: the event was stored (it is stored **before** any alert or notification is attempted).
- **200** duplicate: an event with the same `event_id` already exists; nothing is created again.
- **400** the payload does not match the schema (malformed or out-of-range values).
- **401** missing or wrong API key.

Example body: see `contracts/detection-event.schema.json`.

## Patients
| Method and path | Who | Purpose |
|---|---|---|
| `GET /api/patients` | admin (all), nurse (assigned), family (own) | List patients |
| `POST /api/patients` | admin | Register a patient |
| `GET /api/patients/{id}` | as above | Patient detail, current prescription, status |
| `PATCH /api/patients/{id}` | admin | Update details, deactivate (discharge) |
| `POST /api/patients/{id}/prescriptions` | admin | Set a new prescribed aid (closes the previous one) |
| `PUT /api/patients/{id}/contacts` | admin | Assign nurses and family |

## Trends and reports (stretch, FR9.4 and FR9.3)
| Method and path | Who | Purpose |
|---|---|---|
| `GET /api/patients/{id}/trend?days=14` | admin, assigned nurse, own family | One row per local day, oldest first, today last. `days` is 1 to 90 (anything else is **400**). Care team rows: `compliantObservations`, `nonCompliantObservations`, `notJudged`, `complianceRate` (percent, `null` when nothing was judged), `alerts`. Family rows: `date` and `alerts` only |
| `GET /api/reports/weekly?week=YYYY-MM-DD&format=json\|csv` | admin, nurse (assigned patients); family **403** | One week, Monday to Sunday, local time. `week` is any date inside it (default: the last complete week). Per patient: compliance, alerts, escalated, emergencies, acknowledged, median minutes to acknowledge. Summary adds monitoring outages and their minutes. CSV carries patient code and initials, never the name |

How an observation is judged: a detection of an identified patient with enough confidence (`needsReview` false), judged against the prescription in force at that moment. Detections that need review, detections with no prescription yet and fall indications are counted as `notJudged` and left out of the rate. Days are cut at local midnight in `REPORT_TIMEZONE` (default `America/Toronto`). Nothing is stored for reports; they are computed when read.

## Alerts
| Method and path | Who | Purpose |
|---|---|---|
| `GET /api/alerts?status=pending&level=warning` | nurse, admin, family (own) | List alerts, filterable |
| `GET /api/alerts/{id}` | as above | Alert detail with the detection and notification history. Each notification names its `recipient` (`name`, `role`) and `trigger` (`intake` or `escalation`) for admin and nurse; family sees the status of each message but not to whom it went |
| `POST /api/model/heartbeat` | model service (API key) | The pipeline reports it is alive, also when nobody is in view. Any detection counts as a report too |
| `GET /api/system/status` | any signed-in user | `monitoring`: `ok`, `paused` or `unknown`. Nurse and admin also see `lastSeenAt`, `modelVersion`, `timeoutMinutes`; admin also `unreachableCaregivers` |
| `GET /api/rooms` | admin | Known rooms and hallways with the number of assigned patients, for pickers. A new room is still created by typing it |
| `POST /api/alerts/{id}/acknowledge` | nurse, admin | Acknowledge an alert |

## Review queue
### `GET /api/detections?needs_review=true`
Low-confidence detections that produced no alert and are waiting for manual review (admin, nurse).

## Real-time updates
WebSocket (Socket.io), events pushed to the open dashboard:
- `alert.created`
- `alert.updated` (acknowledged, escalated)
- `detection.review` (new item in the review queue)

Clients only receive events for patients they are allowed to see.

## Implemented so far
`POST /api/detections`, `GET /api/detections?needs_review=true`, `GET /api/patients`, `POST /api/patients`, `GET /api/patients/{id}`, `PATCH /api/patients/{id}`, `POST /api/patients/{id}/prescriptions`, `PUT /api/patients/{id}/contacts`, `GET /api/alerts`, `GET /api/alerts/{id}`, `POST /api/alerts/{id}/acknowledge`. `POST /api/jobs/run` (API key): one pass of escalation and notification delivery, for hosting without a long-running process. `GET /api/patients/{id}/history`, `GET` and `POST /api/users`, `GET` and `PATCH /api/users/{id}`, `POST /api/users/{id}/password`, `POST /api/account/password`, `PUT /api/account/pushover`. Not yet: real-time updates.

Users and accounts: `POST /api/users` takes `{name, email, role, password}` (password at least 10 characters) and answers **409** for an email that already has an account. `PATCH /api/users/{id}` changes `name` and `isActive` only; an admin cannot deactivate themselves (**409**). A deactivated user is refused at once, even with an open session. User responses never contain password hashes or Pushover keys. `POST /api/account/password` takes `{currentPassword, newPassword}`; after 5 wrong current passwords it answers **429** for a while. `PUT /api/account/pushover` takes `{key}` (30 letters and digits, empty clears). `GET /api/patients/{id}/history` answers like `GET /api/patients/{id}` (**403** for a patient you may not see) and returns no detections and no Info alerts to family members.

Consent and ReID gallery (admin only; biometric references): consent is set with `POST /api/patients` (`consent`: `patient` or `substitute`, optional) or `PATCH /api/patients/{id}` with `consent`: `patient`, `substitute` or `withdrawn`. `withdrawn` deletes all of the patient's samples and clears the consent. `POST /api/patients/{id}/reid` takes `{embeddingRef, aid, isAssisted?}` and answers **409** without consent on file or for a discharged patient, **400** for a malformed reference (letters, digits and `. _ : / -`, no `..`, 200 characters at most) or an unknown aid. `GET /api/patients/{id}/reid` lists the samples. `DELETE /api/patients/{id}/reid` deletes all of them and `DELETE /api/patients/{id}/reid/{sampleId}` one. Discharging a patient deletes the samples; the consent record and the history stay. `GET /api/patients/{id}` shows `consent` and `reid.sampleCount` to admins only. For the model service: `GET /api/reid/gallery` (Bearer API key) returns `{samples: [{patient_code, embedding_ref, aid, assisted}]}` for admitted patients who consented. `POST /api/reid/enrol` (Bearer API key) takes `{patient_code, embeddingRef, aid, isAssisted?}` so the model service can register an embedding it has just created; it answers **201**, **404** for an unknown code, **409** without consent or for a discharged patient, **400** for malformed input, and never works with a session cookie.

Web Push (any signed-in user, own devices only): `GET /api/push/subscription` returns `{available, devices, publicKey}`; `POST` takes the browser's subscription JSON `{endpoint, keys: {p256dh, auth}}` (400 if not https or keys missing; 409 at 5 devices; 503 when the server has no VAPID keys); `DELETE` takes `{endpoint}`; `POST /api/push/test` sends a test without patient data to your own devices. Endpoints and keys are never returned. Env: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`. See `docs/web-push.md`.

Voice reminders (FR6, admin only, off by default): `GET /api/patients/{id}/voice` lists recordings (metadata only); `POST` takes `{label, mime, data (base64), recorderConsent: true}` (409 without the patient's consent, for a discharged patient, or at 3 recordings; 413 over 2 MB; 400 for a file that is not audio); `DELETE ?recordingId=n` removes one or, without it, all; `GET /api/patients/{id}/voice/{recordingId}/audio` returns the audio (`no-store`). Alert detail adds `voicePlays` (`at`, `location`, `status`, `error`) for staff, never for family. Settings keys: `voiceEnabled` (boolean), `voiceIdentityThreshold` (0 to 1, default 0.9), `voiceRepeatMinutes` (1 to 1440, default 5), `voiceMaxPlays` (1 to 10, default 3). Env: `VOICE_SPEAKER` (`mock` default, `off`), `VOICE_ENABLED`, `VOICE_IDENTITY_THRESHOLD`, `VOICE_REPEAT_MINUTES`, `VOICE_MAX_PLAYS`.

Abstentions (admin only): `GET /api/metrics/abstain?since=<ISO time>` returns `{total, abstained, abstainRate, merged, mergedRate, uncertain, uncertainRate, mergedFlagged, generatedAt}`. An abstention is an event with aid label `unknown`; `merged` counts those that came from merged clusters, `uncertain` the rest. Events may carry the optional audit fields `n_points` (integer) and `merged` (boolean). See `docs/simulated-replay.md`.

Latency (admin only): `GET /api/metrics/latency?since=<ISO time>&limit=<n>` returns `{count, p50Ms, p95Ms, maxMs, withinTargetPct, targetMs, generatedAt}` for notifications sent because of an incoming detection (received time to sent time, NFR1.1; escalation notifications are excluded). `generatedAt` is the server's clock, for marking "now" in a measurement.

Alert lifecycle: `pending` (waiting for acknowledgement) → `acknowledged` → `closed`. An acknowledged `warning` or `escalated` alert becomes `closed`, with `closedAt` set, when the same patient is next detected with the prescribed aid (an Info entry). Alerts that are still `pending` and `emergency` alerts are not closed by this. Info alerts are born `closed`.

Settings (admin only): `GET /api/settings` returns `{settings, defaults, changed}` (`changed` lists the keys an admin set). `PUT /api/settings` changes some of `identityConfidenceThreshold` and `aidConfidenceThreshold` (0 to 1), `cooldownMinutes` (0 to 1440, 0 turns it off), `ackTimeoutMinutes` (1 to 1440), `reminderMinutes` (0 to 1440, 0 turns reminders off), `heartbeatTimeoutMinutes` (1 to 1440) and `routing` (for `warning`, `escalated` and `emergency`, each a non-empty list of `nurse` and `family`); unknown keys, out-of-range values and an empty route answer **400**. `DELETE /api/settings?keys=cooldownMinutes,routing` returns those keys (all when `keys` is omitted) to the environment value or the default. Changes apply from the next detection.

Cooldown: a detection that repeats an episode which already raised a warning (within `COOLDOWN_MINUTES`, with no compliant sighting since) is stored but raises no new alert; the response has `alert_level: null`.

Reminders, honest delivery and monitoring (2026-12-01): an `escalated` or `emergency` alert that is still `pending` is sent again to the same people every `reminderMinutes` (default 10, 0 turns it off), at most 3 times; the message says "Reminder n". Acknowledging stops them and skips any still queued. When Pushover is configured, a recipient without a key gets a notification with `channel: "none"` that fails at once with a readable `error`; it is never reported as sent. Every notification in `GET /api/alerts/{id}` carries `error` (why the last attempt failed) for admin and nurse, never for family. With `PUBLIC_BASE_URL` set, a message links to `/alerts/{id}` (family: `/home`); the link holds no personal data. The model service must call `POST /api/model/heartbeat` (about every 30 s). If neither a heartbeat nor a detection arrives for `heartbeatTimeoutMinutes` (default 3), the web system opens one `model_offline` event and notifies active admins and nurses once ("monitoring paused: patients are NOT being monitored"); the event closes at the next report, and messages not yet sent by then are skipped. Before the first report ever, the state is `unknown` and nothing is raised. `POST /api/jobs/run` also returns `reminded` and `monitoring`.

Escalation and notifications: an alert created as `warning` has an `ackDeadline`; if it is still `pending` at that time its `level` becomes `escalated` and `escalatedAt` is set. `GET /api/alerts/{id}` lists the notifications (channel, status `queued`/`sent`/`failed`/`skipped`, attempts).

Patient management notes: `POST /api/patients` takes `{code, name, initials?, age?, room?, aid}` and answers **409** for a code already used and **400** for invalid input or an unknown aid. `PATCH` changes only the keys sent, including `status: "discharged" | "active"`. `POST .../prescriptions` takes `{aid}`, closes the open prescription and answers **409** if that aid is already current. `PUT .../contacts` takes `{userIds: [...]}` and replaces the whole set; only active nurses and family members can be assigned (**400** otherwise). `GET /api/patients/{id}` returns prescription history and caregivers to admin only; a nurse or family member who is not assigned gets **403**.

## Open questions
- Exact label set of the aid classifier (from the Kirkby models).
- Whether the real-time channel is Socket.io on a separate Node process or Server-Sent Events (see `docs/decisions.md`).
- Pagination and filtering conventions.
