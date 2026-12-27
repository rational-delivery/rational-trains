#!/usr/bin/env bash
# The end-to-end reader flows on iPhone 15 (WebKit) in Cloud Build, on dev only: the worktree built there, or --url's preview.
#   rational-trains/ci/cloud-e2e.sh [--url <preview-url>] [--flows sign-in-out,import] [label]
# Production is refused here and again inside: the ci-qa-accounts accounts exist there too. test@ removes its "E2E" rows.
set -euo pipefail

export PYTHONWARNINGS=ignore::SyntaxWarning

root=$(git rev-parse --show-toplevel)
cd "$root"
# A pinned product starts this again from the release its pin names, which the installed rt lays and checks: nothing is read before
# that, as the folder here may be stale or edited. Once: an exec keeps $$, so a marker from another process is none (#2753).
if [ "${LAID_FOR:-}" = $$ ]; then
  unset LAID_FOR
elif [ -e rational-trains.pin ]; then
  for launcher in ~/.local/bin/rt ~/.local/bin/rational-trains ''; do
    if grep -qxF '# @rt-launcher@' "$launcher" 2> /dev/null; then break; fi
  done
  [ -n "$launcher" ] || { echo "!! rt, which lays the release rational-trains.pin names, is not in ~/.local/bin: install it with sh rational-trains/bin/install.sh" >&2; exit 1; }
  "$launcher" lay --root "$PWD" >&2 || { echo "!! the release rational-trains.pin names is not laid, for the reason above: nothing goes up" >&2; exit 1; }
  exec env LAID_FOR=$$ bash rational-trains/ci/cloud-e2e.sh "$@"
fi

