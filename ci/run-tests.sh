#!/usr/bin/env bash
# One cloud test run inside the runner image: the source over the image's workspace, every lane beside Vitest.
# Only report.mjs writes a passing status, after reading every lane: a crash or a missing lane leaves it at 1.
#   bash rational-trains/ci/run-tests.sh [--workspace <dir>] [--part <i/n>]   (from the unpacked source; the workspace: /app, the image's)
set -uo pipefail
started_with=("$@")
ws=/app
local_run=0
part=
while [ $# -gt 0 ]; do
  case "$1" in
    --workspace) ws=${2:?--workspace takes a folder}; local_run=1; shift 2 ;;
    --part) part=${2:?--part takes i/n}; shift 2 ;;
    *) echo "usage: run-tests.sh [--workspace <dir>] [--part <i/n>]" >&2; exit 64 ;;
  esac
done
# When the tests must end (#2810), in seconds from this script's start: cloudbuild-tests.yaml's 3000 s less 240 s for the
# report and its upload. Empty: no build limit here, or a scheduled build's, whose earlier steps this script cannot see.
build_seconds=3000
tests_end=
if [ "$local_run" != 1 ] && [ -n "${BUILD_ID:-}" ]; then
  case "${RUN_LABEL:-}" in nightly-train | coverage-daily) ;; *) tests_end=$((build_seconds - 240)) ;; esac
fi
if [ -n "${RUN_TESTS_GONE:-}" ]; then
  SECONDS=$RUN_TESTS_GONE
  unset RUN_TESTS_GONE
else
  echo "== tests started${tests_end:+, to end by $tests_end s}"
fi
# Dependabot's token is read before anything of the product runs, then the run starts again without it (#1420): an
# unset left it in this process's /proc/<pid>/environ, which the product's tests, the same user's, can read.
if [ -n "${RT_GITHUB_ALERTS_TOKEN+set}" ]; then
  mkdir -p report
  node "$(dirname "${BASH_SOURCE[0]}")/static/deps.mjs" --before-tests report/dependabot.json || echo '{"skipped":"did not run: the read before the tests failed"}' > report/dependabot.json
  exec env -u RT_GITHUB_ALERTS_TOKEN RUN_TESTS_GONE="$SECONDS" bash "${BASH_SOURCE[0]}" ${started_with[@]+"${started_with[@]}"}
fi
src=$PWD
# The system's folder from this script's place: rational-trains in a product, . at the system's own root.
rt=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd); rt=${rt#"$src"}; rt=${rt#/}; rt=${rt:-.}
mkdir -p "$src/report"
echo 1 > "$src/report/status"
# How busy the machine was (#1666): cpu.tsv every 2 s, and cpu-marks.tsv, stopped on every way out of this script.
node $rt/ci/cpu-sample.mjs --report "$src/report" --parent $$ &
cpu_sampler=$!
trap 'kill "$cpu_sampler" 2> /dev/null' EXIT
cpu_epoch=$(($(date +%s) - SECONDS))
cpu_mark() { printf '%s\t%s\t%s\n' "$((cpu_epoch + SECONDS))" "$1" "$2" >> "$src/report/cpu-marks.tsv"; }

# The source carries no node_modules, so the image's stay.
cp -a "$src/." "$ws/"
cd "$ws"
ws=$(pwd -P)
# macOS has no `timeout` (rt#211); GNU's leaves the process group a local run's stop signals (rt#295).
if [ "$local_run" = 1 ] || ! command -v timeout > /dev/null; then
  timeout_js=$PWD/$rt/lib/timeout.mjs
  timeout() { node "$timeout_js" "$@"; }
  echo "== timeout: node $rt/lib/timeout.mjs stands in"
fi
# A command under what is left until the tests' end, shared by all of them (#2810): called only where tests_end is set, as
# ${tests_end:+by_end …}. One stopped, or not begun as nothing was left, goes into stopped.tsv, which unfinished.mjs reads.
by_end() { # by_end <its report file's name> <its name in words> <command…>
  local file=$1 words=$2 left=$((tests_end - SECONDS)) rc=124
  shift 2
  if [ "$left" -lt 1 ]; then
    printf '%s\t%s\t%s\tnever\n' "$file" "$words" "$SECONDS" >> "$src/report/stopped.tsv"
    return "$rc"
  fi
  # A survey's own limit (`limit` below), where it ends first.
  if [ "$1" = timeout ]; then
    [ "$4" -lt "$left" ] && { "$@"; return; }
    shift 4
  fi
  timeout -k 10 "$left" "$@"
  rc=$?
  case $rc in 124 | 137) printf '%s\t%s\t%s\t%s\n' "$file" "$words" "$SECONDS" "$rc" >> "$src/report/stopped.tsv" ;; esac
  return "$rc"
}
if [ -n "$tests_end" ]; then
  # A process the stopped suite left behind may hold its pipe open: tee ends too, or no report is written.
  tee() {
    local left=$((tests_end - SECONDS + 20))
    [ "$left" -lt 20 ] && left=20
    node "$rt/lib/timeout.mjs" -k 1 "$left" tee "$@"
  }
