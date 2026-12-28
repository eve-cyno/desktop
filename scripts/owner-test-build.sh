#!/usr/bin/env bash
# Builds the owner's Linux test build in a separate worktree, so a known commit can be tried while other work goes on:
#   scripts/owner-test-build.sh [--dir <path>] [--ref <rev>] [--fresh-profile] [--adopt] [--dry-run] [--help]
# Run it from any directory. It writes only into the owner worktree (host/plugins/ is not git-ignored, so a plugin copied into any other checkout
# would show up as an untracked change there). It never discards owner state: no stash, no reset --hard, no delete; a profile is moved aside, not removed.
set -euo pipefail

usage() {
  cat <<'USAGE'
usage: scripts/owner-test-build.sh [--dir <path>] [--ref <rev>] [--fresh-profile] [--adopt] [--dry-run] [--help]
  --dir <path>      the owner worktree (default: eve-cyno-desktop-wt-owner next to the PRIMARY checkout of this repository). It must be a
                    detached worktree that carries the marker file <git-dir>/owner-test-build (this script writes it when it creates the
                    worktree and after each successful build), or a new path outside every checkout. Refused: a worktree on a branch,
                    a worktree without the marker (see --adopt), and one whose git dir holds rebase-merge, rebase-apply, BISECT_LOG,
                    MERGE_HEAD, CHERRY_PICK_HEAD or REVERT_HEAD.
  --adopt           write the marker for an existing clean detached worktree (once, e.g. a hand-made eve-cyno-desktop-wt-owner), after
                    all other checks pass. It writes the marker even with --dry-run; it changes nothing else.
  --ref <rev>       what to build (default: the local branch main of the repository this script lives in; not origin)
  --fresh-profile   move the test profile aside (<profile>.<timestamp>) before the build; the profile is
                    ${XDG_CONFIG_HOME:-~/.config}/eve-cyno-desktop-test, or $EVE_CYNO_TEST_PROFILE when set (read by this script only,
                    not by the app). Nothing is deleted. The OS keychain service eve-cyno-desktop-test is NOT reset
                    (see docs/platform-notes.md).
  --dry-run         check the arguments and the worktree, run --fresh-profile if given (it still moves the profile), then stop
                    before any worktree change or build
The script refuses to run while the test app is live (close it first).
The worktree is created detached if missing, else switched to --ref (detached). A worktree with uncommitted changes is refused.
USAGE
}

die() { echo "owner-test-build: $*" >&2; exit 1; }
bad_usage() { echo "owner-test-build: $*" >&2; usage >&2; exit 2; }

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
dir="" ref="" fresh=0 dry=0 adopt=0
while (( $# )); do
  case "$1" in
    --help|-h) usage; exit 0 ;;
    --dir) [ $# -ge 2 ] && [ -n "$2" ] || bad_usage "--dir needs a path"; dir=$2; shift 2 ;;
    --ref) [ $# -ge 2 ] && [ -n "$2" ] || bad_usage "--ref needs a revision"; ref=$2; shift 2 ;;
    --fresh-profile) fresh=1; shift ;;
    --adopt) adopt=1; shift ;;
    --dry-run) dry=1; shift ;;
    *) bad_usage "unknown argument: $1" ;;
  esac
done

git -C "$ROOT" rev-parse --git-dir >/dev/null 2>&1 || die "$ROOT is not a git repository"
[ -n "$ref" ] || ref=main
sha=$(git -C "$ROOT" rev-parse --verify --quiet "$ref^{commit}") || die "revision '$ref' not found in $ROOT (the default is the local branch main)"

# The primary worktree is the first entry of the list: never build there.
mapfile -t trees < <(git -C "$ROOT" worktree list --porcelain | sed -n 's/^worktree //p')
primary=$(cd "${trees[0]}" && pwd -P)

