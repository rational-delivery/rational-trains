#!/usr/bin/env bash
# The Cloud Run Job's entrypoint: one review per execution. Input: BRIEF, base64 of { checkout, base, head, prLine?,
# focus?, paths?, pr?, car?, comment?, cloneUrl?, commentUrl? }; REPO (owner/name) and GITHUB_TOKEN. Output: one JSON line, a PR comment when asked.
# The token stays in /proc/1/environ, as in any container: the model never reads it because its tools are file reads
# confined to the clone (gemini-settings.json, the pinned CLI). No model with a shell runs in here.
set -euo pipefail

token="${GITHUB_TOKEN:?GITHUB_TOKEN is not set}"
export -n GITHUB_TOKEN
unset GITHUB_TOKEN

brief=$(printf '%s' "${BRIEF:?BRIEF is not set}" | base64 -d)
field() { node -e 'const b=JSON.parse(process.argv[1]);const v=b[process.argv[2]];process.stdout.write(v==null?"":Array.isArray(v)?JSON.stringify(v):String(v))' "$brief" "$1"; }

# Never a guess: a run with no owner/name REPO is refused before anything is cloned.
repo="${REPO:-}"
repo_shape='^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}$'
if ! [[ "$repo" =~ $repo_shape ]] || [[ "${repo#*/}" = . || "${repo#*/}" = .. ]]; then
  echo "entrypoint: the run names no repository to review (REPO is '${repo:0:80}', not owner/name): refused, nothing was cloned" >&2
  exit 1
fi

checkout=$(field checkout); base=$(field base); head=$(field head)
checkout=${checkout:-$head}
pr=$(field pr); comment=$(field comment)
# The image's copies of the system defaults (no loader in this shell); test/settings-readers-1442.test.mjs holds them.
model="${REVIEW_MODEL:-gemini-3.1-pro-preview}"
# quality/gemini-runs.mjs files each run under the repository this line names.
node -e 'console.log(JSON.stringify({kind:"gemini-review-start",label:process.env.REVIEW_LABEL||null,model:process.argv[4],repo:process.argv[5],checkout:process.argv[1],base:process.argv[2],head:process.argv[3]}))' "$checkout" "$base" "$head" "$model" "$repo"

# Where the token goes: the starter's addresses, held to a host this image knows (lib/job-addresses.mjs).
addresses=$(node "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/lib/job-addresses.mjs" "$repo" "$brief")
{ read -r clone_url; read -r comment_url || true; } <<< "$addresses"

work=$(mktemp -d)
# A full clone, never --filter=blob:none: a partial clone needs the token in .git/config, where the file tools read.
git clone --quiet "https://x-access-token:${token}@${clone_url#https://}" "$work/repo"
git -C "$work/repo" remote set-url origin "$clone_url"
git -C "$work/repo" -c advice.detachedHead=false checkout --quiet "$checkout"

args=(--repo "$work/repo" --base "$base" --head "$head" --out "$work/out" --model "$model")
[ -n "$(field prLine)" ] && args+=(--pr-line "$(field prLine)")
[ -n "$(field focus)" ] && args+=(--focus "$(field focus)")
# As JSON: a file name may hold a comma.
[ -n "$(field paths)" ] && args+=(--paths-json "$(field paths)")
[ -n "$(field car)" ] && args+=(--car "$(field car)")
# Inside the task's 30 minutes, with room for the clone and the comment: a task killed at its limit logs no result.
args+=(--timeout "${REVIEW_TIMEOUT_SECONDS:-1560}")
[ "$checkout" != "$head" ] && args+=(--allow-other-checkout)

started=$(date +%s)
( while sleep 60; do
    printf '{"kind":"gemini-review-heartbeat","label":%s,"elapsedSeconds":%d}\n' \
      "$(node -e 'process.stdout.write(JSON.stringify(process.env.REVIEW_LABEL||null))')" "$(( $(date +%s) - started ))"
  done ) &
heartbeat=$!
trap 'kill $heartbeat 2>/dev/null || true' EXIT

node /opt/reviewer/review.mjs "${args[@]}" | tee "$work/result.line"
kill "$heartbeat" 2>/dev/null || true

if [ "$comment" = "true" ] && [ -n "$pr" ]; then
  node --input-type=module -e '
    import fs from "node:fs";
    import { renderComment } from "/opt/reviewer/lib/comment.mjs";
    const r = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    process.stdout.write(JSON.stringify({ body: renderComment(r) }));
  ' "$work/out/result.json" > "$work/comment.json"
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST \
    -H "Authorization: Bearer ${token}" -H "Accept: application/vnd.github+json" \
    "$comment_url" --data-binary @"$work/comment.json")
  echo "{\"kind\":\"gemini-review-comment\",\"pr\":${pr},\"http\":${code}}"
  # A comment GitHub refused (403) fails the execution, never a green run that posted nothing.
  case "$code" in 2??) ;; *) exit 1 ;; esac
fi
