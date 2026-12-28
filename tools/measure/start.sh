#!/usr/bin/env bash
# Usage: start.sh <runs> <command...> — time from exec to the command's "READY <epoch_ms>" stdout line.
# Pass the app binary itself (not `npx`/wrappers), so the measured time is the app's own startup.
# Prints "run=<i> startup_ms=timeout" when READY never appears. Env START_WAIT_TENTHS (default 300) = wait in 0.1 s steps.
set -uo pipefail
runs=$1; shift
wait_steps=${START_WAIT_TENTHS:-300}
log=""; pid=""
cleanup() {
  if [ -n "$pid" ]; then kill -- "-$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; pid=""; fi
  if [ -n "$log" ]; then rm -f "$log"; log=""; fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM
for i in $(seq "$runs"); do
  log=$(mktemp)
  t0=$(date +%s%3N)
  setsid "$@" >"$log" 2>&1 &
  pid=$!
  for _ in $(seq "$wait_steps"); do grep -q '^READY ' "$log" && break; sleep 0.1; done
  ready=$(grep -m1 '^READY ' "$log" | awk '{print $2}' || true)
  if [ -n "$ready" ]; then echo "run=$i startup_ms=$((ready - t0))"; else echo "run=$i startup_ms=timeout"; fi
  cleanup
  sleep 2
done
