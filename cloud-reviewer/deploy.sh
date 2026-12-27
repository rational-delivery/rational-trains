#!/usr/bin/env bash
#   rational-trains/cloud-reviewer/deploy.sh [all|gemini]   from the repo root, as claude-agent@<project> or a person
# Builds the reviewer's image in Cloud Build and creates or updates the gemini-reviewer Cloud Run Job.
set -euo pipefail

which=${1:-all}
case "$which" in
  all|gemini) ;;
  deepseek) echo "deploy.sh: there is no DeepSeek job any more (#1049): DeepSeek reviews with tools, claude-pr.mjs --reviewer deepseek" >&2; exit 2 ;;
  *) echo "usage: rational-trains/cloud-reviewer/deploy.sh [all|gemini]" >&2; exit 2 ;;
esac

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
rt=$(cd "$here/.." && pwd)
case "$rt" in "$PWD") rt=. ;; "$PWD"/*) rt=${rt#"$PWD"/} ;; esac
config="$here/../lib/config.mjs"
PROJECT=$(node "$config" project)
REPO=$(node "$config" repo)
REGION=$(node "$config" region)
TAG=$(git rev-parse --short HEAD)

# The image's inputs, which job-sync.mjs reads from this line. The tag names a commit, so they must be that commit's, or, in a
# pinned product, the pinned release's (#2754): asked before gcloud is called at all.
image_paths=("$rt/cloud-reviewer" "$rt/lib" "$rt/prompts" "$rt/settings.defaults.conf" "$rt/VERSION" "$rt/skills/train-review/SKILL.md" "$rt/quality/gh.mjs" "$rt/quality/gh" "$rt/quality/rates")
read_inputs() { node "$here/job-sync.mjs" --clean && node "$here/job-sync.mjs" --inputs; }
inputs_read=$(read_inputs)
# The version tag names a release (#943): only inputs identical to its source tag's get it. The job names its version and
# inputs, which job-sync.mjs reads its record against (#951).
{ IFS=$'\t' read -r source_tag release; read -r inputs; } <<< "$inputs_read"
if [ -z "$release" ]; then echo "deploy.sh: the image's inputs are not those of $source_tag in this checkout, so the image is tagged $TAG alone"; fi
VERSION=$(cat "$rt/VERSION")
labels="rt-version=v${VERSION//./-},rt-inputs=$inputs"

# Resolved here, where a developer's override is, and put on the job: the job's environment is the image loader's
# first level. A value the loader refuses stops the deploy before anything is built.
image_settings=$(node "$here/lib/reviewer-settings.mjs" --image-env)
image_env=
model_told=
model_default=
while IFS=$'\t' read -r name value level; do
  case "$name" in
    REVIEW_MODEL)
      model_default=$value
      case "$level" in env|local|project) model_told=$value ;; esac ;;
    *) image_env="$image_env,$name=$value" ;;
  esac
done <<< "$image_settings"

# Found by name: a variable's index moves with the others.
job_env() {
  gcloud run jobs describe gemini-reviewer --project "$PROJECT" --region "$REGION" --format=json \
    | node -e 'let t="";process.stdin.on("data",(d)=>(t+=d)).on("end",()=>{const env=JSON.parse(t).spec?.template?.spec?.template?.spec?.containers?.[0]?.env??[];process.stdout.write(env.find((e)=>e.name===process.argv[1])?.value??"")})' "$1"
}
job_model() { job_env REVIEW_MODEL; }
# Empty only for a job not there yet; any other failed read stops the deploy, or a value switched by hand is lost.
job_env_before() {
  local err value
  err=$(mktemp)
  if value=$(job_env "$1" 2>"$err"); then
    rm -f "$err"
    printf '%s' "$value"
  elif grep -qE 'NOT_FOUND|Cannot find job' "$err"; then
    rm -f "$err"
  else
    cat "$err" >&2
    rm -f "$err"
    echo "deploy.sh: could not read gemini-reviewer's $1, so it cannot be kept: nothing was built or deployed. Fix the read, or $2." >&2
    return 1
  fi
}
job_model_before() { job_env_before REVIEW_MODEL 'name the model (REVIEW_MODEL=<model> deploy.sh gemini)'; }

# --set-env-vars REPLACES the job's environment, so the model is always named: the one this deploy is told (the
# environment, a local file, or the product file, the deployment's own choice, #2158), else the job's own (a switch made
# by hand stays), else the system default. Argon is off for its car cost.
if [ -n "$model_told" ]; then
  REVIEW_MODEL=$model_told
else
  REVIEW_MODEL=$(job_model_before)
  if [ -n "$REVIEW_MODEL" ]; then echo "deploy.sh: keeping the job's own REVIEW_MODEL, $REVIEW_MODEL (set REVIEW_MODEL to change it)"; fi
  REVIEW_MODEL=${REVIEW_MODEL:-$model_default}
fi
GEMINI_MODEL=${REVIEW_MODEL:-gemini-3.1-pro-preview}
# A model with no price records no cost, and one with no HIGH alias thinks at its own default, both in silence.
node --input-type=module -e '
  import fs from "node:fs";
  import { pathToFileURL } from "node:url";
  const [dir, model] = process.argv.slice(1);
  const { GEMINI_RATES } = await import(pathToFileURL(`${dir}/lib/gemini-rates.mjs`).href);
  const settings = JSON.parse(fs.readFileSync(`${dir}/gemini-settings.json`, "utf8"));
  const why = [];
  if (!Object.hasOwn(GEMINI_RATES.models, model)) why.push("no price in quality/rates/catalog.json");
  if (model !== "gemini-3.1-pro-preview" && settings.modelConfigs?.aliases?.[model]?.modelConfig?.generateContentConfig?.thinkingConfig?.thinkingLevel !== "HIGH") why.push("no HIGH thinking alias in gemini-settings.json");
  if (why.length) {
    console.error(`REVIEW_MODEL=${model}: ${why.join(" and ")}; nothing was built or deployed`);
    process.exit(1);
  }
' "$here" "$GEMINI_MODEL"
# The job's REPO is only a default: a named deployment keeps the job's, never moving the first deployment's reviews.
deployment=$(node "$here/../lib/files.mjs" --deployment)
if [ -n "$deployment" ]; then
  job_repo=$(job_env_before REPO 'deploy from the first deployment'"'"'s checkout, which sets its own')
  if [ -n "$job_repo" ]; then
    echo "deploy.sh: keeping the job's own REPO, $job_repo, as its default: $deployment names its own, $REPO, on each run (#1645)"
    REPO=$job_repo
  fi
fi
REPOSITORY=$(node "$config" runnerRepository)
REPO_PATH=$REGION-docker.pkg.dev/$PROJECT/$REPOSITORY/gemini-reviewer

# Empty where the tag names no image; any other failed read stops the deploy.
digest_of() {
  local err out
  err=$(mktemp)
  if out=$(gcloud artifacts docker images describe "$REPO_PATH:$1" --format='value(image_summary.digest)' 2>"$err"); then
    rm -f "$err"
    printf '%s' "$out"
  elif grep -qiE 'NOT_FOUND|not found' "$err"; then
    rm -f "$err"
  else
    cat "$err" >&2
    rm -f "$err"
    echo "deploy.sh: could not read $REPO_PATH:$1, so its image cannot be kept: fix the read and deploy again." >&2
    return 1
  fi
}

image=$REPO_PATH:$TAG
published=
if [ -n "$release" ]; then published=$(digest_of "$release"); fi
if [ -n "$published" ]; then
  echo "deploy.sh: $release is published as $published, its first image: deployed as it is, never rebuilt or moved"
  image=$REPO_PATH@$published
else
  # Built in Cloud Build only, as reviewer-builder: the default compute account holds no roles here.
  build_config=$(mktemp)
  trap 'rm -f "$build_config"' EXIT
  node "$config" --render "$rt/cloud-reviewer/cloudbuild.yaml" > "$build_config"
  # Read again at the upload, which takes the folder as it is by now: an edit, a commit or a lay since would go out as $TAG.
  if [ "$(read_inputs)" != "$inputs_read" ]; then
    echo "deploy.sh: the image's inputs changed since this deploy began: nothing was built or deployed" >&2
    exit 1
  fi
  gcloud builds submit "$rt" --project "$PROJECT" --region "$REGION" \
    --config "$build_config" \
    --gcs-source-staging-dir "gs://${PROJECT}_cloudbuild/source" \
    --substitutions "_IMAGE=$REPO_PATH:$TAG" --quiet
fi
if [ -n "$release" ] && [ -z "$published" ]; then
  built=$(digest_of "$TAG")
  if [ -z "$built" ]; then
    echo "deploy.sh: the build's image $REPO_PATH:$TAG is not in the registry, so $release is not published: nothing was deployed" >&2
    exit 1
  fi
  # Create, never update: a tag another deploy made first fails it, and that image stays the version's.
  gcloud artifacts tags create "$release" --project "$PROJECT" --location "$REGION" --repository "$REPOSITORY" \
    --package gemini-reviewer --version "$built" --quiet || true
  published=$(digest_of "$release")
  if [ -z "$published" ]; then
    echo "deploy.sh: $release could not be published on $built: nothing was deployed; deploy again" >&2
    exit 1
  fi
  if [ "$published" != "$built" ]; then echo "deploy.sh: $release was published meanwhile as $published, which stays its image; this build keeps $TAG alone"; fi
  image=$REPO_PATH@$published
fi

# 30 minutes hold the review's 26-minute budget, the clone and the comment. No retries: a second bill, and the gate
# already fails closed.
gcloud run jobs deploy gemini-reviewer \
  --project "$PROJECT" --region "$REGION" \
  --image "$image" \
  --labels "$labels" \
  --service-account "gemini-reviewer@$PROJECT.iam.gserviceaccount.com" \
  --cpu 2 --memory 2Gi --task-timeout 30m --max-retries 0 \
  --set-secrets GITHUB_TOKEN=github-reviewer-token:latest \
  --set-env-vars "REPO=$REPO,GOOGLE_CLOUD_PROJECT=$PROJECT,GOOGLE_CLOUD_LOCATION=global$image_env,REVIEW_MODEL=$GEMINI_MODEL" \
  --quiet
# Read back, not assumed: a job on another model looks exactly like one on this, in every comment and report.
on_job=$(job_model)
if [ "$on_job" != "$GEMINI_MODEL" ]; then
  echo "gemini-reviewer was deployed, but its REVIEW_MODEL reads '${on_job}', not '${GEMINI_MODEL}'" >&2
  exit 1
fi
echo "deployed gemini-reviewer at $image, reviewing on $on_job (read back from the job)"
