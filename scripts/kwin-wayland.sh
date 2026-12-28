#!/usr/bin/env bash
# Runs the map-plugin test mode inside a nested, virtual KWin (Wayland) at a fractional scale. Nothing of the owner's session is used or written:
#   - its own D-Bus session (dbus-run-session), its own Wayland socket in a private XDG_RUNTIME_DIR (mode 0700),
#   - HOME and every XDG_* directory under a temp dir (KWin writes kwinoutputconfig.json and kwinsession.kcache there, not into ~/.config and ~/.cache),
#   - its own process group (setsid): a TERM/INT, or the step limit of test.sh, kills the nested kwin_wayland, Xwayland and Electron by that group, never by name,
#   - a self-check: the owner's real ~/.config/kwinoutputconfig.json and ~/.cache/kwinsession.kcache (if they exist) are hashed before and after; a change fails the step.
#   scripts/kwin-wayland.sh <scale> <x11|wayland> [expected-dpr]
#   x11:     Electron through Xwayland (Chromium does not see the compositor scale: expected dpr 1)
#   wayland: Electron with --ozone-platform=wayland (reports dpr 1 at a fractional scale in this Electron, so it is run by hand only)
# The test runs only inside the nested compositor: its DISPLAY must differ from the caller's and its WAYLAND_DISPLAY must be the nested socket, or the step fails.
# Needs kwin_wayland and dbus-run-session; with either missing it prints "SKIP map-kwin-<mode>: <why>" plus TEST_PASS and exits 0. A compositor that dies
# or does not run the test is a FAIL.
# Run it under the memory cap: systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 480 scripts/kwin-wayland.sh 1.25 x11
# The host must be built first (npm --prefix host run build:test) and the plugin too (node plugins/map/scripts/build.mjs).
set -uo pipefail
scale=${1:?scale}; mode=${2:?x11|wayland}; want=${3:-}
step=map-kwin-$mode
# The Wayland socket is $base/evecyno-kwin-XXXXXX/run/evecyno-kw-<pid>: 43 bytes more than $base, and a unix socket path holds 107. A long TMPDIR (agent scratch
# directories are ~100 bytes) would stop kwin from binding, so the temp dir goes under TMPDIR only when TMPDIR is short, else under /tmp. test.sh sweeps both.
kwin_base=${TMPDIR:-/tmp}; [ "${#kwin_base}" -le 40 ] || kwin_base=/tmp
[ -z "${EVECYNO_KWIN_PRINT_BASE:-}" ] || { echo "$kwin_base"; exit 0; } # test hook (selftest-test-runner): print the choice, start nothing
[ -n "$want" ] || { [ "$mode" = wayland ] && want=$scale || want=1; }
for t in kwin_wayland dbus-run-session setsid; do
  command -v "$t" >/dev/null || { echo "SKIP $step: $t is not installed"; echo TEST_PASS; exit 0; }
done
root=$(cd "$(dirname "$0")/.." && pwd)
realhome=$HOME
tmp=$(mktemp -d "$kwin_base/evecyno-kwin-XXXXXX"); chmod 700 "$tmp"
mkdir -p "$tmp/home" "$tmp/config" "$tmp/cache" "$tmp/data" "$tmp/state" "$tmp/run"; chmod 700 "$tmp/run"
sock=evecyno-kw-$$
outer_display=${DISPLAY:-none}
ozone=--ozone-platform=x11; [ "$mode" = wayland ] && ozone=--ozone-platform=wayland

# The user's real KWin files, read only: size, mtime and hash.
sig() { local f; for f in "$realhome/.config/kwinoutputconfig.json" "$realhome/.cache/kwinsession.kcache"; do
  if [ -e "$f" ]; then echo "$f $(stat -c '%s %Y' "$f") $(sha256sum <"$f" | cut -c1-16)"; else echo "$f absent"; fi; done; }
before=$(sig)

