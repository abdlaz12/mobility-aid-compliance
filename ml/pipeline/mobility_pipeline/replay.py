"""Replay of an exported prediction table (docs: integration spec, section 3) into detection events.

The table has one row per detected person per frame (about 10 frames per second): recording_id, frame, t, track_id, x, y,
aid, confidence, n_points, merged. It holds NO points, only the model's answers. This module turns it into the events
of contracts/detection-event.schema.json, and decides in between what the web system must never have to decide:

  1. SMOOTH. A single frame is noisy. The aid of a person is the majority class over a window (default 3 s). If no
     class holds at least `min_share` of the window, or the mean confidence of the winning frames is below
     `min_confidence`, the answer is "unknown": the adapter ABSTAINS instead of picking a class.
  2. MERGED. A cluster that looks like several people is an "unknown" vote, whatever class the model gave it.
  3. COMPANION. A person classed Walking who stays within `companion_distance` of a wheelchair and moves with it (similar
     velocity) is a companion, not a patient. The event is sent as an unidentified person, so no alert can come from it.
  4. LINK. The table has no identity. A scenario file says which patient each track is (SIMULATED; with real data this
     link needs ReID or another rule). A track with no entry is an unidentified person.

Everything here is pure (no network, no clock): `Replayer.run(rows)` returns events and a report, so it is easy to test.
"""
from __future__ import annotations

import csv
import json
import uuid
from collections import Counter, defaultdict, deque
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .classes import label_of_name

NAMESPACE = uuid.UUID("6f1d1c3e-0b7a-4c52-9d6e-2a5a7e0c9a11")  # fixed, so replaying a table twice gives the same event ids


@dataclass
class Row:
    recording_id: str
    frame: int
    t: float
    track_id: int | None
    x: float
    y: float
    aid: str
    confidence: float
    n_points: int
    merged: bool


@dataclass
class ReplayConfig:
    window_s: float = 3.0            # smoothing window (the spec asks for 2 to 3 seconds)
    min_frames: int = 10             # no decision before this many frames of the person (1 s at 10 fps)
    min_share: float = 0.6           # the majority class must hold this share of the window, else abstain
    min_confidence: float = 0.5      # and the mean confidence of its frames must reach this, else abstain
    emit_every_s: float = 2.0        # a steady person is reported this often; a change is reported at once
    track_timeout_s: float = 3.0     # a track unseen for this long starts over (the spec: tracks break after about 3 s)
    new_track_distance: float = 1.0  # metres: a row without track_id joins the nearest track within this distance
    companion_distance: float = 1.0  # metres between a walking person and a wheelchair (the spec: below about 1 m)
    companion_speed_diff: float = 0.3  # m/s: "moves with it"
    companion_min_s: float = 1.0     # seconds of shared movement needed before the speed comparison means anything
    identity_confidence: float = 0.95  # SIMULATED link between a track and a patient, so it is a fixed, honest constant
    model_version: str = "simulated-replay"


@dataclass
class Report:
    """What happened, in numbers that a paper or a debugging session needs (frames, not only events)."""
    frames_judged: int = 0           # person-frames that went into a decision
    decisions: Counter = field(default_factory=Counter)  # label -> number of decisions
    abstain_merged: int = 0          # decisions that abstained because of merged clusters
    abstain_uncertain: int = 0       # decisions that abstained for lack of a majority or of confidence
    companions: int = 0              # decisions where a walking person was recognised as a companion
    events: int = 0

    def summary(self) -> dict:
        n = sum(self.decisions.values())
        return {
            "decisions": n, "events": self.events, "by_label": dict(self.decisions),
            "abstain_merged": self.abstain_merged, "abstain_uncertain": self.abstain_uncertain,
            "abstain_rate": round((self.abstain_merged + self.abstain_uncertain) / n, 4) if n else None,
            "companions": self.companions,
        }


