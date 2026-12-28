#!/usr/bin/env bash
# gate-parallel.sh: the full gate in parallel. Same checks as `./test.sh --headless --no-cache`, spread over N shard worktrees.
#   scripts/gate-parallel.sh [-j N] [--dry-run] [--clean]
# Each shard is a plain `./test.sh --headless --no-cache --only <list>` in its own git worktree of HEAD, so the step runner, the retry list, the known findings and the per-step checks are the
# same code as the sequential gate. scripts/gate-plan.mjs plans the lists (plan) and merges the shard outputs into one gate output with one SUMMARY (merge).
#   -j N        N shards (1-12). Default (scripts/gate-plan.mjs shards): at most 10, one per 3 threads, one per 6 GiB of RAM. EVECYNO_GATE_SHARDS=N does the same as -j.
#   --dry-run   print the plan (shard count, memory per shard, the step list of each shard) and run nothing.
#   --clean     remove the shard worktrees (about 2 GB each) and exit.
# No shard has a CPU limit. Each gets EVECYNO_TEST_MEMMAX=<min(16G, 0.75 x MemTotal / N)> unless EVECYNO_TEST_MEMMAX is set (then that value, per shard), so the total stays inside the machine.
# Shard worktrees: ${EVECYNO_GATE_SHARDS_DIR:-$HOME/.cache/eve-cyno-gate-shards}/<checkout name>-<8 hex of its path>/s<i>, reused between runs: before each run a checkout of HEAD and
# `git clean -ffdx` (host/node_modules stays, so npm ci runs only when the lockfile changed). node_modules is never shared between worktrees.
# The gate tests the commit HEAD: a tracked change is refused (exit 2); commit first. A full gate needs the memory cap like test.sh does (EVECYNO_NO_CAP=1 runs without it on purpose).
# Output: the merged gate output on stdout (FAIL/FLAKY/KNOWN-FAIL/FIXED-KNOWN lines, SLOWEST, SUMMARY); tmp/gate-parallel/last/ holds plan.tsv, s<i>.out, s<i>.err, s<i>.rc, timings.tsv (the
# next plan starts from these timings, then from scripts/gate-timings.tsv) and merged.out. Exit code as test.sh: 0 green, 1 a FAIL or FIXED-KNOWN, 2 nothing ran or refused.
# QUIET_STEPS (scripts/gate-plan.mjs: their limits measure time) are in no shard: they run after the shards, alone in s0 (output quiet.out), and are part of the merge.
# Red steps (at most 5 that --only can name; more is a broken build) run once more, together and alone, in s0 (output alone.out; first logs red-logs/<shard>-<step>.log, second red-logs/<step>.alone.log): green alone is FLAKY, not FAIL. The token and name scans run again over the alone run's logs. The summary block names every FLAKY step, and each case is a line of
# ${EVECYNO_GATE_FLAKY_LOG:-${XDG_STATE_HOME:-$HOME/.local/state}/eve-cyno/gate-flaky.tsv}. EVECYNO_NO_RETRY=1 turns it off.
# One run at a time per checkout (tmp/.gate-parallel.lock). Ctrl+C, TERM and HUP stop every shard, its step processes and its test scope (130 / 143 / 129).
# EVECYNO_GATE_GRACE=<s> (default 25) is how long a stopped shard has to exit before it is killed.
set -uo pipefail
cd "$(dirname "$(readlink -f "$0")")/.." || exit 2
ROOT=$PWD
die() { echo "gate-parallel: $*" >&2; exit 2; }

JOBS="" DRY=0 CLEAN=0 NIGHTLY=()
while [ $# -gt 0 ]; do
  case $1 in
    -j) [ $# -ge 2 ] || die "-j needs a number"; JOBS=$2; shift 2 ;;
    -j*) JOBS=${1#-j}; shift ;;
    --dry-run) DRY=1; shift ;;
    --clean) CLEAN=1; shift ;;
    --nightly) NIGHTLY=(--nightly); shift ;;  # passed to every shard: test.sh --nightly
    -h|--help) sed -n '2,/^set /p' "$0" | sed '$d'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[ -n "$JOBS" ] || JOBS=${EVECYNO_GATE_SHARDS:-}

NPROC=$(nproc 2>/dev/null || echo 4)
# EVECYNO_GATE_MEMTOTAL_KB overrides /proc/meminfo (selftest); 0: unknown
MEMKB=${EVECYNO_GATE_MEMTOTAL_KB:-$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null)}
case $MEMKB in ''|*[!0-9]*) MEMKB=0 ;; esac
if [ -n "$JOBS" ]; then N=$(node scripts/gate-plan.mjs shards --nproc "$NPROC" --mem-kb "$MEMKB" -j "$JOBS") || exit 2
else N=$(node scripts/gate-plan.mjs shards --nproc "$NPROC" --mem-kb "$MEMKB") || exit 2; fi
if [ -n "${EVECYNO_TEST_MEMMAX:-}" ]; then MEMMAX=$EVECYNO_TEST_MEMMAX
elif (( MEMKB > 0 )); then # min(16G, 0.75 x MemTotal / N) in MiB
  MEMMB=$(( MEMKB * 3 / 4 / 1024 / N )); (( MEMMB < 16384 )) || MEMMB=16384; (( MEMMB >= 1024 )) || MEMMB=1024
  MEMMAX=${MEMMB}M