[ -n "$dir" ] || dir=$(dirname "$primary")/eve-cyno-desktop-wt-owner
case "$dir" in /*) ;; *) dir=$PWD/$dir ;; esac
if [ -d "$dir" ]; then W=$(cd "$dir" && pwd -P)   # physical path; the directory itself may not exist yet
else
  # A missing path is accepted only outside every work tree: the nearest existing parent must not be inside a checkout.
  anc=$dir rest=""
  while [ ! -d "$anc" ]; do rest=$(basename "$anc")${rest:+/$rest}; anc=$(dirname "$anc"); done
  case "/$rest/" in */../*|*/./*) die "$dir contains . or .. in its missing part" ;; esac
  anc=$(cd "$anc" && pwd -P)
  if inside=$(git -C "$anc" rev-parse --show-toplevel 2>/dev/null); then die "$dir would be created inside the checkout $inside; use a path outside every checkout"; fi
  W=$anc/$rest
fi

[ "$W" != "$primary" ] || die "$W is the main checkout of this repository; use a separate worktree (the build writes host/plugins/ and detaches HEAD)"
[ "$W" != "$ROOT" ] || die "$W is the checkout this script lives in; use a separate worktree"

profile=${EVE_CYNO_TEST_PROFILE:-${XDG_CONFIG_HOME:-$HOME/.config}/eve-cyno-desktop-test}
# The test app must be closed: a live app holds the profile and loads host/plugins/.
app_live() {
  local l t pid esc
  for l in "$profile/SingletonLock"; do
    [ -L "$l" ] || continue
    t=$(readlink "$l"); pid=${t##*-}
    case "$pid" in ''|*[!0-9]*) continue ;; esac
    kill -0 "$pid" 2>/dev/null && { echo "pid $pid holds $l"; return 0; }
  done
  esc=$(printf '%s' "$W" | sed 's/[][\.*^$+?(){}|/]/\\&/g')   # pgrep -f takes an ERE: escape the path
  if [ -d "$W" ] && pgrep -f "$esc/host/node_modules/electron" >/dev/null 2>&1; then echo "an electron process of $W/host is running"; return 0; fi
  return 1
}
check_app() { local why; if why=$(app_live); then die "the test app is running ($why); close it first"; fi; }

exists=0
adopting=0
if [ -e "$W" ]; then
  exists=1
  known=0
  for t in "${trees[@]}"; do [ "$(cd "$t" 2>/dev/null && pwd -P)" = "$W" ] && known=1; done
  (( known )) || die "$W exists but is not a worktree of $ROOT; refusing to use it"
  # Only the detached owner worktree may be used: a worktree on a branch belongs to another lane.
  br=$(git -C "$ROOT" worktree list --porcelain | awk -v w="$W" '/^worktree /{cur=substr($0,10)} cur==w && /^branch /{print substr($0,8)}')
  gd=$(git -C "$W" rev-parse --absolute-git-dir) || die "git rev-parse --git-dir failed in $W"
  if [ -n "$br" ]; then
    if [ -e "$gd/owner-test-build" ]; then die "the owner worktree $W sits on the branch ${br#refs/heads/}; detach it first: git -C $W switch --detach"; fi
    die "$W is on the branch ${br#refs/heads/} (another lane's worktree); the owner worktree must be detached"
  fi
  for st in rebase-merge rebase-apply sequencer BISECT_LOG MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD; do
    [ ! -e "$gd/$st" ] || die "$W has an operation in progress ($st in $gd); it is not a free owner worktree"
  done
  # host/plugins/ is the build's own output (not git-ignored), so earlier plugin copies do not count as owner changes.
  status=$(git -C "$W" status --porcelain --untracked-files=all) || die "git status failed in $W"
  dirty=$(printf '%s\n' "$status" | grep -v '^?? host/plugins/' || true)
  [ -z "$dirty" ] || die "$W has uncommitted changes; commit or move them first (this script never stashes or resets):
$dirty"
  if [ ! -e "$gd/owner-test-build" ]; then
    (( adopt )) || die "$W has no owner marker ($gd/owner-test-build), so it may belong to another lane; if it is the owner worktree, run once with --adopt"
    adopting=1
  fi
fi

check_app
if (( adopting )); then : > "$gd/owner-test-build"; echo "== adopted $W (marker written)"; fi
if (( exists )); then
  # a detach to $sha must not orphan commits made in the detached owner worktree
  if [ -z "$(git -C "$W" for-each-ref --contains HEAD)" ] && ! git -C "$W" merge-base --is-ancestor HEAD "$sha"; then
    die "HEAD $(git -C "$W" rev-parse --short HEAD) in $W is on no branch or tag and is not an ancestor of the target; checking out would orphan it. Keep it first: git -C $W branch <name> HEAD"
  fi
fi
if (( fresh )); then
  if [ -e "$profile" ]; then
    moved="$profile.$(date +%Y%m%d-%H%M%S)"
    [ ! -e "$moved" ] || die "$moved already exists; try again in a second"
    mv -- "$profile" "$moved"
    echo "== fresh profile: moved $profile to $moved"
  else
    echo "== fresh profile: $profile does not exist; nothing to move"
  fi
  echo "== note: the keychain service eve-cyno-desktop-test is not reset (docs/platform-notes.md); EVE_CYNO_TEST_PROFILE is read by this script only"
fi

print_start() {
  printf '== start: cd %q && EVECYNO_TEST_ONBOARDING=1 npm --prefix host start\n' "$W"
  echo "== note: without EVECYNO_TEST_ONBOARDING=1 a test build skips the first-run wizard (host/src/onboarding.ts); keep it for a --fresh-profile run"
}

if (( dry )); then
  echo "== dry run: would build $(git -C "$ROOT" log -1 --format='%h %s' "$sha") in $W ($( ((exists)) && echo 'existing worktree' || echo 'new worktree, marker would be written'))"
  print_start
  exit 0
fi

# Builds run in their own memory-capped scope: a runaway child must not take the editor's cgroup with it (owner rule 2026-10-30).
capped_mode=plain
if command -v systemd-run >/dev/null 2>&1 && systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 true >/dev/null 2>&1; then capped_mode=systemd
else echo "owner-test-build: WARNING: systemd-run --user is unavailable; the builds run with a timeout only: no memory cap" >&2; fi
# step <seconds> <title> <command...>: runs the command capped and quiet; its output is shown only on failure.
step() {
  local secs=$1 title=$2 out rc=0; shift 2
  echo "== $title"
  if [ "$capped_mode" = systemd ]; then out=$(systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout "$secs" "$@" 2>&1) || rc=$?
  else out=$(timeout "$secs" "$@" 2>&1) || rc=$?; fi
  if (( rc )); then printf '%s\n' "$out" | tail -n 60 >&2; die "step failed (exit $rc): $title"; fi
}

check_app
if (( exists )); then
  git -C "$W" checkout -q --detach "$sha"
else
  git -C "$ROOT" worktree add -q --detach "$W" "$sha"
  : > "$(git -C "$W" rev-parse --absolute-git-dir)/owner-test-build"
fi
# test seam for the selftest: stop once the worktree exists, detached and marked, before any build
if [ -n "${OWNER_TEST_BUILD_STOP_AFTER_SETUP:-}" ]; then echo "== setup done: $W"; exit 0; fi
cd "$W"
top=$(cd "$(git rev-parse --show-toplevel)" && pwd -P)
[ "$top" = "$W" ] && [ "$top" != "$primary" ] && [ "$top" != "$ROOT" ] || die "refusing to write: $top is not the owner worktree $W"

check_app
echo "== HEAD $(git log -1 --format='%h %s')"
step 900 "npm ci" npm --prefix host ci --no-audit --no-fund
step 120 "electron binary" node -e "require('./host/node_modules/electron')"
step 600 "cynod (testhooks)" go -C cynod build -tags testhooks -o bin/test/cynod ./cmd/cynod

# Every plugin that has a build script, so a new one is not forgotten. host/plugins/ is the owner worktree's own folder.
plugins=()
for b in plugins/*/scripts/build.mjs; do [ -f "$b" ] && plugins+=("$(basename "$(dirname "$(dirname "$b")")")"); done
(( ${#plugins[@]} )) || die "no plugins/*/scripts/build.mjs found"
mkdir -p host/plugins
for p in "${plugins[@]}"; do
  id=$(node -p "require('./plugins/$p/plugin.json').id")
  [ "$id" = "dev.evecyno.$p" ] || die "plugins/$p/plugin.json has id $id, expected dev.evecyno.$p"
  step 600 "plugin $p (release)" node "plugins/$p/scripts/build.mjs" --release
  [ -d "plugins/$p/dist/$id" ] || die "plugins/$p/dist/$id was not built"
  rm -rf -- "host/plugins/$id"
  cp -r "plugins/$p/dist/$id" host/plugins/
done
step 900 "host build:test" npm --prefix host run build:test

# Proofs: the fit grant and the real fit engine.
fm=host/plugins/dev.evecyno.fitmanager
[ -d "$fm" ] || die "$fm is missing"
flags=$(find "$fm" -name buildflags.js -exec grep -ho 'fakeEngine: *[a-z]*' {} + || true)
[ -n "$flags" ] || die "no fakeEngine flag found in the built fitmanager buildflags.js"
[ "$(printf '%s\n' "$flags" | sort -u)" = "fakeEngine: false" ] || die "fitmanager is not the real engine: $flags"
grant=$(grep -o '"fit": *true' "$fm/plugin.json" || true)
[ -n "$grant" ] || die "the built fitmanager plugin.json has no fit grant"
[ ! -e "$fm/src/engine/fake.js" ] && [ ! -e "$fm/engine/fake.js" ] || die "the built fitmanager still ships engine/fake.js"

# Dirs from earlier builds (a removed or renamed plugin) would still load as builtin: drop dev.evecyno.* that this build did not make.
removed=()
for d in host/plugins/dev.evecyno.*; do
  [ -d "$d" ] || continue
  keep=0; for p in "${plugins[@]}"; do [ "$(basename "$d")" = "dev.evecyno.$p" ] && keep=1; done
  (( keep )) || { rm -rf -- "$d"; removed+=("$(basename "$d")"); }
done

: > "$(git rev-parse --absolute-git-dir)/owner-test-build"
echo
echo "== built: $(git log -1 --format='%h %s')"
echo "== worktree: $W"
echo "== plugins:"
for p in "${plugins[@]}"; do echo "   dev.evecyno.$p $(node -p "require('./host/plugins/dev.evecyno.$p/plugin.json').version")"; done
echo "== removed stale: ${removed[*]:-none}"
echo "== host/plugins/ now: $(ls host/plugins | tr '\n' ' ')"
echo "== fit grant: $grant"
echo "== fakeEngine false (from the built buildflags.js)"
print_start
echo "== note: the keychain service eve-cyno-desktop-test is not reset (docs/platform-notes.md); EVE_CYNO_TEST_PROFILE is read by this script only"
