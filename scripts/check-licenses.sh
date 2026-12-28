#!/usr/bin/env bash
# Asserts the licence mapping and public-surface notices. Exit 0 only when all hold.
set -u
cd "$(dirname "$0")/.."
fail=0
check() { if ! eval "$2"; then echo "FAIL: $1"; fail=1; fi; }
FC="EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations."
DISCORD="https://discord.gg/XZzkH38dt9"

check "LICENSE line 1" '[ "$(head -n1 LICENSE 2>/dev/null)" = "# PolyForm Strict License 1.0.0" ]'
check "LICENSE required notice" 'grep -qF "Required Notice: Copyright (c) 2026 Bythlak" LICENSE 2>/dev/null'
check "plugin-api LICENSE line 1" '[ "$(head -n1 packages/plugin-api/LICENSE 2>/dev/null)" = "MIT License" ]'
check "plugin-api LICENSE copyright" 'grep -qF "Copyright (c) 2026 Bythlak" packages/plugin-api/LICENSE 2>/dev/null'
for f in NOTICE README.md; do
  check "$f FC sentence" 'grep -qF "$FC" "$f" 2>/dev/null'
  check "$f Discord URL" 'grep -qF "$DISCORD" "$f" 2>/dev/null'
done
check "NOTICE Catppuccin line" 'grep -qxF "Catppuccin palette (MIT), in the optional Catppuccin themes package." NOTICE 2>/dev/null'
# Verbatim PolyForm Strict 1.0.0 body (LICENSE lines 1-59) must be unmodified.
check "LICENSE body sha256" '[ "$(head -n59 LICENSE 2>/dev/null | sha256sum | cut -d" " -f1)" = "9eb48619fbc193ab7bb327b090cfcc703000265b83e670f81f231d0b1c43c56e" ]'
# The dogma WASM package: its LICENSE is the desktop LICENSE byte for byte; its NOTICE (the build appends the module licences) carries the FC sentence and Discord URL.
check "dogma-wasm LICENSE line 1" '[ "$(head -n1 packages/dogma-wasm/LICENSE 2>/dev/null)" = "# PolyForm Strict License 1.0.0" ]'
check "dogma-wasm LICENSE required notice" 'grep -qF "Required Notice: Copyright (c) 2026 Bythlak" packages/dogma-wasm/LICENSE 2>/dev/null'
check "dogma-wasm LICENSE body sha256" '[ "$(head -n59 packages/dogma-wasm/LICENSE 2>/dev/null | sha256sum | cut -d" " -f1)" = "9eb48619fbc193ab7bb327b090cfcc703000265b83e670f81f231d0b1c43c56e" ]'
check "dogma-wasm LICENSE equals LICENSE" 'cmp -s LICENSE packages/dogma-wasm/LICENSE'
check "dogma-wasm NOTICE FC sentence" 'grep -qF "$FC" packages/dogma-wasm/NOTICE 2>/dev/null'
check "dogma-wasm NOTICE Discord URL" 'grep -qF "$DISCORD" packages/dogma-wasm/NOTICE 2>/dev/null'
check "dogma-wasm NOTICE licence split" 'grep -qF "wasm_exec.js and the Go runtime and standard library are under Go'"'"'s BSD-3-Clause licence, and the data module code under MIT" packages/dogma-wasm/NOTICE 2>/dev/null'
check "dogma-wasm NOTICE has no loader-scripts claim" '! grep -qF "the loader scripts" packages/dogma-wasm/NOTICE 2>/dev/null'
check "dogma-wasm Go licence text" 'grep -qF "Copyright 2009 The Go Authors." packages/dogma-wasm/licenses/GO-LICENSE 2>/dev/null'
# The address is split so this script does not contain it and needs no self-exclusion.
# In-repo-root test: --show-cdup prints nothing at the root (--show-toplevel is C:/... vs $PWD /c/... under Git Bash).
if cdup=$(git rev-parse --show-cdup 2>/dev/null) && [ -z "$cdup" ]; then
  if git grep -qiF --untracked -e "bythlak""@eve-cyno.dev" -- . ':(exclude).mailmap'; then
    echo "FAIL: forbidden address found:"
    git grep -liF --untracked -e "bythlak""@eve-cyno.dev" -- . ':(exclude).mailmap'
    fail=1
  fi
else
  hits=$(grep -rliF --exclude-dir=.git -e "bythlak""@eve-cyno.dev" . | grep -vx './.mailmap' || true)
  if [ -n "$hits" ]; then
    echo "FAIL: forbidden address found:"
    echo "$hits"
    fail=1
  fi
fi
[ $fail -eq 0 ] && echo "licence check OK"
exit $fail
