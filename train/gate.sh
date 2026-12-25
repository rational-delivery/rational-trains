#!/usr/bin/env bash
# rational-trains/train/gate.sh --train <T> --car <N> [--lane k] [--lanes-running K] [--allow-overlap <car>[,<car>]] [--account <name>]
# rational-trains/train/gate.sh --check [--lanes-running K] [--account <name>]      exit 0 GO, 2 WAIT, 3 STOP
# Poll the `GATE: GO` line, never a pipe's exit status; the lane's lease is taken last. Never prints the OAuth token.
# - Reading the usage endpoint (#839, rational-trains/train/usage.mjs): retried, shared for 60 s, stale only with room.
# - The car's settings (#989, rational-trains/train/settings.mjs): a refused line is a STOP, exit 3; its GO row keeps its Bug fix and Locked test lines (#1739).
# - A train's own line (#738): `**Weekly window:** ignored` turns the weekly check off for that train alone.
# - A train's versions (#780, lib/plugin-version.mjs): a skew is a WAIT until the train is admitted, which is written before its first GO.
# - The plan (#1581, train/gate-plan.mjs): a dependency not Done or the lane cap full is a WAIT; the lease takes the cap in one admission.
# - The disk floor (#1842, train/disk.mjs): free space under RT_DISK_FLOOR_GB, or unread under a floor, is a WAIT; 0 reads nothing.
set -u
here=$(cd "$(dirname "$0")/.." && pwd)
bounded() { if command -v timeout >/dev/null 2>&1; then timeout "$@"; else node "$here/lib/timeout.mjs" "$@"; fi; }
train=""; car=""; lanes=0; check=0; allow_overlap=""; lane=1; account=""
usage() {
  echo "usage: $0 --train <train issue> --car <car issue> [--lane k] [--lanes-running K] [--allow-overlap <car>[,<car>]] [--account <name>]" >&2
  echo "       $0 --check [--lanes-running K] [--account <name>]" >&2
  exit 64
}
while [ $# -gt 0 ]; do
  case "$1" in
    --train) train="${2:-}"; shift $(( $# > 1 ? 2 : 1 )) ;;
    --car) car="${2:-}"; shift $(( $# > 1 ? 2 : 1 )) ;;
    --lanes-running) lanes="${2:-}"; shift $(( $# > 1 ? 2 : 1 )) ;;
    --allow-overlap) allow_overlap="${2:-}"; shift $(( $# > 1 ? 2 : 1 )) ;;
    --lane) lane="${2:-}"; shift $(( $# > 1 ? 2 : 1 )) ;;
    --account) account="${2:-}"; [[ "$account" =~ ^[a-z][a-z0-9_-]{0,19}$ ]] || usage; shift 2 ;;
    --check) check=1; shift ;;
    *) usage ;;
  esac
done
[[ "$lanes" =~ ^[0-9]+$ ]] || usage
# Base 10: `08` passes the check above, and $(( 5 * 08 )) is an invalid octal number under `set -u`.
lanes=$(( 10#$lanes ))
# Car numbers only: touches.mjs drops a word that is none, which would read as nothing allowed.
if [ -n "$allow_overlap" ] && ! [[ "$allow_overlap" =~ ^[[:space:],]*#?[1-9][0-9]*([[:space:],]+#?[1-9][0-9]*)*[[:space:],]*$ ]]; then
  echo "--allow-overlap takes car numbers, not: $allow_overlap" >&2
  usage
fi
[[ "$lane" =~ ^[A-Za-z0-9_-]{1,20}$ ]] || usage
started=$(date +%s)
lease_state=""; place_state=""; marks_state=""
trap '[ -n "$lease_state" ] && rm -f "$lease_state"; [ -n "$place_state" ] && rm -f "$place_state"; [ -n "$marks_state" ] && rm -f "$marks_state"' EXIT
# Written after the GATE: line, never touching the verdict or the exit status; --name=value, so a minus is a value.
gate_source() {
  if [ -n "${GATE_SOURCE:-}" ]; then printf '%s' "$GATE_SOURCE"; elif [ "$check" = 1 ]; then printf check; else printf gate; fi
}
gate_row() {
  local src stood=0 test=0
  src=$(gate_source)
  [ -n "${GATE_LEFT_PCT:-}" ] && stood=1
  # A usage stand-in is a test: its row goes only where the test says (gate-row.mjs).
  { [ "$stood" = 1 ] || [ "${stand_in:-0}" = 1 ]; } && test=1
  local args=("--verdict=$1" "--reason=$2" "--exit=$3" "--stop-check=${4:-}" "--source=$src" "--lanes-running=$lanes" "--load=${l1:-} ${l5:-}" "--cores=$cores" "--reserve=$RESERVE" "--weekly-reserve=$WEEKLY_RESERVE" "--weekly-ignored=${weekly_off:-0}" "--left=${left:-}" "--week=${week:-}" "--usage-note=${source_note:-}" "--account=${used_account:-}" "--stood-in=$stood" "--test=$test" "--started=$started")
  [ "$check" = 0 ] && args+=("--train=$train" "--car=$car" "--lane=$lane")
  [ -n "$lease_state" ] && [ -s "$lease_state" ] && args+=("--lease-state=$lease_state")
  [ -n "$place_state" ] && [ -s "$place_state" ] && args+=("--place-file=$place_state")
  [ -n "$marks_state" ] && [ -s "$marks_state" ] && args+=("--marks-file=$marks_state")
  # 75 s: the push's memory (15 s), the row (20 s), the notice's two journal writes (8 s each) and the push (20 s): gate-row.mjs's BUDGET_MS.
  local cmd=""
  [ "$check" = 0 ] && cmd=$(notify_cmd "$test")
  # A secret, kept off argv: bash exports a function call's prefix assignment (#269).
  WATCHDOG_NOTIFY_CMD="$cmd" bounded 75 node "$here/train/gate-row.mjs" "${args[@]}" >/dev/null || echo "== gate_runs: not written (the writer did not finish); the verdict stands" >&2
}
# A conductor's shell may not carry it: read through the loader, on a pipe, never a command line; a test never the machine's.
notify_cmd() {
  if [ -n "${WATCHDOG_NOTIFY_CMD:-}" ]; then printf '%s' "$WATCHDOG_NOTIFY_CMD"; return; fi
  [ "$1" = 1 ] && return
  local out code
  out=$(node "$here/lib/settings.mjs" WATCHDOG_NOTIFY_CMD 2>&1); code=$?
  if [ "$code" = 0 ]; then printf '%s' "$out"
  elif ! [[ "$out" == *" is not set: "* ]]; then echo "== gate push: none (${out%%$'\n'*})" >&2; fi
}
# $4, a STOP's check: one word of gate-row.mjs's STOP_CHECKS, the journal's fact where $2 is words (#956).
verdict() {
  if [ -n "$2" ]; then echo "GATE: $1 ($2)"; else echo "GATE: $1"; fi
  gate_row "$1" "$2" "$3" "${4:-}"
  [ "$1" = GO ] || exit "$3"
}
if [ "$check" = 0 ] && ! [[ "$train" =~ ^[0-9]+$ && "$car" =~ ^[0-9]+$ ]]; then usage; fi
cores=$(nproc 2>/dev/null || sysctl -n hw.logicalcpu 2>/dev/null)
stand_in=0
[[ "${GATE_USAGE_URL:-}" =~ ^http://(127\.0\.0\.1|localhost)(:[0-9]+)?/ ]] && stand_in=1
# A lane's share is its train's executor's (#2597): the train is read only while lanes run, a stand-in's never from GitHub.
reserves_args=(--reserves)
if [ "$check" = 0 ] && [ "$lanes" -gt 0 ]; then
  if [ -n "${GATE_SETTINGS_STAND_IN:-}" ]; then reserves_args+=(--train "$train" --stand-in "$GATE_SETTINGS_STAND_IN")
  elif [ -z "${GATE_LEFT_PCT:-}" ] && [ "$stand_in" = 0 ]; then reserves_args+=(--train "$train"); fi
fi
# A value the loader refuses is a STOP: waiting fixes nothing. The figures are found by their shape: gh may speak before them.
RESERVE=""; WEEKLY_RESERVE=""
if ! reserves=$(node "$here/train/settings.mjs" "${reserves_args[@]}" 2>&1) || ! figures=$(grep -E '^([0-9]+ [a-z]+ ){3}[a-z]+$' <<< "$reserves"); then
  printf '%s\n' "$reserves"
  verdict STOP "settings: the gate's reserves could not be read, as said above: fix the value where it is set, then run the gate again" 3 reserves
fi
read -r reserve_base reserve_level WEEKLY_RESERVE weekly_level lane_share lane_executor lane_level <<< "$figures"
lane_why=$(grep "^the lanes' share is " <<< "$reserves")
case "$lane_executor" in
  codex) lane_name=Codex; lane_key=GATE_CODEX_LANE_RESERVE_PCT ;;
  *) lane_name=Claude; lane_key=GATE_LANE_RESERVE_PCT ;;
esac
# A value the loader refuses, at any level, is a STOP, never Sonnet alone in its place.
if ! car_reviewers=$(node "$here/lib/settings.mjs" RT_CAR_REVIEWERS 2>&1); then
  printf '%s\n' "$car_reviewers"
  verdict STOP "settings: RT_CAR_REVIEWERS could not be read, as said above: fix the value where it is set, then run the gate again" 3 reviewers
fi
RESERVE=$(( reserve_base + lane_share * lanes ))
read_load() {
  local file=${GATE_LOADAVG_FILE:-/proc/loadavg} from text num='^[0-9]+([.][0-9]+)?$'
  l1=""; l5=""; l15=""
  if [ -n "${GATE_LOADAVG:-}" ]; then from=GATE_LOADAVG; text=$GATE_LOADAVG
  elif [ -r "$file" ]; then from=$file; text=$(head -n 1 "$file")
  else from="no $file, and sysctl vm.loadavg"; text=$(sysctl -n vm.loadavg 2>/dev/null | tr -d '{}'); fi
  read -r l1 l5 l15 _ <<< "$text"
  [[ "$cores" =~ ^[0-9]+$ ]] || verdict STOP "load unreadable (no core count from nproc or sysctl hw.logicalcpu)" 3 load
  [[ "$l1" =~ $num && "$l5" =~ $num && "$l15" =~ $num ]] && return
  [ -n "$text" ] && text="\"$text\"" || text=nothing
  verdict STOP "load unreadable ($from gave $text)" 3 load
}
read_load
chrome_mb=$(ps -A -o rss=,comm= | awk '{ n = $0; sub(/^[ \t]*[0-9]+[ \t]+/, "", n); sub(/.*\//, "", n) } n ~ /^(chrome|chromium|headless_shell)$/ { s += $1 } END { printf "%d", s / 1024 }')
high=$(awk -v a="$l1" -v b="$l5" -v c="$cores" 'BEGIN { print (a > c || b > 0.75 * c) ? 1 : 0 }')
if [ "$high" = "1" ] && [ "$check" = 0 ]; then
  echo "load high ($l1 $l5 $l15 on $cores cores): killing Chromium (${chrome_mb} MB)"
  pids=$( (pgrep -x chrome; pgrep -x chromium; pgrep -x headless_shell) | tr '\n' ' ')
  [ -n "${pids// /}" ] && kill $pids 2>/dev/null
  sleep 3
  read_load
fi
# Compared inside one awk: a ceiling printed and read back could come out as "4,5" under a comma locale.
ceiling_of() { read -r ceiling over <<< "$(LC_ALL=C awk -v a="$l1" -v b="$l5" -v c="$cores" 'BEGIN { m = 0.75 * c; printf "%g %d\n", m, (a > m || b > m) ? 1 : 0 }')"; }
ceiling_of
ceiling_wait() {
  echo "load above the ceiling: the car does not start; run the gate again in 10 minutes (a running lane is never stopped)"
  verdict WAIT "load $l1 $l5 above $ceiling, three quarters of $cores cores" 2
}
# A stood-in load says so: set by mistake outside a test, it would hold the ceiling off without a word.
load_note=""; [ -n "${GATE_LOADAVG:-}" ] && load_note=" (GATE_LOADAVG: stood in)"
[ -z "${GATE_LOADAVG:-}" ] && [ -n "${GATE_LOADAVG_FILE:-}" ] && load_note=" (GATE_LOADAVG_FILE: stood in)"
# GATE_LEFT_PCT stands in for the usage endpoint in tests only; the endpoint is then never read.
weekly_check=1
[ "$WEEKLY_RESERVE" = 0 ] && weekly_check=0
[ -n "${GATE_LEFT_PCT:-}" ] && [ -z "${GATE_WEEKLY_LEFT_PCT:-}" ] && weekly_check=0
# Read BEFORE the usage windows, so a train that ignores the weekly window is not held by the stale fallback either.
weekly_off=0; weekly_note=""
if [ "$weekly_check" = 1 ] && [ "$check" = 0 ]; then
  said="not read"
  if [ -n "${GATE_TRAIN_BODY_DIR:-}" ] && { [ -n "${GATE_LEFT_PCT:-}" ] || [ "$stand_in" = 1 ]; }; then
    said=$(node "$here/train/signal.mjs" --weekly-window "$train" --body-file "$GATE_TRAIN_BODY_DIR/$train.md" 2>/dev/null) || said="unreadable"
  elif [ -z "${GATE_LEFT_PCT:-}" ]; then
    said=$(bounded 30 node "$here/train/signal.mjs" --weekly-window "$train" 2>/dev/null) || said="unreadable"
  fi
  case "$said" in
    ignored) weekly_off=1; weekly_note="weekly window: ignored for train #$train (its issue says so: the owner's business decision)" ;;
    default|"not read") ;;
    "other (no word)") weekly_note="weekly window: train #$train's line starts with no word (\"ignored\", written bare, is the one it takes): the weekly reserve holds" ;;
    "other "*) weekly_note="weekly window: train #$train's line says \"${said#other }\", not \"ignored\": the weekly reserve holds" ;;
    *) weekly_note="weekly window: train #$train's issue could not be read, so its Weekly window line was not looked for: the weekly reserve holds" ;;
  esac
fi
source_note=""
usage_why=""
if [ -n "${GATE_LEFT_PCT:-}" ]; then
  left="$GATE_LEFT_PCT test"
  week=""; [ -n "${GATE_WEEKLY_LEFT_PCT:-}" ] && week="$GATE_WEEKLY_LEFT_PCT test"
else
usage_weekly_reserve=$WEEKLY_RESERVE
[ "$weekly_off" = 1 ] && usage_weekly_reserve=0
usage_ctx=("GATE_USAGE_SOURCE=$(gate_source)")
[ "$check" = 0 ] && usage_ctx+=("GATE_USAGE_TRAIN=$train" "GATE_USAGE_CAR=$car" "GATE_USAGE_LANE=$lane")
both=$(bounded 90 env "${usage_ctx[@]}" GATE_RESERVE_NOW="$RESERVE" GATE_WEEKLY_RESERVE_NOW="$usage_weekly_reserve" node "$here/train/usage.mjs" ${account:+--account "$account"} 2>/dev/null)
left=$(printf '%s\n' "$both" | sed -n 1p)
week=$(printf '%s\n' "$both" | sed -n 2p)
source_note=$(printf '%s\n' "$both" | sed -n 3p)
acct_line=$(printf '%s\n' "$both" | sed -n 4p)
# usage.mjs says `<N>% left, resets <when>` (#1848); the gate keeps `<N> <when>`, as its stand-in and gate-row.mjs read it.
left=$(printf '%s\n' "$left" | sed -E 's/^(-?[0-9][0-9.]*)% left, resets /\1 /')
week=$(printf '%s\n' "$week" | sed -E 's/^(-?[0-9][0-9.]*)% left, resets /\1 /')
[ -n "$left" ] || left="? missing"
[ -n "$week" ] || week="? missing"
[[ "$left" == "? "* ]] && usage_why=${left#\? }
fi
used_account="$account"; acct_said=""
if [ -n "${acct_line:-}" ]; then
  used_account=${acct_line#account: }; used_account=${used_account%% *}
  [[ "$acct_line" == *" ("* ]] && [ "$used_account" != "?" ] && acct_said=", account $used_account"
fi
[ "$WEEKLY_RESERVE" = 0 ] && week=""
pct=${left%% *}; resets=${left#* }
# From their variables, first, so the lines a poller reads from the end are as they were.
weekly_said=""; [ -n "$week" ] && weekly_said=", weekly ${WEEKLY_RESERVE}%"
echo "reserves: 5-hour ${RESERVE}%${weekly_said}"
# Its own line, so train-watch's reading of the one above is as it was.
lanes_said=""; [ "$lanes" -gt 0 ] && lanes_said=" + ${lane_share} for each of $lanes running $lane_name lane(s) ($lane_key, $lane_level)"
echo "reserves from: GATE_RESERVE_PCT ${reserve_base} (${reserve_level})${lanes_said}, GATE_WEEKLY_RESERVE_PCT ${WEEKLY_RESERVE} (${weekly_level})"
[ "$lanes" -gt 0 ] && [ -n "$lane_why" ] && echo "$lane_why"
[ -n "$acct_said" ] && echo "usage $acct_line"
if [ "$used_account" = "?" ]; then
  echo "usage $acct_line"
  used_account=""
  verdict STOP "usage account: ${acct_line#account: ? }; fix RT_CLAUDE_ACCOUNTS or --account, then run the gate again" 3 account
fi
# `none`: the plan has no such window (usage.mjs), which holds no car; never a 0% that would.
five_said="5h window left: ${pct}% (resets $resets${source_note:+; $source_note})"
[ "$pct" = none ] && five_said="5h window: none on this plan${source_note:+ ($source_note)}"
echo "load $l1 $l5 $l15${load_note} / $cores cores; chromium ${chrome_mb} MB; $five_said"
if [ -n "$week" ]; then
  wpct=${week%% *}; wresets=${week#* }
  if [ "$wpct" = none ]; then echo "weekly window: none on this plan"; else echo "weekly window left: ${wpct}% (resets $wresets)"; fi
fi
[ -n "$weekly_note" ] && echo "$weekly_note"
[ "$over" = 1 ] && [ "$check" = 0 ] && ceiling_wait
if [ "$pct" = "?" ]; then
  # Never the words of the GO line here: a `grep 'GATE: GO'` must not match a WAIT.
  echo "usage unreadable: run the gate again in 5 minutes or more; go on its last line only (never a pipe's exit status)"
  verdict WAIT "usage unreadable${usage_why:+: $usage_why}${acct_said}" 2
fi
with=""; [ "$lanes" -gt 0 ] && with=", with $lanes lane(s) running"
[ -n "$with" ] && [ "$lane_executor" = codex ] && with+=" on $lane_name, ${lane_share}% each ($lane_key)"
# Unrounded: 14.6% left is under a 15% reserve.
if [ "$pct" != none ]; then
  if ! [[ "$pct" =~ ^-?[0-9]+(\.[0-9]+)?$ ]]; then verdict WAIT "usage unreadable: $pct" 2; fi
  if awk -v p="$pct" -v r="$RESERVE" 'BEGIN { exit !(p < r) }'; then verdict WAIT "<${RESERVE}% of the 5-hour window left${with}${acct_said}" 2; fi
fi
if [ -n "$week" ] && [ "$weekly_off" = 0 ] && [ "$wpct" != none ]; then
  if ! [[ "$wpct" =~ ^-?[0-9]+(\.[0-9]+)?$ ]]; then verdict WAIT "weekly usage unreadable: $wpct" 2; fi
  if awk -v p="$wpct" -v r="$WEEKLY_RESERVE" 'BEGIN { exit !(p < r) }'; then verdict WAIT "<${WEEKLY_RESERVE}% of the weekly window left, resets ${wresets}${acct_said}" 2; fi
fi
if [ "$check" = 0 ]; then
  disk_out=$(bounded 30 node "$here/train/disk.mjs" --gate 2>&1); disk_code=$?
  [ -n "$disk_out" ] && printf '%s\n' "$disk_out" | grep -v '^WAIT: '
  case "$disk_code" in
    0) ;;
    2) why=$(printf '%s\n' "$disk_out" | sed -n 's/^WAIT: //p' | tail -1); verdict WAIT "${why:-disk: under the floor, as said above}" 2 ;;
    3) verdict STOP "settings: RT_DISK_FLOOR_GB could not be read, as said above: fix the value where it is set, then run the gate again" 3 settings ;;
    *) verdict WAIT "disk unreadable: run the gate again in 5 minutes or more" 2 ;;
  esac
fi
# The plan from the journal and the leases (#1581): a dependency not Done, or the train's lane cap full; its cap goes to the lease.
plan_cap=none
if [ "$check" = 0 ]; then
  plan_args=(--train "$train" --car "$car" --lane "$lane" --lanes-running "$lanes")
  plan_run=1
  if [ -n "${GATE_PLAN_STAND_IN:-}" ]; then plan_args+=(--stand-in "$GATE_PLAN_STAND_IN")
  elif [ -n "${GATE_LEFT_PCT:-}" ] || [ "$stand_in" = 1 ]; then plan_run=0; fi
  if [ "$plan_run" = 1 ]; then
    plan_out=$(bounded 90 node "$here/train/gate-plan.mjs" "${plan_args[@]}" 2>&1); plan_code=$?
    [ -n "$plan_out" ] && printf '%s\n' "$plan_out" | grep -v -e '^WAIT: ' -e '^cap: '
    case "$plan_code" in
      0) plan_cap=$(printf '%s\n' "$plan_out" | sed -n 's/^cap: //p' | tail -1); [[ "$plan_cap" =~ ^([1-9][0-9]{0,2}|none)$ ]] || plan_cap=none ;;
      2) why=$(printf '%s\n' "$plan_out" | sed -n 's/^WAIT: //p' | tail -1); verdict WAIT "${why:-plan: refused, as said above}" 2 ;;
      *) verdict WAIT "plan unreadable: run the gate again in 5 minutes or more" 2 ;;
    esac
  fi