fi
# The preparation of a local run's scratch tree (#456): each step's output in prepare.txt, each output made, or no test runs.
prepare() { # prepare <command> <outputs> <argv…>
  local command=$1 outputs=$2 from rc out not_made=
  shift 2
  from=$(date +%s)
  "$@" >> "$src/report/prepare.txt" 2>&1
  rc=$?
  for out in $outputs; do [ -d "$out" ] || not_made="$not_made $out"; done
  echo "== prepare: $command, exit $rc in $(($(date +%s) - from))s${outputs:+, outputs: $outputs}${not_made:+, not made:$not_made}"
  if [ "$rc" != 0 ] || [ -n "$not_made" ]; then
    tail -n 20 "$src/report/prepare.txt" >&2
    echo "!! the preparation ($command) failed: no test ran" >&2
    exit 1
  fi
}
# The image profile's install where no image holds it (#457): a host run's tree, by the shell a Dockerfile's RUN line has.
if [ "$local_run" = 1 ] && [ -n "${RUN_INSTALL_HERE:-}" ]; then prepare "$RUN_INSTALL_HERE" "" sh -c "$RUN_INSTALL_HERE"; fi
if [ "$local_run" = 1 ] && [ -n "${RUN_PREPARE_COMMAND:-}" ]; then
  read -r -a prepare_argv <<< "$RUN_PREPARE_COMMAND"
  prepare "$RUN_PREPARE_COMMAND" "${RUN_PREPARE_OUTPUTS:-}" "${prepare_argv[@]}"
fi
app=$(node $rt/lib/product.mjs appDir) || exit 1
workers=$(node $rt/lib/settings.mjs VITEST_WORKERS) || exit 1
# Sized for the default 32 vCPUs: a smaller RT_TEST_MACHINE gets one worker a core.
cores=$(node -p 'require("os").availableParallelism()')
[ "$cores" -lt "$workers" ] && workers=$cores
# The static stage's seconds are run.mjs's stageLimits() from the cores, never run.mjs itself, which a test may stand in for:
# 630 times 32 over the cores, from 630 to 1320.
static_seconds=$(((630 * 32 + cores - 1) / cores))
[ "$static_seconds" -lt 630 ] && static_seconds=630
[ "$static_seconds" -gt 1320 ] && static_seconds=1320
# A survey (RUN_SURVEY=1): the static stage reads every product collector in report mode, and the suite stops at
# RUN_SURVEY_MINUTES, its coverage then "not measured: timed out" rather than the build's own timeout.
limit=()
if [ "${RUN_SURVEY:-0}" = 1 ]; then
  survey_minutes=$(RT_SURVEY_COVERAGE_MINUTES=${RUN_SURVEY_MINUTES:-} node $rt/lib/settings.mjs RT_SURVEY_COVERAGE_MINUTES) || exit 1
  limit=(timeout -k 10 "$((survey_minutes * 60))")
fi
[ -n "$tests_end" ] && limit=(by_end vitest "main suite" ${limit[@]+"${limit[@]}"})
# The product's suite and lanes (RT_TEST_COMMAND, RT_TEST_REPORT, RT_TEST_LANES): the launcher's values (RUN_TEST_*)
# go to product.mjs alone, never to the lanes' tests. All three empty is the app's pretest, then Vitest.
suite_command=$(RT_TEST_COMMAND=${RUN_TEST_COMMAND:-} node $rt/lib/product.mjs --fact testCommand) || exit 1
suite_report=$(RT_TEST_REPORT=${RUN_TEST_REPORT:-} node $rt/lib/product.mjs --fact testReport) || exit 1
product_lanes=$(RT_TEST_LANES=${RUN_TEST_LANES:-} node $rt/lib/product.mjs --fact testLanes) || exit 1
# Each lane's name and what it runs, a package script or cmd:<command> (#458), NUL-terminated.
lane_list=$(mktemp)
RT_TEST_LANES=${RUN_TEST_LANES:-} node $rt/lib/seams/lanes.mjs > "$lane_list" || exit 1
lane_scripts=
while IFS= read -r -d '' name && IFS= read -r -d '' run; do [ "${run#cmd:}" = "$run" ] && lane_scripts=1; done < "$lane_list"
# The lint, format and type checks (#460): check_lint, check_format and check_typecheck, each a script, cmd: or absent:.
check_list=$(mktemp)
RT_LINT=${RUN_LINT:-} RT_FORMAT_CHECK=${RUN_FORMAT_CHECK:-} RT_FORMAT_FIX=${RUN_FORMAT_FIX:-} RT_TYPECHECK=${RUN_TYPECHECK:-} node $rt/lib/seams/checks.mjs --app "$app" --out "$src/report/checks.json" > "$check_list" || exit 1
while IFS= read -r -d '' name && IFS= read -r -d '' run; do
  printf -v "check_$name" '%s' "$run"
  case "$run" in cmd:* | absent:*) ;; *) lane_scripts=1 ;; esac
