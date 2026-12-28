#!/usr/bin/env bash
# Acceptance app launcher: the real host (test build, shipped plugins, testhooks cynod) on a throwaway profile, signed in to the fake pilots of
# tools/fake-sso, for a judge that drives its window with xdotool. Never reads the owner's profile, a keychain or a token.
#   scripts/accept-app.sh start --profile <dir> --scenario <name>
#   scripts/accept-app.sh stop  --profile <dir>
#   scripts/accept-app.sh probe --profile <dir> -- <cmd...>   (runs <cmd> inside the private network namespace of a started profile)
# What the guard is for: screenshots of the app go to a model over an API, and that model clicks and types in the app. The app is our own code on
#   fixture data, but a model can be misled by text on a screen. So inside the sandbox nothing of the owner may exist: no file, no socket, no display,
#   no network, no service, no environment variable. The rule is a whitelist: a path exists inside only because this script lists it, with the reason
#   next to it (the bwrap command at the holder below). Everything else is absent, not hidden.
# The sandbox is bubblewrap (bwrap; no bwrap, no start, exit 2). One holder process runs in a new root with its own user, pid, network (lo only, brought
#   up by bwrap), IPC and UTS namespaces. The fakes, the --test=add runs, the host and `probe` enter it with nsenter and an inner user namespace that
#   maps the real uid back, so Electron's own sandbox stays on (no --no-sandbox). Builds and xdotool run outside. File descriptors above 2 of the caller
#   are closed first, and the app gets a minimal environment (env -i plus the allowlist in ns_enter).
# Every entry into the sandbox other than a spawn (which makes its own session) runs under setsid with stdin from /dev/null (a probe keeps a pipe): the
#   caller's controlling terminal and stdin never reach a process inside.
# start: <dir> must not exist or be empty, and must not lie inside the owner's config dirs (exit 2 before anything starts). It refuses the main
#   checkout (use a worktree). It must run on a private display: scripts/headless.sh (DISPLAY :90 to :199, the Xvfb that display's lock names) or exit 2. It builds what is missing (npm ci, Electron binary, cynod with
#   -tags testhooks, the plugins, the host test build), starts tools/fake-sso and tools/fit-eye/fake-dataapi.mjs on free loopback ports, signs the scenario's pilots in (one
#   `--test=add` run each, the sign-in page opened through a private xdg-open that talks to the fake only), starts the plain host (no --test=) with
#   EVECYNO_TEST_SSO_METADATA_URL, EVECYNO_TEST_ESI_BASE_URL, EVECYNO_TEST_SECRETS_FILE, EVECYNO_CALLBACK_PORT, EVECYNO_TEST_DATAAPI_BASE (the fake), EVE_LOGS_DIR (an empty dir) and a throwaway HOME (app processes only), sizes its window to 1300x900
#   and prints `ACCEPT_APP_READY <host pid> <window id>` (the window id is found through the processes of the host's group: Electron's windows belong to a helper, not to the host pid). It then returns; the fake and the host stay up (own sessions) until `stop`.
#   Scenarios: fit-pilots (90000201 to 90000203, the pilots `owner-eye.sh fit` uses), pilots (90000101, 90000102), none (no sign-in).
#   Layout under <dir>: electron/ cynod/ (data), xdg/ (XDG dirs, so no desktop entry lands in the owner's home), bin/xdg-open, secrets.json,
#   logs/, eve-logs/ (empty), home/, ctl/ (the script's own records, an empty tmpfs inside the sandbox: accept-app.pids (`<name> <pid> <start time>` per
#   process), accept-app.mntns (the holder's mount and pid namespace ids and the identity of its root), accept-app.plugins (the plugin folders copied to host/plugins/ of this checkout, untracked)).
# stop: ends the host, then the fakes, named in <dir>/ctl/accept-app.pids (TERM, then KILL after 10 s), then the holder (KILL): its pid namespace is private,
#   so every process inside ends with it; a sweep of the holder's namespaces follows for anything else, then it removes exactly the plugin folders start
#   copied (and host/plugins/ if start made it and it is empty). A record is a hint, never a proof. Live mode: the holder is proven by its recorded pid
#   plus start time plus being pid 1 of a pid namespace that is not the caller's; a process is ended when it is in the namespaces read from the holder's own
#   /proc/<pid>/ns links at that moment. Gone mode (the holder is not proven): stop selects nothing by a namespace or root number (the kernel reuses them
#   at once for the next sandbox of the owner). man 7 pid_namespaces: when pid 1 of a pid namespace ends, the kernel kills every process in it. What can be
#   left is outside it (the outer nsenter parents), so only a pid recorded from this script's own spawn, with the same start time and uid, is ended. A
#   recorded pid with another start time is not our process: one message, no signal. A folder is removed only when it is exactly <checkout>/host/plugins/<id>
#   (not a symlink). Every refused record line gets one message.
# stop keeps its records (and the plugin folders) while a process of the run is still alive: it removes them only after it has shown that nothing is left;
#   otherwise it says which pids are left and exits 1, and a second stop can finish the job.
# Env: ACCEPT_APP_READY_S (default 120): the limit for the window to appear.
# Exit: 0 ok, 1 failure (everything start began is stopped again), 2 usage or refusal.
set -euo pipefail
# Close every descriptor above 2 first: nothing the caller holds (a directory, a lock file, a socket) may reach a process of the sandbox. 255 is bash's own
# script descriptor and stays (no sandbox process gets it: every spawn redirects its own and exec'd processes close it on exec).
for _fd in /proc/$$/fd/*; do _n=${_fd##*/}; case $_n in 0|1|2|255|*[!0-9]*) ;; *) eval "exec $_n>&-" 2>/dev/null || true ;; esac; done
unset _fd _n
ROOT=$(cd "$(dirname "$0")/.." && pwd)

die() { echo "accept-app: $1" >&2; exit "${2:-1}"; }
usage() { die "usage: accept-app.sh start --profile <dir> --scenario <name> | stop --profile <dir> | probe --profile <dir> -- <cmd...>" 2; }

