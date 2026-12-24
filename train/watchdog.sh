#!/usr/bin/env bash
# What the watchdog's systemd user timer or macOS LaunchAgent runs (watchdog.mjs): notifies, never restarts.
set -u
here=$(cd "$(dirname "$0")" && pwd)
# The installed copy's own rt-node.sh, else the system folder's (#2671); a copy with neither beside it has the PATH's node.
for start in "$here/rt-node.sh" "$here/../bin/rt-node"; do
  if [ -f "$start" ]; then exec sh "$start" "$here/watchdog.mjs" "$@"; fi
done
exec node "$here/watchdog.mjs" "$@"