else MEMMAX=16G; fi

HASH=$(printf '%s' "$ROOT" | sha256sum | cut -c1-8)
BASE=${EVECYNO_GATE_SHARDS_DIR:-$HOME/.cache/eve-cyno-gate-shards}/$(basename "$ROOT")-$HASH
LAST=$ROOT/tmp/gate-parallel/last
GRACE=${EVECYNO_GATE_GRACE:-25}
# industry-wasm-build defaults EVE_CYNO_DATA to <checkout>/../eve-cyno-data; a shard root is $BASE/s<i>, so that default misses. Resolve it once from this checkout, absolute, unless the caller set it.
DATA_DIR=${EVE_CYNO_DATA:-$(cd "$ROOT/.." && pwd)/eve-cyno-data}

plan_text() { # the plan for N shards, from the last parallel run's timings first
  local t=(); [ -s "$1" ] && t=(--timings "$1")
  node scripts/gate-plan.mjs plan --shards "$N" "${t[@]}"
}

if (( DRY )); then
  echo "gate-parallel: $N shards, MemoryMax ${MEMMAX} each, no CPU limit (nproc $NPROC); shard worktrees $BASE/s0..s$((N - 1))"
  echo "gate-parallel: plan (shard, predicted seconds, --only list):"
  plan_text "$LAST/timings.tsv" || exit 2
  echo "gate-parallel: after the shards, alone in s0: $(node scripts/gate-plan.mjs quiet)"
  exit 0
fi

command -v flock >/dev/null || die "flock is not installed (util-linux)"
mkdir -p "$ROOT/tmp"
exec 9>"$ROOT/tmp/.gate-parallel.lock"
flock -n 9 || die "another gate-parallel run holds tmp/.gate-parallel.lock"

if (( CLEAN )); then
  git worktree prune
  for d in "$BASE"/s*; do
    [ -d "$d" ] || continue
    git worktree remove --force "$d" 2>/dev/null || rm -rf -- "$d"
  done
  git worktree prune
  rmdir "$BASE" 2>/dev/null
  echo "gate-parallel: removed the shard worktrees under $BASE"
  exit 0
fi

# The gate tests HEAD, so edits to tracked files would not be tested: refuse. Untracked files are not part of HEAD either: listed.
[ -z "$(git status --porcelain --untracked-files=no)" ] || die "tracked changes in $ROOT; commit first (the gate tests the commit HEAD)"
untracked=$(git status --porcelain --untracked-files=normal | sed -n 's/^?? //p' | head -n 5)
[ -z "$untracked" ] || echo "info untracked (not in HEAD, not tested): $(echo "$untracked" | paste -sd' ')"
. scripts/test-args.sh
cap_why=$(cap_reason)
if [ -n "$cap_why" ]; then
  echo "info cap: running without a memory cap ($cap_why)"
  [ -n "${EVECYNO_NO_CAP:-}" ] || die "a full gate needs the memory cap (a runaway test can take the desktop session); start it from a session with a systemd user manager, or set EVECYNO_NO_CAP=1 to run uncapped on purpose"
fi
HEAD_SHA=$(git rev-parse HEAD) || exit 2

# ---- shard worktrees -----------------------------------------------------------------------------------------------------
mkdir -p "$BASE" || die "cannot create $BASE"
git worktree prune
for ((i = 0; i < N; i++)); do
  d=$BASE/s$i
  if [ -e "$d/.git" ]; then
    git -C "$d" checkout -qf --detach "$HEAD_SHA" && git -C "$d" clean -ffdxq -e host/node_modules || die "cannot update the shard worktree $d"
  else
    rm -rf -- "$d"
    git worktree add -q -f --detach "$d" "$HEAD_SHA" || die "cannot create the shard worktree $d"
  fi
done

