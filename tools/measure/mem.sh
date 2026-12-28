#!/usr/bin/env bash
# Usage: mem.sh <root-pid> [seconds] — PSS in MB of the process and all its descendants (Linux).
# With <seconds>: waits that long and also prints cpu_pct, the CPU use of the process tree over the wait (utime+stime, fields 14 and 15 of
# /proc/<pid>/stat, over getconf CLK_TCK; 100 = one core). Only processes alive at both samples count; pss_mb is taken after the wait.
set -euo pipefail
root=$1
secs=${2:-}
tree() {
  ps -e -o pid=,ppid= | awk -v r="$root" '
    { parent[$1] = $2 }
    END { for (p in parent) { q = p; while (q != "" && q != 0) { if (q == r) { print p; break } q = parent[q] } } }'
}
ticks() { # ticks <pid>...: "pid ticks" lines (comm may contain spaces: fields are counted after the closing parenthesis)
  for p in "$@"; do
    [ -r "/proc/$p/stat" ] || continue
    sed 's/^.*) //' "/proc/$p/stat" 2>/dev/null | awk -v p="$p" '{ print p, $12 + $13 }' || true
  done
}
if [ -n "$secs" ]; then
  before=$(ticks $(tree))
  sleep "$secs"
  after=$(ticks $(tree))
  cpu=$(awk -v s="$secs" -v hz="$(getconf CLK_TCK)" 'NR == FNR { b[$1] = $2; next } ($1 in b) { d += $2 - b[$1] } END { printf "%.1f", d / hz / s * 100 }' <(echo "$before") <(echo "$after"))
fi
pids=$(tree)
total=0
for p in $pids; do
  kb=$(awk '/^Pss:/ {print $2}' "/proc/$p/smaps_rollup" 2>/dev/null || echo 0)
  total=$((total + ${kb:-0}))
done
echo "pss_mb=$((total / 1024)) processes=$(echo "$pids" | wc -w)${cpu:+ cpu_pct=$cpu}"