done < "$check_list"
if [ "${suite_command#cmd:}" != "$suite_command" ] && [ -n "$suite_report" ] && [ "$suite_report" != none ] && [ "${suite_report#junit-xml:}" = "$suite_report" ]; then
  echo "!! RT_TEST_COMMAND=$suite_command is read by its exit alone: RT_TEST_REPORT=$suite_report has no report to read (#458)" >&2
  exit 1
fi
if [ "${suite_report#junit-xml:}" != "$suite_report" ] && { [ -z "$suite_command" ] || [ "$suite_command" = none ]; }; then
  echo "!! RT_TEST_REPORT=$suite_report reads the reports a command writes: RT_TEST_COMMAND names none (#459)" >&2
  exit 1
fi
# The product adapter's words (#1935), asked only where a lane runs a package script (#457): the manager's run command,
# the word before a script's arguments, the words before a package's binary. A local run's prepare command stands in for a
# lockfile the root lacks, as the lane brief reads it (#456).
pm=
run_sep=
if [ -n "$lane_scripts" ] || { [ "$suite_command" != none ] && [ "${suite_command#cmd:}" = "$suite_command" ] && { [ -n "$suite_command" ] || [ "$suite_report" != none ]; }; }; then
  words=$(RT_PRODUCT_ADAPTER=${RUN_PRODUCT_ADAPTER:-} RT_INSTALL_COMMAND=${RUN_INSTALL_COMMAND:-} node $rt/ci/runner-tag.mjs --words ${RUN_PREPARE_COMMAND:+--prepared}) || exit 1
  { IFS= read -r pm && IFS= read -r run_sep && read -r -a exec_words; } <<< "$words"
  vitest_bin=("${exec_words[@]}" vitest)
fi
# The system's lanes run, or skip where the system is not tested (RT_SYSTEM_LANES); report.mjs reads it as SYSTEM_LANES.
system_lanes=$(RT_DEPLOYMENT=${RUN_DEPLOYMENT:-} RT_SYSTEM_LANES=${RUN_SYSTEM_LANES:-} node $rt/lib/product.mjs --system-lanes) || exit 1
if [ "${RUN_APP_ENV_SECRET:-}" != none ]; then
  printf '%s\n' "${APP_ENV:?APP_ENV is not set}" > "$app/.env"
fi
started=$(date +%s)
# The two system lanes side by side on a cloud run's own machine; a local run's box is shared with other lanes (#1228).
system_together=0
[ "$local_run" = 1 ] || system_together=1

# Test Tiers: an affected selection hands its paths to ONE `vitest related`, and a car's system lanes their files in $picks
# (#1229); a helper that fails keeps nothing, so all run.
vitest_mode=(run)
related=()
paths=$(mktemp)
picks=$(mktemp -d)
if node $rt/ci/run-scope.mjs --selection $rt/ci/test-selection.json --app "$app" --command "$suite_command" --report "$suite_report" --coverage "${VITEST_COVERAGE:-0}" --lanes "$picks" --system-lanes "${system_lanes:-run}" --rt "$rt" --out "$src/report/test-selection.json" > "$paths"; then
  while IFS= read -r -d '' p; do related+=("$p"); done < "$paths"
