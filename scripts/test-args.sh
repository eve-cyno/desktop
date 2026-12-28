# Sourced by test.sh (and by scripts/selftest-test-runner.mjs): the flag parser. Defines functions only; no side effects but the variables.
# parse_test_args "$@" sets want_unit want_gui want_headless want_desktop CHANGED CHANGED_BASE NO_CACHE LIST HELP ONLY ONLY_LIST PERF AGAIN NIGHTLY.
# --only <list> sets ONLY and ONLY_LIST; --desktop sets want_desktop.
# CHANGED_BASE empty means "choose the base". On a bad argument it prints "test.sh: <reason>" to stderr and returns 2.
parse_test_args() {
  want_unit=0 want_gui=0 want_headless=0 want_desktop=0 CHANGED=0 CHANGED_BASE="" NO_CACHE=0 LIST=0 HELP=0 ONLY=0 ONLY_LIST="" PERF=0 AGAIN=0 NIGHTLY=0
  [ -n "${TEST_NO_CACHE:-}" ] && [ "$TEST_NO_CACHE" != 0 ] && NO_CACHE=1
  local a
  while [ $# -gt 0 ]; do
    a=$1; shift
    case $a in
      --changed) CHANGED=1; if [ $# -gt 0 ] && [[ $1 != -* ]]; then CHANGED_BASE=$1; shift; fi ;;
      --no-cache) NO_CACHE=1 ;;
      --unit) want_unit=1 ;;
      --gui) want_gui=1 ;;
      --headless) want_headless=1 ;;
      --list) LIST=1 ;;
      --desktop) want_desktop=1 ;;
      --perf) PERF=1 ;;
      --again) AGAIN=1 ;;
      --nightly) NIGHTLY=1 ;;
      --only)
        if [ $# -eq 0 ] || [[ $1 == -* ]] || [ -z "$1" ]; then echo "test.sh: --only needs a step list (a,b,c*)" >&2; return 2; fi
        ONLY=1 ONLY_LIST=$1; shift ;;
      -h|--help) HELP=1 ;;
      *) echo "test.sh: unknown flag: $a" >&2; return 2 ;;
    esac
  done
  if (( CHANGED && ONLY )); then echo "test.sh: --changed and --only cannot be combined" >&2; return 2; fi
  if (( ONLY && (want_unit || want_gui) )); then echo "test.sh: --only picks its groups itself; drop --unit/--gui" >&2; return 2; fi
  if (( PERF && (CHANGED || ONLY) )); then echo "test.sh: the perf tier cannot be combined with --changed or --only" >&2; return 2; fi
  if (( PERF && (want_unit || want_gui) )); then echo "test.sh: the perf tier picks its groups itself; drop --unit/--gui" >&2; return 2; fi
  if (( want_desktop && want_headless )); then echo "test.sh: --desktop and --headless exclude each other" >&2; return 2; fi
  return 0
}

# only_groups "<SEL_STEPS>" "<step list>": the unit group when a selected step comes before fake-eve in the list, the GUI group when one comes at or after it.
only_groups() {
  local sel=$1 gui=0 n
  for n in $2; do
    [ "$n" = fake-eve ] && gui=1
    [[ $sel == *" $n "* ]] || continue
    if (( gui )); then want_gui=1; else want_unit=1; fi
  done
}

# finish_flags: both groups when neither is set; --changed and --only run the GUI group headless unless --desktop (or --headless) says otherwise.
finish_flags() {
  if (( want_unit + want_gui == 0 )); then want_unit=1 want_gui=1; fi
  if (( (CHANGED || ONLY) && want_gui && ! want_desktop && ! want_headless )); then want_headless=1; fi
}

# cap_reason: prints why this run cannot be put in a memory-capped systemd scope; prints nothing when it can (test.sh re-runs itself in one).
cap_reason() {
  if [ -n "${EVECYNO_NO_CAP:-}" ]; then echo "EVECYNO_NO_CAP is set"
  elif ! command -v systemd-run >/dev/null 2>&1; then echo "systemd-run is not installed"
  elif ! systemctl --user is-active --quiet default.target 2>/dev/null; then echo "no systemd user manager is running"
  fi
  return 0
}

# is_full_run: 0 iff this is a full run (both groups; not --changed, not --only, not the perf tier): the only kind that may record the last-green stamp. Call after finish_flags.
is_full_run() { (( want_unit && want_gui && ! CHANGED && ! ONLY && ! PERF )); }

# green_ok: 0 iff this run may record the last-green stamp: a full run (is_full_run), the GUI steps really ran (gui_ran), nothing failed, nothing newly fixed,
# something passed (a FLAKY pass counts). Known-fails do not block. Reads the counters of scripts/test-steps.sh.
green_ok() { is_full_run && (( gui_ran && n_fail == 0 && n_fixed == 0 && n_pass + n_flaky > 0 )); }

# summary_marker: the text SUMMARY carries before pass=, so a check of "^SUMMARY pass=" fails closed on a partial run.
summary_marker() {
  if (( CHANGED )); then echo -n " (--changed: the merge check, not the full gate)"; elif (( ONLY )); then echo -n " (--only: not a gate)"; elif (( PERF )); then echo -n " (--perf)"; fi
}

# A lane branch (wt/*) gets one long run: everything that is not --only and not --perf (full, --unit, --gui, --changed). The record is one line,
# <branch> <kind> <sha> <date> <failed steps>, tab separated, written when such a run reaches its SUMMARY; --again runs it anyway.
# long_run_refusal <record> <branch>: prints why this run is refused and what to run instead; prints nothing when it may run. Call after finish_flags.
long_run_refusal() {
  local record=$1 branch=$2 rb kind sha day failed
  (( ONLY || PERF || AGAIN )) && return 0
  [[ $branch == wt/* ]] && [ -r "$record" ] || return 0
  IFS=$'\t' read -r rb kind sha day failed <"$record" || return 0
  [ "$rb" = "$branch" ] || return 0
  echo "test.sh: $branch already had its long run ($kind at ${sha:0:12}, $day); a lane runs it once."
  if [ -n "$failed" ]; then echo "  run instead: ./test.sh --only $failed   (the steps that failed there)"
  else echo "  run instead: the tests of the files you touched, or ./test.sh --only <step,...> (names: ./test.sh --list)"; fi
  echo "  ./test.sh --again ... runs the long run anyway"
}

# long_run_kind: the name of this long run for the record.
long_run_kind() {
  if (( CHANGED )); then echo --changed; elif (( want_unit && want_gui )); then echo full; elif (( want_gui )); then echo --gui; else echo --unit; fi
}

# record_long_run <record> <branch> <sha> <timings.tsv> "<step list>": writes the record on a wt/* branch. Failed steps are the FAIL rows of the
# timings that --only accepts (names in the step list, without the whole-run checks).
record_long_run() {
  local record=$1 branch=$2 sha=$3 timings=$4 steps=" $(echo $5) " failed="" n rest
  [[ $branch == wt/* ]] || return 0
  if [ -r "$timings" ]; then
    while IFS=$'\t' read -r n _ rest; do
      [ "$rest" = FAIL ] && [[ $steps == *" $n "* ]] && [[ " sb-all-kinds no-names " != *" $n "* ]] && failed+=${failed:+,}$n
    done <"$timings"
  fi
  mkdir -p "$(dirname "$record")" && printf '%s\t%s\t%s\t%s\t%s\n' "$branch" "$(long_run_kind)" "$sha" "$(date +%F\ %H:%M)" "$failed" >"$record"
}