nested=""   # pid (= process group id) of the nested stack
stop_nested() {
  [ -n "$nested" ] || return 0
  kill -TERM -- "-$nested" 2>/dev/null
  local i; for ((i = 0; i < 25; i++)); do kill -0 -- "-$nested" 2>/dev/null || break; sleep 0.2; done
  kill -0 -- "-$nested" 2>/dev/null && kill -KILL -- "-$nested" 2>/dev/null
  for ((i = 0; i < 25; i++)); do kill -0 -- "-$nested" 2>/dev/null || break; sleep 0.2; done
  nested=""
}
cleanup() { trap - EXIT; stop_nested; rm -rf "$tmp"; }
trap cleanup EXIT
trap 'exit 143' TERM INT HUP

cat >"$tmp/inner.sh" <<INNER
#!/bin/sh
# Inside the nested compositor: refuse to run anywhere else.
if [ "\$WAYLAND_DISPLAY" != "$sock" ] || [ -z "\$DISPLAY" ] || [ "\$DISPLAY" = "$outer_display" ]; then
  echo "not inside the nested compositor: WAYLAND_DISPLAY=\$WAYLAND_DISPLAY DISPLAY=\$DISPLAY (outer $outer_display)" >"$tmp/out.log"; echo 97 >"$tmp/rc"; exit 0
fi
export EVECYNO_TEST_USER_DATA="$tmp/profile/electron" CYNOD_DATA_DIR="$tmp/profile/cynod" CYNOD_KEYCHAIN_SERVICE=eve-cyno-desktop-test-run
cd "$root/host"
timeout --foreground 400 ./node_modules/.bin/electron . $ozone --test=map-plugin --expect-dpr=$want >"$tmp/out.log" 2>&1
echo \$? >"$tmp/rc"
INNER
chmod +x "$tmp/inner.sh"

# A clean environment for the nested stack: the caller's display, bus and desktop variables do not reach it; HOME and XDG_* are the temp dir's.
setsid env -i PATH="$PATH" LANG="${LANG:-C.UTF-8}" HOME="$tmp/home" XDG_CONFIG_HOME="$tmp/config" XDG_CACHE_HOME="$tmp/cache" XDG_DATA_HOME="$tmp/data" \
  XDG_STATE_HOME="$tmp/state" XDG_RUNTIME_DIR="$tmp/run" \
  timeout --foreground 460 dbus-run-session -- kwin_wayland --virtual --xwayland --scale "$scale" --width 1600 --height 1000 --socket "$sock" \
  --exit-with-session="$tmp/inner.sh" >"$tmp/kwin.log" 2>&1 &
nested=$!
echo "nested pgid $nested socket $sock"
wait "$nested"; wait_rc=$?
stop_nested   # whatever the nested stack left behind goes with its group

after=$(sig)
if [ "$before" != "$after" ]; then
  echo "TEST_FAIL $step: the owner's real KWin files changed during the run"; diff <(echo "$before") <(echo "$after") | head -6; exit 1
fi
if [ ! -f "$tmp/rc" ]; then
  echo "TEST_FAIL $step: the nested compositor ended without running the test (exit $wait_rc; kwin output: $(head -c 300 "$tmp/kwin.log" | tr '\n' ' '))"; exit 1
fi
[ -f "$tmp/out.log" ] && grep -E '^(MPL-|SKIP |INFO |TEST_)' "$tmp/out.log" | cut -c1-200
rc=$(cat "$tmp/rc")
if [ "$rc" = 97 ]; then echo "TEST_FAIL $step: $(head -c 300 "$tmp/out.log")"; exit 1; fi
if grep -q '^TEST_PASS' "$tmp/out.log" && [ "$rc" = 0 ]; then echo "kwin-wayland $scale $mode: dpr $want, real KWin files untouched, TEST_PASS"; exit 0; fi
echo "TEST_FAIL $step (exit $rc): $(grep -m1 '^TEST_FAIL' "$tmp/out.log" | cut -c1-250)"; exit 1