else
  rm -f "$src/report/test-selection.json" "$picks"/*
fi
[ "${#related[@]}" -gt 0 ] && vitest_mode=(related ${related[@]+"${related[@]}"} --run)

# A run in parts (#2224): each part works out the same split from the same durations, then runs the lanes' files it holds
# ($picks) and the static stage, the suite and each extra lane only where it owns them. Plain Vitest is split by its files,
# listed before anything writes into the tree; any other suite, or a list that failed, runs whole in one part. Each part
# defers the pass after the tests to the merge (#2225), which runs it once on the whole run's coverage.
blob=()
if [ -n "$part" ]; then
  # The whole run's settings, before this part narrows them: merge-parts.mjs reads them (#2225).
  whole=("SUITE_COMMAND=$suite_command" "SUITE_REPORT=$suite_report" "PRODUCT_LANES=$product_lanes" "RT_GATES=${RUN_GATES-}")
  suite_kind=whole
  if [ "$suite_command" = none ] || { [ -z "$suite_command" ] && [ "$suite_report" = none ]; }; then suite_kind=none
  elif [ -z "$suite_command" ] && [ "${vitest_mode[0]}" = run ] && (cd "$app" && ${tests_end:+by_end vitest-list "listing of Vitest's files"} "${vitest_bin[@]}" list --filesOnly --json="$src/report/vitest-files.json") > "$src/report/vitest-list.txt" 2>&1; then suite_kind=files:$src/report/vitest-files.json
  fi
  part_lanes=()
  [ "$system_lanes" = skip ] || part_lanes=(--lane "reviewer=$rt/cloud-reviewer/test" --lane "ci=$rt/ci/test")
  plan=$(node $rt/ci/run-parts.mjs --part "$part" --out "$src/report/part.json" --picks "$picks" --durations $rt/ci/test-durations.json --static "$static_seconds" --suite "$suite_kind" --app "$app" --lanes "$product_lanes" --gates "${RUN_GATES:-}" ${part_lanes[@]+"${part_lanes[@]}"}) || exit 1
  # A part without the static stage judges none of its tools: RT_GATES keeps its gates and leaves every tool out.
  { IFS= read -r static_note; IFS= read -r suite_note; IFS= read -r product_lanes; IFS= read -r RUN_GATES; } <<< "$plan"
  part_empty="part $part: no test file of this lane falls in this part"
  if [ -n "$suite_note" ]; then
    suite_command=none
    suite_report=none
  elif [ -f "$picks/vitest" ]; then
    while IFS= read -r -d '' p; do vitest_mode+=("$p"); done < "$picks/vitest"
    blob=(--reporter=blob "--outputFile.blob=$src/report/vitest-blob/blob-${part%/*}.json")
  fi
  if [ -n "$product_lanes" ]; then RT_TEST_LANES=$product_lanes node $rt/lib/seams/lanes.mjs > "$lane_list" || exit 1; else : > "$lane_list"; fi
  echo "== part $part: $(tr -d '\n ' < "$src/report/part.json")"
fi

system_lane() { # system_lane <name> <test dir>
  local tests=("$2/*.test.mjs" "$2/*.test.ts") p
  if [ -n "${picks:-}" ] && [ -f "$picks/$1" ]; then
    tests=()
    while IFS= read -r -d '' p; do tests+=("$p"); done < "$picks/$1"
    if [ "${#tests[@]}" = 0 ]; then
      printf '%s\n' "${part_empty:-affected: no test file of this lane covers the change}" "ℹ tests 0" "ℹ pass 0" "ℹ fail 0" > "$src/report/$1.txt"
      echo 0 > "$src/report/$1.status"
      return
    fi
  fi
  if [ -d "$2" ]; then
    # A coverage build's LCOV (#741) from every process's raw coverage, never Node's own merge, which reads them in
    # the order they ended (#981); moved into coverage/ once Vitest has ended.
    v8=()
    [ "${VITEST_COVERAGE:-0}" = 1 ] && v8=(env "NODE_V8_COVERAGE=$src/report/v8-$1")
    # The release into main traces what each test reaches (#1511), the tracer imported first: it cost more than a tenth of
    # the lanes' time, so no other run does, and never a narrowed run or a coverage build.
    reach=()
    if [ ! -f "${picks:-}/$1" ] && [ "${VITEST_COVERAGE:-0}" != 1 ] && [ -f "$rt/ci/reach-trace.mjs" ] && grep -qs '"release": true' "$rt/ci/static-context.json"; then
      reach=(env "RT_TEST_REACH=$src/report/reach-$1" "NODE_OPTIONS=${NODE_OPTIONS:+$NODE_OPTIONS }--import=$PWD/$rt/ci/reach-trace.mjs")
    fi
    # Each file's seconds and counts for the journal's test_files (#2223), the spec reporter's output as it was; a tree
    # without the reporter writes none.
    local reporters=()
    [ -f "$rt/ci/lane-files.mjs" ] && reporters=(--test-reporter=spec --test-reporter-destination=stdout "--test-reporter=./$rt/ci/lane-files.mjs" "--test-reporter-destination=$src/report/$1-files.jsonl")
    # The image's pnpm has no login, so its own tests run here; every other tool stays a stub (ci/test/fixtures/).
    # --watch writes down what the lane was waiting on before the stop ends it (#2854).
    RT_TEST_REAL_TOOLS=${RT_TEST_REAL_TOOLS:-pnpm} ${tests_end:+by_end "$1" "$1 lane" node "$rt/ci/unfinished.mjs" --watch "$src/report" "$1"} ${v8[@]+"${v8[@]}"} ${reach[@]+"${reach[@]}"} node --test --import ./$rt/lib/test-names.mjs ${reporters[@]+"${reporters[@]}"} "${tests[@]}" > "$src/report/$1.txt" 2>&1
    local rc=$?
    echo "$rc" > "$src/report/$1.status"
    # What a stopped lane was given, for unfinished.mjs to count what never started.
    case "${tests_end:+$rc}" in 124 | 137) printf '%s\n' "${tests[@]}" > "$src/report/$1-given.txt" ;; esac
    if [ "${#v8[@]}" -gt 0 ]; then
      ${tests_end:+by_end "$1" "$1 lane's coverage"} node ./$rt/ci/v8-lcov.mjs "$src/report/v8-$1" "$src/report/system-$1.lcov" >> "$src/report/$1.txt" 2>&1 || echo "!! $1: its coverage was not written" >> "$src/report/$1.txt"
      rm -rf "$src/report/v8-$1"
    fi
  else
    echo "no $2: the system's lane has no tests" > "$src/report/$1.txt"
    echo 1 > "$src/report/$1.status"
  fi
}
run_check() { # run_check <name> <folder> <script, cmd:<command> or absent:<why>>
  case "$3" in
    absent:*) echo "${3#absent:}" > "$src/report/$1.txt"; echo absent > "$src/report/$1.status"; return ;;
    cmd:*) (cd "$2" && ${tests_end:+by_end "$1" "$1 check"} sh -c "${3#cmd:}") < /dev/null > "$src/report/$1.txt" 2>&1 ;;
    *) (cd "$2" && ${tests_end:+by_end "$1" "$1 check"} "$pm" run "$3") > "$src/report/$1.txt" 2>&1 ;;
  esac
  echo $? > "$src/report/$1.status"
}

# A failed lane's or check's last 20 lines after its line in the log, as prepare's, or that it wrote none (#2115).
failed_tail() { # failed_tail <report name>
  case "$(cat "$src/report/$1.status" 2>/dev/null)" in 0|absent|skipped) return 0 ;; esac
  if [ -s "$src/report/$1.txt" ]; then tail -n 20 "$src/report/$1.txt"; else echo "no output"; fi
}

cpu_mark tests start
# The format lane from the root, a job of its own started before anything writes into the tree.
run_check format . "$check_format" &
format=$!

(
  run_check lint "$app" "$check_lint"
  run_check typecheck "$app" "$check_typecheck"
  # Skipped, the system is tested where it lives; here, that it starts and is the copy it was (#1810).
  if [ "$system_lanes" = skip ]; then
    for l in reviewer ci; do echo "skipped: tested where the system lives" > "$src/report/$l.txt"; echo skipped > "$src/report/$l.status"; done
    ${tests_end:+by_end smoke "system smoke"} node $rt/ci/system-smoke.mjs --out "$src/report/smoke.json" > "$src/report/smoke.txt" 2>&1
    echo $? > "$src/report/smoke.status"
    ${tests_end:+by_end copy "copy's integrity check"} node $rt/ci/copy-integrity.mjs --check --root "$src" --out "$src/report/copy.json" > "$src/report/copy.txt" 2>&1
    echo $? > "$src/report/copy.status"
  elif [ "${system_together:-0}" = 1 ]; then
    system_lane reviewer $rt/cloud-reviewer/test &
    reviewer=$!
    system_lane ci $rt/ci/test
    wait "$reviewer"
  else
    system_lane reviewer $rt/cloud-reviewer/test
    system_lane ci $rt/ci/test
  fi
) &
side=$!

# The product's extra lanes (RT_TEST_LANES), one after another from the root: a missing script fails its lane, never skips.
(
  while IFS= read -r -d '' name && IFS= read -r -d '' run; do
    if [ "${run#cmd:}" = "$run" ]; then ${tests_end:+by_end "lane-$name" "product lane $name"} "$pm" run "$run"; else ${tests_end:+by_end "lane-$name" "product lane $name"} sh -c "${run#cmd:}"; fi < /dev/null > "$src/report/lane-$name.txt" 2>&1
    echo $? > "$src/report/lane-$name.status"
  done < "$lane_list"
) &
lanes=$!

# Static analysis beside Vitest; its exit status decides nothing (report.mjs reads the results through the ratchet).
# `timeout` is above run.mjs's MAX_LIMIT_MS, both scaled to this machine's cores (#2220), and the results folder is emptied
# first: a result is this run's own. RT_STATIC_LIMIT_MS, set on these command lines only, is the launcher's where it set one.
rm -rf "$src/report/static"
# A stage that starts late, after a listing of Vitest's files that hung, ends with the tests too, and is said to (#2810).
static_late=
if [ -n "$tests_end" ] && [ $((tests_end - SECONDS)) -lt "$static_seconds" ]; then
  static_late=1
  static_seconds=$((tests_end - SECONDS))
  [ "$static_seconds" -lt 1 ] && static_seconds=1
fi
if [ -n "${static_note:-}" ]; then
  echo "$static_note" > "$src/report/static.txt" &
  static=$!
else
(
  RT_STATIC_LIMIT_MS=${RUN_STATIC_LIMIT_MS:-} RT_IMPORT_ROOTS=${RUN_IMPORT_ROOTS:-} RT_PRODUCT_ADAPTER=${RUN_PRODUCT_ADAPTER:-} RT_GATES=${RUN_GATES:-} timeout -k 10 "$static_seconds" node $rt/ci/static/run.mjs --report "$src/report" > "$src/report/static.txt" 2>&1
  rc=$?
  echo "the stage's exit status: $rc" >> "$src/report/static.txt"
  if [ -n "$static_late" ] && { [ "$rc" = 124 ] || [ "$rc" = 137 ]; }; then printf 'static\tstatic analysis\t%s\t%s\n' "$SECONDS" "$rc" >> "$src/report/stopped.tsv"; fi
  cpu_mark static end
) &
static=$!
fi

# No `pnpm test -- ...`: pnpm passes the `--` to vitest as an argument. This machine is the run's alone: VITEST_WORKERS.
# A coverage build raises the default budget to 15 s, which a test that names its own keeps unscaled, and reruns a
# failed test once (#1883): instrumented code is about twice as slow, and the verdict on correctness is the uncovered
# runs'. vitest-retries.mjs names what passed only on the rerun. It measures code by its extension: an `include` of
# src/** counted images and Markdown, and left functions/ out.
coverage=()
if [ "${VITEST_COVERAGE:-0}" = 1 ]; then
  coverage=(--coverage.enabled --coverage.provider=v8 --coverage.reportOnFailure
    --coverage.reporter=json-summary --coverage.reporter=json --coverage.reporter=html --coverage.reporter=lcovonly --coverage.reportsDirectory="$src/report/coverage"
    '--coverage.include=src/**/*.{js,jsx,mjs,cjs,ts,tsx}' '--coverage.include=functions/**/*.{js,mjs,ts}'
    '--coverage.exclude=src/test/**' '--coverage.exclude=**/*.generated.*' '--coverage.exclude=**/*.d.ts'
    --testTimeout=15000 --retry=1)
