# Simulated replay of model output

Implements phase A of the integration spec (`integration_spec_model_to_web.md`, 14 Dec 2026): the web side reads a **simulated** prediction table in the format of section 3 of that spec and behaves as it would for the real model. Everything here is labelled SIMULATED. No participant data, no points, no real table is used or needed.

```
prediction table (CSV, one row per person per frame)
   → adapter (ml/pipeline/mobility_pipeline/replay.py): smooth, merged → unknown, companion rule, link to a patient
   → detection events (contracts/detection-event.schema.json)
   → web intake → compliance check → alert / review queue
```
Run it all with one command: `scripts/demo-replay.sh` (throw-away database; `--keep` leaves the web system running). Only the adapter, not the web system, knows about frames, windows and companions: the web system sees ordinary events.

## Table (spec section 3) → event
| Table column | Event field | Note |
|---|---|---|
| `recording_id`, `frame` | part of `event_id` (a fixed-namespace UUID of recording, track and frame) | Replaying the same table twice sends the same ids, so the web system drops the repeats |
| `t` | `timestamp` | Start time plus `t`. A replay ends "now", because intake refuses events from the future |
| `track_id` (may be empty) | `person_track_id` = `t-<n>` | An empty id joins the nearest person within 1 m, else a new temporary person |
| `x`, `y` | not sent | Used by the adapter only, for the companion rule |
| `aid` (7 classes or `Unknown`) | `aid.label` | Walking → `none`; both rollator classes → `rollator`; `Unknown` → `unknown`. An unlisted class name is an **error**, never a quiet abstention |
| `confidence` | `aid.confidence` | Mean over the winning frames of the window |
| `n_points`, `merged` | `n_points`, `merged` (both optional, stored for audit) | Median over the window; `merged` only when the abstention came from merged clusters |
| (no identity in the table) | `identity.patient_id` | From the scenario file (see limits) |

## Rules the adapter applies (all configurable, see `ReplayConfig`)
1. **Smooth.** The aid of a person is the majority class over a 3 s window (30 frames at 10 Hz). No decision before 10 frames and 1 s. A steady person is reported every 2 s; a change is reported at once.
2. **Abstain, do not guess.** If no class holds 60% of the window, or the mean confidence of the winning frames is below 0.5, the label is `unknown`. An abstention is reported once when it starts, so it does not fill the review queue.
3. **Merged is unknown.** A merged cluster counts as an `unknown` vote whatever class the model gave it. Only if most of the window is merged does the event carry `merged: true`; a few stray merged frames do not spoil a clear answer.
4. **Companion.** A person classed Walking who stays within 1 m of a wheelchair and moves with it (velocity difference at most 0.3 m/s over at least 1 s) is a companion: the event is sent as an unidentified person, so no alert can come from it. Someone passing at a distance, or close but moving differently, keeps their own identity and is judged by their own prescription.
5. **Patient-first.** An alert needs an identified patient whose detected aid breaks the prescription. `unknown` never alerts: the backend sends it to the review queue (tested: `abstain:` tests in `web/src/lib/escalation.integration.ts`, and the replay scenarios).

## The six scenarios (`ml/pipeline/scenarios/`, regenerate with `python3 scenarios/generate.py`)
| Scenario | What it proves |
|---|---|
| `wheelchair_companion` | The companion, linked to a patient prescribed a walker (the worst case), raises **no** alert. The first event of a companion never carries a patient |
| `passerby_far` | A walking person 5 m from a wheelchair is not a companion: exactly one Warning for their own violation |
| `merged_cluster` | Patient plus the person pushing, labelled Walking: the adapter abstains, no alert, one review item |
| `flicker` | A class that flips between frames is smoothed: 10 events for 200 frames, no false warning |
| `no_majority` | No class reaches 60%: `unknown`, no alert |
| `walking_no_aid` | A real violation still raises exactly one Warning, so the rules do not just mute everything |

## Numbers for the paper and for debugging a missing alert
`GET /api/metrics/abstain` (admin): events, abstentions, how many were merged and how many uncertain, with rates. `python -m mobility_pipeline replay` prints the same per scenario, at decision level. Detections keep `merged` and `n_points` in the database, never points.

## Limits (say these in any demo)
- **The link from a person to a patient is simulated.** The table has no identity. The scenario file maps `track_id` to a patient code. With real data this needs ReID (not integrated on this data) or another rule; until then a real table gives no alerts, only unidentified people.
- The aid labels are simulated too. This shows how the system treats model output; it says nothing about how good the model is.
- Positions and velocities decide the companion rule. A companion who touches the wheelchair at 0.1 to 0.3 m arrives as a merged cluster and is handled by abstaining.
- The web UI shows a **SIMULATED DATA** notice to admins and nurses whenever the latest detections carry a model version containing `simulated` or `stub`. Family do not see it (their status call carries no model version).

## Open (from the spec, still to confirm with the supervisor)
Smoothing window length (3 s is a proposal), exact alert tiers and timings from Kirkby's chapter 5 (the demo uses the current settings: 10 minutes to escalate, at most 3 reminders), the scope of phase C (a live feed), and how a detection is linked to a patient once ReID is available.
