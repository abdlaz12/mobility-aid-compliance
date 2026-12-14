#!/usr/bin/env python3
"""Talks to a running web system (as the demo admin) for the SIMULATED replay scenarios.
  replay_check.py setup  BASE            create the simulated patients of every scenario, assigned to the demo nurse
  replay_check.py verify BASE            compare what the web system holds with what each scenario expects; exit 1 on a mismatch
Standard library only. The demo accounts are the fake ones of the seed."""
import glob
import json
import sys
import urllib.parse
import urllib.request
from http.cookiejar import CookieJar
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCENARIOS = sorted(glob.glob(str(ROOT / "ml/pipeline/scenarios/*.json")))


class Web:
    def __init__(self, base):
        self.base = base.rstrip("/")
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))

    def call(self, path, method="GET", body=None, form=None):
        data = urllib.parse.urlencode(form).encode() if form is not None else (json.dumps(body).encode() if body is not None else None)
        headers = {"Content-Type": "application/x-www-form-urlencoded" if form is not None else "application/json"} if data else {}
        if form is not None:
            headers["X-Auth-Return-Redirect"] = "1"  # Auth.js answers JSON instead of redirecting
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with self.op.open(req, timeout=20) as r:
                text = r.read().decode()
                try:
                    return r.status, (json.loads(text) if text else None)
                except ValueError:
                    return r.status, text
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode()[:200]

    def login(self):
        _, c = self.call("/api/auth/csrf")
        self.call("/api/auth/callback/credentials", "POST", form={"csrfToken": c["csrfToken"], "email": "admin@example.test", "password": "demo-password-1", "json": "true"})
        code, me = self.call("/api/account")
        if code != 200 or me["user"]["role"] != "admin":
            sys.exit("could not sign in as the demo admin")


def scenarios():
    return [json.loads(Path(p).read_text()) for p in SCENARIOS]


def setup(web):
    _, users = web.call("/api/users")
    nurse = next(u["id"] for u in users["users"] if u["email"] == "nurse@example.test")
    for sc in scenarios():
        for p in sc["patients"]:
            code, res = web.call("/api/patients", "POST", {"code": p["code"], "name": p["name"], "room": sc["room_id"], "aid": p["aid"], "consent": "patient"})
            if code == 201:
                web.call(f"/api/patients/{res['patient']['id']}/contacts", "PUT", {"userIds": [nurse]})
            elif code != 409:
                sys.exit(f"could not create {p['code']}: {code} {res}")
    print("simulated patients ready")


def verify(web):
    _, alerts = web.call("/api/alerts?level=warning")
    warnings = {}
    for a in alerts["alerts"]:
        warnings[a["patient"]["code"]] = warnings.get(a["patient"]["code"], 0) + 1
    _, review = web.call("/api/detections?needs_review=true")
    review_rows = review if isinstance(review, list) else review.get("detections", review)
    _, ab = web.call("/api/metrics/abstain")
    bad = 0
    print(f"{'scenario':<22} {'patient':<9} {'warnings (expected/got)':<24} result")
    for sc in scenarios():
        for code, want in sc["expect"]["warnings"].items():
            got = warnings.get(code, 0)
            ok = got == want
            bad += not ok
            print(f"{sc['name']:<22} {code:<9} {want}/{got:<22} {'ok' if ok else 'MISMATCH'}")
    print(f"\nreview queue: {len(review_rows)} item(s) (abstentions are queued here, never alerted)")
    print(f"detections stored: {ab['total']} (the tables hold {sum(1 for _ in range(0))} frames per person; smoothing keeps this small)" if False else f"detections stored: {ab['total']}")
    print(f"abstentions: {ab['abstained']} = {ab['merged']} merged + {ab['uncertain']} uncertain (rate {ab['abstainRate'] if ab['abstainRate'] is None else round(ab['abstainRate'], 3)})")
    for sc in scenarios():
        need = sc["expect"].get("min_unknown_events")
        if need:
            n = sum(1 for r in review_rows if r.get("aidLabel") == "unknown" and r.get("patientId") is not None)
            if n < need:
                bad += 1
                print(f"MISMATCH {sc['name']}: expected at least {need} unknown event(s) in the review queue")
    print("\nALL SCENARIOS BEHAVED AS EXPECTED" if not bad else f"\n{bad} MISMATCH(ES)")
    return 1 if bad else 0


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] not in ("setup", "verify"):
        sys.exit(__doc__)
    w = Web(sys.argv[2])
    w.login()
    sys.exit(setup(w) or 0 if sys.argv[1] == "setup" else verify(w))
