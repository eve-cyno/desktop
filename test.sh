#!/usr/bin/env bash
# One-command local test runner for the desktop app (host/ + cynod/). No Claude Code, no CI.
#   ./test.sh                 unit + GUI groups
#   ./test.sh --changed [BASE]  the merge check, not the full gate: the steps scripts/select-steps.mjs maps from the paths changed since BASE (default: the HEAD of this checkout's last green full run, kept in tmp/test-cache/last-green; without one HEAD, so only uncommitted and untracked changes count) plus uncommitted and untracked ones; headless unless --desktop; a path it cannot reason about runs everything; nothing selected exits 2
#                             --changed never selects the packaged-app steps (dist-linux, appimage-*), the nested-KWin run, the map dpr 1.25/1.5/2 reruns or the dpr3-text150 rerun for a plugin-only change (the ui-text-size dpr1.25/dpr2 variants are selected like ui-text-size itself); a path it cannot reason about runs everything
#   ./test.sh --again         on a lane branch (wt/*) the long runs (full, --unit, --gui, --changed) happen once; a second one is refused unless --again is given
#   ./test.sh --list          print every step name (the order of the step table) and exit; takes no lock, writes nothing
#   ./test.sh --only S[,S...] only the named steps (a trailing * is a prefix) plus the builds they need; headless unless --desktop; NOT a gate
#   ./test.sh --perf          only the measurement tier (budget, budget-badges, budget-mining-overlay, budget-wasm, budget-abyss, budget-industry, idle-frames, map-soak, map-kwin-x11, map-plugin-dpr1.25/1.5/2, map-plugin-dpr3-text150), which the full run and --changed skip; real desktop unless --headless (budget needs it); run it alone, no EVE client open
#   --desktop                 with --changed or --only: run the GUI group on the real desktop (budget needs it)
#   ./test.sh --no-cache      (or TEST_NO_CACHE=<anything but empty or 0>) run go-build-windows even when cynod/ is unchanged since its last PASS; use it for the full gate
#   ./test.sh --nightly       also run dogma-wasm-oracle when its inputs are unchanged since its last PASS (else it is skipped with that reason)
#   ./test.sh --unit          licences, deps, go vet/test/build, tsc, builds, node selftests, the icon set (headless Electron); runs anywhere
#   ./test.sh --headless      the GUI group on a private Xvfb + openbox display (scripts/headless.sh): nothing opens on your desktop;
#                             runs the GUI group (with --unit alone it does nothing); ui-pin skips (it needs KWin), budget skips (real desktop only), keypad-grab runs only here (XTEST). Several checkouts can run side by side.
#   ./test.sh --gui           (EVECYNO_SKIP_CLIPBOARD_GUI=1 skips only the clipboard step) fake EVE, sandbox/egress/logs/gamelog (its own fake EVE with a control file, also under --headless)/multiclient/multiclient-plugin/multiclient-e2e10 (its own ten fake clients, also under --headless)/process-model/stack-margin test modes, the resource budget (real desktop), the end-to-end ESI step against the fake SSO and ESI (e2e-esi) and its no-fake-tokens log check, no-names log check, sb-all-kinds, the test package layout, the test AppImage's ozone, fuses, refused debugging switches, quit signals, desktop integration, egress matrix, stack margin and multiclient thumbnails (needs DISPLAY + xdotool)
# EVECYNO_LOAD_TESTS=1 ./test.sh --unit also runs the opt-in load test (loads the whole machine for ~10 s; also: npm --prefix host run test:load).
#   Run it after changes to host/src/validator.ts, contributions.ts or selftest-contributions.ts.
# Prints PASS / FAIL / FLAKY / KNOWN-FAIL / FIXED-KNOWN / SKIP per step and a SUMMARY line (flaky=N counts steps that failed once and passed on their one retry: RETRY and FLAKY lines, first log tmp/test-logs/<step>.try1.log; EVECYNO_NO_RETRY=1 turns the retry off); a test mode's TEST_PARTIAL, INFO and SKIP lines, and a plain step's SKIP lines and non-zero node:test skip count, are repeated as "info <step>: ...".
# Exit 1: a step FAILed, or a known finding is fixed (strict xfail: remove its entry from known_re). Exit 2: every step was skipped (a --changed run that selects nothing counts as that).
# EVECYNO_TEST_MEMMAX=<size> changes the memory cap (default 16G). There is no CPU limit. EVECYNO_NO_CAP=1 runs without the cap; without a systemd user manager (SSH login, container) a full run refuses unless it is set, a partial run prints "info cap: ...".
# Ctrl+C / TERM / HUP stop the running step and fake EVE at once (130 / 143 / 129).
# Per-step logs: tmp/test-logs/<step>.log. Per-step timing: a "TIME <step> <seconds>" line after each verdict, tmp/test-logs/timings.tsv (step, seconds, verdict), and SLOWEST (the 10 slowest steps, total wall time) before SUMMARY.
set -uo pipefail
unset APPIMAGE APPDIR  # an inherited AppImage environment must not make a dev or test run write the real desktop entry
cd "$(dirname "$(readlink -f "$0")")" || exit 2
ARGV=("$@")
# Flags first: --help, --list and a bad flag exit before the memory cap, the lock and the no-names stamp, so they never disturb a run in progress.
. scripts/test-args.sh
parse_test_args "$@" || exit 2
# The perf tier: steps whose numbers move with machine load (budget*: CPU/PSS, budget-wasm with its limits set 2026-11-23; map-soak: heap growth; idle-frames: the 30 s idle frame count; the dpr and kwin reruns: frame budgets), so the full run and --changed leave them out and
# ./test.sh --perf runs them alone. --only still runs one by name. multiclient-e2e10 stays in the default run (functional, no recorded failure).
# A merge runs the tests chosen for the change (./test.sh --changed main). The full gate, ./test.sh --headless --no-cache, runs on main once per batch of merges,
# before a release and at night; --perf joins it when the lane touched plugins/map/**, plugins/multiclient/**, tools/measure/**, host code that draws windows,
# overlays or thumbnails, or a perf step itself, and always before a release (real desktop, no EVE client open, no other test.sh running).
# scripts/gate-parallel.sh is an accepted equal form of the headless full gate: the same steps in N shards, each in its own worktree under ~/.cache/eve-cyno-gate-shards with its own Xvfb; the whole-run checks
# (no-names, sb-all-kinds, no-fake-tokens) run over the union of the shard logs, and it prints one SUMMARY with the exit codes of this script. N comes from nproc and the RAM (scripts/gate-plan.mjs shards); -j N sets it, --dry-run prints the plan, --clean removes the shard worktrees. It tests the committed HEAD and refuses tracked changes. --only stays not a gate.
PERF_STEPS=" budget budget-badges budget-mining-overlay budget-wasm budget-abyss budget-industry idle-frames map-soak map-kwin-x11 map-plugin-dpr1.25 map-plugin-dpr1.5 map-plugin-dpr2 map-plugin-dpr3-text150 "
# One retry for the steps below, which fail now and then under load (each has an open fix item; never extend this list without one): a pass on the retry prints FLAKY, keeps the first log as
# tmp/test-logs/<step>.try1.log and counts in flaky= (never in pass=); two failures are one FAIL naming both reasons. Never after a timeout, KNOWN-FAIL or FIXED-KNOWN. EVECYNO_NO_RETRY=1 turns it off.
RETRY_STEPS=" multiclient-plugin map-plugin-dpr2 quit-signals "
(( PERF )) && { ONLY_LIST=${PERF_STEPS# }; ONLY_LIST=${ONLY_LIST% }; ONLY_LIST=${ONLY_LIST// /,}; }
(( HELP )) && { sed -n '2,/^set /p' "$0" | sed '$d'; exit 0; }
if (( LIST )); then node scripts/select-steps.mjs --list; exit $?; fi
if (( ONLY || PERF )); then  # the answer is recomputed after the memory-cap re-exec (same arguments); a bad name exits 2 here, before the cap, the lock and the stamp
  . scripts/changed-paths.sh
  sel_out=$(node scripts/select-steps.mjs --only "$ONLY_LIST") || exit 2
  parse_selection "$sel_out"
  [ -z "$SEL_BAD" ] && (( ! SEL_ALL )) || { echo "test.sh: --only: the selector answer is unreadable (${SEL_BAD:-full}); nothing runs" >&2; exit 2; }
  only_groups "$SEL_STEPS" "$(node scripts/select-steps.mjs --list)"
fi
finish_flags
# A lane branch gets one long run (scripts/test-args.sh, long_run_refusal). Checked before the cap and the lock, so a refusal touches nothing.
BRANCH=$(git symbolic-ref -q --short HEAD 2>/dev/null)
LONG_RECORD=$PWD/tmp/test-cache/long-run
refusal=$(long_run_refusal "$LONG_RECORD" "$BRANCH")
if [ -n "$refusal" ]; then echo "$refusal" >&2; exit 2; fi
# A runaway test must not take the desktop session with it (systemd-oomd kills the whole unit that holds the process).
# Re-run in a private systemd scope with a memory cap (no CPU limit); EVECYNO_TEST_MEMMAX overrides it (default 16G),
# EVECYNO_NO_CAP=1 skips the cap on purpose. The unit name is unique, so two runs never collide on a scope name.
# A run that cannot be capped says so ("info cap: ..."); a full run then refuses unless EVECYNO_NO_CAP is set (cap_reason: scripts/test-args.sh).
if [ -z "${EVECYNO_CAPPED:-}" ]; then
  cap_why=$(cap_reason)
  if [ -z "$cap_why" ]; then
    exec env EVECYNO_CAPPED=1 systemd-run --user --scope -q --unit="evecyno-test-$$-$(date +%s%N)" -p "MemoryMax=${EVECYNO_TEST_MEMMAX:-16G}" -p MemorySwapMax=0 "$(readlink -f "$0")" "$@"
  fi
  echo "info cap: running without a memory cap ($cap_why)"
  if is_full_run && [ -z "${EVECYNO_NO_CAP:-}" ]; then
    echo "test.sh: a full run needs the memory cap (a runaway test can take the desktop session); start it from a session with a systemd user manager, or set EVECYNO_NO_CAP=1 to run uncapped on purpose" >&2
    exit 2
  fi
fi
ROOT=$PWD
LOGS=$ROOT/tmp/test-logs
EVELOGS=$ROOT/tmp/evelogs
LIMIT=300        # seconds per test step
BUILD_LIMIT=900  # seconds per build step
GO_LIMIT=1800    # seconds per go test step: cynod/internal/engine alone takes ~295 s under -race and over 600 s beside 5 other shards, past go test's own 10 min
export EVECYNO_DEV_RESULTS_DIR=$ROOT/tmp/test-results  # dev-only override: test runs never write into the tree
export GOWORK=off  # the sidecar is a standalone module
export CYNOD_DATA_DIR=$ROOT/tmp/cynod-data  # sidecar data: not the real config dir
export CYNOD_KEYCHAIN_SERVICE=eve-cyno-desktop-test-run  # never the product's, nor the test profile's a plain test-build start uses (sign-ins made by hand)
export EVECYNO_TEST_USER_DATA=$ROOT/tmp/electron-user-data  # Electron profile + SingletonLock: not ~/.config/eve-cyno-desktop
export FAKE_EVE_USER_DATA=$ROOT/tmp/fake-eve-user-data     # fake EVE profile: not ~/.config/fake-eve
mkdir -p "$LOGS" "$EVECYNO_DEV_RESULTS_DIR" "$CYNOD_DATA_DIR" "$EVECYNO_TEST_USER_DATA"
RUN_STAMP=$ROOT/tmp/.run-start; : >"$RUN_STAMP"  # the no-names check reads only logs written after this

# EVECYNO_HEADLESS=1 alone proves nothing (a stray export would run the GUI group on the real desktop). The runner's proof: the Xvfb PID
# it started (EVECYNO_HEADLESS_XVFB_PID) is alive and is the one named in the lock of the display this run draws on.
owned_display=0
if [ "${EVECYNO_HEADLESS:-}" = 1 ] && [[ ${EVECYNO_HEADLESS_XVFB_PID:-} =~ ^[0-9]+$ ]] && [[ ${DISPLAY:-} =~ ^:(9[0-9]|1[0-9][0-9])$ ]] \
   && [ "$(cat "/proc/${EVECYNO_HEADLESS_XVFB_PID:-0}/comm" 2>/dev/null)" = Xvfb ] \
   && kill -0 "$EVECYNO_HEADLESS_XVFB_PID" 2>/dev/null \
   && [ "$(tr -dc '0-9' <"/tmp/.X${BASH_REMATCH[1]}-lock" 2>/dev/null)" = "$EVECYNO_HEADLESS_XVFB_PID" ]; then owned_display=1; fi
if (( want_gui && ! owned_display )) && [ -n "${EVECYNO_HEADLESS:-}" ] && (( ! want_headless )); then
  echo "test.sh: EVECYNO_HEADLESS is set but this shell is not running on a display scripts/headless.sh started; unset it, or use --headless" >&2
  exit 2
fi
# --headless: run this script again under scripts/headless.sh, so every GUI step (fake EVE included) shares one Xvfb + openbox display.
if (( want_headless && ! owned_display )); then
  (( want_gui )) || { (( ! CHANGED && ! ONLY && ! PERF )) && echo "test.sh: --headless has no effect without the GUI group; running as usual" >&2; want_headless=0; }
  (( want_headless )) && exec "$ROOT/scripts/headless.sh" "$ROOT/test.sh" "${ARGV[@]}"
fi

# One run at a time: every GUI step rewrites host/dist and the GUI group deletes the Electron profile, so overlapping runs break each other.
command -v flock >/dev/null || { echo "test.sh: flock is not installed (util-linux); it keeps two runs from overlapping" >&2; exit 2; }
exec 9>"$ROOT/tmp/.test.lock"
flock -n 9 || { echo "test.sh: another run holds tmp/.test.lock (a running test.sh, or a leftover process that inherited the lock: check 'fuser tmp/.test.lock')" >&2; exit 2; }
# The commit this run started on: a green full run records it as the default base of --changed. Taken before any step, so edits made during the run still count as changed.
gui_ran=0
RUN_HEAD=$(git rev-parse -q --verify 'HEAD^{commit}' 2>/dev/null)
# Leftover temp dirs of earlier runs (the test modes remove their own on exit; a crash or kill leaves them): only these exact prefixes.
find "${TMPDIR:-${TMP:-${TEMP:-/tmp}}}" /tmp -mindepth 1 -maxdepth 1 -user "$(id -un)" \( -name 'evecyno-plugin-*' -o -name 'evecyno-comments-check-*' -o -name 'evecyno-bashreads-*' -o -name 'evecyno-public-scan-*' -o -name 'evecyno-outside-*' -o -name 'evecyno-netlog-*' -o -name 'evecyno-mf-*' -o -name 'evecyno-themes-hs-*' -o -name 'evecyno-themes-t4-*' -o -name 'evecyno-ui-thm-ref-*' -o -name 'evecyno-installed-*' -o -name 'evecyno-uninstall-*' -o -name 'evecyno-toastpos-*' -o -name 'evecyno-upd-*' -o -name 'evecyno-unsafe-*' -o -name 'evecyno-profile-*' -o -name 'evecyno-kwin-*' -o -name 'evecyno-map-persist-*' -o -name 'evecyno-index-verify-*' -o -name 'evecyno-icons-*' -o -name 'evecyno-game-data-*' -o -name 'evecyno-selftest-*' -o -name 'evecyno-owner-eye-*' -o -name 'evecyno-gate-*' -o -name 'evecyno-market-shots-*' \) -mmin +60 -exec rm -rf -- {} + 2>/dev/null

# The step runner (sel_ok, run, run_test, pass/fail/skip, tick, kill_group...) lives in scripts/test-steps.sh; its selftest drives it with stub commands.
. "$ROOT/scripts/test-steps.sh"

# ---- --changed: which steps run (scripts/select-steps.mjs holds the path -> step table) -------------------------------
# SEL_ALL=1: every step (no --changed, or a path the table cannot reason about); else SEL_STEPS lists the selected ones. A step that is not selected
# prints "SKIP <step>: not selected by --changed" and counts as neither a pass nor a skip. This is the merge check; the full gate runs on main.
(( ONLY || PERF )) || { SEL_ALL=1 SEL_STEPS=""; }  # --only and --perf computed its selection above
. "$ROOT/scripts/changed-paths.sh"
if (( CHANGED )); then
  changed_base "$CHANGED_BASE" "$ROOT/tmp/test-cache/last-green"
  if sel_out=$(changed_paths "$CHANGED_BASE" "$CHANGED_BASE_KIND" 2>/dev/null | node scripts/select-steps.mjs --base "$CHANGED_BASE" --base-kind "$CHANGED_BASE_KIND"); then # pipefail: a failed git command fails the pipe
    parse_selection "$sel_out"
    if [ -n "$SEL_BAD" ]; then echo "SELECTED all steps: the selector answer is unreadable ($SEL_BAD), so nothing is skipped (--changed $CHANGED_BASE)"
    else echo "$SEL_HEAD (--changed $CHANGED_BASE: $CHANGED_BASE_WHY)"; fi
  else echo "SELECTED all steps: git diff against '$CHANGED_BASE' or the selector failed, so nothing is skipped (--changed $CHANGED_BASE)"; fi
fi
(( ONLY )) && echo "$SEL_HEAD (--only)"
(( PERF )) && echo "$SEL_HEAD (--perf)"

steps_init  # counters, timings.tsv and the clock (scripts/test-steps.sh)

# ---- known-green cache (go-build-windows) ----------------------------------------------------------------------------
. "$ROOT/scripts/test-cache.sh"
. "$ROOT/scripts/test-scans.sh"  # the three whole-run log scans (no-fake-tokens, sb-all-kinds, no-names)
CACHE_DIR=$ROOT/tmp/test-cache
# go-build-windows compiles cynod/ (a standalone module, GOWORK=off) for windows/amd64: its inputs are the files under cynod/ (go.mod and go.sum included) and the Go version.
run_go_build_windows() {
  sel_ok go-build-windows || return 0
  local key; key=$(cache_key "go-build-windows $(go version 2>&1) GOOS=windows GOARCH=amd64 $(go -C cynod env GOFLAGS CGO_ENABLED GOEXPERIMENT GOAMD64 GOTOOLCHAIN 2>&1 | tr '\n' ' ')" cynod) || key="" # no key (cynod/ unreadable, no files): never a skip, never stored
  if (( ! NO_CACHE )) && [ -n "$key" ] && cache_hit "$CACHE_DIR/go-build-windows.key" "$key"; then skip go-build-windows "unchanged since the last PASS (key ${key:0:12})"
  elif run_long go-build-windows env GOOS=windows GOARCH=amd64 go -C cynod build ./...; then [ -z "$key" ] || cache_store "$CACHE_DIR/go-build-windows.key" "$key"
  else rm -f -- "$CACHE_DIR/go-build-windows.key"; fi
}

# The oracle takes about 9 minutes and no product uses the package: it runs only when its inputs changed since its last PASS
# (dogma_oracle_key, scripts/test-cache.sh), or with --nightly. The record is in the user's cache, not in the checkout: gate shards clean their worktrees.
run_dogma_oracle() {
  sel_ok dogma-wasm-oracle || return 0
  local key="" file
  [ -n "${DOGMA_ORACLE_CYNOD:-}${DOGMA_ORACLE_DIST:-}" ] || key=$(dogma_oracle_key) || key="" # a binary or build named by hand is not what the key describes: no skip, no record
  file=$HOME/.cache/eve-cyno-test-cache/dogma-wasm-oracle/$key
  if (( ! NIGHTLY )) && [ -n "$key" ] && cache_hit "$file" "$key"; then skip dogma-wasm-oracle "engine, cmd/dogmawasm, the package and the data pin are unchanged since its last PASS (key ${key:0:12}); --nightly runs it"
  else
    run_lim 1200 dogma-wasm-oracle node --test packages/dogma-wasm/test/oracle.test.mjs
    [ "$VERDICT" = PASS ] && [ -n "$key" ] && cache_store "$file" "$key"
  fi
}

# ---- known findings (expected failures, strict) ---------------------------------------------------------------------
# step -> ERE that a single TEST_FAIL finding must match to count as known. Findings in a TEST_FAIL line are joined
# by " | "; the step is KNOWN-FAIL only when every finding is known and the app exited 1; any other finding is a FAIL.
# When a step with a known entry PASSes, the finding is fixed: FIXED-KNOWN, exit 1, until the entry is removed here.
known_re() {
  case $1 in
    *) echo '^$.' ;; # matches nothing
  esac
}

# ---- process groups ------------------------------------------------------------------------------------------------
STEP_PID="" FAKE_PID=""
stop_fake() { kill_group "$FAKE_PID"; FAKE_PID=""; }
on_signal() { # on_signal <exit code>
  trap '' INT TERM HUP
  echo "interrupted: stopping the running step and fake EVE" >&2
  kill_group "$STEP_PID"; stop_fake
  exit "$1"
}
trap stop_fake EXIT
trap 'on_signal 130' INT
trap 'on_signal 143' TERM
trap 'on_signal 129' HUP

# ensure_deps: `npm ci` installs exactly the lockfile (never a registry fetch-and-run). It runs on a clean checkout and
# whenever host/package-lock.json changed since the last successful ci: that ci leaves the lockfile's sha256 in a stamp.
# Without sha256sum or shasum the hash is empty: then ci runs every time and no stamp is written.
LOCK_STAMP=host/node_modules/.evecyno-lock.sha256
sha256() {
  if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1
  elif command -v shasum >/dev/null; then shasum -a 256 "$1" | cut -d' ' -f1; fi
}
deps_done=0
electron_ok=1 # 0: electron-binary failed, so host/node_modules/electron/dist/electron may be missing and the steps that call it directly skip
ensure_deps() {
  (( deps_done )) && return 0
  deps_done=1
  if sel_ok npm-ci; then
    local want; want=$(sha256 host/package-lock.json 2>/dev/null)
    if [ -n "$want" ] && [ -f "$LOCK_STAMP" ] && [ "$(cat "$LOCK_STAMP")" = "$want" ]; then skip npm-ci "host/node_modules matches package-lock.json"
    elif run_long npm-ci npm --prefix host ci && [ -n "$want" ]; then printf '%s\n' "$want" >"$LOCK_STAMP"; fi
  fi
  # electron-binary: Electron's npm package has no install script; the first require('electron') downloads dist/ (index.js, getElectronPath). npm ci leaves
  # it out, so it is loaded once here; when dist/ is already there this does nothing. host/node_modules/.bin/electron loads it on its own, dist/electron does not.
  run_long electron-binary node -e "require('./host/node_modules/electron')" || electron_ok=0
}

built=-1 # -1 not built yet, 0 failed, 1 ok
ensure_build() {
  (( built >= 0 )) && return 0
  ensure_deps
  built=1
  # Two sidecars: the product has no test seams; the test one (-tags testhooks) is what every host test and GUI mode starts.
  run_long build-cynod-product go -C cynod build -o bin/product/cynod ./cmd/cynod || built=0
  run_long build-cynod-test go -C cynod build -tags testhooks -o bin/test/cynod ./cmd/cynod || built=0
  run_long build-host npm --prefix host run build:test || built=0
}

# ---- unit group ----------------------------------------------------------------------------------------------------
if (( want_unit )); then
  ensure_deps
  run licenses scripts/check-licenses.sh
  run deps-clean scripts/check-deps.sh
  run go-vet go -C cynod vet ./...
  run_go go-test go -C cynod test -race -timeout 25m ./...
  run_go go-test-hooks go -C cynod test -race -timeout 25m -tags testhooks ./...
  # The two all-implant sweeps check every 8th implant under -race (see cynod/internal/engine/implantsweep_test.go); this step runs them over every implant, without -race (about 14 s).
  run_go go-engine-sweep env ENGINE_FULL_SWEEP=1 go -C cynod test -count=1 -run 'TestImplantBonus' ./internal/engine
  run go-vet-hooks go -C cynod vet -tags testhooks ./...
  run_go_build_windows
  run_long go-build-windows-hooks env GOOS=windows GOARCH=amd64 go -C cynod vet -tags testhooks ./...
  run shared-sync node host/scripts/sync-shared.mjs --check
  run selftest-select-steps node scripts/selftest-select-steps.mjs
  run selftest-test-runner node scripts/selftest-test-runner.mjs
  run selftest-gate-parallel node scripts/selftest-gate-parallel.mjs
  run selftest-owner-build node scripts/selftest-owner-build.mjs
  run eye-longtask node --test host/scripts/test-eye-longtask.mjs
  # public-scan: no internal id, process word or private data in a tracked file (its header has the rules; words it takes wrongly go into scripts/public-scan-allow.json).
  # public-scan-test: the tests of the scan and of comments-check.mjs, the proof that a change touched comments and documents only.
  run public-scan node scripts/public-scan.mjs
  run public-scan-test node --test scripts/test-comments-check.mjs scripts/test-public-scan.mjs
  # plugin-api-pack: builds packages/plugin-api (the host's types come from its dist/, so it runs before the host tsc steps).
  run_long plugin-api-pack node scripts/check-plugin-api-pack.mjs
  run_long tsc host/node_modules/.bin/tsc -p host --noEmit
  run_long tsc-renderer host/node_modules/.bin/tsc -p host/tsconfig.renderer.json --noEmit
  ensure_build
  if (( built )); then run cynod-product-no-hooks scripts/check-cynod-product.sh; else skip cynod-product-no-hooks "build failed"; fi
  # store-core: the plugin database's guard, engine and fake (packages/store-core); the build also feeds selftest-store below.
  if run_long store-core-build node packages/store-core/scripts/build.mjs; then run store-core node --test 'packages/store-core/build/test/*.test.js'; else skip store-core "build failed"; fi
  # dogma-wasm: the engine compiled to js/wasm and its client package (packages/dogma-wasm). dogma-wasm-build builds module, Worker, client and MANIFEST into packages/dogma-wasm/build/dist (go and the host's tsc);
  # dogma-wasm: the package's unit tests; dogma-wasm-oracle: the same request lines to the product cynod (build-cynod-product above) and to the WASM, whole lines compared; it fails, never skips, without a binary or a build;
  # dogma-wasm-gojs: the Go tests of cmd/dogmawasm and of the data module's dogma package under GOOS=js (Linux only: go_js_wasm_exec is a shell script).
  if run_long dogma-wasm-build node packages/dogma-wasm/scripts/build.mjs; then
    run dogma-wasm node packages/dogma-wasm/scripts/test.mjs
    if (( built )); then run_dogma_oracle; else skip dogma-wasm-oracle "build failed"; fi
  else skip dogma-wasm "build failed"; skip dogma-wasm-oracle "build failed"; fi
  run_go dogma-wasm-gojs bash scripts/dogma-wasm-gojs.sh
  # industry-wasm: the industry engine compiled to js/wasm and its client package (packages/industry-wasm). industry-wasm-build needs the eve-cyno-data checkout (EVE_CYNO_DATA, default ../eve-cyno-data) and the SDE SQLite (EVE_CYNO_INDUSTRY_SDE, default <data>/data/sde/sde.sqlite);
  # a missing one makes the build step FAIL with a message naming the variable (never a skip). industry-wasm: the package's unit tests.
  if run_long industry-wasm-build node packages/industry-wasm/scripts/build.mjs; then
    run industry-wasm node packages/industry-wasm/scripts/test.mjs
  else skip industry-wasm "build failed"; fi
  # plugin-assets-build: runs here, before the selftests, with --release: the build/ output the tests read is the same with or without it; --release also refreshes plugins/assets/dist/ (the folder selftest-packaging
  # PK-builtin-assets-release-folder checks and electron-builder ships), checks it for files that must not ship and writes the zip. So selftest-packaging never reads a stale dist: it requires it (EVECYNO_REQUIRE_ASSETS_DIST=1) when this build ran (selected and passed: run_lim returns 0 for an unselected step, hence sel_has).
  assets_built=0; if run_long plugin-assets-build node plugins/assets/scripts/build.mjs --release; then sel_has plugin-assets-build && assets_built=1; fi
  for t in mcgen cynod hostapi esiquery manifest hotkeys egress paths buildinfo grants namespaces chat windows overlays thumbnails storage exitflush contributions services preload loader popouts desktopentry tray authurl vault clipboard hostui parity windowstate present views prefs palette notify prompts presence characters themes textsize-control homefit toastpos privacy uninstall settingsform minisign fetch packaging logfile hardening updater release sign freeze testhelpers market-index market-client market-sources market-shots zip names hostui-market install revoke plugin-updates devplugin files filesstream multiclient-manifest gamelog universe-pack types-pack datapacks map-manifest portraits typeicons map-themes miningledger-manifest intel-ext ai-providers ai dataapi datasets hostui-ai store storehost storedelete fitengine fitmethods fitproc bundled-grants esiwrite hostguard; do
    if (( ! built )); then skip "selftest-$t" "build failed"
    elif [ "$t" = store ] || [ "$t" = storedelete ]; then run "selftest-$t" env ELECTRON_RUN_AS_NODE=1 host/node_modules/.bin/electron "host/dist/selftest-$t.js"   # the shipped runtime (Electron as Node); it runs the store-core build, built above
    elif [ "$t" = packaging ] && (( assets_built )); then run "selftest-$t" env EVECYNO_REQUIRE_ASSETS_DIST=1 node "host/dist/selftest-$t.js"
    else run "selftest-$t" node "host/dist/selftest-$t.js"; fi
  done
  # icons-current: the committed icon PNGs (host/build/icons, renderer/tray.png) are the bytes scripts/build-icons.cjs draws now
  # (Electron with --ozone-platform=headless: no display, no window). A brand or Electron change that alters them fails here: run
  # `npm --prefix host run icons` and commit the result.
  run icons-current node host/scripts/build-icons.cjs --check
  # universe-pack-current: the committed pack (host/data/sde.universe) matches its manifest (sha256, size, version); rebuild with host/scripts/build-universe-pack.mjs --sde <sde.sqlite>.
  run universe-pack-current node host/scripts/build-universe-pack.mjs --check
  # types-pack-current: the committed pack (host/data/sde.types) matches its manifest; rebuild with host/scripts/build-types-pack.mjs --sde <sde.sqlite>.
  run types-pack-current node host/scripts/build-types-pack.mjs --check
  # intel-ships-current: the committed ship table (plugins/intel/static/ships.json) is well formed; rebuild with plugins/intel/scripts/build-ships.mjs --sde <sde.sqlite>.
  run intel-ships-current node plugins/intel/scripts/build-ships.mjs --check
  # Opt-in (EVECYNO_LOAD_TESTS=1): it loads the whole machine. Run it after changes to validator.ts, contributions.ts or selftest-contributions.ts.
  if [ "${EVECYNO_LOAD_TESTS:-}" = 1 ]; then
    if (( built )); then run loadtest-contributions node host/dist/loadtest-contributions.js; else skip loadtest-contributions "build failed"; fi
    if (( built )); then run loadtest-mapservice node host/dist/loadtest-mapservice.js; else skip loadtest-mapservice "build failed"; fi
  fi
  # plugin-multiclient: the bundled plugin's sources (plugins/multiclient) build with the host's TypeScript; its node:test tests run on the build.
  if run_long plugin-multiclient-build node plugins/multiclient/scripts/build.mjs; then run plugin-multiclient node --test 'plugins/multiclient/build/test/*.test.js'; else skip plugin-multiclient "build failed"; fi
  # plugin-map: the bundled map plugin's sources (plugins/map) build with the host's TypeScript; its node:test tests run on the build (and on the bundled universe pack).
  if run_long plugin-map-build node plugins/map/scripts/build.mjs; then run plugin-map node --test 'plugins/map/build/test/*.test.js'; else skip plugin-map "build failed"; fi
  # plugin-miningledger: the Mining Ledger plugin's sources (plugins/miningledger) build with the host's TypeScript; its node:test tests run on the build.
  if run_long plugin-miningledger-build node plugins/miningledger/scripts/build.mjs; then run plugin-miningledger node --test 'plugins/miningledger/build/test/*.test.js'; else skip plugin-miningledger "build failed"; fi
  # plugin-miningoverlay: the Mining Overlay plugin's sources (plugins/miningoverlay) build with the host's TypeScript; its node:test tests run on the build.
  if run_long plugin-miningoverlay-build node plugins/miningoverlay/scripts/build.mjs; then run plugin-miningoverlay node --test 'plugins/miningoverlay/build/test/*.test.js'; else skip plugin-miningoverlay "build failed"; fi
  # plugin-abyss: the Abyss Overlay plugin's sources (plugins/abyss) build with the host's TypeScript; its node:test tests run on the build.
  if run_long plugin-abyss-build node plugins/abyss/scripts/build.mjs; then run plugin-abyss node --test 'plugins/abyss/build/test/*.test.js'; else skip plugin-abyss "build failed"; fi
  # plugin-fitmanager: the Fit manager plugin's sources (plugins/fitmanager) build with the host's TypeScript into plugins/fitmanager/build (the tests read their fixtures from the plugin root, so no --out); both compiled test globs run on the build.
  if run_long plugin-fitmanager-build node plugins/fitmanager/scripts/build.mjs; then run plugin-fitmanager node --test --test-concurrency=4 'plugins/fitmanager/build/test/*.test.js' 'plugins/fitmanager/build/test/gui/*.test.js'; else skip plugin-fitmanager "build failed"; fi
  # plugin-aichat: the AI Chat plugin's sources (plugins/aichat) build with the host's TypeScript; its node:test tests run on the build.
  if run_long plugin-aichat-build node plugins/aichat/scripts/build.mjs; then run plugin-aichat node --test 'plugins/aichat/build/test/*.test.js'; else skip plugin-aichat "build failed"; fi
  # plugin-intel: the Intel plugin's sources (plugins/intel) build with the host's TypeScript; its node:test tests run on the build (and on the bundled universe pack).
  if run_long plugin-intel-build node plugins/intel/scripts/build.mjs; then run plugin-intel node --test 'plugins/intel/build/test/*.test.js'; else skip plugin-intel "build failed"; fi
  # run_long (900 s) for plugin-industry: 150 to 190 s alone on the PC, past 300 s beside the other shards of the full gate (2026-12-27).
  # plugin-industry: the Industry plugin's sources (plugins/industry) build with the host's TypeScript; its node:test tests run on the build. It reads packages/industry-wasm/dist, which industry-wasm-build writes (a missing dist fails the build step).
  if run_long plugin-industry-build node plugins/industry/scripts/build.mjs; then run_long plugin-industry node --test 'plugins/industry/build/test/*.test.js'; else skip plugin-industry "build failed"; fi
  # plugin-thera: the Thera and Turnur connections plugin's sources (plugins/thera) build with the host's TypeScript; its node:test tests run on the build.
  if run_long plugin-thera-build node plugins/thera/scripts/build.mjs; then run plugin-thera node --test 'plugins/thera/build/test/*.test.js'; else skip plugin-thera "build failed"; fi
  # plugin-assets: the Assets plugin's sources (plugins/assets) build with the host's TypeScript; its node:test tests run on the build (the fast suite; the large ones: node plugins/assets/scripts/test.mjs --large).
  # plugin-assets-harness: the built page boots in headless Electron (--ozone-platform=headless: no display, no window) against the test fakes over IPC and shows the first-run screen, then the next screen after Start;
  # the screenshots land in tmp/assets-harness. The host ships the plugin; this step tests the page alone, not the bundle.
  if (( assets_built )); then
    run plugin-assets node plugins/assets/scripts/test.mjs
    if (( electron_ok )); then
      run plugin-assets-harness host/node_modules/electron/dist/electron --ozone-platform=headless plugins/assets/scripts/harness.mjs --fixture first-run --screens "$ROOT/tmp/assets-harness"
      # plugin-assets-harness-list: the real Start flow with two characters (first run, Start, the sync screen, Open Assets), then the list after the first sync (the list with rows; the module Worker answers). The 1 000 000-row memory gate (--fixture large --measure) is manual, see the header of harness.mjs.
      run plugin-assets-harness-list host/node_modules/electron/dist/electron --ozone-platform=headless plugins/assets/scripts/harness.mjs --fixture list --screens "$ROOT/tmp/assets-harness"
      # plugin-assets-harness-restart-never: a restart where no sync ever finished (first_run_done_at set, no snapshot, two characters): with no start-up spread for a job that never synced, the first tick starts them and the list shows rows within the 15 s state limit. The page runs on the real Math.random and clock, so a revert of the never-synced rule is caught about 3 times in 4; the engine and scheduler unit tests are the deterministic check.
      run plugin-assets-harness-restart-never host/node_modules/electron/dist/electron --ozone-platform=headless plugins/assets/scripts/harness.mjs --fixture restart-never --screens "$ROOT/tmp/assets-harness"
      # plugin-assets-harness-tabs: every tab in a page 1280, 1228, 908, 760 and 420 px wide (1228: the main window at its default size, 908 and 760: the main window at its minimum), checked with the host's layout rules: no heading, number or control cut, none outside its box, no sideways scroll but in a table whose columns do not fit, every cell under its heading, the Items row menu inside the page; Blueprints names a missing permission.
      run plugin-assets-harness-tabs host/node_modules/electron/dist/electron --ozone-platform=headless plugins/assets/scripts/harness.mjs --fixture tabs --screens "$ROOT/tmp/assets-harness"
    else # a step that is not selected gets no SKIP line and no n_skip, only its n_unsel (sel_ok)
      ! sel_ok plugin-assets-harness || skip plugin-assets-harness "electron binary missing"
      ! sel_ok plugin-assets-harness-list || skip plugin-assets-harness-list "electron binary missing"
      ! sel_ok plugin-assets-harness-restart-never || skip plugin-assets-harness-restart-never "electron binary missing"
      ! sel_ok plugin-assets-harness-tabs || skip plugin-assets-harness-tabs "electron binary missing"
    fi
  else skip plugin-assets "build failed"; skip plugin-assets-harness "build failed"; skip plugin-assets-harness-list "build failed"; skip plugin-assets-harness-restart-never "build failed"; skip plugin-assets-harness-tabs "build failed"; fi
  # gamelog-state: the pure state-machine package (packages/gamelog-state) builds with the host's TypeScript; its node:test tests run on the build.
  if run_long gamelog-state-build node packages/gamelog-state/scripts/build.mjs; then run gamelog-state node --test 'packages/gamelog-state/build/test/*.test.js'; else skip gamelog-state "build failed"; fi
fi

# set_fake_eve_class <ids-before>: cynod identifies an EVE client by its window class, so the fake 'EVE - ' windows that
# appeared after <ids-before> (a sorted list from xdotool) get the Steam/Proton class. Exports FAKE_EVE_IDS.
set_fake_eve_class() {
  local id; FAKE_EVE_IDS=""
  for id in $(comm -13 <(printf '%s\n' "$1") <(xdotool search --name '^EVE - ' 2>/dev/null | sort)); do
    xdotool set_window --class steam_app_8500 --classname steam_app_8500 "$id"
    FAKE_EVE_IDS="${FAKE_EVE_IDS:+$FAKE_EVE_IDS }$id"
  done
  export FAKE_EVE_IDS
}

# ---- GUI group -----------------------------------------------------------------------------------------------------
if (( want_gui )); then
  # Fresh Electron profiles every GUI run (persist: partitions and caches must not carry over). Only these exact
  # paths under $ROOT/tmp are deleted (electron-user-data, fake-eve-user-data, and cynod-data-logs, which the logs step
  # recreates), and only when ROOT is non-empty and absolute.
  case $ROOT in /?*) ;; *) echo "refusing to clean profiles: bad ROOT '$ROOT'" >&2; exit 2 ;; esac
  # ROOT must be this repository (a symlinked or copied runner started elsewhere must not delete that directory's tmp/).
  if [ ! -f "$ROOT/test.sh" ] || [ ! -f "$ROOT/host/package.json" ] || [ -L "$ROOT/tmp" ]; then
    echo "refusing to clean profiles: '$ROOT' is not the repository root (or tmp is a symlink)" >&2; exit 2
  fi
  rm -rf -- "$ROOT/tmp/electron-user-data" "$ROOT/tmp/fake-eve-user-data"
  mkdir -p "$CYNOD_DATA_DIR" "$EVECYNO_TEST_USER_DATA" "$FAKE_EVE_USER_DATA"
  # Network preflight (the sandbox plugin's allowedHost positive control): a host-side request to the allowed host before the GUI group.
  # Any HTTP answer means the network is up; a connection error or no answer within 5 s means down (allowedHost then reports SKIP, never PASS).
  if node -e "fetch('https://data.eve-cyno.dev/v1/health',{signal:AbortSignal.timeout(5000)}).then(()=>process.exit(0),()=>process.exit(1))" 2>/dev/null; then EVECYNO_TEST_NET=up; else EVECYNO_TEST_NET=down; fi
  export EVECYNO_TEST_NET
  echo "info network: $EVECYNO_TEST_NET (https://data.eve-cyno.dev/v1/health)"
  # gamelog (API 1.2.0): game events end to end. Its own fake EVE (one pilot, P01, with `--logs` and `--control`) writes the game lines the mode asks for
  # (`log P01 <body>` in the control file); the real cynod tails them and two fixture pages (one with `gameEvents`, a copy that can also send data out) receive typed events:
  # the namespace, a live event, the names rule, the session replay, the tail stopping when the pages close, and no name in the output. No vault, no xdotool; runs under
  # scripts/headless.sh too. Own app profile and cynod data dir. The fake is killed by its PID; nothing of it outlives the step.
  gamelog_check() { # gamelog_check <root> <logs>
    local root=$1 logs=$2 d=$1/tmp/gamelog fake rc i
    rm -rf -- "$d"; mkdir -p "$d/fake-eve" "$d/evelogs" "$d/electron-mode" "$d/cynod-data" || return 1
    (cd "$root/tools/fake-eve" && FAKE_EVE_USER_DATA=$d/fake-eve exec "$root/host/node_modules/.bin/electron" . --ozone-platform=x11 \
      --pilots=P01 --logs="$d/evelogs" --interval=317 --control="$d/control") >"$logs/gamelog-fake-eve.log" 2>&1 &
    fake=$!
    for ((i = 0; i < 60; i++)); do
      compgen -G "$d/evelogs/Gamelogs/*.txt" >/dev/null && break
      kill -0 "$fake" 2>/dev/null || break
      sleep 1
    done
    if ! compgen -G "$d/evelogs/Gamelogs/*.txt" >/dev/null; then
      echo "TEST_FAIL gamelog: the fake EVE wrote no Gamelog ($(kill -0 "$fake" 2>/dev/null && echo 'still running after 60 s' || echo 'exited early'); tmp/test-logs/gamelog-fake-eve.log)"
      kill -TERM "$fake" 2>/dev/null; wait "$fake" 2>/dev/null; return 1
    fi
    EVECYNO_GLT_CONTROL=$d/control EVECYNO_GLT_PILOT=P01 EVE_LOGS_DIR=$d/evelogs CYNOD_DATA_DIR=$d/cynod-data EVECYNO_TEST_USER_DATA=$d/electron-mode npm --prefix "$root/host" run test:gamelog
    rc=$?
    kill -TERM "$fake" 2>/dev/null; wait "$fake" 2>/dev/null
    # GLT-no-names scans the mode's own console; this scans the whole step log for the pilot and the invented entity. Only the verdict is printed, never a name.
    grep -qF -e P01 -e 'Test Pirate' "$logs/gamelog.log" 2>/dev/null
    case $? in # 0: a name was found, 1: none, 2 (the log missing or unreadable): the scan did not happen, which fails the step too
      0) echo "TEST_FAIL gamelog: the fake pilot or the invented entity is in the step log"; rc=1 ;;
      1) ;;
      *) echo "TEST_FAIL gamelog: the name scan could not read the step log"; rc=1 ;;
    esac
    return "$rc"
  }
  run_gamelog() {
    if (( built )); then run_test gamelog bash -c "$(declare -f gamelog_check); gamelog_check \"\$1\" \"\$2\"" _ "$ROOT" "$LOGS"; else skip gamelog "build failed"; fi
  }
  # map-plugin: the bundled map plugin (pack, service handlers, epoch, expiry, busy layer) driven by a consumer fixture. It needs a display but not xdotool, so it runs in both branches below.
  run_map_plugin() {
    sel_any=0; for _s in map-plugin map-persist map-soak map-kwin-x11 map-plugin-dpr1.25 map-plugin-dpr1.5 map-plugin-dpr2 map-plugin-dpr3-text150; do sel_has "$_s" && sel_any=1; done
    if (( ! sel_any )); then for _s in map-plugin map-persist map-soak map-kwin-x11 map-plugin-dpr1.25 map-plugin-dpr1.5 map-plugin-dpr2 map-plugin-dpr3-text150; do sel_ok "$_s"; done # none selected: no plugin build, one SKIP line each
    elif (( ! built )); then for _s in map-plugin map-persist map-soak map-kwin-x11 map-plugin-dpr1.25 map-plugin-dpr1.5 map-plugin-dpr2 map-plugin-dpr3-text150; do skip "$_s" "build failed"; done
    elif node plugins/map/scripts/build.mjs >"$LOGS/map-plugin-build.log" 2>&1; then
      STEP_LIMIT=480 run_test map-plugin npm --prefix host run test:map-plugin   # 480 s: the motion checks add about 100 s of waits to the 137 s the suite took before
      run_test map-persist npm --prefix host run test:map-persist # two runs on one profile: hide, quit 100 ms later, restart (the page writes a deliberate change at once)
      MPL_SOAK_S=120 run_test map-soak npm --prefix host run test:map-soak # a 2 min busy soak with forced GC (the 5 min default is npm run test:map-soak by hand; the step limit is 300 s)
      STEP_LIMIT=480 run_test map-kwin-x11 scripts/kwin-wayland.sh 1.25 x11 # 480 s: the motion checks add about 75 s of waits (124 s on main, 201 s on the motion head); the suite inside a nested virtual KWin at scale 1.25 through Xwayland (private socket and D-Bus); a visible SKIP without kwin_wayland. The native-Wayland variant is by hand: it reports dpr 1
      local d; for d in 1.25 1.5 2; do STEP_LIMIT=480 MPL_IDLE_S=30 run_test "map-plugin-dpr$d" npm --prefix host run "test:map-plugin-dpr${d/./}"; done # the same suite at --force-device-scale-factor=<d>; the mode prints SKIP when the platform ignores the flag
      STEP_LIMIT=480 MPL_IDLE_S=30 run_test map-plugin-dpr3-text150 npm --prefix host run test:map-plugin-dpr3-text150 # OS scale 2 (--force-device-scale-factor=2) with the text size at 150 % (--text-size=150): the zoomed plugin page runs at dpr 3, the largest the product reaches; the mode prints SKIP when the page is not at dpr 3
    else for _s in map-plugin map-persist map-soak map-kwin-x11 map-plugin-dpr1.25 map-plugin-dpr1.5 map-plugin-dpr2 map-plugin-dpr3-text150; do build_fail "$_s" plugin "$LOGS/map-plugin-build.log"; done; fi
  }
  # aichat-plugin: the bundled AI chat plugin's page in the real host against a fake provider and a fake Product A on 127.0.0.1. It needs a display but not xdotool.
  run_aichat_plugin() {
    if ! sel_ok aichat-plugin; then : # not selected: no plugin build
    elif (( ! built )); then skip aichat-plugin "build failed"
    elif node plugins/aichat/scripts/build.mjs >"$LOGS/aichat-plugin-build.log" 2>&1; then run_test aichat-plugin npm --prefix host run test:aichat-plugin
    else build_fail aichat-plugin plugin "$LOGS/aichat-plugin-build.log"; fi
  }
  # industry-ai: AI Chat and the built Industry in the real host against a fake Ollama and a fake Assets with marker data; the model calls the four Industry tools, the Assist pane shows the AI flip, Accept applies it. Needs a display, not xdotool.
  # industry_ai_check: the step's e2e environment, as fitmanager_check has it: the fake EVE SSO and ESI (three fixture pilots whose skills Industry's Track session reads) and a throwaway profile and cynod data dir under tmp/industry-ai.
  industry_ai_check() { # industry_ai_check <root> <logs>
    local root=$1 logs=$2 d=$1/tmp/industry-ai port='' cb fake rc i
    rm -rf -- "$d"; mkdir -p "$d/electron" "$d/cynod" || return 1
    node "$root/tools/fake-sso/server.mjs" >"$logs/fake-sso-industry-ai.log" 2>&1 &
    fake=$!
    for ((i = 0; i < 600; i++)); do
      port=$(sed -n 's/^FAKE_SSO_READY \([0-9][0-9]*\)$/\1/p' "$logs/fake-sso-industry-ai.log"); [ -n "$port" ] && break
      kill -0 "$fake" 2>/dev/null || break; sleep 0.1
    done
    if [ -z "$port" ]; then echo 'TEST_FAIL fake-sso: no FAKE_SSO_READY within 60 s (tmp/test-logs/fake-sso-industry-ai.log)'; kill "$fake" 2>/dev/null; return 1; fi
    cb=$(node "$root/scripts/free-port.cjs") || return 1
    export EVECYNO_TEST_SSO_METADATA_URL=http://127.0.0.1:$port/.well-known/oauth-authorization-server EVECYNO_TEST_ESI_BASE_URL=http://127.0.0.1:$port \
      EVECYNO_TEST_SECRETS_FILE=$d/secrets.json EVECYNO_CALLBACK_PORT=$cb EVECYNO_TEST_USER_DATA=$d/electron CYNOD_DATA_DIR=$d/cynod
    npm --prefix "$root/host" run test:industry-ai; rc=$?
    kill -TERM "$fake" 2>/dev/null; wait "$fake" 2>/dev/null
    return "$rc"
  }
  run_industry_ai() {
    if ! sel_ok industry-ai; then : # not selected: no plugin build
    elif (( ! built )); then skip industry-ai "build failed"
    else STEP_LIMIT=600 run_test industry-ai bash -c "$(declare -f industry_ai_check); industry_ai_check \"\$1\" \"\$2\"" _ "$ROOT" "$LOGS"; fi # the npm script builds the Industry and AI Chat plugins itself
  }
  # industry_eye_check: the environment of the Industry eye steps (industry-layout-*, -builds, -time): the fake SSO, tools/industry-eye in front of it as ESI and Data API,
  # and a throwaway profile and cynod data dir under tmp/<mode>. <mode> is the step's name and its npm script test:<mode> of the host.
  industry_eye_check() { # industry_eye_check <root> <logs> <mode>
    local root=$1 logs=$2 mode=$3 d=$1/tmp/$3 port='' sport='' cb fake shim='' rc i
    rm -rf -- "$d"; mkdir -p "$d/electron" "$d/cynod" || return 1
    node "$root/tools/fake-sso/server.mjs" >"$logs/fake-sso-$mode.log" 2>&1 &
    fake=$!
    for ((i = 0; i < 600; i++)); do
      port=$(sed -n 's/^FAKE_SSO_READY \([0-9][0-9]*\)$/\1/p' "$logs/fake-sso-$mode.log"); [ -n "$port" ] && break
      kill -0 "$fake" 2>/dev/null || break; sleep 0.1
    done
    if [ -z "$port" ]; then echo "TEST_FAIL fake-sso: no FAKE_SSO_READY within 60 s (tmp/test-logs/fake-sso-$mode.log)"; kill "$fake" 2>/dev/null; return 1; fi
    node "$root/tools/industry-eye/server.mjs" --upstream="$port" >"$logs/$mode-shim.log" 2>&1 &
    shim=$!
    for ((i = 0; i < 600; i++)); do
      sport=$(sed -n 's/^INDUSTRY_EYE_READY \([0-9][0-9]*\)$/\1/p' "$logs/$mode-shim.log"); [ -n "$sport" ] && break
      kill -0 "$shim" 2>/dev/null || break; sleep 0.1
    done
    if [ -z "$sport" ]; then echo "TEST_FAIL industry-eye: no INDUSTRY_EYE_READY within 60 s (tmp/test-logs/$mode-shim.log)"; kill "$shim" "$fake" 2>/dev/null; return 1; fi
    cb=$(node "$root/scripts/free-port.cjs") || { kill "$shim" "$fake" 2>/dev/null; return 1; }
    export EVECYNO_TEST_SSO_METADATA_URL=http://127.0.0.1:$port/.well-known/oauth-authorization-server EVECYNO_TEST_ESI_BASE_URL=http://127.0.0.1:$sport \
      EVECYNO_TEST_DATAAPI_BASE=http://127.0.0.1:$sport EVECYNO_TEST_SECRETS_FILE=$d/secrets.json EVECYNO_CALLBACK_PORT=$cb EVECYNO_TEST_USER_DATA=$d/electron CYNOD_DATA_DIR=$d/cynod
    npm --prefix "$root/host" run "test:$mode"; rc=$?
    kill -TERM "$shim" "$fake" 2>/dev/null; wait "$shim" "$fake" 2>/dev/null
    return "$rc"
  }
  # The Industry eye steps, one step per mode; each npm script builds the Industry plugin itself. industry-layout-wide, industry-layout-560, industry-layout-420, industry-layout-light: the layout rules over the plugin's
  # screens, split in four steps that run side by side (widths 1280 and 1000, 560, 420, and the light scheme at 560). industry-builds: the five builds of tools/industry-eye/builds.json, their job count, cost and time asserted on screen, after the
  # tests of tools/industry-eye (no other step runs them). Each layout part has 300 s for the whole step and takes under 180 s on the gate PC; industry-time has 240 s:
  # a busy machine must not turn them red.
  # tools/fake-sso/server.test.mjs runs here too: it starts the fake SSO itself, as every step of this group does.
  run_industry_eye() {
    local p
    for p in wide 560 420 light; do
      if ! sel_ok "industry-layout-$p"; then : # not selected: no plugin build
      elif (( ! built )); then skip "industry-layout-$p" "build failed"
      else STEP_LIMIT=300 run_test "industry-layout-$p" bash -c "$(declare -f industry_eye_check); industry_eye_check \"\$1\" \"\$2\" industry-layout-$p" _ "$ROOT" "$LOGS"; fi
    done
    if ! sel_ok industry-builds; then :
    elif (( ! built )); then skip industry-builds "build failed"
    else STEP_LIMIT=180 run_test industry-builds bash -c "$(declare -f industry_eye_check); node --test \"\$1\"/tools/industry-eye/*.test.mjs \"\$1\"/tools/fake-sso/server.test.mjs && industry_eye_check \"\$1\" \"\$2\" industry-builds" _ "$ROOT" "$LOGS"; fi
    # industry-time: how long the Avatar build's first drawing, a change of one setting and Review take; a quiet step (gate-plan.mjs), its limits are times.
    if ! sel_ok industry-time; then :
    elif (( ! built )); then skip industry-time "build failed"
    else STEP_LIMIT=240 run_test industry-time bash -c "$(declare -f industry_eye_check); industry_eye_check \"\$1\" \"\$2\" industry-time" _ "$ROOT" "$LOGS"; fi
  }
  # intel-plugin: the Intel plugin's page (its own built folder, not shipped in the package) in the real host, with the real map plugin. It needs a display but not xdotool.
  run_intel_plugin() {
    if ! sel_ok intel-plugin; then : # not selected: no plugin build
    elif (( ! built )); then skip intel-plugin "build failed"
    elif node plugins/map/scripts/build.mjs >"$LOGS/intel-plugin-build.log" 2>&1 && node plugins/intel/scripts/build.mjs >>"$LOGS/intel-plugin-build.log" 2>&1; then run_test intel-plugin npm --prefix host run test:intel-plugin
    else build_fail intel-plugin plugin "$LOGS/intel-plugin-build.log"; fi
  }

  # assets-hubs: the shipped Assets plugin in the real host against a fake SSO and the fake assets ESI (tools/fake-sso, tools/fake-assets-esi, both on 127.0.0.1, as
  # tools/fake-assets-esi/run-shots.sh starts them) and the hub route of the data API on the mode's own fake server (a DatasetBroker on a clock the run moves). One pilot signs in, Start,
  # Basis > Hub best sell, then the Refresh button of the hub line: the table is fetched, the cell and the hub line follow, a Refresh that stores a table re-prices once, one that gets a
  # 304 or is refused inside the floor re-prices never. Own throwaway profile and cynod data dir under tmp/assets-hubs; a click on the real Refresh button stays a manual check. Needs a display, not xdotool.
  assets_hubs_check() { # assets_hubs_check <root> <logs>
    local root=$1 logs=$2 d=$1/tmp/assets-hubs sp='' ep='' cb sso esi rc i
    rm -rf -- "$d"; mkdir -p "$d/electron" "$d/cynod" || return 1
    node "$root/tools/fake-sso/server.mjs" >"$logs/assets-hubs-sso.log" 2>&1 &
    sso=$!
    node "$root/tools/fake-assets-esi/server.mjs" >"$logs/assets-hubs-esi.log" 2>&1 &
    esi=$!
    for ((i = 0; i < 100; i++)); do
      sp=$(sed -n 's/^[A-Z_]*READY \([0-9][0-9]*\)$/\1/p' "$logs/assets-hubs-sso.log"); ep=$(sed -n 's/^[A-Z_]*READY \([0-9][0-9]*\)$/\1/p' "$logs/assets-hubs-esi.log")
      [ -n "$sp" ] && [ -n "$ep" ] && break
      kill -0 "$sso" 2>/dev/null && kill -0 "$esi" 2>/dev/null || break; sleep 0.1
    done
    if [ -z "$sp" ] || [ -z "$ep" ]; then echo 'TEST_FAIL assets-hubs: the fake SSO or the fake assets ESI did not start within 10 s (tmp/test-logs/assets-hubs-*.log)'; kill "$sso" "$esi" 2>/dev/null; return 1; fi
    cb=$(node "$root/scripts/free-port.cjs") || return 1
    export EVECYNO_TEST_SSO_METADATA_URL=http://127.0.0.1:$sp/.well-known/oauth-authorization-server EVECYNO_TEST_ESI_BASE_URL=http://127.0.0.1:$ep \
      EVECYNO_TEST_SECRETS_FILE=$d/secrets.json EVECYNO_CALLBACK_PORT=$cb EVECYNO_TEST_USER_DATA=$d/electron CYNOD_DATA_DIR=$d/cynod
    npm --prefix "$root/host" run test:assets-hubs; rc=$?
    kill -TERM "$sso" "$esi" 2>/dev/null; wait "$sso" "$esi" 2>/dev/null
    return "$rc"
  }
  run_assets_hubs() {
    if ! sel_ok assets-hubs; then : # not selected (the npm script builds the plugin itself)
    elif (( ! built )); then skip assets-hubs "build failed"
    else run_test assets-hubs bash -c "$(declare -f assets_hubs_check); assets_hubs_check \"\$1\" \"\$2\"" _ "$ROOT" "$LOGS"; fi
  }

  # miningledger-plugin: the Mining Ledger plugin (loaded from its own built folder, not shipped in the package) in the real host against synthetic Gamelogs (a rebuild from lines written before it opens, then two
  # clients at a 4 s cycle for 4 min and the ISK/h the page reports against the value computed from the same units and a served price). Its own fake EVE (two pilots, P01 and P02,
  # with `--logs` and `--control`), as for gamelog; the vault index lists them so that their lines reach the plugin. Needs a display, not xdotool. Own app profile and cynod data dir.
  miningledger_check() { # miningledger_check <root> <logs>
    local root=$1 logs=$2 d=$1/tmp/miningledger fake rc i
    rm -rf -- "$d"; mkdir -p "$d/fake-eve" "$d/evelogs" "$d/electron-mode" "$d/cynod-data" || return 1
    printf '[{"id":90000001,"name":"P01","ownerHash":"test","scopes":[],"addedAt":"2026-01-01T00:00:00Z","refreshedAt":"2026-01-01T00:00:00Z"},{"id":90000002,"name":"P02","ownerHash":"test","scopes":[],"addedAt":"2026-01-01T00:00:01Z","refreshedAt":"2026-01-01T00:00:01Z"}]\n' >"$d/cynod-data/characters.json"
    (cd "$root/tools/fake-eve" && FAKE_EVE_USER_DATA=$d/fake-eve exec "$root/host/node_modules/.bin/electron" . --ozone-platform=x11 \
      --pilots=P01,P02 --logs="$d/evelogs" --interval=317 --control="$d/control") >"$logs/miningledger-plugin-fake-eve.log" 2>&1 &
    fake=$!
    for ((i = 0; i < 60; i++)); do
      [ "$(ls "$d"/evelogs/Gamelogs/*.txt 2>/dev/null | wc -l)" -ge 2 ] && break
      kill -0 "$fake" 2>/dev/null || break
      sleep 1
    done
    if [ "$(ls "$d"/evelogs/Gamelogs/*.txt 2>/dev/null | wc -l)" -lt 2 ]; then
      echo "TEST_FAIL miningledger-plugin: the fake EVE wrote fewer than two Gamelogs ($(kill -0 "$fake" 2>/dev/null && echo 'still running after 60 s' || echo 'exited early'); tmp/test-logs/miningledger-plugin-fake-eve.log)"
      kill -TERM "$fake" 2>/dev/null; wait "$fake" 2>/dev/null; return 1
    fi
    EVECYNO_ML_CONTROL=$d/control EVECYNO_ML_PILOTS=P01,P02 EVE_LOGS_DIR=$d/evelogs CYNOD_DATA_DIR=$d/cynod-data EVECYNO_TEST_USER_DATA=$d/electron-mode npm --prefix "$root/host" run test:miningledger-plugin
    rc=$?
    kill -TERM "$fake" 2>/dev/null; wait "$fake" 2>/dev/null
    return "$rc"
  }
  run_miningledger_plugin() {
    if ! sel_ok miningledger-plugin; then : # not selected: no plugin build
    elif (( ! built )); then skip miningledger-plugin "build failed"
    elif node plugins/miningledger/scripts/build.mjs >"$LOGS/miningledger-plugin-build.log" 2>&1; then STEP_LIMIT=600 run_test miningledger-plugin bash -c "$(declare -f miningledger_check); miningledger_check \"\$1\" \"\$2\"" _ "$ROOT" "$LOGS"
    else build_fail miningledger-plugin plugin "$LOGS/miningledger-plugin-build.log"; fi
  }
  # miningoverlay-plugin: the Mining Overlay plugin (loaded from its own built folder, not shipped in the package) in the real host against synthetic Gamelogs: the empty states, three pilots at a 4 s cycle (Learning, then Mining, one overlay
  # window with three rows), a stall with the extra wait at 0, a full hold, an undock, a hidden overlay that draws nothing, the text size that leaves the overlay at 1, and a storage file with no name. Its own fake EVE (three pilots, P01 to P03,
  # with `--logs` and `--control`), as for miningledger-plugin; the vault index lists them so that their lines reach the plugin. Needs a display, not xdotool. Own app profile and cynod data dir.
  miningoverlay_check() { # miningoverlay_check <root> <logs>
    local root=$1 logs=$2 d=$1/tmp/miningoverlay fake rc i
    rm -rf -- "$d"; mkdir -p "$d/fake-eve" "$d/evelogs" "$d/electron-mode" "$d/cynod-data" || return 1
    printf '[{"id":90000001,"name":"P01","ownerHash":"test","scopes":[],"addedAt":"2026-01-01T00:00:00Z","refreshedAt":"2026-01-01T00:00:00Z"},{"id":90000002,"name":"P02","ownerHash":"test","scopes":[],"addedAt":"2026-01-01T00:00:01Z","refreshedAt":"2026-01-01T00:00:01Z"},{"id":90000003,"name":"P03","ownerHash":"test","scopes":[],"addedAt":"2026-01-01T00:00:02Z","refreshedAt":"2026-01-01T00:00:02Z"}]\n' >"$d/cynod-data/characters.json"
    (cd "$root/tools/fake-eve" && FAKE_EVE_USER_DATA=$d/fake-eve exec "$root/host/node_modules/.bin/electron" . --ozone-platform=x11 \
      --pilots=P01,P02,P03 --logs="$d/evelogs" --interval=317 --control="$d/control") >"$logs/miningoverlay-plugin-fake-eve.log" 2>&1 &
    fake=$!
    for ((i = 0; i < 60; i++)); do
      [ "$(ls "$d"/evelogs/Gamelogs/*.txt 2>/dev/null | wc -l)" -ge 3 ] && break
      kill -0 "$fake" 2>/dev/null || break
      sleep 1
    done
    if [ "$(ls "$d"/evelogs/Gamelogs/*.txt 2>/dev/null | wc -l)" -lt 3 ]; then
      echo "TEST_FAIL miningoverlay-plugin: the fake EVE wrote fewer than three Gamelogs ($(kill -0 "$fake" 2>/dev/null && echo 'still running after 60 s' || echo 'exited early'); tmp/test-logs/miningoverlay-plugin-fake-eve.log)"
      kill -TERM "$fake" 2>/dev/null; wait "$fake" 2>/dev/null; return 1
    fi
    EVECYNO_MO_CONTROL=$d/control EVECYNO_MO_PILOTS=P01,P02,P03 EVE_LOGS_DIR=$d/evelogs CYNOD_DATA_DIR=$d/cynod-data EVECYNO_TEST_USER_DATA=$d/electron-mode npm --prefix "$root/host" run test:miningoverlay-plugin
    rc=$?
    kill -TERM "$fake" 2>/dev/null; wait "$fake" 2>/dev/null
    return "$rc"
  }
  run_miningoverlay_plugin() {
    if ! sel_ok miningoverlay-plugin; then : # not selected: no plugin build
    elif (( ! built )); then skip miningoverlay-plugin "build failed"
    elif node plugins/miningoverlay/scripts/build.mjs >"$LOGS/miningoverlay-plugin-build.log" 2>&1; then STEP_LIMIT=600 run_test miningoverlay-plugin bash -c "$(declare -f miningoverlay_check); miningoverlay_check \"\$1\" \"\$2\"" _ "$ROOT" "$LOGS"
    else build_fail miningoverlay-plugin plugin "$LOGS/miningoverlay-plugin-build.log"; fi
  }
  # abyss-plugin: the Abyss Overlay plugin (loaded from its own built folder, not shipped in the package) in the real host against synthetic Gamelogs from its own fake EVE (one pilot, P01, with `--logs` and `--control`;
  # the vault index lists it so that its lines reach the plugin): the empty state, five same-type lines in one log second (x5), an invented player that adds no row, a new room after 8.5 s of silence and a new type, the same types that stay in the
  # room, the chord (xdotool) and the button that open the next room, a Jump that ends the run, an overlay with no mutation while idle and while hidden, the text size that leaves the overlay at 1, and a storage file with only `settings`.
  # Needs a display and xdotool (the chord). Own app profile and cynod data dir.
  abyss_check() { # abyss_check <root> <logs>
    local root=$1 logs=$2 d=$1/tmp/abyss fake rc i
    rm -rf -- "$d"; mkdir -p "$d/fake-eve" "$d/evelogs" "$d/electron-mode" "$d/cynod-data" || return 1
    printf '[{"id":90000001,"name":"P01","ownerHash":"test","scopes":[],"addedAt":"2026-01-01T00:00:00Z","refreshedAt":"2026-01-01T00:00:00Z"}]\n' >"$d/cynod-data/characters.json"
    (cd "$root/tools/fake-eve" && FAKE_EVE_USER_DATA=$d/fake-eve exec "$root/host/node_modules/.bin/electron" . --ozone-platform=x11 \
      --pilots=P01 --logs="$d/evelogs" --interval=317 --control="$d/control") >"$logs/abyss-plugin-fake-eve.log" 2>&1 &
    fake=$!
    for ((i = 0; i < 60; i++)); do
      [ "$(ls "$d"/evelogs/Gamelogs/*.txt 2>/dev/null | wc -l)" -ge 1 ] && break
      kill -0 "$fake" 2>/dev/null || break
      sleep 1
    done
    if [ "$(ls "$d"/evelogs/Gamelogs/*.txt 2>/dev/null | wc -l)" -lt 1 ]; then
      echo "TEST_FAIL abyss-plugin: the fake EVE wrote no Gamelog ($(kill -0 "$fake" 2>/dev/null && echo 'still running after 60 s' || echo 'exited early'); tmp/test-logs/abyss-plugin-fake-eve.log)"
      kill -TERM "$fake" 2>/dev/null; wait "$fake" 2>/dev/null; return 1
    fi
    EVECYNO_AB_CONTROL=$d/control EVECYNO_AB_PILOTS=P01 EVE_LOGS_DIR=$d/evelogs CYNOD_DATA_DIR=$d/cynod-data EVECYNO_TEST_USER_DATA=$d/electron-mode npm --prefix "$root/host" run test:abyss-plugin
    rc=$?
    kill -TERM "$fake" 2>/dev/null; wait "$fake" 2>/dev/null
    return "$rc"
  }
  run_abyss_plugin() {
    if ! sel_ok abyss-plugin; then : # not selected: no plugin build
    elif (( ! built )); then skip abyss-plugin "build failed"
    elif node plugins/abyss/scripts/build.mjs >"$LOGS/abyss-plugin-build.log" 2>&1; then STEP_LIMIT=600 run_test abyss-plugin bash -c "$(declare -f abyss_check); abyss_check \"\$1\" \"\$2\"" _ "$ROOT" "$LOGS"
    else build_fail abyss-plugin plugin "$LOGS/abyss-plugin-build.log"; fi
  }
  # budget: the Linux budget with process per site on, on the real desktop only: never under scripts/headless.sh (an Xvfb
  # display is not a real desktop, and its numbers would mean nothing). Its own fake EVE with ten pilots (P01..P10, own profile,
  # the Steam class) and `multiclient-demo --hidden` (no window shown, as in tray mode; one overlay, one live slot and one chord per
  # client), measured by tools/measure/budget.sh <MAIN_PID> as docs/platform-notes.md ("Reproducing the measurement") does: PSS at
  # baseline <= 220 MB, PSS 20 s after ready <= 350 MB, CPU <= 35 % of one core over 30 s. Needs exactly 10 overlays and 10 slots, so it
  # skips while another EVE client is open (the demo would take it in). The fake and the demo are jobs of the step: its kill_group ends them.
  budget_check() { # budget_check <root> <logs> [badges|miningoverlay|wasm]
    local solved root=$1 logs=$2 variant=${3:-chip} d=$1/tmp/budget before id ids='' pid='' ready i rc vol='' n want='overlays=10 slots=10' env_demo=() profile='' demo=multiclient-demo
    [ "$variant" = badges ] && { d=$1/tmp/budget-badges; want='overlays=20 slots=10'; profile=badges; }
    [ "$variant" = miningoverlay ] && { d=$1/tmp/budget-mining-overlay; want='overlays=1 rows=10'; demo=miningoverlay-demo; profile=miningoverlay; }
    [ "$variant" = wasm ] && { d=$1/tmp/budget-wasm; want='worker=1 info=1 evaluates=15'; demo=budget-wasm; profile=wasm; } # no fake EVE, no xdotool, no volleys: one plugin and the WASM engine in its Worker
    rm -rf -- "$d"; mkdir -p "$d/fake-eve" "$d/evelogs" || return 1
    if [ "$variant" != wasm ]; then
      before=$(xdotool search --name '^EVE - ' 2>/dev/null | sort)
      (cd "$root/tools/fake-eve" && FAKE_EVE_USER_DATA=$d/fake-eve exec "$root/host/node_modules/.bin/electron" . --ozone-platform=x11 \
        --pilots=P01,P02,P03,P04,P05,P06,P07,P08,P09,P10 --logs="$d/evelogs" --interval=317 --control="$d/control") >"$logs/budget-fake-eve.log" 2>&1 &
      for ((i = 0; i < 60; i++)); do
        [ "$(comm -13 <(printf '%s\n' "$before") <(xdotool search --name '^EVE - ' 2>/dev/null | sort) | wc -l)" -ge 10 ] && break; sleep 1
      done
      for id in $(comm -13 <(printf '%s\n' "$before") <(xdotool search --name '^EVE - ' 2>/dev/null | sort)); do
        xdotool set_window --class steam_app_8500 --classname steam_app_8500 "$id"; ids="$ids $id"
      done
      [ "$(wc -w <<<"$ids")" = 10 ] || { echo "TEST_FAIL budget: $(wc -w <<<"$ids") fake EVE windows instead of 10"; return 1; }
    fi
    # badges: the built plugin with the Badges look and ten miners (a mining line per client every few seconds, so each has a status and a badge overlay open); the Chip variant is the fixture, as before
    # miningoverlay: the built Mining Overlay and the same ten miners (a vault index of ten characters, so that their lines reach the plugin); its DEMO_READY says one overlay window with a row per client
    if [ "$variant" = wasm ]; then # the wasm profile (budget.sh): the demo builds nothing, it needs dogma-wasm-build's output and the test cynod binary
      mkdir -p "$d/electron-demo" "$d/cynod-data" && env_demo=(EVECYNO_TEST_USER_DATA="$d/electron-demo" EVECYNO_TEST_SECRETS_FILE="$d/demo-secrets.json" CYNOD_DATA_DIR="$d/cynod-data")
    elif [ "$variant" = badges ] || [ "$variant" = miningoverlay ]; then
      if [ "$variant" = badges ]; then
        mkdir -p "$d/electron-demo" && env_demo=(EVECYNO_DEMO_PLUGIN=multiclient EVECYNO_BUDGET_BADGES=1 EVE_LOGS_DIR="$d/evelogs" EVECYNO_TEST_USER_DATA="$d/electron-demo" EVECYNO_TEST_SECRETS_FILE="$d/demo-secrets.json")
      else
        mkdir -p "$d/electron-demo" "$d/cynod-data" && env_demo=(EVE_LOGS_DIR="$d/evelogs" CYNOD_DATA_DIR="$d/cynod-data" EVECYNO_TEST_USER_DATA="$d/electron-demo" EVECYNO_TEST_SECRETS_FILE="$d/demo-secrets.json")
        { printf '['; for n in 1 2 3 4 5 6 7 8 9 10; do
            printf '%s{"id":%d,"name":"P%02d","ownerHash":"test","scopes":[],"addedAt":"2026-01-01T00:00:%02dZ","refreshedAt":"2026-01-01T00:00:%02dZ"}' "$([ "$n" = 1 ] || echo ,)" $((90000000 + n)) "$n" "$n" "$n"
          done; printf ']\n'; } >"$d/cynod-data/characters.json"
      fi
      (while :; do
        for n in 01 02 03 04 05 06 07 08 09 10; do
          printf '%s\n' "log P$n (mining) You mined <b>63</b> units of <b>Veldspar</b>" >"$d/control.tmp" && mv "$d/control.tmp" "$d/control"
          i=0; while [ -e "$d/control" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done # the fake renames the file away when it reads it
        done
        sleep 1
      done) &
      vol=$!
    fi
    env "${env_demo[@]}" npm --prefix "$root/host" run "test:$demo" -- --hidden >"$d/demo.log" 2>&1 &
    for ((i = 0; i < 1800 && ${#pid} == 0; i++)); do pid=$(sed -n 's/^MAIN_PID \([0-9][0-9]*\)$/\1/p' "$d/demo.log" | head -n1); [ -n "$pid" ] || sleep 0.1; done
    [ -n "$pid" ] || { echo 'TEST_FAIL budget: the demo printed no MAIN_PID within 180 s'; tail -n 5 "$d/demo.log"; return 1; }
    "$root/tools/measure/budget.sh" "$pid" ${profile:-}; rc=$?
    ready=$(grep -m1 '^DEMO_READY ' "$d/demo.log")
    echo "$ready"
    [ -z "$vol" ] || kill -TERM "$vol" 2>/dev/null
    [[ $ready == "DEMO_READY $want "* ]] || { echo "TEST_FAIL budget-$variant: not $want (${ready:-no DEMO_READY}): the numbers do not count"; return 1; }
    if [ "$variant" = wasm ]; then
      solved=$(grep -m1 '^DEMO_SOLVE_DONE ' "$d/demo.log"); echo "$solved"
      [[ $solved == 'DEMO_SOLVE_DONE worker=1 solves=12 '* ]] || { echo "TEST_FAIL budget-wasm: not 'worker=1 solves=12' (${solved:-no DEMO_SOLVE_DONE}): the numbers do not count"; return 1; }
      # budget.sh returns about 50 s after DEMO_SOLVE_DONE, the hold ends at 75 s: wait for the demo's own verdicts (12 s of slack on the 120 s wait, the step limit is 300 s)
      for ((i = 0; i < 1200; i++)); do grep -qE '^TEST_(PASS|FAIL)' "$d/demo.log" && break; kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done
      grep -E '^(PASS|FAIL) BW-' "$d/demo.log"
      { grep -q '^TEST_PASS' "$d/demo.log" && ! grep -q '^FAIL ' "$d/demo.log"; } || { echo "TEST_FAIL budget-wasm: the demo's verdicts: $(grep -m1 -E '^(FAIL |TEST_FAIL)' "$d/demo.log" | cut -c1-160 || echo 'no TEST_PASS within 120 s')"; return 1; }
    fi
    [ "$rc" = 0 ] || echo "TEST_FAIL budget-$variant: budget.sh exit $rc ($([ "$rc" = 1 ] && echo 'over budget' || echo 'could not measure'))"
    return "$rc"
  }

  # budget-wasm (the eleventh perf step): the dogma WASM engine in its Worker (--test=budget-wasm: one plugin, evaluate then solve calls, then a hold), measured by budget.sh's `wasm` profile: no fake EVE, no xdotool, no volleys.
  # start_mb as in `budget`; the second sample is taken 20 s after DEMO_SOLVE_DONE (the post-solve plateau, Worker alive). The limits are set (budget.sh: 322/600 MB, NVIDIA 365/643, CPU 35 %), so the step is a real perf step, and the demo's own verdicts (PASS|FAIL BW-*, TEST_PASS) reach the step verdict; it needs DEMO_READY worker=1 info=1 evaluates=15 and
  # DEMO_SOLVE_DONE worker=1 solves=12. Real desktop only, like `budget`; the build of packages/dogma-wasm runs first. EVECYNO_BUDGET_WASM_HOLD_S (default 75) must outlast 20 s + the 30 s window.
  run_budget_wasm() {
    if ! sel_ok budget-wasm; then :
    elif (( owned_display )) || [ -n "${EVECYNO_HEADLESS:-}" ]; then skip budget-wasm "the real desktop only (never under scripts/headless.sh)"
    elif (( ! built )); then skip budget-wasm "build failed"
    elif ! node packages/dogma-wasm/scripts/build.mjs >"$LOGS/budget-wasm-build.log" 2>&1; then build_fail budget-wasm dogma-wasm "$LOGS/budget-wasm-build.log"
    else
      run_lim 300 budget-wasm bash -c "$(declare -f budget_check); budget_check \"\$1\" \"\$2\" wasm" _ "$ROOT" "$LOGS"
      grep -E '^(BUDGET|DEMO_READY|DEMO_SOLVE_DONE|PASS|FAIL) ' "$LOGS/budget-wasm.log" | sed 's/^/  info budget-wasm: /'
    fi
  }
  # budget-abyss(the twelfth perf step; budget.sh's `abyss` profile enforces 261/256 (NVIDIA 353/340), CPU 35: its exit 1 over budget or 2 cannot measure fails the step): the built Abyss Overlay with three fake clients, each writing the room-1 pattern of the
  # fixture (96 x5 and 104 x1 every 2 s, 108 x2 and 15 x1 every 5 s: the names are the first room of host/src/testmode-abyss.ts). Its own fake EVE (three pilots, P01 to P03, no xdotool) and a vault index of three characters. The demo (--test=abyss-demo)
  # prints DEMO_BASELINE after the plugin and its overlay are loaded, then DEMO_READY overlays=1 clients=3 rows=<n>, n >= 1 (measured). Real desktop only, like `budget`.
  budget_abyss_check() { # budget_abyss_check <root> <logs>
    local root=$1 logs=$2 d=$1/tmp/budget-abyss pid='' ready i rc vol='' fake n c
    rm -rf -- "$d"; mkdir -p "$d/fake-eve" "$d/evelogs" "$d/electron-demo" "$d/cynod-data" || return 1
    printf '[{"id":90000001,"name":"P01","ownerHash":"test","scopes":[],"addedAt":"2026-01-01T00:00:00Z","refreshedAt":"2026-01-01T00:00:00Z"},{"id":90000002,"name":"P02","ownerHash":"test","scopes":[],"addedAt":"2026-01-01T00:00:01Z","refreshedAt":"2026-01-01T00:00:01Z"},{"id":90000003,"name":"P03","ownerHash":"test","scopes":[],"addedAt":"2026-01-01T00:00:02Z","refreshedAt":"2026-01-01T00:00:02Z"}]\n' >"$d/cynod-data/characters.json"
    (cd "$root/tools/fake-eve" && FAKE_EVE_USER_DATA=$d/fake-eve exec "$root/host/node_modules/.bin/electron" . --ozone-platform=x11 \
      --pilots=P01,P02,P03 --logs="$d/evelogs" --interval=317 --control="$d/control") >"$logs/budget-abyss-fake-eve.log" 2>&1 &
    fake=$!
    for ((i = 0; i < 60; i++)); do
      [ "$(ls "$d"/evelogs/Gamelogs/*.txt 2>/dev/null | wc -l)" -ge 3 ] && break
      kill -0 "$fake" 2>/dev/null || break
      sleep 1
    done
    [ "$(ls "$d"/evelogs/Gamelogs/*.txt 2>/dev/null | wc -l)" -ge 3 ] || { echo "TEST_FAIL budget-abyss: the fake EVE wrote fewer than three Gamelogs"; kill -TERM "$fake" 2>/dev/null; wait "$fake" 2>/dev/null; return 1; }
    # the volleys: every 2 s each client writes 96 x5 and 104 x1 in one control write (one log second), every 5 s 108 x2 and 15 x1 (the fixture's room 1; a hit line is `(combat) <hp> from <NPC> - Hits`)
    (n=0; while :; do
      for c in 01 02 03; do
        { for i in 1 2 3 4 5; do printf 'log P%s (combat) 60 from Sparkneedle Tessella - Hits\n' "$c"; done
          printf 'log P%s (combat) 40 from Strikeneedle Tessella - Hits\n' "$c"
          if [ $((n % 5)) = 0 ]; then printf 'log P%s (combat) 90 from Striking Leshak - Hits\nlog P%s (combat) 90 from Striking Leshak - Hits\nlog P%s (combat) 70 from Blinding Leshak - Hits\n' "$c" "$c" "$c"; fi; } >"$d/control.tmp" && mv "$d/control.tmp" "$d/control"
        i=0; while [ -e "$d/control" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done # the fake renames the file away when it reads it
      done
      n=$((n + 1)); sleep 1.5
    done) &
    vol=$!
    EVE_LOGS_DIR="$d/evelogs" CYNOD_DATA_DIR="$d/cynod-data" EVECYNO_TEST_USER_DATA="$d/electron-demo" npm --prefix "$root/host" run test:abyss-demo -- --hidden >"$d/demo.log" 2>&1 &
    for ((i = 0; i < 1800 && ${#pid} == 0; i++)); do pid=$(sed -n 's/^MAIN_PID \([0-9][0-9]*\)$/\1/p' "$d/demo.log" | head -n1); [ -n "$pid" ] || sleep 0.1; done
    [ -n "$pid" ] || { echo 'TEST_FAIL budget-abyss: the demo printed no MAIN_PID within 180 s'; tail -n 5 "$d/demo.log"; kill -TERM "$vol" "$fake" 2>/dev/null; return 1; }
    "$root/tools/measure/budget.sh" "$pid" abyss; rc=$?
    ready=$(grep -m1 '^DEMO_READY ' "$d/demo.log")
    echo "$ready"
    kill -TERM "$vol" "$fake" 2>/dev/null; kill -TERM "$pid" 2>/dev/null
    [[ $ready == 'DEMO_READY overlays=1 clients=3 rows='[1-9]* ]] || { echo "TEST_FAIL budget-abyss: not 'overlays=1 clients=3 rows>=1' (${ready:-no DEMO_READY}): the numbers do not count"; return 1; }
    [ "$rc" = 0 ] || echo "TEST_FAIL budget-abyss: budget.sh exit $rc ($([ "$rc" = 1 ] && echo 'over budget' || echo 'could not measure'))"
    return "$rc"
  }
  run_budget_abyss() {
    if ! sel_ok budget-abyss; then :
    elif (( owned_display )) || [ -n "${EVECYNO_HEADLESS:-}" ]; then skip budget-abyss "the real desktop only (never under scripts/headless.sh)"
    elif (( ! built )); then skip budget-abyss "build failed"
    elif [ -n "$({ xdotool search --class '^(steam_app_8500|exefile\.exe)$'; xdotool search --classname '^(steam_app_8500|exefile\.exe)$'; } 2>/dev/null)" ]; then
      skip budget-abyss "an EVE client is open: the budget measures three fake clients only (close EVE, run the step again)"
    elif ! node plugins/abyss/scripts/build.mjs >"$LOGS/budget-abyss-build.log" 2>&1; then build_fail budget-abyss plugin "$LOGS/budget-abyss-build.log"
    else
      run_lim 480 budget-abyss bash -c "$(declare -f budget_abyss_check); budget_abyss_check \"\$1\" \"\$2\"" _ "$ROOT" "$LOGS"
      grep -E '^(BUDGET|DEMO_READY) ' "$LOGS/budget-abyss.log" | sed 's/^/  info budget-abyss: /'
    fi
  }
  # budget-industry(the thirteenth perf step; budget.sh's `industry` profile is UNMEASURED, the wasm limits as placeholders until measured with --perf): the built Industry plugin in a hidden
  # host window with no fake Assets (--test=budget-industry; host/src/testmode-budgetindustry.ts). The demo prints DEMO_BASELINE once the plugin is up, then DEMO_READY page=1 shell=<n>, n >= 1. Real desktop only, like `budget`.
  budget_industry_check() { # budget_industry_check <root> <logs>
    local root=$1 d=$1/tmp/budget-industry pid='' ready i rc
    rm -rf -- "$d"; mkdir -p "$d/electron-demo" "$d/cynod-data" || return 1
    CYNOD_DATA_DIR="$d/cynod-data" EVECYNO_TEST_USER_DATA="$d/electron-demo" npm --prefix "$root/host" run test:budget-industry -- --hidden >"$d/demo.log" 2>&1 &
    for ((i = 0; i < 1800 && ${#pid} == 0; i++)); do pid=$(sed -n 's/^MAIN_PID \([0-9][0-9]*\)$/\1/p' "$d/demo.log" | head -n1); [ -n "$pid" ] || sleep 0.1; done
    [ -n "$pid" ] || { echo 'TEST_FAIL budget-industry: the demo printed no MAIN_PID within 180 s'; tail -n 5 "$d/demo.log"; return 1; }
    "$root/tools/measure/budget.sh" "$pid" industry; rc=$?
    ready=$(grep -m1 '^DEMO_READY ' "$d/demo.log")
    echo "$ready"
    kill -TERM "$pid" 2>/dev/null
    [[ $ready == 'DEMO_READY page=1 shell='[1-9]* ]] || { echo "TEST_FAIL budget-industry: not 'page=1 shell>=1' (${ready:-no DEMO_READY}): the numbers do not count"; return 1; }
    [ "$rc" = 0 ] || echo "TEST_FAIL budget-industry: budget.sh exit $rc ($([ "$rc" = 1 ] && echo 'over budget' || echo 'could not measure'))"
    return "$rc"
  }
  run_budget_industry() {
    if ! sel_ok budget-industry; then :
    elif (( owned_display )) || [ -n "${EVECYNO_HEADLESS:-}" ]; then skip budget-industry "the real desktop only (never under scripts/headless.sh)"
    elif (( ! built )); then skip budget-industry "build failed"
    elif [ -n "$({ xdotool search --class '^(steam_app_8500|exefile\.exe)$'; xdotool search --classname '^(steam_app_8500|exefile\.exe)$'; } 2>/dev/null)" ]; then
      skip budget-industry "an EVE client is open (close EVE, run the step again)"
    elif ! node plugins/industry/scripts/build.mjs >"$LOGS/budget-industry-build.log" 2>&1; then build_fail budget-industry plugin "$LOGS/budget-industry-build.log"
    else
      run_lim 300 budget-industry bash -c "$(declare -f budget_industry_check); budget_industry_check \"\$1\" \"\$2\"" _ "$ROOT" "$LOGS"
      grep -E '^(BUDGET|DEMO_READY) ' "$LOGS/budget-industry.log" | sed 's/^/  info budget-industry: /'
    fi
  }
  # wasm-csp: the `wasm: true` CSP token in the real host: two fixture plugins in one host, the page, Workers and overlay, the granted origin, the client and a live flip (host/src/testmode-wasmcsp.ts).
  # Needs a display, not xdotool or the fake EVE; reads packages/dogma-wasm/build/dist (dogma-wasm-build) and the test cynod binary.
  run_wasm_csp() {
    if ! sel_ok wasm-csp; then : # not selected
    elif (( ! built )); then skip wasm-csp "build failed"
    elif [ ! -f packages/dogma-wasm/build/dist/dogma.wasm ]; then skip wasm-csp "packages/dogma-wasm/build/dist is missing (dogma-wasm-build failed or did not run)"
    else run_test wasm-csp npm --prefix host run test:wasm-csp; fi
  }
  # type-icons: images.typeIcon in the real host for a plugin with no network grant, through a loopback image fake: a data:
  # URL that decodes under the plugin CSP, one request per id, none with Item images off, and no request of the plugin session outside its own origin (host/src/testmode-type-icons.ts).
  # Needs a display, not xdotool or the fake EVE.
  run_type_icons() {
    if ! sel_ok type-icons; then : # not selected
    elif (( ! built )); then skip type-icons "build failed"
    else run_test type-icons npm --prefix host run test:type-icons; fi
  }
  if [ -z "${DISPLAY:-}" ]; then
    PERF_WHY="no DISPLAY (no desktop session)"; skip_now gui "no DISPLAY (no desktop session)"
  else
    if ! command -v xdotool >/dev/null; then
      skip fake-eve "xdotool not installed"; skip sandbox "xdotool not installed"
      skip egress "xdotool not installed"; skip logs "xdotool not installed"; skip api-surface "xdotool not installed"; skip services "xdotool not installed"; skip clipboard "xdotool not installed"; skip overlay-rect "xdotool not installed"
      skip multiclient "xdotool not installed"; skip badges-probe "xdotool not installed"; skip multiclient-plugin "xdotool not installed"; skip multiclient-e2e10 "xdotool not installed"; skip process-model "xdotool not installed"; skip budget "xdotool not installed"; skip budget-badges "xdotool not installed"; skip budget-mining-overlay "xdotool not installed"
      # stack-margin needs a display but not xdotool: it still runs here.
      ensure_build
      if (( built )); then run_test stack-margin npm --prefix host run test:stack-margin; else skip stack-margin "build failed"; fi
      run_gamelog # needs a display but not xdotool
      run_map_plugin
      run_aichat_plugin
      run_industry_ai
      run_industry_eye
      run_intel_plugin
      run_assets_hubs
      run_miningledger_plugin
      run_miningoverlay_plugin
      skip abyss-plugin "xdotool not installed"
      run_wasm_csp
      run_type_icons
      run_budget_wasm
      run_budget_abyss
      run_budget_industry
    elif ! sel_ok fake-eve; then # --changed selected nothing that needs the fake EVE: only the steps with their own display handling run
      for _s in sandbox egress logs api-surface services clipboard multiclient multiclient-plugin overlay-rect process-model stack-margin multiclient-e2e10 budget budget-badges budget-mining-overlay badges-probe; do sel_ok "$_s"; done # the SKIP line of each (the selftest keeps the rules from selecting one of them without fake-eve)
      ensure_build
      run_gamelog
      run_map_plugin
      run_aichat_plugin
      run_industry_ai
      run_industry_eye
      run_intel_plugin
      run_assets_hubs
      run_miningledger_plugin
      run_miningoverlay_plugin
      run_abyss_plugin
      run_wasm_csp
      run_type_icons
      run_budget_wasm
      run_budget_abyss
      run_budget_industry
    else
      gui_ran=1  # the fake EVE runs, so the GUI steps do (a no-DISPLAY or no-xdotool run only skips them): only then may a green full run record the last-green stamp
      rm -rf "$EVELOGS"; mkdir -p "$EVELOGS"
      MCP_CONTROL=$ROOT/tmp/mcp-control; rm -f -- "$MCP_CONTROL" "$MCP_CONTROL.tmp" # the multiclient-plugin step's `log <pilot> <body>` commands
      ensure_build
      # Readiness counts only windows that appeared after this start, never ones that were already on the desktop.
      before=$(xdotool search --name '^EVE - ' 2>/dev/null | sort)
      # Electron comes from host/node_modules (tools/fake-eve has no install of its own).
      (cd tools/fake-eve && exec setsid "$ROOT/host/node_modules/.bin/electron" . --ozone-platform=x11 --pilots='Pilot One,Ąśka Test' \
        --logs="$EVELOGS" --interval=317 --control="$MCP_CONTROL") >"$LOGS/fake-eve.log" 2>&1 &
      FAKE_PID=$!
      ok=0
      for _ in $(seq 1 60); do
        kill -0 "$FAKE_PID" 2>/dev/null || break # fake EVE died: stop waiting
        new=$(comm -13 <(printf '%s\n' "$before") <(xdotool search --name '^EVE - ' 2>/dev/null | sort) | wc -l)
        (( new >= 2 )) && { ok=1; break; }
        sleep 1
      done
      if (( ok )); then
        set_fake_eve_class "$before"
      fi
      if (( ! ok )); then
        fail fake-eve "fewer than two new 'EVE - ' windows (fake EVE $(kill -0 "$FAKE_PID" 2>/dev/null && echo 'still running after 60 s' || echo 'exited early')); see tmp/test-logs/fake-eve.log"
        stop_fake
      else
        pass fake-eve
        if (( built )); then
          run_test sandbox npm --prefix host run test:sandbox
          run_test egress npm --prefix host run test:egress
          # Gamelog lines reach a plugin only for vault characters, so the logs step runs with its own data dir whose vault index
          # lists the fake pilots (ids 90000001+, no tokens: the step reads lines, it never calls ESI).
          LOGS_DATA=$ROOT/tmp/cynod-data-logs
          rm -rf -- "$LOGS_DATA" && mkdir -p "$LOGS_DATA"
          printf '[{"id":90000001,"name":"Pilot One","ownerHash":"test","scopes":[],"addedAt":"2026-01-01T00:00:00Z","refreshedAt":"2026-01-01T00:00:00Z"},{"id":90000002,"name":"Test Two","ownerHash":"test","scopes":[],"addedAt":"2026-01-01T00:00:01Z","refreshedAt":"2026-01-01T00:00:01Z"}]\n' >"$LOGS_DATA/characters.json"
          CYNOD_DATA_DIR=$LOGS_DATA EVE_LOGS_DIR=$EVELOGS run_test logs npm --prefix host run test:logs
          run_test api-surface npm --prefix host run test:api-surface
          run_test services npm --prefix host run test:services
          if [ "${EVECYNO_SKIP_CLIPBOARD_GUI:-}" = 1 ]; then skip clipboard "EVECYNO_SKIP_CLIPBOARD_GUI=1"; else
            run_test clipboard npm --prefix host run test:clipboard # touches the desktop's clipboard (saves and restores its text)
          fi
          run_test multiclient npm --prefix host run test:multiclient
          # badges-probe: click-through, stacking and the 64-overlay count of the Badges look's second overlay, with real X input and xwininfo (X11 only).
          # It runs only on the runner's own Xvfb (--headless, also with --gui): on a real desktop BP-stacking fails with "the X server refused the connection" (2026-11-04).
          if ! sel_ok badges-probe; then :
          elif (( owned_display )); then run_test badges-probe npm --prefix host run test:badges-probe
          else skip badges-probe "needs scripts/headless.sh (the probe's X access is refused on a real desktop)"; fi
          # multiclient-plugin: the bundled multiclient plugin's overlay page (page bus, slot, band, click/minimize/skip, drag, wheel, zoom and its refusal,
          # unavailable, rebind) against the same fake clients. It loads the plugin build (plugins/multiclient/dist), so the build runs first.
          # The status checks write game lines through the fake EVE's control file into EVELOGS, which cynod tails (EVE_LOGS_DIR); the MCP-live-* checks (synthetic Gamelogs with 3 to 4 s mining cycles) wait seconds each.
          if node plugins/multiclient/scripts/build.mjs >"$LOGS/multiclient-plugin-build.log" 2>&1; then
            STEP_LIMIT=900 EVECYNO_MCP_CONTROL=$MCP_CONTROL EVE_LOGS_DIR=$EVELOGS run_test multiclient-plugin npm --prefix host run test:multiclient-plugin
          else build_fail multiclient-plugin plugin "$LOGS/multiclient-plugin-build.log"; fi
          run_test overlay-rect npm --prefix host run test:overlay-rect
          # process-model: process per site in every build: two plugins (fixtures ui and ui2, and two ids of one registrable
          # domain) never share a renderer, the multiclient fixture's main view and its two overlays share one, and no host page (main
          # window, toast) or thumbnail view shares one with a plugin page; every PID from Chromium's process list. A slot per overlay over the fake clients.
          run_test process-model npm --prefix host run test:process-model
          # stack-margin: the at-cap manifest shapes leave at least half the stack in the main thread and in a Worker with the validator's options.
          run_test stack-margin npm --prefix host run test:stack-margin
        else
          skip sandbox "build failed"; skip egress "build failed"; skip logs "build failed"; skip api-surface "build failed"; skip services "build failed"; skip clipboard "build failed"; skip multiclient "build failed"; skip badges-probe "build failed"; skip multiclient-plugin "build failed"; skip overlay-rect "build failed"; skip process-model "build failed"; skip stack-margin "build failed"
        fi
      fi
      stop_fake; unset FAKE_EVE_IDS

      run_gamelog
      run_map_plugin
      run_aichat_plugin
      run_industry_ai
      run_industry_eye
      run_intel_plugin
      run_assets_hubs
      run_miningledger_plugin
      run_miningoverlay_plugin
      run_abyss_plugin
      run_wasm_csp
      run_type_icons
      run_budget_wasm
      run_budget_abyss
      run_budget_industry

      # multiclient-e2e10: ten fake clients (P01..P10, own profile, the Steam class) with a control file (`restart <pilot>`: the fake EVE closes that window and opens
      # a new one with the same title). 1) `--test=multiclient-plugin` with EVECYNO_MCP_CLIENTS=10: the MC10-* checks against the real plugin (ten overlays and slots, a cycle through
      # all ten, one chord per client, a restarted client, a character switch, perActive layouts, export and import, no pilot name in the output). 2) `multiclient-demo --hidden`
      # with EVECYNO_DEMO_PLUGIN=multiclient: its DEMO_READY line must say 10 overlays, 10 slots and 0 chords (a first start registers nothing). Each leg has its own app profile.
      # Time limit 800 s: the mode's own timeout is 480 s, plus up to 60 s to start the fake, up to 180 s for the demo's DEMO_READY, and the kills. Runs under scripts/headless.sh too; on a real desktop it skips while another EVE client is open (the checks need exactly ten). The fake is killed by its PID.
      e2e10_check() { # e2e10_check <root> <logs>
        local root=$1 logs=$2 d=$1/tmp/e2e10 before id ids='' i rc fake demo='' ready mp scan
        rm -rf -- "$d"; mkdir -p "$d/fake-eve" "$d/evelogs" "$d/electron-mode" "$d/electron-demo" || return 1
        before=$(xdotool search --name '^EVE - ' 2>/dev/null | sort)
        (cd "$root/tools/fake-eve" && FAKE_EVE_USER_DATA=$d/fake-eve exec "$root/host/node_modules/.bin/electron" . --ozone-platform=x11 \
          --pilots=P01,P02,P03,P04,P05,P06,P07,P08,P09,P10 --logs="$d/evelogs" --interval=317 --control="$d/control") >"$logs/multiclient-e2e10-fake-eve.log" 2>&1 &
        fake=$!
        for ((i = 0; i < 60; i++)); do
          [ "$(comm -13 <(printf '%s\n' "$before") <(xdotool search --name '^EVE - ' 2>/dev/null | sort) | wc -l)" -ge 10 ] && break; sleep 1
        done
        for id in $(comm -13 <(printf '%s\n' "$before") <(xdotool search --name '^EVE - ' 2>/dev/null | sort)); do
          xdotool set_window --class steam_app_8500 --classname steam_app_8500 "$id"; ids="$ids $id"
        done
        if [ "$(wc -w <<<"$ids")" != 10 ]; then echo "TEST_FAIL multiclient-e2e10: $(wc -w <<<"$ids") fake EVE windows instead of 10"; kill -TERM "$fake" 2>/dev/null; wait "$fake" 2>/dev/null; return 1; fi
        FAKE_EVE_IDS=${ids# } EVECYNO_MCP_CLIENTS=10 EVECYNO_MCP_CONTROL=$d/control EVE_LOGS_DIR=$d/evelogs EVECYNO_TEST_USER_DATA=$d/electron-mode npm --prefix "$root/host" run test:multiclient-plugin
        rc=$?
        if [ "$rc" = 0 ]; then
          # The demo leg: the same ten clients, the built plugin instead of the fixture.
          EVECYNO_DEMO_PLUGIN=multiclient EVECYNO_TEST_USER_DATA=$d/electron-demo EVECYNO_TEST_SECRETS_FILE=$d/demo-secrets.json npm --prefix "$root/host" run test:multiclient-demo -- --hidden >"$d/demo.log" 2>&1 &
          demo=$!
          for ((i = 0; i < 900; i++)); do grep -qE '^(DEMO_READY|TEST_FAIL) ' "$d/demo.log" && break; kill -0 "$demo" 2>/dev/null || break; sleep 0.2; done
          ready=$(grep -m1 '^DEMO_READY ' "$d/demo.log")
          echo "$ready"
          mp=$(sed -n 's/^MAIN_PID \([0-9][0-9]*\)$/\1/p' "$d/demo.log" | head -n1)
          [ -n "$mp" ] && kill -TERM "$mp" 2>/dev/null
          for ((i = 0; i < 50; i++)); do kill -0 "$demo" 2>/dev/null || break; sleep 0.2; done
          kill -TERM "$demo" 2>/dev/null; wait "$demo" 2>/dev/null
          [[ $ready =~ ^DEMO_READY\ overlays=(10|20)\ slots=10\ hotkeys=0$ ]] || { echo "TEST_FAIL multiclient-e2e10: the plugin demo said '${ready:-no DEMO_READY}', want overlays=10 (the thumbnails; 20 once their click-through frame layers exist) slots=10 hotkeys=0"; rc=1; }
        fi
        kill -TERM "$fake" 2>/dev/null; wait "$fake" 2>/dev/null
        # MC10-no-names scans the mode's own output; this scans the whole step log and the demo's for every name the leg used (P01..P10 and the character of the switch check).
        # Only the verdict is printed, never a name.
        scan=("$logs/multiclient-e2e10.log"); [ -e "$d/demo.log" ] && scan+=("$d/demo.log") # the demo leg did not run when the mode failed: only the step log is scanned then
        grep -qF -e P01 -e P02 -e P03 -e P04 -e P05 -e P06 -e P07 -e P08 -e P09 -e P10 -e P11 "${scan[@]}" 2>/dev/null
        case $? in # 0: a name was found, 1: none, 2 (a log missing or unreadable): the scan did not happen, which fails the step too
          0) echo "TEST_FAIL multiclient-e2e10: a fake pilot name is in the step log or the demo log"; rc=1 ;;
          1) ;;
          *) echo "TEST_FAIL multiclient-e2e10: the name scan could not read the step log or the demo log"; rc=1 ;;
        esac
        return "$rc"
      }
      if ! sel_ok multiclient-e2e10; then :
      elif (( ! built )); then skip multiclient-e2e10 "build failed"
      elif [ -z "${EVECYNO_HEADLESS:-}" ] && [ -n "$({ xdotool search --class '^(steam_app_8500|exefile\.exe)$'; xdotool search --classname '^(steam_app_8500|exefile\.exe)$'; } 2>/dev/null)" ]; then
        skip multiclient-e2e10 "an EVE client is open: the checks need exactly ten fake clients (close EVE, run the step again)"
      elif ! node plugins/multiclient/scripts/build.mjs >"$LOGS/multiclient-e2e10-build.log" 2>&1; then build_fail multiclient-e2e10 plugin "$LOGS/multiclient-e2e10-build.log"
      else
        run_lim 800 multiclient-e2e10 bash -c "$(declare -f e2e10_check); e2e10_check \"\$1\" \"\$2\"" _ "$ROOT" "$LOGS"
        grep -E '^(INFO MC10|INFO storage|INFO scanned|DEMO_READY)' "$LOGS/multiclient-e2e10.log" | sed 's/^/  info multiclient-e2e10: /'
      fi

      if ! sel_ok budget; then :
      elif (( owned_display )) || [ -n "${EVECYNO_HEADLESS:-}" ]; then skip budget "the real desktop only (never under scripts/headless.sh)"
      elif (( ! built )); then skip budget "build failed"
      elif [ -n "$({ xdotool search --class '^(steam_app_8500|exefile\.exe)$'; xdotool search --classname '^(steam_app_8500|exefile\.exe)$'; } 2>/dev/null)" ]; then
        skip budget "an EVE client is open: the budget measures ten fake clients only (close EVE, run the step again)"
      else
        run_lim 420 budget bash -c "$(declare -f budget_check); budget_check \"\$1\" \"\$2\"" _ "$ROOT" "$LOGS" # up to 3 min of build and waits, then 37 s of samples
        grep -E '^(BUDGET|DEMO_READY) ' "$LOGS/budget.log" | sed 's/^/  info budget: /'
      fi

      # budget-badges: the same measurement with the Badges look on and ten clients mining. It runs the built plugin (not the fixture) with the Badges look stored
      # (EVECYNO_BUDGET_BADGES=1 in the demo), a mining line per client written through the fake EVE's control file, and needs DEMO_READY overlays=20 slots=10 (a thumbnail and a badge per client).
      # NOT comparable with `budget` number for number: `budget` measures the fixture plugin (its gate: start 220 MB, ready 350 MB, 35 % CPU) with no status engine, while this step measures the built
      # plugin (profile store, status engine, hotkeys, thumbnail pages) plus ten badge pages, and its baseline sample is taken with that plugin already loaded. Compare it with a Chip run of the same
      # built plugin (EVECYNO_DEMO_PLUGIN=multiclient without EVECYNO_BUDGET_BADGES, same mining volleys), not with `budget`. Its DEMO_READY wait is 45 s in the demo so that, after the demo's 10 s
      # sleep, it ends inside budget.sh's 60 s DEMO_READY limit.
      # Limits: budget.sh's `badges` profile, start 430 MB and ready 410 MB (each +10 MB on 2026-12-07), CPU 35 %: the measured numbers (389 / 371 MB, 25.5 %) plus a margin, NOT a design target; `budget` keeps 220/350/35.
      # Real desktop only, like `budget`. Run it with: ./test.sh --gui (no EVE client open); the numbers go into docs/platform-notes.md next to the Chip run.
      if ! sel_ok budget-badges; then :
      elif (( owned_display )) || [ -n "${EVECYNO_HEADLESS:-}" ]; then skip budget-badges "the real desktop only (never under scripts/headless.sh)"
      elif (( ! built )); then skip budget-badges "build failed"
      elif [ -n "$({ xdotool search --class '^(steam_app_8500|exefile\.exe)$'; xdotool search --classname '^(steam_app_8500|exefile\.exe)$'; } 2>/dev/null)" ]; then
        skip budget-badges "an EVE client is open: the budget measures ten fake clients only (close EVE, run the step again)"
      elif ! node plugins/multiclient/scripts/build.mjs >"$LOGS/budget-badges-build.log" 2>&1; then build_fail budget-badges plugin "$LOGS/budget-badges-build.log"
      else
        run_lim 480 budget-badges bash -c "$(declare -f budget_check); budget_check \"\$1\" \"\$2\" badges" _ "$ROOT" "$LOGS"
        grep -E '^(BUDGET|DEMO_READY) ' "$LOGS/budget-badges.log" | sed 's/^/  info budget-badges: /'
      fi

      # budget-mining-overlay (a tenth perf step): the same measurement with the built Mining Overlay and ten clients mining (a mining line per client written through the fake EVE's control file, a vault
      # index of ten characters). The demo (--test=miningoverlay-demo) prints DEMO_BASELINE after the plugin and its overlay are loaded (multiclient-demo's comes before it opens anything), so budget.sh's start
      # sample includes the shown overlay; then DEMO_READY overlays=1 rows=10 clients=10: one overlay window and a row per client. Limits: budget.sh's `miningoverlay` profile (start 248 MB, ready 233 MB, +82/+86 with the NVIDIA driver, CPU 35 %; see its header). Real desktop only, like `budget`. Expected wall time about 2 minutes (the run limit is 480 s): the fake EVE, the demo's 10 s of start, the plugin build, then budget.sh's 51 s of samples.
      if ! sel_ok budget-mining-overlay; then :
      elif (( owned_display )) || [ -n "${EVECYNO_HEADLESS:-}" ]; then skip budget-mining-overlay "the real desktop only (never under scripts/headless.sh)"
      elif (( ! built )); then skip budget-mining-overlay "build failed"
      elif [ -n "$({ xdotool search --class '^(steam_app_8500|exefile\.exe)$'; xdotool search --classname '^(steam_app_8500|exefile\.exe)$'; } 2>/dev/null)" ]; then
        skip budget-mining-overlay "an EVE client is open: the budget measures ten fake clients only (close EVE, run the step again)"
      elif ! node plugins/miningoverlay/scripts/build.mjs >"$LOGS/budget-mining-overlay-build.log" 2>&1; then build_fail budget-mining-overlay plugin "$LOGS/budget-mining-overlay-build.log"
      else
        run_lim 480 budget-mining-overlay bash -c "$(declare -f budget_check); budget_check \"\$1\" \"\$2\" miningoverlay" _ "$ROOT" "$LOGS"
        grep -E '^(BUDGET|DEMO_READY) ' "$LOGS/budget-mining-overlay.log" | sed 's/^/  info budget-mining-overlay: /'
      fi
    fi

    # tray: needs a display, not the fake EVE or xdotool.
    ensure_build
    if (( built )); then run_test tray npm --prefix host run test:tray; else skip tray "build failed"; fi
    # keypad-grab: cynod's keypad grab (hotkeys.keypadGrabs) with XTEST presses into a window of the test's own: NumLock off passes the key
    # on, NumLock on fires. It presses keys, so only on the runner's own Xvfb (the test checks that proof too), never on a real desktop.
    if ! sel_ok keypad-grab; then :
    elif (( owned_display )); then run keypad-grab env CYNOD_XTEST_KEYPAD=1 go -C cynod test -count=1 -run '^TestKeypadGrab_XTEST$' -v ./cmd/cynod/
    else skip keypad-grab "needs scripts/headless.sh (it presses keys through XTEST)"; fi
    # ui-shell: the frameless main window (title bar, saved spot, width modes); fixtures none.
    if (( built )); then run_test ui-shell npm --prefix host run test:ui-shell; else skip ui-shell "build failed"; fi
    # ui-views: plugin views placed in the main window (bounds, hide, close to tray, crash states, memory pressure); fixture ui.
    if (( built )); then run_test ui-views npm --prefix host run test:ui-views; else skip ui-views "build failed"; fi
    # ui-popout: a plugin's view in its own frameless window (move without reload, close, back, pin, spot, restore at start); fixture ui.
    if (( built )); then run_test ui-popout npm --prefix host run test:ui-popout; else skip ui-popout "build failed"; fi
    # ui-pin: a pinned window stays above an active fullscreen client under KWin (own stand-in window; skips elsewhere); fixture ui.
    if (( built )); then run_test ui-pin npm --prefix host run test:ui-pin; else skip ui-pin "build failed"; fi # under --headless the mode itself logs SKIP and passes
    # ui-notify: notifications, toast windows, the bell, per-plugin mute, status items, host notices (ESI pause, service stopped, clipboard indicator via a stub port); fixtures ui, clipboard. Own secrets file: the vault must not depend on the OS keychain.
    if (( built )); then run_test ui-notify npm --prefix host run test:ui-notify; else skip ui-notify "build failed"; fi
    # ui-prompt: the permission prompt (install, update, picker, review gate, shields, pop-out, no focus steal, the reset, waits for a window); temp copies of fixtures ui, ui2; fake vault characters.
    if (( built )); then run_test ui-prompt npm --prefix host run test:ui-prompt; else skip ui-prompt "build failed"; fi
    # ui-permwin: the permissions window, cases (a)-(o): batch rows, Allow all and Refuse all, unticks, optional switches, the non-bundled gate, Escape and focus, Intel first run, keyboard, batch to single, 150% text, resize, the 500 ms re-arm, a granted second start.
    if (( built )); then run_test ui-permwin npm --prefix host run test:ui-permwin; else skip ui-permwin "build failed"; fi
    # ui-esiwrite (PR-esiwrite-*): the ESI write confirmation in real windows with real input: Cancel focused first, Enter and Escape cancel, no confirm
    # before the 500 ms arming, one write after it, a plugin or host page reload and a grant change while it is open, the confirmation in the plugin's own pop-out; fake cynod calls
    # and fake item names only (no token, no ESI), a temp fixture plugin.
    if (( built )); then run_test ui-esiwrite npm --prefix host run test:ui-esiwrite; else skip ui-esiwrite "build failed"; fi
    # ui-shots: the gallery, one PNG per host UI state in tmp/ui-shots/ (1280x800 and 960x600); fixture plugins only, nothing leaves the app.
    if (( built )); then run_test ui-shots npm --prefix host run test:ui-shots; else skip ui-shots "build failed"; fi
    # characters-seam: a hidden product start on the test seams of the characters layer (scripted vault, fake ESI); no window, no browser.
    if (( built )); then run_test characters-seam npm --prefix host run test:characters-seam; else skip characters-seam "build failed"; fi
    # ui-characters: the top bar's character chips and hover cards (groups, online dots, collapse, overflow, narrow, the card over a plugin view); scripted vault and fake ESI, a temp copy of fixture ui.
    if (( built )); then run_test ui-characters npm --prefix host run test:ui-characters; else skip ui-characters "build failed"; fi
    # owner-eye (opt-in, NOT a step here): the owner-eye screenshot walk of the first run and the Characters page, real shipped plugins, fresh temp profile, fake SSO: scripts/owner-eye.sh [out-dir] (--test=owner-eye, host/src/testmode-ownereye.ts).
    # ui-onboarding: the first-run wizard (Text size, welcome, plugins, ESI access, add characters; skip, prompts wait, the text size picks with real input); scripted vault, temp copies of fixtures ui, ui2.
    if (( built )); then run_test ui-onboarding npm --prefix host run test:ui-onboarding; else skip ui-onboarding "build failed"; fi
    # ui-settings: Settings (shell, Characters page: ESI access, groups, rename, move by menu and drag, remove, vault panels; About); scripted vault, no browser.
    if (( built )); then run_test ui-settings npm --prefix host run test:ui-settings; else skip ui-settings "build failed"; fi
    # ui-home: Home (plugin icons and their fallback, the cursor map, the needs-consent tile; many plugins).
    if (( built )); then run_test ui-home npm --prefix host run test:ui-home; else skip ui-home "build failed"; fi
    # ui-rail: a layout mode change (the rail's toggle by keyboard and by mouse, a resize across 1199/1200, 1347/1348 and 1599/1600) on Home, the overview, the Marketplace and every Settings page: typed values, open confirms and dialogs, focus, caret and scroll stay; a page opened narrow, one with new data and one still loading end as a fresh drawing of the new width; menus and hover cards close. Its command is here, not in host/package.json.
    if (( built )); then STEP_LIMIT=900 run_test ui-rail env -C host sh -c 'npm run -s build:test && npx electron . --ozone-platform=x11 --test=ui-rail'; else skip ui-rail "build failed"; fi
    # idle-frames (perf tier): the idle main window presents 0 frames in 30 s on Home and on Settings at Full (the idle Map: MPL-idle-frames, with MPL_IDLE_S=30, in the map-plugin-dpr* steps). The control (a forced loop must present >= 5 frames in 2 s,
    # counted by the frame subscription and by the CDP DrawFrame trace) passes under Xvfb as well, so the step runs headless too.
    if (( built )); then run_test idle-frames npm --prefix host run test:idle-frames; else skip idle-frames "build failed"; fi
    # ui-hotkeys: Settings > Hotkeys and thumbnails (app behaviour, the hotkey path and the five hotkey states, extra window classes, saved thumbnail spots and their reset); a scripted hotkey backend, tray watcher and portal dialog.
    if (( built )); then run_test ui-hotkeys npm --prefix host run test:ui-hotkeys; else skip ui-hotkeys "build failed"; fi
    # ui-privacy: Settings > Privacy (one slab per plugin, Revoke on hover or focus with its confirm, Characters revoke wipe, Allow asking again, game logs, Background, the clipboard switch and its status strip, Manage in Settings); three fake pilots, a stub clipboard port, temp copies of fixtures privacy, clipboard, ui.
    if (( built )); then run_test ui-privacy npm --prefix host run test:ui-privacy; else skip ui-privacy "build failed"; fi
    # ui-plugins: Settings > Plugins (the table, Disable and Enable, Mute, the uninstall dialog with its steps, a popped-out plugin, a failed step and Retry, files and data gone; the tile and header menus); temp installed copies of fixtures ui and settings, fixture ui2 stays in place.
    if (( built )); then run_test ui-plugins npm --prefix host run test:ui-plugins; else skip ui-plugins "build failed"; fi
    # hostguard: the host guard in the real host: a missing load-critical file gives one log line and one host notice; an intact, updated or uninstalled plugin, a developer folder and a plugin that reports its own boot failure (Multi-client without app/app.js) give no notice; copies of the built Mining Ledger and Multi-client.
    if ! sel_ok hostguard; then : # not selected: no plugin build
    elif (( ! built )); then skip hostguard "build failed"
    elif rm -f "$LOGS/hostguard-ml-build.log" "$LOGS/hostguard-mc-build.log"; node plugins/miningledger/scripts/build.mjs >"$LOGS/hostguard-ml-build.log" 2>&1 && node plugins/multiclient/scripts/build.mjs >"$LOGS/hostguard-mc-build.log" 2>&1; then run_test hostguard npm --prefix host run test:hostguard
    else build_fail hostguard plugin "$LOGS/hostguard-ml-build.log" "$LOGS/hostguard-mc-build.log"; fi
    # ui-toastpos: the toast position setting (screen, monitor, corner) through the host calls and the real toast windows; fake displays (two, then three) on the one screen; also the Notifications page.
    if (( built )); then run_test ui-toastpos npm --prefix host run test:ui-toastpos; else skip ui-toastpos "build failed"; fi
    # ui-themes: theme packages added and removed through the host calls, the served stylesheet and attributes, every page and native window following a switch, and Settings > Appearance (UI-app-*); temp copies of the fixture themes.
    if (( built )); then run_test ui-themes npm --prefix host run test:ui-themes; else skip ui-themes "build failed"; fi
    # ui-text-size: the text size setting (zoom factor per host page, window minimum sizes, keys); the skeleton checks the load and the default factor (TS-zoom-100), the later tasks add the steps 90 to 150 %.
    # ui-text-size-dpr1.25, ui-text-size-dpr2: the same mode under --force-device-scale-factor=<d> (functional layout checks, default tier, not perf; the sizes compare with a 2 px tolerance at a fractional scale).
    if (( built )); then
      STEP_LIMIT=600 run_test ui-text-size npm --prefix host run test:ui-text-size
      for _d in 1.25 2; do STEP_LIMIT=600 run_test "ui-text-size-dpr$_d" npm --prefix host run "test:ui-text-size-dpr${_d/./}"; done
    else skip ui-text-size "build failed"; skip ui-text-size-dpr1.25 "build failed"; skip ui-text-size-dpr2 "build failed"; fi
    # ui-market: the Marketplace pages of the main window against the fake index (an archive per listing): list, search, a listing's page, Install through the real permission prompt, a failed install, a theme package, revoked and built-in listings, updates, the four index states and the narrow window (UI-mp-*); temp profile, the throwaway bundled copy of a fixture.
    if (( built )); then run_test ui-market npm --prefix host run test:ui-market; else skip ui-market "build failed"; fi
    # ui-market-sources: a private plugin source end to end in the real main window: the fake release server's second source (a throwaway key made in the run), the Add dialog
    # (an address the host refuses, one that does not answer, a key that does not verify, the good one), the source line, install with "Source: <name>" on the prompt, an update, a
    # revocation by that source and its lifting, Remove source (the plugin is off), Add again (restored), a damaged sources.json set aside (plugin off, re-add restores).
    if (( built )); then run_test ui-market-sources npm --prefix host run test:ui-market-sources; else skip ui-market-sources "build failed"; fi
    # miningledger-market: the Mining Ledger as an extended plugin through the Marketplace pages of the real main window: plugin roots that hold no copy of it, the fake release server's head listing the real archive
    # (plugins/miningledger/scripts build.mjs, archive.mjs, entry.mjs), a 0.1.0-shaped profile: card, page, install prompt (no reset row), Allow, ready, storage kept, update, Uninstall; a second profile with `network` revoked shows the reset row. Own profile; needs the plugin build first.
    miningledger_market_check() { # miningledger_market_check <root>
      local d=$1/tmp/miningledger-market
      rm -rf -- "$d"; mkdir -p "$d/electron" "$d/evelogs" "$d/cynod-data" || return 1
      EVE_LOGS_DIR=$d/evelogs CYNOD_DATA_DIR=$d/cynod-data EVECYNO_TEST_USER_DATA=$d/electron npm --prefix "$1/host" run test:miningledger-market
    }
    if ! sel_ok miningledger-market; then : # not selected: no plugin build
    elif (( ! built )); then skip miningledger-market "build failed"
    elif node plugins/miningledger/scripts/build.mjs >"$LOGS/miningledger-market-build.log" 2>&1; then STEP_LIMIT=480 run_test miningledger-market bash -c "$(declare -f miningledger_market_check); miningledger_market_check \"\$1\"" _ "$ROOT"
    else build_fail miningledger-market plugin "$LOGS/miningledger-market-build.log"; fi
    # intel-market: Intel as an extended plugin through the Marketplace pages of the real main window: plugin roots that hold no copy of it (the real Map in a root of its own), the fake release server's head listing the real archive
    # (plugins/intel/scripts build.mjs, archive.mjs), a 0.1.0-shaped profile: card, page, install prompt, Allow, features, kept storage, Pick channels, a marker on the Map, the re-authorisation item, text size, update, Uninstall; a second profile with `network` and `services` revoked shows the reset row. Own profile and logs folder; needs the Map and Intel builds first.
    intel_market_check() { # intel_market_check <root>
      local d=$1/tmp/intel-market
      rm -rf -- "$d"; mkdir -p "$d/electron" "$d/evelogs" "$d/cynod-data" || return 1
      EVE_LOGS_DIR=$d/evelogs CYNOD_DATA_DIR=$d/cynod-data EVECYNO_TEST_USER_DATA=$d/electron npm --prefix "$1/host" run test:intel-market
    }
    if ! sel_ok intel-market; then : # not selected: no plugin build
    elif (( ! built )); then skip intel-market "build failed"
    elif node plugins/map/scripts/build.mjs >"$LOGS/intel-market-build.log" 2>&1 && node plugins/intel/scripts/build.mjs >>"$LOGS/intel-market-build.log" 2>&1; then STEP_LIMIT=480 run_test intel-market bash -c "$(declare -f intel_market_check); intel_market_check \"\$1\"" _ "$ROOT"
    else build_fail intel-market plugin "$LOGS/intel-market-build.log"; fi
    # miningoverlay-market: the Mining Overlay as an extended plugin through the Marketplace pages of the real main window: plugin roots that hold no copy of it, the fake release server's head listing the real archive
    # (plugins/miningoverlay/scripts build.mjs, archive.mjs), a fresh profile: card, page, install prompt (the three required rows and the optional ESI row with its switch), Allow, ready, the one overlay, Uninstall removes the data folder. Own profile; needs the plugin build first.
    miningoverlay_market_check() { # miningoverlay_market_check <root>
      local d=$1/tmp/miningoverlay-market
      rm -rf -- "$d"; mkdir -p "$d/electron" "$d/evelogs" "$d/cynod-data" || return 1
      EVE_LOGS_DIR=$d/evelogs CYNOD_DATA_DIR=$d/cynod-data EVECYNO_TEST_USER_DATA=$d/electron npm --prefix "$1/host" run test:miningoverlay-market
    }
    if ! sel_ok miningoverlay-market; then : # not selected: no plugin build
    elif (( ! built )); then skip miningoverlay-market "build failed"
    elif node plugins/miningoverlay/scripts/build.mjs >"$LOGS/miningoverlay-market-build.log" 2>&1; then STEP_LIMIT=480 run_test miningoverlay-market bash -c "$(declare -f miningoverlay_market_check); miningoverlay_market_check \"\$1\"" _ "$ROOT"
    else build_fail miningoverlay-market plugin "$LOGS/miningoverlay-market-build.log"; fi
    # abyss-market: the Abyss Overlay as an extended plugin through the Marketplace pages of the real main window, as miningoverlay-market: the real archive (plugins/abyss/scripts build.mjs, archive.mjs, entry.mjs), a fresh profile,
    # card, page, install prompt (three required rows: game events, hotkeys, overlays; no optional row), Allow, ready, the one overlay, Uninstall removes the data folder. Own profile; needs the plugin build.
    abyss_market_check() { # abyss_market_check <root>
      local d=$1/tmp/abyss-market
      rm -rf -- "$d"; mkdir -p "$d/electron" "$d/evelogs" "$d/cynod-data" || return 1
      EVE_LOGS_DIR=$d/evelogs CYNOD_DATA_DIR=$d/cynod-data EVECYNO_TEST_USER_DATA=$d/electron npm --prefix "$1/host" run test:abyss-market
    }
    if ! sel_ok abyss-market; then : # not selected: no plugin build
    elif (( ! built )); then skip abyss-market "build failed"
    elif node plugins/abyss/scripts/build.mjs >"$LOGS/abyss-market-build.log" 2>&1; then STEP_LIMIT=480 run_test abyss-market bash -c "$(declare -f abyss_market_check); abyss_market_check \"\$1\"" _ "$ROOT"
    else build_fail abyss-market plugin "$LOGS/abyss-market-build.log"; fi
    # ui-updates: Settings > Updates through the real main window (UI-up-*): the app state in every phase (current, checking, downloading, available, ready, the problem rows), Restart now, the two switches drawn from the host's event, the plugins block (rows, buttons, the index lines, the disabled form while the install gate is closed), a stale answer after a newer event, the narrow tabs and the palette row; the updater and the plugin updates are scripted stand-ins behind the product's own registration functions.
    if (( built )); then run_test ui-updates npm --prefix host run test:ui-updates; else skip ui-updates "build failed"; fi
    # updater: the minisign path inside Electron against the fake release server (test key, 127.0.0.1), then a product start of the test build
    # (hidden, throwaway profile, no session bus) that checks, downloads and stages an update for a stand-in AppImage, and installs it when
    # SIGTERM quits it after its sidecar exited. About 70 s: the product's first check comes 60 s after start.
    if (( built )); then run_test updater npm --prefix host run test:updater; else skip updater "build failed"; fi
    # market: the index client inside Electron against the fake release server (test index key, 127.0.0.1): verify, cache, the cache read
    # again, a release-key head refused; then two product starts of the test build (hidden, throwaway profiles, no session bus) with
    # EVECYNO_TEST_INDEX_URL: one checks right after discovery and caches the index, one has "Check for updates" off and sends nothing; the
    # zip reader inside Electron's main; an install from the fake index in a throwaway profile (the product's prompt view answered by a
    # script, the reset of a stale record, the page ready, market.install / market.openSource with and without a gesture).
    if (( built )); then run_test market npm --prefix host run test:market; else skip market "build failed"; fi
    # e2e-esi: the fake EVE SSO and ESI (tools/fake-sso, on 127.0.0.1) and two app runs of --test=e2e-esi on one profile and one cynod
    # data dir under tmp/e2e-esi. --phase=first: two sign-ins through the stub browser, the selected-character grant, a refused scope, the
    # 25 s deadline whose cancel reaches HTTP, and the cache entries; --phase=restart: a new app and sidecar read the disk cache (fresh, then
    # revalidated with a 304), and vault.remove clears it. The fake is a background job of the step (kill_group ends it with the step); its
    # stdout is tmp/test-logs/fake-sso.log. The three testhooks overrides and EVECYNO_CALLBACK_PORT (a free loopback port) are the step's own.
    e2e_check() { # e2e_check <root> <logs>
      local root=$1 logs=$2 d=$1/tmp/e2e-esi port='' cb fake rc i
      rm -rf -- "$d"; mkdir -p "$d/electron" "$d/cynod" || return 1
      node "$root/tools/fake-sso/server.mjs" >"$logs/fake-sso.log" 2>&1 &
      fake=$!
      for ((i = 0; i < 100; i++)); do
        port=$(sed -n 's/^FAKE_SSO_READY \([0-9][0-9]*\)$/\1/p' "$logs/fake-sso.log"); [ -n "$port" ] && break
        kill -0 "$fake" 2>/dev/null || break; sleep 0.1
      done
      if [ -z "$port" ]; then echo 'TEST_FAIL fake-sso: no FAKE_SSO_READY within 10 s (tmp/test-logs/fake-sso.log)'; kill "$fake" 2>/dev/null; return 1; fi
      cb=$(node "$root/scripts/free-port.cjs") || return 1
      export EVECYNO_TEST_SSO_METADATA_URL=http://127.0.0.1:$port/.well-known/oauth-authorization-server EVECYNO_TEST_ESI_BASE_URL=http://127.0.0.1:$port \
        EVECYNO_TEST_SECRETS_FILE=$d/secrets.json EVECYNO_CALLBACK_PORT=$cb EVECYNO_TEST_USER_DATA=$d/electron CYNOD_DATA_DIR=$d/cynod
      npm --prefix "$root/host" run test:e2e-esi -- --phase=first; rc=$?
      if [ "$rc" = 0 ]; then npm --prefix "$root/host" run test:e2e-esi -- --phase=restart; rc=$?
      else echo 'INFO the restart phase did not run: the first phase failed'; fi
      kill -TERM "$fake" 2>/dev/null; wait "$fake" 2>/dev/null
      return "$rc"
    }
    if (( built )); then run_test e2e-esi bash -c "$(declare -f e2e_check); e2e_check \"\$1\" \"\$2\"" _ "$ROOT" "$LOGS"; else skip e2e-esi "build failed"; fi
    # no-fake-tokens: the fake's refresh tokens and codes start with FAKE-TOKEN-, and its access tokens with the base64url segment of their
    # fixed JWT header (tools/fake-sso/server.mjs; the FAKE-TOKEN- of an access token sits base64url-encoded in its payload). No log of the
    # run may hold either: every step log written since the run started (the fake's stdout and the e2e step's, cynod's stderr lines
    # included) and the app log files (eve-cyno.log*, which take cynod's stderr too) of the GUI profile and of every step profile (tmp/<step>/electron/logs: e2e-esi, fitmanager, any later one). The e2e
    # profile's log and the fake's log must exist: a scan of nothing proves nothing.
    if ! sel_ok no-fake-tokens; then :
    elif (( built )); then
      tokleaks=$(scan_fake_tokens "$ROOT"); tok_rc=$?  # scripts/test-scans.sh
      if (( tok_rc == 3 )); then
        fail no-fake-tokens "nothing to scan: the e2e profile's log or tmp/test-logs/fake-sso.log is missing or older than this run"
      elif [ -z "$tokleaks" ]; then pass no-fake-tokens; else fail no-fake-tokens "a fake SSO token or code is in: $tokleaks"; fi
    else skip no-fake-tokens "build failed"; fi
    # files (API 1.1.0): files.saveText / openText with scripted dialogs (no OS dialog): the namespace only with the grant, a page-made event
    # opens nothing, a real click in the main page opens one dialog, an overlay page is refused, its click is no main-page gesture, overlays hidden while a dialog is up.
    if (( built )); then run_test files npm --prefix host run test:files; else skip files "build failed"; fi
    # store (API 1.12.0): the plugin database end to end in the real utility process: the reply port to a sandboxed page (rows and blobs through contextBridge, main's event loop under a page flood),
    # the process environment and working directory, a swap of 100 000 rows, a 1-byte view over 64 MiB stopped at the preload, and main killed during a statement leaving no orphan.
    if (( built )); then run_test store npm --prefix host run test:store; else skip store "build failed"; fi
    # ai (API 1.4.0): the `ai` namespace end to end against a fake provider on 127.0.0.1 (no network, no vault): providers, a stream, abort, a reload or a page reload closing the upstream request, no key in the page or the log.
    if (( built )); then run_test ai npm --prefix host run test:ai; else skip ai "build failed"; fi
    # ai-vault (AI-T-real-vault): the key path with the real cynod (a secrets file, no OS keychain): a key saved through the Settings > AI handler is the one the fake provider receives; removing the provider deletes it from the file.
    if (( built )); then run_test ai-vault npm --prefix host run test:ai-vault; else skip ai-vault "build failed"; fi
    # fit (API 1.14.0): the real `cynod engine` child behind eveCyno.fit: no process before the first call, an EFT typed into the fixture page gives the numbers of a direct evaluate, a killed engine restarts while cynod serve keeps answering, and a plugin without the grant has no namespace (Linux /proc).
    if (( built )); then run_test fit npm --prefix host run test:fit; else skip fit "build failed"; fi
    # fitmanager: the SHIPPED Fit manager (built without --dev, the repo plugin.json) in the real host with the real `cynod engine` and its embedded SDE type data: the status line reaches Engine: ready, a Hawk EFT pasted into the page and imported through its own Import dialog shows its item names (no "Unknown item"), a fitting Hawk is "Can fly" with real DPS, EHP and capacitor numbers, an overfitted one is "Does not fit"; FMR-esi: a fake esi.get with the engine held back at start, the character says it waits (never "Not read"), then its two ESI fittings appear by name with no refresh. FMR-ring: the slot ring fills the editor stage at 1280x800, 1100x600, 1100x900, 900x600, 1340x1230 and the stacked sizes, slots are named buttons with distinct markers, and screenshots land in tmp/fm-shots. FMR-why: with 250 fits the Why panel opens inside the view, at 1280x800 and 1100x600, with the ring above its floor. FM-esi-skills, FM-skills, FM-flyas, FM-skills-states: three invented pilots signed in through the fake SSO into the real vault (the e2e environment of fitmanager_check below), their skills read through the real broker: the picker numbers, below-trained and expert-system sets, the Fly as strip and Compare all, the could-not-read and sign-in-again notices.
    # fitmanager_check: the step's e2e environment (as e2e_check has it): the fake EVE SSO and ESI (stdout in tmp/test-logs/fake-sso-fitmanager.log) for the fixture characters of FM-esi-skills,
    # FM-skills and FM-flyas, and a throwaway profile and cynod data dir under tmp/fitmanager. The testhooks variables reach cynod at spawn (host/src/sidecarenv.ts), so the mode cannot set them.
    fitmanager_check() { # fitmanager_check <root> <logs>
      local root=$1 logs=$2 d=$1/tmp/fitmanager port='' cb fake rc i
      rm -rf -- "$d"; mkdir -p "$d/electron" "$d/cynod" || return 1
      node "$root/tools/fake-sso/server.mjs" >"$logs/fake-sso-fitmanager.log" 2>&1 &
      fake=$!
      for ((i = 0; i < 100; i++)); do
        port=$(sed -n 's/^FAKE_SSO_READY \([0-9][0-9]*\)$/\1/p' "$logs/fake-sso-fitmanager.log"); [ -n "$port" ] && break
        kill -0 "$fake" 2>/dev/null || break; sleep 0.1
      done
      if [ -z "$port" ]; then echo 'TEST_FAIL fake-sso: no FAKE_SSO_READY within 10 s (tmp/test-logs/fake-sso-fitmanager.log)'; kill "$fake" 2>/dev/null; return 1; fi
      cb=$(node "$root/scripts/free-port.cjs") || return 1
      export EVECYNO_TEST_SSO_METADATA_URL=http://127.0.0.1:$port/.well-known/oauth-authorization-server EVECYNO_TEST_ESI_BASE_URL=http://127.0.0.1:$port \
        EVECYNO_TEST_SECRETS_FILE=$d/secrets.json EVECYNO_CALLBACK_PORT=$cb EVECYNO_TEST_USER_DATA=$d/electron CYNOD_DATA_DIR=$d/cynod
      npm --prefix "$root/host" run test:fitmanager; rc=$?
      kill -TERM "$fake" 2>/dev/null; wait "$fake" 2>/dev/null
      return "$rc"
    }
    if ! sel_ok fitmanager; then : # not selected: no plugin build
    elif (( ! built )); then skip fitmanager "build failed"
    elif exec_step "$BUILD_LIMIT" "$LOGS/fitmanager-build.log" node plugins/fitmanager/scripts/build.mjs && [ "$RC" = 0 ]; then STEP_LIMIT=960 run_test fitmanager bash -c "$(declare -f fitmanager_check); fitmanager_check \"\$1\" \"\$2\"" _ "$ROOT" "$LOGS"
    else fail fitmanager "plugin build failed (exit $RC$(rc_note "$RC"); tmp/test-logs/fitmanager-build.log)"; fi

    # sb-all-kinds (SB-all-sandboxed): every test mode's pass checks that each web contents it created reported process.sandboxed
    # (a "no", or a loaded page that never reported, fails that mode) and logs one SB_ALL line with the kinds it saw. Together, this run's
    # logs must name every kind the app creates: the main window's page, the overview, a pop-out, a toast, plugin views (overlays included)
    # and the thumbnail slot. (Prompts render inside those host pages.)
    if ! sel_ok sb-all-kinds; then :
    elif (( built )) && command -v xdotool >/dev/null; then
      sb_missing=$(scan_sb_kinds "$ROOT")  # scripts/test-scans.sh
      if [ -z "$sb_missing" ]; then pass sb-all-kinds; else fail sb-all-kinds "no sandboxed report of: $sb_missing (the SB_ALL lines are in tmp/test-logs)"; fi
    else
      skip sb-all-kinds "needs the build and xdotool (the multiclient step opens the thumbnail slot)"
    fi

    # no-names runs after the tray step, so tray.log is scanned too: a fake pilot's name must appear in no log this run wrote (the fake EVE's own log is the one place it belongs).
    # Only logs modified since this run started count, so an old log of an earlier run cannot fail or hide anything.
    # The app's own rotated log file (<userData>/logs/eve-cyno.log, .1, .2) is scanned too, under the test profile and the e2e-esi one
    # (whose fake SSO signs in pilots of the same names).
    if sel_ok no-names; then
    leaks=$(scan_no_names "$ROOT")  # scripts/test-scans.sh (the home directory in the app log included)
    if [ -z "$leaks" ]; then pass no-names; else fail no-names "a fake pilot name or the home directory is in: $leaks"; fi
    fi

    # appimage-ozone: the packaged AppImage must force X11 on its own, and say so without a display.
    # Reuses the build step, then packages the test build: dist:linux:test writes host/release-test/EVE-Cyno-test.AppImage.
    ensure_build
    if (( built )) && run_long dist-linux npm --prefix host run dist:linux:test; then
      # test-package-layout: the test package ships every fixture in app-resources/test-plugins, and app-resources/plugins, the built-in
      # plugins directory every start scans, holds the five built-in plugins only, AI chat, Assets, Fit manager, map and multi-client (the Mining Ledger and Intel are installed from the Marketplace, see above) (a plain start loads no fixture).
      # Read from the unpacked tree the AppImage is built from.
      layout_check() {
        local r=$1/host/release-test/linux-unpacked/resources/app-resources n want
        if [ "$(ls -A "$r/plugins" 2>/dev/null | paste -sd' ')" != "dev.evecyno.aichat dev.evecyno.assets dev.evecyno.fitmanager dev.evecyno.map dev.evecyno.multiclient" ] || [ ! -f "$r/plugins/dev.evecyno.aichat/plugin.json" ] || [ ! -f "$r/plugins/dev.evecyno.assets/plugin.json" ] || [ ! -f "$r/plugins/dev.evecyno.fitmanager/plugin.json" ] || [ ! -f "$r/plugins/dev.evecyno.map/plugin.json" ] || [ ! -f "$r/plugins/dev.evecyno.multiclient/plugin.json" ]; then
          echo "app-resources/plugins holds '$(ls -A "$r/plugins" 2>/dev/null | paste -sd' ')', want only the built-ins dev.evecyno.aichat, dev.evecyno.assets, dev.evecyno.fitmanager, dev.evecyno.map and dev.evecyno.multiclient, each with its plugin.json"; return 1
        fi
        if [ -e "$r/plugins/dev.evecyno.fitmanager/engine/fake.js" ] || [ -e "$r/plugins/dev.evecyno.fitmanager/store/idb.js" ] || [ -e "$r/plugins/dev.evecyno.fitmanager/packages" ]; then
          echo "the Fit manager folder holds a development-only file (engine/fake.js, store/idb.js or packages/): the package must carry the --release variant"; return 1
        fi
        if [ ! -f "$r/plugins/dev.evecyno.assets/main.html" ] || [ ! -f "$r/plugins/dev.evecyno.assets/worker/worker.js" ] || [ -e "$r/plugins/dev.evecyno.assets/test" ] || [ -e "$r/plugins/dev.evecyno.assets/design" ]; then
          echo "the Assets folder lacks main.html or worker/worker.js, or holds test/ or design/: the package must carry the --release variant"; return 1
        fi
        if [ ! -s "$r/data/sde.universe/manifest.json" ] || [ ! -s "$r/data/sde.universe/universe.json" ]; then
          echo "app-resources/data/sde.universe lacks manifest.json or universe.json: the map would start without its data pack"; return 1
        fi
        if [ ! -s "$r/data/sde.types/manifest.json" ] || [ ! -s "$r/data/sde.types/types.json" ]; then
          echo "app-resources/data/sde.types lacks manifest.json or types.json: the fit engine would start without its type data"; return 1
        fi
        n=$(find "$r/test-plugins" -mindepth 2 -maxdepth 2 -name plugin.json 2>/dev/null | wc -l)
        want=$(find "$1/host/test/fixtures/plugins" -mindepth 2 -maxdepth 2 -name plugin.json | wc -l)
        if [ "$n" -eq 0 ] || [ "$n" != "$want" ]; then echo "app-resources/test-plugins holds $n fixtures, want $want"; return 1; fi
        echo "ok $n fixtures in app-resources/test-plugins, only the five built-in plugins (AI chat, Assets, Fit manager, map, multi-client) in app-resources/plugins, the sde.universe and sde.types data packs in app-resources/data"
      }
      run test-package-layout bash -c "$(declare -f layout_check); layout_check \"\$1\"" _ "$ROOT"
      # ozone_check <root> <with-wayland>: LIMIT bounds the whole step; no inner timeout (it would leave the AppImage's
      # process group, out of kill_group's reach).
      ozone_check() {
        local img=$1/host/release-test/EVE-Cyno-test.AppImage out rc
        # Every run gets a throwaway XDG_DATA_HOME: the app writes its desktop entry there, never into the real home.
        rm -rf "$1/tmp/xdg-data"; mkdir -p "$1/tmp/xdg-data"; export XDG_DATA_HOME="$1/tmp/xdg-data"
        # EVE_CYNO_CHROMIUM_LOG=1: the app silences Chromium's own log (log-level 3), and "Missing X server or $DISPLAY" is a Chromium LOG(ERROR).
        out=$(env -u DISPLAY EVE_CYNO_CHROMIUM_LOG=1 "$img" --test=ozone 2>&1); rc=$?
        if [ $rc = 0 ] || ! grep -q 'Missing X server or \$DISPLAY' <<<"$out"; then
          echo "no-DISPLAY run: expected non-zero exit and 'Missing X server or \$DISPLAY', got exit $rc: $out"; return 1
        fi
        echo "ok check1 no-display fails"
        out=$("$img" --test=ozone 2>&1); rc=$?
        if [ $rc != 0 ] || ! grep -q '^OZONE x11' <<<"$out"; then
          echo "DISPLAY run: expected 'OZONE x11' and exit 0, got exit $rc: $out"; return 1
        fi
        echo "ok check2 x11"
        local want; want=$(node -p "require(process.argv[1]+'/host/dist/desktopentry.js').execLine(process.argv[2])" "$1" "$img") # same escaping as the app
        local de=$XDG_DATA_HOME/applications/dev.evecyno.desktop.test.desktop
        if [ ! -f "$de" ] || ! grep -qxF "Exec=$want" "$de" || grep -q '\.bin' "$de"; then
          echo "desktop entry: expected $de with 'Exec=$want' and no .bin path, got: $(cat "$de" 2>&1)"; return 1
        fi
        echo "ok check4 desktop entry"
        [ "$2" = 1 ] || { echo "check3 skipped (no Wayland session)"; return 0; }
        out=$(env -u DISPLAY "$img" --ozone-platform=wayland --test=ozone 2>&1); rc=$?
        if [ $rc != 0 ] || ! grep -q '^OZONE wayland' <<<"$out"; then
          echo "wayland run: expected 'OZONE wayland' and exit 0, got exit $rc: $out"; return 1
        fi
        echo "ok check3 wayland override"
      }
      wl=0
      if [ -n "${WAYLAND_DISPLAY:-}" ]; then wl=1
      else echo "  info appimage-ozone: wayland override check skipped (no Wayland session)"; fi
      run appimage-ozone bash -c "$(declare -f ozone_check); ozone_check \"\$1\" \"\$2\"" _ "$ROOT" "$wl"

      # The fuse steps on the test AppImage. Each start of it gets throwaway dirs under tmp/ (profile, sidecar data, desktop-entry home), the
      # testhooks secrets file instead of the keychain, and a session bus address that leads nowhere (no tray icon on the desktop's panel, no
      # portal). The helpers run it as a background job of the step's shell: the step's process group (kill_group) still reaches it, and only
      # the processes the step started are ever signalled. Their lines name no path.
      # alive <pid>: running and not a zombie.
      alive() { local s; s=$(ps -o stat= -p "$1" 2>/dev/null) && [[ -n $s && $s != Z* ]]; }
      # bounded <seconds> <out file> <cmd...>: runs cmd in the background, waits up to <seconds>, then TERM and KILL that one process. Sets RC (124 on a timeout).
      bounded() {
        local lim=$1 out=$2 p i; shift 2
        "$@" >"$out" 2>&1 &
        p=$!
        for ((i = 0; i < lim * 10; i++)); do alive "$p" || break; sleep 0.1; done
        if alive "$p"; then kill -TERM "$p" 2>/dev/null; sleep 2; kill -KILL "$p" 2>/dev/null; wait "$p" 2>/dev/null; RC=124; return; fi
        wait "$p"; RC=$?
      }
      # app_env <dir>: the environment of one start (an array assignment for the caller to eval). SIGINT back to its default: a background
      # job of a non-interactive shell inherits it ignored, and a user's Ctrl+C reaches the app with the default disposition.
      # `env --default-signal` needs coreutils 9.1 or later: without it the flag is left out and quit-signals skips its SIGINT round visibly.
      app_env() {
        local d=''; env --default-signal=INT true 2>/dev/null && d=--default-signal=INT
        printf 'envs=(env %s EVECYNO_TEST_USER_DATA=%q CYNOD_DATA_DIR=%q CYNOD_KEYCHAIN_SERVICE=eve-cyno-desktop-test-run EVECYNO_TEST_SECRETS_FILE=%q XDG_DATA_HOME=%q DBUS_SESSION_BUS_ADDRESS=unix:path=/dev/null/no-bus)' "$d" "$1/electron" "$1/cynod" "$1/secrets.json" "$1/xdg"
      }

      # appimage-fuses (FZ-wire): the real Electron binary in the test AppImage (<name>.bin beside the sh launcher, the file after-pack.cjs
      # flipped before it renamed it) holds every fuse value, and every other fuse (enableCookieEncryption first) is Electron's default.
      fuses_check() {
        local img=$1/host/release-test/EVE-Cyno-test.AppImage x=$1/tmp/appimage-fuses bins out rc
        rm -rf -- "$x"; mkdir -p "$x" || return 1
        # --appimage-extract writes squashfs-root/ into the working directory: a throwaway one under tmp/.
        (cd "$x" && exec "$img" --appimage-extract >/dev/null 2>&1) || { echo "--appimage-extract failed"; return 1; }
        # The one <name>.bin that has a <name> launcher beside it (the V8 snapshots are .bin files too).
        bins=$(for f in "$x"/squashfs-root/*.bin; do [ -f "${f%.bin}" ] && printf '%s\n' "$f"; done)
        if [ "$(grep -c . <<<"$bins")" != 1 ]; then echo "expected one <name>.bin beside its launcher, found $(grep -c . <<<"$bins")"; return 1; fi
        if [ "$(head -c 9 "${bins%.bin}")" != '#!/bin/sh' ]; then echo "the launcher $(basename "${bins%.bin}") is not the sh wrapper"; return 1; fi
        out=$(node "$1/host/scripts/read-fuses.mjs" "$bins" --expect 2>&1); rc=$?
        printf '%s\n' "$out"
        rm -rf -- "$x"
        [ $rc = 0 ] && grep -qx 'FUSE-CHECK PASS' <<<"$out"
      }
      run appimage-fuses bash -c "$(declare -f fuses_check); fuses_check \"\$1\"" _ "$ROOT"

      # appimage-debug-refused: a remote debugging switch (both port forms, the pipe) makes the packaged app print REFUSED_DEBUG_SWITCH and
      # exit 1 before it creates its profile, its sidecar data dir or its desktop entry, so before any window or sidecar exists.
      debug_check() {
        local img=$1/host/release-test/EVE-Cyno-test.AppImage t=$1/tmp/appimage-debug n=0 want spec
        local -a a envs
        for spec in 'remote-debugging-port|--remote-debugging-port=0' 'remote-debugging-pipe|--remote-debugging-pipe' 'remote-debugging-port|--remote-debugging-port 9222'; do
          want=${spec%%|*}; read -r -a a <<<"${spec#*|}"; n=$((n + 1))
          rm -rf -- "$t"; mkdir -p "$t" || return 1
          eval "$(app_env "$t")"
          bounded 30 "$t/out.log" "${envs[@]}" "$img" --hidden "${a[@]}"
          if [ "$RC" != 1 ] || ! grep -qx "REFUSED_DEBUG_SWITCH $want" "$t/out.log"; then echo "case $n (${a[*]}): expected exit 1 and 'REFUSED_DEBUG_SWITCH $want', got exit $RC"; return 1; fi
          if [ -e "$t/electron" ] || [ -e "$t/cynod" ] || [ -e "$t/xdg" ] || grep -q PRODUCT_READY "$t/out.log"; then echo "case $n (${a[*]}): refused only after it had created its profile, sidecar data or desktop entry"; return 1; fi
          echo "ok case $n (${a[*]}): exit 1, REFUSED_DEBUG_SWITCH $want, nothing created"
        done
        rm -rf -- "$t"
      }
      run appimage-debug-refused bash -c "$(declare -f alive bounded app_env debug_check); debug_check \"\$1\"" _ "$ROOT"

      # quit-signals (QUIT-sigterm, QUIT-sigint, QUIT-sighup): a product start of the test AppImage (no test mode, --hidden) prints
      # PRODUCT_READY; one signal then ends it within 5 s with exit 0, its cynod and its AppImage mount gone, and the log file holding the
      # signal's line after PRODUCT_READY. The SIGTERM round first starts a second instance with a debugging switch: it refuses itself before it
      # reaches the running instance, which neither ends nor shows a window (it would show its main window for a second launch without --hidden).
      # It then reaches the running instance's own guard (allowSecondInstance in its second-instance handler): the unpackaged host on the same
      # profile (a dev run, which refuses nothing) hands --remote-debugging-port=0 to the running instance, which must show nothing; a control
      # second launch without the switch shows the main window, so the channel is proven live. That dev run is the test build (host/dist after
      # dist:linux:test) on the throwaway profile: it takes no lock, starts no sidecar, and its DevTools port lives until it quits (under 1 s).
      # bigvis <pid>: how many visible windows of the process are larger than a tray icon (32 px). On a desktop with a system tray the hidden app shows its 16 x 16 tray icon as an X window
      # (seen on this machine's KDE: "eve-cyno-desktop.bin" at 0,0); under Xvfb there is no tray, so nothing is counted. A real window is always larger.
      bigvis() {
        local w g n=0 wd ht
        for w in $(xdotool search --onlyvisible --pid "$1" 2>/dev/null); do
          g=$(xdotool getwindowgeometry --shell "$w" 2>/dev/null); wd=$(sed -n 's/^WIDTH=//p' <<<"$g"); ht=$(sed -n 's/^HEIGHT=//p' <<<"$g")
          if [ "${wd:-0}" -gt 32 ] || [ "${ht:-0}" -gt 32 ]; then n=$((n + 1)); fi
        done
        echo "$n"
      }
      quit_one() {
        local img=$1/host/release-test/EVE-Cyno-test.AppImage sig=$2 t=$1/tmp/quit-$2 pid cyn mnt i rc vis
        # No electron_ok guard here (deliberate): quit-signals runs only after dist-linux, which needs the binary, and a missing one fails the step visibly.
        local dev=$1/host/node_modules/electron/dist/electron
        local -a envs
        rm -rf -- "$t"; mkdir -p "$t" || return 1
        eval "$(app_env "$t")"
        "${envs[@]}" "$img" --hidden >"$t/out.log" 2>&1 &
        pid=$!
        for ((i = 0; i < 600; i++)); do grep -qx PRODUCT_READY "$t/out.log" && break; alive "$pid" || break; sleep 0.1; done
        if ! grep -qx PRODUCT_READY "$t/out.log"; then
          echo "SIG$sig: no PRODUCT_READY within 60 s ($(alive "$pid" && echo 'still running' || echo 'it exited'))"; kill -KILL "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; return 1
        fi
        cyn=$(pgrep -P "$pid" -x cynod | head -n 1)
        mnt=$(dirname "$(readlink "/proc/$pid/exe")")
        if [ -z "$cyn" ]; then echo "SIG$sig: the product runs without a cynod child"; kill -KILL "$pid"; wait "$pid" 2>/dev/null; return 1; fi
        if [ "$sig" = TERM ]; then
          bounded 30 "$t/second.log" "${envs[@]}" "$img" --remote-debugging-port=0
          sleep 1
          vis=$(bigvis "$pid")
          if [ "$RC" != 1 ] || ! grep -qx 'REFUSED_DEBUG_SWITCH remote-debugging-port' "$t/second.log" || ! alive "$pid" || [ "$vis" != 0 ]; then
            echo "SIGTERM: a second instance with --remote-debugging-port=0: want exit 1, REFUSED_DEBUG_SWITCH and the running instance alive without a window; got exit $RC, $vis visible window(s)"
            kill -KILL "$pid" "$cyn" 2>/dev/null; wait "$pid" 2>/dev/null; return 1
          fi
          echo "ok SIGTERM: a second instance with a debugging switch is refused; the running instance shows nothing"
          # Only a test build of host/dist honours EVECYNO_TEST_USER_DATA: a product build would start on the real profile.
          if ! grep -qx 'exports.TEST_BUILD = true;' "$1/host/dist/buildinfo.js"; then
            echo "SIGTERM: host/dist is not the test build; the guard check needs it"; kill -KILL "$pid" "$cyn" 2>/dev/null; wait "$pid" 2>/dev/null; return 1
          fi
          bounded 30 "$t/dev-second.log" "${envs[@]}" "$dev" "$1/host" --ozone-platform=x11 --remote-debugging-port=0
          rc=$RC
          sleep 1
          vis=$(bigvis "$pid")
          if [ "$rc" != 0 ] || ! grep -qx SINGLE_INSTANCE_LOCKED "$t/dev-second.log" || ! alive "$pid" || [ "$vis" != 0 ]; then
            echo "SIGTERM: an unhardened second launch with --remote-debugging-port=0: want exit 0, SINGLE_INSTANCE_LOCKED and the running instance alive without a window; got exit $rc, $vis visible window(s)"
            kill -KILL "$pid" "$cyn" 2>/dev/null; wait "$pid" 2>/dev/null; return 1
          fi
          bounded 30 "$t/dev-control.log" "${envs[@]}" "$dev" "$1/host" --ozone-platform=x11
          rc=$RC
          for ((i = 0; i < 50; i++)); do vis=$(bigvis "$pid"); [ "$vis" != 0 ] && break; sleep 0.1; done
          if [ "$rc" != 0 ] || ! grep -qx SINGLE_INSTANCE_LOCKED "$t/dev-control.log" || [ "$vis" = 0 ]; then
            echo "SIGTERM: the control second launch (no switch, no --hidden): want exit 0, SINGLE_INSTANCE_LOCKED and the main window shown; got exit $rc, $vis visible window(s)"
            kill -KILL "$pid" "$cyn" 2>/dev/null; wait "$pid" 2>/dev/null; return 1
          fi
          echo "ok SIGTERM: the running instance ignores a debugging switch that reaches its second-instance handler (the control launch shows its window)"
        fi
        kill -"$sig" "$pid"
        for ((i = 0; i < 50; i++)); do { alive "$pid" || alive "$cyn" || grep -qF " $mnt " /proc/mounts; } || break; sleep 0.1; done
        if alive "$pid"; then echo "SIG$sig: the app still runs 5 s after the signal"; kill -KILL "$pid" "$cyn" 2>/dev/null; wait "$pid" 2>/dev/null; return 1; fi
        wait "$pid"; rc=$?
        if alive "$cyn"; then echo "SIG$sig: cynod is left running 5 s after the signal"; kill -KILL "$cyn" 2>/dev/null; return 1; fi
        if grep -qF " $mnt " /proc/mounts; then echo "SIG$sig: the AppImage mount is still held 5 s after the signal"; return 1; fi
        if [ "$rc" != 0 ]; then echo "SIG$sig: exit $rc, want 0 (the quit path)"; return 1; fi
        if ! sed -n '/ PRODUCT_READY$/,$p' "$t/electron/logs/eve-cyno.log" 2>/dev/null | grep -q " quit on SIG$sig\$"; then echo "SIG$sig: the log file has no 'quit on SIG$sig' line after PRODUCT_READY"; return 1; fi
        echo "ok SIG$sig: PRODUCT_READY; exit 0, cynod and the mount gone within $(( (i + 1) * 100 )) ms; the log file has the signal's line"
        rm -rf -- "$t"
      }
      # appimage-desktop-integration: a start of the test AppImage writes its hidden desktop entry and every icon size (the bytes of
      # host/build/icons, shipped as resources/icons) into a throwaway XDG_DATA_HOME; --remove-desktop-integration then removes only the
      # files that carry the marker (a foreign file of the same name stays), prints the count, and exits before any profile or sidecar.
      integration_check() {
        local img=$1/host/release-test/EVE-Cyno-test.AppImage t=$1/tmp/appimage-integration id=dev.evecyno.desktop.test n out de
        local -a envs
        rm -rf -- "$t"; mkdir -p "$t" || return 1
        eval "$(app_env "$t")"
        bounded 60 "$t/write.log" "${envs[@]}" "$img" --test=ozone
        if [ "$RC" != 0 ] || ! grep -q '^OZONE x11' "$t/write.log"; then echo "the --test=ozone start: exit $RC, want 0 and OZONE x11"; return 1; fi
        de=$t/xdg/applications/$id.desktop
        if ! grep -qx 'NoDisplay=true' "$de" || ! grep -qx "Icon=$id" "$de" || ! grep -qx 'X-EVE-Cyno-Generated=true' "$de"; then echo "the test entry: want NoDisplay=true, Icon=$id and the marker line"; return 1; fi
        for n in 16 24 32 48 64 128 256 512; do
          cmp -s "$1/host/build/icons/${n}x${n}.png" "$t/xdg/icons/hicolor/${n}x${n}/apps/$id.png" || { echo "icon ${n}x${n}: missing or not the packaged bytes"; return 1; }
        done
        echo "ok the start wrote the hidden entry and all 8 icon sizes"
        printf 'not ours\n' >"$t/xdg/icons/hicolor/16x16/apps/$id.png" # a foreign file of the same name
        rm -rf -- "$t/electron" "$t/cynod"
        bounded 30 "$t/remove.log" "${envs[@]}" "$img" --remove-desktop-integration
        out=$(grep -x 'DESKTOP_INTEGRATION_REMOVED [0-9]*' "$t/remove.log")
        if [ "$RC" != 0 ] || [ "$out" != 'DESKTOP_INTEGRATION_REMOVED 8' ]; then echo "--remove-desktop-integration: exit $RC and '$out', want exit 0 and 'DESKTOP_INTEGRATION_REMOVED 8'"; return 1; fi
        if [ -e "$de" ] || ls "$t"/xdg/icons/hicolor/*/apps/"$id".png 2>/dev/null | grep -vq '/16x16/'; then echo "--remove-desktop-integration left one of our files"; return 1; fi
        if [ "$(cat "$t/xdg/icons/hicolor/16x16/apps/$id.png")" != 'not ours' ]; then echo "--remove-desktop-integration removed a foreign file"; return 1; fi
        if [ -e "$t/electron" ] || [ -e "$t/cynod" ] || grep -q PRODUCT_READY "$t/remove.log"; then echo "--remove-desktop-integration created a profile or sidecar data, or started the product"; return 1; fi
        echo "ok --remove-desktop-integration: the 8 marked files gone, the foreign one kept, exit 0 before any profile or sidecar"
        rm -rf -- "$t"
      }
      run appimage-desktop-integration bash -c "$(declare -f alive bounded app_env integration_check); integration_check \"\$1\"" _ "$ROOT"

      # appimage-egress, appimage-stack-margin, appimage-multiclient: the test AppImage runs the mode (--test=<mode>) under a throwaway
      # profile and must print TEST_PASS and exit 0. The verdict is read from the profile's own results directory (<userData>/results, which a
      # packaged build uses: EVECYNO_DEV_RESULTS_DIR is unset for these starts): egress must have written b-egress.json there, with every row
      # recorded; stack-margin prints a STACK_MARGIN line per thread (main and worker); multiclient needs two fake EVE windows, so the step
      # starts its own fake EVE (own profile under the step's tmp dir) and exports FAKE_EVE_IDS, and its MC-slot-live check hears `live` from
      # every slot with grantFileProtocolExtraPrivileges off (thumb.html loads from eve-host://thumbs, never file://). A failure is reported as it is, never worked around.
      mode_check() {
        local img=$1/host/release-test/EVE-Cyno-test.AppImage mode=$2 t=$1/tmp/appimage-$2 lim=$3 before fpid='' i res bad=0 n
        local -a envs
        rm -rf -- "$t"; mkdir -p "$t" || return 1
        eval "$(app_env "$t")"
        envs=("${envs[0]}" -u EVECYNO_DEV_RESULTS_DIR "${envs[@]:1}")
        if [ "$mode" = multiclient ]; then
          mkdir -p "$t/fake-eve" "$t/evelogs" || return 1
          before=$(xdotool search --name '^EVE - ' 2>/dev/null | sort)
          (cd "$1/tools/fake-eve" && FAKE_EVE_USER_DATA=$t/fake-eve exec "$1/host/node_modules/.bin/electron" . --ozone-platform=x11 \
            --pilots='Pilot One,Ąśka Test' --logs="$t/evelogs" --interval=317) >"$t/fake-eve.log" 2>&1 &
          fpid=$!
          for ((i = 0; i < 60; i++)); do
            alive "$fpid" || break
            n=$(comm -13 <(printf '%s\n' "$before") <(xdotool search --name '^EVE - ' 2>/dev/null | sort) | wc -l)
            (( n >= 2 )) && break
            sleep 1
          done
          if (( n < 2 )); then echo "fewer than two new 'EVE - ' windows from the fake EVE; see $t/fake-eve.log"; kill -KILL "$fpid" 2>/dev/null; return 1; fi
          set_fake_eve_class "$before"
        fi
        bounded "$lim" "$t/out.log" "${envs[@]}" "$img" --test="$mode"
        [ -n "$fpid" ] && { kill -TERM "$fpid" 2>/dev/null; sleep 1; kill -KILL "$fpid" 2>/dev/null; wait "$fpid" 2>/dev/null; }
        cat "$t/out.log"
        if [ "$RC" != 0 ] || ! grep -qx TEST_PASS "$t/out.log" || grep -q '^TEST_FAIL' "$t/out.log"; then
          echo "--test=$mode: want exit 0 and TEST_PASS, got exit $RC$([ "$RC" = 124 ] && echo ' (timeout)')"; return 1
        fi
        res=$t/electron/results
        case $mode in
          egress)
            [ -s "$res/b-egress.json" ] || { echo "no $res/b-egress.json: the packaged run did not write its results into its own profile"; return 1; }
            node -e "const r=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));if(!Array.isArray(r.rows)&&typeof r.rows!=='object')process.exit(1)" "$res/b-egress.json" || { echo "b-egress.json has no rows"; return 1; } ;;
          stack-margin)
            for n in main worker; do grep -q "^STACK_MARGIN thread=$n " "$t/out.log" || { echo "no STACK_MARGIN line for the $n thread"; return 1; }; done ;;
        esac
        echo "ok --test=$mode on the test AppImage: TEST_PASS, exit 0"
        rm -rf -- "$t"
      }
      for m in egress stack-margin multiclient map-packaged; do
        lim=270; [ "$m" = multiclient ] && lim=300; [ "$m" = map-packaged ] && lim=120
        run_lim $((lim + 90)) "appimage-$m" bash -c "$(declare -f alive bounded app_env set_fake_eve_class mode_check); mode_check \"\$1\" \"\$2\" \"\$3\"" _ "$ROOT" "$m" "$lim"
      done

      quit_check() { local s bad=0; for s in $2; do quit_one "$1" "$s" || bad=1; done; return "$bad"; }
      if env --default-signal=INT true 2>/dev/null; then quit_sigs='TERM INT HUP'
      else quit_sigs='TERM HUP'; ! sel_ok quit-signals-sigint || skip quit-signals-sigint "env --default-signal needs coreutils 9.1 or later (a background job starts with SIGINT ignored)"; fi
      run quit-signals bash -c "$(declare -f alive bounded app_env bigvis quit_one quit_check); quit_check \"\$1\" \"\$2\"" _ "$ROOT" "$quit_sigs"
    else
      skip test-package-layout "build or dist-linux failed"; skip appimage-ozone "build or dist-linux failed"
      skip appimage-fuses "build or dist-linux failed"; skip appimage-debug-refused "build or dist-linux failed"; skip quit-signals "build or dist-linux failed"
      skip appimage-desktop-integration "build or dist-linux failed"
      skip appimage-egress "build or dist-linux failed"; skip appimage-stack-margin "build or dist-linux failed"; skip appimage-multiclient "build or dist-linux failed"; skip appimage-map-packaged "build or dist-linux failed"
    fi
  fi
fi


echo "SLOWEST (total wall time $(( ($(now_ms) - T_START) / 1000 )) s)"
LC_ALL=C sort -t$'\t' -k2,2 -gr "$TIMINGS" | head -n 10 | LC_ALL=C awk -F'\t' '{ printf "  %9.1f s  %-34s %s\n", $2, $1, $3 }' # LC_ALL=C: sort -g and awk read the number with a point in any locale
# The memory the capped scope reached (cgroup v2 memory.peak of this run's own scope; nothing printed when uncapped or when the kernel has no such file).
if [ -n "${EVECYNO_CAPPED:-}" ] && cg=$(sed -n 's/^0:://p' /proc/self/cgroup 2>/dev/null) && [ -r "/sys/fs/cgroup$cg/memory.peak" ] && peak=$(<"/sys/fs/cgroup$cg/memory.peak") && [[ $peak =~ ^[0-9]+$ ]]; then
  echo "info cap: memory.peak $(( peak / 1048576 )) MiB"
fi
# Under --changed the marker comes first, so a check of "^SUMMARY pass=" fails closed.
echo "SUMMARY$(summary_marker) pass=$n_pass known-fail=$n_known fixed-known=$n_fixed skip=$n_skip flaky=$n_flaky fail=$n_fail$( ((CHANGED || ONLY || PERF)) && echo " not-selected=$n_unsel")$( ((n_perf)) && echo " perf-tier=$n_perf")"
# A green full run (nothing failed, nothing newly fixed, something passed, the GUI group ran) records its starting HEAD as the default base of --changed.
if green_ok && [ -n "$RUN_HEAD" ] && record_green "$CACHE_DIR/last-green" "$RUN_HEAD"; then
  echo "  info last-green: ${RUN_HEAD:0:12} recorded (the default base of --changed)"
fi
if (( ! ONLY && ! PERF && n_pass + n_known + n_fixed + n_fail + n_flaky > 0 )); then
  record_long_run "$LONG_RECORD" "$BRANCH" "$RUN_HEAD" "$TIMINGS" "$(node scripts/select-steps.mjs --list)"
fi
# --perf with no perf verdict (no DISPLAY, missing tool, failed build): the dependency steps may pass, but the tier did not run.
if (( PERF )) && ! perf_tier_ran; then echo "FAIL perf-tier: no perf step ran (${PERF_WHY:-every perf step was skipped or not selected; see the SKIP lines above})"; exit 2; fi
# Nothing ran: exit 2, as for a run that skipped everything. A --changed run that selected nothing is such a run too (n_unsel counts).
(( n_pass + n_known + n_fixed + n_fail + n_flaky == 0 && n_skip + n_unsel + n_perf > 0 )) && exit 2
(( n_fail == 0 && n_fixed == 0 ))