CMD=${1:-}; [ -n "$CMD" ] || usage; shift
PROFILE="" SCENARIO="" REST=()
while [ $# -gt 0 ]; do
  case $1 in
    --profile) [ $# -ge 2 ] || usage; PROFILE=$2; shift 2 ;;
    --scenario) [ $# -ge 2 ] || usage; SCENARIO=$2; shift 2 ;;
    --) shift; REST=("$@"); break ;;
    *) usage ;;
  esac
done
[ -n "$PROFILE" ] || usage
case $PROFILE in /*) ;; *) die "--profile must be an absolute path" 2 ;; esac
PROFILE=$(realpath -m -- "$PROFILE")

# the process start time (clock ticks since boot, field 22 of /proc/<pid>/stat): tells a pid from a later process with the same number
starttime() { local s; s=$(cat "/proc/$1/stat" 2>/dev/null) || return 1; s=${s##*) }; set -- $s; echo "${20}"; }
# The records live in $PROFILE/ctl, and the sandbox gets an empty tmpfs over that directory: no process inside can see or write them. Even so, `stop`
# never trusts a record alone: in live mode a process is ended only when /proc shows it is in the live holder's namespaces, in gone mode only a recorded
# pid with the same start time and uid is ended, and a folder is removed only when it is exactly <checkout>/host/plugins/<id>. A record line that fails its proof is refused with one message and left alone.
CTL=$PROFILE/ctl
PIDS=$CTL/accept-app.pids
PLUGLIST=$CTL/accept-app.plugins
NSREC=$CTL/accept-app.mntns
ME=$(id -u)
OWN_MNT=$(readlink /proc/self/ns/mnt); OWN_PID=$(readlink /proc/self/ns/pid)
refuse() { echo "accept-app: refused $(basename "$1") line $2: $3" >&2; }

# bwrap_root <pid>: its root is the sandbox root of this run. The proof resolves no path inside the sandbox's tree (its parent directories of the mount
# points are plain directories of a writable tmpfs, so a process inside can rename them). It compares two things the kernel gives: the root is a tmpfs
# (the real root is not), and the identity of /proc/<pid>/root/ (device:inode of the root directory itself, a mount's root, which nothing inside can
# replace) is the one `start` recorded from the holder in the ctl dir (ROOTID, set by load_records). Only processes of this uid are looked at.
ROOTID=""
bwrap_root() {
  local r=/proc/$1/root/ id
  [ -n "$ROOTID" ] && [ "$(stat -c %u "/proc/$1" 2>/dev/null || true)" = "$ME" ] && [ "$(stat -L -f -c %T "$r" 2>/dev/null || true)" = tmpfs ] \
    && id=$(stat -L -c %d:%i "$r" 2>/dev/null) && [ "$id" = "$ROOTID" ] && [ "$id" != "$(stat -L -c %d:%i / 2>/dev/null || echo none)" ]
}
# holder_ok <pid> <start time>: a live process with that start time that is pid 1 of a pid namespace (NSpid lists two or more ids, the last is 1) that is not this one, in another mount
# namespace, with a bwrap root
holder_ok() {
  local nsp
  [ "$(starttime "$1" || true)" = "$2" ] || return 1
  nsp=$(awk '/^NSpid:/{print NF " " $NF}' "/proc/$1/status" 2>/dev/null || true)
  [[ $nsp =~ ^[2-9]\ 1$ ]] || return 1
  [ "$(readlink "/proc/$1/ns/pid" 2>/dev/null || true)" != "$OWN_PID" ] && [ "$(readlink "/proc/$1/ns/mnt" 2>/dev/null || true)" != "$OWN_MNT" ] && bwrap_root "$1"
}
# The namespaces whose members `stop` may end. HMODE live: the live holder's own (read from /proc/<holder>/ns), a member is in either of them. HMODE
# gone: the holder is gone, no namespace id is used, and only a recorded non-netns pid with the same start time and uid counts. none: nothing is ended.
HM="" HP="" HMODE=none HOLDER=""
names=() pids=() starts=() warned=()
# load_records: read the pid and namespace records line by line; a line that is not well formed is refused with one message
load_records() {
  local l n=0 nm p s i mntseen=0 pidseen=0 v k rootseen=0
  names=(); pids=(); starts=(); warned=(); HM="" HP="" HMODE=none HOLDER="" ROOTID=""
  # the root identity first: holder_ok needs it for the pid records
  if [ -f "$NSREC" ]; then ROOTID=$(sed -n 's/^root \([0-9][0-9]*:[0-9][0-9]*\)$/\1/p' "$NSREC" | head -1); fi
  if [ -f "$PIDS" ]; then
    while IFS= read -r l || [ -n "$l" ]; do
      n=$((n + 1))
      if ! [[ $l =~ ^(netns|fake-sso|fake-dataapi|host)\ ([0-9]+)\ ([0-9]+)$ ]]; then refuse "$PIDS" "$n" "not '<netns|fake-sso|fake-dataapi|host> <pid> <start time>'"; continue; fi
      nm=${BASH_REMATCH[1]} p=${BASH_REMATCH[2]} s=${BASH_REMATCH[3]}
      [ "$p" -ge 2 ] || { refuse "$PIDS" "$n" "pid $p"; continue; }
      for i in "${!names[@]}"; do [ "${names[i]}" != "$nm" ] || { refuse "$PIDS" "$n" "'$nm' is already recorded"; continue 2; }; done
      if [ "$nm" = netns ]; then
        if holder_ok "$p" "$s"; then HOLDER=$p HMODE=live HM=$(readlink "/proc/$p/ns/mnt") HP=$(readlink "/proc/$p/ns/pid")
        elif [ "$(starttime "$p" || true)" = "$s" ]; then refuse "$PIDS" "$n" "pid $p is not the holder of a sandbox of this profile"; continue; fi
      fi
      names+=("$nm"); pids+=("$p"); starts+=("$s"); warned+=(0)
    done <"$PIDS"
  fi
  n=0
  if [ -f "$NSREC" ]; then
    while IFS= read -r l || [ -n "$l" ]; do
      n=$((n + 1))
      if [[ $l =~ ^root\ [0-9]+:[0-9]+$ ]]; then
        [ "$rootseen" = 0 ] || refuse "$NSREC" "$n" "a root id is already recorded"
        rootseen=1; continue
      fi
      if ! [[ $l =~ ^(mnt|pid)\ (mnt|pid):\[[0-9]+\]$ ]] || [ "${BASH_REMATCH[1]}" != "${BASH_REMATCH[2]}" ]; then refuse "$NSREC" "$n" "not 'mnt mnt:[id]', 'pid pid:[id]' or 'root <dev>:<inode>'"; continue; fi
      k=${BASH_REMATCH[1]} v=${l#* }
      if [ "$k" = mnt ]; then
        [ "$mntseen" = 0 ] || { refuse "$NSREC" "$n" "a mnt id is already recorded"; continue; }
        mntseen=1
      else
        [ "$pidseen" = 0 ] || { refuse "$NSREC" "$n" "a pid id is already recorded"; continue; }
        pidseen=1
      fi
      if [ "$HMODE" = live ]; then
        if { [ "$k" = mnt ] && [ "$v" != "$HM" ]; } || { [ "$k" = pid ] && [ "$v" != "$HP" ]; }; then refuse "$NSREC" "$n" "$k id differs from the live holder's"; fi
      fi
    done <"$NSREC"
  fi
  # Holder not proven alive: gone mode. The recorded namespace ids and the root id are used for nothing here (the kernel reuses them at once for the
  # next sandbox of the owner); only the pid records, each with its start time, select a process.
  [ "$HMODE" = live ] || [ "${#pids[@]}" -eq 0 ] || HMODE=gone
}
# proven <pid>: the process may be ended (see HMODE above). Live mode: same uid and a member of the proven live holder's mount or pid namespace (links read
# at this moment). Gone mode: same uid and a pid this script recorded from its own spawn, with its start time; no namespace or root number is looked at.
proven() {
  local m pn
  [ "$HMODE" != none ] || return 1
  [ "$(stat -c %u "/proc/$1" 2>/dev/null || true)" = "$ME" ] || return 1
  if [ "$HMODE" = gone ]; then recorded_outer "$1"; return; fi
  m=$(readlink "/proc/$1/ns/mnt" 2>/dev/null) || return 1; pn=$(readlink "/proc/$1/ns/pid" 2>/dev/null) || return 1
  [ "$m" = "$HM" ] || [ "$pn" = "$HP" ]
}
# recorded_outer <pid>: a pid this script recorded from its own spawn (the nsenter parent: it lives in the outer pid namespace, so the holder's pid
# namespace id does not match it) and that is still the same process (same start time)
recorded_outer() {
  local i
  for i in "${!pids[@]}"; do
    [ "${names[i]}" != netns ] && [ "${pids[i]}" = "$1" ] && [ "$(starttime "$1" || true)" = "${starts[i]}" ] && return 0
  done
  return 1
}
# group_members <pgid>: the live (not zombie) processes of that process group
group_members() {
  local d s a
  for d in /proc/[0-9]*; do
    s=$(cat "$d/stat" 2>/dev/null) || continue; s=${s##*) }; read -ra a <<<"$s"
    [ "${a[2]:-}" = "$1" ] && [ "${a[0]:-Z}" != Z ] && echo "${d#/proc/}"
  done
  true
}
# line_targets <record index>: the proven processes of that record (the recorded pid when live with the recorded start time, and the members of the
# process group it led), in the global TARGETS (not printed: the once-only message flag must outlive the call). A live pid with another start time is a
# later process and is left alone. One message when a candidate is not proven.
TARGETS=""
line_targets() {
  local i=$1 cur c cands out="" st
  TARGETS=""
  cur=$(starttime "${pids[i]}" || true)
  if [ -n "$cur" ]; then
    if [ "$cur" != "${starts[i]}" ]; then
      [ "${warned[i]}" != 0 ] || { warned[i]=1; echo "accept-app: refused $(basename "$PIDS") record '${names[i]} ${pids[i]}': pid ${pids[i]} has another start time, it is not our process; left alone" >&2; }
      return 0
    fi
    cands=${pids[i]}
  else cands=""; fi
  # gone mode: the holder's pid namespace is dead with all its members; only the recorded pid itself can be left
  if [ "$HMODE" = live ]; then cands=$(printf '%s\n' $cands $(group_members "${pids[i]}") | sort -un); fi
  for c in $cands; do
    if proven "$c"; then out="$out $c"
    elif [ "${warned[i]}" = 0 ] && st=$(cat "/proc/$c/stat" 2>/dev/null) && st=${st##*) } && [ "${st%% *}" != Z ]; then
      warned[i]=1; echo "accept-app: refused $(basename "$PIDS") record '${names[i]} ${pids[i]}': pid $c is not in the sandbox's namespaces; left alone" >&2
    fi
  done
  TARGETS=${out# }
}
# sweep_namespace: TERM, then KILL, every proven process (the nsenter parents live outside the private pid namespace, in the holder's mount namespace)
sweep_namespace() {
  local p i left
  members() { for p in /proc/[0-9]*; do proven "${p#/proc/}" && echo "${p#/proc/}"; done; true; }
  left=$(members); [ -n "$left" ] || return 0
  # shellcheck disable=SC2086
  kill -TERM $left 2>/dev/null || true
  for ((i = 0; i < 25; i++)); do left=$(members); [ -z "$left" ] && return 0; sleep 0.2; done
  # shellcheck disable=SC2086
  kill -KILL $left 2>/dev/null || true
  for ((i = 0; i < 25; i++)); do [ -z "$(members)" ] && return 0; sleep 0.2; done
}
# stop_all: TERM the proven processes of each record in reverse order (host first), KILL what is left after 10 s; the holder (pid 1 of the private pid
# namespace, KILL only) ends everything inside; a sweep follows
stop_all() {
  local i j live p st
  load_records
  for ((i = ${#pids[@]} - 1; i >= 0; i--)); do
    if [ "${names[i]}" = netns ]; then [ "$HMODE" != live ] || kill -KILL "$HOLDER" 2>/dev/null || true; continue; fi
    line_targets "$i"
    # shellcheck disable=SC2086
    [ -z "$TARGETS" ] || kill -TERM $TARGETS 2>/dev/null || true
  done
  for ((j = 0; j < 50; j++)); do
    live=0; for i in "${!pids[@]}"; do [ "${names[i]}" = netns ] || { line_targets "$i"; [ -z "$TARGETS" ] || live=1; }; done
    (( live )) || break
    sleep 0.2
  done
  for i in "${!pids[@]}"; do
    [ "${names[i]}" != netns ] || continue
    line_targets "$i"
    # shellcheck disable=SC2086
    [ -z "$TARGETS" ] || kill -KILL $TARGETS 2>/dev/null || true
  done
  sweep_namespace
  # The records go only after nothing of the run is left: a second stop can finish the job otherwise. Left: the live holder, and any proven process.
  STOP_LEFT=$(
    if [ "$HMODE" = live ] && st=$(cat "/proc/$HOLDER/stat" 2>/dev/null) && st=${st##*) } && [ "${st%% *}" != Z ]; then echo "$HOLDER"; fi
    for p in /proc/[0-9]*; do proven "${p#/proc/}" && echo "${p#/proc/}"; done; true)
  STOP_LEFT=$(printf '%s\n' $STOP_LEFT | sort -un | tr '\n' ' ')
  if [ -n "${STOP_LEFT// /}" ]; then
    echo "accept-app: could not end everything: pid(s) ${STOP_LEFT% } of this run are still alive; records kept, run stop again" >&2
    return 1
  fi
  rm -f "$PIDS" "$NSREC"
}
# remove_plugins: exactly the plugin folders start copied into host/plugins/ (listed in the ctl dir), and host/plugins/ itself when start made it and it
# is empty. A folder is removed only when it is exactly <checkout>/host/plugins/<id>: id of [A-Za-z0-9._-], not . or .., the real path of its parent
# is the checkout's host/plugins, and it is not a symlink.
remove_plugins() {
  [ -f "$PLUGLIST" ] || return 0
  local l k v n=0 pdir=$ROOT/host/plugins realp id made=""
  realp=$(realpath -e -- "$pdir" 2>/dev/null || true)
  while IFS= read -r l || [ -n "$l" ]; do
    n=$((n + 1)); k=${l%% *}; v=${l#* }
    case $k in
      dir)
        id=${v#"$pdir"/}
        if [ "$id" = "$v" ] || ! [[ $id =~ ^[A-Za-z0-9._-]+$ ]] || [ "$id" = . ] || [ "$id" = .. ]; then refuse "$PLUGLIST" "$n" "'$v' is not $pdir/<id>"
        elif [ -L "$v" ]; then refuse "$PLUGLIST" "$n" "'$v' is a symlink"
        elif [ -z "$realp" ] || [ "$(realpath -e -- "$(dirname "$v")" 2>/dev/null || true)" != "$realp" ]; then refuse "$PLUGLIST" "$n" "the parent of '$v' is not $pdir"
        elif [ -d "$v" ]; then rm -rf -- "$v"; fi ;;
      made)
        if [ "$v" = "$pdir" ] && [ ! -L "$pdir" ]; then made=$v; else refuse "$PLUGLIST" "$n" "'$v' is not $pdir"; fi ;;
      *) refuse "$PLUGLIST" "$n" "unknown record '$k'" ;;
    esac
  done <"$PLUGLIST"
  # host/plugins/ last, and only when start made it and it is empty now
  [ -z "$made" ] || rmdir -- "$made" 2>/dev/null || true
  rm -f "$PLUGLIST"
}

# The sandbox: one holder process (pid 1 of the new pid namespace, recorded as `netns`) lives in the bwrap root described at the holder below. Every app
# process (the fakes, the --test=add runs, the host, a probe) joins all its namespaces with nsenter (user, net, mount, pid, ipc, uts; root and working
# directory inside it), then an inner user namespace maps the real uid and gid back (Electron does not start with the capabilities of a joined user
# namespace, and its own sandbox needs to make namespaces of its own). The environment is cleared first: only the allowlist below enters.
NS=()
ns_enter() { # <holder pid>
  NS=(env -i PATH=/usr/bin:/bin HOME="$PROFILE/home" ${DISPLAY:+DISPLAY="$DISPLAY"} ${LANG:+LANG="$LANG"} ${LC_ALL:+LC_ALL="$LC_ALL"} ${TZ:+TZ="$TZ"}
    nsenter -t "$1" -U -n -m -p -i -u -r --preserve-credentials unshare --wd="$ROOT" --user --map-user="$(id -u)" --map-group="$(id -g)")
  # NSI: every entry that is not a spawn (spawn makes its own session) starts a new session, so the caller's controlling terminal is not inside; each
  # caller also redirects stdin from /dev/null (a probe only when its stdin is not a pipe)
  NSI=(setsid --wait "${NS[@]}")
}
if [ "$CMD" = probe ]; then
  [ ${#REST[@]} -gt 0 ] || usage
  load_records
  [ "$HMODE" = live ] && hp=$HOLDER || die "probe: no private network namespace is running for $PROFILE" 2
  ns_enter "$hp"
  if [ -p /dev/stdin ]; then exec "${NSI[@]}" "${REST[@]}"; else exec "${NSI[@]}" "${REST[@]}" </dev/null; fi
fi

if [ "$CMD" = stop ]; then
  [ -d "$PROFILE" ] || die "no such profile: $PROFILE" 2
  # Plugin folders stay while a process of the run may still use them.
  stop_all || exit 1
  remove_plugins
  echo "ACCEPT_APP_STOPPED"
  exit 0
fi
[ "$CMD" = start ] || usage
case $SCENARIO in
  fit-pilots) PILOTS="90000201 90000202 90000203" ;;
  pilots) PILOTS="90000101 90000102" ;;
  none) PILOTS="" ;;
  *) die "unknown scenario '$SCENARIO' (fit-pilots, pilots, none)" 2 ;;
esac

# Refusals, before anything starts. Only the path text is compared; nothing under the owner's config dirs is opened.
# The owner's home is also read from the passwd entry: $HOME and $XDG_CONFIG_HOME can point elsewhere.
PWHOME=$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f6 || true)
for base in "${XDG_CONFIG_HOME:-}" "${HOME:-/nonexistent}/.config" "${PWHOME:+$PWHOME/.config}"; do
  [ -n "$base" ] || continue
  b=$(realpath -m -- "$base")
  case $PROFILE in "$b"/eve-cyno-desktop*) die "refused: $PROFILE is inside the owner's config dir" 2 ;; esac
done
[ -z "$(ls -A -- "$PROFILE" 2>/dev/null)" ] || die "refused: $PROFILE exists and is not empty" 2
[ ! -e "$PROFILE" ] || [ -d "$PROFILE" ] || die "refused: $PROFILE is not a directory" 2
# Never the main checkout (the way owner-test-build.sh does): start writes host/plugins/ here, which `git status` and test.sh then see.
primary=$(git -C "$ROOT" worktree list --porcelain 2>/dev/null | sed -n 's/^worktree //p' | head -1) || primary=""
[ -n "$primary" ] || die "refused: $ROOT is not a git checkout" 2
[ "$(cd "$primary" && pwd -P)" != "$(cd "$ROOT" && pwd -P)" ] || die "refused: $ROOT is the main checkout; use a separate worktree" 2
# Only a private display: the one scripts/headless.sh made (its Xvfb is alive), never the user's desktop.
[ -n "${DISPLAY:-}" ] || die "refused: DISPLAY is not set; run under scripts/headless.sh" 2
# The proof is test.sh's: DISPLAY in :90 to :199, the pid is alive and its comm is Xvfb, and the lock of that display names it.
if [ "${EVECYNO_HEADLESS:-}" = 1 ] && [[ ${EVECYNO_HEADLESS_XVFB_PID:-} =~ ^[0-9]+$ ]] && [[ $DISPLAY =~ ^:(9[0-9]|1[0-9][0-9])$ ]] \
   && [ "$(cat "/proc/$EVECYNO_HEADLESS_XVFB_PID/comm" 2>/dev/null)" = Xvfb ] && kill -0 "$EVECYNO_HEADLESS_XVFB_PID" 2>/dev/null \
   && [ "$(tr -dc '0-9' <"/tmp/.X${BASH_REMATCH[1]}-lock" 2>/dev/null)" = "$EVECYNO_HEADLESS_XVFB_PID" ]; then :
else die "refused: DISPLAY=$DISPLAY is not a headless.sh display (an Xvfb in :90 to :199 that its lock names); run under scripts/headless.sh" 2; fi
for t in node go npm xdotool curl realpath; do command -v "$t" >/dev/null || die "$t is not installed" 2; done

capped() { # <limit s> <cmd...>: one capped scope per heavy command, as owner-eye.sh does
  local lim=$1; shift
  if command -v systemd-run >/dev/null; then systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout "$lim" "$@"
  else timeout "$lim" "$@"; fi
}

mkdir -p "$PROFILE/logs" "$PROFILE/bin" "$PROFILE/xdg/data" "$PROFILE/xdg/config" "$PROFILE/xdg/cache" "$PROFILE/electron" "$PROFILE/cynod" "$PROFILE/eve-logs" "$PROFILE/home" "$CTL"
chmod 700 "$CTL"
LOGS=$PROFILE/logs
# Before the holder is recorded the only handle is the process group of the bwrap leader this script just started (BWGRP): ended directly.
trap 'rc=$?; if [ "${READY:-0}" != 1 ]; then [ -z "${BWGRP:-}" ] || kill -KILL -- "-$BWGRP" 2>/dev/null || true; if stop_all; then remove_plugins; fi; fi; exit $rc' EXIT
trap 'exit 130' INT TERM HUP
record() { echo "$1 $2 $(starttime "$2")" >>"$PIDS"; }
# spawn <name> <log> <cmd...>: runs the command as the leader of its own session and process group, output to <log>, and records its pid in
# SPAWNED. setsid may fork first, so the pid comes from the command's own shell (`$$`, which exec keeps), never from `$!`.
spawn() {
  local name=$1 log=$2 pf="$PROFILE/logs/$1.pid" i; shift 2
  rm -f "$pf"
  setsid bash -c 'echo $$ >"$1"; shift; exec "$@"' _ "$pf" "${NS[@]}" "$@" >"$log" 2>&1 </dev/null &
  for i in $(seq 100); do [ -s "$pf" ] && break; sleep 0.05; done
  [ -s "$pf" ] || die "could not start $name"
  SPAWNED=$(cat "$pf")
  [ -n "${SPAWN_NOREC:-}" ] || record "$name" "$SPAWNED"
}

# --- the sandbox, before anything is built or started: without bwrap (or when it cannot start) the script refuses ---
nsfail() { die "cannot make the sandbox ($1; see $LOGS/netns.log)" 2; }
for t in bwrap unshare nsenter ip; do command -v "$t" >/dev/null || nsfail "$t is not installed"; done
# The root is a whitelist: a path exists inside only because it is listed here, with its reason. The app runs as the real uid.
#   /usr (ro)           the system: binaries and libraries (the owner's files are not in them)
#   /etc                an empty tmpfs with a short list of files, each with its reason (the comment at the bwrap command): no name of the owner or of the machine
#   /bin /lib /lib64 /sbin   the usual top-level links, made as they are on this system (symlinks into /usr, or ro binds when they are directories)
#   /proc, /dev         a new procfs of the private pid namespace, and a minimal new /dev (null, zero, urandom, tty, pts, an empty /dev/shm)
#   /tmp /var/tmp /var/cache /run, the passwd home   empty tmpfs: scratch space of the app (fontconfig writes /var/cache), nothing of the owner (/run has no docker.sock, no dbus, no user dir)
#   $ROOT (ro)          the checkout: the app's binaries, renderer and plugins (the app writes to the profile only)
#   $PROFILE (rw)       the profile: the app's data, logs and secrets file
#   $PROFILE/ctl        an empty tmpfs over the script's own records (pids, plugin folders, namespace ids): nothing inside can read or write them
#   <nodedir> (ro)      the directory of the node binary, when it is not under /usr (the fakes run with it)
#   /tmp/.X11-unix/X<n> (rw) the socket of this run's own Xvfb display (X needs a socket file to write to, so not read only)
# Namespaces: user, pid, network (lo only; bwrap brings it up), ipc, uts (host name accept-app). No --disable-userns: Electron's sandbox makes user namespaces of its own.
# Not bound: /home, /root, /mnt, /media, /srv, /opt, /boot, /sys, /run/*, the session bus, the system bus, docker.sock, any other X socket.
NODE=$(realpath "$(command -v node)")
[ -n "$PWHOME" ] && [ -d "$PWHOME" ] || nsfail "no passwd home"
XNUM=${DISPLAY#:}; XSOCK=/tmp/.X11-unix/X${XNUM%%.*}
[ -S "$XSOCK" ] || nsfail "no socket $XSOCK for the display $DISPLAY"
# /etc is an empty tmpfs that holds only what the app, the fakes and node need, each listed with its reason (no real /etc, no file covered one by one):
#   passwd, group    generated: root and this uid as `app`, no comment field, a neutral home path (HOME is set by the script anyway)
#   hosts, hostname  generated: localhost only, an empty host name (the UTS name is the neutral accept-app)
#   ld.so.cache      the dynamic linker's cache (ro bind of the real file; it names libraries, nothing of the owner)
#   nsswitch.conf    how glibc resolves users and hosts (ro bind of the real file)
#   fonts            the fontconfig configuration (ro bind of the real directory): Chromium finds no font without it
#   localtime        the time zone (a link to the same zoneinfo file, which lies under /usr)
ETC_PASSWD_HOME=/home/app
printf 'root:x:0:0::/root:/usr/bin/nologin\napp:x:%s:%s::%s:/usr/bin/nologin\n' "$ME" "$(id -g)" "$ETC_PASSWD_HOME" >"$CTL/etc-passwd"
printf 'root:x:0:\napp:x:%s:\n' "$(id -g)" >"$CTL/etc-group"
printf '127.0.0.1 localhost\n::1 localhost\n' >"$CTL/etc-hosts"
: >"$CTL/etc-hostname"
BW=(bwrap --unshare-user --unshare-pid --unshare-net --unshare-ipc --unshare-uts --hostname accept-app --info-fd 3 --clearenv --setenv PATH /usr/bin:/bin
  --ro-bind /usr /usr --perms 0755 --tmpfs /etc --ro-bind "$CTL/etc-passwd" /etc/passwd --ro-bind "$CTL/etc-group" /etc/group
  --ro-bind "$CTL/etc-hosts" /etc/hosts --ro-bind "$CTL/etc-hostname" /etc/hostname)
for f in ld.so.cache nsswitch.conf; do [ ! -e "/etc/$f" ] || BW+=(--ro-bind "/etc/$f" "/etc/$f"); done
[ ! -d /etc/fonts ] || BW+=(--ro-bind /etc/fonts /etc/fonts)
if [ -L /etc/localtime ]; then BW+=(--symlink "$(readlink /etc/localtime)" /etc/localtime); elif [ -f /etc/localtime ]; then BW+=(--ro-bind /etc/localtime /etc/localtime); fi
for d in /bin /lib /lib64 /sbin; do
  if [ -L "$d" ]; then BW+=(--symlink "$(readlink "$d")" "$d"); elif [ -d "$d" ]; then BW+=(--ro-bind "$d" "$d"); fi
done
BW+=(--proc /proc --dev /dev --perms 1777 --tmpfs /tmp --perms 1777 --tmpfs /var/tmp --perms 0755 --tmpfs /var/cache --perms 0755 --tmpfs /run --perms 0700 --tmpfs "$PWHOME"
  --ro-bind "$ROOT" "$ROOT" --bind "$PROFILE" "$PROFILE" --perms 0700 --tmpfs "$CTL")
case $(dirname "$NODE") in /usr|/usr/*) ;; *) BW+=(--ro-bind "$(dirname "$NODE")" "$(dirname "$NODE")") ;; esac
BW+=(--dir /tmp/.X11-unix --bind "$XSOCK" "$XSOCK" --chdir /)
SPAWN_NOREC=1 spawn netns "$LOGS/netns.log" bash -c 'exec 3>"$1"; shift; exec "$@"' _ "$LOGS/netns.info" "${BW[@]}" sh -c 'echo NETNS_READY; exec sleep infinity'
bwpid=$SPAWNED; BWGRP=$bwpid
for _ in $(seq 100); do grep -q '^NETNS_READY$' "$LOGS/netns.log" && break; kill -0 "$bwpid" 2>/dev/null || break; sleep 0.05; done
grep -q '^NETNS_READY$' "$LOGS/netns.log" || nsfail "the holder did not start"
# the holder is the first process of the new pid namespace: bwrap reports its pid (as this namespace sees it)
holder=$(sed -n 's/.*"child-pid": *\([0-9][0-9]*\).*/\1/p' "$LOGS/netns.info" | head -1)
[ -n "$holder" ] && [ -d "/proc/$holder" ] || nsfail "no pid of the holder"
# the record of the holder is its inner init, not bwrap itself (bwrap ends with it); from here the records find it and BWGRP is not needed
# The namespace ids and the identity of the holder's root (stat of /proc/<holder>/root/, not a path inside it) go first: the proof of the holder needs them.
printf 'mnt %s\npid %s\nroot %s\n' "$(readlink "/proc/$holder/ns/mnt")" "$(readlink "/proc/$holder/ns/pid")" "$(stat -L -c %d:%i "/proc/$holder/root/")" >"$NSREC"
record netns "$holder"; BWGRP=""
[ "$(readlink "/proc/$holder/ns/net")" != "$(readlink /proc/self/ns/net)" ] || nsfail "the holder shares this network namespace"
ns_enter "$holder"
nsprobe=$("${NSI[@]}" sh -c 'tail -n +3 /proc/net/dev | cut -d: -f1 | tr -d " "; ip -o link show lo' 2>&1 </dev/null || true)
[ "$(head -1 <<<"$nsprobe")" = lo ] && grep -q '<LOOPBACK,UP' <<<"$nsprobe" || nsfail "a process entered into it sees: $(tr '\n' ' ' <<<"$nsprobe")"

