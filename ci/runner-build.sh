#!/usr/bin/env bash
# ci/runner-build.sh <image>:<tag> <context>: the runner image for linux/amd64 and linux/arm64 (#2231), pushed by digest,
# the probe run on each platform as any user with no network (#2219), and only then tagged: a failure tags nothing.
# Cloud Build runs it in the staged context, after registering QEMU (cloudbuild-runner.yaml); ensure_runner runs it here
# for RT_RUNNER_REGISTRY, where the engine must already run arm64 (Docker Desktop does), a machine-wide change it never makes.
set -euo pipefail
[ $# = 2 ] || { echo "usage: runner-build.sh <image>:<tag> <context>" >&2; exit 64; }
image=$1 context=$2
repo=${image%:*}
# A product's own Dockerfile (RT_RUNNER_DOCKERFILE) promises amd64 alone.
platforms=linux/amd64
[ "$(cat "$context/probe/profile")" = factory ] && platforms=linux/amd64,linux/arm64
builder=rt-runner-$$
meta=$(mktemp)
trap 'docker buildx rm "$builder" > /dev/null 2>&1 || true; rm -f "$meta"' EXIT
docker buildx create --name "$builder" --driver docker-container --driver-opt image=moby/buildkit:v0.25.2@sha256:0f63d66f8d2de0bd16438284831a3e9ee6ca7cd57b6eb3ed6e38a7a456590fa7 > /dev/null
docker buildx build --builder "$builder" --platform "$platforms" -f "$context/Dockerfile" --metadata-file "$meta" \
  --output "type=image,name=$repo,push-by-digest=true,push=true" "$context"
digest=$(grep -o '"containerimage.digest": *"sha256:[0-9a-f]\{64\}"' "$meta" | grep -o 'sha256:[0-9a-f]\{64\}') ||
  { echo "!! buildx pushed $repo and named no digest: $image is not tagged" >&2; exit 1; }
for platform in ${platforms//,/ }; do
  # Pulled first and created by its id: docker 20.10 neither pulls a digest in create nor moves a digest's name to another
  # platform's image ("Cannot overwrite digest"), so the name the last platform left is removed first.
  docker image rm "$repo@$digest" > /dev/null 2>&1 || true
  docker pull -q --platform "$platform" "$repo@$digest" > /dev/null
  local_id=$(docker image inspect --format '{{.Id}}' "$repo@$digest")
  id=$(docker create --platform "$platform" --network none --user 12345:12345 --entrypoint node "$local_id" /probe/ci/runner-hermetic.mjs --check /probe)
  docker cp "$context/probe" "$id:/probe"
  if ! docker start -a "$id"; then
    docker rm "$id" > /dev/null
    echo "!! the runner image fails its probe on $platform: $image is not tagged" >&2
    exit 1
  fi
  docker rm "$id" > /dev/null
done
docker buildx imagetools create --builder "$builder" -t "$image" "$repo@$digest"
