#!/usr/bin/env bash
# Ad hoc check (not a test.sh step): on an owned Xvfb, Electron's globalShortcut (the X11 grab hotkeys.ts uses) receives an XTEST
# hold of a registered chord. Prints the raw callback count per hold and the count after the production repeat gate
# (host/dist/repeatgate.js). Expected: raw >= 1 (auto-repeat may add more), gated == 1 per hold, 3 holds in a row, no portal dialog.
# Run: cap 120 scripts/hold-hotkey-check.sh   (cap <seconds> <command>: a memory limit, no CPU limit)
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d /tmp/evecyno-selftest-hold-XXXXXX); main="$tmp/main.js"; EP=""
# Xvfb picks a free display itself (-displayfd), so it never lands on another lane's display.
Xvfb -displayfd 3 -screen 0 800x600x24 >/dev/null 2>&1 3>"$tmp/disp" & XP=$!
trap 'kill $EP $XP 2>/dev/null || true; rm -rf "$tmp"' EXIT
for _ in $(seq 20); do [ -s "$tmp/disp" ] && break; sleep 0.25; done
kill -0 $XP 2>/dev/null && [ -s "$tmp/disp" ] || { echo "Xvfb did not start" >&2; exit 1; }
D=:$(head -1 "$tmp/disp")
cat > "$main" <<JS
const { app, globalShortcut } = require('electron');
const { createRepeatGate } = require('$PWD/host/dist/repeatgate.js');
let raw = 0, gated = 0;
const gate = createRepeatGate({ isDown: async () => require('fs').existsSync('$tmp/down'), now: Date.now, wait: ms => new Promise(r => setTimeout(r, ms)) });
app.whenReady().then(() => {
  const ok = globalShortcut.register('Control+F9', () => { raw++; gate.trigger(async () => { gated++; }); });
  console.log('REGISTERED', ok, 'electron', process.versions.electron);
  process.on('SIGUSR2', () => { setTimeout(() => { console.log('HOLD raw=' + raw + ' gated=' + gated); raw = 0; gated = 0; }, 400); });
  process.on('SIGTERM', () => app.quit());
  console.log('READY');
});
JS
DISPLAY=$D XDG_SESSION_TYPE=x11 host/node_modules/.bin/electron --no-sandbox --ozone-platform=x11 "$main" > "$tmp/out.log" 2>&1 & EP=$!
for _ in $(seq 40); do grep -q READY "$tmp/out.log" && break; sleep 0.5; done
grep -E 'REGISTERED|READY' "$tmp/out.log"
for i in 1 2 3; do
  touch "$tmp/down"; DISPLAY=$D xdotool keydown ctrl F9; sleep 2; DISPLAY=$D xdotool keyup F9 ctrl; rm "$tmp/down"; kill -USR2 $EP; sleep 1
done
kill $EP 2>/dev/null || true
grep -E 'HOLD|REGISTERED' "$tmp/out.log"; echo "portal lines: $(grep -ci portal "$tmp/out.log" || true)"
