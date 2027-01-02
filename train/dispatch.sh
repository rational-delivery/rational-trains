#!/usr/bin/env bash
# rational-trains/train/dispatch.sh --tick | --dry-run | --status | --pause [reason] | --resume | --unlock | --kick [<train>]
#   | --doorbell <train> | --start <train> | --resume-train <train> | --install | --uninstall | --schedule
#   cron's line; the logic is dispatch.mjs's
# --tick runs only from the dispatcher's own worktree, which train/activate.mjs moves to origin/main inside the tick's flock (#934).
set -u

# A tick moves this very file, and bash reads a script as it runs it: everything is inside main, read whole first.
main() {
  if [ -z "${HOME:-}" ] && command -v getent >/dev/null 2>&1; then
    HOME=$(getent passwd "$(id -un)" | cut -d: -f6)
  elif [ -z "${HOME:-}" ]; then
    HOME=$(dscl . -read "/Users/$(id -un)" NFSHomeDirectory | sed 's/^NFSHomeDirectory: //')
  fi
  export HOME
  local brew="" installed="$HOME/.local/share/rational-trains/node/bin" incoming="${PATH:-}" fallback
  if [ -d /opt/homebrew/bin ]; then brew=":/opt/homebrew/bin"; fi
  # #2671: lib/platform.mjs's linkedNodeDir, copied: a test holds the two equal.
  if [ -e "$installed/node" ]; then installed=":$installed"; else installed=""; fi
  fallback="$HOME/.local/bin$installed:/usr/local/bin$brew:/usr/bin:/bin"
  export PATH="$fallback${incoming:+:$incoming}"
  # macOS: the LaunchAgent's or the kick's PATH (jobEnv's, node's folder before Homebrew) leads, the probe's node included (#332).
  # Under a test too, so its stand-in of crontab or systemctl comes before /usr/bin's own (#2808).
  if [ "$(uname -s)" = Darwin ] || [ -n "${RT_TEST_REAL_HOME:-}" ]; then export PATH="${incoming:+$incoming:}$fallback"; fi
  local here platform
  here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
  platform=$(node "$here/../lib/platform.mjs" --name) || return $?
  if [ "$platform" = darwin ]; then export PATH="${incoming:+$incoming:}$fallback"; fi
  if [ "$platform" = darwin ]; then export LANG="${LANG:-en_US.UTF-8}"; else export LANG="${LANG:-C.UTF-8}"; fi
  lockrun() {
    if [ "$platform" = darwin ]; then node "$here/../lib/lock.mjs" "$@"; else flock "$@"; fi
  }
  if [ "${1:-}" != "--tick" ] && [ "${1:-}" != "--start" ] && [ "${1:-}" != "--resume-train" ]; then
    exec node "$here/dispatch.mjs" "$@"
  fi
  if [ "$1" = "--tick" ] && [ $# -ne 1 ]; then
    echo "usage: dispatch.sh --tick (and nothing else)" >&2
    return 64
  fi

  # A name the loader refuses runs nothing; any other failure keeps the first deployment's names, so the first deployment's tick mends itself.
  local deployment="" asked rc=0
  asked=$(node "$here/../lib/files.mjs" --deployment 2>/dev/null) || rc=$?
  if [ "$rc" = 0 ] && ! [[ "$asked" =~ ^([a-z][a-z0-9-]{0,39})?$ ]]; then rc=3; fi
  if [ "$rc" = 0 ]; then deployment="$asked"; fi
  # lib/files.mjs's stateRoot, copied: a test holds the two equal.
  local root="$HOME/.rational-trains"
  local mark
  for mark in release.lock dispatch-tick.lock deployments; do
    if [ -e "$HOME/.gstack/$mark" ] && [ ! -L "$HOME/.gstack/$mark" ]; then root="$HOME/.gstack"; fi
  done
  local state="${DISPATCH_STATE_DIR:-$root${deployment:+/deployments/$deployment}}"

  # A start or a resume by hand (#2376) holds the tick's lock from its first read to its end: a tick in the gap would release the lock.
  if [ "$1" = "--start" ] || [ "$1" = "--resume-train" ]; then
    local word=started
    if [ "$1" = "--resume-train" ]; then word=resumed; fi
    if [ "$rc" = 3 ]; then
      echo "not $word: this deployment's name could not be read (node $here/../lib/files.mjs --deployment says why)"
      return 1
    fi
    mkdir -p "$state"
    lockrun -n -o -E 75 "$state/dispatch-tick.lock" node "$here/dispatch.mjs" "$@"
    local started=$?
    if [ "$started" = 75 ]; then
      echo "not $word: a tick holds $state/dispatch-tick.lock; run $1 again once it ends"
    fi
    return "$started"
  fi

  local log="${DISPATCH_LOG:-$HOME/.claude/logs/dispatcher${deployment:+-$deployment}.log}"
  logline() {
    local line
    line="$(date -u +%Y-%m-%dT%H:%M:%SZ) | - | - | - | $1"
    mkdir -p "$(dirname "$log")" && printf '%s\n' "$line" >> "$log"
    printf '%s\n' "$line"
  }
  if [ "$rc" = 3 ]; then
    logline "refused: this deployment's name could not be read (node $here/../lib/files.mjs --deployment says why): nothing run"
    return 1
  fi
  # #2420: lib/deployment-obsolete.mjs's OBSOLETE_FILE, in the deployment's own folder whatever DISPATCH_STATE_DIR says, read before any lock, fetch or activation.
  local own="$root${deployment:+/deployments/$deployment}"
  if [ -e "$own/obsolete.json" ]; then
    logline "$(node "$here/../lib/deployment-obsolete.mjs" --line tick "$own" 2>/dev/null || echo "tick: skipped, $own/obsolete.json marks this deployment obsolete: nothing run")"
    return 0
  fi

  local wt common expected
  # The checkout git names for this file (#1: at the system's own root, train/ is one level down, not two).
  wt=$(git -C "$here" rev-parse --show-toplevel 2>/dev/null) || wt=$(cd "$here/../.." && pwd -P)
  wt=$(cd "$wt" && pwd -P)
  if ! common=$(git -C "$wt" rev-parse --path-format=absolute --git-common-dir 2>/dev/null); then
    logline "refused: $wt is no git checkout: nothing run"
    return 1
  fi
  # #494: the worktree under its old name ticks too, until the owner's --install moves the schedule; #496 retires it.
  local beside old=""
  beside=$(dirname "$(dirname "$common")")
  expected="${DISPATCH_WORKTREE:-$beside/rt-dispatcher${deployment:+-$deployment}}"
  expected=$(cd "$expected" 2>/dev/null && pwd -P) || expected="$expected (missing)"
  if [ -z "${DISPATCH_WORKTREE:-}" ]; then old=$(cd "$beside/ratio-dispatcher${deployment:+-$deployment}" 2>/dev/null && pwd -P) || old=""; fi
  if [ "$wt" != "$expected" ] && [ "$wt" != "$old" ]; then
    logline "refused: --tick runs only from the dispatcher's own worktree, $expected, not $wt (here: --dry-run): nothing run"
    return 1
  fi

  # The worktree moves only inside the lock; -o keeps it with flock, never with the tmux server a start forks.
  if [ -z "${DISPATCH_TICK_LOCKED:-}" ]; then
    mkdir -p "$state"
    # A kicked tick waits for the running one; cron's skips it, and comes again in 20 minutes.
    local lockwait=(-n) waited=""
    if [[ "${DISPATCH_TICK_WAIT:-}" =~ ^[1-9][0-9]{0,4}$ ]]; then
      lockwait=(-w "$DISPATCH_TICK_WAIT")
      waited=" after ${DISPATCH_TICK_WAIT} s of waiting (${DISPATCH_KICK:-a kicked tick})"
    fi
    DISPATCH_TICK_LOCKED=1 lockrun "${lockwait[@]}" -o -E 75 "$state/dispatch-tick.lock" bash "$here/dispatch.sh" --tick
    local rc=$?
    if [ "$rc" = 75 ]; then
      logline "skipped: the previous tick still runs$waited"
      return 0
    fi
    return "$rc"
  fi
  unset DISPATCH_TICK_LOCKED
  # Never into a session this tick starts.
  local kicked="${DISPATCH_KICK:-}"
  unset DISPATCH_KICK DISPATCH_TICK_WAIT

  local note="" err said activated=0
  # #948: the health check's own hold activates a newer release, whose passing check clears it; an owner's pause does not.
  if [ ! -e "$state/dispatch-paused.json" ] || grep -q '^{"owner":"health"' "$state/dispatch-paused.json" 2>/dev/null; then
    if git -C "$wt" symbolic-ref -q HEAD >/dev/null 2>&1; then
      logline "refused: the dispatcher's worktree $wt is on a branch, not detached: nothing run"
      return 1
    fi
    err=$(git -C "$wt" status --porcelain 2>&1)
    if [ -n "$err" ]; then
      logline "refused: the dispatcher's worktree $wt has local changes (git -C $wt status): nothing run"
      return 1
    fi
    # Fetched here too: a busy activation fetches nothing, and a train started by this tick plans against main.
    if ! err=$(node "$here/../lib/code-host/own-git.mjs" git -C "$wt" fetch -q origin main 2>&1); then
      note="git fetch failed (${err%%$'\n'*}): ran the code at $(git -C "$wt" rev-parse --short HEAD 2>/dev/null)"
    else
      said=$(DISPATCH_WORKTREE="$wt" node "$here/activate.mjs" --tick --deployment "$deployment" 2>&1) || activated=$?
      printf '%s\n' "$said"
      note=$(printf '%s\n' "$said" | grep '^activation: ' | tail -n 1)
      if [ "$activated" != 0 ]; then
        note="${note:-activation: no line, ${said%%$'\n'*}} (exit $activated)"
      elif [ "${note#activation: current}" != "$note" ]; then
        note=""
      fi
    fi
  fi
  note="${kicked}${kicked:+${note:+; }}${note}"
  # Not exec'd: a tick that stops before it writes its own line still leaves one in the log; 70 wrote its FAILED line.
  # The system's folder inside the checkout: rational-trains in a product, . at the system's own root (#1).
  local sys
  sys=$(dirname "${here#"$wt"/}")
  node "$wt/$sys/train/dispatch.mjs" --tick ${note:+--note "$note"}
  local code=$?
  if [ "$code" != 0 ] && [ "$code" != 70 ]; then
    logline "FAILED: dispatch.mjs stopped with exit $code before its log line; $(dirname "$log")/dispatcher${deployment:+-$deployment}.cron.log has why"
  fi
  return "$code"
}

main "$@"; exit $?
