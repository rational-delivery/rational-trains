#!/usr/bin/env bash
# The nightly builds: main's coverage, and the running train branch's full suite, at RT_NIGHTLY_CRON: in Cloud Build where it
# is the test executor, else through the selected executor from this machine's crontab, with the mutation run (#2237).
#   rational-trains/ci/coverage-daily.sh run | run-train | schedule | schedule-coverage | schedule-train   (the last two: that night alone, its Cloud Scheduler job or a crontab line of --run coverage or --run train)
# The builds are templates filled in here: a change to them or to rational-trains.env reaches the schedule only on `schedule`.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
config="$here/../lib/config.mjs"
# #872: a product with no tests has no nightly test build; in the cloud its coverage job collects the journal alone (#1071).
journal_only=
if ! nightly=$(node "$here/../lib/product.mjs" --nightly 2>&1); then
  case "$nightly" in "product: no tests:"*) journal_only=1 ;; *) printf '%s\n' "$nightly" >&2; exit 1 ;; esac
  case "${1:-}" in run-train | schedule | schedule-coverage | schedule-train) [ "$1" != run-train ] && [ "$(node "$config" cloud)" = on ] || { printf '%s\n' "$nightly" >&2; exit 1; } ;; esac
  if [ "${1:-}" = schedule-train ]; then echo "== no tests: the train's nightly job has nothing to run, and stays as it is"; exit 0; fi
fi
# #2237: anywhere but on Cloud Build, the runs go through the selected executor from this machine's crontab (schedule.mjs).
schedule="$here/../lib/test-executor/schedule.mjs"
where=$(node "$schedule" --where) || exit 1
if [ "$where" = machine ]; then
  case "${1:-}" in
    run) exec node "$schedule" --run coverage ;;
    run-train) exec node "$schedule" --run train ;;
    schedule) exec node "$schedule" --install ;;
    schedule-coverage) exec node "$schedule" --install --run coverage ;;
    schedule-train) exec node "$schedule" --install --run train ;;
    *) echo "usage: rational-trains/ci/coverage-daily.sh run|run-train|schedule|schedule-coverage|schedule-train" >&2; exit 2 ;;
  esac
fi
PROJECT=$(node "$config" project)
REGION=$(node "$config" region)
CALLER=claude-agent@$PROJECT.iam.gserviceaccount.com
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
body="$tmp/coverage-daily-build.json"
train="$tmp/nightly-train-build.json"
# run and run-train are the system's own calls, as RT_GCP_ACCOUNT; schedule provisions, as the operator (#523).
case "${1:-}" in run | run-train)
  account=$(node "$here/../lib/gcloud.mjs" --account)
  [ -z "$account" ] || export CLOUDSDK_CORE_ACCOUNT=$account
  ;;
esac
node "$here/cloud-checkout.mjs" "$here/coverage-daily-build.json" > "$body"
node "$here/cloud-checkout.mjs" "$here/nightly-train-build.json" > "$train"
# #2231 SK1: a runner published to RT_RUNNER_REGISTRY is pulled from there, never looked for in Artifact Registry and rebuilt.
registry=$(node "$here/../lib/settings.mjs" runnerRegistry) || exit 1
if [ -n "$registry" ] && [ "$registry" != none ]; then
  for file in "$body" "$train"; do node -e 'const fs = require("fs"); const [file, registry] = process.argv.slice(1); const b = JSON.parse(fs.readFileSync(file, "utf8")); for (const s of b.steps) s.args = s.args.map((a) => a.replace(/img=[^ ;]*\/app-test-runner:/, `img=${registry}:`)); fs.writeFileSync(file, JSON.stringify(b))' "$file" "$registry"; done
fi
deployment=$(node "$here/../lib/files.mjs" --deployment) || { echo "!! RT_DEPLOYMENT cannot be read: no build is sent or scheduled under an unknown deployment" >&2; exit 1; }
app_env_secret=$(node "$here/../lib/product.mjs" --app-env-secret) || exit 1
# A deploy key opens one repository: a named deployment clones with its own; the first's body stays the template's, byte for byte.
if [ -n "$deployment" ] || [ "$app_env_secret" != ci-app-env ]; then
  for file in "$body" "$train"; do node -e '
