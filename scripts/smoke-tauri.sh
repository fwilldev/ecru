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
printf '{"MOCK_API_KEY":"mock-key-smoke","NANOGPT_API_KEY":"sk-nano-00000000-0000-4000-8000-000000000000","RUNPOD_API_KEY":"rp-mock-key"}' >"$PROFILE/keys.json"
# Phase 8b: the runpod package as a user package of this profile, pointed at the mock RunPod on 8785
# (same pod_api shape; the pod's proxy becomes the mock's /proxy/<pod>).
mkdir -p "$PROFILE/providers"
cp -R providers/runpod "$PROFILE/providers/runpod"
sed -i '' -e 's|https://api.runpod.io|http://127.0.0.1:8785|g' \
  -e 's|https://{{pod_id}}-8000.proxy.runpod.net|http://127.0.0.1:8785/proxy/{{pod_id}}|' \
  -e 's|poll_secs: 5|poll_secs: 1|' \
  "$PROFILE/providers/runpod/training.yaml"
sed -i '' -e 's|hosts: \[api.runpod.io\]|hosts: ["127.0.0.1:8785"]|' "$PROFILE/providers/runpod/provider.yaml"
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
node scripts/mock-comfyui.mjs --port 8796 --step-ms 150 >/dev/null 2>&1 &
COMFY=$!
node scripts/mock-runpod.mjs --port 8785 --key rp-mock-key >/dev/null 2>&1 &
RUNPOD=$!
ECRU_DATA_DIR=$PROFILE ECRU_SMOKE=1 "$APP" >/dev/null 2>&1 &
APP_PID=$!
i=0
until grep -qE 'smoke (ok|failed)' "$PROFILE"/logs/*.log 2>/dev/null || [ $i -ge 420 ]; do
  sleep 1
  i=$((i + 1))
done
sleep 1
kill -TERM "$APP_PID" 2>/dev/null || true
kill "$MOCK" "$COMFY" "$RUNPOD" 2>/dev/null || true
sleep 3
rm -f "$PROFILE/keys.json"
# Phase 9: the ZIP export goes to the Downloads folder; the smoke's own file is removed again.
ZIP=$(grep -ho '"zip":"ecru-export-[0-9-]*\.zip"' "$PROFILE"/logs/*.log | head -1 | sed -E 's/.*"(ecru-export-[0-9-]*\.zip)"/\1/')
[ -n "$ZIP" ] && rm -f "$HOME/Downloads/$ZIP"
echo "profile: $PROFILE"
grep -hE 'smoke |job .* (submitted|Done|Failed)|training .* (pod|succeeded|failed)' "$PROFILE"/logs/*.log | sed -E 's/^[^]]*\] //'
grep -q 'smoke ok' "$PROFILE"/logs/*.log
