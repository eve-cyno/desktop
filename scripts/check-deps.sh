#!/usr/bin/env bash
# deps-clean: the sidecar must not depend on the private monorepo's modules (their Go paths contain /EVE-Cyno/ for the old monorepo or github.com/eve-cyno/web/ for the web repo). Prints the count; exits 1 if > 0
# or if `go list` itself fails (no fail-open).
set -euo pipefail
cd "$(dirname "$0")/../cynod"
deps=$(GOWORK=off go list -deps ./...)
n=$(grep -cE '/EVE-Cyno/|github\.com/eve-cyno/web/' <<<"$deps" || true)
echo "$n"
[ "$n" -eq 0 ]
