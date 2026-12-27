#!/usr/bin/env bash
# The mobile sweep in Cloud Build, on dev only: iPhone 15 at 393 and 360 wide, the Fold 7's two screens and the unfold.
#   rational-trains/ci/cloud-sweep.sh [--pages /app/x,/app/y] [--url <preview-url>] [label]
#   rational-trains/ci/cloud-sweep.sh --factory [label]   the Factory Center's layout check, also what RT_QA_DIR=none runs (#1261)
# Production is refused here and again inside: the ci-qa-accounts accounts exist there too. Exits 1 on a P1.
set -euo pipefail

export PYTHONWARNINGS=ignore::SyntaxWarning

# The system's folder from this script's place, as cloud-test.sh finds it: rational-trains in a product, . at its own root.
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
  exec env LAID_FOR=$$ bash $rt/ci/cloud-sweep.sh "$@"
fi

usage="usage: rational-trains/ci/cloud-sweep.sh [--pages /app/x,/app/y] [--url <preview-url>] [label] | --factory [label]"
pages=""; url=""; label=""; factory=0
while [ $# -gt 0 ]; do
  case "$1" in
    --pages) pages="${2:-}"; shift $(( $# > 1 ? 2 : 1 )) ;;
    --url) url="${2:-}"; shift $(( $# > 1 ? 2 : 1 )) ;;
    --factory) factory=1; shift ;;
    -*) echo "$usage" >&2; exit 64 ;;
    *) label=$1; shift ;;
  esac
done

wall_start=$(date +%s)
# The project, bucket and dev Supabase are this deployment's (config.mjs): without them nothing goes up.
PROJECT=$(node $rt/lib/config.mjs project)
REGION=$(node $rt/lib/config.mjs region)
BUCKET=$(node $rt/lib/config.mjs reportsBucket)
STAGING=gs://${PROJECT}_cloudbuild/source
REPOSITORY=$(node $rt/lib/config.mjs runnerRepository)
RUNNER=$REGION-docker.pkg.dev/$PROJECT/$REPOSITORY/app-test-runner
# The target and the pages, checked before anything is uploaded; a product with no sweep has the Factory Center's.
qa=$(node $rt/lib/product.mjs qaDir)
[ "$qa" = none ] && factory=1
if [ "$factory" = 1 ]; then
  if [ -n "$pages$url" ]; then echo "--pages and --url are a product's sweep's; the Factory Center's check takes neither. $usage" >&2; exit 64; fi
  if [ ! -f $rt/ci/test/fixtures/ops/raw.json ]; then echo "the Factory Center's check runs from the system's own repository: a copy of it carries no ci/test/, so nothing goes up (RT_QA_DIR=$qa)" >&2; exit 1; fi
else
  QA=$qa node --input-type=module -e '
    import path from "node:path";
    const { allowedTarget, pagesFrom } = await import(path.resolve(process.env.QA, "sweep-lib.mjs"));
    const [url, pages] = process.argv.slice(1);
    if (url) { const t = allowedTarget(url); if (!t.ok) { console.error(`refusing ${url}: ${t.why}`); process.exit(64); } }
    try { pagesFrom(pages); } catch (e) { console.error(e.message); process.exit(64); }
  ' "$url" "$pages"
fi

