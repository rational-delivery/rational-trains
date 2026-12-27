#!/usr/bin/env bash
# What cloud-test.sh and cloud-sweep.sh share, sourced from the repo root with PROJECT, REGION, STAGING and RUNNER set.

# Every gcloud of the scripts that source this runs as RT_GCP_ACCOUNT, never by gcloud's configuration (#523).
rt_gcp_account=$(node "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../lib/gcloud.mjs" --account) || exit 1
[ -z "$rt_gcp_account" ] || export CLOUDSDK_CORE_ACCOUNT=$rt_gcp_account

# pack_source <tmp dir> [<extra dir>]: writes <tmp dir>/source.tgz, with <extra dir>'s files at their relative paths:
# what the run needs that git does not carry (gitignored, so a stale local copy never goes up). A pinned product's release goes in
# before them, unscanned: its bytes are the published manifest's, held to the pin (#2753).
pack_source() {
  local tmp=$1 extra=${2:-}
  : > "$tmp/release"
  if [ -e rational-trains.pin ]; then node "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/pack-release.mjs" --root "$PWD" --list "$tmp/release" || return $?; fi
  # The upload by git's own rules (tracked, and untracked not ignored). Before anything goes up: an untracked env-, key- or
  # credentials-shaped file is left out, and every file is scanned for scrub.mjs's secret shapes, which stop the upload.
  local scrub
  scrub="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../cloud-reviewer/lib/scrub.mjs"
  git ls-files -z --cached --exclude-standard > "$tmp/tracked"
  git ls-files -z --others --exclude-standard > "$tmp/untracked"
  : > "$tmp/extra.list"
  if [ -n "$extra" ]; then (cd "$extra" && find . -type f -print0) > "$tmp/extra.list"; fi
  node --input-type=module -e '
    import fs from "node:fs";
    import path from "node:path";
    import { pathToFileURL } from "node:url";
    const [tracked, untracked, out, extraList, extraDir, scrubFile] = process.argv.slice(1);
    const { holdsSecret, secretNamed } = await import(pathToFileURL(scrubFile).href);
    const list = (f) => fs.readFileSync(f, "utf8").split("\0").filter(Boolean);
    // Tracked files are never left out by name: scripts/token.mjs is code a test
    // may import. They are scanned like the rest.
    const keep = list(tracked).filter((f) => fs.existsSync(f));
    const blocked = [];
    // The staged commits file is read line by line, as JSON escapes a quote before a value; named by its places, never by text (#2178).
    const places = (f) => {
      try {
        return JSON.parse(fs.readFileSync(f, "utf8")).commits.flatMap((c) => c.files.flatMap((x) => x.lines.filter(([, t]) => holdsSecret(t)).map(([n]) => `${c.sha.slice(0, 8)}:${x.path}:${n}`)));
      } catch {
        return [];
      }
    };
    const scan = (f) => {
      const st = fs.statSync(f);
      if (!st.isFile()) return;
      if (st.size > 1e8) return blocked.push(`${f} (over 100 MB, too big to check)`);
      const text = fs.readFileSync(f, "latin1");
      const at = path.basename(f) === "gitleaks-commits.json" ? places(f) : [];
      if (at.length) blocked.push(`${f} (${at.join(", ")}: a real secret is rotated; a made-up fixture needs its approval, APPROVED_FIXTURES in ci/static/gitleaks.mjs)`);
      else if (holdsSecret(text)) blocked.push(f);
    };
    for (const f of keep) scan(f);
    for (const f of list(untracked)) {
      if (!fs.existsSync(f) || secretNamed(f)) continue;
      // Read in full: a token at the end of a big log is still a token.
      const before = blocked.length;
      scan(f);
      if (blocked.length === before) keep.push(f);
    }
    // The extra files are written by this run, so never left out by name.
    const extras = list(extraList).map((f) => f.replace(/^\.\//, ""));
    for (const f of extras) scan(path.join(extraDir, f));
    fs.writeFileSync(extraList, extras.join("\0"));
    if (blocked.length) {
      console.error("refusing to upload: these files look like they hold a secret:\n  " + blocked.join("\n  ") + "\nMove them out of the worktree, or add them to .gitignore.");
      process.exit(3);
    }
    fs.writeFileSync(out, keep.join("\0"));
  ' "$tmp/tracked" "$tmp/untracked" "$tmp/upload" "$tmp/extra.list" "$extra" "$scrub" || return $?
  # BSD tar takes one -T per call, and adds ._ files unless COPYFILE_DISABLE is set: rt#190
  COPYFILE_DISABLE=1 tar --null -cf "$tmp/source.tar" -T "$tmp/upload" || return $?
  if [ -s "$tmp/release" ]; then COPYFILE_DISABLE=1 tar --null -rf "$tmp/source.tar" -T "$tmp/release" || return $?; fi
  if [ -s "$tmp/extra.list" ]; then COPYFILE_DISABLE=1 tar --null -rf "$tmp/source.tar" -C "$extra" -T "$tmp/extra.list" || return $?; fi
  gzip -n -c "$tmp/source.tar" > "$tmp/source.tgz" && rm -f "$tmp/source.tar"
}

# ensure_runner <tmp dir>: prints the runner image as <image>:<tag>@sha256:<digest> (#1502), building it first when it is missing:
# RUNNER's by Cloud Build, or RT_RUNNER_REGISTRY's here, by this machine's docker and its registry login (#2231).
ensure_runner() {
  local tmp=$1 tag image stage ci digest registry
  # Called as $(ensure_runner …), where set -e does not reach: every step that can fail returns 1 itself.
  ci=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd) || return 1
  tag=$(node "$ci/runner-tag.mjs") || return 1
  [ -n "$tag" ] || return 1
  registry=$(node "$ci/../lib/settings.mjs" runnerRegistry) || return 1
  [ "$registry" != none ] || registry=
  if [ -n "$registry" ] && ! command -v oras > /dev/null; then
    echo "!! RT_RUNNER_REGISTRY ($registry) is read with oras, and this machine has none on its PATH: install the oras ci/image-pins.mjs pins" >&2
    return 1
  fi
  image=${registry:-$RUNNER}:$tag
  if ! runner_digest "$image" "$registry" > /dev/null 2>&1; then
    echo "== the dependencies changed: building the test runner $tag first (a few minutes, once)" >&2
    stage=$tmp/runner
    # The Dockerfile as the tag hashed it: today's, its install line with RT_INSTALL_FILTERS written in, or a declared image's (#457).
    node "$ci/runner-tag.mjs" --stage "$stage/manifests" --dockerfile "$stage/Dockerfile" >/dev/null || return 1
    # The probe and the readers' source beside the image's inputs, never in them or its tag: the build runs them after (#2219).
    node "$ci/runner-hermetic.mjs" --stage "$stage/probe" || return 1
    cp "$ci/runner-build.sh" "$stage/runner-build.sh" || return 1
    if [ -n "$registry" ]; then
      bash "$stage/runner-build.sh" "$image" "$stage" >&2 || return 1
    else
      # The config with this deployment's names in it, beside the stage, not in it.
      node "$ci/../lib/config.mjs" --render "$ci/cloudbuild-runner.yaml" > "$tmp/cloudbuild-runner.yaml" || return 1
      gcloud beta builds submit "$stage" --project "$PROJECT" --region "$REGION" \
        --config "$tmp/cloudbuild-runner.yaml" --substitutions "_IMAGE=$image" \
        --gcs-source-staging-dir "$STAGING" --quiet >&2 || return 1
    fi
  fi
  digest=$(runner_digest "$image" "$registry") || return 1
  node "$ci/image-pins.mjs" --check "$image@$digest" || return 1
  printf '%s\n' "$image@$digest"
}

# runner_digest <image> <registry>: the digest the image's tag names, in RT_RUNNER_REGISTRY by oras, else in Artifact Registry.
runner_digest() {
  if [ -n "$2" ]; then oras resolve "$1"; else gcloud artifacts docker images describe "$1" --project "$PROJECT" --format 'value(image_summary.digest)'; fi
}
