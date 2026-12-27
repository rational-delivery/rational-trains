#!/usr/bin/env bash
# The close-out's coverage build (#1188): a fresh detached worktree at <ref>, its own cloud-test.sh --coverage, then that worktree removed.
#   rational-trains/ci/coverage-worktree.sh <ref>   (train/<version> before the release, origin/main after it; a train's exits as its 0b)
# It never checks out, creates or resets a branch: a branch another worktree holds would move under it.
set -euo pipefail
[ $# = 1 ] && [ -n "$1" ] || { echo "usage: rational-trains/ci/coverage-worktree.sh <ref>" >&2; exit 64; }
ref=$1
rt=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
root=$(git -C "$rt" rev-parse --show-toplevel)
rel=${rt#"$(cd "$root" && pwd -P)"}; rel=${rel#/}; rel=${rel:-.}
if git -C "$root" remote get-url origin > /dev/null 2>&1; then git -C "$root" fetch -q origin; fi
commit=$(git -C "$root" rev-parse -q --verify "refs/remotes/origin/$ref^{commit}" || git -C "$root" rev-parse -q --verify "$ref^{commit}") ||
  { echo "!! $ref names no commit here (nor origin/$ref)" >&2; exit 2; }
wt=$(mktemp -d)
trap 'cd "$root"; git -C "$root" worktree remove --force "$wt" > /dev/null 2>&1 || true; rm -rf "$wt"' EXIT
git -C "$root" worktree add -q --detach "$wt" "$commit"
node "$rt/lib/lay.mjs" --root "$wt"
echo "== coverage of $ref at ${commit:0:12}, in a detached worktree $wt"
cd "$wt"
# On this machine the run needs the worktree's own install; the cloud runner installs from the lockfile itself.
if [ "$(node "$rel/lib/config.mjs" cloud)" = off ]; then
  install=$(node "$rel/lib/product.mjs" --fact installCommand)
  if [ -z "$install" ]; then
    if [ -f pnpm-lock.yaml ]; then install='pnpm install --frozen-lockfile'; elif [ -f package-lock.json ]; then install='npm ci'; fi
  fi
  if [ -n "$install" ] && [ "$install" != none ]; then sh -c "$install"; fi
fi
# A train ref's run is recorded as the train's, against the main it releases into, though its worktree is detached (#1217).
train=
if [[ $ref =~ ^(origin/)?(train/[0-9]+(\.[0-9]+)*)$ ]]; then train=${BASH_REMATCH[2]}; export RT_RUN_BRANCH=$train RT_FLAG_BASE=origin/main; fi
status=0
"$rel/ci/cloud-test.sh" --coverage || status=$?
# A train's 0b is crapper's reading of this build, as the release reads it, wherever crapper is enforced (#1430); 3: not enforced.
if [ -n "$train" ]; then
  crap=0
  node "$rel/train/queue-crap.mjs" --check --branch "$train" --commit "$commit" || crap=$?
  if [ "$crap" != 3 ]; then echo "== the coverage build exited $status; crapper's reading decides 0b"; status=$crap; fi
fi
exit "$status"