fi
export VITEST_RETRIES=$src/report/vitest-retries.json
rm -f "$VITEST_RETRIES"
vitest_args=(--maxWorkers="$workers" --silent=passed-only ${coverage[@]+"${coverage[@]}"} --reporter=default --reporter=json --outputFile.json="$src/report/vitest.json" --reporter="$ws/$rt/ci/vitest-retries.mjs" ${blob[@]+"${blob[@]}"})
# A part's record for the merge (#2225): the whole run's settings and how this part ran Vitest. Without it the merge fails
# this part as one that left no report.
if [ -n "$part" ]; then
  record=(--app "$app")
  for w in ${vitest_bin[@]+"${vitest_bin[@]}"}; do record+=("--vitest=$w"); done
  for c in ${coverage[@]+"${coverage[@]}"}; do record+=("--coverage=$c"); done
  env "${whole[@]}" SYSTEM_LANES="$system_lanes" APP_SRC="$app/src" node $rt/ci/merge-parts.mjs --record "$src/report/part-run.json" "${record[@]}" ||
    echo "!! part $part: its settings were not recorded, so the merge reads it as a part with no report" >&2
fi
# The product's main suite: a command runs with `pnpm run` (`npm run`), pre<script> first; RT_TEST_REPORT=none
# reads no report, its exit status alone the verdict; RT_TEST_COMMAND=none runs nothing ("no tests ran"); cmd:<command>
# runs in the shell, its exit the verdict, the selection handed in as RT_SCOPE and RT_CHANGED_FILE (#458).
if [ -z "$suite_command" ] && [ -z "$suite_report" ]; then
  (cd "$app" && ${tests_end:+by_end vitest "pretest hook"} "$pm" run pretest && ${limit[@]+"${limit[@]}"} "${vitest_bin[@]}" "${vitest_mode[@]}" "${vitest_args[@]}") 2>&1 | tee "$src/report/vitest.txt"
  vitest=${PIPESTATUS[0]}
