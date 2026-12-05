#!/bin/sh
# Live smoke test in the real Tauri window, without cost: mock provider + debug build + isolated
# profile. The frontend generates two images with the mock model on its own (ECRU_SMOKE, see
# src/features/timeline/dev-stress.ts) and logs what reached the timeline and media://; NanoGPT's
# public catalog and free quotes are checked without generating.
# Usage: pnpm tauri build --debug --bundles app && scripts/smoke-tauri.sh
set -eu
APP=src-tauri/target/debug/bundle/macos/Ecru.app/Contents/MacOS/ecru
PROFILE=$(mktemp -d /tmp/ecru-smoke.XXXXXX)
# NanoGPT: a well-formed placeholder (not a real key) makes its public model lists and free quotes
# load; the smoke never generates with it (src/features/timeline/dev-stress.ts smokePhase6).
printf '{"MOCK_API_KEY":"mock-key-smoke","NANOGPT_API_KEY":"sk-nano-00000000-0000-4000-8000-000000000000"}' >"$PROFILE/keys.json"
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
