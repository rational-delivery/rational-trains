# Public paths: every path outside the system calls

> **Status:** built · **Issue:** #305

A path is public when something outside this repository's own code calls it: a person's command in a skill or a
template, a product's script, a unit installed on a machine, a container image, a product's own compiler. A
rename inside the repository moves its callers here with it; it cannot move those. Moving a file to `.ts` later
(Discussion #284, its Codex review, F2 and F3, [TypeScript for Rational Trains](typescript.md)) must break none of
them, so they are listed once, in `ci/public-paths.json`, and held by `ci/test/public-paths.test.mjs` (#305).

`node ci/public-paths.mjs` prints the manifest for a person: each path, its kinds and who calls it.
`--write` adds what discovery finds to `ci/public-paths.json`; `--check` prints each problem and exits 1;
`--previous --out <file>` writes the previous release's manifest, which `ci/cloud-test.sh` packs for the cloud run
([The policy from 0.8.0](#the-policy-from-080-a-public-path-stays-runnable-or-renames-read-both-1168)).

## The three kinds

- **A command behind a shim.** `isMain()` (`lib/main.mjs`) compares the executed path with the
  module's own, so a `.mjs` file that only imports a renamed implementation runs nothing, and exits 0.
- **A standalone unit.** The watchdog runs as an installed copy of `train/machine.mjs`'s `WATCHDOG_FILES`
  (`watchdog.sh`, `watchdog.mjs`, `notify.sh`) and imports nothing from the repository; the dispatcher's crontab
  line and LaunchAgent name `train/dispatch.sh` in the dispatcher's worktree; the reviewer image copies selected
  files only, and its `entrypoint.sh` runs `review.mjs` and imports `lib/comment.mjs`.
- **A module a product compiles.** The first product's type check takes `ci/flag-context.mjs` in through its flag tests, and
  `lib/system-root.mjs` with it, whose own imports, `lib/pin.mjs` and `lib/release.mjs` (#2747), it takes in too.

A product holds these paths in `rational-trains/`, committed as a copy or [laid](../glossary.md#lay) as its [pin](../glossary.md#pin) says. How each
caller finds the folder laid is [one table](binary-install.md#who-calls-the-folder-from-outside-2759).

## Where the manifest comes from

Discovery reads, and never guesses from a mention:

- every `bin` of `package.json` and of a top folder's own (`ci/package.json`);
- every command the texts name: `README.md`, `skills/`, `.claude/skills/`, `.github/ISSUE_TEMPLATE/`, `instructions/`, `docs/`,
  `settings.defaults.conf`, `cloud-reviewer/entrypoint.sh` (its `/opt/reviewer/` is `cloud-reviewer/`) and the
  Cloud Build files (`cloudbuild*.yaml`, `*-build.json`). A command is a `.mjs` file after `node` and its flags,
  any `.sh` file, or an executable file with no extension, under one of the system's folders, with or without
  `rational-trains/` or a `<placeholder>/` before it; a path under a `test/` or `fixtures/` folder is not one;
- the same in the files a product's callers are looked for in, one list in `ci/pin-callers.mjs` (#2759): the CI files, the
  Dockerfiles and the `scripts` of a `package.json`.

`TYPED` in `ci/public-paths.mjs` names, each with its caller, what no text shows:

- `lib/pin-line.mjs`, of the kind `ci` (#2759): a product's CI runs no file by that path, it holds the lay step the file writes,
  word for word, and `ci/pin-callers.mjs` looks for exactly that text;
- the product-compiled modules, `ci/flag-context.mjs`, `lib/system-root.mjs` and `lib/pin.mjs`;
- the four path-built spawn targets: `lib/files.mjs` and `lib/settings.mjs` (spawned by `train/watchdog.mjs`'s
  `deploymentOf` and `notifyCommand`, and `notify.sh`: a missing file silently costs the watchdog its push channel),
  `lib/config.mjs` and `lib/product.mjs` (spawned by `ci/flag-context.mjs`);
- the launcher's side (#2670): `bin/rt`, which a person and every host call as `~/.local/bin/rt`, and the two files an
  installed launcher of any release starts by path, `bin/install.sh` and `train/rt.mjs`;
- `bin/rt-node` (#2671), which the plugin's `.mcp.json` and the session hook's installed lines start, and which the
  watchdog's installed copy holds as `rt-node.sh`;
- the units: `WATCHDOG_FILES`, `train/dispatch.sh`, and the image's `entrypoint.sh`, `review.mjs` and
  `lib/comment.mjs`.

## The baseline only grows

`ci/public-paths.json` is the manifest as of the last release, committed: each path with its kinds (`bin`,
`ci`, `command`, `product`, `spawn`, `unit`, `watchdog`, `image`). `--write` adds the paths and the kinds discovery
finds and drops none. The rules below read a path's kinds from discovery and from the baseline together, so a
path kept only in the baseline is held to the rules of the kinds it was recorded with (#383): an entry point
whose code and every in-repository caller moved, left behind as an `export * from` facade, still fails as one
that runs nothing, because a product's script may still run it. A list without kinds (the format before #383)
fails on each path until `--write` records them. Renaming an entry point together with every caller inside this repository must not pass: a
product's scripts and skills, and watchdog copies already installed, still name the old path, so the old path in
the baseline fails the test until it is restored. Before 0.8.0 a path leaves the baseline only by a hand edit, and
the car's changelog fragment says `**Change:** breaking`; from 0.8.0 on, only as a rename read-both (below).

## The policy from 0.8.0: a public path stays runnable or renames read-both (#1168)

Epic #550's step 2, #842's N5: `ci/public-paths.json` is the promise, and P4 (#842) allows breaking changes only
before 0.8.0. **From 0.8.0 on, a path of the manifest stays runnable, or is renamed only through a read-both
transition**: the old path stays as a shim (the shim rule below) for at least one minor release, and a changelog
fragment names the new path. A `**Change:** breaking` fragment no longer lets a path leave.

A rename is an entry under `"renamed"`, written by hand beside `"paths"`, in place of the old path's line:

```json
"renamed": {
  "train/old.mjs": { "kinds": ["command"], "to": "train/new.mjs", "since": "0.8.1", "until": "0.9.0" }
}
```

- **`kinds`** are the old path's recorded kinds, all of them: the shim is held to the rules of each one (rule 2 for a
  command, rule 3 for a watchdog file, rule 5 for a product-compiled module).
- **`to`** is a path of `"paths"`; **`since`** is the release the rename ships in (the train's version);
  **`until`** is the earliest release that may delete the shim, at least the next minor after `since`
  (`0.8.x` keeps it in every `0.8` release; `0.9.0` may delete it). `--write` keeps the entries and never puts a renamed
  path back into `"paths"`.

**What it is checked against.** The check reads the version from `VERSION`; before 0.8.0 nothing above applies.
From 0.8.0 it compares the tree with **the previous release's manifest**: `ci/public-paths.json` and `VERSION` at the
merge base of `HEAD` and `origin/main`, which no car's commit can change. The cloud build has no `.git`, so
`ci/cloud-test.sh` writes it (`--previous`) into the upload as `ci/public-paths-previous.json`, as it does the flag
context, and only where the system has its `ci/test/` folder: a release carries none, so a product's run writes no
such file and says nothing of it (#2827); a checkout reads it from git. A previous manifest that is missing or unreadable fails the check. It fails,
naming the path, when:

1. a path the previous release listed is in neither `"paths"` nor `"renamed"`, or lost a recorded kind;
2. a rename the previous release carried is gone, or weaker (another `to`, `since`, an earlier `until`, a lost kind),
   before its `until`: an entry removed in 0.8.1 whose shim is deleted in 0.8.2 fails;
3. a new rename's `since` is not the release it ships in (in a car's run, `VERSION` still reads the previous release:
   any later one), its `until` is before the next minor, its `to` is not in `"paths"`, or no fragment in
   `changelog.d/` (or `CHANGELOG.md`) names its `to`;
4. a renamed path's shim does not exist, or breaks a rule of one of its kinds.

A car's run sees the version its train started from, so a shim whose `until` is the train's own release is deleted
by the train after it.

## The rules the test holds

It fails, naming the path and its caller, when:

1. an entry point a caller names does not exist;
2. an entry point runs nothing: its top level only imports, exports and declares (a shim that only re-exports);
3. a watchdog file imports anything but a `node:` builtin;
4. discovery finds a path `ci/public-paths.json` lacks ("run --write"), or the baseline holds a path that no longer
   exists, one with no kind, or one with a kind that is none of the eight (a misspelt one, named with its path;
   never carried as a recorded kind, #378);
5. a file in a product-compiled module's static import closure is not `.mjs`, carries `// @ts-check`, or imports
   anything but a `node:` builtin or another relative `.mjs` (an unchanged `.mjs` facade over a `.ts` fails here),
   and so does a product-compiled module renamed away from `.mjs`.

**The shim rule.** An entry point that moves keeps its path as a shim that imports the implementation's exported
`main(argv)`, calls it with `process.argv.slice(2)` and sets `process.exitCode` from what it returns, and keeps
the old module's exports (`export * from` the implementation), so an importer sees no change either.

**The watchdog stays self-contained `.mjs`.** Its installed copy has no repository beside it: what it needs is
copied into it, as `DEPLOYMENT_NAME` and `stateDir` are.

**The reviewer image's closure** stays where it is checked: `cloud-reviewer/test/gemini-direct-1023.test.mjs`
walks the static imports of `review.mjs` and of `lib/comment.mjs`, which `entrypoint.sh` loads itself, and holds
that the Dockerfile copies each one. A dynamic import is a guarded absence (`lib/pr-checkout.mjs`), and a file a
directory `COPY` brings in is not a root. The manifest does not parse the Dockerfile.
