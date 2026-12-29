#!/usr/bin/env bash
# The app's whole test run in Cloud Build, or on this machine with RT_GCP_PROJECT=none (ci/local-run.sh): the worktree
# as git sees it (uncommitted included, ignored files never).
#   rational-trains/ci/cloud-test.sh [--full | --coverage | --release | --survey] [--no-local-static] [label]
# Ends with a report link, non-zero on any failure; docs/designs/cloud-reviewer.md#tests-in-the-cloud has the flags.
set -euo pipefail

# gcloud's bundled Python prints pages of SyntaxWarnings that bury the result.
export PYTHONWARNINGS=ignore::SyntaxWarning

wall_start=$(date +%s)
# The system's folder from this script's place, as run-tests.sh finds it: rational-trains in a product, . at its own root.
rt=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
root=$(git rev-parse --show-toplevel)
cd "$root"
rt=${rt#"$(pwd -P)"}; rt=${rt#/}; rt=${rt:-.}
# A pinned product starts this again from the release its pin names, which the installed rt lays and checks: nothing is read before
# that, as the folder here may be stale or edited. Once: an exec keeps $$, so a marker from another process is none (#2753).
if [ "${LAID_FOR:-}" = $$ ]; then
  unset LAID_FOR
elif [ "$rt" != . ] && [ -e rational-trains.pin ]; then
  for launcher in ~/.local/bin/rt ~/.local/bin/rational-trains ''; do
    if grep -qxF '# @rt-launcher@' "$launcher" 2> /dev/null; then break; fi
  done
  [ -n "$launcher" ] || { echo "!! rt, which lays the release rational-trains.pin names, is not in ~/.local/bin: install it with sh $rt/bin/install.sh" >&2; exit 1; }
  "$launcher" lay --root "$PWD" >&2 || { echo "!! the release rational-trains.pin names is not laid, for the reason above: nothing goes up" >&2; exit 1; }
  exec env LAID_FOR=$$ bash $rt/ci/cloud-test.sh "$@"
fi
cloud=$(node $rt/lib/config.mjs cloud)
# #1474: a none from this run's environment alone never sends the recorders' rows into the pull's copy.
journal=(node)
if [ "$cloud" = off ] && [ "$(env -u RT_GCP_PROJECT node $rt/lib/config.mjs cloud)" = on ]; then journal=(env -u RT_GCP_PROJECT node); fi
# #2221: the run on this machine gets RT_GCP_PROJECT=none; its recorder on the host writes where this wrapper's do.
journal_project=
[ "${#journal[@]}" = 1 ] && journal_project=${RT_GCP_PROJECT:-}
REGION=$(node $rt/lib/config.mjs region)
# The test executor before anything runs or is recorded (#2221, #2168): its choice, never the journal's place, decides
# where the step runs; an image no engine answers, Cloud Build with no project and Kubernetes are exit 64, with the reason.
choice=$(node $rt/lib/test-executor/select.mjs --choose) || exit $?
IFS='|' read -r runner engine location fell_back_from fallback_reason <<< "$choice"
# #2236: a Kubernetes run pulls the runner image by its digest in RT_KUBERNETES_REGISTRY, found before anything is recorded.
image=
if [ "$runner" = kubernetes ]; then image=$(node $rt/lib/test-executor/coordinator.mjs --runner-image) || exit $?; fi
# A run in parts keeps its parts' reports and their merge here, whatever executor ran them (#2236).
reports=$(node $rt/lib/config.mjs reportsDir)
if [ "$runner" = cloud-build ]; then
  # The project and bucket are this deployment's (config.mjs), with no default: without them nothing goes up.
  PROJECT=$(node $rt/lib/config.mjs project)
  BUCKET=$(node $rt/lib/config.mjs reportsBucket)
else
  PROJECT=
  BUCKET=folder:$reports
fi
STAGING=gs://${PROJECT}_cloudbuild/source
REPOSITORY=$(node $rt/lib/config.mjs runnerRepository)
RUNNER=$REGION-docker.pkg.dev/$PROJECT/$REPOSITORY/app-test-runner
coverage=0
release=0
local_static=1
survey=0
full=0
while [ $# -gt 0 ]; do
  case "$1" in
    --coverage) coverage=1; shift ;;
    --survey) survey=1; coverage=1; local_static=0; shift ;;
    --release) release=1; shift ;;
    --no-local-static) local_static=0; shift ;;
    --full) full=1; shift ;;
    *) break ;;
  esac