elif [ "$suite_command" = none ] || { [ -z "$suite_command" ] && [ "$suite_report" = none ]; }; then
  echo "no tests ran: ${suite_note:-RT_TEST_COMMAND is ${suite_command:-unset} and RT_TEST_REPORT ${suite_report:-unset}}" | tee "$src/report/vitest.txt"
  vitest=none
elif [ "${suite_command#cmd:}" != "$suite_command" ]; then
  for p in ${related[@]+"${related[@]}"}; do echo "$p"; done > "$src/report/changed-files.txt"
  run_scope=full
  [ "${#related[@]}" -gt 0 ] && run_scope=affected
  (cd "$app" && export RT_SCOPE=$run_scope RT_CHANGED_FILE=$src/report/changed-files.txt && ${limit[@]+"${limit[@]}"} sh -c "${suite_command#cmd:}") 2>&1 | tee "$src/report/vitest.txt"
  vitest=${PIPESTATUS[0]}
elif [ -z "$suite_command" ]; then
  (cd "$app" && ${tests_end:+by_end vitest "pretest hook"} "$pm" run pretest && ${limit[@]+"${limit[@]}"} "${vitest_bin[@]}" "${vitest_mode[@]}" "${vitest_args[@]}") 2>&1 | tee "$src/report/vitest.txt"
  vitest=${PIPESTATUS[0]}
