#!/usr/bin/env bash
# Builds the Linux product artifact of a release: scripts/release-build.sh <x.y.z>
# 1. Refuses a working tree with any change or untracked file (git status --porcelain; ignored files such as release/ or .env do not count).
#    It also refuses bundled game data older than production's (scripts/game-data.mjs check desktop; asks data.eve-cyno.dev).
# 2. Sets the version with scripts/set-version.mjs (host/package.json, its lock and the bundled plugins' plugin.json: multiclient, map, aichat, fitmanager, assets;
#    nothing else may change).
# 3. Builds the product sidecar (no testhooks tag; checked), installs the host's locked dependencies (npm ci) and runs `dist:linux`, the
#    product package config. Never the test build: no build:test, no dist:linux:test, no testhooks.
# 4. Prints the artifact's size and SHA-256 and the next steps (commit the version, the local tag, the Windows build, release-assemble).
# It signs nothing and uploads nothing. Exit 1: refused or a step failed; 2: usage.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/.."

usage() { echo "usage: scripts/release-build.sh <x.y.z>   (a strict version, for example 0.1.0)" >&2; exit 2; }
[ $# -eq 1 ] || usage
version=$1
[[ $version =~ ^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$ ]] || usage
refuse() { echo "REFUSED: $*" >&2; exit 1; }

dirty=$(git status --porcelain --untracked-files=normal) || refuse "git status failed"
[ -z "$dirty" ] || refuse "the working tree has changes or untracked files; build from a clean checkout of the release commit (move unknown
files out of the tree, never commit a credential):
$dirty"

# Before any change: the bundled game data is not older than production's (scripts/game-data.mjs; docs/release-checklist.md).
node scripts/game-data.mjs check desktop || refuse "the bundled game data check failed (above)"

node scripts/set-version.mjs "$version"
changed=$(git status --porcelain --untracked-files=normal | sed 's/^...//' | LC_ALL=C sort | tr '\n' ' ')
# Only the version files may differ: host/package.json, its lock, the plugin.json of a bundled plugin that follows the app version (plugins/<name>/plugin.json), and the Assets PLUGIN_VERSION line (plugins/assets/src/sync/q20.ts).
for f in $changed; do
  case "$f" in
    host/package.json|host/package-lock.json|plugins/multiclient/plugin.json|plugins/map/plugin.json|plugins/aichat/plugin.json|plugins/fitmanager/plugin.json|plugins/assets/plugin.json|plugins/assets/src/sync/q20.ts) ;;
    *) refuse "set-version changed more than the version files: $changed" ;;
  esac
done

export GOWORK=off
rm -rf cynod/bin/product host/release   # no stale sidecar or package of an earlier build can ride along
go -C cynod build -trimpath -o bin/product/cynod ./cmd/cynod
# The product sidecar has no test seams (the same rule as scripts/check-cynod-product.sh, without the test binary as a control).
info=$(go version -m cynod/bin/product/cynod) || refuse "go version -m failed on the product sidecar"
case "$info" in *testhooks*) refuse "the product sidecar was built with the testhooks tag" ;; esac
if grep -aqF -- "EVECYNO_TEST_" cynod/bin/product/cynod; then refuse "the product sidecar contains EVECYNO_TEST_ names"; fi

npm --prefix host ci
npm --prefix host run dist:linux
grep -qx 'exports.TEST_BUILD = false;' host/dist/buildinfo.js || refuse "host/dist is not a product build"

artifact=host/release/EVE-Cyno.AppImage
[ -f "$artifact" ] || refuse "$artifact was not written"
size=$(stat -c %s "$artifact")
sum=$(sha256sum "$artifact" | cut -d' ' -f1)
echo "BUILT $artifact  $size bytes  sha256 $sum  (version $version)"
echo
echo "NEXT"
if [ -n "$changed" ]; then
  echo "  git commit -m \"release: desktop $version\" -- host/package.json host/package-lock.json$(for f in $changed; do case "$f" in plugins/*/plugin.json|plugins/assets/src/sync/q20.ts) printf ' %s' "$f" ;; esac; done)"
fi
echo "  git tag -a desktop-v$version -m \"EVE-Cyno desktop $version\"      (a local tag)"
echo "  Windows, on that commit: scripts/release-build.ps1 $version, then copy host/release/EVE-Cyno-$version-setup.exe here"
echo "  node scripts/release-assemble.mjs $version $artifact <path to EVE-Cyno-$version-setup.exe | ->"
