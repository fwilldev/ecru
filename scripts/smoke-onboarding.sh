#!/bin/sh
# First-run onboarding smoke in the real Tauri window (debug build, fresh isolated profile, no keys):
# onboarding shows, Skip closes it for good, it re-opens, RunPod's "Create account" resolves to the
# partner link with its label and to the plain link with "Show partner links" off, a made-up key typed
# into the UI fails the free check, a real SpicyAPI key (SMOKE_SPICYAPI_KEY_FILE, written into this
# throwaway profile's file key store, never printed) passes it with one free balance request, and a
# second start on the same profile keeps onboarding closed. Links are logged, not opened.
# Usage: pnpm tauri build --debug --bundles app && SMOKE_SPICYAPI_KEY_FILE=<file> scripts/smoke-onboarding.sh
set -eu
APP=src-tauri/target/debug/bundle/macos/Ecru.app/Contents/MacOS/ecru
PROFILE=$(mktemp -d /tmp/ecru-onboarding.XXXXXX)
LOG="$PROFILE/logs"
wait_for() {
  i=0
  until grep -qE "$1" "$LOG"/*.log 2>/dev/null || [ $i -ge "$2" ]; do
    sleep 1
    i=$((i + 1))
  done
}

ECRU_DATA_DIR=$PROFILE ECRU_SMOKE=onboarding "$APP" >/dev/null 2>&1 &
APP_PID=$!
wait_for 'smoke onboarding (await-key|failed)' 120
if [ -n "${SMOKE_SPICYAPI_KEY_FILE:-}" ]; then
  node -e '
    const fs = require("fs");
    const [file, keys] = process.argv.slice(1);
    const key = fs.readFileSync(file, "utf8").match(/sk-spicy-[A-Za-z0-9_-]+/)?.[0];
    if (!key) process.exit(1);
    const k = fs.existsSync(keys) ? JSON.parse(fs.readFileSync(keys, "utf8")) : {};
    k.SPICYAPI_API_KEY = key;
    fs.writeFileSync(keys, JSON.stringify(k), { mode: 0o600 });
  ' "$SMOKE_SPICYAPI_KEY_FILE" "$PROFILE/keys.json"
fi
wait_for 'smoke onboarding (ok|failed)' 90
kill -TERM "$APP_PID" 2>/dev/null || true
sleep 4

ECRU_DATA_DIR=$PROFILE ECRU_SMOKE=onboarding "$APP" >/dev/null 2>&1 &
APP_PID=$!
wait_for 'smoke onboarding (ok2|failed)' 60
kill -TERM "$APP_PID" 2>/dev/null || true
sleep 3
rm -f "$PROFILE/keys.json"
echo "profile: $PROFILE"
grep -hE 'smoke (onboarding|open)' "$LOG"/*.log | sed -E 's/^[^]]*\] //'
grep -q 'smoke onboarding ok2' "$LOG"/*.log && ! grep -q 'smoke onboarding failed' "$LOG"/*.log
