"""Generates the SIMULATED prediction tables and scenario files in this folder. Run: python3 scenarios/generate.py

Every table has the columns of the integration spec (section 3). No participant data is used or needed: the numbers come
from a seeded random generator, so the files are the same every time and are safe to keep in git. Each scenario is a case
that the patient-first rules must get right, including the ones that would raise a FALSE alarm if the rules were missing.
"""
import csv
import json
import random
from pathlib import Path

HERE = Path(__file__).parent
HZ = 10
COLUMNS = ["recording_id", "frame", "t", "track_id", "x", "y", "aid", "confidence", "n_points", "merged"]


def table(name, rows):
    rows.sort(key=lambda r: (r["frame"], str(r["track_id"])))
    with (HERE / f"{name}.csv").open("w", newline="") as f:
        w = csv.DictWriter(f, COLUMNS)
        w.writeheader()
        for r in rows:
            w.writerow({**r, "merged": str(r["merged"]).lower()})


def row(rec, frame, track, x, y, aid, conf, pts, merged=False):
    return {"recording_id": rec, "frame": frame, "t": round(frame / HZ, 2), "track_id": track, "x": round(x, 3), "y": round(y, 3),
            "aid": aid, "confidence": round(conf, 3), "n_points": pts, "merged": merged}


def scenario(name, description, patients, track_patients, expect):
    sc = {"simulated": True, "name": name, "description": description, "room_id": "H-2", "table": f"{name}.csv",
          "patients": [{"code": c, "name": f"Simulated {c}", "aid": a} for c, a in patients.items()],
          "track_patients": track_patients, "expect": expect}
    (HERE / f"{name}.json").write_text(json.dumps(sc, indent=2) + "\n")


def jitter(rng, v, s):
    return v + rng.gauss(0, s)


def wheelchair_companion():
    """The patient in a wheelchair, someone walking beside them at 0.5 m and moving with them. The scenario links the
    companion to a patient who is prescribed a walker: without the companion rule this would be a false Warning."""
    rng, rec, rows = random.Random(11), "sim-wheelchair-companion", []
    for f in range(200):
        y = 2 + 0.06 * f
        rows.append(row(rec, f, 1, jitter(rng, 0.0, 0.02), y, "Wheelchair", rng.uniform(0.85, 0.97), rng.randint(900, 1200)))
        rows.append(row(rec, f, 2, jitter(rng, 0.5, 0.04), y + jitter(rng, 0.0, 0.05), "Walking", rng.uniform(0.8, 0.95), rng.randint(500, 800)))
    table("wheelchair_companion", rows)
    scenario("wheelchair_companion", "Patient in a wheelchair with a walking companion 0.5 m away, moving together. The companion must not raise an alert.",
             {"P-SIM-1": "wheelchair", "P-SIM-2": "walker"}, {"1": "P-SIM-1", "2": "P-SIM-2"}, {"warnings": {"P-SIM-1": 0, "P-SIM-2": 0}})


def passerby_far():
    """A wheelchair user waiting, and somebody walking past 5 m away. That is NOT a companion: the walker patient is judged by their own prescription."""
    rng, rec, rows = random.Random(12), "sim-passerby-far", []
    for f in range(200):
        rows.append(row(rec, f, 1, jitter(rng, -1.0, 0.02), 3.0, "Wheelchair", rng.uniform(0.85, 0.97), rng.randint(900, 1200)))
        rows.append(row(rec, f, 2, jitter(rng, 4.0, 0.04), 0.06 * f + jitter(rng, 0, 0.05), "Walking", rng.uniform(0.8, 0.95), rng.randint(500, 800)))
    table("passerby_far", rows)
    scenario("passerby_far", "Wheelchair patient waiting; a walker patient walks past without the walker, 5 m away. Not a companion, so ONE warning for the walker patient (cooldown stops repeats).",
             {"P-SIM-3": "wheelchair", "P-SIM-4": "walker"}, {"1": "P-SIM-3", "2": "P-SIM-4"}, {"warnings": {"P-SIM-3": 0, "P-SIM-4": 1}})


def merged_cluster():
    """Somebody pushes the wheelchair at 0.2 m. The model returns one merged cluster and often says Walking: forced into a class this would be a false Warning."""
    rng, rec, rows = random.Random(13), "sim-merged-cluster", []
    for f in range(200):
        aid = rng.choice(["Walking", "Walking", "Walking", "Wheelchair"])
        rows.append(row(rec, f, 1, jitter(rng, 0.0, 0.03), 2 + 0.05 * f, aid, rng.uniform(0.75, 0.92), rng.randint(1400, 1900), merged=True))
    table("merged_cluster", rows)
    scenario("merged_cluster", "A merged cluster (patient plus the person pushing the wheelchair). The adapter must abstain: no alert, one review item.",
             {"P-SIM-5": "wheelchair"}, {"1": "P-SIM-5"}, {"warnings": {"P-SIM-5": 0}, "min_unknown_events": 1})


def flicker():
    """A walker patient whose class flips between frames (80% Walker). The window must smooth it: few events, no false warning."""
    rng, rec, rows = random.Random(14), "sim-flicker", []
    for f in range(200):
        aid = rng.choices(["Walker", "Cane", "Crutches", "Walking"], [0.82, 0.07, 0.06, 0.05])[0]
        rows.append(row(rec, f, 1, jitter(rng, 0.0, 0.03), 2 + 0.05 * f, aid, rng.uniform(0.7, 0.95), rng.randint(700, 1000)))
    table("flicker", rows)
    scenario("flicker", "A walker patient whose predicted class flips between frames. Smoothing must keep it at Walker: no false warning and far fewer events than frames.",
             {"P-SIM-6": "walker"}, {"1": "P-SIM-6"}, {"warnings": {"P-SIM-6": 0}, "max_events": 15})


def no_majority():
    """The classes rotate with no clear winner: the adapter must say unknown rather than choose."""
    rng, rec, rows = random.Random(15), "sim-no-majority", []
    for f in range(200):
        aid = ["Walker", "Cane", "Crutches", "Walking"][(f // 3 + rng.randint(0, 1)) % 4]
        rows.append(row(rec, f, 1, jitter(rng, 0.0, 0.03), 2 + 0.05 * f, aid, rng.uniform(0.7, 0.9), rng.randint(700, 1000)))
    table("no_majority", rows)
    scenario("no_majority", "No class holds 60% of the window. The adapter abstains: no alert, flagged for review.",
             {"P-SIM-7": "walker"}, {"1": "P-SIM-7"}, {"warnings": {"P-SIM-7": 0}, "min_unknown_events": 1})


def walking_no_aid():
    """The plain violation: a cane patient walks without the cane. This one MUST alert, so the rules are not just muting everything."""
    rng, rec, rows = random.Random(16), "sim-no-aid", []
    for f in range(200):
        rows.append(row(rec, f, 1, jitter(rng, 0.0, 0.03), 2 + 0.06 * f, "Walking", rng.uniform(0.85, 0.97), rng.randint(600, 900)))
    table("walking_no_aid", rows)
    scenario("walking_no_aid", "A cane patient walks without the cane. Exactly one warning.",
             {"P-SIM-8": "cane"}, {"1": "P-SIM-8"}, {"warnings": {"P-SIM-8": 1}})


if __name__ == "__main__":
    for fn in (wheelchair_companion, passerby_far, merged_cluster, flicker, no_majority, walking_no_aid):
        fn()
    print("written:", ", ".join(sorted(p.name for p in HERE.glob("*.csv"))))
