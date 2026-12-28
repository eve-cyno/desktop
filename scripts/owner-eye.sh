#!/usr/bin/env bash
# Owner-eye self-check (opt-in, not a test.sh step): walks the first run and the Characters page of the real host with the shipped plugins on a
# FRESH temporary profile, the scripted vault (fake SSO) and no ESI, and saves NN-description.png plus log.txt.
#   scripts/owner-eye.sh [out-dir]        out-dir default: tmp/owner-eye
#   scripts/owner-eye.sh fit [out-dir]    the Fit manager walk: the SHIPPED plugin (no --dev) in the real PluginHost with the real `cynod engine`, the fake SSO
#                                         pilots 90000201 to 90000203 and a fresh temporary profile; NN-STATE-<dark|light>.png (compact density, both schemes), index.md, log.txt.
#                                         out-dir default: tmp/owner-eye-fit. EVECYNO_EYE_PARTS=lib, pilots, extra, tall, ask (AI Chat shipped + fake Ollama; AICHAT_MEM_MB in log.txt) splits the run; EVECYNO_EYE_REPL=<dir> keeps it open for exploring.
#   scripts/owner-eye.sh industry [out-dir]
#                                         the Industry walk (a UX review): the SHIPPED plugin (no --dev) in the real PluginHost with the real `cynod`, the fake SSO
#                                         pilots, fake ESI and Data API (tools/industry-eye in front of tools/fake-sso), a fake Assets plugin and a fresh temporary profile; NN-STATE-<dark|light>.png
#                                         (compact density, narrow passes @narrow 560 px and @vnarrow 440 px), index.md, log.txt. out-dir default: tmp/owner-eye-industry. EVECYNO_EYE_PARTS=s0, lists, tracking, schedule, materials, wizard, degraded, facilities, market, rifter, step0plan, step0saved, off, noassets, corrupt.
#   scripts/owner-eye.sh thera [out-dir] the Thera walk (SCOUT): the SHIPPED plugin (no --dev) and Map in the real PluginHost, fake SSO pilot 90000101 (ESI location) and a fake Data API (tools/thera-eye, scenes
#                                         normal, eol, wh, stale, quota, key, down, empty, cut); NN-STATE-<dark|light>.png (compact density, @narrow 560 px), index.md, log.txt. out-dir default: tmp/owner-eye-thera.
#   scripts/owner-eye.sh ot3d [out-dir]   the walk of Multi-client Hold times (part d1) and the Map route menu with an offline character (part d2), shipped plugins,
#                                         wide and narrow, dark and light; one process per part. out-dir default: tmp/owner-eye-ot3d. FAKED: see host/src/testmode-ot3d-eye.ts.
#   scripts/owner-eye.sh sources [out-dir] the private plugin sources walk: the fake release server's second source, add, refusals, install, revocation, Change key, Remove, add again;
#                                         NN-slug-<dark|light>-<wide|narrow>.png and index.md (what each screen must show). out-dir default: tmp/owner-eye-sources. FAKED: see host/src/testmode-sources-eye.ts.
# Runs on a private Xvfb (scripts/headless.sh), memory-capped (2G, no swap), 10 min limit. Never reads the owner's profile or tokens.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
MODE=first-run
if [ "${1:-}" = fit ]; then MODE=fit; shift; fi
if [ "${1:-}" = industry ]; then MODE=industry; shift; fi
if [ "${1:-}" = thera ]; then MODE=thera; shift; fi
if [ "${1:-}" = ot3d ]; then MODE=ot3d; shift; fi
if [ "${1:-}" = sources ]; then MODE=sources; shift; fi
if [ "${1:-}" = scout-m46 ]; then MODE=scout-m46; shift; fi
OUT=${1:-$ROOT/tmp/owner-eye$([ "$MODE" = fit ] && echo -fit)$([ "$MODE" = industry ] && echo -industry)$([ "$MODE" = thera ] && echo -thera)$([ "$MODE" = ot3d ] && echo -ot3d)$([ "$MODE" = sources ] && echo -sources)$([ "$MODE" = scout-m46 ] && echo -scout-m46)}
TMP=$(mktemp -d /tmp/evecyno-owner-eye-XXXXXX)
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$OUT" "$TMP/electron" "$TMP/cynod" "$TMP/results"
cd "$ROOT" || exit 2
for b in plugins/*/scripts/build.mjs; do [ "$MODE" = fit ] && [ "$b" != plugins/fitmanager/scripts/build.mjs ] && [ "$b" != plugins/aichat/scripts/build.mjs ] && continue; [ "$MODE" = ot3d ] && [ "$b" != plugins/map/scripts/build.mjs ] && [ "$b" != plugins/multiclient/scripts/build.mjs ] && continue; [ "$MODE" = sources ] && continue; [ "$MODE" = industry ] && continue; [ "$MODE" = thera ] && continue; [ "$MODE" = scout-m46 ] && continue; systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 300 node "$b" >/dev/null 2>&1 || echo "owner-eye: $b failed (using the dist already there)" >&2; done
[ -x cynod/bin/test/cynod ] || systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 600 env GOWORK=off go -C cynod build -tags testhooks -o bin/test/cynod ./cmd/cynod || exit 2
if [ "$MODE" = fit ]; then
  # the fixture pilots come from tools/fake-sso (no real SSO, ESI or keychain): started inside the capped scope, its port handed to the host through the e2e environment
  mkdir -p "$TMP/fit-electron" "$TMP/fit-cynod"
  GOWORK=off EVECYNO_OWNER_EYE_OUT=$OUT EVECYNO_TEST_USER_DATA=$TMP/fit-electron CYNOD_DATA_DIR=$TMP/fit-cynod CYNOD_KEYCHAIN_SERVICE=eve-cyno-desktop-test-run \
    EVECYNO_FIT_ROOT=$ROOT EVECYNO_FIT_TMP=$TMP systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 \
    scripts/headless.sh timeout 1400 bash -c '
      node "$EVECYNO_FIT_ROOT/tools/fake-sso/server.mjs" >"$EVECYNO_FIT_TMP/fake-sso.log" 2>&1 & fake=$!
      port=""; for i in $(seq 100); do port=$(sed -n "s/^FAKE_SSO_READY \([0-9][0-9]*\)$/\1/p" "$EVECYNO_FIT_TMP/fake-sso.log"); [ -n "$port" ] && break; kill -0 $fake 2>/dev/null || break; sleep 0.1; done
      [ -n "$port" ] || { echo "owner-eye: the fake SSO did not start" >&2; exit 2; }
      # the FAKE Data API (community fits, prices): never data.eve-cyno.dev; the test build takes its base from EVECYNO_TEST_DATAAPI_BASE
      node "$EVECYNO_FIT_ROOT/tools/fit-eye/fake-dataapi.mjs" >"$EVECYNO_FIT_TMP/fake-dataapi.log" 2>&1 & fakeapi=$!
      dport=""; for i in $(seq 100); do dport=$(sed -n "s/^FAKE_DATAAPI_READY \([0-9][0-9]*\)$/\1/p" "$EVECYNO_FIT_TMP/fake-dataapi.log"); [ -n "$dport" ] && break; kill -0 $fakeapi 2>/dev/null || break; sleep 0.1; done
      [ -n "$dport" ] || { echo "owner-eye: the fake Data API did not start" >&2; kill -TERM $fake 2>/dev/null; exit 2; }
      cb=$(node -e "const s = require(\"node:net\").createServer().listen(0, \"127.0.0.1\", () => { console.log(s.address().port); s.close(); })")
      export EVECYNO_TEST_SSO_METADATA_URL=http://127.0.0.1:$port/.well-known/oauth-authorization-server EVECYNO_TEST_ESI_BASE_URL=http://127.0.0.1:$port \
        EVECYNO_TEST_SECRETS_FILE=$EVECYNO_FIT_TMP/fit-secrets.json EVECYNO_CALLBACK_PORT=$cb EVECYNO_TEST_DATAAPI_BASE=http://127.0.0.1:$dport
      npm --prefix "$EVECYNO_FIT_ROOT/host" run test:owner-eye-fit; rc=$?
      kill -TERM $fake $fakeapi 2>/dev/null; wait $fake $fakeapi 2>/dev/null; exit $rc'
  exit $?
fi
if [ "$MODE" = industry ]; then
  # the engine and the plugin are built by the npm script (the plugin build needs packages/industry-wasm/dist); fakes on loopback only, their ports handed to the host through the e2e environment
  mkdir -p "$TMP/ind-electron" "$TMP/ind-cynod"
  GOWORK=off EVECYNO_OWNER_EYE_OUT=$OUT EVECYNO_TEST_USER_DATA=$TMP/ind-electron CYNOD_DATA_DIR=$TMP/ind-cynod CYNOD_KEYCHAIN_SERVICE=eve-cyno-desktop-test-run \
    EVECYNO_FIT_ROOT=$ROOT EVECYNO_FIT_TMP=$TMP systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 \
    scripts/headless.sh timeout 3600 bash -c '
      node "$EVECYNO_FIT_ROOT/tools/fake-sso/server.mjs" >"$EVECYNO_FIT_TMP/fake-sso.log" 2>&1 & fake=$!
      port=""; for i in $(seq 100); do port=$(sed -n "s/^FAKE_SSO_READY \([0-9][0-9]*\)$/\1/p" "$EVECYNO_FIT_TMP/fake-sso.log"); [ -n "$port" ] && break; kill -0 $fake 2>/dev/null || break; sleep 0.1; done
      [ -n "$port" ] || { echo "owner-eye: the fake SSO did not start" >&2; exit 2; }
      node "$EVECYNO_FIT_ROOT/tools/industry-eye/server.mjs" --upstream=$port >"$EVECYNO_FIT_TMP/industry-eye.log" 2>&1 & shim=$!
      sport=""; for i in $(seq 100); do sport=$(sed -n "s/^INDUSTRY_EYE_READY \([0-9][0-9]*\)$/\1/p" "$EVECYNO_FIT_TMP/industry-eye.log"); [ -n "$sport" ] && break; kill -0 $shim 2>/dev/null || break; sleep 0.1; done
      [ -n "$sport" ] || { echo "owner-eye: the Industry shim did not start" >&2; kill -TERM $fake 2>/dev/null; exit 2; }
      cb=$(node -e "const s = require(\"node:net\").createServer().listen(0, \"127.0.0.1\", () => { console.log(s.address().port); s.close(); })")
      export EVECYNO_TEST_SSO_METADATA_URL=http://127.0.0.1:$port/.well-known/oauth-authorization-server EVECYNO_TEST_ESI_BASE_URL=http://127.0.0.1:$sport \
        EVECYNO_TEST_SECRETS_FILE=$EVECYNO_FIT_TMP/industry-secrets.json EVECYNO_CALLBACK_PORT=$cb EVECYNO_TEST_DATAAPI_BASE=http://127.0.0.1:$sport
      npm --prefix "$EVECYNO_FIT_ROOT/host" run test:owner-eye-industry; rc=$?
      kill -TERM $shim $fake 2>/dev/null; wait $shim $fake 2>/dev/null; exit $rc'
  exit $?
fi
if [ "$MODE" = scout-m46 ]; then
  # Map 1.3 with Thera 0.2 on a seeded throwaway profile. The seeding (tools/scout-m46-eye/seed.mjs) runs HERE, before the host starts: it copies the shipped Map into a
  # bundled root, the shipped Thera into the profile with its install record, and a probe consumer without a record. The host gets no test mode for trust and no bypass.
  mkdir -p "$TMP/m46-electron" "$TMP/m46-cynod" "$TMP/m46-bundled"
  for b in plugins/thera/scripts/build.mjs plugins/map/scripts/build.mjs; do systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 300 node "$b" >/dev/null 2>&1 || { echo "owner-eye: $b failed" >&2; exit 2; }; done
  node tools/scout-m46-eye/seed.mjs "$TMP/m46-electron" "$TMP/m46-bundled" || exit 2
  GOWORK=off EVECYNO_OWNER_EYE_OUT=$OUT EVECYNO_TEST_USER_DATA=$TMP/m46-electron CYNOD_DATA_DIR=$TMP/m46-cynod CYNOD_KEYCHAIN_SERVICE=eve-cyno-desktop-test-run EVECYNO_M46_BUNDLED=$TMP/m46-bundled \
    EVECYNO_FIT_ROOT=$ROOT EVECYNO_FIT_TMP=$TMP systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 \
    scripts/headless.sh timeout 1800 bash -c '
      node "$EVECYNO_FIT_ROOT/tools/fake-sso/server.mjs" >"$EVECYNO_FIT_TMP/fake-sso.log" 2>&1 & fake=$!
      port=""; for i in $(seq 100); do port=$(sed -n "s/^FAKE_SSO_READY \([0-9][0-9]*\)$/\1/p" "$EVECYNO_FIT_TMP/fake-sso.log"); [ -n "$port" ] && break; kill -0 $fake 2>/dev/null || break; sleep 0.1; done
      [ -n "$port" ] || { echo "owner-eye: the fake SSO did not start" >&2; exit 2; }
      node "$EVECYNO_FIT_ROOT/tools/thera-eye/server.mjs" >"$EVECYNO_FIT_TMP/thera-eye.log" 2>&1 & fakeapi=$!
      tport=""; for i in $(seq 100); do tport=$(sed -n "s/^THERA_EYE_READY \([0-9][0-9]*\)$/\1/p" "$EVECYNO_FIT_TMP/thera-eye.log"); [ -n "$tport" ] && break; kill -0 $fakeapi 2>/dev/null || break; sleep 0.1; done
      [ -n "$tport" ] || { echo "owner-eye: the fake Data API did not start" >&2; kill -TERM $fake 2>/dev/null; exit 2; }
      cb=$(node -e "const s = require(\"node:net\").createServer().listen(0, \"127.0.0.1\", () => { console.log(s.address().port); s.close(); })")
      export EVECYNO_TEST_SSO_METADATA_URL=http://127.0.0.1:$port/.well-known/oauth-authorization-server EVECYNO_TEST_ESI_BASE_URL=http://127.0.0.1:$port \
        EVECYNO_TEST_SECRETS_FILE=$EVECYNO_FIT_TMP/m46-secrets.json EVECYNO_CALLBACK_PORT=$cb EVECYNO_TEST_DATAAPI_BASE=http://127.0.0.1:$tport
      npm --prefix "$EVECYNO_FIT_ROOT/host" run test:owner-eye-scout-m46; rc=$?
      kill -TERM $fake $fakeapi 2>/dev/null; wait $fake $fakeapi 2>/dev/null; exit $rc'
  exit $?
fi
if [ "$MODE" = thera ]; then
  # the plugins are built by the npm script; fakes on loopback only, their ports handed to the host through the e2e environment (the ESI location call goes to the fake SSO)
  mkdir -p "$TMP/th-electron" "$TMP/th-cynod"
  GOWORK=off EVECYNO_OWNER_EYE_OUT=$OUT EVECYNO_TEST_USER_DATA=$TMP/th-electron CYNOD_DATA_DIR=$TMP/th-cynod CYNOD_KEYCHAIN_SERVICE=eve-cyno-desktop-test-run \
    EVECYNO_FIT_ROOT=$ROOT EVECYNO_FIT_TMP=$TMP systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 \
    scripts/headless.sh timeout 1800 bash -c '
      node "$EVECYNO_FIT_ROOT/tools/fake-sso/server.mjs" >"$EVECYNO_FIT_TMP/fake-sso.log" 2>&1 & fake=$!
      port=""; for i in $(seq 100); do port=$(sed -n "s/^FAKE_SSO_READY \([0-9][0-9]*\)$/\1/p" "$EVECYNO_FIT_TMP/fake-sso.log"); [ -n "$port" ] && break; kill -0 $fake 2>/dev/null || break; sleep 0.1; done
      [ -n "$port" ] || { echo "owner-eye: the fake SSO did not start" >&2; exit 2; }
      node "$EVECYNO_FIT_ROOT/tools/thera-eye/server.mjs" >"$EVECYNO_FIT_TMP/thera-eye.log" 2>&1 & fakeapi=$!
      tport=""; for i in $(seq 100); do tport=$(sed -n "s/^THERA_EYE_READY \([0-9][0-9]*\)$/\1/p" "$EVECYNO_FIT_TMP/thera-eye.log"); [ -n "$tport" ] && break; kill -0 $fakeapi 2>/dev/null || break; sleep 0.1; done
      [ -n "$tport" ] || { echo "owner-eye: the fake Data API did not start" >&2; kill -TERM $fake 2>/dev/null; exit 2; }
      cb=$(node -e "const s = require(\"node:net\").createServer().listen(0, \"127.0.0.1\", () => { console.log(s.address().port); s.close(); })")
      export EVECYNO_TEST_SSO_METADATA_URL=http://127.0.0.1:$port/.well-known/oauth-authorization-server EVECYNO_TEST_ESI_BASE_URL=http://127.0.0.1:$port \
        EVECYNO_TEST_SECRETS_FILE=$EVECYNO_FIT_TMP/thera-secrets.json EVECYNO_CALLBACK_PORT=$cb EVECYNO_TEST_DATAAPI_BASE=http://127.0.0.1:$tport
      npm --prefix "$EVECYNO_FIT_ROOT/host" run test:owner-eye-thera; rc=$?
      kill -TERM $fake $fakeapi 2>/dev/null; wait $fake $fakeapi 2>/dev/null; exit $rc'
  exit $?
fi
if [ "$MODE" = ot3d ]; then
  # two processes (one PluginHost each): d1 needs no fakes, d2 the fake SSO pilots; both on a fresh temporary profile each
  rc=0
  for part in ${EVECYNO_OT3D_RUN:-d1 d2}; do
    mkdir -p "$TMP/$part-electron" "$TMP/$part-cynod"
    GOWORK=off EVECYNO_OWNER_EYE_OUT=$OUT EVECYNO_OT3D_PARTS=$part EVECYNO_TEST_USER_DATA=$TMP/$part-electron CYNOD_DATA_DIR=$TMP/$part-cynod CYNOD_KEYCHAIN_SERVICE=eve-cyno-desktop-test-run \
      EVECYNO_FIT_ROOT=$ROOT EVECYNO_FIT_TMP=$TMP systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 \
      scripts/headless.sh timeout 600 bash -c '
        node "$EVECYNO_FIT_ROOT/tools/fake-sso/server.mjs" >"$EVECYNO_FIT_TMP/fake-sso.log" 2>&1 & fake=$!
        port=""; for i in $(seq 100); do port=$(sed -n "s/^FAKE_SSO_READY \([0-9][0-9]*\)$/\1/p" "$EVECYNO_FIT_TMP/fake-sso.log"); [ -n "$port" ] && break; kill -0 $fake 2>/dev/null || break; sleep 0.1; done
        [ -n "$port" ] || { echo "owner-eye: the fake SSO did not start" >&2; exit 2; }
        cb=$(node -e "const s = require(\"node:net\").createServer().listen(0, \"127.0.0.1\", () => { console.log(s.address().port); s.close(); })")
        export EVECYNO_TEST_SSO_METADATA_URL=http://127.0.0.1:$port/.well-known/oauth-authorization-server EVECYNO_TEST_ESI_BASE_URL=http://127.0.0.1:$port \
          EVECYNO_TEST_SECRETS_FILE=$EVECYNO_FIT_TMP/ot3d-secrets.json EVECYNO_CALLBACK_PORT=$cb
        npm --prefix "$EVECYNO_FIT_ROOT/host" run test:owner-eye-ot3d; rc=$?
        kill -TERM $fake 2>/dev/null; wait $fake 2>/dev/null; exit $rc' || rc=1
  done
  exit $rc
fi
if [ "$MODE" = sources ]; then
  # no fake SSO and no plugin build: the fixture plugin and the fake release server (host/test/fake-release) come with the host
  GOWORK=off EVECYNO_OWNER_EYE_OUT=$OUT EVECYNO_TEST_USER_DATA=$TMP/electron CYNOD_DATA_DIR=$TMP/cynod CYNOD_KEYCHAIN_SERVICE=eve-cyno-desktop-test-run \
    systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 \
    scripts/headless.sh timeout 1700 npm --prefix host run test:owner-eye-sources
  exit $?
fi
GOWORK=off EVECYNO_DEV_RESULTS_DIR=$TMP/results CYNOD_KEYCHAIN_SERVICE=eve-cyno-desktop-test-run \
  EVECYNO_OWNER_EYE_OUT=$OUT EVECYNO_TEST_USER_DATA=$TMP/electron CYNOD_DATA_DIR=$TMP/cynod \
  systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 \
  scripts/headless.sh timeout 600 npm --prefix host run test:owner-eye