fi
# Last before a car, so a WAIT on the windows costs no GitHub read.
if [ "$check" = 0 ]; then
  touches_args=(--train "$train" --car "$car")
  [ -n "$allow_overlap" ] && touches_args+=(--allow-overlap "$allow_overlap")
  touches_run=1
  if [ -n "${GATE_TOUCHES_STAND_IN:-}" ]; then touches_args+=(--stand-in "$GATE_TOUCHES_STAND_IN")
  elif [ -n "${GATE_LEFT_PCT:-}" ] || [ "$stand_in" = 1 ]; then touches_run=0; fi
  if [ "$touches_run" = 1 ]; then
    # 600 s a busy journal is waited for (#2711, queue-journal.mjs), 10 s its last read may hang, and the check's own 120 s.
    touches_out=$(bounded 730 node "$here/train/touches.mjs" "${touches_args[@]}" 2>&1); touches_code=$?
    [ -n "$touches_out" ] && printf '%s\n' "$touches_out"
    case "$touches_code" in
      0) ;;
      2) verdict WAIT "touches: car #$car overlaps a car in progress; start another, or run the gate again once it is Done" 2 ;;
      *) verdict WAIT "touches unreadable: run the gate again in 5 minutes or more" 2 ;;
    esac
  fi
fi
# A refused value is a STOP: a person or the planner fixes the line.
if [ "$check" = 0 ]; then
  place_state=$(mktemp "${TMPDIR:-/tmp}/gate-place.XXXXXX")
  marks_state=$(mktemp "${TMPDIR:-/tmp}/gate-marks.XXXXXX")
  settings_args=(--car "$car" --train "$train" --lanes-running "$lanes" --table --post --place-file "$place_state" --marks-file "$marks_state")
  settings_run=1
  if [ -n "${GATE_SETTINGS_STAND_IN:-}" ]; then settings_args+=(--stand-in "$GATE_SETTINGS_STAND_IN")
  elif [ -n "${GATE_LEFT_PCT:-}" ] || [ "$stand_in" = 1 ]; then settings_run=0; fi
  if [ "$settings_run" = 1 ]; then
    settings_out=$(bounded 120 node "$here/train/settings.mjs" "${settings_args[@]}" 2>&1); settings_code=$?
    [ -n "$settings_out" ] && printf '%s\n' "$settings_out"
    case "$settings_code" in
      0) ;;
      2) verdict WAIT "runs alone: car #$car waits for the lanes named above; run the gate again once they are Ready" 2 ;;
      3) verdict STOP "settings: a line on #$car or #$train is not allowed, as said above; the car never starts on a default in its place: fix the line, then run the gate again" 3 settings ;;
      *) verdict WAIT "settings unreadable: run the gate again in 5 minutes or more" 2 ;;
    esac
  fi