# ---- plan ------------------------------------------------------------------------------------------------------------------
mkdir -p "$LAST"
prev=$(mktemp "${TMPDIR:-/tmp}/evecyno-gate-timings.XXXXXX"); cp -f "$LAST/timings.tsv" "$prev" 2>/dev/null || : >"$prev"
rm -f -- "$LAST"/s*.out "$LAST"/s*.err "$LAST"/s*.rc "$LAST"/s*.pid "$LAST"/plan.tsv "$LAST"/timings.tsv "$LAST"/merged.out
rm -rf -- "$LAST"/alone.out "$LAST"/alone.err "$LAST"/alone.rc "$LAST"/alone.pid "$LAST"/quiet.out "$LAST"/quiet.err "$LAST"/quiet.rc "$LAST"/quiet.pid "$LAST"/red-logs "$LAST"/s0-before-quiet
if ! plan_text "$prev" >"$LAST/plan.tsv"; then rm -f -- "$prev"; die "the plan failed"; fi
rm -f -- "$prev"
echo "gate-parallel: $N shards, MemoryMax ${MEMMAX} each, head ${HEAD_SHA:0:12}, worktrees $BASE"

# ---- run -------------------------------------------------------------------------------------------------------------------
PIDS=() # the wrapper pid of each shard (the setsid process; the shard's own pid is in s<i>.pid)
TAGS=() # the runs stop_shards stops: s<i> for each shard, later "quiet" (QUIET_STEPS) and "alone" (the second run of the red steps)
for ((i = 0; i < N; i++)); do TAGS[i]=s$i; done
shard_pid() { [ -e "$LAST/$1.rc" ] || cat "$LAST/$1.pid" 2>/dev/null; } # shard_pid <tag>: its pid, empty for a run that already ended (its pid may be reused by now)
stop_shards() { # stop_shards: TERM to every run's process group, KILL after the grace period, then its test scope. Only running ones: an ended one has its <tag>.rc.
  local i p t n=${#TAGS[@]}
  local -a pids=()
  for ((i = 0; i < n; i++)); do pids[i]=$(shard_pid "${TAGS[i]}"); done
  for ((i = 0; i < n; i++)); do p=${pids[i]}; [ -n "$p" ] && kill -TERM -- "-$p" 2>/dev/null; done
  for ((t = 0; t < GRACE * 10; t++)); do
    local alive=0
    for ((i = 0; i < n; i++)); do p=${pids[i]}; [ -n "$p" ] && kill -0 -- "-$p" 2>/dev/null && alive=1; done
    (( alive )) || break
    sleep 0.1
  done
  for ((i = 0; i < n; i++)); do p=${pids[i]}; [ -n "$p" ] && kill -KILL -- "-$p" 2>/dev/null; done
  # test.sh moves itself into a systemd scope named evecyno-test-<its pid>-*: stopping the parent does not stop the scope, so stop it by name.
  if command -v systemctl >/dev/null 2>&1; then
    for ((i = 0; i < n; i++)); do
      p=${pids[i]}; [ -n "$p" ] || continue
      for u in $(systemctl --user list-units --all --plain --no-legend "evecyno-test-$p-*.scope" 2>/dev/null | awk '{print $1}'); do
        systemctl --user kill --signal=SIGKILL "$u" 2>/dev/null; systemctl --user stop "$u" 2>/dev/null
      done
    done
  fi
}
on_signal() { trap '' INT TERM HUP; echo "gate-parallel: interrupted: stopping every shard and its test scope" >&2; stop_shards; exit "$1"; }
trap_signals() { trap 'on_signal 130' INT; trap 'on_signal 143' TERM; trap 'on_signal 129' HUP; }
# start_run <tag> <shard> <list>: test.sh --only <list> in the shard worktree, in the background; output, rc and pid under <tag>. Sets RUN_PID.
start_run() {
  local t once=()
  [ "$1" != alone ] || once=(EVECYNO_NO_RETRY=1) # a red step is run again once, never twice
  # setsid: a shard of its own session, so one signal to its group reaches the step processes too. The shard writes its pid and execs test.sh, so the pid is the one test.sh names its scope after.
  # 9>&-: the shard (and the Xvfb and openbox of its headless.sh, which outlive a kill) must not hold the gate lock. env -u EVECYNO_CAPPED: a shard makes its own memory-capped scope even when the caller runs capped. EVE_CYNO_DATA: the absolute data checkout (DATA_DIR above).
  # rc: the subshell writes <tag>.rc the moment the run ends, so stop_shards can tell a finished shard from a running one.
  { setsid -w env -u EVECYNO_CAPPED "EVE_CYNO_DATA=$DATA_DIR" "EVECYNO_TEST_MEMMAX=$MEMMAX" ${once[@]+"${once[@]}"} bash -c 'echo $$ >"$1"; cd "$2" && exec ./test.sh --headless --no-cache --only "$3" "${@:4}"' _ "$LAST/$1.pid" "$BASE/$2" "$3" ${NIGHTLY[@]+"${NIGHTLY[@]}"} >"$LAST/$1.out" 2>"$LAST/$1.err" 9>&-; echo $? >"$LAST/$1.rc"; } &
  RUN_PID=$!
  for ((t = 0; t < 100; t++)); do [ -s "$LAST/$1.pid" ] && break; sleep 0.05; done
}
trap_signals

START=$SECONDS
for ((i = 0; i < N; i++)); do
  list=$(awk -F'\t' -v s="s$i" '$1 == s { print $3 }' "$LAST/plan.tsv")
  [ -n "$list" ] || { echo "gate-parallel: the plan has no list for s$i" >&2; on_signal 2; }
  start_run "s$i" "s$i" "$list"
  PIDS[i]=$RUN_PID
done
for ((i = 0; i < N; i++)); do wait "${PIDS[i]}"; done
trap - INT TERM HUP

# run_alone <tag> <list>: one more run in s0 after the shards, nothing else running; a signal stops it like a shard.
run_alone() {
  TAGS=("$1")
  trap_signals
  start_run "$1" s0 "$2"
  wait "$RUN_PID"
  trap - INT TERM HUP
}

# save_red_logs <tag> <worktree>: the logs of the FAIL and FLAKY steps of that run into red-logs/, before a later run in s0 overwrites them.
save_red_logs() {
  local verdict step logs=$BASE/$2/tmp/test-logs
  mkdir -p "$LAST/red-logs"
  while read -r verdict step _; do
    step=${step%:}
    case $verdict in
      FAIL) [ ! -f "$logs/$step.log" ] || cp -p -- "$logs/$step.log" "$LAST/red-logs/$1-$step.log" ;;
      FLAKY) [ ! -f "$logs/$step.try1.log" ] || cp -p -- "$logs/$step.try1.log" "$LAST/red-logs/$1-$step.log"
             [ ! -f "$logs/$step.log" ] || cp -p -- "$logs/$step.log" "$LAST/red-logs/$1-$step.retry.log" ;;
    esac
  done < <(grep -E '^(FAIL|FLAKY) ' "$LAST/$1.out")
  rmdir "$LAST/red-logs" 2>/dev/null || :
}
for ((i = 0; i < N; i++)); do save_red_logs "s$i" "s$i"; done

