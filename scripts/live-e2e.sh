#!/usr/bin/env bash
# Runs the live-mode browser tests: a throw-away database with the demo accounts, the real backend, and the
# standalone frontend in live mode. Nothing of yours is touched. Needs web/ and frontend/ installed.
#   scripts/live-e2e.sh              all live tests
#   SINGLE=1 scripts/live-e2e.sh     the same tests against the one-server build (website served by the backend)
#   PLAYWRIGHT_CHROMIUM_PATH=/path/to/chromium scripts/live-e2e.sh    use a Chromium you already have
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${API_PORT:-3300}"
WORK="$(mktemp -d)"
export DATABASE_URL="file:$WORK/live.db" AUTH_SECRET=live-secret-live-secret-live-secret-1 INTAKE_API_KEY=live-intake-key
# Throw-away Web Push keys, so the notification screens can be tested. Nothing is sent to a real push service.
eval "$(cd "$ROOT/web" && node scripts/gen-vapid.mjs | grep -E '^VAPID_(PUBLIC|PRIVATE)_KEY=' | sed 's/^/export /')"
PID=""
! curl -s -o /dev/null "http://127.0.0.1:$PORT/api/system/status" || { echo "Port $PORT is already in use (an old dev server?). Stop it or set API_PORT."; exit 1; }
trap '[ -n "$PID" ] && { pkill -P "$PID" 2>/dev/null; kill "$PID" 2>/dev/null; }; rm -rf "$WORK"' EXIT
[ -z "${SINGLE:-}" ] || node "$ROOT/scripts/build-single.mjs" >/dev/null
(cd "$ROOT/web" && npx prisma generate >/dev/null && npx prisma migrate deploy >/dev/null && npx prisma db seed >/dev/null)
# node directly (not npx), so that $PID is the server itself and the trap really stops it
(cd "$ROOT/web" && exec node node_modules/next/dist/bin/next dev -p "$PORT" >"$WORK/web.log" 2>&1) & PID=$!
for _ in $(seq 1 90); do curl -s -o /dev/null "http://127.0.0.1:$PORT/api/system/status" && break; sleep 1; done
curl -s -o /dev/null "http://127.0.0.1:$PORT/api/system/status" || { echo "Backend did not start:"; tail -20 "$WORK/web.log"; exit 1; }
cd "$ROOT/frontend"
if [ -n "${SINGLE:-}" ]; then
  # one address: the backend serves the built website, no Vite in between
  SINGLE_URL="http://127.0.0.1:$PORT" npx playwright test -c playwright.live.config.ts --trace off "$@"
  exit $?
fi
API_TARGET="http://127.0.0.1:$PORT" npx playwright test -c playwright.live.config.ts --trace off "$@"