done
# The run's static stage runs here anyway (rt#213).
[ "$runner" != cloud-build ] && local_static=0
label=${1:-}
# #1663: the full-suite kinds run on RT_TEST_MACHINE, every other run on RT_CAR_TEST_MACHINE, and each is priced at its own.
machine_key=carTestMachine
if [ "$release" = 1 ] || [ "$coverage" = 1 ]; then machine_key=testMachine; fi
machine=$(node $rt/lib/config.mjs $machine_key) || exit 1
[ "$runner" = cloud-build ] && location=$machine
# #2236: a coverage build's collectors run in the runner image on its whole LCOV, and a release traces its reach map: one part.
whole=
[ "$coverage" = 1 ] && whole='a coverage build scores and mutates its LCOV in the runner image, in one piece'
[ "$release" = 1 ] && whole='a release into main traces its test reach map in one piece'
[ "$survey" = 1 ] && [ -z "$label" ] && label=survey
[ "$coverage" = 1 ] && [ -z "$label" ] && label=coverage
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# RT_RUN_BRANCH: the run's branch, from a caller whose worktree is detached (coverage-worktree.sh's train ref, #1217).
if [ -n "${RT_RUN_BRANCH:-}" ] && ! git check-ref-format --branch "$RT_RUN_BRANCH" > /dev/null 2>&1; then
  echo "!! RT_RUN_BRANCH=$RT_RUN_BRANCH is not a branch name: the run does not go up under it" >&2
  exit 64
fi
branch=${RT_RUN_BRANCH:-$(git branch --show-current || true)}
branch=${branch:-detached}
[ -z "$label" ] && label=$(node $rt/ci/report.mjs --label-of "$branch" || true)
commit=$(git rev-parse --short HEAD)
[ -n "$(git status --porcelain)" ] && commit="$commit-dirty"
# A build tag allows letters, digits, "_", "." and "-", up to 128 characters.
branch_tag=$(printf '%s' "$branch" | tr -c 'A-Za-z0-9_.-' '-' | cut -c1-100)
# A random tail: two runs of one commit in the same second must not share a report folder.
run="$(date -u +%Y-%m-%dT%H-%M-%SZ)_${branch_tag}_${commit}_$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n')"

# The flag guard's context, worked out here: the build has neither .git nor a GitHub token. One that cannot be
# written is said here, and the guard then fails in the cloud rather than skipping.
mkdir -p "$tmp/extra/$rt/ci"
node $rt/ci/flag-context.mjs --out "$tmp/extra/$rt/ci/flag-context.json" ||
  echo "== WARNING: the flag context could not be written: the flag guard (flagOwnership.test.js) will fail in the cloud"
# The previous release's public paths, for the same reason: from 0.8.0 the public-paths check compares with them (#1168).
# A release carries no test/ folder, so a product runs no such check (#2827).
if [ -d "$rt/ci/test" ]; then
  node $rt/ci/public-paths.mjs --previous --out "$tmp/extra/$rt/ci/public-paths-previous.json" ||
    echo "== WARNING: the previous release's public paths could not be read: from 0.8.0 the public-paths test fails in the cloud"
fi
# The last release before the public source, which the factory-era update's test installs (#2089): no copy holds docs/.
if [ "$rt" = . ] && [ -f ci/test/factory-era-update-1969.test.mjs ]; then
  { era=$(git for-each-ref --count=1 --sort=-v:refname --format='%(refname:short)' 'refs/tags/v0.7.*') && [ -n "$era" ] &&
    git archive --format=tar.gz -o "$tmp/extra/ci/factory-era.tgz" "$era" -- . ':(exclude)docs'; } ||
    echo "== WARNING: no v0.7 release could be packed: the factory-era update's test (factory-era-update-1969) skips in the cloud"