const fs = require("fs");
const [file, deployment, secret] = process.argv.slice(1);
const b = JSON.parse(fs.readFileSync(file, "utf8"));
const secrets = b.availableSecrets.secretManager;
const named = (env, from, to) => { const s = secrets.find((x) => x.env === env); s.versionName = s.versionName.replace(`/secrets/${from}/`, `/secrets/${to}/`); };
if (deployment) named("DEPLOY_KEY", "ci-repo-deploy-key", `${deployment}-repo-deploy-key`);
const tests = b.steps.find((s) => s.id === "tests");
if (secret === "none") {
  b.availableSecrets.secretManager = secrets.filter((s) => s.env !== "APP_ENV");
  tests.secretEnv = tests.secretEnv.filter((e) => e !== "APP_ENV");
  tests.args[1] = tests.args[1].replace(" -e APP_ENV ", " -e RUN_APP_ENV_SECRET=none ");
} else {
  named("APP_ENV", "ci-app-env", secret);
  tests.args[1] = tests.args[1].replace(" -e APP_ENV ", ` -e APP_ENV -e RUN_APP_ENV_SECRET=${secret} `);
}
fs.writeFileSync(file, JSON.stringify(b));
' "$file" "$deployment" "$app_env_secret"; done
fi
# The journal-only body: the clone, its release and its collector, with no runner, no tests and no secret but the deploy key, so its lay step pushes nothing.
if [ -n "$journal_only" ]; then
  node -e 'const fs = require("fs"); const file = process.argv[1]; const b = JSON.parse(fs.readFileSync(file, "utf8")); b.steps = b.steps.filter((s) => ["clone", "lay", "journal", "journal-verdict"].includes(s.id)); b.availableSecrets.secretManager = b.availableSecrets.secretManager.filter((s) => s.env === "DEPLOY_KEY"); delete b.steps.find((s) => s.id === "lay").secretEnv; delete b.options.machineType; b.tags = ["journal-only"]; fs.writeFileSync(file, JSON.stringify(b))' "$body"
  echo "== no tests: the nightly coverage job collects the journal alone, with no test build"
fi
# The coverage build's scripts where the system lives: rational-trains/ in a product, the root in its own repository (#741).
rt=$(node --input-type=module -e 'const { systemPrefix } = await import(process.argv[1]); process.stdout.write(systemPrefix())' "$here/../lib/system-root.mjs")
if [ "$rt" != rational-trains/ ]; then
  node -e 'const fs = require("fs"); const [file, rt] = process.argv.slice(1); const b = JSON.parse(fs.readFileSync(file, "utf8")); for (const s of b.steps) s.args = s.args.map((a) => a.replace(/rational-trains\/(ci|quality)\//g, `${rt}$1/`)); fs.writeFileSync(file, JSON.stringify(b))' "$body" "$rt"
fi
# Dependabot's token only when its secret exists: a build asking for a missing secret fails before it starts.
if ! gcloud secrets describe ci-github-alerts-token --project "$PROJECT" > /dev/null 2>&1; then
  node -e 'const fs = require("fs"); const [file, name] = process.argv.slice(1); const b = JSON.parse(fs.readFileSync(file, "utf8")); b.availableSecrets.secretManager = b.availableSecrets.secretManager.filter((s) => s.env !== name); for (const s of b.steps) if (s.secretEnv) s.secretEnv = s.secretEnv.filter((e) => e !== name); fs.writeFileSync(file, JSON.stringify(b))' "$body" RT_GITHUB_ALERTS_TOKEN
  echo "== no ci-github-alerts-token secret: the build fetches no Dependabot token"
fi
url="https://cloudbuild.googleapis.com/v1/projects/$PROJECT/locations/$REGION/builds"

