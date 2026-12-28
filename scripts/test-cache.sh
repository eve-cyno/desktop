# Sourced by test.sh (and its selftest): the "skip a step whose inputs did not change since its last PASS" cache.
# tmp/test-cache/<step>.key holds "<key> 0" and is written only after a PASS; a missing file, another key or any other status never skips.
#   cache_key <extra text> <dir>...   sha256 over <extra text> and the name and content of every file under the directories, except <dir>/bin
#                                     (build output). Needs no git (a non-git export, a safe.directory refusal or a global exclude cannot hide a file).
#                                     Prints nothing and returns 1 when a directory is missing, a file cannot be read, no file is found or a symlink is there: no key, no skip.
#   cache_hit <file> <key>            0 only when <file> says "<key> 0" and <key> is not empty
#   cache_store <file> <key>          records a PASS
# Run it from the repository root.
cache_key() {
  local extra=$1 d sums; shift
  [ $# -gt 0 ] || return 1
  for d in "$@"; do [ -d "$d" ] || return 1; done
  for d in "$@"; do [ -z "$(find "$d" -path "$d/bin" -prune -o -type l -print -quit)" ] || return 1; done # a symlink's target is not hashed: no key
  sums=$(set -o pipefail
    for d in "$@"; do find "$d" -path "$d/bin" -prune -o -type f -print0; done | LC_ALL=C sort -z | xargs -0 -r sha256sum) || return 1
  [ -n "$sums" ] || return 1
  { printf '%s\n' "$extra"; printf '%s\n' "$sums"; } | sha256sum | cut -d' ' -f1
}
cache_hit() { [ -n "$2" ] && [ -f "$1" ] && [ "$(cat "$1" 2>/dev/null)" = "$2 0" ]; }
cache_store() { mkdir -p "$(dirname "$1")" && printf '%s 0\n' "$2" >"$1"; }

# dogma_oracle_key: the key of the inputs of dogma-wasm-oracle: the module packages both sides compile (the engine and cmd/dogmawasm), the product's
# engine command, go.mod and go.sum (the data pin), packages/dogma-wasm and the Go toolchain. Paths are relative, so every checkout and gate shard
# computes the same key. Prints nothing and returns 1 when go list or a file fails: no key, no skip. Run it from the repository root.
dogma_oracle_key() {
  local root=$PWD dirs files d rel=()
  local fmt='{{if .Module}}{{if .Module.Main}}{{.Dir}}{{end}}{{end}}'
  dirs=$(set -o pipefail; { GOOS=js GOARCH=wasm go -C cynod list -deps -f "$fmt" ./cmd/dogmawasm && go -C cynod list -deps -f "$fmt" ./internal/engine/...; } | LC_ALL=C sort -u) || return 1
  [ -n "$dirs" ] || return 1
  while IFS= read -r d; do
    [[ $d == "$root"/* ]] || return 1
    rel+=("${d#"$root"/}")
  done <<<"$dirs"
  files=$(sha256sum cynod/go.mod cynod/go.sum cynod/cmd/cynod/engine.go cynod/cmd/cynod/main.go packages/dogma-wasm/package.json packages/dogma-wasm/tsconfig.json) || return 1
  cache_key "dogma-wasm-oracle node $(node --version 2>&1) $(go version 2>&1) $(go -C cynod env GOFLAGS CGO_ENABLED GOEXPERIMENT GOAMD64 GOTOOLCHAIN 2>&1 | tr '\n' ' ') $files" "${rel[@]}" packages/dogma-wasm/src packages/dogma-wasm/scripts packages/dogma-wasm/test
}