fi
# A train starts on one plugin and copy and finishes on the copy it was admitted on (#780); a test reads GATE_VERSIONS_ROOT and writes GATE_ADMIT_DIR.
versions_run=0
if [ "$check" = 0 ]; then
  versions_run=1
  { [ -n "${GATE_LEFT_PCT:-}" ] || [ "$stand_in" = 1 ]; } && [ -z "${GATE_ADMIT_DIR:-}" ] && versions_run=0
fi
# $1: --gate or --admit; a WAIT's reason is its `WAIT: ` line, never printed twice.
versions_step() {
  local out code why
  out=$(bounded 60 node "$here/lib/plugin-version.mjs" "$@" ${GATE_VERSIONS_ROOT:+--root "$GATE_VERSIONS_ROOT"} 2>&1); code=$?
  [ -n "$out" ] && printf '%s\n' "$out" | grep -v '^WAIT: '
  [ "$code" = 0 ] && return 0
  why=$(printf '%s\n' "$out" | sed -n 's/^WAIT: //p' | tail -1)
  step_why=${why:-"versions unreadable (plugin-version.mjs $1, exit $code): run the gate again in 5 minutes or more"}
  return 1
}
if [ "$versions_run" = 1 ] && ! versions_step --gate --train "$train"; then verdict WAIT "$step_why" 2; fi
# The ceiling once more, on the load as it is now: the reads above can take minutes; GO is given on this one.
if [ "$check" = 0 ]; then
  read_load; ceiling_of
  [ "$over" = 1 ] && ceiling_wait
