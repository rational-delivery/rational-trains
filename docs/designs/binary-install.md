# Install and update from the release: the `rt` launcher

> **Status:** approved · **Issue:** #2441
>
> **Built so far:** nothing yet. Approved by the owner on 2026-12-14 after the grill of that day; built in steps #2442 to #2446.

The owner's direction of 2026-12-14: installing and updating the factory becomes one command, read from the
release, with no administrator rights, as Orca installs and updates itself. It covers Linux and macOS, Claude Code
today and Orca next. The owner's words: updating the factory today is "a quest with an asterisk", and an install
from a binary "would be the more adequate way". The principle "the system installs by copying the repository" changes
with it ([What changes in the principles](#what-changes-in-the-principles)).

This page is the design. It is built in five steps, each an issue of epic #2441
([The steps](#the-steps-cheapest-first)). Until a step is built, [Updating Rational Trains](updating.md) and
[The setup wizard](setup-wizard.md) say how it works today.

## Why the update is hard today

- **Two channels at one version.** A [product](../glossary.md#product) gets the [system](../glossary.md#system) as a
  copy in `rational-trains/`, committed, and as a Claude Code plugin from the marketplace. A skill of one version may
  call a command another version's copy lacks, so both must match. That takes the plugin's pin, `plugin-refresh.mjs`,
  the minor-line window and the reading in `lib/plugin-version.mjs`
  ([Two channels](updating.md#two-channels-the-plugin-and-the-copy-778)). Every skill opens with a **Versions** preamble
  that reads it.
- **An update is a pull request over the whole system**, about 124,000 lines, which no operator reads.
- **The first install needs a checkout of the system** (`node <a checkout>/train/setup/bootstrap.mjs`) and Node 24 on
  the machine ([Node 24 first](updating.md#node-24-first)).
- **Each deployment is updated by hand**, one after another, after the operator has found out there is a release.

## Orca's way, and what we take from it

Orca's updater downloads the new package into `~/.cache/orca-updater/pending/` in the background. It then hands the
person one finished command with the exact path, `sudo apt install <the .deb>`. The person only confirms.

We take the shape: fetched and checked before anyone asks, then one action the person sees. We do not take the
mechanism, for three reasons:

- **A system package is one version per machine.** Three [deployments](../glossary.md#deployment) on one machine may
  run three releases, and a [train](../glossary.md#train) must finish on the release it started on
  ([A train keeps its versions](updating.md#a-train-keeps-its-versions-780)).
- **The factory runs as the person**, through the schedule, `tmux` and their own `gh` and `claude`, so it needs
  nothing in `/usr` and no `sudo`.
- **A `.deb` covers Debian and Ubuntu only**, and the factory runs on macOS too.

## The model

```
~/.local/bin/rt                                  the launcher: POSIX sh, rarely changes
~/.local/share/rational-trains/
  versions/0.8.5/rational-trains/                a release's copy artifact, checked
  versions/0.8.6/rational-trains/                side by side; installing one changes no deployment
  runtimes/node-24.x.y/                          the official Node it runs on, checked
~/.rational-trains/                              the state folder, as now (machine-state.md)

a product's repository:
  rational-trains.pin                            step 3: which release, its digest, its source
  rational-trains/                               step 3: laid by rt from the pin, ignored by git
  rational-trains.product.conf, the train templates    as now
```

- **The launcher `rt`** is the one command that a person and every host call: Claude Code, Orca, Codex and the
  schedule. It is written in POSIX `sh` because it must run before any Node exists. It picks a release, makes sure it
  is installed and checked, and runs it on that release's Node.
- **A release is the artifact the release queue already publishes** ([A release's artifact](updating.md#a-releases-artifact-942)):
  the copy tarball, `manifest.json` and `SHA256SUMS`. The bytes are the same ones a copy refresh lays today
  ([A copy refresh installs from the artifact](updating.md#a-copy-refresh-installs-from-the-artifact-944)).
- **Node is not rebuilt.** The manifest names the Node release a copy runs on, with the sha256 of each platform's
  official archive (linux-x64, linux-arm64, darwin-arm64, darwin-x64), read from nodejs.org's `SHASUMS256.txt` when
  the artifact is built. The launcher fetches that archive and checks it, so the factory ships no compiled code of
  its own and builds nothing per platform.
- **Why not one executable file.** Node's single executable applications and `bun build --compile` would mean
  bundling the whole system into one file. But the system starts its own `.mjs` and `.sh` files by path, its gate and
  dispatcher are bash, and its journal opens `node:sqlite`, which Bun lacks. A folder of the release beside the
  official Node needs none of that rewritten.
- **The source is `PUBLIC_SOURCE`** (`rational-delivery/rational-trains`, `lib/system-root.mjs`). It is public, so
  every fetch is plain HTTPS from its GitHub releases; `gh` is a fallback, never a requirement.
- **The release source is an adapter (G10).** GitHub's release discovery and its asset addresses sit behind one
  release-source seam, with its pre-Node POSIX `sh` form, extending `lib/code-host/github/` where it applies.
  `install.sh`, `rt` and `rt check` read release metadata and asset locations through it; the checks and the
  install know no host. <!-- the grill of 2026-12-14, verified -->

## Which release `rt` runs

The first rule that matches decides:

1. **`RT_VERSION`**, for a reproduction or a test.
2. **The system's own checkout** runs its own tree, as now.
3. **A checkout with a pin** (step 3) runs the pinned release, laid into its `rational-trains/` if that is missing or
   differs.
4. **A checkout with a committed copy** (before step 3) runs that copy's code.
5. **Otherwise**, outside any product, it runs the newest installed release: for `rt setup`, `rt doctor`, `rt check`
   and the hub.

`rt version` says which rule picked the release, and on which Node it runs.

**The chosen Node reaches every child (G1).** `train/dispatch.sh` rebuilds `PATH`, `lib/platform.mjs` leaves the
running Node's folder out on Linux, and `.mcp.json` starts a bare `node`. So step 1 gives child shells the selected
Node and records it for the scheduled jobs, the watchdog, the hooks and the MCP launchers. Its acceptance covers a
fresh login, a scheduled tick and an MCP start on a machine with no Node of its own. <!-- the grill of 2026-12-14, verified -->

## The install (step 1, #2442)

```
curl -fsSL https://github.com/rational-delivery/rational-trains/releases/latest/download/install.sh | sh
cd <your product> && rt setup
```

- **`install.sh` is a release asset** named in `SHA256SUMS`. A release is published once, so the script of a release
  never changes. A person who wants to read it first downloads it, reads it, and then runs it with `sh install.sh`.
- **What it does:**
  1. Reads the newest release, or the one `RT_VERSION` names.
  2. Downloads the copy tarball, the manifest, `SHA256SUMS` and the platform's Node archive.
  3. Checks every sha256 before it unpacks anything.
  4. Lays each into a scratch folder, then renames it into place, so a broken download leaves nothing half laid.
  5. Writes `~/.local/bin/rt`, and says how to add `~/.local/bin` to `PATH` where it is missing.
- **It needs only** `curl`, `tar`, and `sha256sum` or `shasum`, each of which Linux and macOS have.
- **`--dry-run`** prints every step and writes nothing. A second run is a no-op.
- **What the factory needs beyond that stays as it is:** `git`, `gh`, `tmux`, bash 4 on a Mac, and `claude` or
  `codex`. `rt doctor` checks them and prints each one's install line ([The doctor](doctor.md)).
- **`rt setup`** runs `bootstrap.mjs` and then the wizard ([The setup wizard](setup-wizard.md)) from the installed
  release. In step 1 the copy is still committed into the product, as today; only the checkout of the system goes
  away. The `rt-setup` skill offers `rt setup` where it finds neither a copy nor a checkout of the system.
- **On macOS**, a file `curl` downloads carries no quarantine mark, and Node's official binaries are signed and
  notarized by their authors. So nothing needs our own notarization while we ship no compiled code.

## The update (step 2, #2443)

**What Clear Upgrade (0.8.5) already built, and step 2 reuses rather than rewrites:**

- the hop as data, `update-changes.mjs --hop` (#2208);
- the upgrade screen at `#upgrade`, with its three sections and its **Run** buttons through `POST /upgrade`
  ([The upgrade screen](operations-center.md#the-upgrade-screen-2209), #2209);
- the wait for a gap between trains, with the operator told (#2213);
- the sessions behind reloading themselves (#2212);
- one way to bring the machine up to date, `catch-up.mjs`, with its hub (#2211, #2217, #2399);
- the publish to the public source as a release step (#2344).

What that work does not do, and step 2 adds:

- it fetches nothing before the operator asks;
- it acts on one deployment, the one whose page is open;
- it needs a checkout and a Node 24 to run.

1. **Fetched before anyone asks.** `rt check`, run by the hub on its schedule and by hand, reads the newest release.
   Where it is newer than every deployment's on this machine, it installs that release beside the others. An
   installed release that nothing pins changes nothing, so this needs no one's yes. A failed fetch is one line, and
   it is tried again later.
2. **One place to start it.** The upgrade screen (#2209) keeps its sections and its **Run** buttons, and gains one
   machine-wide action beside **Bring this machine to `<target>`**: "Update every deployment to <v>", run through
   `POST /upgrade` as its steps are. The same action is one command, `rt upgrade`. Claude Code's status line, and at step 5 Orca's status bar, shows "<v> ready".
3. **Every deployment, by the new release's own updater.** `rt upgrade [--deployment <name> | --all]` runs, for each
   deployment the schedule names, the new release's `update.mjs --to v<v>`: its trial, its migrations, its pull
   request, and after the merge `catch-up.mjs` (#2211) from the new release. The pull request is merged under the
   deployment's autonomy, as an update's is today.
   - **The code's root and the product's root part (G3).** `update.mjs` takes its product from `productRoot()`, which
     `lib/system-root.mjs` finds from the code's own folder, and refuses a product root that does not hold the code.
     Before a cached release's updater runs, the two roots are separated in `lib/system-root.mjs` and its readers,
     and each deployment's checkout is passed explicitly. Tested: one cached release updating two products, neither
     live copy replaced before its trial. <!-- the grill of 2026-12-14, verified -->
   - **The merge is decided, never assumed (G4).** `update.mjs` declines its question with no terminal and leaves the
     PR open without `--yes`, and the hub's buttons run with stdin closed. So each deployment's merge permission is
     resolved before `--yes` is passed; without it the PR is reported waiting. A later run resumes an open update PR,
     and "updated" or the catch-up comes only after the merge and the activation are verified. Tested from the hub
     with no terminal, with the permission given and withheld. <!-- the grill of 2026-12-14, verified -->
4. **A deployment where something runs is left, and named**, with the gap it waits for, as #2213 tells it. `rt
   upgrade` run again, or the hub after that train, takes it. The run ends with one line per deployment: updated, waiting (and for what), or failed (and its command).
5. **The launcher updates itself** when the release's launcher is newer: the new one is written beside the old one,
   then renamed over it.
6. **Old releases are pruned.** `rt prune` keeps every pinned release and the one before each, and `rt upgrade` runs
   it after a passing update.

**What is never done:** an update while a train runs in that deployment, a merge the deployment's autonomy does not
allow, or anything written outside the person's home.

## The pin replaces the committed copy (step 3, #2444)

The repository only needs to say **which** release it runs, as `packageManager` or `.nvmrc` do for their tools.

- **`rational-trains.pin`** at the product's root holds the release (`v<x>`), its artifact digest
  (`sha256:<manifest>`) and its source. An update's pull request changes the pin, the settings migrations and the
  train templates. It becomes small enough for an [operator](../glossary.md#operator) to read.
- **`rational-trains/` is laid, never committed.** `rt` lays it from `versions/<pin>/`, with hard links where the file
  system allows and copies elsewhere. It checks it against the manifest, and `.gitignore` names it.
  - These are real files, not a symlink. Node resolves a module through a symlink to its real path, so a module that
    walks up to `.git` from its own path would find the install folder in place of the product.
  - With real files, each of the 515 `node rational-trains/…` calls in the instructions and skills keeps working
    unchanged.
- **Where it is laid:** at any `rt` call in a checkout or worktree whose laid folder differs from its pin; by the
  session hook; and where the dispatcher, the conductor or a lane cuts a worktree. A worktree on a train branch lays
  the train's pin, so a train finishes on the release it started on, with no lock on the machine.
- **The schedule runs `rt`.** The dispatcher's schedule line calls `~/.local/bin/rt tick …` in place of a path inside
  the copy, and a migration rewrites the line once. The shared schedule reader and writer
  (`train/watch/schedule-line.mjs`) read both the legacy line and the launcher's, with the checkout named on it, and
  the readers installed on their own (the hub's deployment discovery, the watchdog) move in the same migration,
  keeping the deployment, environment, cadence and log paths. Tested on Linux and macOS (G6). <!-- the grill of 2026-12-14, verified -->
- **The move off the committed copy** is one update. Its pull request runs `git rm -r --cached rational-trains/` and
  adds the pin and the ignore line, and `rt` lays the folder before the merge, so nothing runs without it.
  `rational-trains.copy` stays readable for one release window, then goes.
- **The readers of the copy move first (G8).** Before the copy is ignored, the installation, source and integrity
  readers learn the pin: `copyOf`, `copyPrefix`, the copy update's release checks and `ci/copy-integrity.mjs`'s
  inventory move together. A pinned installation is enumerated from the pin and its verified manifest, never from
  git's tracked files. Tested with and without the legacy record, `RT_COPY_UPDATE_RELEASE=none` included. <!-- the grill of 2026-12-14, verified -->
- **The activation reads the pin (G5).** `train/activate.mjs` and the session hook find a release by
  `lib/system-root.mjs` and `VERSION` in the target commit; they learn to read `rational-trains.pin` from that
  commit. The controller that handles the first pin-only commit already knows the format. The release is laid and
  checked in the candidate and live worktrees before their code runs, and a failed activation lays the previous
  release back. Tested: the migration, the activation after it, and the rollback. <!-- the grill of 2026-12-14, verified -->
- **What reads the copy from outside the system** is listed in `ci/public-paths.json` ([Public paths](public-paths.md)).
  A product's CI that calls a path in `rational-trains/` gets a step that installs and lays it (`install.sh`, then
  `rt lay`). Step 3 lists each such caller here, with its route, before it is built.
- **The test bundle carries the release (G7).** `ci/lib.sh`'s `pack_source` packs tracked files and untracked ones
  git does not ignore, so an ignored copy would leave every local and cloud test bundle without the factory. It packs
  the verified release the checkout's pin names as an explicit input, tested locally and in the cloud with no
  developer's cache. <!-- the grill of 2026-12-14, verified -->
- **The system's own repository is unchanged**: it runs its own tree.

## One channel for the skills (step 4, #2445)

- **`rt skill <name>`** prints the pinned release's `skills/<name>/SKILL.md` and its folder, for the checkout it runs
  in.
- **A pointer skill** carries only the name, the description (which tells the agent when to use the skill) and one
  line: run `rt skill <name>` and follow what it prints. `lib/skill-pointers.mjs` lays the pointers in two places, and
  the machine step rewrites them when a release changes a description:
  - into `~/.agents/skills/`, the shared folder that Orca and the `skills` CLI link into every agent they detect
    (Claude Code, Codex and others);
  - into the Claude Code plugin.
- **The second channel retires.** The plugin keeps the pointers, the session hook and the status line, and each of
  them calls `rt`. Its marketplace pin and `plugin-refresh.mjs` stay for one release window, for copies from before
  step 3, then go ([The plugin follows its pin](updating.md#the-plugin-follows-its-pin-950)). Each skill's
  **Versions** preamble goes with them.
- **The checks follow (G9).** `lib/plugin-version.mjs` still compares the plugin with the copy, and the setup and the
  deployment check read the plugin's registration. Deployment validation, setup and train admission stop requiring
  version equality for a pointer plugin serving pinned products, keep the marketplace registration and
  duplicate-skill checks where they apply, and keep the legacy checks for copies from before the pin. Tested: pinned
  products on different releases sharing one pointer plugin during the window. <!-- the grill of 2026-12-14, verified -->

## The Orca adapter (step 5, #2446)

What Orca offers, as read from `orca --help` and Orca's plugin reference on 2026-12-14:

| Orca | What the factory uses it for |
|---|---|
| `~/.agents/skills`, linked into every agent Orca detects | the pointer skills of step 4: no code of Orca's own |
| plugins with a Node worker: sidebar panels, status bar items, palette commands, agent and workspace events; code needs the person's approval once | the adapter below |
| a panel has no network; its worker supplies the data | the worker reads `rt status --json`, the status source the Factory Center reads ([The status source](status-source.md)) |
| `terminal.create`: a terminal in a workspace with a command running | the upgrade runs where the person sees every step |
| a plugin cannot add skills ("reserved, not buildable yet") | why the skills go through `~/.agents/skills` |
| automations: agents started on a schedule while Orca's runtime runs | not used: the factory must run with Orca closed, so the tick stays on cron and launchd |

**The Orca plugin `rational-trains`**, a trusted worker kept in the system's repository and laid by `rt`, has three
parts:

- **A panel:** the trains, what waits for a person, the head of the to-do list, and "<v> ready" with its button.
- **A status bar item:** the running train, or 🫵 when something waits for the person.
- **Commands:**
  - open the Factory Center;
  - update the factory, which opens a terminal running `rt upgrade`, as Orca's own updater shows its one command;
  - the depot inspection.

`rt setup` and `rt upgrade` offer `orca plugin install <folder>` where `orca` is found, and show the access it asks
for before the person approves it.

The adapter knows nothing of the factory's versions: it calls `rt`, and `rt` reads the pin. So a new host is one more
thin adapter, never a third channel to keep at one version. Orca's workers as a lane's executor are a separate
question, for [the executor contract](executor-contract.md); this page moves the factory's delivery, not its
conductor, which still leans on Claude Code.

**Checked when step 5 is built:** whether an Orca worker may start a process. Where it may not, the data comes from
the hub's local page instead.

## What stays as it is

- the schedule on cron (Linux) and launchd (macOS) ([Rational Trains on a Mac](macos.md));
- the state folder `~/.rational-trains` and `state.db` ([The machine's state](machine-state.md));
- the journal;
- the settings files;
- the wizard's questions;
- the release queue and its artifact;
- the rule that the repository decides the release (#838), and that a train keeps its versions (#780).

## What changes in the principles

`docs/principles.md` said "the system installs by copying the repository", and `docs/product.md` said the same of
the setup, the update and the executors. The owner judged that wording wrong on 2026-12-14. It now reads:

- the system installs on the machine from its release, with one command and no administrator rights;
- a product's repository records which release it runs, and the update moves that record by a pull request.

Until step 3 is built, the record is still the committed copy.

## The steps, cheapest first

| step | issue | what the operator gets |
|---|---|---|
| 1 | #2442 | the install in one line; Node comes with it; no checkout of the system |
| 2 | #2443 | on top of Clear Upgrade's screen and catch-up: the release fetched in the background; one button or `rt upgrade` for every deployment |
| 3 | #2444 | the copy leaves the repository; an update is a pull request of a few lines |
| 4 | #2445 | one channel: no plugin pin, no **Versions** preamble |
| 5 | #2446 | the factory in Orca's sidebar and status bar, and the upgrade from there |

Steps 1 and 2 remove the "quest" on their own. Steps 3 and 4 remove the reason it was one.

**The trains, as estimated after the grill of 2026-12-14** (`train-groom` sets the cars and their sizes):

| train | steps | cars, about | why apart |
|---|---|---|---|
| One Line | 1, 2 | 10–11 | the quest goes; G1, G3, G4 and G10 are cars of their own |
| Pin | 3 | 9–10 | the riskiest move: G5 to G8 are each a car, and it is rehearsed on a real product first |
| One Channel and Orca | 4, 5 | 7 | the second channel retires, and the first host beside Claude Code |

A small cart one release window after the Pin train removes the plugin's pin and `plugin-refresh.mjs` for good.
Train Quiet Host 0.8.7 (#2263) goes first: its cars #2417 and #2419 change `catch-up.mjs` and the upgrade screen that
step 2 builds on, and #2260 the schedule migration step 3 extends, so those edits are serialized after it.

## Open questions

- **The steps' cost** (the grill's known issue): the order is cheapest first by judgement; `train-groom` prices each
  car with its effort and size before a train is formed.

- **The launcher's name.** `rt` is short, and the `rt-*` commands of `package.json` already use it. It may clash
  with Request Tracker's `rt` on a machine that has it. `rt doctor` checks for that, and the launcher is also
  `rational-trains`.
- **Node's archive from nodejs.org.** If nodejs.org is unreachable, the install stops. A mirror is a setting
  (`RT_NODE_MIRROR`), and the sha256 still comes from the manifest.
- **Linux on musl** (Alpine) has no official Node archive. It is out of scope; `rt` runs there on the machine's own
  Node 24, as the launcher does wherever a release has no runtime laid.
