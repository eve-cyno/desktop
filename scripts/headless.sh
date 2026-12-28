#!/usr/bin/env bash
# Run a command on a private Xvfb display with openbox, so a GUI test never opens a window on the user's desktop.
#   scripts/headless.sh <command...>
# Linux only. Needs Xvfb, openbox and xprop. Picks a free display number in 90-199, starts Xvfb (2560x1440x24, no TCP; with -crtcs 1@2560x1440 when Xvfb knows it: 26.1 defaults the RandR CRTC to 1280x1024, so Electron would see a 1280x1024 monitor) and
# openbox on it, runs the command with DISPLAY=:<n>, EVECYNO_HEADLESS=1 and EVECYNO_HEADLESS_XVFB_PID (the proof test.sh checks;
# the session D-Bus and the rest of the caller's environment stay), and always stops the openbox and Xvfb it started. Exit code = the command's.
set -uo pipefail
[ $# -gt 0 ] || { echo "usage: scripts/headless.sh <command...>" >&2; exit 2; }
for t in Xvfb openbox xprop; do
  command -v "$t" >/dev/null || { echo "headless.sh: $t is not installed" >&2; exit 2; }
done

XVFB_PID="" WM_PID="" CMD_PID="" N=""
lock_pid() { [ -r "/tmp/.X${1}-lock" ] && tr -dc '0-9' <"/tmp/.X${1}-lock" 2>/dev/null; } # the PID an Xvfb wrote into its display lock
# stop_pid <pid> <limit in 0.2 s steps>: TERM, wait that long, then KILL; reaps it. Called once per PID, which the caller then clears.
stop_pid() {
  local pid=$1 i
  kill -TERM "$pid" 2>/dev/null
  for ((i = 0; i < $2; i++)); do kill -0 "$pid" 2>/dev/null || break; sleep 0.2; done
  kill -0 "$pid" 2>/dev/null && kill -KILL "$pid" 2>/dev/null
  wait "$pid" 2>/dev/null
}
cleanup() {
  trap '' INT TERM HUP
  trap - EXIT
  # The command first (bounded wait: nothing it started may outlive the display it draws on), then openbox, then Xvfb.
  if [ -n "$CMD_PID" ]; then stop_pid "$CMD_PID" 25; CMD_PID=""; fi
  if [ -n "$WM_PID" ]; then stop_pid "$WM_PID" 10; WM_PID=""; fi
  if [ -n "$XVFB_PID" ]; then
    local own=$XVFB_PID
    stop_pid "$own" 10; XVFB_PID=""
    # Xvfb removes its own lock and socket on a clean stop; after a KILL it cannot. Remove them only while the lock still names
    # the Xvfb we started: once another runner took the number, the lock and the socket are its.
    if [ -n "$N" ] && [ "$(lock_pid "$N")" = "$own" ]; then rm -f "/tmp/.X${N}-lock" "/tmp/.X11-unix/X${N}" 2>/dev/null; fi
  fi
}
on_signal() { cleanup; exit "$1"; } # cleanup drops the EXIT trap, so it runs once
trap cleanup EXIT
trap 'on_signal 130' INT
trap 'on_signal 143' TERM
trap 'on_signal 129' HUP

# The screen size lives here only, so -screen and -crtcs cannot drift. Xvfb 21.1 exits on an unknown option, so -crtcs is added only when -help lists it.
SCREEN=2560x1440
CRTCS=()
Xvfb -help 2>&1 | grep -q -- '-crtcs' && CRTCS=(-crtcs "1@$SCREEN")

start_xvfb() {
  local n
  for n in $(seq 90 199); do
    [ -e "/tmp/.X${n}-lock" ] && continue
    [ -e "/tmp/.X11-unix/X${n}" ] && continue
    Xvfb ":$n" -screen 0 "${SCREEN}x24" "${CRTCS[@]}" -nolisten tcp >/dev/null 2>&1 &
    XVFB_PID=$!
    N=$n
    for _ in $(seq 1 100); do
      kill -0 "$XVFB_PID" 2>/dev/null || break
      held=$(lock_pid "$n"); [ -n "$held" ] && [ "$held" != "$XVFB_PID" ] && break # another runner holds the number: take the next one at once
      # Adopt the display only when its lock names the Xvfb we started: a second Xvfb for the same number waits for the lock while
      # the first one answers, and must not be mistaken for ours.
      [ "$(lock_pid "$n")" = "$XVFB_PID" ] && DISPLAY=":$n" xprop -root >/dev/null 2>&1 && return 0
      sleep 0.1
    done
    # lost a race for this number (or Xvfb died): try the next one, only reaping what we started
    kill -KILL "$XVFB_PID" 2>/dev/null; wait "$XVFB_PID" 2>/dev/null
    [ "$(lock_pid "$n")" = "$XVFB_PID" ] && rm -f "/tmp/.X${n}-lock" "/tmp/.X11-unix/X${n}" 2>/dev/null
    XVFB_PID="" N=""
  done
  return 1
}
start_xvfb || { echo "headless.sh: no free display in 90-199 (or Xvfb does not start)" >&2; exit 2; }

# No session management: the caller's SESSION_MANAGER points at the user's desktop session, which this window manager must not join.
env -u SESSION_MANAGER DISPLAY=":$N" openbox --sm-disable >/dev/null 2>&1 &
WM_PID=$!
ok=0
for _ in $(seq 1 100); do
  kill -0 "$WM_PID" 2>/dev/null || break
  wmid=$(DISPLAY=":$N" xprop -root _NET_SUPPORTING_WM_CHECK 2>/dev/null)
  case $wmid in *"window id #"*) ok=1; break ;; esac
  sleep 0.1
done
(( ok )) || { echo "headless.sh: openbox did not come up on :$N" >&2; exit 2; }

# Xvfb parks the pointer at the screen centre, where it would sit on a toast or a card and hold it open (a hover pauses its
# timer); a real desktop has the pointer elsewhere. Park it in the top left corner.
command -v xdotool >/dev/null && DISPLAY=":$N" xdotool mousemove 0 0 2>/dev/null
echo "HEADLESS :$N"
env -u SESSION_MANAGER -u WAYLAND_DISPLAY DISPLAY=":$N" EVECYNO_HEADLESS=1 EVECYNO_HEADLESS_XVFB_PID="$XVFB_PID" "$@" &
CMD_PID=$!
wait "$CMD_PID"; rc=$?
CMD_PID=""
exit "$rc"