fi
# Last: a lease is never taken for a car that then waits.
if [ "$check" = 0 ]; then
  lease_run=1
  if [ -n "${GATE_LEFT_PCT:-}" ] || [ "$stand_in" = 1 ]; then
    [[ "${GATE_LEASE_URL:-}" =~ ^http://(127\.0\.0\.1|localhost)(:[0-9]+)?/?$ ]] || lease_run=0
  fi
  if [ "$lease_run" = 1 ]; then
    lease_state=$(mktemp "${TMPDIR:-/tmp}/gate-lease.XXXXXX")
    lease_out=$(bounded "${GATE_LEASE_TIMEOUT_S:-90}" node "$here/train/lease.mjs" take --lane "$lane" --train "$train" --car "$car" --cap "$plan_cap" --state "$lease_state" 2>&1); lease_code=$?
    [ -n "$lease_out" ] && printf '%s\n' "$lease_out" | grep -v '^lease: WAIT: '
    case "$lease_code" in
      0) ;;
      2)
        full=$(printf '%s\n' "$lease_out" | sed -n 's/^lease: WAIT: //p' | tail -1)
        [ -n "$full" ] && verdict WAIT "$full" 2
        held=$(printf '%s\n' "$lease_out" | sed -n 's/^lease: lane .* is held by //p' | tail -1)
        verdict WAIT "lane $lane is held by ${held%%, taken *}; run the gate again once it is free, or start the car in another lane with --lane <k>" 2 ;;
      *)
        # A lease taken before lease.mjs was killed is a GO, never a WAIT that leaves the lane held by a car that did not start.
        if [ -s "$lease_state" ] && grep -qE '"outcome":"(taken|renewed|taken_over)"' "$lease_state"; then
          echo "lease: lane $lane was taken for car #$car before lease.mjs stopped (exit $lease_code): the car goes on with it"
        else
          [ -s "$lease_state" ] || printf '{"outcome":"unreadable"}' > "$lease_state"
          verdict WAIT "lane lease unreadable: run the gate again in 5 minutes or more" 2
        fi ;;
    esac
  fi
fi
# Last, after every check: written before GO, or no GO; a lease this attempt took goes with it, another holder's never.
if [ "$versions_run" = 1 ] && ! versions_step --admit --train "$train" --car "$car"; then
  if [ -n "$lease_state" ] && grep -qE '"outcome":"(taken|taken_over)"' "$lease_state"; then
    freed=$(bounded "${GATE_LEASE_TIMEOUT_S:-90}" node "$here/train/lease.mjs" release --train "$train" --car "$car" --lane "$lane" 2>&1)
    [ -n "$freed" ] && printf '%s\n' "$freed"
    [[ "$freed" == *"released (car #$car)"* ]] && printf '{"outcome":"released"}' > "$lease_state"
  fi
  verdict WAIT "$step_why" 2
fi
verdict GO "" 0
[ "$check" = 1 ] && exit 0
[ "${GATE_NO_BOARD:-}" = 1 ] && exit 0
node "$here/quality/train-board.mjs" --train "$train" --post --start "$car" || echo "== the board was not moved; the car still starts"
exit 0
