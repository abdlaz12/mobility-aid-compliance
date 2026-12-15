# Requirements traceability

Status of each requirement in `docs/requirements.md` (from proposal v3), and which check proves it. Updated 2026-11-19, web system only. Run all the checks with `npm run test:all` in `web/`.

Status: **Done** = implemented and tested. **Partial** = part of it works, the rest is named. **Not started**. **Not applicable** = outside the web system or a policy.

Test names: *unit* = `web/src/lib/*.test.ts`, *integration* = `web/src/lib/escalation.integration.ts`, *access* = `web/scripts/test-access.mjs`, *replay* = `web/scripts/replay-scenarios.mjs`, *latency* = `web/scripts/measure-latency.mjs`.

## Functional requirements
| ID | Status | Evidence and notes |
|---|---|---|
| FR1.1 register a patient | Done | access (patients, caregivers). Consent can be recorded at registration. |
| FR1.2 update prescription and caregivers | Done | access (prescriptions keep history, caregivers replaced) |
| FR1.3 enrol in the ReID gallery | Partial | Backend stores sample references, needs consent, admin only; the model service reads the gallery and registers samples with its API key: integration, access. The embeddings are made and kept by the model service (`ml/pipeline`, `docs/pipeline.md`); the web page for calibration upload waits on a decision. |
| FR1.4 deactivate, delete embeddings on request | Done | access (discharge deletes samples, delete one or all, withdrawal), integration |
| FR2.1 intake endpoint | Done | access, generator, latency |
| FR2.2 reject malformed payloads | Done | unit (validator), access (types, lengths, size, future timestamps, non-object bodies) |
| FR2.3 mock generator | Done | `tools/mock-generator`, run by `test:all` |
| FR3.1 compare with prescription | Done | unit, replay |
| FR3.2 low confidence flagged, no alert | Done | unit, replay (including the exact threshold boundary) |
| FR3.3 cooldown | Done | unit, integration (5 cases), replay (one warning per episode) |
| FR3.4 unrecognised people excluded | Done | unit, replay |
| FR4.1 compliant detection is a silent Info entry | Done | unit, access |
| FR4.2 Warning without the prescribed aid | Done | unit, replay |
| FR4.3 Emergency from a fall indication | Done | unit, replay. Only an externally supplied event, as the proposal says. |
| FR4.4 routing by level and caregiver list | Done | integration, unit. Routing is configurable. |
| FR5 phone notification (Web Push from the installed website) | Built, not tried on a real phone | unit (channel, failures, encryption with real VAPID keys), integration (channel choice, device clean-up), access, browser (manifest, service worker, pushed message). See docs/web-push.md |
| FR5.1 push to the nurse on a Warning | Partial | Queue, retry and the Pushover adapter are tested against a simulated service, including refused keys, refused tokens, 429 and 5xx, and a person without a key (shown as failed, never as sent). Not yet tried with a real account: run `node web/scripts/try-pushover.mjs <user key> --send` with your own token. |
| FR5.2 push to nurse and family on Escalated or Emergency | Partial | As FR5.1, plus reminders (every 10 minutes, at most 3) while nobody acknowledges: integration |
| FR5.3 explicit acknowledgement | Partial | Nurse and admin acknowledge. Open question: should family members acknowledge too? (access) |
| FR5.4 unacknowledged Warning escalates | Done | integration (100 of 100 escalate, nothing else does, concurrent runs escalate once), live check of the background loop |
| FR6 audio reminders (stretch) | Built, mock speaker only | unit (policy, audio checks), integration (11: plays, threshold, review never plays, repeat and maximum, emergency never plays, timeout, deletion on discharge and consent withdrawal), access (roles), browser (mock and live). No speaker hardware; not approved by the supervisor. |
| FR7 activity recognition (stretch) | Not started | |
| FR8 mobility trends (stretch) | Partial | The per-day compliance series (`/api/patients/{id}/trend`) is the trend of the aid use. Walking speed, distance and activity need the activity model and are not started. |
| FR9.1 real-time dashboard | Partial | Dashboard works and refreshes every 15 s. No push channel (Server-Sent Events or Socket.io undecided). |
| FR9.2 role-based access | Done | access (the 253 access checks cover every role against every endpoint area) |
| FR9.3 weekly reports (stretch) | Partial | unit (week arithmetic, judging, CSV), access (roles, bad parameters, no full names). The report is computed on request as JSON or CSV; it is not generated or sent on a schedule yet. |
| FR9.4 trend charts (stretch) | Partial | The data endpoint is done and tested (unit, access). The chart in the interface is not built yet. |
| FR10 person segmentation | Not applicable | ML contribution, not in the web system. `ml/pipeline` wires segmentation and masking to classification and ReID (16 unit tests, stand-in models) |

## Non-functional requirements
| ID | Status | Evidence and notes |
|---|---|---|
| NFR1.1 intake to notification, p95 at most 5 s | Done, with limits | latency: p95 96 ms over 1,100 notifications on one machine with the log channel. Repeat with Pushover and PostgreSQL on the deployment server. |
| NFR1.2 10 patients at once | Done, with limits | latency: 10 patients at once, p95 96 ms against 16 ms for one patient. Same limits. |
| NFR2.1 no RGB imagery | Done by design | The event schema has no image field; unknown fields are rejected (unit, access). |
| NFR2.2 encryption at rest and in transit | Not started | Needs the deployment setup (HTTPS, database and disk encryption). |
| NFR2.3 server-side roles, 403 | Done | access |
| NFR2.4 Canadian and Ontario privacy law | Not applicable | Policy; see proposal section 7. Consent recording and embedding deletion support it. |
| NFR3.1 four browsers | Not verified | Checked in Chromium only. Redo when the Figma frontend is built. |
| NFR3.2 usable from 375 px | Not verified for the new frontend | Checked for the first interface; redo for the Figma design. |
| NFR3.3 minimal notification content | Done | unit (no full name, room, aid, time, initials and code) |
| NFR4.1 store before notifying | Done | integration, access |
| NFR4.2 queue and retry | Done | integration (retry with backoff, permanent failure, concurrent delivery) |
| NFR4.3 (added) the care team learns when monitoring stops | Done, with limits | integration, access (heartbeat, one outage event, admins and nurses told once, resolved on the next report). The pipeline sends the heartbeat (`ml/pipeline`). Unproven against a real pipeline. |
| NFR5.1 intake decoupled from the notification engine | Partial | Delivery runs after the response from a database queue, not a separate event queue. |
| NFR5.2 settings configurable without redeploy | Done | unit, integration, access (thresholds, cooldown, timeout, routing) |
| NFR6.1 training on DRAC, inference on a Carleton server | Not applicable | Deployment of the ML side |
| NFR6.2 containerised web server | Not started | Dockerfile and a PostgreSQL setup are still to do and need a machine with Docker |
