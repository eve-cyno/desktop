#!/bin/sh
# Fake sidecar: records each spawn in $CRASH_LOG, then exits at once.
echo spawn >> "$CRASH_LOG"
exit 1
