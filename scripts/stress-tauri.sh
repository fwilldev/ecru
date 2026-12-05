#!/bin/sh
# Timeline stress run in the real Tauri window (WKWebView) on macOS: starts a debug build with an
# isolated profile and ECRU_STRESS, which makes the frontend fit, zoom in, pan and fit again on its own
# (src/features/timeline/dev-stress.ts), and samples the RSS of Ecru and of the WebKit processes that
# appeared with it. Never touches the installed app's data or keychain.
# Usage: pnpm tauri build --debug --bundles app && scripts/stress-tauri.sh [assets=2000] [seconds=300]
set -eu
ASSETS=${1:-2000}
SECS=${2:-300}
APP=src-tauri/target/debug/bundle/macos/Ecru.app/Contents/MacOS/ecru
PROFILE=$(mktemp -d /tmp/ecru-stress.XXXXXX)
OUT=${OUT:-$PROFILE/rss.csv}

webkit_pids() { pgrep -f 'com.apple.WebKit.(WebContent|GPU|Networking)' | sort; }
before=$(webkit_pids)
ECRU_DATA_DIR=$PROFILE ECRU_STRESS=$ASSETS ECRU_STRESS_SECS=$SECS "$APP" >/dev/null 2>&1 &
APP_PID=$!
sleep 8
mine=$(webkit_pids | comm -13 /dev/fd/3 - 3<<EOF2
$before
EOF2
)
echo "t,ecru_mb,webkit_mb" >"$OUT"
t=0
while [ "$t" -le "$((SECS + 10))" ] && kill -0 "$APP_PID" 2>/dev/null; do
  ecru=$(ps -o rss= -p "$APP_PID" | awk '{print int($1/1024)}')
  wk=0
  for p in $mine; do
    r=$(ps -o rss= -p "$p" 2>/dev/null | awk '{print int($1/1024)}')
    wk=$((wk + ${r:-0}))
  done
  echo "$t,$ecru,$wk" >>"$OUT"
  sleep 10
  t=$((t + 10))
done
alive=yes
kill -0 "$APP_PID" 2>/dev/null || alive=no
kill -TERM "$APP_PID" 2>/dev/null || true
sleep 3
echo "profile: $PROFILE  app alive at the end: $alive"
cat "$OUT"
grep -h 'stress ' "$PROFILE"/logs/*.log | sed 's/.*stress /stress /'
