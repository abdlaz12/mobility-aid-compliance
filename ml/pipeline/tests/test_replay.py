import json
import tempfile
import unittest
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from mobility_pipeline import classes
from mobility_pipeline.replay import ReplayConfig, Replayer, Row, load_scenario, load_table, run_scenario
from mobility_pipeline.publisher import REQUIRED

SC = Path(__file__).resolve().parents[1] / "scenarios"
START = datetime(2026, 12, 14, 12, 0, 0, tzinfo=timezone.utc)


def events_of(name):
    ev, rep, sc = run_scenario(SC / f"{name}.json", start=START)
    return ev, rep, sc


def rows(track, aid, n=60, conf=0.9, x=0.0, merged=False, y0=2.0, dy=0.05, rec="r"):
    return [Row(rec, f, f / 10, track, x, y0 + dy * f, aid, conf, 800, merged) for f in range(n)]


def merge(*lists):
    """Two people in the same frames: rows of equal frame number are grouped by the replayer."""
    return [r for l in lists for r in l]


def replayer(patients=None):
    return Replayer(ReplayConfig(), "H-2", patients or {"1": "P-1", "2": "P-2"}, START)


class ClassNames(unittest.TestCase):
    def test_the_seven_classes_map_to_web_labels(self):
        got = {n: classes.label_of_name(n) for n in ["Walking", "Crutches", "Cane", "Walker", "RollatorWalking", "RollatorShuffling", "Wheelchair", "Unknown"]}
        self.assertEqual(got, {"Walking": "none", "Crutches": "crutches", "Cane": "cane", "Walker": "walker", "RollatorWalking": "rollator",
                               "RollatorShuffling": "rollator", "Wheelchair": "wheelchair", "Unknown": "unknown"})

    def test_spelling_variants_are_accepted_and_a_typo_is_not_an_abstention(self):
        self.assertEqual(classes.label_of_name("rollator walking"), "rollator")
        with self.assertRaises(ValueError):
            classes.label_of_name("Wheelchar")


class Smoothing(unittest.TestCase):
    def test_flicker_is_smoothed_and_does_not_flood(self):
        ev, rep, _ = events_of("flicker")
        self.assertLessEqual(len(ev), 15)  # 200 frames in
        self.assertEqual({e["aid"]["label"] for e in ev}, {"walker"})

    def test_no_clear_majority_abstains(self):
        ev, rep, _ = events_of("no_majority")
        self.assertEqual([e["aid"]["label"] for e in ev], ["unknown"])
        self.assertEqual((rep.abstain_uncertain, rep.abstain_merged), (1, 0))

    def test_low_mean_confidence_abstains_even_with_a_clear_majority(self):
        ev = replayer().run(rows(1, "Walker", conf=0.3))
        self.assertEqual([e["aid"]["label"] for e in ev], ["unknown"])

    def test_no_decision_before_enough_frames(self):
        self.assertEqual(replayer().run(rows(1, "Walker", n=8)), [])

    def test_an_abstention_is_reported_once_not_every_two_seconds(self):
        ev = replayer().run(rows(1, "Walker", n=300, conf=0.3))
        self.assertEqual(len(ev), 1)

    def test_a_steady_person_is_reported_every_two_seconds(self):
        ev = replayer().run(rows(1, "Walker", n=100))
        self.assertTrue(4 <= len(ev) <= 7, len(ev))  # 10 s, minus the first second


class Merged(unittest.TestCase):
    def test_a_merged_cluster_is_unknown_whatever_class_it_says(self):
        ev, rep, _ = events_of("merged_cluster")
        self.assertEqual([(e["aid"]["label"], e.get("merged")) for e in ev], [("unknown", True)])
        self.assertEqual(rep.abstain_merged, 1)
        self.assertTrue(all(e["n_points"] > 0 for e in ev))

    def test_a_few_merged_frames_do_not_spoil_a_clear_answer(self):
        data = rows(1, "Walker", n=60)
        for r in data[10:13]:
            r.merged = True
        ev = replayer().run(data)
        self.assertEqual({e["aid"]["label"] for e in ev}, {"walker"})


