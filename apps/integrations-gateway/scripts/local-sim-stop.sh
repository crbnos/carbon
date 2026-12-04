#!/bin/sh
# Stops what scripts/local-sim.sh started.
cd "$(dirname "$0")/.."
LOG=${LOG:-./.sim}
for p in "$LOG"/*.pid; do
  [ -f "$p" ] || continue
  kill "$(cat "$p")" 2>/dev/null || true
  rm -f "$p"
done
echo stopped
