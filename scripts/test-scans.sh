# The whole-run log scans of test.sh (no-names, sb-all-kinds, no-fake-tokens), sourced by test.sh and by the parallel gate's merge.
# Each function takes one or more roots (a checkout or a shard worktree). A root's stamp is <root>/tmp/.run-start: only files newer than
# it count, so an old log of an earlier run can neither fail nor hide anything. With one root the output is what test.sh printed before
# (bare file names, paths relative to the root); with several, every name or path is prefixed with the basename of its root and a slash.
# Only names of files are printed, never their content.

# _scan_pfx <count> <root>: the prefix of that root's names ("" with one root).
_scan_pfx() { if (( $1 > 1 )); then printf '%s/' "$(basename -- "$2")"; fi; }

# scan_no_names <root>...: a fake pilot's name in a log the run wrote (the fake EVE's own log is the one place it belongs), or the home
# directory in the app's own log (LogFile replaces it with ~). Prints the leaks on one line (empty when clean); the home leaks come last
# as "home-path-in:<names>".
scan_no_names() {
  local r pfx leaks='' homeleaks='' one
  for r in "$@"; do
    pfx=$(_scan_pfx $# "$r")
    one=$({ find "$r/tmp/test-logs" -maxdepth 1 -name '*.log' ! -name fake-eve.log -newer "$r/tmp/.run-start" -exec grep -lF -e 'Pilot One' -e 'Ąśka Test' {} + 2>/dev/null
            find "$r/tmp/electron-user-data/logs" "$r/tmp/e2e-esi/electron/logs" -maxdepth 1 -name 'eve-cyno.log*' -newer "$r/tmp/.run-start" -exec grep -lF -e 'Pilot One' -e 'Ąśka Test' {} + 2>/dev/null; } \
          | xargs -r -n1 basename | awk -v p="$pfx" '{ print p $0 }' | paste -sd' ')
    [ -n "$one" ] && leaks="${leaks:+$leaks }$one"
    if [ -n "${HOME:-}" ] && [ "$HOME" != / ]; then
      one=$(find "$r/tmp/electron-user-data/logs" "$r/tmp/e2e-esi/electron/logs" -maxdepth 1 -name 'eve-cyno.log*' -newer "$r/tmp/.run-start" -exec grep -lF -e "$HOME" {} + 2>/dev/null \
            | xargs -r -n1 basename | awk -v p="$pfx" '{ print p $0 }' | paste -sd' ')
      [ -n "$one" ] && homeleaks="${homeleaks:+$homeleaks }$one"
    fi
  done
  [ -n "$homeleaks" ] && leaks="${leaks:+$leaks }home-path-in:$homeleaks"
  printf '%s\n' "$leaks"
}

# scan_sb_kinds <root>...: the kinds of web contents (SB-all-sandboxed) that no SB_ALL line of the run's logs names, across all roots.
# Prints them on one line, in the order the kinds are listed (empty when every kind was seen).
scan_sb_kinds() {
  local r seen='' k missing=''
  for r in "$@"; do
    seen+=$(find "$r/tmp/test-logs" -maxdepth 1 -name '*.log' -newer "$r/tmp/.run-start" -exec grep -h '^SB_ALL kinds=' {} + 2>/dev/null | sed 's/^SB_ALL kinds=\([^ ]*\).*/\1/' | tr ',' '\n')$'\n'
  done
  seen=$(printf '%s\n' "$seen" | sort -u)
  for k in host:index host:characters host:popout host:toast plugin thumb:thumb; do grep -qxF "$k" <<<"$seen" || missing="${missing:+$missing }$k"; done
  printf '%s\n' "$missing"
}

# scan_fake_tokens <root>...: the fake's refresh tokens and codes start with FAKE-TOKEN-, and its access tokens with the base64url segment of
# their fixed JWT header (tools/fake-sso/server.mjs; the FAKE-TOKEN- of an access token sits base64url-encoded in its payload). No log of the
# run may hold either: every step log since the stamp and the app log files (eve-cyno.log*) of the GUI profile and of every step profile
# (tmp/<step>/electron/logs). A scan of nothing proves nothing: when no root has both a fresh e2e profile log and tmp/test-logs/fake-sso.log
# the function prints nothing and returns 3. Otherwise it prints the leaking paths (relative to their root) on one line and returns 0.
scan_fake_tokens() {
  local r pfx e2e_log ready=0 leaks='' one
  local fake_jwt=eyJhbGciOiJSUzI1NiIsImtpZCI6ImZha2Utc3NvLTEiLCJ0eXAiOiJKV1QifQ # base64url of {"alg":"RS256","kid":"fake-sso-1","typ":"JWT"}
  for r in "$@"; do
    e2e_log=$r/tmp/e2e-esi/electron/logs/eve-cyno.log
    if [ -s "$e2e_log" ] && [ -s "$r/tmp/test-logs/fake-sso.log" ] && ! [ "$e2e_log" -ot "$r/tmp/.run-start" ]; then ready=1; fi
  done
  (( ready )) || return 3
  for r in "$@"; do
    pfx=$(_scan_pfx $# "$r")
    one=$({ find "$r/tmp/test-logs" -maxdepth 1 -name '*.log' -newer "$r/tmp/.run-start" -exec grep -lF -e 'FAKE-TOKEN-' -e "$fake_jwt" {} + 2>/dev/null
            find "$r/tmp/electron-user-data/logs" "$r"/tmp/*/electron/logs -maxdepth 1 -name 'eve-cyno.log*' -newer "$r/tmp/.run-start" -exec grep -lF -e 'FAKE-TOKEN-' -e "$fake_jwt" {} + 2>/dev/null; } \
          | xargs -r realpath --relative-to="$r" | awk -v p="$pfx" '{ print p $0 }' | paste -sd' ')
    [ -n "$one" ] && leaks="${leaks:+$leaks }$one"
  done
  printf '%s\n' "$leaks"
}