elif [ "$suite_report" = none ] || [ "${suite_report#junit-xml:}" != "$suite_report" ]; then
  (cd "$app" && ${limit[@]+"${limit[@]}"} "$pm" run "$suite_command") 2>&1 | tee "$src/report/vitest.txt"
  vitest=${PIPESTATUS[0]}
elif [ "${vitest_mode[0]}" = related ]; then
  (cd "$app" && ${tests_end:+by_end vitest "pre$suite_command hook"} "$pm" run --if-present "pre$suite_command" && ${limit[@]+"${limit[@]}"} "${vitest_bin[@]}" "${vitest_mode[@]}" "${vitest_args[@]}") 2>&1 | tee "$src/report/vitest.txt"
  vitest=${PIPESTATUS[0]}
else
  (cd "$app" && ${limit[@]+"${limit[@]}"} "$pm" run "$suite_command" ${run_sep:+"$run_sep"} "${vitest_args[@]}") 2>&1 | tee "$src/report/vitest.txt"
  vitest=${PIPESTATUS[0]}
fi
cpu_mark suite end
echo "$vitest" > "$src/report/vitest.status"
wait "$side"
# The traced lanes' map (#1511), kept in the report; the records go, never the run's verdict.
reach_dirs=("$src"/report/reach-*)
if [ -d "${reach_dirs[0]}" ]; then
  node $rt/ci/reach-map.mjs --collect "${reach_dirs[@]}" --commit "${RUN_COMMIT:-unknown}" --out "$src/report/test-reach.json" > "$src/report/test-reach.txt" 2>&1
  echo "== $(tail -1 "$src/report/test-reach.txt")"
  rm -rf "${reach_dirs[@]}"
fi
wait "$lanes"
wait "$static"
wait "$format"
# The JUnit reports this run wrote, raw, into the report folder (#459): report.mjs and the journal read them there.
node $rt/ci/junit.mjs --keep "$src/report" --app "$app" --since "$started" --suite "$suite_report" --lanes "$product_lanes" || echo "!! the JUnit reports were not kept: the report reads them as unavailable"
# Vitest empties coverage/ as it starts, so the system lanes' LCOV joins it only now.
for file in "$src"/report/system-*.lcov; do [ -f "$file" ] && mkdir -p "$src/report/coverage" && mv "$file" "$src/report/coverage/"; done
# The tools that wait for the tests (AFTER_TESTS) read this run's LCOV, in the first pass's budget; a cloud run's only in
# what is left of cloudbuild-tests.yaml's 3000 s less 240 s for the report and its upload (#2220), a local run having no limit.
# The two scheduled builds keep 1200 s less: the nightly train's ends at 1800 s, the daily coverage's has steps before this script (#2628).
after_seconds=$static_seconds
if [ "$local_run" != 1 ]; then
  after_seconds=$((3000 - 240 - SECONDS))
  case "${RUN_LABEL:-}" in nightly-train | coverage-daily) after_seconds=$((after_seconds - 1200)) ;; esac
  [ "$after_seconds" -gt "$static_seconds" ] && after_seconds=$static_seconds
  [ "$after_seconds" -lt 30 ] && after_seconds=30
fi
if [ -n "$part" ]; then
  [ -n "${static_note:-}" ] || echo "the pass after the tests waits for the merge of the parts (#2225)" >> "$src/report/static.txt"
elif [ -z "${static_note:-}" ]; then
  RT_STATIC_LIMIT_MS=${RUN_STATIC_LIMIT_MS:-} RT_IMPORT_ROOTS=${RUN_IMPORT_ROOTS:-} RT_PRODUCT_ADAPTER=${RUN_PRODUCT_ADAPTER:-} RT_GATES=${RUN_GATES:-} timeout -k 10 "$after_seconds" node $rt/ci/static/run.mjs --report "$src/report" --after-tests >> "$src/report/static.txt" 2>&1
  echo "the after-tests pass's exit status: $?" >> "$src/report/static.txt"
