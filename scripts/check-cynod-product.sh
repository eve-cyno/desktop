#!/usr/bin/env bash
# cynod-product-no-hooks: the product sidecar binary has no test seams at all, and the test binary has them.
#   - `go version -m` shows the testhooks build tag on cynod/bin/test/cynod and not on cynod/bin/product/cynod;
#   - the product binary holds no EVECYNO_TEST_ prefix, none of the testhooks variable names or the secrets-file type; the test binary holds all of them
#     (the control: the scan sees the strings where they are allowed).
# Run after the two builds. Windows: cynod.exe (Git for Windows bash).
set -euo pipefail
cd "$(dirname "$0")/../cynod"
ext=""; case "$(uname -s)" in MINGW*|MSYS*) ext=".exe" ;; esac
prod="bin/product/cynod$ext"; test_="bin/test/cynod$ext"
fail=0
bad() { echo "FAIL $*"; fail=1; }
for f in "$prod" "$test_"; do [ -f "$f" ] || { echo "FAIL missing $f (build both binaries first)"; exit 1; }; done

tags() { go version -m "$1" | grep -E '^[[:space:]]+build[[:space:]]+-tags=' || true; }
# Captured first: a `| grep -q` under pipefail can fail on SIGPIPE exactly when it matches.
tp=$(tags "$prod"); tt=$(tags "$test_")
case "$tp" in *testhooks*) bad "$prod was built with the testhooks tag" ;; esac
case "$tt" in *testhooks*) ;; *) bad "$test_ was not built with the testhooks tag" ;; esac

# The product binary must hold no EVECYNO_TEST_ name at all (prefix scan), whatever its suffix.
grep -aqF -- "EVECYNO_TEST_" "$prod" && bad "$prod contains the prefix EVECYNO_TEST_"
for s in EVECYNO_TEST_SSO_METADATA_URL EVECYNO_TEST_ESI_BASE_URL EVECYNO_TEST_SECRETS_FILE vault.FileSecrets; do
  grep -aqF -- "$s" "$prod" && bad "$prod contains $s"
  grep -aqF -- "$s" "$test_" || bad "$test_ lacks $s (the scan has no control)"
done
[ "$fail" -eq 0 ] && echo "product binary: no testhooks tag, no test strings; test binary: tag and strings present"
exit "$fail"
