#!/usr/bin/env bash
# SIMULATED demo of the model-output path: prediction tables (no points) -> smoothing, companion and abstain rules ->
# web intake -> alerts. Every table here is generated, none comes from a participant. Throw-away database.
#   scripts/demo-replay.sh            run the six scenarios and check the result of each
#   scripts/demo-replay.sh --keep     then leave the web server running so you can open it (nurse@example.test / demo-password-1)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PORT:-3100}"
BASE="http://127.0.0.1:$PORT"
KEEP=0; [ "${1:-}" = "--keep" ] && KEEP=1
WORK="$(mktemp -d)"
export DATABASE_URL="file:$WORK/demo.db" INTAKE_API_KEY=demo-intake-key AUTH_SECRET=demo-secret-demo-secret-demo-secret-1
export WEB_URL="$BASE" SPOOL_DIR="$WORK/spool"
PID=""
cleanup() { [ "$KEEP" = 1 ] || { [ -n "$PID" ] && { pkill -P "$PID" 2>/dev/null; kill "$PID" 2>/dev/null; }; rm -rf "$WORK"; }; }
trap cleanup EXIT
step() { printf '\n== %s\n' "$*"; }

step "1. Empty database with the demo accounts"
(cd "$ROOT/web" && npx prisma generate >/dev/null && npx prisma migrate deploy >/dev/null && npx prisma db seed >/dev/null)
step "2. Start the web system on port $PORT"
! curl -s -o /dev/null "$BASE/api/system/status" || { echo "Port $PORT is already in use. Stop that server or set PORT."; exit 1; }
(cd "$ROOT/web" && exec node node_modules/next/dist/bin/next dev -p "$PORT" >"$WORK/web.log" 2>&1) & PID=$!
for _ in $(seq 1 90); do curl -s -o /dev/null "$BASE/api/system/status" && break; sleep 1; done
curl -s -o /dev/null "$BASE/api/system/status" || { echo "The web system did not start; see $WORK/web.log"; KEEP=1; exit 1; }
step "3. Create the simulated patients (each scenario has its own, so none disturbs another)"
python3 "$ROOT/scripts/replay_check.py" setup "$BASE"
step "4. Replay the six SIMULATED scenarios through the adapter into the web system"
(cd "$ROOT/ml/pipeline" && PYTHONPATH=. python3 -m mobility_pipeline replay scenarios/*.json)
step "5. What the web system holds, against what each scenario expects"
RC=0; python3 "$ROOT/scripts/replay_check.py" verify "$BASE" || RC=$?
if [ "$KEEP" = 1 ]; then echo; echo "Web system left running at $BASE (stop it with: pkill -f 'next dev -p $PORT'). Database: $WORK/demo.db"; fi
exit $RC
