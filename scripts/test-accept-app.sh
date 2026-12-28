#!/usr/bin/env bash
# Test for scripts/accept-app.sh. Run it under a private display, in a capped scope:
#   scripts/headless.sh scripts/test-accept-app.sh
# Refusal checks first (no display needed, nothing starts): a profile inside the owner's config dir, a non-empty profile, an unknown scenario and a
# display that is not a scripts/headless.sh one, each exit 2 and nothing created. Then, only under scripts/headless.sh, one real run: start (scenario
# fit-pilots) prints ACCEPT_APP_READY within 120 s (builds that run first are not counted), the window exists at 1300x900, the fake saw the
# three sign-ins, stop leaves no process of the run, and a second stop is harmless. Last, a grep over the script: no read of the owner's profile or
# a keychain. Also the whitelist root (bwrap): what exists inside, read through `probe` (names only). Never touches the owner's profile; the run profile is a new temp dir. Exit 0 all passed, 1 a check failed, 2 not under headless.sh.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
APP=$ROOT/scripts/accept-app.sh
T=$(mktemp -d /tmp/evecyno-selftest-accept-XXXXXX)
fails=0
check() { if [ "$2" = ok ]; then echo "PASS $1"; else echo "FAIL $1: $2"; fails=$((fails + 1)); fi; }
P=$T/live
P2=$T/live2
P3=$T/live3
P4=$T/live4
P5=$T/pp5/live5
P6=$T/live6
P7=$T/live7
P8=$T/live8
P9=$T/live9
P10=$T/live10
LINK=$ROOT/host/plugins/zz-accept-link
KEEP=$ROOT/host/plugins/zz-accept-keep
cleanup() {
  "$APP" stop --profile "$P" >/dev/null 2>&1 || true; "$APP" stop --profile "$P2" >/dev/null 2>&1 || true
  "$APP" stop --profile "$P3" >/dev/null 2>&1 || true; "$APP" stop --profile "$P4" >/dev/null 2>&1 || true
  "$APP" stop --profile "$P5" >/dev/null 2>&1 || true; "$APP" stop --profile "$P6" >/dev/null 2>&1 || true; "$APP" stop --profile "$P7" >/dev/null 2>&1 || true; "$APP" stop --profile "$P8" >/dev/null 2>&1 || true; "$APP" stop --profile "$P9" >/dev/null 2>&1 || true; "$APP" stop --profile "$P10" >/dev/null 2>&1 || true; [ -z "${SLEEP10:-}" ] || kill -KILL "$SLEEP10" 2>/dev/null || true; rm -f "$LINK"; [ -z "${OSLEEP:-}" ] || kill -KILL "$OSLEEP" 2>/dev/null || true
  rm -rf "$KEEP"; rmdir "$ROOT/host/plugins" 2>/dev/null || true; rm -rf "$T"
}
trap cleanup EXIT

# exit_is <name> <want> <cmd...>
exit_is() { local name=$1 want=$2 rc=0; shift 2; "$@" >"$T/out" 2>&1 || rc=$?; [ "$rc" = "$want" ] && check "$name" ok || check "$name" "exit $rc, want $want: $(head -c 200 "$T/out")"; }

# exit_msg <name> <want> <pattern> <cmd...>: exit code and a pattern in the output (each run is capped: a start that is not refused must not go on building)
exit_msg() { local name=$1 want=$2 pat=$3 rc=0; shift 3; timeout 8 "$@" >"$T/out" 2>&1 || rc=$?; if [ "$rc" = "$want" ] && grep -q -- "$pat" "$T/out"; then check "$name" ok; else check "$name" "exit $rc, want $want with '$pat': $(head -c 200 "$T/out")"; fi; }

# --- refusals: before anything starts ---
# The probes use :89, a display with no server and no lock file: if a refusal broke, nothing could open a window anywhere.
OWNER=${XDG_CONFIG_HOME:-$HOME/.config}/eve-cyno-desktop-accept-test-never-created
exit_is "refuse a profile in the owner's config dir" 2 env DISPLAY=:89 "$APP" start --profile "$OWNER" --scenario none
[ ! -e "$OWNER" ] && check "the owner path was not created" ok || check "the owner path was not created" "it exists"
exit_is "refuse a profile in the owner's test config dir" 2 env DISPLAY=:89 "$APP" start --profile "$HOME/.config/eve-cyno-desktop-test/x" --scenario none
# the owner's config dir from the passwd entry, with HOME and XDG_CONFIG_HOME pointing elsewhere (a probe)
PWHOME=$(getent passwd "$(id -u)" | cut -d: -f6)
exit_msg "refuse the owner's config dir named by passwd (HOME stubbed)" 2 "inside the owner's config dir" env -u XDG_CONFIG_HOME HOME="$T/stubhome0" DISPLAY=:89 "$APP" start --profile "$PWHOME/.config/eve-cyno-desktop-test/x" --scenario none
exit_msg "a refusal message does not end in its exit code" 2 "config dir\$" env DISPLAY=:89 "$APP" start --profile "$HOME/.config/eve-cyno-desktop-test/x" --scenario none
mkdir "$T/full"; : >"$T/full/file"
exit_is "refuse a non-empty profile" 2 "$APP" start --profile "$T/full" --scenario none
exit_is "refuse a relative profile" 2 "$APP" start --profile rel --scenario none
exit_is "refuse an unknown scenario" 2 "$APP" start --profile "$T/new" --scenario nope
exit_is "refuse a missing scenario value" 2 "$APP" start --profile "$T/new"
exit_is "refuse no display" 2 env -u DISPLAY -u EVECYNO_HEADLESS "$APP" start --profile "$T/new" --scenario none
exit_is "refuse a real display" 2 env -u EVECYNO_HEADLESS DISPLAY=:89 "$APP" start --profile "$T/new" --scenario none
exit_is "refuse a forged headless flag without its Xvfb" 2 env DISPLAY=:89 EVECYNO_HEADLESS=1 EVECYNO_HEADLESS_XVFB_PID=999999999 "$APP" start --profile "$T/new" --scenario none
# a live pid that is no Xvfb, on a display number outside the headless.sh range and inside it
exit_msg "refuse a live unrelated pid as the Xvfb (DISPLAY=:89)" 2 'headless.sh display' env DISPLAY=:89 EVECYNO_HEADLESS=1 EVECYNO_HEADLESS_XVFB_PID=$$ "$APP" start --profile "$T/new" --scenario none
exit_msg "refuse a live unrelated pid as the Xvfb (DISPLAY=:97)" 2 'headless.sh display' env DISPLAY=:97 EVECYNO_HEADLESS=1 EVECYNO_HEADLESS_XVFB_PID=$$ "$APP" start --profile "$T/new" --scenario none
# the main checkout: a fresh repository holding a copy of the script is its own main checkout
mkdir -p "$T/main/scripts"; git -C "$T/main" init -q; cp "$APP" "$T/main/scripts/"
exit_msg "refuse the main checkout" 2 'main checkout' env DISPLAY=:89 "$T/main/scripts/accept-app.sh" start --profile "$T/new" --scenario none
[ ! -e "$T/new" ] && check "a refused start created nothing" ok || check "a refused start created nothing" "$T/new exists"

# no line of this test names the user's real display (the pattern is built so that this line does not match itself)
rd=$(grep -nE "DISPLAY=:$(printf 0)([^0-9]|\$)" "$0" || true)
[ -z "$rd" ] && check "no line of the test names the real display" ok || check "no line of the test names the real display" "$rd"

# --- the script never reads the owner's profile or a keychain ---
# the only lines that name the owner's config dir are the refusal's path comparison
named=$(grep -n 'eve-cyno-desktop' "$APP" | grep -v 'case \$PROFILE in' | grep -v 'CYNOD_KEYCHAIN_SERVICE=eve-cyno-desktop-test-run' | grep -v '^[0-9]*:#' || true)
[ -z "$named" ] && check "the owner profile is named only in the refusal" ok || check "the owner profile is named only in the refusal" "$named"
kc=$(grep -nE 'secret-tool|keyctl|gnome-keyring|kwallet|libsecret|\.config/eve' "$APP" | grep -v '^[0-9]*:#' | grep -v '/\.config"' || true)
[ -z "$kc" ] && check "no keychain tool in the script" ok || check "no keychain tool in the script" "$kc"

