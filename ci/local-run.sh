#!/usr/bin/env bash
# The Cloud Build step on this machine: the packed source over a workspace of the checkout's own node_modules.
#   rational-trains/ci/local-run.sh --source <source.tgz> --reports <dir> --run <run> --checkout <worktree>
# The run's names (RUN_*, VITEST_COVERAGE, RT_*) come from the environment, as cloudbuild-tests.yaml's env: gives them.
set -uo pipefail

usage() { echo "usage: local-run.sh --source <source.tgz> --reports <dir> --run <run> --checkout <worktree>" >&2; exit 64; }
tgz= reports= run= checkout=
while [ $# -ge 2 ]; do
  case "$1" in
    --source) tgz=$2 ;;
    --reports) reports=$2 ;;
    --run) run=$2 ;;
    --checkout) checkout=$2 ;;
    *) usage ;;
  esac
  shift 2
done
{ [ $# = 0 ] && [ -f "$tgz" ] && [ -n "$reports" ] && [ -n "$run" ] && [ -d "$checkout" ]; } || usage
here=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
checkout=$(cd "$checkout" && pwd -P)
case "$here/" in "$checkout"/*) ;; *) echo "!! local-run.sh is not $checkout's own: run the checkout's copy" >&2; exit 64 ;; esac
rt=${here#"$checkout"}; rt=${rt#/}; rt=${rt:-.}
mkdir -p "$reports"
reports=$(cd "$reports" && pwd -P)

# The test executor (#2221, #2168): its local or image adapter hands its choice in, the image by the first engine that
# answers or this machine's tools; run alone, the same choice is made here, a refusal its exit 64. The run's report names
# where it ran. RUN_IMAGE, an immutable reference, runs as given; with none the image is prepared and run by its id.
if [ -z "${RUN_RUNNER:-}" ]; then
  choice=$(node "$here/lib/test-executor/select.mjs" --choose --here) || exit $?
  IFS='|' read -r RUN_RUNNER RUN_ENGINE RUN_RUNNER_LOCATION RUN_FELL_BACK_FROM RUN_FALLBACK_REASON <<< "$choice"
fi
export RUN_RUNNER RUN_ENGINE="${RUN_ENGINE:-}" RUN_RUNNER_LOCATION="${RUN_RUNNER_LOCATION:-}" RUN_FELL_BACK_FROM="${RUN_FELL_BACK_FROM:-}" RUN_FALLBACK_REASON="${RUN_FALLBACK_REASON:-}"
engine=
[ "$RUN_RUNNER" = image ] && engine=$RUN_ENGINE
name=rt-local-run-$(printf '%s' "$run" | tr -c 'A-Za-z0-9_.-' '-')

state=$(lib=$here/lib/files.mjs node --input-type=module -e 'console.log((await import(process.env.lib)).stateRoot())') || exit 1
slot=$state/test-slot
scratch=
held=0
release() {
  if [ "$held" = 1 ] && [ "$(cat "$slot/holder" 2>/dev/null)" = "$$ $run" ]; then rm -rf "$slot"; fi
  if [ -n "$scratch" ]; then rm -rf "$scratch"; fi
}
child=
stop() {
  if [ -n "$child" ]; then kill -"$1" "$child" 2> /dev/null; wait "$child"; fi
  if [ -n "$engine" ]; then "$engine" rm -f "$name" > /dev/null 2>&1; fi
  exit "$2"
}
trap release EXIT
trap 'stop HUP 129' HUP
trap 'stop INT 130' INT
trap 'stop TERM 143' TERM

# One run at a time on the machine: a mkdir is atomic on Linux and macOS alike, and needs no flock.
mkdir -p "$state"
said=0 empty=0
until mkdir "$slot" 2> /dev/null; do
  [ -d "$slot" ] || { echo "!! the test slot $slot cannot be made" >&2; exit 1; }
  holder=$(cat "$slot/holder" 2> /dev/null)
  pid=${holder%% *}
  if [ -z "$holder" ]; then empty=$((empty + 1)); else empty=0; fi
  if { [ -n "$holder" ] && ! kill -0 "$pid" 2> /dev/null; } || [ "$empty" -ge 3 ]; then
    if mkdir "$slot.take" 2> /dev/null; then
      if [ "$(cat "$slot/holder" 2> /dev/null)" = "$holder" ]; then rm -rf "$slot"; fi
      rmdir "$slot.take"
      continue
    fi
    if [ -n "$(find "$slot.take" -maxdepth 0 -mmin +1 2> /dev/null)" ]; then rmdir "$slot.take"; fi
  fi
  now=$(date +%s)
  if [ $((now - said)) -ge 60 ]; then
    echo "== waiting for the test slot: ${holder#* } (pid $pid) holds it"
    said=$now
  fi
  sleep 2
done
echo "$$ $run" > "$slot/holder"
held=1

scratch=$(mktemp -d "${TMPDIR:-/tmp}/rt-local-run.XXXXXX") || exit 1
src=$scratch/src
ws=$scratch/app
mkdir -p "$src" "$ws"
tar -xzf "$tgz" -C "$src" || exit 1
# The prepare seam (#456): run-tests.sh runs the command in the scratch tree, never in an image; node_modules are linked
# only by a lockfile's.
prepare=$(cd "$checkout" && node "$here/lib/product.mjs" --fact prepareCommand) || exit 1
prepare_outputs=$(cd "$checkout" && node "$here/lib/product.mjs" --fact prepareOutputs) || exit 1
[ "$prepare" = none ] && prepare=
[ "$prepare_outputs" = none ] && prepare_outputs=
# The image profile's install (#457): where no image holds it, run-tests.sh makes it in the scratch tree.
install=$(cd "$checkout" && node "$here/lib/product.mjs" --fact installCommand) || exit 1
if [ "$install" = none ] || [ -n "$engine" ]; then install=; fi
# The checkout's node_modules go with a lockfile of the product adapter's (#1935): no adapter, nothing JavaScript linked.
adapter_locks=$(cd "$checkout" && RT_PRODUCT_ADAPTER=${RUN_PRODUCT_ADAPTER:-} node "$here/lib/seams/product-adapter.mjs" --held) || exit 1
if [ -z "$engine" ] && [ -z "$install" ] && [ -n "$adapter_locks" ]; then
  (cd "$src" && find . -type d) | while IFS= read -r d; do
    if [ -d "$checkout/$d/node_modules" ]; then mkdir -p "$ws/$d" && ln -s "$checkout/$d/node_modules" "$ws/$d/node_modules"; fi
  done
fi

app=$(cd "$checkout" && node "$here/lib/product.mjs" appDir) || exit 1
if [ "$(cd "$checkout" && node "$here/lib/product.mjs" --app-env-secret)" != none ]; then
  envfile=$checkout/$app/.env
  [ -f "$envfile" ] || envfile="$(git -C "$checkout" rev-parse --path-format=absolute --git-common-dir 2> /dev/null)/../$app/.env"
  if [ -f "$envfile" ]; then mkdir -p "$ws/$app" && cp "$envfile" "$ws/$app/.env"; fi
fi

workers=$(lib=$here/lib/settings.mjs node --input-type=module -e '
  const s = (await import(process.env.lib)).loadSettings();
  const level = s.sourceOf("vitestWorkers")?.level;
  console.log(level && level !== "system" ? s.get("vitestWorkers") : Math.max(2, Math.floor((await import("node:os")).availableParallelism() / 2)));
') || exit 1

# A trap runs only once a foreground child returns: the run goes in the background, in its own group under
# timeout.mjs (no limit), which passes a signal on to all of it.
# The unpacked tree is its own product, as in Cloud Build: an outer RT_PRODUCT_ROOT (update.mjs's) names the checkout, rt#502.
unset RT_PRODUCT_ROOT
image=
[ -n "$engine" ] && image=${RUN_IMAGE:-}
# A product's own Dockerfile (RT_RUNNER_DOCKERFILE) promises amd64 alone, as ci/runner-build.sh builds it (#2231).
platform=
if [ -n "$engine" ]; then
  own=$(cd "$checkout" && node "$here/lib/product.mjs" --fact runnerDockerfile) || exit 1
  if [ -n "$own" ] && [ "$own" != none ]; then platform=linux/amd64; fi
fi
if [ -n "$engine" ] && [ -z "$image" ]; then
  # The tag and build context as the cloud's (ensure_runner), built for this machine's own architecture (#746, #2231).
  tag=$(cd "$checkout" && RT_PRODUCT_ADAPTER=${RUN_PRODUCT_ADAPTER:-} node "$here/ci/runner-tag.mjs" --stage "$scratch/runner/manifests" --dockerfile "$scratch/runner/Dockerfile") || exit 1
  image=$("$engine" image inspect --format '{{.Id}}' "rt-app-test-runner:$tag" 2> /dev/null)
  if [ -z "$image" ]; then
    echo "== building the test runner $tag here with $engine (a few minutes, once)"
    "$engine" build -q ${platform:+--platform "$platform"} -t "rt-app-test-runner:$tag" "$scratch/runner" > /dev/null &
    child=$!
    wait "$child" || { echo "!! the test runner image could not be built" >&2; exit 1; }
    child=
    image=$("$engine" image inspect --format '{{.Id}}' "rt-app-test-runner:$tag" 2> /dev/null)
    [ -n "$image" ] || { echo "!! the test runner image rt-app-test-runner:$tag was built, and $engine names no id for it" >&2; exit 1; }
  fi
fi
if [ -n "$engine" ]; then
  # A workspace the caller's uid writes, its node_modules the image's; HOME holds the state root and the machine's
  # settings, read-only: the journal is written on the host once the run ends, never through a mount (rt#823 L9, L10).
  home=$scratch/home
  mkdir -p "$home/.rational-trains"
  mounts=(-v "$scratch:$scratch" -v "$reports:$reports" -v "$state:$home/.rational-trains:ro")
  machine=$(lib=$here/lib/settings.mjs node --input-type=module -e 'const s = await import(process.env.lib); console.log(s.MACHINE_DIR, s.OLD_MACHINE_NAMES.dir)') || exit 1
  for d in $machine; do
    if [ -d "$HOME/.config/$d" ]; then mkdir -p "$home/.config/$d" && mounts+=(-v "$HOME/.config/$d:$home/.config/$d:ro"); fi
  done
  case ${RUN_INBOX:-} in folder:?*) mkdir -p "${RUN_INBOX#folder:}" && mounts+=(-v "${RUN_INBOX#folder:}:${RUN_INBOX#folder:}") ;; esac
  [ "$engine" = podman ] && mounts+=(--userns=keep-id)
  names=(-e "HOME=$home" -e "RUN_DIR=$run" -e "REPORTS_BUCKET=folder:$reports" -e "VITEST_WORKERS=$workers" -e RUN_APP_ENV_SECRET=none -e RUN_JOURNAL=host -e RUN_PREPARE_COMMAND= -e RUN_PREPARE_OUTPUTS=)
  for n in $(compgen -e); do
    case $n in RUN_DIR | VITEST_WORKERS | RUN_APP_ENV_SECRET | RUN_JOURNAL | RUN_PREPARE_COMMAND | RUN_PREPARE_OUTPUTS | RUN_INSTALL_HERE) ;; RT_* | RUN_* | VITEST_*) names+=(-e "$n") ;; esac
  done
  # An image profile's own install (#457), a .venv say, is linked where neither the tree nor node_modules' links put one.
  link='node "$2/$3/ci/link-modules.mjs" /app "$1"
for f in /app/.[!.]* /app/*; do [ -e "$f" ] && [ ! -e "$1/${f#/app/}" ] && [ ! -e "$2/${f#/app/}" ] && ln -s "$f" "$1/"; done
cd "$2" && exec nice -n 10 bash "$3/ci/run-tests.sh" --workspace "$1"'
fi
cd "$src" || exit 1
if [ -n "$engine" ]; then
  node "$here/lib/timeout.mjs" 0 "$engine" run --rm --init ${platform:+--platform "$platform"} --name "$name" --user "$(id -u):$(id -g)" \
    "${mounts[@]}" "${names[@]}" -w "$src" "$image" bash -c "$link" link "$ws" "$src" "$rt" &
else
  RUN_DIR=$run REPORTS_BUCKET=folder:$reports VITEST_WORKERS=$workers RUN_APP_ENV_SECRET=none RUN_JOURNAL=host RUN_PREPARE_COMMAND=$prepare RUN_PREPARE_OUTPUTS=$prepare_outputs RUN_INSTALL_HERE=$install \
    node "$here/lib/timeout.mjs" 0 nice -n 10 bash "$rt/ci/run-tests.sh" --workspace "$ws" &
fi
child=$!
wait "$child"
status=$?
child=
# #1474: written once, on the host, for either runner; a none from this run's environment alone is left out.
# The checkout's recorder, which reads its rational-trains.env: the unpacked copy has no .git to find it by (#1553).
if [ -d "$src/report" ] && [ -f "$here/quality/write-test-run.mjs" ]; then
  journal=(node)
  if [ -n "${RUN_JOURNAL_PROJECT:-}" ]; then
    journal=(env "RT_GCP_PROJECT=$RUN_JOURNAL_PROJECT" node)
  elif [ "$(env -u RT_GCP_PROJECT node "$here/lib/config.mjs" cloud)" = on ]; then
    journal=(env -u RT_GCP_PROJECT node)
  fi
  uploaded=0
  [ -f "$reports/$run/report.html" ] && uploaded=1
  # The workspace as run-tests.sh's `pwd -P` saw it: resolved on the host (macOS's /var is /private/var), as mounted in an image.
  workspace=$ws
  [ -z "$engine" ] && workspace=$(cd "$ws" && pwd -P)
  RUN_DIR=$run RUN_WORKSPACE=$workspace REPORTS_BUCKET=folder:$reports "${journal[@]}" "$here/quality/write-test-run.mjs" --report "$src/report" --run "$run" --uploaded "$uploaded" --inbox "${RUN_INBOX:-}" || true
fi
cd /

# As the bucket's ci/reports-lifecycle.json: a run is kept 30 days, evidence/ for good.
find "$reports" -mindepth 1 -maxdepth 1 -type d ! -name evidence -mtime +29 -exec rm -rf {} +
exit "$status"
