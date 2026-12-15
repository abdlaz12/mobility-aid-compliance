#!/usr/bin/env bash
# One-command demo of the whole chain with stand-ins (no real model, no real LiDAR):
#   synthetic LiDAR frames -> pipeline (stub models) -> web intake -> compliance check -> alert -> notification
# It uses a throw-away database, so nothing of yours is touched. Needs: node + npm (web/ installed), python3 + numpy, curl.
#   scripts/demo-lidar.sh            run once and print what happened
#   scripts/demo-lidar.sh --keep     then leave the web server running so you can open it and sign in
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PORT:-3100}"
BASE="http://localhost:$PORT"
KEEP=0; [ "${1:-}" = "--keep" ] && KEEP=1
WORK="$(mktemp -d)"
export DATABASE_URL="file:$WORK/demo.db" INTAKE_API_KEY=demo-intake-key AUTH_SECRET=demo-secret-demo-secret-demo-secret-1
export WEB_URL="$BASE" SPOOL_DIR="$WORK/spool" EMBEDDINGS_DIR="$WORK/emb"
SERVER_PID=""
cleanup() { [ "$KEEP" = 1 ] || { [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null || true; rm -rf "$WORK"; }; }
trap cleanup EXIT
step() { printf '\n== %s\n' "$*"; }

step "1. Prepare an empty database with the demo accounts and two demo patients"
(cd "$ROOT/web" && npx prisma generate >/dev/null && npx prisma migrate deploy >/dev/null && npx prisma db seed >/dev/null)

step "2. Start the web system on port $PORT"
(cd "$ROOT/web" && exec npx next dev -p "$PORT" >"$WORK/web.log" 2>&1) & SERVER_PID=$!
for _ in $(seq 1 60); do curl -s -o /dev/null "$BASE/api/system/status" && break; sleep 1; done
curl -s -o /dev/null "$BASE/api/system/status" || { echo "The web system did not start; see $WORK/web.log"; KEEP=1; exit 1; }

step "3. Admin records consent for patient P-0042 (enrolment is refused without it)"
JAR="$WORK/jar"
CSRF=$(curl -s -c "$JAR" "$BASE/api/auth/csrf" | python3 -c "import sys,json;print(json.load(sys.stdin)['csrfToken'])")
curl -s -b "$JAR" -c "$JAR" -o /dev/null -X POST "$BASE/api/auth/callback/credentials" --data-urlencode "csrfToken=$CSRF" --data-urlencode "email=admin@example.test" --data-urlencode "password=demo-password-1" --data-urlencode "json=true"
PID=$(curl -s -b "$JAR" "$BASE/api/patients" | python3 -c "import sys,json;print([p['id'] for p in json.load(sys.stdin)['patients'] if p['code']=='P-0042'][0])")
curl -s -b "$JAR" -X PATCH "$BASE/api/patients/$PID" -H 'Content-Type: application/json' -d '{"consent":"patient"}'; echo

step "4. Enrol P-0042 in the ReID gallery from two calibration clips (one with the walker, one without)"
cd "$ROOT/ml/pipeline"
export PYTHONPATH=.
python3 - <<PY
import numpy as np
from mobility_pipeline.sources import person_blob
rng = np.random.default_rng(7)
np.save("$WORK/walk1.npy", person_blob(rng, 0, 1, wide=True))
np.save("$WORK/none1.npy", person_blob(rng, 0, 1, wide=False))
PY
python3 -m mobility_pipeline enrol --patient P-0042 --aid walker "$WORK/walk1.npy" | sed 's#.*: enrolled#enrolled#'
python3 -m mobility_pipeline enrol --patient P-0042 --aid none "$WORK/none1.npy" | sed 's#.*: enrolled#enrolled#'

step "5. Stream 12 synthetic LiDAR frames with two people: one with a walker, one without"
python3 -m mobility_pipeline run --frames 12 --people 2 --delay 0.1

step "6. What the web system now holds"
python3 - <<PY
import sqlite3
c = sqlite3.connect("$WORK/demo.db")
def show(title, q):
    print(title); [print("   ", r) for r in c.execute(q)]
show("detections (id, room, patient, aid, identity confidence)", "select id,roomId,patientId,aidLabel,round(identityConfidence,2) from detections order by id")
show("alerts (id, patient, level, status)", "select id,patientId,level,status from alerts order by id")
show("notifications (alert, channel, status, trigger)", "select alertId,channel,status,trigger from notifications order by id")
PY
echo
echo "Reading: P-0042 is prescribed a walker. Seen WITH it -> an Info entry (closed at once). Seen WITHOUT it -> a Warning for the nurse,"
echo "and a message on the 'log' channel (stands in for Pushover). Unrecognised people would create nothing."

if [ "$KEEP" = 1 ]; then
  echo; echo "The web system keeps running at $BASE  (sign in: nurse@example.test / demo-password-1). Press Ctrl+C to stop."
  echo "Data folder: $WORK"; trap - EXIT; wait "$SERVER_PID"
fi