# no public IP address in the script or its test: only loopback and the documentation ranges (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24)
pubip=$(grep -noE '\b[0-9]{1,3}(\.[0-9]{1,3}){3}\b' "$0" "$APP" | grep -vE ':(127\.0\.0\.1|192\.0\.2\.[0-9]+|198\.51\.100\.[0-9]+|203\.0\.113\.[0-9]+)$' || true)
[ -z "$pubip" ] && check "no public IP address in the script or its test" ok || check "no public IP address in the script or its test" "$pubip"

# --- one real run ---
if [ "${EVECYNO_HEADLESS:-}" != 1 ] || [ -z "${EVECYNO_HEADLESS_XVFB_PID:-}" ]; then
  echo "test-accept-app: the live part needs scripts/headless.sh (a private display); the refusal checks ran" >&2
  (( fails == 0 )) || exit 1
  exit 2
fi
t0=$SECONDS
# an inherited descriptor of the caller (a directory outside the sandbox): no process inside may hold it
mkdir "$T/fd9dir"; exec 9<"$T/fd9dir"
rc=0; "$APP" start --profile "$P" --scenario fit-pilots >"$T/start.out" 2>"$T/start.err" || rc=$?
took=$((SECONDS - t0))
exec 9<&-
ready=$(grep '^ACCEPT_APP_READY [0-9]* [0-9]*$' "$T/start.out" || true)
if [ "$rc" != 0 ] || [ -z "$ready" ]; then
  check "start prints ACCEPT_APP_READY" "exit $rc: $(tail -c 400 "$T/start.err")"
else
  check "start prints ACCEPT_APP_READY" ok
  read -r _ hostpid win <<<"$ready"
  if grep -q '^accept-app: \(npm ci\|cynod\|plugin\|host\)' "$T/start.err"; then echo "INFO start took ${took}s including builds"
  elif (( took <= 120 )); then check "ready within 120 s (took ${took}s)" ok; else check "ready within 120 s" "took ${took}s"; fi
  kill -0 "$hostpid" 2>/dev/null && check "the host pid is alive" ok || check "the host pid is alive" "gone"
  geo=$(xdotool getwindowgeometry --shell "$win" 2>&1 || true)
  [ "$(sed -n 's/^WIDTH=//p' <<<"$geo")x$(sed -n 's/^HEIGHT=//p' <<<"$geo")" = 1300x900 ] && check "the window exists at 1300x900" ok || check "the window exists at 1300x900" "$(tr '\n' ' ' <<<"$geo")"
  case $DISPLAY in :9[0-9]|:1[0-9][0-9]) check "the window is on the private display" ok ;; *) check "the window is on the private display" "DISPLAY=$DISPLAY" ;; esac
  port=$(sed -n 's/^FAKE_SSO_READY \([0-9][0-9]*\)$/\1/p' "$P/logs/fake-sso.log")
  stats=$("$APP" probe --profile "$P" -- curl -fsS --max-time 5 "http://127.0.0.1:$port/__stats" 2>/dev/null || true)
  ok=$(node -e 'const s = JSON.parse(process.argv[1] || "{}"); console.log((s["/v2/oauth/token"] || {}).requests || 0)' "$stats")
  (( ok >= 3 )) && check "the fake saw three token requests (the sign-ins) ($ok)" ok || check "the fake issued the sign-in tokens of three pilots" "token requests: $ok"
  [ -s "$P/secrets.json" ] && check "the secrets file is under the profile" ok || check "the secrets file is under the profile" "missing"
  [ -f "$P/ctl/accept-app.pids" ] && check "the pids file is recorded" ok || check "the pids file is recorded" "missing"
  recorded=$(awk '{print $2}' "$P/ctl/accept-app.pids" | tr '\n' ' ')
  [ "$(wc -w <<<"$recorded")" = 4 ] && check "the pids file names four processes (the namespace holder, two fakes and the host)" ok || check "the pids file names four processes" "$recorded"
  # the app's environment: the live host and its cynod
  cynodpid=$(pgrep -g "$hostpid" -x cynod | head -1 || true)
  [ -n "$cynodpid" ] && check "cynod serve runs in the host's group" ok || check "cynod serve runs in the host's group" "none"
  envof() { tr '\0' '\n' <"/proc/$1/environ" 2>/dev/null || true; }
  # the private network namespace: the host, cynod and each fake share one, and it is not the test's own
  mine=$(readlink /proc/self/ns/net)
  # the recorded pid of a run is its group leader (nsenter, outside the pid namespace); the app process is its child
  kid() { pgrep -P "$1" 2>/dev/null | head -1 || true; }
  hostkid=$(kid "$hostpid")
  hostns=$(readlink "/proc/${hostkid:-0}/ns/net" 2>/dev/null || true)
  [ -n "$hostns" ] && [ "$hostns" != "$mine" ] && check "the host is in a network namespace that is not the test's own" ok || check "the host is in a network namespace that is not the test's own" "host=${hostns:-none} test=$mine"
  for who in "cynod:${cynodpid:-0}" "fake-sso:$(kid "$(awk '$1=="fake-sso"{print $2}' "$P/ctl/accept-app.pids")")" "fake-dataapi:$(kid "$(awk '$1=="fake-dataapi"{print $2}' "$P/ctl/accept-app.pids")")" "netns:$(awk '$1=="netns"{print $2}' "$P/ctl/accept-app.pids")"; do
    ns=$(readlink "/proc/${who#*:}/ns/net" 2>/dev/null || true)
    [ -n "$ns" ] && [ "$ns" = "$hostns" ] && check "${who%%:*} is in the host's network namespace" ok || check "${who%%:*} is in the host's network namespace" "got ${ns:-none}, host ${hostns:-none}"
  done
  devs=$(tail -n +3 "/proc/${hostkid:-0}/net/dev" 2>/dev/null | cut -d: -f1 | tr -d ' ' | tr '\n' ' ')
  [ "$devs" = "lo " ] && check "the host's namespace has the interface lo only" ok || check "the host's namespace has the interface lo only" "interfaces: ${devs:-none}"
  # a probe inside the namespace, through the script's own helper: a connect to a non-loopback address fails at once, the fake SSO port answers
  cat >"$P/logs/probe.js" <<'JS'
const net = require("node:net");
const go = (host, port) => new Promise((res) => { const t0 = Date.now(); const s = net.connect({ host, port, timeout: 3000 });
  s.on("connect", () => { s.destroy(); res("connected"); }); s.on("error", (e) => res(e.code + " after " + (Date.now() - t0) + " ms")); s.on("timeout", () => { s.destroy(); res("timeout"); }); });