flows=""; url=""; label=""
while [ $# -gt 0 ]; do
  case "$1" in
    --flows) flows="${2:-}"; shift $(( $# > 1 ? 2 : 1 )) ;;
    --url) url="${2:-}"; shift $(( $# > 1 ? 2 : 1 )) ;;
    -*) echo "usage: rational-trains/ci/cloud-e2e.sh [--url <preview-url>] [--flows a,b] [label]" >&2; exit 64 ;;
    *) label=$1; shift ;;
  esac
done

wall_start=$(date +%s)
# The project, bucket and dev Supabase are this deployment's (config.mjs): without them nothing goes up.
PROJECT=$(node rational-trains/lib/config.mjs project)
REGION=$(node rational-trains/lib/config.mjs region)
BUCKET=$(node rational-trains/lib/config.mjs reportsBucket)
STAGING=gs://${PROJECT}_cloudbuild/source
REPOSITORY=$(node rational-trains/lib/config.mjs runnerRepository)
RUNNER=$REGION-docker.pkg.dev/$PROJECT/$REPOSITORY/app-test-runner
# Of the URL only its origin goes on: nothing after the host can reach the build's substitutions (a "~" would split them).
qa=$(node rational-trains/lib/product.mjs qaDir)
url=$(QA=$qa node --input-type=module -e '
  import path from "node:path";
  const qa = (file) => import(path.resolve(process.env.QA, file));
  const { allowedTarget } = await qa("sweep-lib.mjs");
  const { flowsFrom } = await qa("e2e-lib.mjs");
  const { FLOWS } = await qa("flows/index.mjs");
  const [url, flows] = process.argv.slice(1);
  if (url) { const t = allowedTarget(url); if (!t.ok) { console.error(`refusing ${url}: ${t.why}`); process.exit(64); } }
  try { flowsFrom(flows, FLOWS); } catch (e) { console.error(e.message); process.exit(64); }
  if (url) process.stdout.write(new URL(url).origin);
' "$url" "$flows")

# The build in force, resolved here whole as cloud-sweep.sh does (#1937): the build step has none of this environment.
sweep_build=
if [ -z "$url" ]; then
  sweep_build=$(node rational-trains/ci/sweep-build.mjs --resolve) || exit 1
  if [ "$sweep_build" = none ]; then echo "RT_SWEEP_BUILD is none: the product builds nothing to run the flows on, so they take --url <preview-url>" >&2; exit 64; fi
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
branch=$(git branch --show-current || true)
branch=${branch:-detached}
commit=$(git rev-parse --short HEAD)
[ -n "$(git status --porcelain)" ] && commit="$commit-dirty"
# With --url the run is named after the preview's branch and commit, never this checkout's; one wrangler cannot place is "unknown".
if [ -n "$url" ]; then
  if target=$(node rational-trains/ci/target.mjs "$url"); then
    # On that deployment's own address, never a branch alias a car landing mid-run would move.
    read -r branch commit pinned <<< "$target"; url=${pinned:-$url}
  else
    host=${url#*://}; host=${host%%[/:]*}
    branch=${host%%.*}; commit=unknown
  fi
fi
branch_tag=$(printf '%s' "$branch" | tr -c 'A-Za-z0-9_.-' '-' | cut -c1-100)
run="$(date -u +%Y-%m-%dT%H-%M-%SZ)_${branch_tag}_${commit}_e2e_$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n')"
# A car's run (label car-<issue>) goes up again under evidence/<train>/<car>/<run>, which the lifecycle keeps past 30 days.
evidence=$(node rational-trains/ci/upload-report.mjs --evidence "$label" "$run" || true)

# The deployment's name, handed to the build as _DEPLOYMENT; empty for the first deployment.
deployment=$(node rational-trains/lib/files.mjs --deployment) || { echo "!! RT_DEPLOYMENT cannot be read: the flows do not go up under an unknown deployment" >&2; exit 1; }
. rational-trains/ci/lib.sh
pack_source "$tmp"
image=$(ensure_runner "$tmp") || { echo "== the test runner image could not be built" >&2; exit 1; }
# The build's config with this deployment's names in it: the copy that goes up.
node rational-trains/lib/config.mjs --render rational-trains/ci/cloudbuild-e2e.yaml > "$tmp/cloudbuild.yaml"
# The app's .env secret (RT_APP_ENV_SECRET), or none: then no line marked app-env goes up.
app_env_secret=$(node rational-trains/lib/product.mjs --app-env-secret) || exit 1
if [ "$app_env_secret" = none ]; then awk '!/# app-env$/' "$tmp/cloudbuild.yaml" > "$tmp/app-env.yaml" && mv "$tmp/app-env.yaml" "$tmp/cloudbuild.yaml"; fi

echo "== end-to-end flows in Cloud Build: $run${url:+ (on $url)}"
set +e
gcloud beta builds submit "$tmp/source.tgz" --project "$PROJECT" --region "$REGION" \
  --config "$tmp/cloudbuild.yaml" \
  --substitutions "^~^_RUNNER=$image~_RUN=$run~_BRANCH=$branch~_COMMIT=$commit~_BRANCH_TAG=$branch_tag~_FLOWS=$flows~_URL=$url~_APP_ENV_SECRET=$app_env_secret~_SWEEP_BUILD=$sweep_build~_EVIDENCE=$evidence~_DEPLOYMENT=$deployment" \
  --gcs-source-staging-dir "$STAGING" --quiet > "$tmp/build.log" 2>&1
status=$?
set -e
grep -E '^Step #[0-9] - "[a-z0-9]*": == ' "$tmp/build.log" | sed 's/^Step #[0-9] - "[a-z0-9]*": //' | grep -v '^== E2E' || true
[ $status -ne 0 ] && tail -25 "$tmp/build.log"

findings=$(gcloud storage cat "gs://$BUCKET/$run/findings.json" 2>/dev/null || true)
bid=$(grep -oE 'builds/[0-9a-f-]{36}' "$tmp/build.log" | head -1 | cut -d/ -f2 || true)
build_seconds=
provision_seconds=
if [ -n "$bid" ]; then
  # createTime, not startTime: Cloud Build bills the provisioning too.
  times=$( (gcloud builds describe "$bid" --project "$PROJECT" --region "$REGION" --format='value(createTime,startTime,finishTime)' 2>/dev/null || true) | node rational-trains/ci/build-times.mjs || true)
  read -r build_seconds provision_seconds <<<"$times" || true
fi
report="https://storage.cloud.google.com/$BUCKET/${evidence:-$run}/report.html"
# The verdict line, and NO-REPORT for a findings.json it cannot read.
printf '%s' "${findings:-}" | node rational-trains/ci/verdict.mjs e2e "$tmp/verdict"
verdict=$(cat "$tmp/verdict")
echo "== report: $report"
# The run for the car report, kept under the branch it ran on.
printf '%s' "${findings:-}" | node rational-trains/ci/e2e-select.mjs --record "$run" --branch "$branch" --commit "$commit" --verdict "$verdict" --report "$report" --url "$url" --label "${label:-e2e}" || true
# The run in the journal never fails the run; its verdict is this one, never the file's own claim.
if [ -f rational-trains/quality/write-e2e-run.mjs ]; then
  printf '%s' "${findings:-}" | node rational-trains/quality/write-e2e-run.mjs --run "$run" --verdict "$verdict" --branch "$branch" --commit "$commit" --label "${label:-e2e}" \
    --target "${url:-local}" --status "$status" --build-seconds "${build_seconds:-}" --provision-seconds "${provision_seconds:-}" --wall-seconds "$(( $(date +%s) - wall_start ))" --report "$report" || true
fi
[ $status -eq 0 ] && [ "$verdict" = "PASSED" ]