fi
# The newest release at or below VERSION, the station One Source's smoke releases into main against (#2336).
if [ "$rt" = . ]; then
  { previous=$(git tag --list 'v*' | node --input-type=module -e '
      import fs from "node:fs";
      import { compareReleases, RELEASE_TAG } from "./lib/release.mjs";
      const [own, tags] = ["VERSION", 0].map((f) => fs.readFileSync(f, "utf8").trim());
      console.log(tags.split("\n").flatMap((t) => RELEASE_TAG.exec(t)?.[1] ?? []).filter((v) => compareReleases(v, own) <= 0).sort(compareReleases).at(-1) ?? "");') && [ -n "$previous" ] &&
    git archive --format=tar.gz -o "$tmp/extra/ci/previous-release.tgz" "refs/tags/v$previous" -- . ':(exclude)docs'; } ||
    { rm -f "$tmp/extra/ci/previous-release.tgz"; echo "== WARNING: no previous release could be packed: One Source's smoke (one-source-smoke-1601) skips its station's step in the cloud"; }
fi
# The plugin as git archive ships it, for the same reason: the plugin lane (ci/factory-lanes.json) checks this file and fails
# without it, so a run that cannot have it does not go up (#2547).
if [ "$rt" = . ]; then
  node ci/plugin-check.mjs --export "$tmp/extra/ci/plugin-export.tar" ||
    { echo "!! the plugin could not be exported: the run does not go up without it" >&2; exit 1; }
fi

# The changed files, for the same reason: the ratchet names a failed rule's places in them first, and decides nothing by them.
node $rt/ci/static/ratchet.mjs --changed --flag-context "$tmp/extra/$rt/ci/flag-context.json" --out "$tmp/extra/$rt/ci/static-context.json" ||
  echo "== WARNING: the static analysis's context could not be written: a rule above its baseline will list every place"
# The product's static adapters as the merge base has them (#461): a branch never runs the checks it rewrote itself. A record
# that cannot be written stops the run, so a record the branch committed is never read in its place.
node $rt/ci/static/registry.mjs --materialize --flag-context "$tmp/extra/$rt/ci/flag-context.json" --record "$tmp/extra/$rt/ci/static-adapters.json" ||
  { echo "!! the static adapters' record could not be written: the run does not go up without it" >&2; exit 1; }
# A release run that is not marked would pass with slack, the one thing it is for: a mark that cannot be written stops it.
if [ "$release" = 1 ]; then
  node $rt/ci/static/ratchet.mjs --mark-release "$tmp/extra/$rt/ci/static-context.json" ||
    { echo "!! the release mark could not be written into the static context: a release run is not run unmarked" >&2; exit 1; }
fi

if [ "$coverage" = 0 ] && [ "$release" = 0 ] && [ "$local_static" = 1 ]; then
  set +e
  node $rt/ci/static/local.mjs --context "$tmp/extra/$rt/ci/static-context.json" --out "$tmp/local-static.json"
  local_rc=$?
  set -e
  if [ "$local_rc" = 1 ] && [ -s "$tmp/local-static.json" ]; then
    echo "!! static analysis fails here, before the upload: fix the places above (the cloud stage would fail the same), or send the run up anyway with --no-local-static" >&2
    exit 1
  fi
  if [ "$local_rc" -ge 128 ]; then
    echo "!! the static check here was stopped (exit $local_rc): nothing went up" >&2
    exit "$local_rc"
  fi
  [ "$local_rc" = 0 ] || echo "== WARNING: the static check here did not finish (exit $local_rc): the cloud stage judges alone"
fi

if [ "$coverage" = 1 ]; then
  node $rt/ci/changed-lines.mjs --flag-context "$tmp/extra/$rt/ci/flag-context.json" --out "$tmp/extra/$rt/ci/changed-lines.json" ||
    echo "== WARNING: the changed lines could not be worked out: their coverage will not be measured"
fi

forced=
[ "$full" = 1 ] && forced='every test, as --full asks'
[ "$coverage" = 1 ] && forced='a coverage build runs every test (--coverage)'
[ "$survey" = 1 ] && forced='a survey runs every test (--survey)'
[ "$release" = 1 ] && forced='a release into main runs every test (--release)'
select_args=(--flag-context "$tmp/extra/$rt/ci/flag-context.json")
[ -n "$forced" ] && select_args=(--full "$forced")
node $rt/ci/select-tests.mjs "${select_args[@]}" --label "$label" --out "$tmp/extra/$rt/ci/test-selection.json" ||
  echo "== WARNING: the test selection could not be made: the run tests everything"
# The recorded seconds a run in parts is split by (#2224), one file for every part: with none, each file weighs alike. A run
# on this machine with a BigQuery journal reads none, as it calls no gcloud (#2221).
if [ "$runner" = cloud-build ] || [ "$cloud" = off ]; then
  node $rt/ci/run-parts.mjs --record "$tmp/extra/$rt/ci/test-durations.json" ||
    echo "== WARNING: the recorded test durations could not be read: a run in parts weighs every file alike"
fi

node $rt/ci/typing.mjs --context --flag-context "$tmp/extra/$rt/ci/flag-context.json" --out "$tmp/extra/$rt/ci/typing-context.json" ||
  echo "== WARNING: the typing ratchet's context could not be written: the ratchet will not judge this run"

# The branch's added lines for the secret scan, so a secret added and removed again is still found; pack_source scans them too.
node $rt/ci/static/gitleaks.mjs --stage --flag-context "$tmp/extra/$rt/ci/flag-context.json" --out "$tmp/extra/$rt/ci/gitleaks-commits.json" ||
  echo "== WARNING: the secret scan's commits could not be written: only the tree will be scanned"

. $rt/ci/lib.sh
pack_source "$tmp" "$tmp/extra"

facts=$(node $rt/lib/product.mjs --facts) || { echo "!! RT_PRODUCT_FACTS cannot be read: the run does not go up with the product's facts unknown" >&2; exit 1; }
[ "$facts" = off ] && echo "== product facts OFF (RT_PRODUCT_FACTS=off): every reader takes its old path"
# The suite and lanes as this machine resolves them (environment, then the product's file), checked before the upload:
# read only in the build, an RT_TEST_LANES set here would silently be the committed file's. Empty is unset.
test_command=$(node $rt/lib/product.mjs --fact testCommand) || exit 1
test_report=$(node $rt/lib/product.mjs --fact testReport) || exit 1
test_lanes=$(node $rt/lib/product.mjs --fact testLanes) || exit 1
node $rt/lib/seams/lanes.mjs > /dev/null || exit 1
# The lint, format and type checks likewise (#460), a declaration file checked here; the app's folder decides nothing yet.
lint_check=$(node $rt/lib/product.mjs --fact lint) || exit 1
format_check=$(node $rt/lib/product.mjs --fact formatCheck) || exit 1
format_fix=$(node $rt/lib/product.mjs --fact formatFix) || exit 1
type_check=$(node $rt/lib/product.mjs --fact typecheck) || exit 1
node $rt/lib/seams/checks.mjs --app . > /dev/null || exit 1
# RT_IMPORT_ROOTS crosses the same way: `none` as written, empty for unset; the build gives it to the static stage alone.
import_roots=$(node $rt/lib/product.mjs --fact importRoots) || exit 1
# And RT_GATES (#73), env over the file: the build gives it to the static stage, the ratchet and the report alone.
gates=$(node $rt/lib/product.mjs --fact gates) || exit 1
# So does RT_SYSTEM_LANES, resolved here: the build gives it to product.mjs --system-lanes alone.
system_lanes=$(node $rt/lib/product.mjs --system-lanes) || exit 1
# And RT_INSTALL_COMMAND (#604): the build gives it to runner-tag.mjs --words alone.
install_command=$(node $rt/lib/product.mjs --fact installCommand) || exit 1
# And RT_PRODUCT_ADAPTER (#1935), `none` as written, empty for unset: the build gives it to the adapter's readers alone.
product_adapter=$(node $rt/lib/product.mjs --fact productAdapter) || exit 1
# The deployment's name, for the report's heading and the journal's rows; empty for the first deployment. Tests never read it.
deployment=$(node $rt/lib/files.mjs --deployment) || { echo "!! RT_DEPLOYMENT cannot be read: the run does not go up under an unknown deployment" >&2; exit 1; }
install_id=$(node $rt/lib/files.mjs --install-id) || { echo "!! the install's id cannot be read: the run does not go up under an unknown install" >&2; exit 1; }
# RT_SYSTEM_NAME, the report's name (#470): the source goes up without its settings file. Empty is unset.
system_name=$(node $rt/lib/settings.mjs RT_SYSTEM_NAME 2>/dev/null || true)
# RT_STATIC_MISSING too (rt#823 C9): rational-trains.env is ignored, so the packed tree alone would read the default. And
# RT_STATIC_LIMIT_MS where a level above the system's sets it, empty otherwise: the worker scales the default to its cores
# (#2220). The build hands the first to the ratchet and the report alone, the second to the static stage alone.
static_missing=$(node $rt/lib/settings.mjs RT_STATIC_MISSING) || exit 1
static_limit=$(node $rt/ci/static/run.mjs --explicit-limit) || exit 1
survey_minutes=
if [ "$survey" = 1 ]; then survey_minutes=$(node $rt/lib/settings.mjs RT_SURVEY_COVERAGE_MINUTES) || exit 1; fi

record_start() {
  if [ -f $rt/quality/record-event.mjs ]; then
    "${journal[@]}" $rt/quality/record-event.mjs --source cloud-test --stage tests_start --id "$run:tests_start" \
      --branch "$branch" --head "$commit" --detail "${label:-tests}" || true
  fi
}

# Either runner's end; reads status, summary, build_seconds and provision_seconds.
finish() {
  cache=$(node $rt/lib/files.mjs --cache cloud-test) || cache=${XDG_CACHE_HOME:-$HOME/.cache}/rt-cloud-test${deployment:+-$deployment}
  mkdir -p "$cache"
  # A coverage build keeps its own file: the car report reads <branch>.json as the PR's run.
  cache_name="$branch_tag.json"
  [ "$coverage" = 1 ] && cache_name="$branch_tag.coverage.json"
  [ "$survey" = 1 ] && cache_name="$branch_tag.survey.json"
  empty='{}'
  per_minute=$(node $rt/ci/build-times.mjs --per-minute "$machine" "$REGION" || true)
  printf '%s' "${summary:-$empty}" | node -e '
  const fs = require("fs");
  let s = {};
  try { s = JSON.parse(fs.readFileSync(0, "utf8")); } catch {}
  const [perMinute, selectionFile, file, run, status, started, buildSeconds, commit, branch, runner, location, fellBackFrom, fallbackReason, coverage, bucket, provisionSeconds, localFile, outcomeFile] = process.argv.slice(1);
  // Where it ran, as the launcher chose it (#2168): known even when the summary never arrived.
  const where = { runner, runnerLocation: location || null, ...(fellBackFrom ? { fellBackFrom, fallbackReason: fallbackReason || null } : {}) };
  let localStatic = null;
  try { localStatic = JSON.parse(fs.readFileSync(localFile, "utf8")); } catch {}
  // #2230: a run whose wait for room expired never ran: the launcher says so, and how long it waited.
  let notRun = {};
  try { const o = JSON.parse(fs.readFileSync(outcomeFile, "utf8")); if (o.notRun) notRun = { notRun: o.notRun, waitedSeconds: o.waited ?? null }; } catch {}
  // The selection the run went up with (#1827): what a summary that never arrived would have said; a summary says it.
  let selection = null;
  try {
    const x = JSON.parse(fs.readFileSync(selectionFile, "utf8"));
    const l = x.lanes;
    selection = { scope: x.scope, reason: x.reason, testFiles: x.testFiles ?? null, ...(l ? { lanes: { scope: l.scope, reason: l.reason, ...(l.scope === "affected" ? { total: l.total, reviewer: l.reviewer.length, ci: l.ci.length, ...(l.reach ? { reach: l.reach } : {}) } : {}) } } : {}) };
  } catch {}
  const PER_MINUTE = perMinute ? Number(perMinute) : null;
  const ran = Number(buildSeconds) || null;
  // The wait for the machine (#1029): billed, so in the price; 0 is a reading, "" is not.
  const provision = provisionSeconds === "" || provisionSeconds == null || !Number.isFinite(Number(provisionSeconds)) ? null : Math.round(Number(provisionSeconds));
  const uploaded = Object.keys(s).length > 0;
  const folder = bucket.startsWith("folder:") ? bucket.slice("folder:".length) : null;
  // A Cloud Build run whose merged report stayed here (#2236) is still billed: only a run here is free.
  // The commit and branch even when the summary never arrived: the car report
  // must say "no report", not "stale" (#473 Codex).
  // coverageBuild from the wrapper itself, so a coverage build whose summary
  // never arrived is still known as one (#545 round 2); a summary agrees.
  fs.writeFileSync(file, JSON.stringify({ commit, branch, coverageBuild: coverage === "1", selection, ...s, run, exit: Number(status), wallSeconds: Math.round(Date.now() / 1000) - Number(started), buildSeconds: ran, provisionSeconds: provision, costUsd: ran && PER_MINUTE != null && provision != null && provision >= 0 ? Math.round(((ran + provision) / 60) * PER_MINUTE * 1000) / 1000 : null, report: !uploaded ? null : folder ? `file://${folder}/${run}/report.html` : `https://storage.cloud.google.com/${bucket}/${run}/report.html`, ...where, ...(folder && runner !== "cloud-build" ? { costUsd: 0 } : {}), localStatic, ...notRun }, null, 2));
' "$per_minute" "$tmp/extra/$rt/ci/test-selection.json" "$cache/$cache_name" "$run" "$status" "$wall_start" "$build_seconds" "$commit" "$branch" "$runner" "$location" "$fell_back_from" "$fallback_reason" "$coverage" "$BUCKET" "$provision_seconds" "$tmp/local-static.json" "$tmp/outcome.json"
  if [ -f $rt/quality/write-test-run.mjs ]; then
    "${journal[@]}" $rt/quality/write-test-run.mjs --cache "$cache/$cache_name" || true
  fi
  if [ -n "$summary" ]; then
    printf '%s' "$summary" | node $rt/ci/report.mjs --print || true
    printf '%s' "$summary" | node $rt/ci/static/ratchet.mjs --notify-drift "$cache/static-drift-pushed.txt" || true
    case $BUCKET in folder:*) echo "== report: file://${BUCKET#folder:}/$run/report.html" ;; *) echo "== report: https://storage.cloud.google.com/$BUCKET/$run/report.html" ;; esac
  else
    echo "== no report for this run: its upload failed, or the build never got that far (see the build log)"
  fi
  # The release queue's run into main leaves the machine its test reach map (#1511), a newer commit's replacing it; best effort.
  if [ "$label" = release-queue ] && [ "$release" = 1 ]; then
    map=$tmp/test-reach.json
    case $BUCKET in folder:*) map=${BUCKET#folder:}/$run/test-reach.json ;; *) gcloud storage cat "gs://$BUCKET/$run/test-reach.json" > "$map" 2>/dev/null || true ;; esac
    node $rt/ci/reach-map.mjs --keep "$map" || echo "== reach map not kept: the keep step failed"
  fi
  exit "$status"
}

