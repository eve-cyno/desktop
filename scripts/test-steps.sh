#!/usr/bin/env bash
# The step runner of test.sh, sourced: functions only. Moved out of test.sh unchanged so scripts/selftest-test-runner.mjs can drive it with stub commands.
# Reads the caller's LOGS LIMIT BUILD_LIMIT GO_LIMIT STEP_LIMIT SEL_ALL SEL_STEPS CHANGED ONLY, sets STEP_PID (the caller owns the traps) and calls the caller's known_re.

steps_init() { # call once, after LOGS exists: counters, the timing file and the clock
  n_unsel=0
  n_pass=0 n_fail=0 n_known=0 n_fixed=0 n_skip=0 n_perf=0 n_flaky=0
  TIMINGS=$LOGS/timings.tsv; : >"$TIMINGS"
  T_START=$(now_ms) T_LAST=$T_START
}

# The perf tier: a step of PERF_STEPS runs only under --perf or when --only names it; the default run and --changed leave it out.
perf_tier_skips() { (( ! ONLY && ! PERF )) && [[ $PERF_STEPS == *" $1 "* ]]; }
sel_has() { perf_tier_skips "$1" && return 1; (( SEL_ALL )) || [[ $SEL_STEPS == *" $1 "* ]]; } # sel_has <step>: like sel_ok, silent
sel_ok() { # sel_ok <step>: 0 when the step runs; else counts it (and under --changed prints the SKIP line)
  if perf_tier_skips "$1"; then echo "SKIP $1: the --perf tier (./test.sh --perf runs it)"; n_perf=$((n_perf + 1)); return 1; fi
  (( SEL_ALL )) && return 0
  [[ $SEL_STEPS == *" $1 "* ]] && return 0
  (( CHANGED )) && echo "SKIP $1: not selected by --changed"
  n_unsel=$((n_unsel + 1)); return 1
}

# ---- per-step timing -------------------------------------------------------------------------------------------------
# A step's time is what passed since the previous verdict (its own run plus any setup between them). tick <step> <verdict> prints "TIME <step> <s>".
now_ms() { local t=${EPOCHREALTIME:-}; if [ -n "$t" ]; then echo $(( ${t//[^0-9]/} / 1000 )); else echo $(( $(date +%s) * 1000 )); fi; }
tick() {
  local t=$(now_ms) ms; ms=$((t - T_LAST)); T_LAST=$t
  (( ms >= 0 )) || ms=0 # wall clock: an NTP step or a clock change must not print a negative time
  printf 'TIME %s %d.%03d\n' "$1" $((ms / 1000)) $((ms % 1000))
  printf '%s\t%d.%03d\t%s\n' "$1" $((ms / 1000)) $((ms % 1000)) "$2" >>"$TIMINGS"
}

pass() { echo "PASS $1"; n_pass=$((n_pass + 1)); tick "$1" PASS; }
fail() { echo "FAIL $1${2:+: $2}"; n_fail=$((n_fail + 1)); tick "$1" FAIL; }
skip_now() { echo "SKIP $1: $2"; n_skip=$((n_skip + 1)); tick "$1" SKIP; } # skip_now <step> <why>: prints and counts whatever the selection (for a name that is no step, such as gui)
skip() { sel_has "$1" || { sel_ok "$1"; return 0; }; skip_now "$1" "$2"; } # skip <step> <why>: a step the selection leaves out is counted by sel_ok (n_unsel, n_perf, the --changed line) and prints no SKIP of its own
# build_fail <step> <what> <log>...: an inline build (not a step of its own) failed, so <step> was not tested: a FAIL, never a SKIP. The line names the logs and shows
# their error lines (else their last lines). A step the selection leaves out gets no FAIL (sel_ok counts it), as with skip.
build_fail() {
  local step=$1 what=$2 l t shown='' names=''; shift 2
  sel_has "$step" || { sel_ok "$step"; return 0; }
  for l in "$@"; do
    names+="${names:+, }$(printf '%s' "$l" | sed "s|^$PWD/|./|")"
    t=$(grep -iE 'error' -- "$l" 2>/dev/null | head -n 2); [ -n "$t" ] || t=$(tail -n 3 -- "$l" 2>/dev/null)
    t=$(printf '%s' "$t" | tr -d '\r' | tr '\n\t' '  ' | sed "s|$PWD|.|g; s|$HOME|~|g")
    shown+=" | $(printf '%s' "$t" | cut -c1-300)"
  done
  fail "$step" "$what build failed ($names)$shown"
}
flaky() { echo "FLAKY $1: failed once ($2), passed on the retry; first log tmp/test-logs/$1.try1.log"; n_flaky=$((n_flaky + 1)); tick "$1" FLAKY; }

# perf_tier_ran: true when a PERF_STEPS step got a PASS, FAIL, FLAKY, KNOWN-FAIL or FIXED-KNOWN row in $TIMINGS (a SKIP is no verdict).
perf_tier_ran() { local n v; while IFS=$'\t' read -r n _ v; do case $PERF_STEPS in *" $n "*) case $v in PASS|FAIL|FLAKY|KNOWN-FAIL|FIXED-KNOWN) return 0 ;; esac ;; esac; done <"$TIMINGS"; return 1; }

rc_note() { case $1 in 124) echo ' (timeout)' ;; 137) echo ' (timeout, killed)' ;; esac; } # rc_note <rc>: the reason suffix of a timeout