cd "$ROOT"
# --- builds: what is missing or older than its sources (the owner-eye.sh and test.sh ensure_deps lines are the model) ---
LOCK_STAMP=host/node_modules/.evecyno-lock.sha256
want=$(sha256sum host/package-lock.json | cut -d' ' -f1)
if [ ! -f "$LOCK_STAMP" ] || [ "$(cat "$LOCK_STAMP")" != "$want" ]; then
  echo "accept-app: npm ci" >&2
  capped 900 npm --prefix host ci --no-audit --no-fund >"$LOGS/npm-ci.log" 2>&1 || die "npm ci failed (see $LOGS/npm-ci.log)"
  printf '%s\n' "$want" >"$LOCK_STAMP"
fi
ELECTRON=$ROOT/host/node_modules/.bin/electron
[ -e host/node_modules/electron/dist/electron ] || capped 120 node -e "require('./host/node_modules/electron')" >"$LOGS/electron-binary.log" 2>&1 || die "the Electron binary is missing (see $LOGS/electron-binary.log)"
newer() { [ -n "$(find "$@" -print -quit 2>/dev/null)" ]; } # newer <dir...> -newer <file>: something under the dirs is newer
CYNOD=$ROOT/cynod/bin/test/cynod
if [ ! -x "$CYNOD" ] || newer cynod -type f \( -name '*.go' -o -name go.mod -o -name go.sum \) -newer "$CYNOD"; then
  echo "accept-app: cynod (testhooks)" >&2
  capped 600 env GOWORK=off go -C cynod build -tags testhooks -o bin/test/cynod ./cmd/cynod >"$LOGS/cynod-build.log" 2>&1 || die "cynod build failed (see $LOGS/cynod-build.log)"