fi
# The readers strip it from an app at `.`'s paths; exported once the lanes, whose tests read the image's /app, have ended.
export RUN_WORKSPACE=$ws

lint_line=$(grep -E '[0-9]+ problems?' "$src/report/lint.txt" | tail -1)
[ "$(cat "$src/report/lint.status")" = absent ] && lint_line=absent
echo "== lint: ${lint_line:-no problems}"
failed_tail lint
echo "== format: $(node $rt/ci/report.mjs --format "$src/report" 2>/dev/null || echo 'not read')"
failed_tail format
app_src=$app/src
echo "== typecheck: $(grep -c 'error TS' "$src/report/typecheck.txt" || true) errors · $(node $rt/ci/report.mjs --type-checked "$app_src" 2>/dev/null || echo 'type-checked source files: not counted')"
failed_tail typecheck
for l in reviewer ci; do
  echo "== $l lane: $(grep -E '^(ℹ (pass|fail|duration_ms) |skipped: )' "$src/report/$l.txt" | tr '\n' ' ')"
  grep -aE "^(v8-lcov: |!! $l: its coverage was not written)" "$src/report/$l.txt" || true
done
if [ "$system_lanes" = skip ]; then echo "== $(tail -1 "$src/report/smoke.txt")"; echo "== $(head -1 "$src/report/copy.txt")"; fi
while IFS= read -r -d '' name && IFS= read -r -d '' run; do echo "== product lane $name ($run): exit $(cat "$src/report/lane-$name.status" 2>/dev/null || echo 'not reported')"; failed_tail "lane-$name"; done < "$lane_list"
# For the log only: report.mjs takes the same reading for the verdict. STATIC_CONTEXT, RT_GATES and RT_STATIC_MISSING are
# set on these command lines ONLY, never exported: a lane's fixture that read the release mark or the gates would judge otherwise.
RT_STATIC_MISSING=${RUN_STATIC_MISSING:-} RT_GATES=${RUN_GATES:-} STATIC_CONTEXT=$rt/ci/static-context.json node $rt/ci/static/ratchet.mjs --report "$src/report" || true

# What the tests' end stopped, said here and in the report (#2810).
if [ -s "$src/report/stopped.tsv" ]; then node $rt/ci/unfinished.mjs "$src/report" --end "$tests_end" --limit "$build_seconds" || echo "!! what the tests' end stopped was not read: stopped.tsv in the report names it"; fi

cpu_mark report start
LINT_STATUS=$(cat "$src/report/lint.status") FORMAT_STATUS=$(cat "$src/report/format.status") TYPECHECK_STATUS=$(cat "$src/report/typecheck.status") REVIEWER_STATUS=$(cat "$src/report/reviewer.status") CI_STATUS=$(cat "$src/report/ci.status") \
  SUITE_COMMAND=$suite_command SUITE_REPORT=$suite_report PRODUCT_LANES=$product_lanes SYSTEM_LANES=$system_lanes \
  APP_SRC=$app_src TYPING_CONTEXT=$rt/ci/typing-context.json CHANGED_LINES=$rt/ci/changed-lines.json STATIC_CONTEXT=$rt/ci/static-context.json RT_STATIC_MISSING=${RUN_STATIC_MISSING:-} RT_GATES=${RUN_GATES:-} VITEST_STATUS=$vitest RUN_SECONDS=$(($(date +%s) - started)) RUN_VERSION=$(cat VERSION 2>/dev/null) \
  node $rt/ci/report.mjs "$src/report" || echo "$rt/ci/report.mjs failed: the run stays FAILED"
uploaded=1
# #2226: a run elsewhere's launcher keeps its report, at the place its links name.
if [ "${RUN_REPORT_BY:-}" = launcher ]; then
  echo "== the report goes back to its launcher, which keeps it in ${REPORTS_BUCKET}"
else
  node $rt/ci/upload-report.mjs "$src/report" "${REPORTS_BUCKET}" "${RUN_DIR}" || { uploaded=0; echo "== the report did not upload: the verdict stands, but there is no report for this run"; }
fi
# The quality data into BigQuery and the inbox (RUN_INBOX; empty puts none): a warning on failure, never the verdict.
# RUN_JOURNAL=host: an image run on this machine, whose journal local-run.sh writes from the host (rt#823 L10).
if [ -f $rt/quality/write-test-run.mjs ] && [ "${RUN_JOURNAL:-}" != host ]; then
  node $rt/quality/write-test-run.mjs --report "$src/report" --run "${RUN_DIR}" --uploaded "$uploaded" --inbox "${RUN_INBOX:-}" || true
fi
exit "$(cat "$src/report/status")"