def load_table(path: str | Path) -> list[Row]:
    """Read a table of the spec (CSV with a header, or JSON lines). Empty track_id means null."""
    p = Path(path)
    records: list[dict] = []
    if p.suffix == ".jsonl":
        records = [json.loads(line) for line in p.read_text().splitlines() if line.strip()]
    else:
        with p.open(newline="") as f:
            records = list(csv.DictReader(f))
    rows = []
    for r in records:
        tid = r.get("track_id")
        merged = r.get("merged")
        rows.append(Row(
            recording_id=str(r["recording_id"]), frame=int(r["frame"]), t=float(r["t"]),
            track_id=None if tid in (None, "", "null", "None") else int(tid),
            x=float(r["x"]), y=float(r["y"]), aid=str(r["aid"]), confidence=float(r["confidence"]),
            n_points=int(r.get("n_points") or 0),
            merged=merged is True or str(merged).strip().lower() in ("1", "true", "yes"),
        ))
    for r in rows:
        label_of_name(r.aid)  # fail early and loudly on a class nobody knows
    return rows


@dataclass
class _Track:
    key: str
    rows: deque = field(default_factory=deque)
    last_seen: float = float("-inf")
    last_emit_t: float = float("-inf")
    last_label: str | None = None


class Replayer:
    def __init__(self, cfg: ReplayConfig, room_id: str, track_patients: dict[str, str], start: datetime):
        self.cfg, self.room_id, self.track_patients, self.start = cfg, room_id, track_patients, start
        self.tracks: dict[str, _Track] = {}
        self.report = Report()
        self._anon = 0

    # -- track keys --------------------------------------------------------------------------------------------
    def _key(self, row: Row, claimed: set[str]) -> str:
        if row.track_id is not None:
            return str(row.track_id)
        best, best_d = None, self.cfg.new_track_distance
        for k, tr in self.tracks.items():
            if not k.startswith("u") or k in claimed or row.t - tr.last_seen > self.cfg.track_timeout_s or not tr.rows:
                continue
            d = ((tr.rows[-1].x - row.x) ** 2 + (tr.rows[-1].y - row.y) ** 2) ** 0.5
            if d <= best_d:
                best, best_d = k, d
        if best is None:
            self._anon += 1
            best = f"u{self._anon}"
        return best

    # -- one person over one window -----------------------------------------------------------------------------
    def _decide(self, tr: _Track) -> tuple[str, float, bool, int, str]:
        """(label, confidence, merged, n_points, why) for the window of one track."""
        rows = list(tr.rows)
        n = len(rows)
        merged_n = sum(1 for r in rows if r.merged)
        votes = Counter("unknown" if r.merged else label_of_name(r.aid) for r in rows)
        label, count = votes.most_common(1)[0]
        mean_all = sum(r.confidence for r in rows) / n
        n_points = int(sorted(r.n_points for r in rows)[n // 2])
        if label == "unknown":
            why = "merged" if merged_n * 2 >= n else "uncertain"  # mostly merged frames, or mostly Unknown answers
            return "unknown", mean_all, merged_n * 2 >= n, n_points, why
        win = [r for r in rows if not r.merged and label_of_name(r.aid) == label]
        mean_win = sum(r.confidence for r in win) / len(win)
        if count / n < self.cfg.min_share:
            return "unknown", mean_all, False, n_points, "uncertain"
        if mean_win < self.cfg.min_confidence:
            return "unknown", mean_win, False, n_points, "uncertain"
        return label, mean_win, False, n_points, "ok"

    def _velocity(self, tr: _Track) -> tuple[float, float] | None:
        a, b = tr.rows[0], tr.rows[-1]
        dt = b.t - a.t
        return None if dt < self.cfg.companion_min_s else ((b.x - a.x) / dt, (b.y - a.y) / dt)

    def _is_companion(self, tr: _Track, wheelchairs: list[_Track]) -> bool:
        v = self._velocity(tr)
        if v is None:
            return False
        for wc in wheelchairs:
            vw = self._velocity(wc)
            if vw is None:
                continue
            shared = {r.frame: r for r in wc.rows}
            ds = [((r.x - shared[r.frame].x) ** 2 + (r.y - shared[r.frame].y) ** 2) ** 0.5 for r in tr.rows if r.frame in shared]
            if len(ds) < self.cfg.min_frames or sum(ds) / len(ds) >= self.cfg.companion_distance:
                continue
            if ((v[0] - vw[0]) ** 2 + (v[1] - vw[1]) ** 2) ** 0.5 <= self.cfg.companion_speed_diff:
                return True
        return False

    # -- the replay ----------------------------------------------------------------------------------------------
    def run(self, rows: list[Row]) -> list[dict]:
        by_frame: dict[tuple[str, int], list[Row]] = defaultdict(list)
        for r in rows:
            by_frame[(r.recording_id, r.frame)].append(r)
        events: list[dict] = []
        for (rec, frame), group in sorted(by_frame.items(), key=lambda kv: (kv[1][0].t, kv[0])):
            now = group[0].t
            claimed: set[str] = set()
            present: list[_Track] = []
            for row in group:
                key = self._key(row, claimed)
                claimed.add(key)
                tr = self.tracks.setdefault(key, _Track(key))
                if now - tr.last_seen > self.cfg.track_timeout_s:  # gone for too long: a new episode
                    tr.rows.clear()
                    tr.last_label = None
                    tr.last_emit_t = float("-inf")
                tr.last_seen = now
                tr.rows.append(row)
                while tr.rows and now - tr.rows[0].t >= self.cfg.window_s:
                    tr.rows.popleft()
                present.append(tr)
            # No decision before there are enough frames AND enough seconds: the companion rule compares velocities, which
            # needs a span of time. Deciding earlier would let a companion's first event through as a patient.
            ready = lambda tr: len(tr.rows) >= self.cfg.min_frames and tr.rows[-1].t - tr.rows[0].t >= self.cfg.companion_min_s
            decided = {tr.key: self._decide(tr) for tr in present if ready(tr)}
            wheelchairs = [tr for tr in present if tr.key in decided and decided[tr.key][0] == "wheelchair"]
            for tr in present:
                if tr.key not in decided:
                    continue
                label, conf, merged, n_points, why = decided[tr.key]
                companion = label == "none" and self._is_companion(tr, [w for w in wheelchairs if w.key != tr.key])
                self.report.frames_judged += 1
                changed = label != tr.last_label
                # Steady people are reported every emit_every_s. An abstention is reported once, when it starts, so a long
                # stretch of "unknown" does not fill the review queue.
                due = changed or (label != "unknown" and now - tr.last_emit_t >= self.cfg.emit_every_s)
                if not due:
                    continue
                tr.last_label, tr.last_emit_t = label, now
                self.report.decisions[label] += 1
                if label == "unknown":
                    if why == "merged":
                        self.report.abstain_merged += 1
                    else:
                        self.report.abstain_uncertain += 1
                if companion:
                    self.report.companions += 1
                events.append(self._event(rec, frame, tr, label, conf, merged, n_points, companion, now))
        self.report.events = len(events)
        return events

    def _event(self, rec: str, frame: int, tr: _Track, label: str, conf: float, merged: bool, n_points: int, companion: bool, t: float) -> dict:
        patient = None if companion else self.track_patients.get(tr.key)
        e = {
            "event_id": str(uuid.uuid5(NAMESPACE, f"{rec}:{tr.key}:{frame}")),
            "timestamp": (self.start + timedelta(seconds=t)).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "room_id": self.room_id,
            "person_track_id": f"t-{tr.key}",
            "identity": {"patient_id": patient, "confidence": self.cfg.identity_confidence if patient else 0.0},
            "aid": {"label": label, "confidence": round(conf, 4)},
            "event_type": "detection",
            "model_version": self.cfg.model_version[:64],
            "n_points": n_points,
        }
        if merged:
            e["merged"] = True
        return e


def load_scenario(path: str | Path) -> dict:
    sc = json.loads(Path(path).read_text())
    if sc.get("simulated") is not True:
        raise ValueError(f"{path}: a scenario file must say \"simulated\": true; real tables are not replayed from git")
    sc["_dir"] = str(Path(path).parent)
    return sc


def run_scenario(path: str | Path, cfg: ReplayConfig | None = None, start: datetime | None = None) -> tuple[list[dict], Report, dict]:
    sc = load_scenario(path)
    rows = load_table(Path(sc["_dir"]) / sc["table"])
    cfg = cfg or ReplayConfig()
    cfg.model_version = f"simulated:{sc['name']}"
    span = max((r.t for r in rows), default=0.0)
    # Events may not lie in the future, so the replay ends "now" unless a start is given.
    start = start or (datetime.now(timezone.utc) - timedelta(seconds=span + 1))
    rp = Replayer(cfg, sc["room_id"], {str(k): v for k, v in sc.get("track_patients", {}).items()}, start)
    return rp.run(rows), rp.report, sc