fi
PLUGIN_IDS=()
for b in plugins/*/scripts/build.mjs; do
  p=$(basename "$(dirname "$(dirname "$b")")")
  id=$(node -p "require('./plugins/$p/plugin.json').id")
  if [ ! -d "plugins/$p/dist/$id" ] || newer "plugins/$p/src" "plugins/$p/static" "plugins/$p/plugin.json" -newer "plugins/$p/dist/$id"; then
    echo "accept-app: plugin $p" >&2
    capped 600 node "$b" >"$LOGS/plugin-$p.log" 2>&1 || die "plugin $p build failed (see $LOGS/plugin-$p.log)"
  fi
  [ -d "plugins/$p/dist/$id" ] || die "plugins/$p/dist/$id was not built"
  PLUGIN_IDS+=("$p:$id")
done
if [ ! -f host/dist/main.js ] || ! grep -q . host/dist/main.js || newer host/src host/renderer-src host/shared packages -type f -newer host/dist/main.js; then
  echo "accept-app: host (test build)" >&2
  capped 900 npm --prefix host run build:test >"$LOGS/host-build.log" 2>&1 || die "host build failed (see $LOGS/host-build.log)"
fi
# The shipped plugins go to host/plugins/ (untracked, not git-ignored: the one place the host reads built-in plugins from; an installed folder
# refuses the reserved dev.evecyno.* author, and owner-test-build.sh does the same). Folders of earlier runs of other plugin ids stay; the
# tracked tree is not touched.
# Each folder copied is listed in $PLUGLIST; stop removes exactly those (and host/plugins/ if start made it). A folder that is already there is refused:
# stop would delete it.
for pi in "${PLUGIN_IDS[@]}"; do [ ! -e "host/plugins/${pi#*:}" ] || die "host/plugins/${pi#*:} already exists; remove it first (stop would delete it)" 2; done
if [ ! -d host/plugins ]; then mkdir host/plugins; echo "made $ROOT/host/plugins" >>"$PLUGLIST"; fi
for pi in "${PLUGIN_IDS[@]}"; do echo "dir $ROOT/host/plugins/${pi#*:}" >>"$PLUGLIST"; cp -r "plugins/${pi%%:*}/dist/${pi#*:}" host/plugins/; done

# --- the fake SSO and ESI, and the fake data API (never data.eve-cyno.dev) ---
spawn fake-sso "$LOGS/fake-sso.log" "$NODE" tools/fake-sso/server.mjs --port=0
fake=$SPAWNED
port=""
for _ in $(seq 100); do
  port=$(sed -n 's/^FAKE_SSO_READY \([0-9][0-9]*\)$/\1/p' "$LOGS/fake-sso.log")
  [ -n "$port" ] && break
  kill -0 "$fake" 2>/dev/null || break
  sleep 0.1
done
[ -n "$port" ] || die "the fake SSO did not start (see $LOGS/fake-sso.log)"
FAKE=http://127.0.0.1:$port
spawn fake-dataapi "$LOGS/fake-dataapi.log" "$NODE" tools/fit-eye/fake-dataapi.mjs
fakeapi=$SPAWNED
dport=""
for _ in $(seq 100); do
  dport=$(sed -n 's/^FAKE_DATAAPI_READY \([0-9][0-9]*\)$/\1/p' "$LOGS/fake-dataapi.log")
  [ -n "$dport" ] && break
  kill -0 "$fakeapi" 2>/dev/null || break
  sleep 0.1
done
[ -n "$dport" ] || die "the fake data API did not start (see $LOGS/fake-dataapi.log)"
cb=$("${NSI[@]}" "$NODE" -e 'const s = require("node:net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); })' </dev/null)

# A private xdg-open: the host opens the sign-in page through it. It follows the authorize URL on the fake (login.eveonline.com swapped for the
# fake's origin) to the loopback callback, and refuses every other URL. No browser opens, nothing leaves the machine.
cat >"$PROFILE/bin/xdg-open" <<'SHIM'
#!/usr/bin/env bash
set -euo pipefail
u=${1:-}
case $u in
  https://login.eveonline.com/*) curl -fsS -L --max-time 20 -o /dev/null "${EVECYNO_TEST_ESI_BASE_URL%/}/${u#https://login.eveonline.com/}" ;;
  *) exit 1 ;;
esac
SHIM
chmod +x "$PROFILE/bin/xdg-open"

# The environment of every host start (ENVV): the profile and the four testhooks variables. PATH is the profile's bin, /usr/bin and /bin only: no
# directory under the real home, so the host's Claude CLI provider finds no `claude` (the host and cynod run by absolute path; node is not needed at run time). XDG dirs and a dead session bus keep the desktop entry, the
# portal and the keychain away from the owner's home; cynod takes its secrets from the file.
ENVV=(EVECYNO_TEST_USER_DATA="$PROFILE/electron" CYNOD_DATA_DIR="$PROFILE/cynod" CYNOD_KEYCHAIN_SERVICE=eve-cyno-desktop-test-run
  EVECYNO_TEST_SSO_METADATA_URL="$FAKE/.well-known/oauth-authorization-server" EVECYNO_TEST_ESI_BASE_URL="$FAKE"
  EVECYNO_TEST_SECRETS_FILE="$PROFILE/secrets.json" EVECYNO_CALLBACK_PORT="$cb" EVECYNO_TEST_DATAAPI_BASE="http://127.0.0.1:$dport"
  EVE_LOGS_DIR="$PROFILE/eve-logs" HOME="$PROFILE/home"
  XDG_DATA_HOME="$PROFILE/xdg/data" XDG_CONFIG_HOME="$PROFILE/xdg/config" XDG_CACHE_HOME="$PROFILE/xdg/cache"
  DBUS_SESSION_BUS_ADDRESS=unix:path=/dev/null/no-bus PATH="$PROFILE/bin:/usr/bin:/bin" GOWORK=off)
# unset test-build switches of the caller that would point the app at a real address or at the owner's files
UNSETV=(-u EVECYNO_TEST_INDEX_URL -u EVECYNO_TEST_UPDATE_URL -u EVECYNO_TEST_APPIMAGE -u EVECYNO_CLIENT_ID -u EVECYNO_FIXTURES -u EVECYNO_TEST_ONBOARDING -u APPIMAGE -u APPDIR)
control() { "${NSI[@]}" curl -fsS --max-time 5 -X POST -d "$1" "$FAKE/__control" >/dev/null </dev/null; }

# --- sign in the scenario's pilots: one --test=add run each, on the profile the host then opens ---
for pilot in $PILOTS; do
  control "{\"next\":$pilot}" || die "the fake refused a control"
  : >"$LOGS/add.log"
  "${NSI[@]}" env "${UNSETV[@]}" "${ENVV[@]}" timeout 90 "$ELECTRON" host --ozone-platform=x11 --test=add >"$LOGS/add.log" 2>&1 </dev/null || true
  grep -q '^ADD_RESULT {"code":"","duplicate":false}$' "$LOGS/add.log" || die "signing in pilot $pilot failed (see $LOGS/add.log: $(grep -h 'ADD_RESULT' "$LOGS/add.log" | head -1))"
done
[ -z "$PILOTS" ] || control '{"next":90000101}'

# --- the host: the plain start, no --test= ---
spawn host "$LOGS/host.log" env "${UNSETV[@]}" "${ENVV[@]}" "$ELECTRON" host --ozone-platform=x11
host=$SPAWNED
win=""
for ((i = 0; i < ${ACCEPT_APP_READY_S:-120} * 2; i++)); do
  kill -0 "$host" 2>/dev/null || die "the host exited (see $LOGS/host.log)"
  # Electron's windows belong to a helper of the host (its _NET_WM_PID is not the host's), so every process of the host's group is asked. The pid
  # property holds the pid inside the private pid namespace: the last number of NSpid in /proc/<pid>/status (the outside pid is the first).
  for op in $(pgrep -g "$host" 2>/dev/null || true); do
    hp=$(awk '/^NSpid:/{print $NF}' "/proc/$op/status" 2>/dev/null || true); [ -n "$hp" ] || continue
    for w in $(xdotool search --onlyvisible --pid "$hp" 2>/dev/null || true); do
    geo=$(xdotool getwindowgeometry --shell "$w" 2>/dev/null || true)
    wd=$(sed -n 's/^WIDTH=//p' <<<"$geo"); ht=$(sed -n 's/^HEIGHT=//p' <<<"$geo")
    if [ "${wd:-0}" -ge 300 ] && [ "${ht:-0}" -ge 200 ]; then win=$w; break 2; fi
  done; done
  [ -n "$win" ] && break
  sleep 0.5
done
[ -n "$win" ] || die "no window of the host within ${ACCEPT_APP_READY_S:-120} s (see $LOGS/host.log)"
xdotool windowsize "$win" 1300 900 && xdotool windowmove "$win" 0 0 || true
sleep 1
geo=$(xdotool getwindowgeometry --shell "$win")
[ "$(sed -n 's/^WIDTH=//p' <<<"$geo")x$(sed -n 's/^HEIGHT=//p' <<<"$geo")" = 1300x900 ] || die "the window is not 1300x900 after the resize: $(tr '\n' ' ' <<<"$geo")"
READY=1
echo "ACCEPT_APP_READY $host $win"
