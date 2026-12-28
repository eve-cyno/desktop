#!/usr/bin/env bash
# Regression check: the private Xvfb of scripts/headless.sh has one RandR monitor covering the whole 2560x1440 screen
# (xorg-server-xvfb 26.1 defaults the CRTC to 1280x1024, so Electron saw a 1280x1024 display).
#   scripts/test-headless-randr.sh
cd "$(dirname "$0")/.." || exit 2
for t in Xvfb openbox xprop xrandr; do
  command -v "$t" >/dev/null || { echo "SKIP test-headless-randr: $t is not installed"; exit 0; }
done
out=$(scripts/headless.sh xrandr --listmonitors 2>&1) || { echo "FAIL: headless.sh failed"; echo "$out"; exit 1; }
if grep -Eq '^ *[0-9]+: .* 2560/[0-9]+x1440/[0-9]+\+0\+0' <<<"$out"; then echo "PASS test-headless-randr"; else echo "FAIL: monitor is not 2560x1440"; echo "$out"; exit 1; fi