# The build in force (#1937), resolved here whole, default included: the build step has neither this environment nor its
# RT_PRODUCT_FACTS, RT_INSTALL_COMMAND or RT_PRODUCT_ADAPTER. Empty where nothing is built.
sweep_build=
if [ "$factory" = 0 ] && [ -z "$url" ]; then
  sweep_build=$(node $rt/ci/sweep-build.mjs --resolve) || exit 1
  if [ "$sweep_build" = none ]; then echo "RT_SWEEP_BUILD is none: the product builds nothing to sweep, so the sweep takes --url <preview-url>. $usage" >&2; exit 64; fi
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
branch=$(git branch --show-current || true)
branch=${branch:-detached}
commit=$(git rev-parse --short HEAD)
[ -n "$(git status --porcelain)" ] && commit="$commit-dirty"
# With --url the run is named after the preview's branch and commit, never this checkout's; one wrangler cannot place is "unknown".
if [ -n "$url" ]; then
  if target=$(node $rt/ci/target.mjs "$url"); then
    # On that deployment's own address, never a branch alias a car landing mid-sweep would move.
    read -r branch commit pinned <<< "$target"; url=${pinned:-$url}
  else
    host=${url#*://}; host=${host%%[/:]*}
    branch=${host%%.*}; commit=unknown
  fi
fi
branch_tag=$(printf '%s' "$branch" | tr -c 'A-Za-z0-9_.-' '-' | cut -c1-100)
run="$(date -u +%Y-%m-%dT%H-%M-%SZ)_${branch_tag}_${commit}_sweep_$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n')"

# The deployment's name, handed to the build as _DEPLOYMENT; empty for the first deployment.
deployment=$(node $rt/lib/files.mjs --deployment) || { echo "!! RT_DEPLOYMENT cannot be read: the sweep does not go up under an unknown deployment" >&2; exit 1; }
. $rt/ci/lib.sh
pack_source "$tmp"
image=$(ensure_runner "$tmp") || { echo "== the test runner image could not be built" >&2; exit 1; }
# The build's config with this deployment's names in it: the copy that goes up. The Factory Center's check sends no
# secret, no account and no dev Supabase: their lines stay home, so a deployment with none renders it.
config=$rt/ci/cloudbuild-sweep.yaml
mode=
if [ "$factory" = 1 ]; then
  mode=factory
  label=${label:-factory-center}
  awk '/^availableSecrets:/ { out = 1 } /^substitutions:/ { out = 0 } !out && !/QA_ACCOUNTS|supabase_dev/' "$config" > "$tmp/factory.yaml"
  config=$tmp/factory.yaml
fi
node $rt/lib/config.mjs --render "$config" > "$tmp/cloudbuild.yaml"
# The app's .env secret (RT_APP_ENV_SECRET), or none: then no line marked app-env goes up.
app_env_secret=$(node $rt/lib/product.mjs --app-env-secret) || exit 1
[ "$factory" = 1 ] && app_env_secret=none
if [ "$app_env_secret" = none ]; then awk '!/# app-env$/' "$tmp/cloudbuild.yaml" > "$tmp/app-env.yaml" && mv "$tmp/app-env.yaml" "$tmp/cloudbuild.yaml"; fi

if [ "$factory" = 1 ]; then echo "== the Factory Center's layout check in Cloud Build: $run"; else echo "== mobile sweep in Cloud Build: $run${url:+ (on $url)}"; fi
set +e
gcloud beta builds submit "$tmp/source.tgz" --project "$PROJECT" --region "$REGION" \
  --config "$tmp/cloudbuild.yaml" \
  --substitutions "^~^_RUNNER=$image~_RUN=$run~_BRANCH=$branch~_COMMIT=$commit~_BRANCH_TAG=$branch_tag~_PAGES=$pages~_URL=$url~_MODE=$mode~_RT=$rt~_APP_ENV_SECRET=$app_env_secret~_SWEEP_BUILD=$sweep_build~_DEPLOYMENT=$deployment" \
  --gcs-source-staging-dir "$STAGING" --quiet > "$tmp/build.log" 2>&1
status=$?
set -e
grep -E '^Step #[0-9] - "[a-z]*": == ' "$tmp/build.log" | sed 's/^Step #[0-9] - "[a-z]*": //' | grep -v '^== SWEEP' || true
[ $status -ne 0 ] && tail -25 "$tmp/build.log"

findings=$(gcloud storage cat "gs://$BUCKET/$run/findings.json" 2>/dev/null || true)
bid=$(grep -oE 'builds/[0-9a-f-]{36}' "$tmp/build.log" | head -1 | cut -d/ -f2 || true)
build_seconds=
provision_seconds=
if [ -n "$bid" ]; then
  # createTime, not startTime: Cloud Build bills the provisioning too.
  times=$( (gcloud builds describe "$bid" --project "$PROJECT" --region "$REGION" --format='value(createTime,startTime,finishTime)' 2>/dev/null || true) | node $rt/ci/build-times.mjs || true)
  read -r build_seconds provision_seconds <<<"$times" || true
fi
report="https://storage.cloud.google.com/$BUCKET/$run/report.html"
# The verdict line, and NO-REPORT for a findings.json it cannot read.
printf '%s' "${findings:-}" | node $rt/ci/verdict.mjs sweep "$tmp/verdict"
verdict=$(cat "$tmp/verdict")
echo "== report: $report"
# The run in the journal never fails the sweep; its verdict is this one, never the file's own claim.
if [ -f $rt/quality/write-sweep-run.mjs ]; then
  printf '%s' "${findings:-}" | node $rt/quality/write-sweep-run.mjs --run "$run" --verdict "$verdict" --branch "$branch" --commit "$commit" --label "${label:-sweep}" \
    --target "${url:-local}" --status "$status" --build-seconds "${build_seconds:-}" --provision-seconds "${provision_seconds:-}" --wall-seconds "$(( $(date +%s) - wall_start ))" --report "$report" || true
fi
[ $status -eq 0 ] && [ "$verdict" = "PASSED" ]
