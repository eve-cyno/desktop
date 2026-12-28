#!/usr/bin/env bash
# dogma-wasm-gojs: Go tests of the engine's js/wasm side under Node. (1) the desktop-owned acceptance-rule test of
# cynod/cmd/dogmawasm and (2) the data module's dogma package tests, both GOOS=js GOARCH=wasm, no network and no go.sum rewrite.
# If (2) needs go.sum lines that cynod lacks, the step fails with that reason: the addition is made on purpose, never silent.
set -euo pipefail
cd "$(dirname "$0")/.."
export GOFLAGS=-mod=readonly GOPROXY=off GOOS=js GOARCH=wasm
exec_wrap=$PWD/scripts/dogma-wasm-gojs-exec.sh
go -C cynod test -count=1 -exec="$exec_wrap" ./cmd/dogmawasm
go -C cynod test -count=1 -exec="$exec_wrap" eve-cyno.dev/go/data/dogma
echo "dogma-wasm-gojs: ok"