(async () => { console.log("EXT " + await go("192.0.2.1", 80)); console.log("EXT2 " + await go("198.51.100.1", 443)); console.log("LOOP " + await go("127.0.0.1", Number(process.argv[2]))); })();
JS
  pr=$("$APP" probe --profile "$P" -- "$(realpath "$(command -v node)")" "$P/logs/probe.js" "$port" 2>&1 || true)
  grep -qE '^EXT (ENETUNREACH|EHOSTUNREACH) after [0-9]{1,3} ms$' <<<"$pr" && grep -qE '^EXT2 (ENETUNREACH|EHOSTUNREACH) after [0-9]{1,3} ms$' <<<"$pr" && check "a probe in the namespace: a non-loopback connect fails at once" ok || check "a probe in the namespace: a non-loopback connect fails at once" "$(head -c 300 <<<"$pr" | tr '\n' ';')"
  grep -qx 'LOOP connected' <<<"$pr" && check "a probe in the namespace: the fake SSO port answers" ok || check "a probe in the namespace: the fake SSO port answers" "$(head -c 300 <<<"$pr" | tr '\n' ';')"
  dport=$(sed -n 's|^EVECYNO_TEST_DATAAPI_BASE=http://127.0.0.1:\([0-9]*\)$|\1|p' <<<"$(envof "${hostkid:-0}")")
  # the fakes are invisible from outside: the test's own loopback does not reach their ports
  if curl -s --max-time 2 -o /dev/null "http://127.0.0.1:$port/__stats" || curl -s --max-time 2 -o /dev/null "http://127.0.0.1:$dport/"; then check "the fakes are not reachable from outside the namespace" "an outside connect answered"; else check "the fakes are not reachable from outside the namespace" ok; fi
  # the mount namespace: the host shares the holder's, it is not the test's own, and inside it the owner's home, session bus and display are hidden
  mnt0=$(grep -c accept /proc/self/mountinfo || true)
  hostmnt=$(readlink "/proc/${hostkid:-0}/ns/mnt" 2>/dev/null || true)
  holdmnt=$(readlink "/proc/$(awk '$1=="netns"{print $2}' "$P/ctl/accept-app.pids")/ns/mnt" 2>/dev/null || true)
  [ -n "$hostmnt" ] && [ "$hostmnt" != "$(readlink /proc/self/ns/mnt)" ] && [ "$hostmnt" = "$holdmnt" ] && check "the host is in the holder's mount namespace, not the test's own" ok || check "the host is in the holder's mount namespace, not the test's own" "host=${hostmnt:-none} holder=${holdmnt:-none} test=$(readlink /proc/self/ns/mnt)"
  # only what the app needs lies under the passwd home: the first path component of the checkout, the profile and the node binary's dir (when they are under it)
  nodedir=$(dirname "$(realpath "$(command -v node)")")
  allowed=""; for keep in "$ROOT" "$P" "$nodedir"; do case $keep in "$PWHOME"/*) rel=${keep#"$PWHOME"/}; allowed="$allowed ${rel%%/*}" ;; esac; done
  homels=$("$APP" probe --profile "$P" -- ls -A "$PWHOME" 2>&1 || true)
  extra=""; for e in $homels; do case " $allowed " in *" $e "*) ;; *) extra="$extra $e" ;; esac; done
  [ -z "$extra" ] && check "inside the namespace the passwd home lists only what the app needs" ok || check "inside the namespace the passwd home lists only what the app needs" "unexpected entries:${extra:0:200}"
  # markers the test knows without reading the owner's files: these dot-dirs are not part of the app's binds, so they must not exist inside
  markers=""; for m in .config .ssh .local .claude .cache; do case " $allowed " in *" $m "*) ;; *) markers="$markers $m" ;; esac; done
  "$APP" probe --profile "$P" -- sh -c 'h=$1; shift; for m in "$@"; do test ! -e "$h/$m" || { echo "visible: $m"; exit 1; }; done' _ "$PWHOME" $markers >"$T/markers.out" 2>&1 && check "inside the namespace the home has no${markers} (.config and .ssh are always among them)" ok || check "inside the namespace the home has none of${markers}" "$(head -c 100 "$T/markers.out")"
  rundir=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
  "$APP" probe --profile "$P" -- sh -c 'test ! -e "$1/bus" && test ! -e "$1/systemd/private" && test ! -e "$1/systemd"' _ "$rundir" && check "inside the namespace the session bus and the systemd socket do not exist" ok || check "inside the namespace the session bus and the systemd socket do not exist" "$(ls "$rundir" 2>/dev/null | head -c 100 | tr '\n' ' ') visible"
  xl=$("$APP" probe --profile "$P" -- sh -c 'cd /tmp/.X11-unix && ls -A && for f in *; do test -S "$f" || echo "notsocket:$f"; done' 2>&1 | tr '\n' ' ')
  [ "$xl" = "X${DISPLAY#:} " ] && check "inside the namespace /tmp/.X11-unix holds exactly the run's own display socket" ok || check "inside the namespace /tmp/.X11-unix holds exactly the run's own display socket" "got '$xl', want 'X${DISPLAY#:} '"
  # the checkout is bound read only; a write to the profile works
  "$APP" probe --profile "$P" -- sh -c 'touch "$1/.accept-ro-probe" 2>/dev/null' _ "$ROOT" && { rm -f "$ROOT/.accept-ro-probe"; check "inside the namespace the checkout is read only" "a write worked"; } || check "inside the namespace the checkout is read only" ok
  "$APP" probe --profile "$P" -- sh -c 'touch "$1/.w" && rm "$1/.w"' _ "$P/logs" && check "inside the namespace the profile is writable" ok || check "inside the namespace the profile is writable" "write failed"
  # the owner's processes are not a way round: /proc/<pid>/root of the test's own shell must not show the home
  "$APP" probe --profile "$P" -- sh -c 'test -e "/proc/$1/root$2/.config"' _ "$$" "$PWHOME" >/dev/null 2>&1 && check "inside the namespace /proc/<outside pid>/root does not show the home" "it shows .config" || check "inside the namespace /proc/<outside pid>/root does not show the home" ok
  # --- the whitelist root: names only, read through probe ---
  inside() { "$APP" probe --profile "$P" -- "$@" 2>&1 || true; }
  firstc() { local x=${1#/}; echo "${x%%/*}"; }
  # the first path components of the binds (checkout, profile, node's directory), when they are not under /usr
  bindtops=""; for keep in "$ROOT" "$P" "$nodedir" "$PWHOME"; do case $keep in /usr/*) ;; *) bindtops="$bindtops $(firstc "$keep")" ;; esac; done
  want=$(printf '%s\n' bin dev etc lib lib64 proc run sbin tmp usr var $bindtops | sort -u | tr '\n' ' ')
  got=$(inside ls -A / | sort -u | tr '\n' ' ')
  [ "$got" = "$want" ] && check "inside, ls -A / is exactly the listed names" ok || check "inside, ls -A / is exactly the listed names" "got '$got', want '$want'"
  got=$(inside ls -A /run | tr '\n' ' ')
  [ -z "$got" ] && check "inside, /run is empty (no docker.sock, no dbus, no user)" ok || check "inside, /run is empty (no docker.sock, no dbus, no user)" "got '$got'"
  tmpwant=".X11-unix"; for keep in "$ROOT" "$P" "$nodedir"; do case $keep in /tmp/*) tmpwant="$tmpwant $(firstc "${keep#/tmp}")" ;; esac; done
  tmpwant=$(printf '%s\n' $tmpwant | sort -u | tr '\n' ' ')
  got=$(inside ls -A /tmp | grep -v '^scoped_dir' | sort -u | tr '\n' ' ') # scoped_dir*: Chromium's own scratch dir, made by the app inside
  [ "$got" = "$tmpwant" ] && check "inside, /tmp holds only .X11-unix (and the profile's first component)" ok || check "inside, /tmp holds only .X11-unix (and the profile's first component)" "got '$got', want '$tmpwant'"
  got=$(inside sh -c 'echo "shm:$(ls -A /dev/shm | tr "\n" " ") vartmp:$(ls -A /var/tmp | tr "\n" " ") var:$(ls -A /var | tr "\n" " ")"')
  [ "$got" = "shm: vartmp: var:cache tmp " ] && check "inside, /dev/shm and /var/tmp are empty and /var holds only cache and tmp" ok || check "inside, /dev/shm and /var/tmp are empty and /var holds only cache and tmp" "got '$got'"
  inside sh -c 'echo x >/tmp/accept-inside-marker && echo x >/dev/shm/accept-inside-marker' >/dev/null
  [ ! -e /tmp/accept-inside-marker ] && [ ! -e /dev/shm/accept-inside-marker ] && check "a file made inside /tmp or /dev/shm does not appear outside" ok || { check "a file made inside /tmp or /dev/shm does not appear outside" "it appeared"; rm -f /tmp/accept-inside-marker /dev/shm/accept-inside-marker; }
  # no outside socket: the owner's loopback services are not reachable (a listener of this test on the test's own loopback stays unreachable)
  node -e 'const s = require("node:net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); setTimeout(() => process.exit(0), 60000); })' >"$T/lport" &
  lpid=$!; sleep 1; lport=$(cat "$T/lport")
  cat >"$P/logs/conn.js" <<'JS'
const s = require("node:net").connect({ host: "127.0.0.1", port: Number(process.argv[2]), timeout: 3000 });
s.on("connect", () => { console.log("connected"); process.exit(0); }); s.on("error", (e) => { console.log(e.code); process.exit(0); }); s.on("timeout", () => { console.log("timeout"); process.exit(0); });
JS
  got=$(inside "$(realpath "$(command -v node)")" "$P/logs/conn.js" "$lport")
  [ "$got" = ECONNREFUSED ] && check "inside, a listener on the test's own loopback is not reachable" ok || check "inside, a listener on the test's own loopback is not reachable" "got '$got'"
  kill "$lpid" 2>/dev/null || true
  got=$(inside ip -o link show lo)
  grep -q '<LOOPBACK,UP' <<<"$got" && check "inside, loopback is up" ok || check "inside, loopback is up" "got '${got:0:100}'"
  # the environment inside is the allowlist only: none of the caller's variables
  got=$(inside env | cut -d= -f1 | grep -vxE 'PATH|HOME|DISPLAY|LANG|LC_ALL|TZ|PWD|SHLVL|OLDPWD|_' | tr '\n' ' ' || true)
  [ -z "$got" ] && check "inside, the environment holds only the allowlist" ok || check "inside, the environment holds only the allowlist" "extra: $got"
  # the owner's name and host name are not in /etc: a generated passwd and group, an empty hostname, a neutral UTS name. Values are
  # compared, never printed. The home path stays in passwd (the checkout lies under it too), so only the name and comment fields are searched.
  uidline=$(inside getent passwd "$(id -u)")
  [ -n "$uidline" ] && [ -z "$(cut -d: -f5 <<<"$uidline")" ] && check "inside, field 5 of the uid's passwd line is empty" ok || check "inside, field 5 of the uid's passwd line is empty" "line has $(awk -F: '{print NF}' <<<"$uidline") fields, field 5 length $(cut -d: -f5 <<<"$uidline" | wc -c)"
  [ "$(inside sh -c 'wc -c </etc/hostname')" = 0 ] && check "inside, /etc/hostname is empty" ok || check "inside, /etc/hostname is empty" "got '$(inside sh -c 'wc -c </etc/hostname')'"
  [ "$(inside uname -n)" = accept-app ] && check "inside, the host name is the neutral accept-app" ok || check "inside, the host name is the neutral accept-app" "got a different name"
  [ "$(inside sh -c 'cut -d: -f1 /etc/passwd | sort | tr "\n" " "; cut -d: -f1 /etc/group | sort | tr "\n" " "')" = "app root app root " ] && check "inside, passwd and group hold only root and the uid's neutral entry" ok || check "inside, passwd and group hold only root and the uid's neutral entry" "got '$(inside sh -c 'cut -d: -f1 /etc/passwd | tr "\n" " "')'"
  ownname=$(id -un); ownhost=$(uname -n)
  if inside sh -c 'cut -d: -f1,5 /etc/passwd; cat /etc/group /etc/hosts /etc/hostname' | grep -qwF -e "$ownname" -e "$ownhost" && [ "$ownhost" != localhost ]; then check "inside, /etc holds neither the owner's login name nor the host name" "found in passwd, group, hosts or hostname"; else check "inside, /etc holds neither the owner's login name nor the host name" ok; fi
  # /etc is a whitelist too: an empty tmpfs that holds only the listed names. Values are compared inside, never printed.
  ETCWANT="fonts group hostname hosts ld.so.cache localtime nsswitch.conf passwd"
  got=$(inside ls -A /etc | sort | tr '\n' ' '); want=$(printf '%s\n' $ETCWANT | sort | tr '\n' ' ')
  [ "$got" = "$want" ] && check "inside, ls -A /etc is exactly the listed names" ok || check "inside, ls -A /etc is exactly the listed names" "got '$got', want '$want'"
  owncomment=$(getent passwd "$(id -u)" | cut -d: -f5)
  etcneedles=(-e "$ownname" -e "$ownhost"); IFS=, read -ra cparts <<<"$owncomment"; for c in "${cparts[@]}"; do [ -z "$c" ] || etcneedles+=(-e "$c"); done
  got=$(inside grep -rlIFw "${etcneedles[@]}" /etc | wc -l)
  [ "$got" = 0 ] && check "inside, no file under /etc holds the login name, the comment field or the host name" ok || check "inside, no file under /etc holds the login name, the comment field or the host name" "$got file(s) match"
  got=$(inside find /etc -iname "*$ownhost*" -o -iname "*$ownname*" | wc -l)
  [ "$got" = 0 ] && check "inside, no file name under /etc holds the login name or the host name" ok || check "inside, no file name under /etc holds the login name or the host name" "$got name(s) match"
  [ "$(inside sh -c 'cat /etc/passwd /etc/group | wc -c' | tr -d ' ')" -gt 0 ] && check "inside, passwd and group are not empty" ok || check "inside, passwd and group are not empty" "empty"
  # nothing inside has the caller's terminal or stdin: a pseudo terminal makes the test's probe a session member with a controlling tty
  cat >"$P/logs/ttyprobe.sh" <<'SH'
test -t 0 && echo "stdin=tty" || echo "stdin=notty"
bad=""
for d in /proc/[0-9]*; do s=$(cat "$d/stat" 2>/dev/null) || continue; s=${s##*) }; set -- $s; [ "$5" = 0 ] || bad="$bad ${d#/proc/}"; done
echo "tty_nr_nonzero:$bad"
SH
  got=$(script -qec "$APP probe --profile $P -- sh $P/logs/ttyprobe.sh" /dev/null 2>&1 </dev/null | tr -d '\r' | tr '\n' ' ' || true)
  [ "$got" = "stdin=notty tty_nr_nonzero: " ] && check "a probe run from a terminal: stdin is not the terminal and no process inside has a controlling terminal" ok || check "a probe run from a terminal: stdin is not the terminal and no process inside has a controlling terminal" "got '${got:0:200}'"
  [ "$(echo piped | "$APP" probe --profile "$P" -- cat 2>&1)" = piped ] && check "a probe keeps a pipe as its stdin" ok || check "a probe keeps a pipe as its stdin" "the pipe was lost"
  got=$(grep -n '"\${NS\[@\]}"' "$APP" | grep -v 'setsid bash -c' | grep -v 'NSI=(setsid' | cut -c1-80 || true)$(grep -n 'NSI\[@\]' "$APP" | grep -v '</dev/null' | grep -v 'exec "\${NSI\[@\]}" "\${REST\[@\]}"' | cut -c1-80 || true)
  [ -z "$got" ] && check "every entry into the sandbox but a probe is in a new session with stdin from /dev/null" ok || check "every entry into the sandbox but a probe is in a new session with stdin from /dev/null" "$got"
  # private pid, ipc and uts namespaces
  insn=$(inside sh -c 'echo "$(readlink /proc/self/ns/pid) $(readlink /proc/self/ns/ipc) $(readlink /proc/self/ns/uts)"')
  outn="$(readlink /proc/self/ns/pid) $(readlink /proc/self/ns/ipc) $(readlink /proc/self/ns/uts)"
  bad=""; for i in 1 2 3; do [ "$(cut -d' ' -f$i <<<"$insn")" != "$(cut -d' ' -f$i <<<"$outn")" ] || bad="$bad $i"; done
  [ -z "$bad" ] && [ "$(wc -w <<<"$insn")" = 3 ] && check "inside, the pid, ipc and uts namespaces are private" ok || check "inside, the pid, ipc and uts namespaces are private" "shared fields:$bad ($insn)"
  # no process inside holds a descriptor that leads outside the listed paths (fd 9 of the caller was a directory outside)
  got=$(inside sh -c 'for f in /proc/[0-9]*/fd/*; do t=$(readlink "$f" 2>/dev/null) || continue; case $t in /*) case $t in /dev/*|/proc/*|/usr/*|/etc/*|/tmp/.X11-unix/*|"$1"/*|"$2"/*|"$3"/*) ;; *) echo "$f -> $t" ;; esac ;; esac; done' _ "$ROOT" "$P" "$nodedir" | head -5 | tr '\n' ';')
  [ -z "$got" ] && check "inside, no process holds a descriptor that leads outside the listed paths" ok || check "inside, no process holds a descriptor that leads outside the listed paths" "$got"
  got=$(inside sh -c 'ls /proc/[0-9]*/fd/9 2>/dev/null | head -3 | tr "\n" " "')
  [ -z "$got" ] && check "inside, no process holds the caller's fd 9" ok || check "inside, no process holds the caller's fd 9" "$got"
  # Electron's own sandbox is on: a renderer has Seccomp 2 and its own user namespace (read from outside: inside, its ns links are not readable)
  rp=$(pgrep -g "$hostpid" -f -- '--type=renderer' | head -1 || true)
  rsec=$(sed -n 's/^Seccomp:[[:space:]]*//p' "/proc/${rp:-0}/status" 2>/dev/null || true)
  rns=$(readlink "/proc/${rp:-0}/ns/user" 2>/dev/null || true); hns=$(readlink "/proc/${hostkid:-0}/ns/user" 2>/dev/null || true)
  [ "$rsec" = 2 ] && [ -n "$rns" ] && [ "$rns" != "$hns" ] && check "Electron's sandbox is on: the renderer has Seccomp 2 and its own user namespace" ok || check "Electron's sandbox is on: the renderer has Seccomp 2 and its own user namespace" "renderer pid '${rp:-none}' Seccomp '$rsec' userns '$rns' (host '$hns')"
  # a probe's nested namespace, left running for stop
  "$APP" probe --profile "$P" -- setsid unshare --user --net sleep 3001 >/dev/null 2>&1 &
  sleep 2
  [ -n "$(inside sh -c 'for d in /proc/[0-9]*; do tr "\0" " " <"$d/cmdline" 2>/dev/null | grep -q "^sleep 3001" && echo y; done')" ] && check "the nested-namespace probe runs inside (the premise)" ok || check "the nested-namespace probe runs inside (the premise)" "not found"
  exit_msg "probe refuses a profile with no namespace" 2 'no private network namespace' "$APP" probe --profile "$T/none-here" -- true
  # no namespace, no start: a unshare that fails makes start refuse (exit 2), before anything is built or started
  mkdir -p "$T/fakebin"; printf '#!/bin/sh\necho "bwrap: simulated failure" >&2\nexit 1\n' >"$T/fakebin/bwrap"; chmod +x "$T/fakebin/bwrap"
  rc=0; PATH="$T/fakebin:$PATH" "$APP" start --profile "$T/nons" --scenario none >"$T/nons.out" 2>&1 || rc=$?
  [ "$rc" = 2 ] && grep -q 'cannot make the sandbox' "$T/nons.out" && [ -z "$(pgrep -fa -- "$T/nons" || true)" ] && check "start refuses without a working sandbox (exit 2, nothing left)" ok || check "start refuses without a working sandbox (exit 2, nothing left)" "exit $rc: $(head -c 200 "$T/nons.out")"
  for who in "host:${hostkid:-0}" "cynod:${cynodpid:-0}"; do
    e=$(envof "${who#*:}")
    grep -qx "EVE_LOGS_DIR=$P/eve-logs" <<<"$e" && check "${who%%:*} environ: EVE_LOGS_DIR is under the profile" ok || check "${who%%:*} environ: EVE_LOGS_DIR is under the profile" "$(grep '^EVE_LOGS_DIR=' <<<"$e" || echo missing)"
    grep -qx "HOME=$P/home" <<<"$e" && check "${who%%:*} environ: HOME is the throwaway home" ok || check "${who%%:*} environ: HOME is the throwaway home" "$(grep '^HOME=' <<<"$e" | sed "s|$HOME|~|" || echo missing)"
  done
  # PATH of the app: the profile's bin first, no entry under the real home, and no `claude` found on it (the host's Claude CLI provider resolves it on PATH)
  for who in "host:${hostkid:-0}" "cynod:${cynodpid:-0}"; do
    apath=$(envof "${who#*:}" | sed -n 's/^PATH=//p')
    bad=$(tr ':' '\n' <<<"$apath" | grep -E "^($HOME|~)(/|$)" | tr '\n' ' ' || true)
    [ -n "$apath" ] && [ -z "$bad" ] && [ "${apath%%:*}" = "$P/bin" ] && check "${who%%:*} environ: PATH starts with the profile bin and has no entry under the real home" ok || check "${who%%:*} environ: PATH starts with the profile bin and has no entry under the real home" "PATH=${apath//$HOME/~} bad=${bad//$HOME/~}"
    found=$(env PATH="$apath" sh -c 'command -v claude' 2>/dev/null || true)
    [ -z "$found" ] && check "${who%%:*} environ: no claude is found on its PATH" ok || check "${who%%:*} environ: no claude is found on its PATH" "found ${found//$HOME/~}"
  done
  [ -d "$P/eve-logs" ] && [ -z "$(ls -A "$P/eve-logs")" ] && [ -d "$P/home" ] && check "eve-logs and home exist under the profile, eve-logs is empty" ok || check "eve-logs and home exist under the profile, eve-logs is empty" "missing or not empty"
  grep -qE '^EVECYNO_TEST_DATAAPI_BASE=http://127\.0\.0\.1:[0-9]+$' <<<"$(envof "${hostkid:-0}")" && check "host environ: EVECYNO_TEST_DATAAPI_BASE is a loopback URL" ok || check "host environ: EVECYNO_TEST_DATAAPI_BASE is a loopback URL" "$(grep '^EVECYNO_TEST_DATAAPI_BASE=' <<<"$(envof "${hostkid:-0}")" || echo missing)"
  dport=$(sed -n 's|^EVECYNO_TEST_DATAAPI_BASE=http://127.0.0.1:\([0-9]*\)$|\1|p' <<<"$(envof "${hostkid:-0}")")
  [ -n "$dport" ] && "$APP" probe --profile "$P" -- curl -s --max-time 3 -o /dev/null -X POST -d '{}' "http://127.0.0.1:$dport/__control" && check "the fake data API answers on that port" ok || check "the fake data API answers on that port" "no answer on ${dport:-none}"
  # a probe: a stub home with a fixture game log under the Proton path; with the app's EVE_LOGS_DIR cynod must print nothing
  stub=$T/stubhome; gl=$stub/.local/share/Steam/steamapps/compatdata/8500/pfx/drive_c/users/steamuser/Documents/EVE/logs/Gamelogs
  mkdir -p "$gl"; printf '%s\n' 'Listener: Fixture Pilot' '[ 2026.01.01 00:00:00 ] (combat) fixture line' >"$gl/20260101_000000_1.txt"
  probe=$(env -i PATH="$PATH" HOME="$stub" CYNOD_DATA_DIR="$T/probe-data" CYNOD_KEYCHAIN_SERVICE=eve-cyno-desktop-test-run EVECYNO_TEST_SECRETS_FILE="$T/probe-secrets.json" EVE_LOGS_DIR="$P/eve-logs" timeout 5 "$ROOT/cynod/bin/test/cynod" logs tail 2>&1 || true)
  [ -z "$probe" ] && check "the review's log probe prints nothing" ok || check "the review's log probe prints nothing" "$(head -c 200 <<<"$probe")"
  copied=$(ls "$ROOT/host/plugins" 2>/dev/null | wc -l)
  (( copied > 0 )) && [ -s "$P/ctl/accept-app.plugins" ] && check "the copied plugin folders are recorded in the profile" ok || check "the copied plugin folders are recorded in the profile" "copied=$copied"
  # a process in the namespace that is in none of the recorded groups (as the app's detached xdg-open is): stop must end it too
  "$APP" probe --profile "$P" -- sleep 120 >/dev/null 2>&1 &
  sleeper=$!; sleep 1
  [ "$(readlink "/proc/$(kid "$sleeper")/ns/net" 2>/dev/null)" = "$hostns" ] && check "the extra probe process runs in the namespace (the premise)" ok || check "the extra probe process runs in the namespace (the premise)" "ns $(readlink "/proc/$(kid "$sleeper")/ns/net" 2>/dev/null || echo none)"
  "$APP" stop --profile "$P" >"$T/stop.out" 2>&1 && check "stop exits 0" ok || check "stop exits 0" "$(cat "$T/stop.out")"
  left=$(pgrep -fa -- "$P" || true)
  [ -z "$left" ] && check "no process names the profile after stop" ok || check "no process names the profile after stop" "$(cut -c1-120 <<<"$left")"
  alive=""; for rp in $recorded; do if kill -0 "$rp" 2>/dev/null || kill -0 -- "-$rp" 2>/dev/null; then alive="$alive $rp"; fi; done
  [ -z "$alive" ] && check "no recorded process or group is left" ok || check "no recorded process or group is left" "alive:$alive"
  if [ -n "$hostmnt" ] && [ "$hostmnt" != "$(readlink /proc/self/ns/mnt)" ]; then
    inmnt=""; for pp in /proc/[0-9]*; do [ "$(readlink "$pp/ns/mnt" 2>/dev/null || true)" = "$hostmnt" ] && inmnt="$inmnt ${pp#/proc/}"; done
    [ -z "$inmnt" ] && check "after stop no process is left in the mount namespace" ok || check "after stop no process is left in the mount namespace" "pids:$inmnt"
  fi
  [ "$(grep -c accept /proc/self/mountinfo || true)" = "$mnt0" ] && check "after stop this namespace has no new mount of the run" ok || check "after stop this namespace has no new mount of the run" "count $mnt0 -> $(grep -c accept /proc/self/mountinfo || true)"
  [ -z "$(pgrep -f '^sleep 3001' || true)" ] && check "stop ends the nested-namespace probe (sleep 3001)" ok || check "stop ends the nested-namespace probe (sleep 3001)" "$(pgrep -fa '^sleep 3001' | head -2 | tr '\n' ';')"
  kill -0 "$sleeper" 2>/dev/null && check "stop ends a probe process that is in no recorded group" "pid $sleeper is alive" || check "stop ends a probe process that is in no recorded group" ok
  kill -KILL "$sleeper" 2>/dev/null || true; wait "$sleeper" 2>/dev/null || true
  kill -0 "$hostpid" 2>/dev/null && check "the host is gone after stop" "pid $hostpid is alive" || check "the host is gone after stop" ok
  st=$(git -C "$ROOT" status --short)
  [ -z "$st" ] && [ ! -e "$ROOT/host/plugins" ] && check "after stop git status is empty and host/plugins is gone" ok || check "after stop git status is empty and host/plugins is gone" "$st"
  "$APP" stop --profile "$P" >/dev/null 2>&1 && check "a second stop is harmless" ok || check "a second stop is harmless" "non-zero exit"
  # --- the records are out of the sandbox's reach ---
  # Scratch targets only: a directory and a process of this test. A double-forked `sleep` whose group leader is gone stands for a daemon of the owner.
  mkdir "$T/victim" "$T/victim2"; echo keep >"$T/victim/f"; : >"$T/victim2/f"
  setsid sh -c 'exec sleep 3002 & exit 0' >/dev/null 2>&1 </dev/null; sleep 1
  OSLEEP=$(pgrep -f '^sleep 3002$' | head -1 || true)
  OGRP=$(ps -o pgid= -p "${OSLEEP:-0}" 2>/dev/null | tr -d ' ' || true)
  rc=0; "$APP" start --profile "$P3" --scenario none >"$T/start3.out" 2>"$T/start3.err" || rc=$?
  if [ "$rc" != 0 ] || ! grep -q '^ACCEPT_APP_READY [0-9]* [0-9]*$' "$T/start3.out" || [ -z "$OSLEEP" ]; then
    check "the third start (records test) prints ACCEPT_APP_READY" "exit $rc, sleeper '$OSLEEP': $(tail -c 300 "$T/start3.err")"
  else
    check "the records of a run live in <profile>/ctl" "$([ -s "$P3/ctl/accept-app.pids" ] && [ -s "$P3/ctl/accept-app.plugins" ] && [ -s "$P3/ctl/accept-app.mntns" ] && [ ! -e "$P3/accept-app.pids" ] && echo ok || echo "ctl: $(ls "$P3/ctl" 2>&1 | tr '\n' ' ') top: $(ls "$P3" | tr '\n' ' ')")"
    ctlsum() { (cd "$P3/ctl" 2>/dev/null && sha256sum -- * 2>/dev/null) || echo none; }
    before=$(ctlsum)
    rel=$(realpath -m --relative-to="$ROOT/host/plugins" "$T/victim")
    # a probe: lines appended from inside (a dir line that leaves the plugin folder, a pid line that names an outside group)
    "$APP" probe --profile "$P3" -- sh -c 'echo "dir $1" >>"$3/accept-app.plugins"; echo "host $2 0" >>"$3/accept-app.pids"' _ "$ROOT/host/plugins/$rel" "$OGRP" "$P3/ctl" >/dev/null 2>&1 || true
    [ "$(ctlsum)" = "$before" ] && check "a line appended to the records from inside does not reach them" ok || check "a line appended to the records from inside does not reach them" "the files changed"
    got=$("$APP" probe --profile "$P3" -- sh -c 'cat "$1/accept-app.pids" 2>/dev/null | wc -l; echo "$(stat -f -c %T "$1")"' _ "$P3/ctl" 2>&1 | tr '\n' ' ')
    [ "$got" = "1 tmpfs " ] && check "inside, <profile>/ctl is an empty tmpfs apart from what the probe wrote" ok || check "inside, <profile>/ctl is an empty tmpfs apart from what the probe wrote" "got '$got'"
    [ -z "$("$APP" probe --profile "$P3" -- ls -A "$P3/ctl" | grep -v '^accept-app\.\(plugins\|pids\)$' || true)" ] && check "inside, the real record files are not in <profile>/ctl" ok || check "inside, the real record files are not in <profile>/ctl" "something else is there"
    # forged record files, written from outside: refused line by line, one message each
    ln -s "$T/victim2" "$LINK"
    {
      echo "dir $ROOT/host/plugins/$rel"; echo "dir $T/victim"; echo "dir $ROOT/host/plugins/."; echo "dir $ROOT/host/plugins/.."; echo "dir $LINK"; echo "made $T/victim"
    } >>"$P3/ctl/accept-app.plugins"
    { echo "victim $OGRP 0"; echo "host $OGRP 0"; } >>"$P3/ctl/accept-app.pids"
    echo "mnt $(readlink /proc/self/ns/mnt)" >>"$P3/ctl/accept-app.mntns"
    "$APP" stop --profile "$P3" >"$T/stop3.out" 2>&1 && check "stop exits 0 with forged records" ok || check "stop exits 0 with forged records" "$(head -c 300 "$T/stop3.out")"
    for pair in "plugins:6" "pids:2" "mntns:1"; do
      n=$(grep -c "^accept-app: refused .*accept-app\.${pair%%:*} line [0-9]*: " "$T/stop3.out" || true)
      [ "$n" = "${pair#*:}" ] && check "stop refuses the ${pair#*:} forged line(s) of accept-app.${pair%%:*}, one message each" ok || check "stop refuses the ${pair#*:} forged line(s) of accept-app.${pair%%:*}, one message each" "$n messages: $(grep refused "$T/stop3.out" | cut -c1-160 | head -12 | tr '\n' ';')"
    done
    [ -f "$T/victim/f" ] && [ -f "$T/victim2/f" ] && [ -L "$LINK" ] && check "stop deleted nothing outside the plugin folders (victim dirs, symlink)" ok || check "stop deleted nothing outside the plugin folders (victim dirs, symlink)" "victim: $(ls "$T/victim" 2>&1 | head -1) victim2: $(ls "$T/victim2" 2>&1 | head -1) link: $(ls -d "$LINK" 2>&1)"
    kill -0 "$OSLEEP" 2>/dev/null && check "stop ended no process outside the sandbox (the scratch sleeper)" ok || check "stop ended no process outside the sandbox (the scratch sleeper)" "pid $OSLEEP is gone"
    [ -z "$(pgrep -fa -- "$P3" || true)" ] && check "stop with forged records still ends the run" ok || check "stop with forged records still ends the run" "$(pgrep -fa -- "$P3" | cut -c1-100 | head -2 | tr '\n' ';')"
    [ -z "$(ls "$ROOT/host/plugins" | grep -v '^zz-accept-link$' || true)" ] && check "stop with forged records still removed the copied plugin folders" ok || check "stop with forged records still removed the copied plugin folders" "$(ls "$ROOT/host/plugins" | tr '\n' ' ')"
  fi
  rm -f "$LINK"; rmdir "$ROOT/host/plugins" 2>/dev/null || true
  [ -z "${OSLEEP:-}" ] || kill -KILL "$OSLEEP" 2>/dev/null || true
  # --- the proof of the script's own root does not rest on anything the sandbox can change ---
  # A fourth run: from inside, rename logs/ and remove and recreate other things of the profile, then stop must still end everything.
  rc=0; "$APP" start --profile "$P4" --scenario none >"$T/start4.out" 2>"$T/start4.err" || rc=$?
  if [ "$rc" != 0 ] || ! grep -q '^ACCEPT_APP_READY [0-9]* [0-9]*$' "$T/start4.out"; then check "the fourth start (rename test) prints ACCEPT_APP_READY" "exit $rc: $(tail -c 300 "$T/start4.err")"
  else
    "$APP" probe --profile "$P4" -- sh -c 'p=$1; mv "$p/logs" "$p/logs.x"; rm -rf "$p/bin" "$p/xdg" "$p/cynod" "$p/electron"; mkdir -p "$p/bin" "$p/xdg"; mv "$p/home" "$p/home.x"; mv "$p/ctl" "$p/ctl.x" 2>&1 | head -c 100' _ "$P4" >"$T/probe4.out" 2>&1 || true
    [ -d "$P4/logs.x" ] && check "the rename from inside worked (the premise)" ok || check "the rename from inside worked (the premise)" "no logs.x: $(head -c 200 "$T/probe4.out")"
    rc=0; "$APP" stop --profile "$P4" >"$T/stop4.out" 2>&1 || rc=$?
    [ "$rc" = 0 ] && check "stop exits 0 after a rename of logs/ from inside" ok || check "stop exits 0 after a rename of logs/ from inside" "exit $rc: $(head -c 300 "$T/stop4.out")"
    left=$(pgrep -fa -- "$P4" | cut -c1-100 | head -4 | tr '\n' ';' || true)
    [ -z "$left" ] && check "after a rename of logs/ from inside, stop leaves no process of the run" ok || check "after a rename of logs/ from inside, stop leaves no process of the run" "$left"
    ! grep -q refused "$T/stop4.out" && check "stop refuses no line of the run after that" ok || check "stop refuses no line of the run after that" "$(grep refused "$T/stop4.out" | head -c 300)"
    "$APP" stop --profile "$P4" >/dev/null 2>&1 && check "a second stop after that is harmless" ok || check "a second stop after that is harmless" "non-zero exit"
  fi
  # --- the root proof resolves no path inside the sandbox ---
  # The parent directories of the mount points are plain directories in a writable tmpfs: from inside they can be renamed. Two runs: the parent of the
  # profile, and the parent of the checkout. Then stop must still end everything, exit 0, and a second stop is harmless.
  mvcase() { # <label> <profile> <parent to rename inside>
    local label=$1 prof=$2 par=$3 rc=0 left
    rc=0; "$APP" start --profile "$prof" --scenario none >"$T/start-$label.out" 2>"$T/start-$label.err" || rc=$?
    if [ "$rc" != 0 ] || ! grep -q '^ACCEPT_APP_READY [0-9]* [0-9]*$' "$T/start-$label.out"; then check "the start for $label prints ACCEPT_APP_READY" "exit $rc: $(tail -c 300 "$T/start-$label.err")"; return; fi
    "$APP" probe --profile "$prof" -- sh -c 'mv "$1" "$1.moved" && echo MOVED' _ "$par" >"$T/probe-$label.out" 2>&1 || true
    grep -q '^MOVED$' "$T/probe-$label.out" && check "the rename of $label from inside worked (the premise)" ok || check "the rename of $label from inside worked (the premise)" "$(head -c 200 "$T/probe-$label.out")"
    rc=0; "$APP" stop --profile "$prof" >"$T/stop-$label.out" 2>&1 || rc=$?
    left=$(pgrep -fa -- "$prof" | cut -c1-100 | head -4 | tr '\n' ';' || true)
    [ -z "$left" ] && check "after the rename of $label from inside, stop leaves no process of the run" ok || check "after the rename of $label from inside, stop leaves no process of the run" "$left (stop exit $rc: $(head -c 200 "$T/stop-$label.out" | tr '\n' ';'))"
    [ "$rc" = 0 ] && check "stop exits 0 after the rename of $label" ok || check "stop exits 0 after the rename of $label" "exit $rc: $(head -c 300 "$T/stop-$label.out" | tr '\n' ';')"
    { [ "$rc" != 0 ] || ! grep -q ACCEPT_APP_STOPPED "$T/stop-$label.out" || [ -z "$left" ]; } && check "stop does not say STOPPED while a process of the run is alive ($label)" ok || check "stop does not say STOPPED while a process of the run is alive ($label)" "STOPPED printed, left: $left"
    "$APP" stop --profile "$prof" >/dev/null 2>&1 && check "a second stop after the rename of $label is harmless" ok || check "a second stop after the rename of $label is harmless" "non-zero exit"
    "$APP" stop --profile "$prof" >/dev/null 2>&1 || true
    pkill -KILL -f -- "$prof" 2>/dev/null || true
  }
  mkdir -p "$T/pp5"
  mvcase "the profile's parent directory" "$P5" "$T/pp5"
  mvcase "the checkout's parent directory" "$P6" "$(dirname "$ROOT")"
  # --- the holder is gone and an outer nsenter parent is still alive ---
  # A stopped (SIGSTOP) process does not exit when its pid namespace ends. Its outer pid is recorded in ctl, so stop ends it (KILL) and exits 0.
  rc=0; "$APP" start --profile "$P7" --scenario none >"$T/start7.out" 2>"$T/start7.err" || rc=$?
  if [ "$rc" != 0 ] || ! grep -q '^ACCEPT_APP_READY [0-9]* [0-9]*$' "$T/start7.out"; then check "the start for the outer-parent test prints ACCEPT_APP_READY" "exit $rc: $(tail -c 300 "$T/start7.err")"
  else
    h7=$(awk '$1=="netns"{print $2}' "$P7/ctl/accept-app.pids"); f7=$(awk '$1=="fake-sso"{print $2}' "$P7/ctl/accept-app.pids")
    kill -STOP "$f7" 2>/dev/null || true; kill -KILL "$h7" 2>/dev/null || true
    # the killed holder shows as gone, a zombie, or `I` (it is exiting; the stopped parent keeps it from being reaped)
    for _ in $(seq 50); do st7=$(cat "/proc/$h7/stat" 2>/dev/null || true); st7=${st7##*) }; st7=${st7%% *}; case $st7 in ""|Z|I) break ;; esac; sleep 0.1; done
    case $st7 in ""|Z|I) kill -0 "$f7" 2>/dev/null && check "the holder is gone and the outer parent is alive (the premise)" ok || check "the holder is gone and the outer parent is alive (the premise)" "the parent is gone" ;;
      *) check "the holder is gone and the outer parent is alive (the premise)" "holder state '$st7'" ;; esac
    rc=0; "$APP" stop --profile "$P7" >"$T/stop7.out" 2>&1 || rc=$?
    kill -0 "$f7" 2>/dev/null && check "stop ended the outer nsenter parent in gone mode" "pid $f7 is alive after stop (exit $rc: $(head -c 200 "$T/stop7.out" | tr '\n' ';'))" || check "stop ended the outer nsenter parent in gone mode" ok
    [ "$rc" = 0 ] && check "stop exits 0 in gone mode" ok || check "stop exits 0 in gone mode" "exit $rc"
    kill -KILL "$f7" 2>/dev/null || true
  fi
  # --- the holder is gone: stop trusts no kernel number ---
  # P8 starts, its holder is KILLed, P9 starts and gets the same namespace and root numbers. stop on P8 must leave every process of P9 alone.
  rc=0; "$APP" start --profile "$P8" --scenario none >"$T/start8.out" 2>"$T/start8.err" || rc=$?
  if [ "$rc" != 0 ] || ! grep -q '^ACCEPT_APP_READY [0-9]* [0-9]*$' "$T/start8.out"; then check "the start for P8 (reused numbers) prints ACCEPT_APP_READY" "exit $rc: $(tail -c 300 "$T/start8.err")"
  else
    h8=$(awk '$1=="netns"{print $2}' "$P8/ctl/accept-app.pids"); kill -KILL "$h8" 2>/dev/null || true
    for _ in $(seq 50); do [ -z "$(pgrep -f -- "$P8" || true)" ] && break; sleep 0.2; done; sleep 2
    # start refuses while the plugin folders of P8 exist in this checkout: remove them by hand, as the owner would before a second run
    plugs8=$(sed -n 's/^dir //p' "$P8/ctl/accept-app.plugins"); for d in $plugs8; do case $d in "$ROOT"/host/plugins/zz-*|"$ROOT"/host/plugins/dev.evecyno.*) rm -rf -- "$d" ;; esac; done
    rc=0; "$APP" start --profile "$P9" --scenario none >"$T/start9.out" 2>"$T/start9.err" || rc=$?
    if [ "$rc" != 0 ] || ! grep -q '^ACCEPT_APP_READY [0-9]* [0-9]*$' "$T/start9.out"; then check "the start for P9 (reused numbers) prints ACCEPT_APP_READY" "exit $rc: $(tail -c 300 "$T/start9.err")"
    else
      if cmp -s "$P8/ctl/accept-app.mntns" "$P9/ctl/accept-app.mntns"; then check "P9's namespace records equal P8's (the premise: the kernel reused the numbers)" ok
      else echo "NOTE the kernel gave P9 other namespace numbers than P8 (premise not met, the P9 checks run anyway): $(tr '\n' ';' <"$P8/ctl/accept-app.mntns") vs $(tr '\n' ';' <"$P9/ctl/accept-app.mntns")"; fi
      n9a=$({ pgrep -f -- "$P9" || true; } | wc -l)
      rc=0; "$APP" stop --profile "$P8" >"$T/stop8.out" 2>&1 || rc=$?
      [ "$rc" = 0 ] && check "stop of P8 (stale records, P9 running) exits 0" ok || check "stop of P8 (stale records, P9 running) exits 0" "exit $rc: $(head -c 300 "$T/stop8.out" | tr '\n' ';')"
      n9b=$({ pgrep -f -- "$P9" || true; } | wc -l)
      [ "$n9a" -ge 3 ] && [ "$n9a" = "$n9b" ] && check "stop of P8 left every process of P9 alone ($n9a before, $n9b after)" ok || check "stop of P8 left every process of P9 alone" "$n9a before, $n9b after"
      "$APP" probe --profile "$P9" -- true >/dev/null 2>&1 && check "P9 still answers a probe after stop of P8" ok || check "P9 still answers a probe after stop of P8" "probe failed"
      [ ! -e "$P8/ctl/accept-app.pids" ] && [ ! -e "$P8/ctl/accept-app.mntns" ] && [ ! -e "$P8/ctl/accept-app.plugins" ] && check "stop of P8 removed P8's records" ok || check "stop of P8 removed P8's records" "$(ls "$P8/ctl" | tr '\n' ' ')"
      gone8=ok; for d in $plugs8; do [ ! -e "$d" ] || gone8="$d still exists"; done
      [ -n "$plugs8" ] && [ "$gone8" = ok ] && check "stop of P8 removed the plugin folders listed in its records" ok || check "stop of P8 removed the plugin folders listed in its records" "${gone8:-no folders listed}"
      rc=0; "$APP" stop --profile "$P9" >"$T/stop9.out" 2>&1 || rc=$?
      left=$(pgrep -fa -- "$P9" | cut -c1-100 | head -3 | tr '\n' ';' || true)
      [ "$rc" = 0 ] && [ -z "$left" ] && check "stop of P9 ends P9 cleanly" ok || check "stop of P9 ends P9 cleanly" "exit $rc, left: $left"
    fi
  fi
  # a recorded outer parent whose pid was reused by another process: a scratch sleep with a forged start time in the record is not signalled
  rc=0; "$APP" start --profile "$P10" --scenario none >"$T/start10.out" 2>"$T/start10.err" || rc=$?
  if [ "$rc" != 0 ] || ! grep -q '^ACCEPT_APP_READY [0-9]* [0-9]*$' "$T/start10.out"; then check "the start for P10 (reused pid) prints ACCEPT_APP_READY" "exit $rc: $(tail -c 300 "$T/start10.err")"
  else
    h10=$(awk '$1=="netns"{print $2}' "$P10/ctl/accept-app.pids"); kill -KILL "$h10" 2>/dev/null || true
    for _ in $(seq 50); do [ -z "$(pgrep -f -- "$P10" || true)" ] && break; sleep 0.2; done
    sleep 3003 & SLEEP10=$!; disown "$SLEEP10" 2>/dev/null || true
    sst=$(cat "/proc/$SLEEP10/stat"); sst=${sst##*) }; set -- $sst; sst=${20}
    sed -i "s/^fake-sso [0-9]* [0-9]*\$/fake-sso $SLEEP10 $((sst + 1))/" "$P10/ctl/accept-app.pids"
    grep -q "^fake-sso $SLEEP10 " "$P10/ctl/accept-app.pids" && check "the record of P10 names the scratch sleep (the premise)" ok || check "the record of P10 names the scratch sleep (the premise)" "$(cat "$P10/ctl/accept-app.pids" | tr '\n' ';')"
    rc=0; "$APP" stop --profile "$P10" >"$T/stop10.out" 2>&1 || rc=$?
    kill -0 "$SLEEP10" 2>/dev/null && check "stop did not signal a pid whose start time differs from the record" ok || check "stop did not signal a pid whose start time differs from the record" "the scratch sleep is gone"
    n=$(grep -c "^accept-app: refused .*fake-sso $SLEEP10.*another start time" "$T/stop10.out" || true)
    [ "$n" = 1 ] && check "stop says so once" ok || check "stop says so once" "$n messages: $(head -c 300 "$T/stop10.out" | tr '\n' ';')"
    [ "$rc" = 0 ] && check "stop of P10 exits 0" ok || check "stop of P10 exits 0" "exit $rc: $(head -c 200 "$T/stop10.out" | tr '\n' ';')"
    kill -KILL "$SLEEP10" 2>/dev/null || true
  fi
  # second run: a folder that was in host/plugins/ stays; the host leader is killed with KILL, then stop must end the rest of its group
  mkdir -p "$KEEP"; : >"$KEEP/plugin.json"
  rc=0; "$APP" start --profile "$P2" --scenario none >"$T/start2.out" 2>"$T/start2.err" || rc=$?
  ready2=$(grep '^ACCEPT_APP_READY [0-9]* [0-9]*$' "$T/start2.out" || true)
  if [ "$rc" != 0 ] || [ -z "$ready2" ]; then check "the second start prints ACCEPT_APP_READY" "exit $rc: $(tail -c 400 "$T/start2.err")"
  else
    read -r _ host2 _ <<<"$ready2"
    kill -KILL "$host2"; sleep 1
    kill -0 -- "-$host2" 2>/dev/null && check "after KILL of the leader its group still has members (the premise)" ok || check "after KILL of the leader its group still has members (the premise)" "group already gone"
    "$APP" stop --profile "$P2" >"$T/stop2.out" 2>&1 && check "stop exits 0 after the leader was killed" ok || check "stop exits 0 after the leader was killed" "$(cat "$T/stop2.out")"
    kill -0 -- "-$host2" 2>/dev/null && check "no process of the run is left after the leader was killed" "group $host2 is alive: $(pgrep -g "$host2" -a | cut -c1-100 | head -3 | tr '\n' ';')" || check "no process of the run is left after the leader was killed" ok
    left=$(pgrep -fa -- "$P2" || true)
    [ -z "$left" ] && check "no process names the second profile after stop" ok || check "no process names the second profile after stop" "$(cut -c1-120 <<<"$left")"
    [ -d "$KEEP" ] && [ -f "$KEEP/plugin.json" ] && check "a folder that was in host/plugins/ before start is still there" ok || check "a folder that was in host/plugins/ before start is still there" "gone"
    st=$(git -C "$ROOT" status --short)
    [ "$st" = "?? host/plugins/" ] && check "only the folder that was there before start is left in git status" ok || check "only the folder that was there before start is left in git status" "$st"
  fi
fi
if (( fails == 0 )); then echo "test-accept-app: all checks passed"; else echo "test-accept-app: $fails check(s) failed" >&2; exit 1; fi