# The adapter's report place and times (#2221), and from a bucket the summary it read (#2222): a launch that wrote no
# outcome leaves them unknown.
read_outcome() {
  outcome=$(node -e 'try { const o = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log([o.reports, o.seconds.run, o.seconds.provision].join("|")); } catch { console.log("||"); }' "$tmp/outcome.json")
  IFS='|' read -r reports_at build_seconds provision_seconds <<< "$outcome"
  BUCKET=${reports_at:-$BUCKET}
  case $BUCKET in
    folder:*) summary=$(cat "${BUCKET#folder:}/$run/summary.json" 2>/dev/null || true) ;;
    *) summary=$(node -e 'try { process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).summary ?? ""); } catch {}' "$tmp/outcome.json") ;;
  esac
}

if [ "$runner" != cloud-build ]; then
  repo_owner=$(node $rt/lib/config.mjs repoOwner) || exit 1
  repo_name=$(node $rt/lib/config.mjs repoName) || exit 1
  # A folder inbox only, resolved here: a named deployment's file lands in its own folder.
  inbox=$(lib=$root/$rt/lib/inbox.mjs node --input-type=module -e 'const box = (await import(process.env.lib)).openInbox(); if (box.moves) console.log(box.where);') ||
    { echo "== WARNING: the inbox cannot be read: the run puts no result file"; inbox=; }
  if [ "$runner" = kubernetes ]; then echo "== tests in Kubernetes, $location: $run (reports in $reports)"; else echo "== tests on this machine: $run (reports in $reports)"; fi
  record_start
  set +e
  RUN_LABEL=$label RUN_BRANCH=$branch RUN_COMMIT=$commit RUN_DIR=$run RUN_MACHINE= VITEST_COVERAGE=$coverage RUN_SURVEY=$survey RUN_SURVEY_MINUTES=$survey_minutes \
    RT_PRODUCT_FACTS=$facts RUN_TEST_COMMAND=$test_command RUN_TEST_REPORT=$test_report RUN_TEST_LANES=$test_lanes RUN_SYSTEM_LANES=$system_lanes RUN_INSTALL_COMMAND=$install_command RUN_PRODUCT_ADAPTER=$product_adapter \
    RUN_LINT=$lint_check RUN_FORMAT_CHECK=$format_check RUN_FORMAT_FIX=$format_fix RUN_TYPECHECK=$type_check \
    RUN_IMPORT_ROOTS=$import_roots RUN_GATES=$gates RUN_DEPLOYMENT=$deployment RUN_SYSTEM_NAME=$system_name RT_DEPLOYMENT=$deployment RT_INSTALL_ID=$install_id RT_REPO_OWNER=$repo_owner RT_REPO_NAME=$repo_name \
    RT_GCP_PROJECT=none RUN_APP_ENV_SECRET=none RUN_INBOX=${inbox:+folder:$inbox} RUN_STATIC_MISSING=$static_missing RUN_STATIC_LIMIT_MS=$static_limit \
    RUN_RUNNER_LOCATION=$location RUN_FELL_BACK_FROM=$fell_back_from RUN_FALLBACK_REASON=$fallback_reason RUN_JOURNAL_PROJECT=$journal_project \
    env -u RT_STATIC_MISSING -u RT_STATIC_LIMIT_MS node $rt/lib/test-executor/select.mjs --launch "$runner" --engine "$engine" ${image:+--image "$image"} ${whole:+--whole "$whole"} \
    --source "$tmp/source.tgz" --reports "$reports" --run "$run" --checkout "$root" --out "$tmp/outcome.json"
  status=$?
  set -e
  read_outcome
  finish