class Companion(unittest.TestCase):
    def test_a_walking_companion_beside_a_wheelchair_is_not_identified(self):
        ev, rep, _ = events_of("wheelchair_companion")
        walkers = [e for e in ev if e["person_track_id"] == "t-2"]
        self.assertTrue(walkers)
        self.assertTrue(all(e["identity"]["patient_id"] is None for e in walkers), "no walker event may carry a patient")
        self.assertTrue(all(e["identity"]["patient_id"] == "P-SIM-1" for e in ev if e["person_track_id"] == "t-1"))
        self.assertEqual(rep.companions, len(walkers))

    def test_a_walker_far_from_the_wheelchair_keeps_their_own_identity(self):
        ev, rep, _ = events_of("passerby_far")
        walkers = [e for e in ev if e["person_track_id"] == "t-2"]
        self.assertTrue(walkers and all(e["identity"]["patient_id"] == "P-SIM-4" for e in walkers))
        self.assertEqual(rep.companions, 0)

    def test_a_walker_close_but_moving_differently_is_not_a_companion(self):
        wc = rows(1, "Wheelchair", n=60, x=0.0, dy=0.0)  # stands still
        walk = rows(2, "Walking", n=60, x=0.6, y0=0.0, dy=0.08)  # passes by quickly, starting near
        ev = replayer().run(merge(wc, walk))
        self.assertTrue(any(e["person_track_id"] == "t-2" and e["identity"]["patient_id"] == "P-2" for e in ev))

    def test_the_first_event_of_a_companion_never_carries_a_patient(self):
        ev, _, _ = events_of("wheelchair_companion")
        first = min((e for e in ev if e["person_track_id"] == "t-2"), key=lambda e: e["timestamp"])
        self.assertIsNone(first["identity"]["patient_id"])

    def test_a_plain_violation_still_reaches_the_web_system(self):
        ev, rep, _ = events_of("walking_no_aid")
        self.assertTrue(ev and all(e["aid"]["label"] == "none" and e["identity"]["patient_id"] == "P-SIM-8" for e in ev))


class Tracks(unittest.TestCase):
    def test_rows_without_track_id_follow_the_nearest_person(self):
        a = rows(None, "Walker", n=60, x=0.0)
        b = rows(None, "Cane", n=60, x=3.0)
        ev = Replayer(ReplayConfig(), "H-2", {}, START).run(merge(a, b))
        self.assertEqual(Counter(e["aid"]["label"] for e in ev).keys(), {"walker", "cane"})
        self.assertEqual(len({e["person_track_id"] for e in ev}), 2)

    def test_a_track_that_disappears_starts_over(self):
        early = rows(1, "Walker", n=30)
        late = [Row("r", 100 + i, 10.0 + i / 10, 1, 0, 9, "Cane", 0.9, 800, False) for i in range(30)]
        ev = replayer().run(early + late)
        self.assertEqual([e["aid"]["label"] for e in ev][-1], "cane")


class Events(unittest.TestCase):
    def test_events_have_the_contract_fields_and_no_points(self):
        for name in ["wheelchair_companion", "merged_cluster", "walking_no_aid"]:
            for e in events_of(name)[0]:
                self.assertTrue(REQUIRED <= set(e), name)
                self.assertEqual(set(e) - REQUIRED, {"model_version", "n_points", "merged"} & set(e))
                self.assertTrue(e["model_version"].startswith("simulated:"))
                self.assertTrue(0 <= e["aid"]["confidence"] <= 1 and isinstance(e["n_points"], int))

    def test_replaying_twice_gives_the_same_event_ids(self):
        self.assertEqual([e["event_id"] for e in events_of("flicker")[0]], [e["event_id"] for e in events_of("flicker")[0]])

    def test_unidentified_people_have_confidence_zero_and_no_code(self):
        ev = Replayer(ReplayConfig(), "H-2", {}, START).run(rows(7, "Walker"))
        self.assertTrue(ev and all(e["identity"] == {"patient_id": None, "confidence": 0.0} for e in ev))


class Safety(unittest.TestCase):
    def test_a_scenario_must_say_it_is_simulated(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "x.json"
            p.write_text(json.dumps({"name": "x", "table": "x.csv", "room_id": "H-2"}))
            with self.assertRaises(ValueError):
                load_scenario(p)

    def test_every_committed_scenario_is_simulated_and_has_expectations(self):
        for p in sorted(SC.glob("*.json")):
            sc = load_scenario(p)
            self.assertIn("expect", sc, p.name)
            self.assertTrue(set(sc["track_patients"].values()) <= {x["code"] for x in sc["patients"]}, p.name)

    def test_a_table_with_an_unknown_class_is_refused(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "t.csv"
            p.write_text("recording_id,frame,t,track_id,x,y,aid,confidence,n_points,merged\nr,0,0.0,1,0,0,Bicycle,0.9,100,false\n")
            with self.assertRaises(ValueError):
                load_table(p)


if __name__ == "__main__":
    unittest.main()