# ---- the quiet steps -------------------------------------------------------------------------------------------------------
# Their limits measure time, so they run now, alone. The run is in s0 and moves its .run-start, so the whole-run scans would no longer see what s0's shard logged:
# keep a copy of what they read (mtimes kept).
quiet=$(node scripts/gate-plan.mjs quiet) || exit 2
before=$LAST/s0-before-quiet
mkdir -p "$before"
(
  cd "$BASE/s0" || exit 1
  shopt -s nullglob
  files=(tmp/.run-star[t] tmp/test-logs/*.log tmp/electron-user-data/logs/eve-cyno.log* tmp/*/electron/logs/eve-cyno.log*)
  (( ${#files[@]} == 0 )) || cp -p --parents -- "${files[@]}" "$before/"
) || die "cannot keep the logs of s0 before the quiet steps"
echo "gate-parallel: running alone, after the shards: $quiet"
run_alone quiet "$quiet"
save_red_logs quiet s0

# ---- merge -----------------------------------------------------------------------------------------------------------------
{
  for ((i = 0; i < N; i++)); do echo "info shard s$i: $BASE/s$i/tmp/test-logs (rc $(cat "$LAST/s$i.rc"), output $LAST/s$i.out)"; done
  echo "info quiet: $quiet alone in s0 (rc $(cat "$LAST/quiet.rc"), output $LAST/quiet.out; s0's shard logs from before it: $before)"
} | tee "$LAST/merged.out"
node scripts/gate-plan.mjs merge --dir "$LAST" --roots "$BASE" --s0-before "$before" --checkout "$ROOT" --head "$HEAD_SHA" --elapsed "$(( SECONDS - START ))" | tee -a "$LAST/merged.out"
rc=${PIPESTATUS[0]}
[ "$rc" = 1 ] && [ "${EVECYNO_NO_RETRY:-}" != 1 ] || exit "$rc"

# ---- the red steps once more, alone ----------------------------------------------------------------------------------------
red=$(node scripts/gate-plan.mjs red --dir "$LAST") && [ -n "$red" ] || exit "$rc"
list=$(cut -f2 <<<"$red" | paste -sd,)
echo "gate-parallel: running the red steps once more, alone: $list" | tee -a "$LAST/merged.out"
run_alone alone "$list"
for step in ${list//,/ }; do
  [ ! -f "$BASE/s0/tmp/test-logs/$step.log" ] || { mkdir -p "$LAST/red-logs" && cp -p -- "$BASE/s0/tmp/test-logs/$step.log" "$LAST/red-logs/$step.alone.log"; }
done
node scripts/gate-plan.mjs after-alone --dir "$LAST" --roots "$BASE" --s0-before "$before" --checkout "$ROOT" --head "$HEAD_SHA" | tee -a "$LAST/merged.out"
exit "${PIPESTATUS[0]}"
