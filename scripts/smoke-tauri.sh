#!/bin/sh
# Live smoke test in the real Tauri window, without cost: mock provider + debug build + isolated
# profile. The frontend generates two images with the mock model on its own (ECRU_SMOKE, see
# src/features/timeline/dev-stress.ts) and logs what reached the timeline and media://.
# Usage: pnpm tauri build --debug --bundles app && scripts/smoke-tauri.sh
set -eu
APP=src-tauri/target/debug/bundle/macos/Ecru.app/Contents/MacOS/ecru
PROFILE=$(mktemp -d /tmp/ecru-smoke.XXXXXX)
printf '{"MOCK_API_KEY":"mock-key-smoke"}' >"$PROFILE/keys.json"
node scripts/mock-provider.mjs >/dev/null 2>&1 &
MOCK=$!
ECRU_DATA_DIR=$PROFILE ECRU_SMOKE=1 "$APP" >/dev/null 2>&1 &
APP_PID=$!
i=0
until grep -qE 'smoke (ok|failed)' "$PROFILE"/logs/*.log 2>/dev/null || [ $i -ge 120 ]; do
  sleep 1
  i=$((i + 1))
done
sleep 1
kill -TERM "$APP_PID" 2>/dev/null || true
kill "$MOCK" 2>/dev/null || true
sleep 3
echo "profile: $PROFILE"
grep -hE 'smoke |job .* (submitted|Done|Failed)' "$PROFILE"/logs/*.log | sed -E 's/^[^]]*\] //'
grep -q 'smoke ok' "$PROFILE"/logs/*.log