kill_group() { # kill_group <pid>: TERM then KILL the process group led by <pid>, only if it still leads one
  local pid=$1
  [ -n "$pid" ] && kill -0 -- "-$pid" 2>/dev/null || return 0 # no such group (the leader is a fresh timeout/setsid, so PGID == PID)
  kill -TERM -- "-$pid" 2>/dev/null
  for _ in 1 2 3 4 5; do kill -0 -- "-$pid" 2>/dev/null || return 0; sleep 0.2; done
  kill -KILL -- "-$pid" 2>/dev/null
}

# exec_step <limit> <log> <cmd...>: sets RC. GNU timeout leads its own process group (PGID == its PID), so the
# step is a background job: the shell stays in `wait` and the signal traps run at once; they kill -$STEP_PID.
exec_step() {
  local limit=$1 log=$2; shift 2
  # Own throwaway secrets file per step (test builds only; the product build strips the variable): no step reaches the OS keychain
  # or another step's file. A command that sets EVECYNO_TEST_SECRETS_FILE itself (env ...) wins.
  local step=${log##*/}; step=${step%.log}
  local sf=${ROOT:-.}/tmp/test-secrets/$step.json
  mkdir -p "${sf%/*}"; rm -f -- "$sf"
  EVECYNO_TEST_SECRETS_FILE=$sf timeout -k 10 "$limit" "$@" >"$log" 2>&1 &
  STEP_PID=$!
  wait "$STEP_PID"; RC=$?
  kill_group "$STEP_PID"; STEP_PID=""   # nothing from this step outlives it
}

# One retry for the steps in RETRY_STEPS (test.sh holds the list): only after a FAIL that is not a timeout or a kill, never after KNOWN-FAIL or FIXED-KNOWN, off with EVECYNO_NO_RETRY=1.
# retry_ok <step>: 0 when the verdict just judged (VERDICT, RC) earns a retry.
# RC >= 124 is a timeout (124), a KILL after the grace period (137, a hang or an OOM kill) or worse: never a flake.
retry_ok() { [ "$VERDICT" = FAIL ] && (( ${RC:-0} < 124 )) && [[ $RETRY_STEPS == *" $1 "* ]] && [ "${EVECYNO_NO_RETRY:-}" != 1 ]; }
# with_retry <step> <attempt-fn> <args...>: run the attempt (it runs the step and judges: VERDICT, REASON), retry once when allowed, then print the verdict (settle).
with_retry() {
  local step=$1 attempt=$2 first=""; shift 2
  "$attempt" "$step" "$@"
  if retry_ok "$step"; then
    first=$REASON
    mv -f -- "$LOGS/$step.log" "$LOGS/$step.try1.log"
    echo "RETRY $step: $first"
    "$attempt" "$step" "$@"
    # A first FAIL is never settled as a softer verdict (KNOWN-FAIL, SKIP, FIXED-KNOWN): the first failure would survive only in the RETRY line.
    case $VERDICT in
      PASS) ;;
      FAIL) REASON="$REASON (the first try failed too: $first)"; first="" ;;
      *) REASON="the retry ended as $VERDICT${REASON:+ ($REASON)}; the first try failed: $first"; VERDICT=FAIL; first="" ;;
    esac
  fi
  # INFO: a test needed a fallback (it raised its window), visible in the run; from the log of the final try
  # A plain step repeats its SKIP lines and a non-zero node:test skip count (TAP "# skip N", spec reporter "ℹ skipped N"; [^ ]+ because Windows PowerShell 5.1 reads logs as ANSI); no INFO lines.
  case $attempt in
    judge_test) grep -E '^(TEST_PARTIAL|INFO |SKIP )' "$LOGS/$step.log" | sed "s/^/  info $step: /" ;;
    *) grep -E '^SKIP |^(# skip|[^ ]+ skipped) [1-9]' "$LOGS/$step.log" | sed "s/^/  info $step: /" ;;
  esac
  if [ -n "$first" ] && [ "$VERDICT" = PASS ]; then flaky "$step" "$first"; VERDICT=FLAKY; else settle "$step"; fi
}
# settle <step>: print and count the judged verdict.
settle() {
  local step=$1
  case $VERDICT in
    PASS) pass "$step" ;;
    SKIP) skip "$step" "$REASON" ;;
    FIXED-KNOWN) echo "FIXED-KNOWN $step: its known finding no longer fails — remove its entry from known_re in test.sh"; n_fixed=$((n_fixed + 1)); tick "$step" FIXED-KNOWN ;;
    KNOWN-FAIL) printf 'KNOWN-FAIL %s: %s\n' "$step" "$REASON"; n_known=$((n_known + 1)); tick "$step" KNOWN-FAIL ;;
    *) fail "$step" "$REASON" ;;
  esac
}