fi

# The tests' .env is the product's secret (RT_APP_ENV_SECRET), a copy, or none; a changed local .env is said, by hash only.
app_env_secret=$(node $rt/lib/product.mjs --app-env-secret) || exit 1
app=$(node $rt/lib/product.mjs appDir)
envfile=$app/.env
[ -f "$envfile" ] || envfile="$(git rev-parse --path-format=absolute --git-common-dir)/../$app/.env"
if [ "$app_env_secret" != none ] && [ -f "$envfile" ]; then
  hash16() { if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi | cut -c1-16; }
  here=$(hash16 < "$envfile")
  # RT_GCP_ACCOUNT's agent may read no secret's value (#523): then the comparison is skipped, never the run.
  if ! there=$(gcloud secrets versions access latest --secret="$app_env_secret" --project "$PROJECT" 2>/dev/null | hash16); then
    echo "== $envfile is not compared with the $app_env_secret secret: this account cannot read its value"
  elif [ "$here" != "$there" ]; then
    echo "== WARNING: $envfile differs from the $app_env_secret secret the cloud tests use. If the change is meant for the tests:"
    echo "   gcloud secrets versions add $app_env_secret --project $PROJECT --data-file=$envfile"
  fi
fi

image=$(ensure_runner "$tmp") || { echo "== the test runner image could not be built" >&2; exit 1; }
RT_TEST_MACHINE=$machine node $rt/lib/config.mjs --render $rt/ci/cloudbuild-tests.yaml > "$tmp/cloudbuild-tests.yaml"
# Dependabot's token only when its secret exists: a build asking for a missing secret fails before it starts.
alerts_token=none
if gcloud secrets describe ci-github-alerts-token --project "$PROJECT" > /dev/null 2>&1; then alerts_token=ci-github-alerts-token; fi
if [ "$app_env_secret" = none ]; then awk '!/# app-env$/' "$tmp/cloudbuild-tests.yaml" > "$tmp/app-env.yaml" && mv "$tmp/app-env.yaml" "$tmp/cloudbuild-tests.yaml"; fi
if [ "$alerts_token" = none ]; then awk '!/# alerts-token$/' "$tmp/cloudbuild-tests.yaml" > "$tmp/alerts-token.yaml" && mv "$tmp/alerts-token.yaml" "$tmp/cloudbuild-tests.yaml"; fi
if [ "$app_env_secret" = none ] && [ "$alerts_token" = none ]; then awk '!/# secrets$/' "$tmp/cloudbuild-tests.yaml" > "$tmp/secrets.yaml" && mv "$tmp/secrets.yaml" "$tmp/cloudbuild-tests.yaml"; fi

