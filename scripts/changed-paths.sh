# Sourced by test.sh (and its selftest): which paths `./test.sh --changed` looks at, and a strict reader for the selector's answer.
#   changed_paths <base> [stamp]  NUL-separated paths changed since the merge base with <base>, plus staged, unstaged and untracked ones (untracked: --exclude-standard, so .git/info/exclude and core.excludesFile count like .gitignore).
#                          With kind "stamp" (CHANGED_BASE_KIND from changed_base) <base> is a last-green commit that need not be an ancestor of HEAD (reset, branch switch,
#                          amended commit): the paths that differ between its tree and the working tree, plus untracked ones; no merge base.
#                          --no-renames lists BOTH sides of a rename (a moved host file must not hide behind its new plugin path); quotePath off: raw names.
#   changed_base <ref|""> <stamp>  sets CHANGED_BASE, CHANGED_BASE_WHY and CHANGED_BASE_KIND (given|stamp|head). An explicit ref keeps the merge-base meaning (why: given). Else the commit in the stamp file
#                          (tmp/test-cache/last-green: the HEAD of this checkout's last green full run) when it is a 40/64-hex id that is still a commit;
#                          else HEAD (only uncommitted and untracked changes count). A stamp naming a missing commit counts as no stamp.
#   record_green <stamp> <id>  writes <id> to the stamp (temp file in the same directory, then mv); refuses an id that is not 40/64 hex (status 1).
#   parse_selection <out>  reads scripts/select-steps.mjs output. Sets SEL_ALL (1: run everything),
#                          SEL_STEPS (" a b c "), SEL_HEAD (the SELECTED line). Anything unexpected (empty, extra or stray line, CRLF, an unknown MODE,
#                          partial without steps) sets SEL_ALL=1 and SEL_BAD=<reason>: an unreadable answer means run everything, never nothing.
changed_paths() {
  if [ "${2:-}" = stamp ]; then
    { git -c core.quotePath=false diff --no-renames --name-only -z "$1" -- \
      && git ls-files -o --exclude-standard -z; }
    return
  fi
  # untracked: --exclude-standard honours .gitignore, .git/info/exclude and core.excludesFile; tool files such as GitNexus's .gitnexusrc live in info/exclude and must not count as changes. Trade-off: an untracked source file hidden by .git/info/exclude or core.excludesFile is not seen by --changed (accepted: git add hides it too, so it cannot reach a commit unforced)
  { git -c core.quotePath=false diff --no-renames --name-only -z "$1...HEAD" \
    && git -c core.quotePath=false diff --no-renames --name-only -z HEAD \
    && git ls-files -o --exclude-standard -z; }
}
parse_selection() {
  SEL_ALL=1 SEL_STEPS="" SEL_HEAD="" SEL_BAD=""
  local out=$1 line n=0 count=-1 nsteps=0 mode="" steps=" " bad=""
  while IFS= read -r line; do
    [ -n "$line" ] || continue # blank lines (the end of the text) carry nothing
    n=$((n + 1))
    if (( n == 1 )); then
      [[ $line =~ ^SELECTED\ ([0-9]+)\ of\ [0-9]+\ steps:\  ]] && count=${BASH_REMATCH[1]} || bad="line 1 is not a SELECTED line"
      SEL_HEAD=$line
    elif (( n == 2 )); then
      [[ $line =~ ^MODE\ (full|partial|none)$ ]] && mode=${BASH_REMATCH[1]} || bad="line 2 is not a known MODE"
    elif [[ $mode == partial && $line =~ ^STEP\ ([a-z0-9][a-z0-9.-]*)$ ]]; then steps+="${BASH_REMATCH[1]} " nsteps=$((nsteps + 1))
    else bad="unexpected line $n"; fi
  done <<<"$out"
  [ -n "$bad" ] || [ -n "$mode" ] || bad="empty answer"
  [ -n "$bad" ] || [ "$mode" != partial ] || [ "$steps" != " " ] || bad="partial without steps"
  [ -n "$bad" ] || [ "$mode" != partial ] || [ "$count" = "$nsteps" ] || bad="SELECTED says $count steps, the answer lists $nsteps"
  if [ -n "$bad" ]; then SEL_BAD=$bad; SEL_ALL=1; return 0; fi
  case $mode in
    full) ;;
    partial) SEL_ALL=0 SEL_STEPS=$steps ;;
    none) SEL_ALL=0 ;;
  esac
}
changed_base() {
  local explicit=$1 stamp=$2 id="" gone=""
  if [ -n "$explicit" ]; then CHANGED_BASE=$explicit CHANGED_BASE_WHY=given CHANGED_BASE_KIND=given; return 0; fi
  if [ -f "$stamp" ]; then
    IFS= read -r id <"$stamp" || true
    if [[ $id =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]]; then
      if git cat-file -e "${id}^{commit}" 2>/dev/null; then
        CHANGED_BASE=$id CHANGED_BASE_KIND=stamp CHANGED_BASE_WHY="the last green full run of this checkout (${id:0:12}, $(date -r "$stamp" +%F 2>/dev/null || echo '?'))"
        return 0
      fi
      gone="; the recorded commit is gone"
    fi
  fi
  CHANGED_BASE=HEAD CHANGED_BASE_KIND=head CHANGED_BASE_WHY="no green full run recorded in this checkout: only uncommitted and untracked changes count (committed work: --changed HEAD~1, or --only)$gone"
}
record_green() {
  local stamp=$1 id=$2 tmp
  [[ $id =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]] || return 1
  mkdir -p -- "$(dirname -- "$stamp")" || return 1
  tmp=$(mktemp -- "$stamp.XXXXXX") || return 1
  printf '%s\n' "$id" >"$tmp" && mv -f -- "$tmp" "$stamp" || { rm -f -- "$tmp"; return 1; }
}
