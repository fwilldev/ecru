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
# Optional (Phase 7): SMOKE_SPICYAPI_KEY_FILE=<file with an sk-spicy-… key> lets the smoke check the
# Composer's LoRA section on a SpicyAPI -lora model and its free quote. The key goes only into this
# throwaway profile's file key store (mode 0600, deleted at the end) and is never printed.
if [ -n "${SMOKE_SPICYAPI_KEY_FILE:-}" ]; then
  node -e '
    const fs = require("fs");
    const [file, keys] = process.argv.slice(1);
    const key = fs.readFileSync(file, "utf8").match(/sk-spicy-[A-Za-z0-9_-]+/)?.[0];
    if (!key) process.exit(1);
    const k = JSON.parse(fs.readFileSync(keys, "utf8"));
    k.SPICYAPI_API_KEY = key;
    fs.writeFileSync(keys, JSON.stringify(k), { mode: 0o600 });
  ' "$SMOKE_SPICYAPI_KEY_FILE" "$PROFILE/keys.json"
fi
node scripts/mock-provider.mjs >/dev/null 2>&1 &
MOCK=$!
# Phase 8: mock ComfyUI on 8796 (Settings › Local points the profile at it during the smoke).
node scripts/mock-comfyui.mjs --port 8796 >/dev/null 2>&1 &
COMFY=$!
ECRU_DATA_DIR=$PROFILE ECRU_SMOKE=1 "$APP" >/dev/null 2>&1 &
APP_PID=$!
i=0
until grep -qE 'smoke (ok|failed)' "$PROFILE"/logs/*.log 2>/dev/null || [ $i -ge 240 ]; do
  sleep 1
  i=$((i + 1))
done
sleep 1
kill -TERM "$APP_PID" 2>/dev/null || true
kill "$MOCK" "$COMFY" 2>/dev/null || true
sleep 3
rm -f "$PROFILE/keys.json"
echo "profile: $PROFILE"
grep -hE 'smoke |job .* (submitted|Done|Failed)' "$PROFILE"/logs/*.log | sed -E 's/^[^]]*\] //'
grep -q 'smoke ok' "$PROFILE"/logs/*.log
