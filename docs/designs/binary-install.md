# Install and update from the release: the `rt` launcher

> **Status:** approved · **Issue:** #2441
>
> **Built so far:** steps 1 and 2, whole. Step 1: what the installer reads from a release (#2667), the installer, `install.sh` (#2669), the launcher, `rt` (#2670), the installed Node for everything a host starts (#2671), and `rt setup` (#2672). Step 2: an update that merges with nobody at the terminal, where the owner allowed it (#2673), `rt check` (#2674), `rt upgrade` (#2675), the hub from the installed release (#2676), the one-button upgrade screen (#2677), a failed stage handed to a session (#2678), the launcher's own update and `rt prune` (#2679). `ci/test/one-line-smoke-2680.test.mjs` walks both, from an empty home to two updated deployments (#2680). Step 3's first half, 0.8.11 (#2454): the system reads, lays, checks and follows a pin, and no product runs from one yet. Its second half, 0.8.13 (#2767), moves a product to its pin, and starts a new one on it (#2830). Two walks prove it with the real commands (#2831): `ci/test/pin-move-walk-2831.test.mjs` takes a product from its committed copy to a pin, through a car, an update, a rollback and back to the copy; `ci/test/one-line-smoke-2680.test.mjs` starts a new product on a pin, and lays the same release in its second clone. Step 4 is not whole yet. Step 5 is whole: the Orca plugin's status bar item (#2872), its panel (#2873), and the offer to install it (#2874). Approved by the owner on 2026-12-14 after the grill of that day; built in steps #2442 to #2446.

The owner's direction of 2026-12-14: installing and updating the factory becomes one command, read from the
release, with no administrator rights, as Orca installs and updates itself. It covers Linux and macOS, Claude Code
today and Orca next. The owner's words: updating the factory today is "a quest with an asterisk", and an install
from a binary "would be the more adequate way". The principle "the system installs by copying the repository" changes
with it ([What changes in the principles](#what-changes-in-the-principles)).

This page is the design. It is built in five steps, each an issue of epic #2441
([The steps](#the-steps-cheapest-first)). How an update works today, step by step, is in
[Updating Rational Trains](updating.md), and the setup's questions are in [The setup wizard](setup-wizard.md).

## Why the update is hard today

- **Two channels at one version.** A [product](../glossary.md#product) gets the [system](../glossary.md#system) as a
  copy in `rational-trains/`, committed, and as a Claude Code plugin from the marketplace. A skill of one version may
  call a command another version's copy lacks, so both must match. That takes the plugin's pin, `plugin-refresh.mjs`,
  the minor-line window and the reading in `lib/plugin-version.mjs`
  ([Two channels](updating.md#two-channels-the-plugin-and-the-copy-778)). Until 0.8.14 every skill opened with a **Versions**
  preamble that read it ([gone since](#one-channel-for-the-skills-step-4-2445)).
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
  versions/0.8.5/manifest.json                   its manifest, which names its Node
  versions/0.8.5/rational-trains/                a release's copy artifact, checked
  versions/0.8.6/rational-trains/                side by side; installing one changes no deployment
  runtimes/node-24.x.y/                          the official Node it runs on, checked
  node -> runtimes/node-24.x.y                   the Node scheduled jobs, hooks and MCP servers start on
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
  official archive (linux-x64, linux-arm64, darwin-arm64, darwin-x64), from the committed `lib/node-release.json`
  ([What the installer reads](#what-the-installer-reads-2667)). The launcher fetches that archive and checks it, so the
  factory ships no compiled code of its own and builds nothing per platform.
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
   differs. The release's own Node side lays it (`train/rt.mjs`), not the shell, which only picks the release.
4. **A checkout with a committed copy** (before step 3) runs that copy's code.
5. **Otherwise**, outside any product, it runs the newest installed release: for `rt setup`, `rt doctor`, `rt check`
   and the hub.

`rt version` says which rule picked the release, and on which Node it runs.

**The chosen Node reaches every child (G1).** `train/dispatch.sh` rebuilds `PATH`, `lib/platform.mjs` leaves the
running Node's folder out on Linux, and `.mcp.json` starts a bare `node`. So step 1 gives child shells the selected
Node and records it for the scheduled jobs, the watchdog, the hooks and the MCP launchers. Its acceptance covers a
fresh login, a scheduled tick and an MCP start on a machine with no Node of its own. <!-- the grill of 2026-12-14, verified -->

### The launcher as built (#2670)

`bin/rt` is laid as `~/.local/bin/rt` and `~/.local/bin/rational-trains`. It needs a shell and `sed`, `sort`, `tail` and
`cat`: no Node and no `git`.

```
$ rt version
launcher  5
release   0.8.9 (this checkout's copy)  /home/<you>/code/product/rational-trains
node      24.24.0  /home/<you>/.local/share/rational-trains/runtimes/node-24.24.0/bin/node
$ rt doctor
```

- **It follows the five rules above.** The checkout is the first
  folder upwards that holds git's `.git`, a file or a folder with its `HEAD`, so a linked worktree is a checkout of its
  own. The system's own checkout, and a copy, are told by `lib/system-root.mjs`; a pin by `rational-trains.pin`
  ([A pinned checkout](#a-pinned-checkout-2750)).
- **`rt version`** is the shell's own answer. It fetches and starts nothing, and exits 0 with no release or no Node too,
  saying what is missing. `launcher` is the file's own number, not a release's.
- **`setup`, `check`, `upgrade`, `prune`, `lay`, `tick` and `skill` are the machine's**: they run the newest installed release wherever
  they are called, since a copy may be older than they are. `RT_VERSION` wins for them too, but for
  [`skill`](#a-skills-text-2864).
- **A release `RT_VERSION` names that is not installed** is laid first, by the newest installed release's own
  `bin/install.sh --release-only`; what it says goes to the error output. Where another install holds the lock, it stops
  and says to run the command again once that one ends.
- **The Node**, the first of these that is laid and is at least the tree's `engines.node`, and never under 24:
  1. the one its `lib/node-release.json` names;
  2. the one the manifest of the installed release of its version names;
  3. the newest installed release's, for a copy from before the record, and for one whose own Node is not laid;
  4. the `PATH`'s.

  With none it starts nothing and prints the install line. The Node's folder goes first on the `PATH` of what it starts.
- **What it starts** is the tree's `train/rt.mjs [--checkout=<dir>] <command> [arguments]`, the checkout given wherever
  there is one. A launcher and a release of different versions meet there, so that call does not change. `train/rt.mjs`
  holds the table of commands; one it does not know prints the list and exits 2.
- **A copy or a release from before `train/rt.mjs`** answers `rt doctor`, by its own `train/doctor.mjs`, and nothing else.
- **The doctor** warns where another program named `rt` comes first on the `PATH` ([The doctor](doctor.md#the-checks)).

### A pinned checkout (#2750)

```
$ rt version
launcher  5
release   0.8.11 (this checkout's pin)  /home/<you>/.local/share/rational-trains/versions/0.8.11/rational-trains
node      24.24.0  /home/<you>/.local/share/rational-trains/runtimes/node-24.24.0/bin/node
```

1. **The shell reads one key**, `RT_PIN_RELEASE`. Where it is not `v<release>`, or not there once, `rt` stops and names the
   file. A pinned release that is not installed is fetched first, as one `RT_VERSION` names is.
2. **It starts the installed release's `train/rt.mjs`**, never the laid folder's, so an edited file there never runs.
3. **`train/rt.mjs` lays the release** ([How a release is laid](#how-a-release-is-laid-2749)) and starts the command from the
   checkout's `rational-trains/train/`. What laying says goes to the error output; the command's own output is unchanged.

- **A lay that fails** prints its reason, and the command does not run: exit 1. `rt doctor` alone goes on, from the installed
  release, so you can still ask what is wrong. Where the pinned release cannot be fetched either, the doctor runs from the newest
  installed one (#2800). A release that `RT_VERSION` names has no such way out.
- **With `RT_VERSION`** the command runs from the release it names, and the laid folder stays as it was. `rt lay` and
  `rt setup` lay the pin's release all the same.
- **`rt lay [--root <dir>] [--no-fetch]`** lays and does nothing else, for a product's CI or a script. It takes the checkout it is
  called in, or the one `--root` names. Its exits are [`lib/lay.mjs`'s](#how-a-release-is-laid-2749): with `--no-fetch`, a release
  that is not installed is exit 3 and nothing is downloaded. Where there is no pin it says so and exits 0.

**A launcher from before the pin** (number 1) knows no rule 3: it starts the laid folder's `train/rt.mjs`, or the newest
release's where nothing is laid. Both send the command on to the pinned release's own, installed first where it is not, so it
ends on the same files. `rt upgrade` renews the launcher. Until then two things differ:

- An edit in the laid `train/rt.mjs` itself runs, since launcher 1 starts that file. Where the pinned release is not installed, the
  laid folder's own code fetches and lays it, too.
- Where a first lay was cut off before `train/rt.mjs` was written, launcher 1 calls the folder `older than rt`. Run `rt setup`, or
  `RT_VERSION=<the pin's release> rt lay`, and the lay is finished.

### The dispatcher's tick (#2763)

```
$ rt tick --checkout /home/<you>/code/rt-dispatcher-shop
```

The [dispatcher](train-dispatcher.md)'s schedule may call this in place of `rational-trains/train/dispatch.sh --tick`. Git ignores a pinned
product's folder, so `git clean -fdx` or a lay that was cut off can leave no `dispatch.sh` to call. The launcher is outside the folder,
so it puts the folder back and the tick goes on.

- **`--checkout` is required**, and names the dispatcher's worktree. With none, `rt tick` prints its usage and exits 2.
- **The newest installed release only lays and starts.** The tick itself is the `dispatch.sh` of the release the worktree pins, so a
  deployment on an older pin keeps its own.
- **It runs from any folder**, as cron starts it in HOME. A launcher with an older number works too when it is called from there.

What it does, in what order, and where a failure is said: [What `rt tick` does](train-dispatcher.md#what-rt-tick-does-2763).

### A skill's text (#2864)

```
$ rt skill writing-tests
skill writing-tests, release 0.8.13, in /home/<you>/code/shop/rational-trains/skills/writing-tests

# Writing tests: red on the bug, green on every machine
…
```

`rt skill <name>` prints a skill's text from the release its checkout runs, so the text and the commands it names are of one release.
The first line names the skill, the release and the folder the text is in: a skill links to files beside it, and to the system's
pages two folders above. The rest is that `SKILL.md`, whole, without its front matter. `rt skill` alone lists the release's skills
and their descriptions.

**Whose text**, the first rule that matches:

1. the release `RT_VERSION` names, installed first where it is not here; the checkout's folder stays as it was;
2. in the system's own checkout, that checkout's;
3. in a checkout with a pin, the pinned release's, [laid first](#how-a-release-is-laid-2749) where it is missing or edited;
4. in a checkout with a committed copy, the copy's;
5. in any other repository that has a skill of the name in its own `.claude/skills/`, that one: the first line says `this repository's own`.
   An agent lists a machine-wide [pointer](updating.md#the-skill-pointers-2865) over it, and the pointer runs this command;
6. anywhere else, the newest installed release's, which is what `rt-setup` needs.

- **The newest installed release runs the command, whatever the checkout holds.** A release from before it answers `this release has no
  command 'skill'`, and every product was on such a release when the command came. So the newest one reads the older one's text for it,
  and `RT_VERSION` names the text's release, not the one that runs.
- **An older launcher** (a number below 5) hands `skill` to the checkout's own release. One that has the command answers as above; one
  that does not says so and exits 2. `rt upgrade` [renews the launcher](#the-launchers-own-update-and-old-releases-removed-2679) at its
  end, and so does the install line, run again.
- **A refusal is one line on the error output, exit 1, and the output stays empty:** a name the release does not ship, with the names it
  does; a name with anything but `a` to `z`, `0` to `9` and `-`, before any file is read; a pinned release that cannot be laid, in the
  lay's own words. What a lay that goes well says is on the error output too.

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
  4. Unpacks each into a scratch folder, then renames it into place, so a broken download leaves nothing half laid.
  5. Links `~/.local/share/rational-trains/node` to the newest installed release's Node and writes `~/.local/bin/rt`. Where
     `~/.local/bin` or the link's folder, `~/.local/share/rational-trains/node/bin`, is missing from `PATH`, it prints the one
     line that adds both ([The installed Node's link](machine-state.md#the-installed-nodes-link-2671)).
- **It needs only** `curl`, `tar` with `gzip`, and `sha256sum` or `shasum`, which Linux and macOS have.
- **`--dry-run`** prints every step and writes nothing. A second run is a no-op.
- **What the factory needs beyond that stays as it is:** `git`, `gh`, `tmux`, bash 4 on a Mac, and `claude` or
  `codex`. `rt doctor` checks them and prints each one's install line ([The doctor](doctor.md)).
- **`rt setup`** runs `bootstrap.mjs` from the installed release, then the wizard of the release it laid
  ([as built](#rt-setup-2672)). In step 1 the copy was still committed into the product; from 0.8.13 on a new product starts on a
  [pin](#the-pin-replaces-the-committed-copy-step-3-2444), and `--copy` commits the copy (#2830). The `rt-setup` skill
  installs through `rt setup` alone, and offers the installer's line first where the machine has no `rt` (#2869).
- **On macOS**, a file `curl` downloads carries no quarantine mark, and Node's official binaries are signed and
  notarized by their authors. So nothing needs our own notarization while we ship no compiled code.

### How to install (#2669)

```
curl -fsSL https://github.com/rational-delivery/rational-trains/releases/latest/download/install.sh | sh
```

It lays everything under `~/.local`, needs no `sudo`, and says where each part goes. Where `~/.local/bin` or the
installed Node's folder is not on your `PATH`, it prints the line to add to your shell's profile; it never edits the profile itself. Run it again at any time:
what is there stays as it is, and what is missing is laid.

To read the script first, run `curl -fsSLO https://github.com/rational-delivery/rational-trains/releases/latest/download/install.sh`, read `install.sh`, then run `sh install.sh`.

To see the steps first, or to pass an option, download the script and run it, or hand the option to `sh`:

```
curl -fsSL https://github.com/rational-delivery/rational-trains/releases/latest/download/install.sh | sh -s -- --dry-run
```

| Option or variable | What it does |
|---|---|
| `--dry-run` | reads the release's sums and manifest, prints each step and writes nothing |
| `--release-only` | lays the release and its Node, and leaves the launcher and the Node link alone; `rt`, `rt check` and `rt upgrade` fetch a release with it |
| `--link-node` | points the Node link, and nothing else, at the Node of the installed release `RT_VERSION` names; `rt upgrade` moves it so after an activation |
| `--newest` | prints the newest release's version alone |
| `RT_VERSION=0.8.9` | lays that release in place of the newest |
| `RT_NODE_MIRROR=<address>` | takes Node's archive from a mirror laid out as `https://nodejs.org/dist`; its sha256 is still the manifest's |

It exits 0 when everything is laid or was there already, 1 when it stopped, and 2 on an unknown option.

**When it stops, it says why in one line, and nothing is half laid.** The two downloads are checked and unpacked in a
scratch folder first; after that only renames are left, the Node first, then the release, then the launcher.

- **A sha256 differs**, or an entry of the tarball lies outside `rational-trains/`: the file is named and nothing is laid.
- **Another install is running:** it stops and names the lock, `~/.local/share/rational-trains/install.lock`. The lock of an
  install that was killed is taken over, with what it left.
- **Another system than Linux or macOS, or another processor than x64 or arm64:** nothing is laid.
- **The Node it laid does not start**, as on a Linux too old for it: nothing is laid.
- **The release carries no launcher**, as every release before 0.8.9: nothing is laid, since nothing could run it.
  `--release-only` lays it.

**On musl** (Alpine), or for a release whose manifest names no Node, the release is laid without one, and the script says
that the machine's own Node 24 runs it.

**The launcher is laid twice, as `rt` and as `rational-trains`.** A program that is already there under one of the names
and is not ours, such as Request Tracker's `rt`, stays as it is, and the launcher takes the other name alone. Ours is
told by one whole line that `bin/rt` must hold, and without which a release counts as carrying no launcher:

```
# @rt-launcher@
```

The launcher is the newest installed release's: laying an older release beside a newer one does not put its launcher back.

An installed release is `versions/<v>/`, with the release's `manifest.json` beside its `rational-trains/`; a folder without
that file is not an installed release. Its own `rational-trains/bin/install.sh` runs too: it reads `release-source.sh` from
its own copy.

### `rt setup` (#2672)

```
cd <your product>
rt setup
```

It takes the next step by what the checkout holds, so it can be run again at any point:

| What is there | What it does |
|---|---|
| neither a pin nor a copy | runs the installed release's `bootstrap.mjs` on this checkout, with `--to` that release: a pin to it, or with `--copy` a committed copy of it, in one commit on a branch of its own ([which of the two](setup-wizard.md#a-pin-or-a-committed-copy-2830)). It prints the push, the pull request and the way back to `main`, and ends with `rt setup` |
| a copy | starts the wizard from that copy, whichever release it is of |
| a pin | lays the pinned release, then starts the wizard from it, with `--dry-run` too ([A pinned checkout](#a-pinned-checkout-2750)) |
| the install branch, still checked out after its pull request merged | the same: the wizard's own first line offers the way back to `main` (#656) |
| `main`, not pulled since the merge, with that release's install branch still here, or with the release a pinned start laid | refuses, and names the pull |
| the system's own checkout, or no git checkout | says why in one sentence, exits 2 and writes nothing |

- **Its options are those of what it starts**: `--dry-run` for both, `--copy`, `--label <name>`, `--yes labels`, `--to` and
  `--source` for the first install ([Install into your product](setup-wizard.md#install-into-your-product)), `--quick` and `--only <step>`
  for the wizard. `--root <dir>` names another checkout than the one it is called in, and the line to go on with names it too.
- **A committed copy is fetched from the release source through `gh`** and checked, as every copy is, so `gh` is signed in first.
  A pin is laid from the installed release, which the installer fetches where it is missing.
- **No line it prints, and no file it lays, names a path in the releases' folder**, since `rt prune` may remove that release.
  Where a copy is too old for the wizard and must be reinstalled, the line clones the system beside the product.

### What the installer reads (#2667)

A release's files are on [Updating Rational Trains](updating.md#a-releases-artifact-942). Three things in them are a
contract between `train/release-artifact.mjs`, which writes them, and `install.sh` and `rt`, which read them with no Node:

- **The marker line.** `bin/install.sh` holds this line once, alone and with nothing before or after it on the line:

  ```
  # @release-source@
  ```

  The build puts the whole of `release-source.sh`, in `lib/code-host/github/`, in its place, so the asset `install.sh` is one
  self-contained file. A tag whose script holds the line nowhere or twice, or that lacks the release source, is not
  built. The line is `SOURCE_LINE` in `train/release-artifact.mjs`, and it never changes: a later release's code rebuilds
  an earlier tag to verify it.
- **The Node record.** `manifest.json`'s `node`, between `assets` and `files`:

  ```json
  "node": {
    "version": "24.24.0",
    "archives": {
      "node-v24.24.0-linux-x64.tar.gz": "<sha256>",
      "node-v24.24.0-linux-arm64.tar.gz": "<sha256>",
      "node-v24.24.0-darwin-arm64.tar.gz": "<sha256>",
      "node-v24.24.0-darwin-x64.tar.gz": "<sha256>"
    }
  },
  ```

  Each archive's name is nodejs.org's own, `node-v<version>-<platform>.tar.gz`, at
  `https://nodejs.org/dist/v<version>/<name>`; gzip, since every `tar` reads it. Each is one line of the file, so a
  shell finds a platform's name and sha256 by that line alone. The manifest's first `"version"` is the release's, not
  Node's. A release from before the record has no `node`.
- **The sums.** `SHA256SUMS` names `install.sh`, the two tarballs and `manifest.json`; Node's archive is named in the
  manifest alone.

**The Node record is a committed file, `lib/node-release.json`, never a read of nodejs.org at the build.** Two builds of
one tag are byte-identical, and the verify rebuilds the tag and compares, so a web page read at the build would break
both. `train/node-release.mjs --write <version>` writes it when Node is raised, and `--check` holds it to `engines.node`
and the four platforms.

## The update (step 2, #2443)

**What Clear Upgrade (0.8.5) already built, and step 2 reuses rather than rewrites:**

- the hop as data, `update-changes.mjs --hop` (#2208);
- the upgrade screen at `#upgrade`, then with three sections and **Run** buttons through `POST /upgrade`
  ([The upgrade screen](operations-center.md#the-upgrade-screen-2209), #2209);
- the wait for a gap between trains, with the operator told (#2213);
- the sessions behind reloading themselves (#2212);
- one way to bring the machine up to date, `catch-up.mjs`, with its hub (#2211, #2217, #2399);
- the publish to the public source as a release step (#2344).

What that work did not do, and step 2 added:

- it fetched nothing before the operator asked;
- it acted on one deployment, the one whose page was open;
- it needed a checkout and a Node 24 to run.

1. **Fetched before anyone asks.** `rt check`, run by the hub on its schedule and by hand, reads the newest release.
   Where it is newer than every deployment's on this machine, it installs that release beside the others. An
   installed release that nothing pins changes nothing, so this needs no one's yes. A failed fetch is one line, and
   it is tried again later.
2. **One place to start it.** The upgrade screen is one button for the machine, **Update to `<v>`** (#2677), in place of
   the steps and **Run** buttons it had. It starts `rt upgrade --all` through `POST /upgrade`, apart from the page's server,
   and until the release is installed it reads **Fetch `<v>`**. Under it, each deployment has a line: its stage, what it
   waits for, and, where a stage failed, the command that goes on and **Hand to a session** (#2678).
   **Finish update** shows only while the checkout or the plugin is still behind after the run
   ([One button for the machine](operations-center.md#one-button-for-the-machine-2677)). A machine with no installed release
   keeps the steps. Claude Code's status line, and Orca's status bar with the plugin of step 5, shows "<v> ready".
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

### The next release, fetched before anyone asks (#2674)

```
$ rt check
fetching 0.8.10
0.8.10 is ready: it is installed beside the others, and no deployment changed
```

- **`rt check`** reads the newest release with `bin/install.sh --newest`. Where it is newer than the copy of every live
  deployment on this machine, `bin/install.sh --release-only` lays it and its Node beside the others. No deployment, no
  launcher and no Node link changes. The deployments are the ones the schedule names, as the hub finds them; one marked
  obsolete is left out. It exits 0 once it checked, 1 when it failed, and 2 on an argument.
- **The hub runs it by itself**, one minute after its start and then every six hours, with up to half an hour added at
  random. It runs one at a time, as a child, and never while a release runs on the machine; a train that runs does not
  hold it. After a failed check the hub writes one line in its log and tries again in an hour, a restart included.
- **`RT_RELEASE_FETCH=off`** keeps the hub from it, in the environment or in the `rational-trains.env` of any one
  deployment here: one word holds for the machine. Settings that cannot be read hold it too, and the log says so.
  `rt check` by hand fetches either way.
- **Another install that holds the lock** makes the check a failed one, tried again later.

**The record** is `~/.rational-trains/release-fetch.json`. `rt check` alone writes it, and no reader of it fetches:

```json
{
  "newest": "0.8.10",
  "checkedAt": "2026-12-24T08:01:00.000Z",
  "installed": true,
  "failure": null
}
```

| Field | What it holds |
|---|---|
| `newest` | the newest release, as the last check that passed read it; null before the first one |
| `checkedAt` | when that check read it |
| `installed` | whether `newest` was installed here at the end of that check |
| `failure` | null when the last check passed; else `{ "at", "why", "version" }`: when it failed, why in one line, and the release that was not laid, null where the newest was not read. The other three fields stay as they were |

Read it through `train/fetched-release.mjs`: `readRecord()` gives these fields, each one null or false where it does not
read, and `readyRelease()` the release that may be called ready. That one asks the disk too, so a release removed since is
not ready.

**Where it is said.** Once the release is installed and newer than the deployment's copy, the train pane says
`⬆ Rational Trains 0.8.10 ready` with a link to the upgrade screen, and the status line `⬆ 0.8.10 ready`. Until then the
pane says it is available, as before, and a deployment that is on it shows nothing
([The plugin](plugin-ui.md#6-a-new-version)).

### Every deployment in one command (#2675)

```
$ rt upgrade --all
fetching 0.8.10
shop: trial
shop: pull-request
…
shop: updated, on 0.8.10
blog: waiting for train #12; once it has ended a running hub goes on by itself, or run: rt upgrade --deployment blog
```

- **`rt upgrade [--deployment <name> | --all] [--to v<version>] [--dry-run]`** moves the deployments the schedule names to
  the newest release, or to the one `--to` names, one after another. In a product's checkout with neither flag it takes that
  deployment; anywhere else it asks for one of the two. The first deployment's name is `first`.
- **`rt upgrade --unpin [--deployment <name>] [--dry-run]`** takes one pinned deployment back to a committed copy, at the release its pin
  names (#2828, [Back to a committed copy](updating.md#back-to-a-committed-copy-2828)). It runs by the newest installed release, 0.8.13 or later, so it also
  serves a product pinned at a release whose own code does not know the word.
- **`rt upgrade --pin [--deployment <name>] [--yes] [--dry-run]`** takes one deployment from its committed copy to a pin, at the release it is
  on (#2829, [To a pin](updating.md#to-a-pin-2829)). `--yes` answers its question about your other machines, never the merge.
- **The release does the work, not the copy it replaces.** Where the release is not installed it is fetched first, by
  `bin/install.sh --release-only`. An older `rt upgrade` then hands over to that release's own, through its launcher.
- **The terminal and the page run the same command.** A server starts it with `startUpgrade()` (`train/upgrade-start.mjs`):
  detached, and under systemd in a scope of its own, because a unit's restart ends every process of its control group. The
  run moves the hub at its end, which restarts it, and the run goes on.
- **It exits** 0 when no deployment failed (one that waits is no failure), 1 when one failed, the hub's move did, or the run could not start, 2
  on a wrong option or a `--pin` that was refused or not agreed to, and 3 where another run is live or `--pin` finds something running.

What it does for each deployment, what it leaves for you, and the record it keeps are in
[Every deployment of this machine](updating.md#every-deployment-of-this-machine-2675).

**Which Node the link names.** Two rules, by who moved it last:

| What ran last | The link names the Node of |
|---|---|
| `install.sh`, a full install | the newest **installed** release, whatever a deployment runs |
| `rt upgrade`, after a deployment's activation | the newest release that is installed **and run by a deployment here**, which may be an older one |

`rt check`, `--release-only` and an update that failed leave it as it was.

### The launcher's own update, and old releases removed (#2679)

At its end `rt upgrade` does two more things. Neither is ever the upgrade's failure: what stops one is a line.

- **The launcher.** After a run that passed, `~/.local/bin/rt` and `~/.local/bin/rational-trains` are replaced by the
  release's `bin/rt` where its number (`launcher=` in the file, `launcher` in `rt version`) is higher: written beside, then
  renamed, so a shell that is running the old file reads on in it. A file without the launcher's marker line, a link, and a
  name that is not there are left alone.
- **`rt prune`**, after a run in which no deployment failed. It removes the installed releases and Nodes that nothing on this
  machine uses. Run it by hand at any time; `--dry-run` names what would go, and why each other one stays.

```
$ rt prune --dry-run
kept release 0.8.9: before shop's 0.8.10
kept release 0.8.10: shop runs it
kept Node 24.24.0: release 0.8.9 names it
would remove release 0.8.8 (/home/<you>/.local/share/rational-trains/versions/0.8.8)
--dry-run: nothing was removed
```

**What it keeps:**

| Kept | Read from |
|---|---|
| the release each scheduled deployment runs, and the Node its copy names | its dispatcher's worktree |
| the one before it: the release that ran before, and the newest installed one older than what runs now, which a rollback goes to | `rt upgrade`'s [record](updating.md#the-record). Where the record does not say what ran before, as after an update by hand, **every** older release stays until the next `rt upgrade` |
| both releases of every upgrade on record, so one that waits, failed or was stopped can go on | the same record |
| the newest installed release | `versions/` |
| the one the Factory Center's hub runs from | `factory-hub-service.json` ([Where the hub runs from](machine-state.md#where-the-hub-runs-from-2676)) |
| the release and the Node `rt prune` itself runs from | its own process |
| every Node a kept release names, and the one the `node` link leads to | each `manifest.json`, the link |
| a folder a live process has as its working directory or its program, or that one of its arguments leads to, through a link too; and a release it names, as `--to v0.8.9` does | `/proc`, or `lsof` and `ps` on macOS |

**Unknown is never unused.** A deployment's release, the link, a manifest, a record or the process list that cannot be read
stops the prune with nothing removed, names it, and exits 1. A process that the system does not let its own user read, such as
`systemd --user` or an `ssh-agent`, is judged by its command line: a Node or a shell among them stops the prune, and any
other is passed over, so a working directory of such a program is not seen.

**How it removes.** It holds `upgrade.lock`, the activation's lock and the installer's `install.lock`, so it never meets an
upgrade, an activation, an install or a fetch; where one runs, it removes nothing and says so. Each folder is renamed into
`~/.local/share/rational-trains/pruned/` first. Then the processes are read again, a folder that one of them has just begun to
use goes back with its Node, and the rest is deleted. The next prune finishes what a killed one left in `pruned/`, by the same
rule (`half-<name>` there is a folder whose deletion had begun, which never goes back), and takes over the lock of an install or a prune that is gone.

Only real folders with the names the install lays (`versions/<release>/` with its `manifest.json`, `runtimes/node-<version>/`
with its `bin/node`) are looked at. Anything else there, a link included, stays as it is.

## The pin replaces the committed copy (step 3, #2444)

**Step 3 takes two releases.** 0.8.11 (#2454) is built: every tool of the system knows a [pin](../glossary.md#pin), and every product with a
committed copy runs as before. 0.8.13 (#2767) brings the command that moves a product, `rt upgrade --pin`
([What it refuses](#what-the-move-to-a-pin-refuses-2829)), and starts every new product on a pin
([A pin or a committed copy](setup-wizard.md#a-pin-or-a-committed-copy-2830)). A dispatcher from before
0.8.11 stops at a commit that holds only a pin, so 0.8.11 has to be on every machine first.

The repository only needs to say **which** release it runs, as `packageManager` or `.nvmrc` do for their tools.

- **`rational-trains.pin`** at the product's root holds the release (`v<x>`), its artifact digest
  (`sha256:<manifest>`) and its source. An update's pull request changes the pin, the settings migrations and the
  train templates. It becomes small enough for an [operator](../glossary.md#operator) to read. An update and a rollback of a
  pinned product work this way from 0.8.13 on (#2825, [A pinned product](updating.md#a-pinned-product-2825)); `pinFor` in
  `train/update-pin.mjs` makes the pin from an installed release.
  - **Three keys, each once** (#2747), written in this order:

    | key | shape | what it names |
    |---|---|---|
    | `RT_PIN_RELEASE` | `v<x.y.z>`, or `v<x.y.z.w>` for a hotfix or a cart | the release |
    | `RT_PIN_MANIFEST` | `sha256:` and 64 lowercase hex digits | the digest of its artifact's `manifest.json` |
    | `RT_PIN_SOURCE` | `owner/name` | the repository that publishes it |

    ```
    RT_PIN_RELEASE=v0.8.11
    RT_PIN_MANIFEST=sha256:<64 hex digits>
    RT_PIN_SOURCE=rational-delivery/rational-trains
    ```

    A line is `KEY=value`, with no space, quote or note in it; blank lines and lines that open with `#` pass. A key that is
    missing, repeated or unknown, or a value of another shape, is refused, the key named and the value never shown.
    These are keys of this file alone, never settings.
  - **One reader:** `lib/pin.mjs` reads and checks it, in a checkout or at a commit, and writes its text. A commit git
    cannot read is an error, never "no pin".
  - **`installationOf()`** in `lib/system-root.mjs` says what a folder holds: the system's own tree, a pin or a copy. A
    pin wins over a `rational-trains.copy` left beside it.
- **`rational-trains/` is laid, never committed.** `rt` lays it from `versions/<pin>/`, checks it against the manifest, and
  `.gitignore` names it ([How a release is laid](#how-a-release-is-laid-2749)).
  - **Its files are copies, never hard links** (the owner, 2026-12-25). A linked file is one file with the installed release's,
    and most programs write in place, so one edit in a laid folder would change that release for every product on the machine.
  - These are real files, not a symlink. Node resolves a module through a symlink to its real path, so a module that
    walks up to `.git` from its own path would find the install folder in place of the product.
  - With real files, each of the 515 `node rational-trains/…` calls in the instructions and skills keeps working
    unchanged.
- **Where it is laid:** at any `rt` call in a checkout or worktree whose laid folder differs from its pin; by the
  session hook, in the primary checkout and the session's worktree
  ([The release SessionStart lays](machine-state.md#the-release-sessionstart-lays-2764)); and where the dispatcher, the conductor or a lane cuts a worktree. A worktree on a train branch lays
  the train's pin, so a train finishes on the release it started on, with no lock on the machine.
- **The schedule runs `rt`.** The dispatcher's schedule line calls `~/.local/bin/rt tick …` in place of a path inside
  the copy. The activation that brings the pin rewrites the line, and a rollback below 0.8.11 writes the older one back
  ([The schedule follows what the worktree holds](train-dispatcher.md#the-schedule-follows-what-the-worktree-holds-2765), #2765). The shared schedule reader and writer
  (`train/watch/schedule-line.mjs`) read both the legacy line and the launcher's, with the checkout named on it, and
  the readers installed on their own (the hub's deployment discovery, the watchdog) move in the same migration,
  keeping the deployment, environment, cadence and log paths. Tested on Linux and macOS (G6). <!-- the grill of 2026-12-14, verified -->
- **The move off the committed copy** is one pull request, made by `rt upgrade --pin` from 0.8.13 on (#2829,
  [To a pin](updating.md#to-a-pin-2829)). It takes `rational-trains/` out of git, adds the pin and the ignore line, and lays the
  folder before the merge, so nothing runs without it. It refuses while a CI call is a blocker
  ([below](#who-calls-the-folder-from-outside-2759)), and for each reason in [What the move to a pin refuses](#what-the-move-to-a-pin-refuses-2829).
  `rational-trains.copy` stays readable for one release window, then goes.
- **The way back** is `rt upgrade --unpin` (#2828): the committed copy and its record again, at the release the pin names
  ([Back to a committed copy](updating.md#back-to-a-committed-copy-2828)).
- **`rt prune` keeps every release a pin names** (#2755), in any worktree of a deployment's checkout, and removes nothing
  where a pin or the list of worktrees cannot be read.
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
  Each caller has its route in [the table below](#who-calls-the-folder-from-outside-2759). A product's CI that calls a path
  in `rational-trains/` gets a step that installs and lays the release.
- **The test bundle carries the release (G7, #2753).** Git lists no file of an ignored folder, so `ci/lib.sh`'s `pack_source`
  takes the release's files from the laid folder, once `rt` has laid it and checked it against the pin. With no such
  release the run stops before anything goes up ([Tests in the cloud](../../instructions/cloud-tests.md)). <!-- the grill of 2026-12-14, verified -->
- **The system's own repository is unchanged**: it runs its own tree.

### How a release is laid (#2749)

```
$ node rational-trains/lib/lay.mjs --root /home/<you>/code/product
2 of the files in rational-trains/ differed, and are laid again as release 0.8.11 has them:
   changed rational-trains/train/gate.sh
   added rational-trains/notes.md
/home/<you>/code/product/rational-trains is release 0.8.11 now: 1 written, 1 removed
```

`lib/lay.mjs` is the one writer of a laid folder: `lay(root)` for the system's code, the command for a shell. Where the folder
is not there yet, run `rt lay`, or the command from an installed release, `~/.local/share/rational-trains/versions/<v>/`, with `--root`.
With no `--root` it takes the checkout it lives in.

| Exit | When |
|---|---|
| 0 | the release was laid, or was there already, or the checkout has no pin; its line says which |
| 1 | it failed, or refused |
| 2 | a wrong option, or `--root` names no folder |
| 3 | with `--no-fetch`: the release is not installed on this machine, and nothing was downloaded |

**The check** is `laidCheck()` in `lib/laid.mjs`. The laid folder carries the release's own `rational-trains/manifest.json`. That
file's sha256 must be the pin's and its `version` the pin's release, and then every file must be as the manifest has it, with none missing
and none beside them. So it needs no installed release, no network and no git, and a checkout in the cloud can be checked too. `node_modules` and the
files `cloud-test.sh` adds are not counted, and stay: its records, and in a tree with no git the static adapters that
`ci/static-adapters.json` names. Executable bits are not in the manifest: a lay sets them, the check does not
read them.

**An edit in a laid folder does not last.** The next lay puts the release's file back and names what it replaced or removed, 20
files at most. When the pin moves to another release, only the files that differ from the release laid before are named.

**The order.** A folder that passes the check is left alone, with no lock and nothing written. Otherwise:

1. It takes the lock, `rt-lay.lock` in the checkout's own git folder, a linked worktree's in its own, and checks again. It waits a
   minute for another lay. A move of the checkout (`moveLaid()`, the activation's way back, the session hook's merge) takes the same
   lock where a side of it has a pin, so none runs under a lay that writes (#2800).
2. It fetches the release with `bin/install.sh --release-only` where it is not installed, and waits while another install runs.
3. It reads every file of the installed release and holds it to the manifest, looks at the checkout again, then lists what to write and
   what to remove.
4. Only then does it write: the folder's manifest goes first, then what the release does not have, then each file is written beside
   its place and renamed over it, and the manifest comes back last. A lay that was killed leaves no manifest, so the next one
   finishes it.

**What it refuses**, each in one line with its remedy, and the folder stays as it was:

- a folder git tracks (a committed copy), and one git does not ignore: the line for `.gitignore` is `/rational-trains/`;
- a checkout whose own pin is not the one it had when the lay began: it moved on, or its product was uninstalled. The line names both
  releases; run the lay again, and it goes by the pin as it is then (#2800);
- a symbolic link anywhere in the folder, or the folder itself being one. A link that appears during the write stops the lay, which the
  next one finishes;
- a pin with one release's number and another's digest: the line names both (#2800);
- an installed release whose manifest is not the pin's, or with a file that is damaged or gone;
- a release that is not installed and comes from another source than `rational-delivery/rational-trains`, the only one the
  installer reads;
- the system's own checkout.

The first three are asked at the start and again after each wait, for the lock and for the download.

### Who calls the folder from outside (#2759)

A laid folder is not in a fresh clone, so whatever calls a path in `rational-trains/` needs the folder laid first. This is every
caller of the paths in `ci/public-paths.json`, by [kind](public-paths.md), and what lays the folder for it:

| Who calls | Kind | Its route to the folder |
|---|---|---|
| a person, with `rt <command>` | `command` | the launcher, `~/.local/bin/rt`, lays the pin's release, then runs the command (#2750) |
| a person or an agent, with `node rational-trains/…` from a skill, an instruction or a template | `command`, `bin` | the laid folder: the session hook lays it in the primary checkout and the session's worktree (#2764), the dispatcher and the lanes in each worktree they cut (#2752) |
| the product's `package.json` scripts and Dockerfiles | `command`, `bin` | the laid folder of the checkout they run in |
| the product's type check, over `ci/flag-context.mjs` | `product` | the laid folder |
| the product's own CI | `ci`, `command` | the lay step ([below](#the-step-a-products-ci-needs)) |
| the test, flow and sweep bundles | `command` | `rt` lays and checks the release before the bundle is packed (#2753) |
| the two scheduled builds in Google Cloud | `command` | their own `lay` step, after the clone (#2757) |
| the reviewer's image | `image`, `unit` | built from the laid folder, each file checked against the pin's manifest (#2754) |
| the installed watchdog | `watchdog` | none: its files are copies outside the checkout and import nothing of the system |
| the tools a file starts by its path, such as `lib/settings.mjs` | `spawn` | the laid folder beside the file that starts them; the launcher starts an installed release's own |
| the dispatcher's schedule | `unit` | the launcher, `rt tick --checkout <worktree>` (#2763, #2765); a worktree that pins a release older than 0.8.11 keeps its `dispatch.sh` line |
| the pre-push hook | `command` | the pushing worktree's laid folder, else that of the checkout which installed the hook |
| the plugin's MCP server | `spawn`, `command` | the primary checkout's laid folder; it says to run `rt lay` where nothing is laid (#2755) |
| an agent session on another machine, with no `rt` | `command` | a line in the product's `AGENTS.md`, which 0.8.13's move adds |

### The step a product's CI needs

An update never edits a product's workflows, so the product's people add the step, and they add it **before** the move. With no
pin in the checkout the step does nothing, so it can be merged today, beside the committed copy.

```
$ node rational-trains/ci/pin-callers.mjs
blocker  .github/workflows/ci.yml:31  no lay step comes before it in its job
notice   package.json:12  a script runs where the folder is laid; a CI job that runs it is not found by reading, so look for one
1 blockers, 1 notices, 0 ready in /home/<you>/code/product
```

Under these lines it prints the step (`laySnippet()` in `lib/pin-line.mjs`). Paste it as it is, as a step of its own after the
checkout, in each job that calls the folder; it needs `curl`, `tar` and Node 24. For GitHub Actions:

```yaml
      - uses: actions/checkout@v4
      - name: Lay Rational Trains
        run: |
          <the step>
      - run: node rational-trains/ci/copy-integrity.mjs --check
```

In a Cloud Build step's `args` write each `$` of it as `$$`.

**What it reads**, of the files git tracks: `.github/workflows/`, `.github/actions/`, `.gitlab-ci.yml`, `.circleci/`, each
`cloudbuild*.yaml`, `.yml` or `.json`, each `Dockerfile*`, and the `scripts` of each `package.json`. The files of `rational-trains/`
itself are the system's and are left out.

| It says | When | Exit |
|---|---|---|
| `ready` | a CI call, and the lay step is sure to have run before it: the same job, the same checkout, above the call | 0 |
| `notice` | a script or a Dockerfile, or a trigger's path filter, which matches no change in an ignored folder | 0 |
| `blocker` | any other line of a CI file that names the folder | 1 |

It exits 2 on a wrong option, or for a folder git does not read.

**A call is a blocker until the order is proven**, and the line says what is missing:

- The lay step comes later, stands in another job, is only in a comment, or was changed.
- The lay step may be skipped (`if:`, `when:`), or may fail while the job goes on (`continue-on-error`).
- The lay step runs in another folder than the call, or the call's script changes folder first.
- The checkout is cloned, cleaned or moved to another commit between the two.
- The call runs after a failure too (`always()`), so the lay step may never have run.
- The file shares parts of jobs (anchors, `extends`), or the call's own step is written on one line in braces. A step in braces between the
  lay step and the call is read for what it does to the checkout: `- { uses: actions/checkout@v4 }` there counts as moving it.

Where the order cannot be read, put the step at the top of the same script as the call. That is read, but for a script with a YAML anchor in it, and
in `.gitlab-ci.yml`, where the job's `before_script` runs first in the same shell, for two more:

- What that `before_script` is may come from another job or file (`extends`, `include`, an `inherit` that is shared): give the job a
  `before_script` of its own.
- A `before_script` in the file changes folder, and another job may run the call's script after it, since it extends the job or refers to it:
  give the call a job of its own, which nothing extends or refers to.

**What it cannot see**: a CI job that runs a `package.json` script which calls the folder, a path built from variables, a file another one
includes from elsewhere, and what an action does inside. Look for these by hand.

`rt doctor` shows the blockers as a warning while the product holds a committed copy. The move to a pin, 0.8.13's, refuses while one is left.

### What the move to a pin refuses (#2829)

`rt upgrade --pin` asks all of this before it begins, and changes nothing where one is refused. It prints every refusal at once, each with the
command that clears it. `node rational-trains/train/pin-ready.mjs`, in the product's checkout, prints the same list at any time and changes
nothing (#2826).

| It refuses | What clears it |
|---|---|
| a product that is pinned already, or the system's own checkout | nothing to move. A pin goes from release to release by `rt upgrade` |
| a deployment that this machine's schedule does not run | `dispatch.sh --install` in the primary checkout, or run the command on the machine that runs it |
| a schedule that could not start `rt tick`: no launcher, or no Node on its `PATH` | what the line names |
| an installed launcher older than the release's | `rt upgrade`, or the release's installer |
| `origin/main`, the dispatcher's worktree or the primary checkout on another release than the one that asks | the one command it names: `rt upgrade`, the update, or the catch-up |
| an update's machine step, or an activation, that has not ended | the update's `--machine` step |
| a copy on `origin/main` that differs from its record | take each edit out of `main`, or into the system, by a pull request |
| a copy from another source than the public one, its release not installed here | the release's installer |
| a copy whose record names other files than the release installed here: a fork's of the same number, or an edit that was recorded | the copy's own release put in the folder the line names, or the difference taken out of `main` by a pull request |
| a CI call on `origin/main` that no lay step is proven to run before | [the step above](#the-step-a-products-ci-needs), merged first |
| a nightly job in Google Cloud whose saved build lays nothing, or that could not be read | save the job again, or sign in to Google Cloud |

Where something runs here, a train or a tick, the product is ready but the move waits: the command exits 3, and is run again later.

The copy, its source, its release and the CI calls are judged a second time, on the commit the trial starts from. An edit that reached
`main` in between is refused there and stays as it was.

**A move that is begun is asked none of this.** Its open pull request, or a pin that is on `main` already, is gone on with, so a pin that is there
never keeps the command from finishing.

## One channel for the skills (step 4, #2445)

- **`rt skill <name>`** prints the pinned release's `skills/<name>/SKILL.md` and its folder, for the checkout it runs
  in ([as built](#a-skills-text-2864), #2864).
- **A pointer skill** carries only the name, the description (which tells the agent when to use the skill) and one
  line: run `rt skill <name>` and follow what it prints. `lib/skill-pointers.mjs` lays the pointers in two places, and
  the machine step rewrites them when a release changes a description:
  - into `~/.agents/skills/`, the shared folder that Orca and the `skills` CLI link into every agent they detect
    (Claude Code, Codex and others);
  - into the Claude Code plugin.
- **The second channel retires.** The plugin keeps the pointers, the session hook and the status line, and each of
  them calls `rt`. Its marketplace pin and `plugin-refresh.mjs` stay for one release window, for copies from before
  step 3, then go ([The plugin follows its pin](updating.md#the-plugin-follows-its-pin-950)).
- **The Versions preamble is gone since 0.8.14** (#2868), one release window before the pin it was to go with. It was about 200 words at the
  head of every skill, which compared the plugin with the copy. A plugin of 0.8.14 lists pointers alone, and an older one carries its own texts, with
  their preamble, so nothing needed it any longer. One sentence in each skill's **Needs** stands in its place:
  - the text is followed only from the checkout's own `rational-trains/skills/<name>/` (`skills/<name>/` in the system's own repository), its
    copy in `.claude/skills/`, or the folder `rt skill <name>` names;
  - loaded from anywhere else, as `claude --plugin-dir` loads one, it runs nothing but `rt skill <name>` and hands over to what that prints. With
    no `rt`, or one too old for the command, it hands over to the checkout's own file. Where neither gives a text, it stops;
  - `rt-setup` alone goes on from any folder, and only where the product has no release yet: that is how a new product starts from the plugin's
    own folder.
- **The checks follow (G9).** `lib/plugin-version.mjs` still compares the plugin with the copy, and the setup and the
  deployment check read the plugin's registration. Deployment validation, setup and train admission stop requiring
  version equality for a pointer plugin serving pinned products, keep the marketplace registration and
  duplicate-skill checks where they apply, and keep the legacy checks for copies from before the pin. Tested: pinned
  products on different releases sharing one pointer plugin during the window. <!-- the grill of 2026-12-14, verified -->

## The Orca adapter (step 5, #2446)

**Built:** the plugin, its worker and its status bar item (#2872), its panel (#2873), and the offer of it in the setup and
the upgrade (#2874).

**The Orca plugin `rational-trains`** is the folder `orca/` of the system's repository, so it comes with every release.
It needs Orca 1.4.248 or newer, and a person approves it once: it asks for its own settings and its own secrets, and
nothing else. It cannot type into a terminal, start an agent or read a workspace.

- **The worker** (`orca/src/worker.mjs`) reads the hub's [`/viewer.json`](operations-center.md#one-small-answer-for-a-viewer-viewerjson-2871)
  once a minute, and after a failure 2, 4, 8, then 10 minutes later. It starts no process: the hub has already read
  every deployment of its machine, so the plugin works from a Windows app over WSL, and from another machine, alike.
- **The status bar item** says 🫵 and the count while something waits for a person, else the running train, else
  "<v> ready". What cannot be read is a muted mark, its reason in the tooltip. Only a live reading fills it: what an
  old one held, or an obsolete deployment's, is in the tooltip alone, and with nothing live to show the mark is muted.
- **The panel** (`orca/src/panel.mjs`), in the right sidebar, is drawn by Orca from its own components. It has no
  network: it asks the worker, and hears from it after each read. From the top:
  - a block for each deployment: its name, what waits, the running train with its cars done and of, when its snapshot
    was written, and "<runs> → <v>" where a release is ready. What was not read says why, and with no deployment the
    panel names `rt setup`;
  - its two buttons, which open the browser. **Open** is the project's page, `<hub>/d/<id>/`. **Update** is
    `<hub>/d/<id>/#upgrade`, the [screen with the one button](operations-center.md#one-button-for-the-machine-2677). Both
    addresses are built from the hub's own, never from the `url` in a deployment's row;
  - the hub's address, which goes to the plugin's settings, and its token.

**The plugin starts no upgrade.** The plan of 2026-12-14 had it open a terminal with `rt upgrade`. That is right only
where the terminal's machine and account are the hub's, which a Windows app over WSL or a forwarded port cannot
prove, and it needs the right to type into terminals. The hub's screen does the same, on the right machine, from
every viewer (the owner's go on #2455).

**The token** is for a hub behind a sign-in. The panel's field is emptied as it is given, and the worker puts it into
Orca's encrypted secrets under that hub's address, so a hub at another address never gets it. After that the panel says only
"A token is kept", with **Remove**. It is not kept for, or sent to, a plain `http` address on another machine.

**The offer** (`train/orca-offer.mjs`, #2874). The setup's last words and `rt upgrade`'s summary name the one command,
`orca plugin install <folder>/orca`, where Orca is on the `PATH` and lacks the plugin or has an older one. The folder is
the product's `rational-trains/` in the setup, and the installed release in the upgrade.

- **It installs nothing and approves nothing.** It runs `orca plugin list --json` alone, for ten seconds at most. Orca
  itself shows what the plugin asks for, and the person approves there.
- **The plugin is optional**, so whatever is not read is silence: no Orca, one that fails or hangs, a list that is no JSON.
- **On Linux the command is `orca-ide`**, looked for first. An `orca` there may be GNOME's screen reader, a Python
  script, which is never started.
- **From WSL, with Orca on Windows**, Orca's launcher lists the plugins but refuses to install a folder. So the line is
  for a Windows terminal, with the folder as `wslpath -w` names it, `\\wsl.localhost\<distribution>\…`.
- **On another machine** nothing of ours runs, so a person installs from a clone. Orca takes a repository's root or a
  folder on the disk, and `orca/` is no root:

  ```
  git clone --depth 1 --branch v<version> https://github.com/rational-delivery/rational-trains rational-trains-<version>
  orca plugin install ./rational-trains-<version>/orca
  ```

**What is checked, and how.** `ci/test/orca-worker-2872.test.mjs` and `ci/test/orca-panel-2873.test.mjs` run the
plugin over a stand-in for Orca, and `ci/test/orca-offer-2874.test.mjs` the offer. `orca plugin check orca` draws the panel in every state of
`orca/src/panel.check.mjs` with Orca's own checks. It is run by hand, since Orca is not in the cloud's image.

**What Orca offers that the plugin leaves alone:**

| Orca | Why not |
|---|---|
| `~/.agents/skills`, linked into every agent Orca detects | the pointer skills of step 4 use it, with no code of Orca's; a plugin cannot add skills ("reserved, not buildable yet") |
| `terminal.create`: a terminal with a command running | the plugin starts nothing (above) |
| palette commands | the panel's buttons lead to the same pages |
| automations: agents started on a schedule while Orca's runtime runs | the factory must run with Orca closed, so the tick stays on cron and launchd |

The adapter knows nothing of the factory's versions: the hub says which release is ready. So a new host is one more
thin adapter over the same answer, never a third channel to keep at one version. The full train pane (#2347) can take
the panel's middle, on the same data. Orca's workers as a lane's executor are a separate question, for
[the executor contract](executor-contract.md); this page moves the factory's delivery, not its conductor, which still
leans on Claude Code.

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

Until 0.8.13 moves a product to its pin, its record is still the committed copy.

## The steps, cheapest first

| step | issue | what the operator gets |
|---|---|---|
| 1 | #2442 | the install in one line; Node comes with it; no checkout of the system |
| 2 | #2443 | on top of Clear Upgrade's screen and catch-up: the release fetched in the background; one button or `rt upgrade` for every deployment |
| 3 | #2444 | the copy leaves the repository; an update is a pull request of a few lines |
| 4 | #2445 | one channel: no plugin pin, no **Versions** preamble |
| 5 | #2446 | the factory in Orca's sidebar and status bar, and the way to the upgrade from there |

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