# run <step> <cmd...> / run_long <step> <cmd...> / run_go <step> <cmd...> (GO_LIMIT): plain command step, PASS on exit 0; returns 0 on PASS.
# A step that --changed did not select returns 0 here (its SKIP line is already printed): `if run_long X; then ...` branches therefore continue; every step in them is gated too.
judge_lim() { # judge_lim <step> <cmd...>: runs the step under LIM, sets VERDICT and REASON
  local step=$1; shift
  exec_step "$LIM" "$LOGS/$step.log" "$@"
  if [ $RC = 0 ]; then
    # A selftest also needs its end line: a promise that never settles drains the event loop and the script exits 0.
    if [[ $step == selftest-* ]] && [ "$(grep -cE "^SELFTEST OK ${step#selftest-} ([1-9][0-9]* checks|0 checks: .+)$" "$LOGS/$step.log")" != 1 ]; then
      VERDICT=FAIL REASON="no end marker; last lines: $(tail -n 3 "$LOGS/$step.log" | tr '\n' ' ' | cut -c1-400)"
    else VERDICT=PASS REASON=""; fi
    return
  fi
  # Name the failing checks too: a selftest prints its FAIL lines before the closing summary, outside the last three lines.
  VERDICT=FAIL REASON="exit $RC$(rc_note $RC); $(grep -m5 '^FAIL' "$LOGS/$step.log" | cut -c1-300 | tr '\n' ' ')last lines: $(tail -n 3 "$LOGS/$step.log" | tr '\n' ' ' | cut -c1-400)"
}
run_lim() {
  local limit=$1 step=$2; shift 2
  sel_ok "$step" || return 0
  LIM=$limit with_retry "$step" judge_lim "$@"
  [ "$VERDICT" != FAIL ]
}
run() { run_lim "$LIMIT" "$@"; }
run_long() { run_lim "$BUILD_LIMIT" "$@"; }
run_go() { run_lim "${GO_LIMIT:-$BUILD_LIMIT}" "$@"; } # the go test steps

# run_test <step> <cmd...>: an app test mode that prints TEST_PASS / TEST_FAIL <reason> / TEST_PARTIAL <list>.
judge_test() { # judge_test <step> <cmd...>: runs the step, sets VERDICT (PASS FAIL KNOWN-FAIL FIXED-KNOWN SKIP) and REASON
  local step=$1; shift
  local log=$LOGS/$step.log
  exec_step "${STEP_LIMIT:-$LIMIT}" "$log" "$@"
  local rc=$RC
  local reason; reason=$(grep '^TEST_FAIL' "$log" | sed 's/^TEST_FAIL *//; s/[[:space:]]*$//' | paste -sd'\n' | sed 's/ | /\n/g' | paste -sd'|' | sed 's/|/ | /g')
  local has_pass=0 has_fail=0 skipped
  grep -q '^TEST_PASS' "$log" && has_pass=1
  grep -q '^TEST_FAIL' "$log" && has_fail=1
  if (( has_pass && ! has_fail )) && [ $rc = 0 ]; then
    if [ "$(known_re "$step")" != '^$.' ]; then VERDICT=FIXED-KNOWN REASON=""
    elif skipped=$(grep -m1 "^SKIP $step: " "$log"); [ -n "$skipped" ]; then VERDICT=SKIP REASON=${skipped#SKIP "$step": } # the mode ran nothing and said why
    else VERDICT=PASS REASON=""; fi
    return
  fi
  if (( ! has_fail )); then
    VERDICT=FAIL
    if (( has_pass )); then REASON="TEST_PASS but exit $rc$(rc_note $rc)"
    else REASON="exit $rc$(rc_note $rc), no TEST_PASS/TEST_FAIL; last lines: $(tail -n 3 "$log" | tr '\n' ' ' | cut -c1-400)"; fi
    return
  fi
  local re unknown=0 known=0 f; re=$(known_re "$step")
  while IFS= read -r f; do
    [ -z "$f" ] && continue
    if [[ $f =~ $re ]]; then known=$((known + 1)); else unknown=$((unknown + 1)); fi
  done < <(printf '%s\n' "$reason" | sed 's/ | /\n/g')
  if (( unknown == 0 && known > 0 )) && [ $rc = 1 ]; then VERDICT=KNOWN-FAIL REASON=$reason
  else VERDICT=FAIL REASON="${reason:-(empty TEST_FAIL)}$([ $rc != 1 ] && echo " (exit $rc$(rc_note $rc))")"; fi
}
run_test() {
  local step=$1; shift
  sel_ok "$step" || return 0
  with_retry "$step" judge_test "$@"
}
