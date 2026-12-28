#!/usr/bin/env bash
# Screenshot walk: the shipped Assets plugin in the real test host + real cynod (testhooks) against a fake SSO and a fake ESI with a realistic world.
#   [EVECYNO_AS_WIDTH=<px, default 1280>] [EVECYNO_AS_HEIGHT=<px, default 800> with EVECYNO_AS_SCREEN_H=<px, at least as tall>] [EVECYNO_AS_SCENARIO=tall: the tall-tree scene only] [EVECYNO_AS_SCENARIO=main|first-error|reauth|m3|m3-declined (assets-shots: the corporation walk, see testmode-assets-shots.ts) or m3 with EVECYNO_AS_MODE=assets-host-shots (the optional-only prompt, Settings > Characters turn-on; EVECYNO_AS_TIMEOUT_S=980 for m3)] [EVECYNO_AS_MODE=assets-shots|assets-host-shots] tools/fake-assets-esi/run-shots.sh <shots-dir> [--no-build]
# Throwaway profile under <shots-dir>/.profile; Xvfb (no window on your desktop); memory cap 4G. Never touches ~/.config/eve-cyno-desktop*.
set -u
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
SHOTS=$(realpath -m "${1:?usage: run-shots.sh <shots-dir>}"); BUILD=${2:-}
PROFILE=$(realpath -m "$SHOTS/.profile"); rm -rf "$PROFILE"; mkdir -p "$PROFILE/electron" "$PROFILE/cynod" "$SHOTS"
cd "$ROOT" || exit 1
if [ "$BUILD" != --no-build ]; then
  go -C cynod build -tags testhooks -o bin/test/cynod ./cmd/cynod || exit 1
  node plugins/assets/scripts/build.mjs >/dev/null || exit 1
  npm --prefix host run build:test >/dev/null || exit 1
fi
wait_port() { for _ in $(seq 100); do p=$(sed -n 's/^[A-Z_]*READY \([0-9]*\)$/\1/p' "$1"); [ -n "$p" ] && { echo "$p"; return 0; }; sleep 0.1; done; return 1; }
node tools/fake-sso/server.mjs >"$PROFILE/sso.log" 2>&1 & SSO=$!
node tools/fake-assets-esi/server.mjs >"$PROFILE/esi.log" 2>&1 & ESI=$!
trap 'kill $SSO $ESI 2>/dev/null' EXIT
SP=$(wait_port "$PROFILE/sso.log") || { echo "fake SSO did not start"; exit 1; }
EP=$(wait_port "$PROFILE/esi.log") || { echo "fake ESI did not start"; exit 1; }
CB=$(node -e 'const s=require("node:net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
export EVECYNO_TEST_SSO_METADATA_URL=http://127.0.0.1:$SP/.well-known/oauth-authorization-server EVECYNO_TEST_ESI_BASE_URL=http://127.0.0.1:$EP \
  EVECYNO_TEST_SECRETS_FILE=$PROFILE/secrets.json EVECYNO_CALLBACK_PORT=$CB EVECYNO_TEST_USER_DATA=$PROFILE/electron CYNOD_DATA_DIR=$PROFILE/cynod EVECYNO_AS_SHOTS=$SHOTS
# Xvfb 26.1 defaults the RandR CRTC to 1280x1024; -crtcs gives the monitor the whole screen (21.1 exits on the option, so probe).
CRTCS=""; Xvfb -help 2>&1 | grep -q -- '-crtcs' && CRTCS="-crtcs 1@1400x${EVECYNO_AS_SCREEN_H:-900}"
systemd-run --user --scope -q -p MemoryMax=4G -p MemorySwapMax=0 timeout $(( ${EVECYNO_AS_TIMEOUT_S:-$([ "${EVECYNO_AS_LIVE:-}" = 1 ] && echo 1500 || echo 900)} + 100 )) \
  xvfb-run -a -s "-screen 0 1400x${EVECYNO_AS_SCREEN_H:-900}x24 $CRTCS" host/node_modules/electron/dist/electron host --ozone-platform=x11 --test=${EVECYNO_AS_MODE:-assets-shots}