case "${1:-}" in
  run | run-train)
    what=coverage
    [ "$1" = run-train ] && body=$train what=nightly-train
    token=$(gcloud auth print-access-token)
    # The token reaches curl as a header file on a pipe a builtin writes, never on curl's command line (ps, /proc).
    curl -sS -X POST "$url" -H @<(printf 'Authorization: Bearer %s\n' "$token") -H "Content-Type: application/json" --data-binary @"$body" |
      node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s);if(r.error){console.error(`== not started: ${r.error.message}`);process.exit(1)}const id=r.metadata?.build?.id;console.log(`== ${process.argv[2]} build started: ${id}`);console.log(`   https://console.cloud.google.com/cloud-build/builds;region=${process.argv[3]}/${id}?project=${process.argv[1]}`)})' "$PROJECT" "$what" "$REGION"
    ;;
  schedule | schedule-coverage | schedule-train)
    cron=$(node "$here/../lib/settings.mjs" RT_NIGHTLY_CRON)
    zone=$(node "$here/../lib/settings.mjs" RT_TIME_ZONE)
    mark=$(node "$config" jobMark)
    # `jobs update http` refuses --headers and wants --update-headers: the verb and that flag are chosen together, the rest is one line.
    # A job the project holds is updated only when it is this deployment's (#644): --take-job exits 1 otherwise, saying whose.
    put() {
      local key=$1 file=$2 description=$3 verb=create headers=--headers job held
      job=$(node "$config" "$key")
      if held=$(gcloud scheduler jobs describe "$job" --location "$REGION" --project "$PROJECT" --format 'value(description)' 2>/dev/null); then
        node "$config" --take-job "$key" "$held" >/dev/null
        verb=update headers=--update-headers
      fi
      gcloud scheduler jobs "$verb" http "$job" --location "$REGION" --project "$PROJECT" \
        --schedule "$cron" --time-zone "$zone" \
        --uri "$url" --http-method POST \
        "$headers" "Content-Type=application/json" --message-body-from-file "$file" \
        --oauth-service-account-email "$CALLER" --oauth-token-scope "https://www.googleapis.com/auth/cloud-platform" \
        --description "$description $mark" --quiet
      echo "== $job: ${verb}d ($cron $zone)"
    }
    night=night jobs=
    case "$1" in schedule-coverage) night=coverage ;; schedule-train) night=train ;; esac
    if [ "$night" != train ]; then
      put coverageJob "$body" "Daily coverage build of main (#487): rational-trains/ci/coverage-daily-build.json"
      # The nightly writer is delivered only once the job's saved body, read back, runs the collector (#1071).
      jobs=$(node "$config" coverageJob)
      gcloud scheduler jobs describe "$jobs" --location "$REGION" --project "$PROJECT" --format 'value(httpTarget.body)' |
        node -e 'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => { let ok = false; try { ok = JSON.parse(Buffer.from(s.trim(), "base64").toString("utf8")).steps.some((x) => x.id === "journal"); } catch {} if (!ok) { console.error(`!! ${process.argv[1]}: its saved body has no journal step: main_commits is not collected by it`); process.exit(1); } console.log(`== ${process.argv[1]}: its saved body collects main_commits`); })' "$jobs"
    fi
    if [ "$night" != coverage ] && [ -z "$journal_only" ]; then put trainJob "$train" "Nightly full run of the running train's branch (#1828): rational-trains/ci/nightly-train-build.json"; jobs="$jobs $(node "$config" trainJob)"; fi
    # #2237: this machine's line, where it ran the nights, hands them over; one turned off leaves the jobs paused.
    released=$(node "$schedule" --release --run "$night") || exit 1
    case "$released" in
      off) ;;
      off-coverage) jobs=$(node "$config" coverageJob) ;;
      off-train) jobs=$(node "$config" trainJob) ;;
      *) jobs= ;;
    esac
    for job in $jobs; do
      gcloud scheduler jobs pause "$job" --location "$REGION" --project "$PROJECT" --quiet
      echo "== $job: paused, as the crontab line it replaces was"
    done
    ;;
  *)
    echo "usage: rational-trains/ci/coverage-daily.sh run|run-train|schedule|schedule-coverage|schedule-train" >&2
    exit 2
    ;;
esac