echo "== tests in Cloud Build on $machine: $run ($(du -h "$tmp/source.tgz" | cut -f1) upload)"
record_start
set +e
# The Cloud Build adapter (#2222) submits, waits, and reads the summary and the billed times; _RUNNER is the image and _RUN
# the run's, or each part's (#2236). The RUN_ names and the project are the merged report's, as each build's step has them.
RT_GCP_PROJECT=$PROJECT VITEST_COVERAGE=$coverage RUN_SURVEY=$survey RUN_SURVEY_MINUTES=$survey_minutes RUN_LABEL=$label RUN_BRANCH=$branch RUN_COMMIT=$commit RUN_DIR=$run RUN_MACHINE=$machine RUN_RUNNER=cloud-build RUN_RUNNER_LOCATION=$location \
  RUN_DEPLOYMENT=$deployment RUN_SYSTEM_NAME=$system_name RT_PRODUCT_FACTS=$facts RUN_INBOX=gcs RUN_IMPORT_ROOTS=$import_roots RUN_PRODUCT_ADAPTER=$product_adapter RUN_STATIC_LIMIT_MS=$static_limit \
  node $rt/lib/test-executor/select.mjs --launch cloud-build --image "$image" --project "$PROJECT" --region "$REGION" --machine "$machine" ${whole:+--whole "$whole"} \
  --config "$tmp/cloudbuild-tests.yaml" --staging "$STAGING" --bucket "$BUCKET" --source "$tmp/source.tgz" --reports "$reports" --run "$run" --checkout "$root" --out "$tmp/outcome.json" \
  --substitutions "_LABEL=${label//\~/-}~_BRANCH=$branch~_COMMIT=$commit~_BRANCH_TAG=$branch_tag~_COVERAGE=$coverage~_PRODUCT_FACTS=$facts~_TEST_COMMAND=$test_command~_TEST_REPORT=$test_report~_TEST_LANES=$test_lanes~_LINT=$lint_check~_FORMAT_CHECK=$format_check~_FORMAT_FIX=$format_fix~_TYPECHECK=$type_check~_SYSTEM_LANES=$system_lanes~_INSTALL_COMMAND=$install_command~_PRODUCT_ADAPTER=$product_adapter~_IMPORT_ROOTS=$import_roots~_GATES=$gates~_STATIC_MISSING=$static_missing~_STATIC_LIMIT_MS=$static_limit~_APP_ENV_SECRET=$app_env_secret~_SURVEY=$survey~_SURVEY_MINUTES=$survey_minutes~_SYSTEM_NAME=${system_name//\~/-}~_RT=$rt~_INSTALL_ID=$install_id~_DEPLOYMENT=$deployment"
status=$?
set -e
read_outcome
finish
