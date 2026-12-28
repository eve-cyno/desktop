#!/bin/sh
# The -exec wrapper of the dogma-wasm-gojs step: runs a GOOS=js test binary under Node through Go's own go_js_wasm_exec with an empty
# environment (no secrets, no home), so the WASM engine tests see only PATH. Fails, never skips, when the Go script is missing.
wrap="$(go env GOROOT)/lib/wasm/go_js_wasm_exec"
[ -x "$wrap" ] || { echo "dogma-wasm-gojs: $wrap is missing: the js/wasm test run needs it" >&2; exit 2; }
exec env -i PATH="$PATH" HOME=/nonexistent "$wrap" "$@"
