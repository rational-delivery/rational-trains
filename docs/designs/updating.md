# Updating Rational Trains

> **Status:** built · **Issue:** #183

For a person whose repository holds a copy of Rational Trains (a `rational-trains/` folder and a
`rational-trains.copy` file at its root). One command updates every deployment on your machine to the newest release:

```bash
rt upgrade --all
```

- **Each product gets a pull request of its own.** It is merged for you only where you allowed that
  ([With nobody at the terminal](#with-nobody-at-the-terminal-2673)). Otherwise the command ends with `waiting for your merge
  of PR #N`: merge it, then run the command that line names.
- **A deployment with a train running waits**, and the next one goes on. A failed one is named with its log and the command
  that goes on. Run again, it takes only what is left.
- `rt upgrade --all --dry-run` first says what it would do. In a product's checkout, `rt upgrade` takes that product alone.
- The Factory Center's **Update to `<v>`** button runs the same command
  ([One button for the machine](operations-center.md#one-button-for-the-machine-2677)).

What it does in each deployment is in [Every deployment of this machine](#every-deployment-of-this-machine-2675). With no
`rt` on the machine, install it with one line ([How to install](binary-install.md#how-to-install-2669)).

**The rest of this page is what `rt upgrade` runs in each deployment**: `update.mjs`, which you can also run by hand for one
product, with no `rt`. Every `node rational-trains/…` command below runs from your product's checkout, on Linux or macOS (on
Windows, WSL).
A copy older than 0.7.9 has no `update.mjs`: reinstall it, or remove the system, by
[Removing or reinstalling Rational Trains](removing.md).

## Before you start

For `update.mjs` by hand. `rt upgrade` waits for a running train by itself and brings its own Node.

- No train runs and no release runs on this machine. `node rational-trains/lib/files.mjs --what-runs` says
  `nothing runs here: no tick, no train, no release` when you may go.
- `gh` is signed in: `gh auth status`. With a [GitHub App](code-host/github-app.md) too: the system's releases are read
  with your login, and the rest is [the App's](#with-a-github-app-2967).
- Your product's `rational-trains.env` is in place, as it is for a train.
- This machine runs **Node 24 or later**: `node --version`. On Node 22, read [Node 24 first](#node-24-first)
  before you update to 0.7.14 or later.

## Two channels: the plugin and the copy (#778)

A product with the plugin installed (the wizard's plugin step, #763) gets the system by **two channels**: the plugin
(the skills, as [pointers](#what-the-plugin-holds-2866) from 0.8.14 on, and the status line) from the marketplace, and the copy `rational-trains/` (the dispatcher, the gate, the
queue) from `update.mjs`, a pull request into the product. A plugin from before 0.8.14 holds the skills' texts, and a skill of one version can call a command another
version's copy lacks, so **the repository decides the plugin's version, as it does a dependency's** (#838):

- **The product pins the plugin at its copy's release.** The wizard writes the marketplace source with
  `ref: "v<the copy's version>"` and no `autoUpdate` into `.claude/settings.json`, so a person's plugin never moves by
  itself.
- **`update.mjs` moves the copy and the pin in one pull request.** The new copy's own settings migration (below)
  sets the registered marketplace's `ref` to the release it brings, and the PR carries `.claude/settings.json` beside
  the copy: one reviewed step for both channels. A product that never registered the plugin stays unregistered.
- **After the merge, the plugin follows the pin by itself** (#950): the next session start that moves a person's
  checkout to `origin/main` starts the refresh in the background, and the session says to restart; the machine step
  of an update or an activation refreshes every Claude account of the machine. A person with the plugin and no
  session hook runs `node rational-trains/lib/plugin-refresh.mjs --refresh` once; the update's summary says both,
  in "What your teammates do" where this machine's own hook does not follow, since `RT_PRIMARY_FOLLOWS_MAIN` is each
  machine's own setting and never a teammate's (#1045), apart from "What is left for you", this machine's (#2073). Until then the reading below says the copy ahead, and the gate waits on a new train
  ([A train keeps its versions](#a-train-keeps-its-versions-780)). None of that holds a product whose plugin has pointers: the summary has no
  line for the teammates' plugin, and no train waits for it (#2867). How the refresh works:
  [The plugin follows its pin](#the-plugin-follows-its-pin-950).
- **`autoUpdate` is a personal choice only**: a person may turn it on for the marketplace in their own Claude Code
  (`/plugin`, the marketplace's settings), never in the product's committed file. Their plugin then tracks the
  marketplace's newest release, so it can run ahead of the copy: inside the copy's minor line it passes, past it the
  gate waits, as on any plugin ahead (below).

**One reading of both**, `lib/plugin-version.mjs`: the plugin's version from its manifest
(`.claude-plugin/plugin.json`), the copy's from `rational-trains/VERSION`. `rational-trains.copy` says only that the
folder is a copy; the reading never writes it. It guards a skill's text from another release's commands, so the versions
matter **only for a plugin that holds texts**; one of [pointers](#what-the-plugin-holds-2866) serves every release (#2867). Its answers, and its exits:

| reading | exit | the line |
|---|---|---|
| equal | 0 | `the plugin and this product's copy are both 0.7.20` |
| not applicable: no recorded copy, no plugin installed for this product, or the system's own repository | 0 | `not applicable: <why>` |
| a plugin of pointers of another release, older or newer (#2867) | 0 | `the plugin is 0.9.0 and this product's copy 0.8.14: fine, since the plugin holds pointers and no skill's text, so each skill comes from the release this product runs` |
| the plugin ahead, inside the copy's minor line (#950) | 3 | `the plugin is 0.7.21 and this product's copy 0.7.20: a newer product on this account holds 0.7.21, inside the 0.7 line this copy admits: follow this skill's text in the copy, …` |
| the plugin ahead, past that line | 1 | `the plugin is 0.8.0 and this product's copy 0.7.20: 0.8.0 is past the 0.7 line this copy admits: update the copy (node rational-trains/train/update.mjs --to v0.8.0)` |
| the copy ahead | 1 | `the plugin is 0.7.20 and this product's copy 0.7.21: update the plugin to the pin: the next session start that moves this checkout to origin/main does it, then restart the session; without the session hook, node rational-trains/lib/plugin-refresh.mjs --refresh` |
| a version not read | 2 | its cause and its repair: a copy from before `VERSION`, a malformed version, a manifest missing |
| the installation not read | 2 | `claude plugin list` failed, timed out or printed no JSON list: its cause, and the listing to run |

The three rows of a plugin ahead or a copy ahead are for a plugin with texts. A version missing or malformed is never read as equal, and a
listing that failed is never read as no plugin.

**Which plugin is one of pointers** (#2867) is told by what is installed, never by its version: Claude Code's record of the installation
(`claude plugin list --json`), and, in the folder it names, the marketplace's entry, which lists `plugin/skills/` folders alone. A folder given
by `--plugin-dir` has no such record and lists the texts, so it keeps the rules of a plugin with texts, whatever its entry says.

**The floor is 0.8.14** (`POINTER_READERS_SINCE` in `lib/plugin-version.mjs`): a product runs its own release's reader, and an older one knows no
pointers. Beside a newer plugin it passes inside its minor line, and outside it its gate waits until the product is updated. So one plugin for
the whole account is for a machine whose every deployment is at the floor.

**Where the plugin is found.** A skill of a release before 0.8.14 passes its own root (`--plugin-root '${CLAUDE_PLUGIN_ROOT}'`, as Claude Code
substitutes it). Outside such a skill (the deployment check, and the gate) there is no such root: the reading runs
`claude plugin list --json` from the product's folder, bounded to 20 seconds, only where a settings scope enables
`rational-trains@rational-delivery` (the account's `settings.json`, the product's `.claude/settings.json` or
`.claude/settings.local.json`, or one of them that does not parse), since Claude Code loads no other, for the account `CLAUDE_CONFIG_DIR`
names (`--config-dir <folder>` sets it), and takes the enabled `rational-trains@rational-delivery` installation that
serves this product: a local or project scope whose project is this product before the user scope; another
product's project scope never counts. It reads the manifest where that installation loads from.

- **No skill runs the reading since 0.8.14** (#2868): its **Needs:** line sends a text loaded from another folder to the product's own release
  ([One channel for the skills](binary-install.md#one-channel-for-the-skills-step-4-2445)). An older plugin's skill still does, as its first
  step. On exit 1 or 2 it says the line in one
  sentence and stops, since it would run the copy's commands; `rt-setup` says it and goes on, since installing and
  checking are how a copy is mended. A car of a moving train passes `--train <the train issue>`: exit 3 means that
  train was admitted on this copy, and the skill follows the copy's own text ([A train keeps its
  versions](#a-train-keeps-its-versions-780)).
- **The deployment check** has the item `the plugin's version beside the copy's`: green when equal, a plugin of pointers or not
  applicable, red with the line on a skew or a version not read, a warning when the installation could not be
  listed (the gate holds a new train on it). On an update's trial branch (`rational-trains/v<version>`) the copy
  ahead of the plugin is ➖, not red: the trial lays the copy first, and a user-scope plugin follows it only once the
  update merges (#909).

## The plugin follows its pin (#950)

Claude Code's own plugin update never follows the ref a marketplace source names, so a pin moved by `update.mjs` reached
nobody's plugin until each person moved it by hand, and the gate waited on the copy ahead until then.
`lib/plugin-refresh.mjs` moves it.

- **`--refresh`** reads the pin from the product's `.claude/settings.json` (the registered marketplace's
  `repo` and `ref`, as the wizard and every update write it), lists every installation of
  `rational-trains@rational-delivery` on the account (`claude plugin list --json`: each project's, local or user
  scope), and, on a pin newer than the newest of them, runs `claude plugin marketplace remove rational-delivery`,
  `claude plugin marketplace add <repo>@<ref>`, then `claude plugin install rational-trains@rational-delivery
  --scope <its scope> --json` for each installation in its own folder (a disabled one disabled again), and reads
  the versions back. One line; its commands and their exits in `plugin-refresh.log` in the state folder.
- **`--to <x.y.z>` where the product pins none** (#2417): a user-only installation with no project pin follows the
  release asked for, on its marketplace's own GitHub repository (`<repo>@v<x.y.z>`), or, for a marketplace that is a
  folder, by re-adding that folder where it holds that release, else nothing moves and the line says why. A pin, where
  there is one, wins. `refreshPlan` is the one command the upgrade screen shows and the catch-up runs.
- **One version per Claude account, the newest pin winning.** A pin older than the account's newest installation
  is left, with the line `left at v<x>: a newer product on this account holds v<x>`. Only `--rollback` moves it
  down, as a rollback's machine step runs it ([Roll back](#roll-back-953)); no session does. A pin equal to the
  newest levels the installations still below it.
- **A plugin of pointers never moves down** (#2867), `--rollback` included: other products of the account use it, and it serves the older release
  as well. The refresh leaves it and the account's declaration as they are, with the line `left at v<x>: a plugin of pointers serves every release
  from v0.8.14 on, so v<y> moves it no lower`. A product with a newer release still moves it up. Only the way back from a rehearsal's repository (below)
  goes down.
- **An account on a rehearsal's repository goes back to the pin's whatever version it holds** (#1047): a
  rehearsal's build may carry the real release's version or a newer one, so neither "already at" nor "left at"
  holds it there; the line ends `, back from <the rehearsal's repository>`.
- **One refresh of an account at a time.** The listing, the removal, the installs and the read-back run under a
  lock in the machine's state root (`plugin-refresh/<digest of the account's real folder>.lock`), shared by every
  deployment; a second refresh waits for it, then reads the account again, so of two products refreshing at once
  the newer pin wins and both projects keep their installation. A lock file uninstall removed while a refresh
  was opening it is not held: that refresh takes the file at the path again (#1047).
- **Each project's settings keep what was there, and what was written meanwhile** (#1047). The removal and the
  installs may rewrite a project's `.claude/settings.json` or `settings.local.json`, so their `enabledPlugins` and
  `extraKnownMarketplaces` are put back as they were, merged into the file as it is then: a permission a session
  saved, or a file it made, during the refresh stays. Two accounts can share a project, so the window from that
  read to the put-back is one at a time on the machine (`plugin-refresh/project-settings.lock`).
- **The registration equals its declaration** (#2592). Claude Code ignores a marketplace registered from another source
  than the `extraKnownMarketplaces` entry that declares it in the account's user settings (`<account>/settings.json`)
  or in the machine's managed ones, and the plugin then does not load. So where the user settings declare
  `rational-delivery` on a repository the pin may move, the refresh writes the pin's `repo` and `ref` into that entry
  before the removal, its other keys kept, and the line says so (`; <file> now declares …`); the put-back keeps it, and
  a refresh that fails puts the entry back as it was before it registers the prior source. The entry carries the ref,
  rather than the refresh refusing, because a refusal would make every release a step by hand, and an entry with no
  ref tracks `main`. A declaration in managed settings at any other source than the pin's, one naming another
  repository, or one that cannot be written makes it refuse in one line naming the file, nothing removed.
- **It reads its own result** (#2592). The read-back, made after the put-back, takes each installation's `errors` from
  `claude plugin list --json` and compares the registration with its declaration: one that does not load, or a source
  that differs, fails the refresh (exit 1) with its error, and what was there is put back. `already at` is said only of
  an account whose installations all load: a damaged one at the pin's own version is laid again, or refused with its
  error.
- **A log it cannot write stops nothing** (#1047): the line ends `; its log <file> not written (<why>)`.
- **A removal deletes every installation from the marketplace**, so each one is laid again, and a failure after the
  removal puts the marketplace's source as `known_marketplaces.json` read it, and every installation, back; a
  project folder that is gone, or goes while the refresh runs, is said and not laid again, and a settings file that
  cannot be put back is said (exit 1) and stops nothing (#2592). A source that cannot be named back stops it before the
  removal.
- **It refuses** where the installed plugin's manifest or the copy's (`.claude-plugin/plugin.json`) declares
  `userConfig` or `mcpServers`, which the removal would delete with it: that move is a person's, by hand.
- **`--check`** says what `--refresh` would do: it lists, and takes no lock, writes no log or other file and runs no
  other Claude command. `--config-dir <folder>` names one account; without it each account folder of the machine
  (`~/.claude` and every `RT_CLAUDE_ACCOUNTS` folder; `~/.claude` with no `CLAUDE_CONFIG_DIR`, as Claude Code's
  default).

Where it runs:

| where | what |
|---|---|
| the session hook, after it moves the primary checkout | the moved copy's `--refresh --config-dir <the session's account>`, detached, so the session never waits; the hook's line says `restart the session to load v<pin>` when the move changed the pin |
| the machine step (`update.mjs --machine`, `update-migrate.mjs --machine`) | `--refresh` for every account folder, beside the skill pointers and the session hook (under an activation the hook alone); `update.mjs --from --to` runs it as `update-migrate.mjs --machine --from --to`, which refreshes too (#1047) |
| the dry machine step (the update's trial, step 4, and `--machine --dry-run`) | `--check`, with the trial's own pin |
| an activation (`train/activate.mjs`) | after its record, from the activated worktree: its rollback puts back each Claude folder's `settings.json`, never a marketplace or an installation, so the refresh runs only once nothing rolls back. The machine step under the activation's lock (`--held`) says so and leaves it. A failed refresh is a line left for a person, never a rollback |

**The window** (#950 G6). With one version per account, a product whose copy is older than another's on the same
account reads the plugin ahead. Inside the copy's minor line (`0.7.x` for a `0.7.20` copy) that passes: the gate
goes and admits the train, the deployment check warns, and a skill's reading exits 3, so it follows the copy's own
text of the skill, whose commands are the copy's. Past that line the reading exits 1 and the gate waits, with the
copy's update as the repair.

## The skill pointers (#2865)

A pointer is a small `SKILL.md` outside every repository. An agent lists it like any other skill, and it says one thing: run
`~/.local/bin/rt skill <name>` in the session's folder and follow what that prints
([A skill's text](binary-install.md#a-skills-text-2864)). So one pointer serves every product on the machine, each with the text of the
release its checkout runs, and a repository without Rational Trains keeps its own skill of the name. `lib/skill-pointers.mjs` writes them: at the machine step, and at a tick that finds one out of step. An activation's
machine step leaves them to the activated release's first tick: a release from before 0.8.14 can roll that activation back, and it would
never take the new pointers away.

**Where they are:**

| folder | who reads it | which pointers |
|---|---|---|
| `~/.claude/skills/` and each `RT_CLAUDE_ACCOUNTS` folder's | Claude Code | the skills of every deployment, but for one whose own settings turn the plugin on ([the skill-loading rule](setup-wizard.md)) |
| `~/.agents/skills/`, made where it is missing | Codex, Orca and the agents Orca links it into | the skills of every deployment |

`~/.agents` is no Claude account: the session hook, the plugin's refresh and an activation's restore never touch it. Where an account's
`skills` folder is a link to `~/.agents/skills`, the two are one place, and it keeps its pointers.

**What one holds:**

- its name, and the description of the newest installed release, else of the first deployment by repository. A release that changes a
  description has it rewritten at the next tick. No repository is named, so a deployment that comes or goes changes no pointer;
- `allowed-tools` for that one command, so the person is not asked at each skill, and for nothing wider. Where `~/.local/bin/rt` is another
  program, both are for `~/.local/bin/rational-trains`;
- what to do where there is no `rt`, or one too old to know `skill` (it exits 2 and prints no skill): read the skill in the checkout,
  `rational-trains/skills/<name>/SKILL.md`, or `skills/<name>/SKILL.md` in the system's own repository. Where neither is there, the pointer
  says that Rational Trains is not installed here and gives the install line; `rt-setup`'s, which is how a new machine starts, asks whether
  to run that line, and on a yes runs it and then its own command;
- that the text's **Versions** step, where a release's text still has one, is skipped: the text and its commands are of one release, so no
  plugin's version is compared with them.

`rt upgrade` renews an older launcher by itself, at the end of a run that passed, and the install line does it too.

**An account whose own `settings.json` turns the plugin on gets no pointer for a skill the plugin carries**, so nothing is listed twice, and
the pointers written there before are removed. What the plugin carries is read from its installation for that user
(`plugins/installed_plugins.json` in the account). A plugin that is turned on brings no skill while it is not installed, while its
marketplace is not registered, or while that is registered from another source than the one declared, which Claude Code ignores (#2592). So
the pointers stay until it loads. This is about the account's own folder: a product's `.claude/skills` copies are listed beside such a
plugin until the account's settings turn their bare names off (`skillOverrides`). The setup's answer `user` writes that
([the account's own settings](setup-wizard.md#the-plugin-for-one-person-2869)), and the pointers' step adds the names of a skill the plugin
begins to list later; the doctor names each skill listed twice.

**Beside a release from before 0.8.14.** Such a deployment knows only the pointers it writes itself, by their marker:

- the new pointers have a marker of their own. The older release's tick, activation and uninstall keep them as they are, and the new
  writer takes the older ones over;
- in an account with the plugin on, the older tick would write each removed pointer back. So they are left while such a deployment is on the
  machine, and the line names it: `7 left beside the plugin until <owner>/<name> (0.8.13) is updated`;
- where only older deployments are left, after a rollback or an uninstall, the new pointers are taken back from every
  folder, and the older release writes its own.

**What is never touched:** a `SKILL.md` without a marker, a link, and another's folder. Each that stands where a pointer would go is
said (`kept: … is not the system's pointer`). Nothing is removed while a deployment of the machine cannot be read, and nothing is written
while an activation holds its lock.

## What the plugin holds (#2866)

The Claude Code plugin's root is the system's whole tree. It holds the hooks (the status line, the panes), the status server
(`.mcp.json`, which hands over to the product's own copy) and **a pointer per skill, never a skill's text**. So its skills are the ones of
the release the session's checkout runs, whatever release the plugin is.

- **The pointers are `plugin/skills/<name>/SKILL.md`**, tracked. `lib/skills.mjs --sync` writes them in the system's own repository, from the
  sources in `skills/`, with the text of [the machine's pointers](#the-skill-pointers-2865). They differ in two things. The description has
  no `(pointer)` label, since the plugin's name already leads its skills. The command is given under both names of the launcher, `rt`
  and `rational-trains`, and how to tell them apart, since one text serves every machine.
- **The marketplace's entry lists them** (`skills` in `.claude-plugin/marketplace.json`, by the same `--sync`). An entry whose source is the
  marketplace's root and that lists skill folders replaces the default `skills/`; `skills` in `plugin.json` would only add to it. So the
  plugin shows the pointers only when it is installed from its marketplace: from a repository's address, or from an unpacked folder
  (`claude plugin marketplace add ./rational-trains`, the offline way in). `claude --plugin-dir` reads no marketplace and lists `skills/`:
  the texts of the very tree it is given, for a developer of the system.
- **The check:** `lib/skills.mjs` fails on a skill with no pointer, a pointer that differs, one with no skill, and an entry that does not
  list exactly the pointers. `ci/plugin-check.mjs` installs the exported plugin both ways under the Claude Code that `package.json` pins, and
  fails unless a session lists each skill once, by its pointer, with the hooks and the status server started.
- **What reads the plugin's skills reads the entry** (`pluginSkills` in `lib/plugin-settings.mjs`): the session's listing, the tokens' count and
  the account's pointers. An entry with no list is a plugin from before 0.8.14, whose skills are `skills/`.

A product's copy or pinned release carries `plugin/` inside `rational-trains/`, as any other part of the release. Nothing there writes it.

## A train keeps its versions (#780)

A person's plugin may move in the middle of a train (a refresh, or their own `autoUpdate`); the copy cannot, since
the updater refuses while a train runs. So a train starts on one version of both, and finishes on the copy it
started on.

- **Before a train's first car, a skew is a WAIT.** `train/gate.sh --train <T> --car <N>` reads both versions
  (`lib/plugin-version.mjs --gate`) after its other reads and before the load's last look and the lane's lease. Only
  equal, a plugin of pointers (#2867), not applicable, or the plugin ahead inside the copy's minor line (#950) goes on; the plugin past that line,
  the copy ahead, a version not read and a listing that failed each wait, the reading's sentence and its command in the `GATE: WAIT (versions: …)` line and the journal's
  `gate_runs` row. `gate.sh --check`, the dispatcher's, reads no versions.
- **The admission is written before the first GO.** After every check and the lease, the gate writes
  `admitted/<T>.json` in the deployment's state folder (the copy's `VERSION` and its record's digest, the car, the
  time), created only where none is, synced to disk before it is linked in place. Neither the train's **State:** line,
  the dispatcher's lock, the running lanes nor the journal admit a train. Where it cannot be written, the gate
  says `GATE: WAIT (admission: …)`, gives no GO, and releases the lane it took for that car (another car's lane is
  never touched). Two first cars at one moment: the first record stays, and the second goes only when it read the
  same copy. A gate stopped after the record and before its GO leaves the train admitted; its next run goes.
- **An admitted train is never held by a skew again.** Each later car's gate says the skew (`still said: …`) and
  goes, as long as the checkout holds the copy the train was admitted on; a copy that moved since waits, with the
  record's file to remove to admit the train on the new one.
- **An older plugin's skill under an admitted train** (`train-review` on a car, before 0.8.14) runs the reading with `--train <T>`. Exit 3: the
  train was admitted on this copy, the plugin moved since, and the skill follows the copy's own text,
  `rational-trains/skills/<the skill>/SKILL.md`, whose commands are the copy's. A resumed session does the same.

**A train that has started and holds no admission, the plugin ahead of the copy.** The dispatcher has set it
`running`, so the updater refuses (`train #<T> runs, since …`). Update the copy in this order:

1. `rational-trains/train/dispatch.sh --pause`, and let a tick that runs finish.
2. End the train's conductor (its tmux session `train-<T>`), then
   `node rational-trains/train/signal.mjs --set-state <T> ready --force`.
3. `rational-trains/train/dispatch.sh --unlock`, then the update the WAIT names
   (`node rational-trains/train/update.mjs --to v<the plugin's version>`), its machine step included.
4. Pull the updated `main` into your checkout, then `rational-trains/train/dispatch.sh --resume`: the next tick
   starts the train's conductor from the updated checkout, and its first car's gate admits it.

## Node 24 first

From 0.7.14 the system needs **Node 24 LTS** (its `package.json` says `"node": ">=24"`), and an update to it
lists that among its breaking changes. From 0.7.14 on, every update and every copy refresh checks the
release's runtime **before it changes a file**: this machine's Node against the release's `engines.node`, then
the release's own SQLite check (`lib/sqlite.mjs`) in a child of that Node. A release this machine does not run
stops there, with nothing changed (exit 2):

```text
What it did:
  ...
  runtime: refused, this release needs Node ≥ 24; this machine runs 22.19.0
What is left for you:
  install Node 24 (nvm install 24; on macOS, brew install node@24), then: node rational-trains/train/update.mjs
```

An update **to** 0.7.14 still runs your copy's own, older tools, which have no such check and would lay it on
Node 22 without a word. **So on Node 22, before you update:**

1. Install Node 24: `nvm install 24`, or on macOS `brew install node@24`. In a new shell, `node --version` says
   `v24.…`.
2. Make it the `node` your trains run too, since the dispatcher's tick does not read your shell. On Linux,
   `dispatch.sh` and the watchdog look in `~/.local/bin`, `/usr/local/bin` and `/usr/bin` first, so link it
   there: `ln -sf "$(command -v node)" ~/.local/bin/node`. On macOS the LaunchAgent runs the `node` that
   installed it: run `rational-trains/train/dispatch.sh --install` again from the Node 24 shell.
3. With a local journal (`RT_GCP_PROJECT=none`), `node rational-trains/train/deployment.mjs --check` reads
   "the journal opens" ✅ with the night's Node named. Then update as below.

A refusal can also name SQLite (`the SQLite journal needs Node 24 LTS: its SQLite is 3.45.1, older than 3.48`):
that Node is built on an older system SQLite, as some Linux packages are. Node 24 from nvm, Homebrew or
nodejs.org carries its own.

## The code's root and the product's root (#2668)

A tool of the system has two roots: **the code's**, the folder that holds its own files, and **the product's**, the
checkout it reads and changes. In a product's copy and in the system's own checkout the second is found from the
first, so no command here names it. An **installed release**, code under
`~/.local/share/rational-trains/versions/<version>/rational-trains/`
([the install](binary-install.md#the-model)), lives in no product, so it is told:

```bash
node ~/.local/share/rational-trains/versions/<version>/rational-trains/train/update.mjs --check --root <your checkout>
```

| What | From which root |
|---|---|
| the modules that run, the system's defaults (`settings.defaults.conf`), the releases it knows | the code's |
| `rational-trains.product.conf`, `rational-trains.env`, the deployment (`RT_DEPLOYMENT`) and the machine files it names | the product's |
| the installed version, the copy an update replaces, the trial's folder beside the checkout | the product's |
| the Factory Center `train/catch-up.mjs` moves the hub to | the installed release that is the newest a deployment here runs (#2676); where it is not installed, the product's own copy or its dispatcher's worktree |
| every command printed for you | the product's: its own copy, `node rational-trains/…`, never the releases' folder |

- **The product is `--root <checkout>`, else `RT_PRODUCT_ROOT`** (`train/catch-up.mjs`: `--repo`, else
  `RT_PRODUCT_ROOT`). The folder you stand in is never taken for it, nor a repository above the release, such as a
  home folder kept in git.
- **With neither, a tool that needs a product refuses**, names both and writes nothing: exit 2 from `update.mjs`,
  `update-changes.mjs`, `update-trial.mjs` and `catch-up.mjs`.
- **One installed release serves several products**, one a run: each has its own version, settings and deployment.
- **A product's own copy serves that product alone**: `update.mjs` and `update-trial.mjs` in it refuse a `--root`
  that is another checkout.

## See what an update would do

```bash
node rational-trains/train/update.mjs --check
```

It changes nothing. It prints where your copy stands, then tries the update in a separate folder and removes it:

```text
installed 0.7.6; latest 0.7.9; target 0.7.9 (<owner>/<repo>)
Needs your action first
  Once Finish update has brought the release here, run this to add ...: bash rational-trains/quality/setup.sh --tables
What changed: breaking, oldest first
  0.7.8 - **...** what works another way now
The rest, oldest first (3 releases)
  0.7.7: 4 changes
  ...
the trial worktree: <folder>/rational-trains-update-<your checkout> (rational-trains/v0.7.9) at origin/main
the settings check: 0 newly ❌, 2 already ❌
...
== Rational Trains update: 0.7.6 → 0.7.9
What needs your action:
  Once Finish update has brought the release here, run this to add ...: bash rational-trains/quality/setup.sh --tables
What changed (breaking, oldest first):
  0.7.8 ... (#N)
What it did:
  runtime: ok (Node 24.11.0 meets ≥ 24; node:sqlite passes lib/sqlite.mjs's check)
  the trial: passed, then discarded (--check): nothing was changed
  the release: v0.5.42.10 (VERSION, apps/web/package.json, CHANGELOG.md, apps/web/src/content/notes.md), through your queue
What is left for you:
  to update: node rational-trains/train/update.mjs --to v0.7.9
```

Read "Needs your action first": those are the steps the releases ask of you by hand, by the reviewed notes the
upgrade screen reads (`HOP_NOTES`, below), each with its command; `none` where this deployment has none (a SQLite
journal makes its own tables and views). Every other breaking line, one with no note among them, is under "What
changed": it asks nothing of you (#2541).

### The hop as one list (#2208)

```bash
node rational-trains/train/update-changes.mjs --hop [--from v<installed>] [--to v<target>] [--json]
```

The same hop, installed → target, as three lists, whatever releases it skips: **what you need to do** (each
step with its command, and a button where the hub runs it by a known handler id), **what the system does
itself** (the activation, the update's settings and machine steps from `lib/update-migrations.mjs`, a copy's
source move) and **what's new**, 15 lines at most but for the breaking ones, which are never cut (#2541), the rest one
line with the full changelog's link.

- **One list for the whole hop**: a step met in several releases is one step; a change a later release in the
  hop removes leaves with its removal, one it replaces gives way, and a step a later release makes automatic
  moves to the system's list. The reviewed notes that say so are `HOP_NOTES` in `train/update-changes.mjs`, each
  naming its release and a part of its changelog line; a test holds each to exactly one line of `CHANGELOG.md`.
- **A breaking line no note classifies is news** (#2541): it goes to "what's new", marked breaking, never to "what
  you need to do". Only a note of kind `you` makes a step. The notes read are those of the copy that answers, so a
  release newer than it shows its breaking lines as news, and its own steps once **Finish update** has laid the copy
  that carries its notes, while its activation has not run.
- **What kind a note takes** (#2541): `you` only for a step every deployment of that kind must take, with its
  `handler` where one exists and `applies` naming the kind (a journal's tables and views: `journal-tables`,
  `journal-views`, `applies: ['cloud']`); `system` where the update or the activation does it; `new` for the rest, a
  step only some deployments take among them, its condition in its words. One line may take several notes, each its
  own id (a table and its view).
- **The release refuses a breaking line with no note** (#2541): `train/train-release.mjs`, the system's own release
  (a train's, a late run's and `--system`), stops before it writes anything, `--dry-run` included, and names each
  breaking line that has no entry for the version it releases. So a car whose fragment is `breaking` adds, in the same
  PR, one entry per line to `HOP_NOTES` with the version its train releases (`version: '0.8.8.1'`, four parts where it
  has four) and `match`, a part of the line that no other line of that release holds. A release that takes another
  number renames them. A product's own release has no hop notes and is not checked. A test holds every breaking line
  of `CHANGELOG.md` since 0.8.0 to its notes.
- **Only releases the source published**: the target is one of the source's tags, and a `--to` it never
  published is refused; a release it skipped is never named, while its changes count inside the hop.

## Update

```bash
node rational-trains/train/update.mjs
```

This goes to the latest release; `--to v<version>` picks a release. Run again for the same release, it goes on from
where the last run stopped ([Run it again](#run-it-again-2673)). In order, it:

1. **Refuses a target your copy is too old for** (from 0.8.0's updater on: [Which releases an update
   reaches](#which-releases-an-update-reaches-1982)), then **refuses while something runs** (a dispatcher's tick, a
   train, a release). Nothing is changed.
2. **Checks that this machine runs the release** ([Node 24 first](#node-24-first)), then **tries it** in a fresh
   folder beside your checkout, on the branch `rational-trains/v<version>`, made from `origin/main`. The folder is
   each deployment's own (#683): `rational-trains-update-<deployment>` for a named one,
   `rational-trains-update-<your checkout's folder>` for the first. A release this machine does not run stops
   before that folder is made. From 0.7.25's updater on, both read the release from its artifact, checked first
   ([A copy refresh installs from the artifact](#a-copy-refresh-installs-from-the-artifact-944)). Once the new copy is laid there, its `lib/skills.mjs --sync` refreshes your
   `.claude/skills/` copies of the system's skills, as setup lays them, and the PR carries each file it wrote or
   removed (#755); an updater of 0.7.19 or older left them at the old version.
3. **Checks the settings** before and after. Only an item that turns ❌ with the new release stops it; an item
   already red before is listed and does not stop it, nor, from 0.7.22's updater on, the plugin's version left
   behind the copy just laid, the update's own skew (#909), nor, from 0.7.24's on, the session hook's copy older
   than it when that is its one lack, which the machine step lays (#936; the activation reads the same rule). From
   0.8.5's check on, an older copy that runs and is entered at session start has that one lack, whatever else of the
   newer hook it misses (a file the newer copy carries, the prompt's entry): those follow the check's command, which
   lays them, so every updater from 0.7.24's on reads it as the update's own skew (#2410). From 0.8.7's check on, a
   BigQuery journal that lacks a table the new release's own `quality/journal-install.mjs --tables` makes reads ➖ on
   the trial and on the activation's candidate: the activation's machine step makes it, and the check after that is ✅.
   A table there without `repo`, or one that no installer of the release makes, still stops the update (#2414). From 0.7.19's updater on, an item is the same item when its
   label changed only in its issue citation (`(#428)` qualified as `(omicron-soft/rational-trains#428)`, or
   dropped, #734); 0.7.18's updater compares the labels whole. Between the two, from 0.7.17's updater on, the new copy
   **migrates the settings** a release between renames or removes: in the trial's own files and in copies of this
   machine's, never in the files themselves ([What an update migrates](#what-an-update-migrates)).
   From 0.7.26's copy on, the trial then **runs the machine step as a dry run** (#947,
   [What an update migrates](#what-an-update-migrates)): a step that would fail after the merge stops the update at
   `the machine step, dry (step 4)`, nothing committed, the trial removed, exit 1.
4. **Starts the new copy once** (the smoke). If `origin/main` already holds the release (an earlier update merged
   on GitHub, and your checkout not pulled since), it stops here: `already on <version> on origin/main: pull
   main`, the trial folder and its branch removed, no release and no PR, exit 0 (#508).
5. **Writes your product's release** of the update, where your product says an update is one
   (`RT_COPY_UPDATE_RELEASE=version`, or the key unset: [Is an update a release?](#is-an-update-a-release-599)),
   with the new copy's own tools
   (`rational-trains/train/update-release.mjs`): the next manual version of your line (`versions.mjs next
   --manual`, 1.0.0.0 → 1.0.0.1), a `CHANGELOG.md` entry listing the system's changes, each `#N` written as
   `<owner/repo>#N` so it links to the system's repository, and, where your product keeps client notes, one
   sentence for them: "Nothing you can see changes in this release: it updates the tools we use to build, test
   and release it." That sentence goes through your release text check first, and a word it forbids stops the
   update before a file is written. The same step refreshes your issue templates (#437,
   `.github/ISSUE_TEMPLATE/{autopilot-train,ambulance-train,train-close-out}.md`), with or without a version
   file: one that is byte-equal to a template a release laid (the new copy's `train/setup/templates.json` holds
   every released version's fingerprint), as shipped or with your side label, is replaced by the new release's,
   labelled, and the update says from which version. The same holds for a template the system wrote while it lived
   inside the first product, before its own releases (#606): the manifest holds every text the first product's history had at those three
   paths under `copy era`, and the update and bootstrap name it so. One that matches no release is yours
   and is kept, named with the command that shows its diff; a missing one is not laid. An updater older than 0.7.16 stages the step's
   files only when your product has a version file, so a version-less product's first update from it refreshes
   no template: the next update does. Then it **opens a pull request** into `main`, its body listing the changes,
   the ones that need you first, and the version. Every `gh` call of the update names the repository your
   checkout's `origin` points at, and its cloud run and queue get it as `GH_REPO`, so a `GH_REPO` your shell or
   a train session sets for another repository changes nothing (#500). Before the PR, from 0.7.17 on, it **records
   the names the release reads**: the trial's own `rational-trains/lib/settings.mjs --names` answers, and the
   update writes its list, with the release's version, to `pending-names.json` in the deployment's state folder
   (mode 600). A trial that is discarded takes the file with it; a PR left open keeps it (#560).
6. **Releases it through your own queue.** Where your product keeps static baselines, it first runs
   `rational-trains/ci/cloud-test.sh` at the PR's head, up to 90 minutes with its output shown, then lowers your
   baselines to that run and pushes them, since a release into `main` leaves no slack. Then it asks
   `Release PR #<n> through the queue now? [y/N]` (answer `y`, or pass `--yes`; `--unattended` asks nobody:
   [With nobody at the terminal](#with-nobody-at-the-terminal-2673)) and runs
   `rational-trains/train/release-queue.mjs --pr <n>` in the trial folder: the queue takes the next free version,
   runs the release's cloud tests, merges, and waits for production, as for any release of yours. It holds the
   release lock of your product's `main` for 10 to 40 minutes, so another product's release runs beside it (#2824). The update never merges the PR itself. Under
   `RT_COPY_UPDATE_RELEASE=none` the queue takes no version: it checks that the PR is a copy update, then runs the
   same cloud tests, merges, and verifies the copy at the merge commit. A product with no version
   file (`RT_VERSION_FILE=none`, or no such file in the tree) and `version` gets the PR as before: no version, no
   notes, and the question `Merge PR #<n> now? [y/N]`.
7. **Updates this machine** once the PR is merged, through the activation controller (#934,
   [The activation controller](machine-state.md#the-activation-controller-933)): it prepares the new `main` beside the
   dispatcher's worktree, lays the release there where `main` pins it ([A pinned product](machine-state.md#a-pinned-product-2762)), migrates it against staged copies of this machine's settings, checks and smokes it, then
   switches the worktree to it and has the new copy migrate this machine and reinstall the watchdog with its own
   installer ([What an update migrates](#what-an-update-migrates)), and records it, then runs the new release's
   **health check** (#948, [The health check after it](machine-state.md#the-activation-controller-933)): its smoke,
   the dispatcher's dry run and the gate's check, from the dispatcher's worktree. Its verdict is a line of "What it did"
   (`the health check: passed after v<version>`); a check that failed twice, 60 s apart, holds the dispatcher and pushes
   once for that version, and "What is left for you" says so. A network error is `unknown` and holds nothing. Any
   failure of the activation itself rolls all of that back,
   the worktree stays on the release it ran, and the update exits 1 with the controller's lines. The controller holds
   the tick's lock and records the migrated version itself: the updater writes no ledger after it, so an updater that
   comes back after another activation never takes the machine back to its own version. A worktree the controller finds
   already on the release whose machine step never passed (the ledger's `migrated` older than it: a tick from before
   0.7.24 moved it there) gets that step here, from its own copy. A dispatcher's worktree on a release from before the
   controller (0.7.23 or older) is moved first and migrated after, as before. A release the controller cannot prepare
   (one older than 0.7.24) is refused at the staged migration and the installed one stays. A release below the
   installed one is a rollback ([Roll back](#roll-back-953)), which a tick never activates. It moves the
   state folder to `~/.rational-trains` when it can, and removes the trial folder and its branch. Once the dispatcher's
   worktree reads the release's version, it removes `pending-names.json` too, at its very end: until then its own
   reads of the settings after the activation (the schedule's line, whether your checkout follows `main`) take the
   release's new names, so a release that renames a key leaves nothing for you (#1041). It does this only when your checkout is the deployment this machine runs: its
   `rational-trains.env` is there, its dispatcher's worktree is there, and that worktree belongs to the same
   repository. The watchdog it reinstalls is that deployment's own, named by its `RT_DEPLOYMENT`. In a plain clone,
   or a checkout whose deployment runs on another machine, it skips this step and says why, as in
   `the machine: skipped, this checkout is not a deployment here (no rational-trains.env)`. It still removes the
   trial folder and its branch, and nothing else on the machine changes. Once the PR is merged, the trial goes
   however step 7 ends, a wait for something that runs included (#665), unless someone changed it
   ([Run it again](#run-it-again-2673)). Every `git` command of that cleanup runs
   from your checkout, never from the trial it removes, so `--machine` may run from the trial folder: it then
   says `cd <your checkout>`.
8. **Finish the update on your checkout** (#666, #2541): your checkout is still on its branch with the old copy, and its
   `deployment.mjs --check` reads that copy (the dispatcher's schedule and the watchdog's units show ❌ until it
   moves). "What is left for you" starts with the catch-up, which makes that pull among its steps: **Finish update** on
   the upgrade screen, or its command, `cd <your checkout> && node rational-trains/train/catch-up.mjs --to <version>`.
   Where the catch-up does not follow (the machine step did not pass, a rollback, a checkout that is no deployment
   here or holds no `catch-up.mjs`), it starts with the pull itself, `git -C <your checkout> checkout main && git -C
   <your checkout> pull --ff-only origin main`. Either stays until the checkout's copy reads the release. Where step 7 names
   `dispatch.sh --install` (the dispatcher's worktree under its old name, or a schedule that runs another
   worktree), that line is in "What is left for you" too. Where the PR moved the plugin's pin, "What it did" says
   `the plugin's pin: v<version> in .claude/settings.json, in PR #<n> with the copy`, and the summary says each
   person's plugin follows it by itself once `main` is pulled: the next session start that moves their checkout, then
   a restart; where this machine's hook does not follow, "What your teammates do" names `plugin-refresh.mjs --refresh`
   instead (#838, #950, #2073); where the plugin the update leaves has pointers and the target lets it be, the summary says neither (#2867). The line needs the PR's registration pinned at the target and changed from `main`'s
   (#2418): a settings change of another kind, the allow rules, is no pin; a registration it cannot pin (a folder's
   marketplace) gets `the plugin's pin: not written …, since <why>`. Where the project registers no plugin but an
   account's settings or `.claude/settings.local.json` turn it on, "What is left for you" names that scope and gives
   #2417's `plugin-refresh.mjs --refresh --root <checkout> --to <version>`, which no session hook runs there: once `main` is pulled, or on a rollback (with `--rollback`) before, while the checkout still holds the newer tool.

It ends with one summary: what needs your action, what changed, what it did, what your teammates do on their own machines (only
where there is such a step, #2073), and what is left for you on this one, each with its command.
An update that finished also says how far your trains run on their own (`RT_AUTOPILOT`, #2599): under what it did where
the owner's choice is recorded, else under what is left for you, with the command that asks for it. While `RT_TEST_ONE` is
unset, what is left for you says that the [locked tests' A/B](locked-tests.md#an-empty-arm-speaks-2598) has an empty arm.
The commands to run later start with `cd <your checkout> &&`, so each runs as printed from any folder.

### With a GitHub App (#2967)

Where `RT_GITHUB_APP_FILE` names the factory's [App](code-host/github-app.md), the update fetches, pushes its branch, opens its
pull request and merges it as the App, by hand or with nobody at the terminal, and so does the session that repairs a
failed one. A move by `rt upgrade --pin` or `--unpin` reads `origin/main` as the App too. The pull request then has the App's name, and its commits keep the name and address of your git. Where the App
can give no token, the update stops with the reason; your login is not used in its place. A rollback to a release from before
the App runs that release's own queue, which knows no App and merges as you. With the setting unset nothing changes.

### A pinned product (#2825)

A product on a [pin](../glossary.md#pin) is updated and rolled back by the same commands and the same steps. What differs:

- **The trial moves the pin, never the system's files.** It installs the target under `~/.local` where it is not there
  yet, writes `rational-trains.pin` (the release, its manifest's sha256, the source it had) and lays that release in the
  trial folder. A release that is not installed, from a source other than the public one, is refused with exit 2: the
  installer reads the public one alone.
- **The pull request holds** the pin, and what an update of a copy holds beside the copy: the skill copies,
  `.claude/settings.json`, the product file a migration rewrites, the issue templates, and your product's version and
  notes. Nothing under `rational-trains/`, which git ignores.
- **A session's repair** ([below](#a-failed-stage-handed-to-a-session-2678)) is checked again on the release laid anew, since git
  shows no edit of a laid folder.
- **A machine whose dispatcher runs a release from before 0.8.11** reads no system in a commit that holds only a pin, so
  its ticks fail and never take the merged update. Run the update there, or `rt upgrade`: where `origin/main` is pinned
  at the target already, it goes straight to step 7 with its own code. A dispatcher from 0.8.11 on takes the pin at its next tick, and
  the update says `pull main`, as for a copy.
- **A rollback below 0.8.11** is refused with exit 2, nothing changed. The refusal names the way there: back to a committed copy
  first, by the command below, then the rollback ([Roll back](#roll-back-953), 1).

### To a pin (#2829)

```bash
rt upgrade --pin --deployment shop
```

It moves one product from its committed copy to a [pin](../glossary.md#pin), **at the release it is on**. Update first: a product behind the newest
release installed here is refused, and the refusal names `rt upgrade`. In a product's checkout `--deployment` may be left out, and `--dry-run` says what
it would do and what is in its way. A plain `rt upgrade` that ends with your product on a committed copy at the newest release names the dry run in one
line. No update, hub or button starts the move for you.

1. **It checks the product.** Each reason it cannot move is printed with its cure
   ([What the move to a pin refuses](binary-install.md#what-the-move-to-a-pin-refuses-2829)), and it exits 2 with nothing changed. Where something runs
   here it exits 3: run it again later.
2. **It says what it cannot see**, and asks once: `Every other machine of this product is ready? [y/N]`. `--yes` answers that. Any other answer, or no
   terminal and no `--yes`, exits 2 with nothing changed. The answer is about the machines and is no yes to the merge.

   | Who | What they need |
   |---|---|
   | another machine whose dispatcher runs this product | `rt upgrade` there before the merge. A dispatcher from before 0.8.11 fails at each tick until then, and stays on its old release |
   | a teammate's clone | nothing where its session hook is from 0.8.11 or later. After a plain `git pull` the folder is gone: `rt lay` brings it back |
   | an open branch or worktree from before the move | nothing until it merges `main`, then `rt lay` |
   | a CI that the repository's files do not show | [the lay step](binary-install.md#the-step-a-products-ci-needs) before its first call |

3. **The trial**, in a worktree of `origin/main` on the branch `rational-trains/v0.8.13-pin`: that commit is judged again, before anything is written
   over it. Then the pin and the line `/rational-trains/` at the end of `.gitignore`, the release laid in the folder and checked against its manifest,
   the folder and `rational-trains.copy` out of git, and the line on `rt lay` in `AGENTS.md`. The checks of any update's trial follow.
4. **The pull request**, `Rational Trains 0.8.13: the system's files leave the repository`, opens with the list above and the way back. It holds the
   deletions, the pin, `.gitignore`, `AGENTS.md` (and `CLAUDE.md`'s import of it where there was none), and your product's version and notes. The queue takes
   exactly these.
5. **The merge** is permitted as any update's ([below](#with-nobody-at-the-terminal-2673)): `RT_AUTOPILOT=full` with the owner's recorded decision merges, and
   anything else leaves the pull request open. Merge it, then run the same command again: it goes on from there and asks nothing.
6. **The activation and the catch-up.** The dispatcher's worktree and the primary checkout get the laid release, and the schedule runs `rt tick`.

**If it fails.** Before the pull request is open, the trial is removed, and `main`, both checkouts and the schedule are as they were. After that the pull request stays open. An
activation that fails after the merge puts the dispatcher back on the commit with the copy, which goes on running; the pin stays on `main`. The summary
names both ways on: the same command again, once what it names is put right, or `--unpin`.

**The way back** is [`rt upgrade --unpin`](#back-to-a-committed-copy-2828), at any time after the merge.

Run once more after it has ended, it changes nothing. With `--all`, `--to` or `--unpin` it is a usage error (exit 2), and so is `--yes` with no `--pin`.
What the next section says of `--unpin` holds for `--pin` too: no other run starts or ends it, and an update this machine has begun comes first.

### Back to a committed copy (#2828)

```bash
rt upgrade --unpin --deployment shop
```

It gives a pinned product its committed `rational-trains/` and `rational-trains.copy` back, **at the release its pin names**,
whatever newer release this machine has. In a product's checkout `--deployment` may be left out, and `--dry-run` says what it would do.

It is the update's own path, with the same trial, checks, pull request, queue and machine step. What differs:

- **It goes by `origin/main`,** never by your checkout, which may be behind.
- **The trial** takes out the pin, the line `/rational-trains/` of `.gitignore` and the laid folder, then lays the release's committed
  copy with its record, from the source the pin names. Every other byte of `.gitignore` stays.
- **The pull request** is `Rational Trains 0.8.13: back to a committed copy`. Nothing of the release changes, so it lists no changes,
  and no migration or journal step is due.
- **`AGENTS.md`'s line on `rt lay`** goes, where a move to a pin has put it there. The queue takes exactly that line and no
  other change to the file. A release before 0.8.13 has no such rule in its queue: there the line stays, and the summary says to
  take it out by hand after the merge.
- **The merge** is permitted as any update's ([below](#with-nobody-at-the-terminal-2673)): `RT_AUTOPILOT=full` with the owner's recorded decision
  merges, and anything else leaves the pull request open. Merge it, then run the same command again: it goes on from there.
- **A failed trial is removed**, never kept for a session. `main`, both checkouts and the schedule stay as they were.
- **At its end** it says which of the dispatcher's worktree and the primary checkout hold the copy, and names the command for one that does
  not yet.

Run again, it finishes what an earlier run left: a pull request merged by hand, or a run stopped between the merge and the
activation. Run once more, it changes nothing.

**No other run starts or ends it.** A plain `rt upgrade`, `--all`, the hub and the Factory Center's button leave a begun one as it is, run nothing for
that deployment and name the command that ends it. With `--all`, `--to` or `--pin` it is a usage error (exit 2). While another run is live, its
`--dry-run` names that run and exits 3: a trial that stands there then is that run's.

**An update this machine has begun and not ended comes first**: `--unpin` runs nothing over one, leaves its record and its trial as they are, exits
3 and names the command that ends it. A deployment rolled back below the release that update started from, with `origin/main` on the release it runs,
owes that update nothing, and the move goes on to its own checks (#2850). An update whose trial stands there, with its
pull request or kept by a failure, is named with the commands that drop it too.

**In the other checkouts of the product**, a session's start takes the merged copy by itself, and so does the release queue
in a car's worktree. What the laid release left beside the copy, its `manifest.json` and any file git does not track, goes with it. A file the
laid release does not name is somebody's own: it stays, and the queue stops on it by name. After a pull by hand, delete
`rational-trains/manifest.json` where git shows it.

### With nobody at the terminal (#2673)

```bash
node rational-trains/train/update.mjs --unattended --json
```

`--unattended` asks no question. Whether it may merge is the deployment's merge permission, `RT_AUTOPILOT` with the
owner's recorded decision (`RT_AUTOPILOT_DECIDED`), read from `rational-trains.product.conf` on `origin/main` right
before the merge. Your checkout's copy of that file is not read: it may be behind `main`, or hold an edit nobody merged.

| `origin/main` says | The merge |
|---|---|
| `full`, and the owner's decision for `full` is recorded | allowed |
| `soft` | withheld |
| `full` with no decision recorded, or one that names another mode | withheld |
| nothing that could be read | withheld |

The line says which and why, as it happens and in the summary: `the merge: allowed with nobody at the terminal, by
origin/main's RT_AUTOPILOT=full (…)`, or `the merge is withheld with nobody at the terminal, by origin/main's …`. Withheld, the
pull request stays open and the exit code is 0.

**Taken back while the queue works, it is heard** (#2710). The release queue may wait an hour for the machine's lock, then runs its
tests, so it reads the permission on `origin/main` again before it pushes and once more right before the merge. Taken back by then, or
not readable, nothing is merged, and the update ends `waiting` with that reason, as above. Only an unattended update's merge into
`main` is asked this (the queue's `--unattended <file>`, which `update.mjs` alone passes): your own `--yes` stands, and a train's cars and
its release keep their own rules. The queue of a release before 0.8.10 cannot read it again, so an unattended rollback to one leaves its
pull request open for you.

The permission stands in for your yes and for nothing else. The merge is the one step 6 makes: your release queue, with
its tripwire and its checks, or `gh pr merge` for a product with no version file. A rollback's rules pull request waits
for the same permission. `--yes` still means a person said yes, and the two together are a usage error.

### Run it again (#2673)

A run for the same release takes up the pull request an earlier run opened, and never opens a second:

| The earlier pull request | This run |
|---|---|
| open, and every commit on it the update's | goes on: a commit it made and could not push is pushed, then the checks of step 6 if they have not passed yet, then the merge, asked or permitted as above |
| merged, by the queue or by hand | goes to step 7, your checkout pulled or not; its trial stays where someone changed it (below) |
| closed | leaves it closed, says so, and names the commands that drop the update, its branch on `origin` with it, so that this release's next update can push (exit 2) |
| open, but its branch moved on by a commit that is not the update's, or its folder holds a file nobody committed, a new one too | leaves it to you, and says which (exit 2) |
| open, from an updater that kept no record of what it pushed (before 0.8.9) | leaves it to you (exit 2) |
| its state cannot be read | changes nothing (exit 1) |
| open, and a session's completed repair is on its branch ([below](#a-failed-stage-handed-to-a-session-2678)) | verifies the repair, checks the copy again, and goes on as in the first row; a repair it does not accept stops it |
| none: the update failed before it opened one, and kept its trial (`--unattended` only) | goes on from a session's completed repair; with none, removes that trial, its branch on `origin` too, and starts a fresh one. So does a trial that an update to another release kept. One that someone else changed, here or on `origin`, or another release's with a session's repair in it, is left as it is, and the summary names the commands that drop it |

What the update pushed is recorded in the trial folder's own git folder (`rational-trains-update.json`), so it goes when
the trial goes. The commits the release queue makes on the branch count as the update's. A trial of another release is
refused as before, with the commands that remove it. The rules pull request that goes before a rollback under `none`
([Roll back](#roll-back-953), 3) is taken up the same way. `--check` takes nothing up.

**The trial of a merged update is removed only where nobody changed it** (#2703), whichever run finds it merged. With a file
nobody committed, a new one too, or a commit the update did not record, in the folder or on its branch on `origin` (GitHub's
**Update branch** makes one), step 7 runs as ever, the trial and its branch stay, and the summary names them with the
command that removes them. The queue's commits and a session's recorded repair are no such change. A rollback waits for
the folder of its rules pull request that way. A trial of an updater from before 0.8.9, which kept no record, is held to
what was last pushed from it.

### The outcome as data (#2673)

With `--json` the last line of the output is one JSON object, whatever happened before it:

```json
{"state":"waiting","stage":"merge","pr":7,"why":"PR #7: the merge is withheld …","command":"cd … && node …"}
```

| Field | What it holds |
|---|---|
| `state` | `updated`: the merge was read back, this machine's activation reports the release, and its health check did not fail. `waiting`: nothing failed, and it waits for a merge, a train or the owner. `failed`: a step failed or refused |
| `stage` | the stage it ended in: `trial`, `pull-request`, `checks`, `merge` or `activation` |
| `pr` | the pull request's number, or `null` |
| `why` | one line; `null` when updated |
| `command` | what goes on from here, or `null` where no command does. After a failed health check it is `dispatch.sh --resume` only where that check paused the dispatcher; where the pause is its owner's, the update again (#2703) |

Each stage is also printed as it begins, `stage: <name>`, with or without `--json`. `checks` begins only where your product
keeps static baselines; the queue's own checks are part of `merge`. A stage already behind an update that is run again is
not printed. A wrong option prints the usage and no JSON.

`updated` is stricter than exit 0. A checkout that is no deployment here ends `waiting` at `activation`, since the machine
that runs it has still to activate the release, and a failed health check ends `failed` at `activation`; both exit 0, as
they did. A queue that merged and then failed ends `failed` at `merge` with the command that verifies the release.

## Every deployment of this machine (#2675)

```bash
rt upgrade --all
```

`rt` is the installed launcher ([Install and update from the release](binary-install.md#every-deployment-in-one-command-2675)).
`--dry-run` first names each deployment's plan and changes nothing. A deployment marked obsolete is left out, and said.

For each deployment, in the schedule's order:

1. **On the release already, or on a newer one:** nothing runs. `rt upgrade` never takes a deployment back; a rollback is
   `update.mjs --to` ([Roll back](#roll-back-953)). Where the checkout holds a newer release than the target and the dispatcher
   has not activated it yet, the deployment waits for that tick, since the updater would read the target as a rollback.
2. **Something runs there** (a tick, a train, or a release on this machine): it waits, what runs is named, and the next
   deployment goes on.
3. **The update**, by the release's own `update.mjs --root <checkout> --to v<version> --unattended --json`
   ([With nobody at the terminal](#with-nobody-at-the-terminal-2673)). The merge is the deployment's own permission, never
   this command's. How it ended is read from its last line, never from its exit code.
4. **The Node link** moves to the newest release a deployment here runs
   ([Which Node the link names](binary-install.md#every-deployment-in-one-command-2675)).
5. **The journal's steps of the hop**, the tables and then the views, from the deployment's own copy, which the activation has
   just moved. They run only where the journal is BigQuery and the [hop](#the-hop-as-one-list-2208) from what ran before to what
   runs now names them. The views of a shared journal are its first deployment's: for another deployment they are said, not run
   (`quality/views-owner.mjs`, #2681).
6. **The catch-up**, `catch-up.mjs --repo <checkout>` of the release: the primary checkout, the Factory Center, the plugin.

After the last one, whatever each ended in, the Factory Center's hub moves once, to the newest release a deployment here runs
([Where the hub runs from](machine-state.md#where-the-hub-runs-from-2676)). Its line is printed; a move that failed puts the hub
back as it was and makes the command exit 1. Run the command again to retry it.

**A pinned deployment beside an older one.** Each deployment's activation moves its own schedule line and no other's
([The schedule follows what the worktree holds](train-dispatcher.md#the-schedule-follows-what-the-worktree-holds-2765)).
The tools of a deployment still below 0.8.11 cannot read the pinned one's line, which runs `rt tick`, and say so. They
remove nothing on the strength of it: what they would prune they keep, until that deployment is updated too.

It ends with one line per deployment:

| The line | What to do |
|---|---|
| `updated, on 0.8.10` | nothing |
| `on a committed copy of 0.8.13` | nothing: `--unpin` has ended ([Back to a committed copy](#back-to-a-committed-copy-2828)) |
| `on a pin of 0.8.13` | nothing here: `--pin` has ended ([To a pin](#to-a-pin-2829)) |
| `waiting for train #12` | nothing: a running hub goes on once the train has ended. Or run the command yourself |
| `waiting for your merge of PR #7 (<link>)` | merge it, then run the command it names |
| `waiting: <why>` | what it says, then the command |
| `failed at checks: <why>; its log: <path>` | the command it names; the log holds everything the step said |

### Run it again, and the hub

Run again, it takes each deployment where its record and its pull request stand. An update cut short starts its updater again,
which finds its own pull request ([Run it again](#run-it-again-2673)). One stopped after its activation goes on at that step,
with the hop still counted from the release that ran before. A deployment that waited, and that a tick has activated by itself
since, is taken too: what follows an activation is still owed there.

**One run at a time.** A run holds `upgrade.lock` in the state root. A second one starts nothing, names the live run and
exits 3. Each step a run starts holds the lock too, so where a run is killed over a step, the step ends in peace and the next
run is refused until it has.

**The hub** looks every half minute (`train/ops/hub-upgrade.mjs`). Where a person's run left a deployment waiting for
something that runs, and nothing runs there any more, it starts `rt upgrade --deployment <name>` for the same release. It
never does so for a merge that is the owner's, for a failure, or for what its own run left waiting: those are yours to start.

### A failed stage handed to a session (#2678)

A stage that failed can be handed to a Claude session, which finishes that one update: it reads the log, repairs the update's own
branch and lets the update go on. The button is on the [upgrade screen](operations-center.md#one-button-for-the-machine-2677); from a
terminal it is

```bash
RT_PRODUCT_ROOT=<checkout> node <release>/rational-trains/train/upgrade-session.mjs --deployment <name>
```

where `<release>` is the installed folder of the release the update goes to. `--check` says whether a session could start, and starts
none. The last line is `{ ok, why, attach }`.

**Where it works.** In the update's own trial, on its branch, and only there. An update with `--unattended` that fails in the trial, at
the push, at the pull request, at the checks or at the merge keeps the trial, with all it laid committed on the branch; `trial` in the
record names it. Before a session starts, the trial is compared with what the update, or the last session in it, recorded: its branch, its
last commit, no file nobody committed.

| The failure | What is offered |
|---|---|
| in the trial once the copy is laid, at the push, the pull request, the checks or the merge | a session, in the kept trial |
| before the trial stands (its worktree, the lay), a trial the updater refuses, or a commit a hook of yours refuses | the instruction and its command: nothing is left to repair in |
| after the merge (the activation, the journal's steps, the catch-up) | the instruction and its command: the trial has gone with the merge |
| no `tmux`, no Claude account signed in, or Claude Code does not trust the checkout yet | the instruction and its command |
| the product file on `origin/main` cannot be read, so nothing says which paths are the owner's (#2710) | the instruction and its command |

**What it may do.** The limits are Claude Code's own permission rules, given to the command (`--settings`, `--permission-mode dontAsk`,
`--restricted`), with nobody asked: what no rule allows is refused. The prompt (`prompts/upgrade/finish.txt`) says the same and holds nothing up.

| Allowed | Refused, and so is all that is not named |
|---|---|
| reading the trial and the update's log | writing outside the trial, the log and `~/.claude` among it |
| changing the product's own files, `git add`, `git commit -m`, and `git push origin <the update's branch>` exactly | any other push, `gh`, `git merge`, the release queue, the updater itself, `--yes` |
| the new copy's smoke and check, and one test file alone (`one-test-run.mjs`) | the owner's paths: `rational-trains.product.conf`, `rational-trains.env`, `rational-trains.copy`, `rational-trains.pin`, `rational-trains/`, `.gitignore`, `.claude/`, `.github/`, the migrations folder, `RT_TRIPWIRE_PATHS` and `RT_CHECK_DECISIONS` |
| `rt upgrade --deployment <name> --to v<version>` exactly, which goes on with the update | a database, production, another checkout |

The last three are read from `rational-trains.product.conf` on `origin/main`, fetched as the session starts and again when its repair is taken
(#2710), never from your checkout, which may be behind: a path you closed since your last pull is closed to the session.

A permission rule sees a file and no key in it, so the whole product file is the owner's. The rules bound the session's tools. They do not
bound a test or a git hook it runs, which is your product's own code and runs as you do, as it does when you run it. What reaches `main`
is bounded again below.

**How its repair is taken.** The trial's record keeps the commit the session starts from (`repair.start`), the one it left the branch at
(`repair.head`), and whether it asked for the update to go on from there, by its own `rt upgrade` (`repair.done`). While a session works,
what is committed in its trial counts as its own. The resumed update goes on only where the branch is at that commit, it stands on the
update's own last commit, `origin` holds nothing else, nothing is left uncommitted, and none of the owner's paths changed in between. It
then runs the settings migration, the settings check, the machine step dry and the smoke again, and owes the checks of step 6 again. Any
other movement of the branch stops it, as in [Run it again](#run-it-again-2673). The merge stays the resumed update's, under the deployment's
[own permission](#with-nobody-at-the-terminal-2673), through its queue: no session merges, and none answers for you. Where the update takes a
repair and then fails again, the same session may commit the next one, and the trial keeps what was taken for the run after it.

**One session.** It runs in `tmux` on a server of its own (`rt-upgrade`), on the account and by the start a train's conductor has, and goes on
when the page's server or the hub restarts. While it lives, `rt upgrade` and the hub leave that deployment to it, also while its own run
waits for a tick, a train or a release here; `rt upgrade` says so with the command that attaches to it, and exits 3 where nothing else was asked. When its turn ends, its last words stay beside a stage that is still failed, and its `tmux`
session ends unless you are attached. An unfinished repair is never removed: the next session goes on from it, and the update names the two
commands that drop it. A session that was killed never said where it left the branch, so its last commits count as someone else's: look at
them yourself.

### The record

The record is the name `upgrade` in the machine's `state.db` ([Machine state](machine-state.md#statedb)). The run that holds
the lock alone writes it, each change in one transaction. The hub, the screen and a repair session read it through one reader,
`readUpgrade()` (`train/upgrade-record.mjs`), and any file made from it is a copy to throw away.

A `state.db` that cannot be read is never taken for one with no run in it (#2710). The upgrade screen then says `the upgrade's record is not
read` with the reason and keeps what it last showed, and its buttons start nothing until the record is read again.

| Field | What it holds |
|---|---|
| `to`, `by` | the last run's release, and who started it: `person` or `hub` |
| `process` | that run's `{ pid, start }`, `null` once it ended; `start` tells it from a later process with the same pid |
| `startedAt`, `endedAt` | its times; `endedAt` is `null` until it ends |
| `live` | the reader's own: whether that process is there |
| `deployments` | an entry for each deployment, by the hub's id (`first` for the first one). A run writes the ones it takes and keeps the others'; one that left the schedule goes |

An entry:

| Field | What it holds |
|---|---|
| `state`, `stage`, `since` | below; `since` is when this state and stage began |
| `from`, `to` | the release that ran before, which the journal's steps count from, and the one it goes to |
| `move` | `copy` for `rt upgrade --unpin`, whose release stays the same ([Back to a committed copy](#back-to-a-committed-copy-2828)), `pin` for `rt upgrade --pin` ([To a pin](#to-a-pin-2829)), `null` for an update |
| `by` | who started the run that wrote this entry |
| `waits` | while `waiting`: `{ for, what, train }`. `for` is `run` (a tick, a train, a release), `owner` (a merge) or `other`; `train` is the train's number, or `null`. A move's is `other` while something runs too, so no hub goes on with it |
| `pr` | its pull request, `{ number, url }`, or `null`; `url` is `null` where the updater printed none |
| `why`, `command` | why it waits or failed, in one line, and the command that comes first; after it, `rt upgrade --deployment <name>`, with the move's flag for a move |
| `note` | what was left to another deployment: a shared journal's views |
| `log`, `tail` | the log's path, `upgrade.log` in the deployment's state folder, and its last lines at the last change |
| `trial` | the trial a failure kept for a repair, `{ path, branch }`, else `null` (#2678) |
| `session` | the Claude session that has it, or the last one's words: `{ id, since, pid, start, attach, said, endedAt }`, else `null`. `live` is the reader's own, as above; `said` is `null` until it ends, and `attach` is the command that shows it (#2678) |

A record written before 0.8.9 has neither of the last two, and one from before 0.8.13 has no `move`: each reads as `null`. `session` is the one field that changes outside a run: the
session's start and its end write it, each holding `upgrade.lock`.

The stages, in order: `trial`, `pull-request`, `checks`, `merge`, `activation` (the updater's, as it says them), then
`node-link`, `journal-tables`, `journal-views`, `catch-up`. `stage` is `null` until one begins, and once updated. The two
journal stages are passed over where the journal is local.

| `state` | It means | It becomes |
|---|---|---|
| `queued` | taken by the live run, its turn not come; a `stage` here is where it goes on | `running`, `waiting`, `updated`, `failed` |
| `running` | `stage` is under way | `running` at a later stage, `waiting`, `updated`, `failed` |
| `waiting` | it stopped with nothing failed; `waits` says for what | `queued`, by the next run |
| `failed` | `stage` failed, or, with no stage, its copy could not be read | `queued`, by the next run |
| `updated` | every stage is done | `queued`, by a run to a later release |
| `stopped` | never written: the reader's word for `queued` or `running` when the run's process is gone | `queued`, by the next run |

## Which releases an update reaches (#1982)

Kubernetes' rule, one minor line at a time, declared from 0.8.0 on (`supportedRange` in `lib/version.mjs`):

- **An update to a release of the line `x.N` goes from any release of `x.N`, or from the last release of `x.(N-1)`.**
  Nothing older: from an earlier release of `x.(N-1)`, or from two lines back, it is refused before anything changes,
  exit 2, `refused: <from> → <to> is outside the releases <to> updates from (any 0.9 release, or 0.8.5, the last of
  0.8); nothing was changed`, and "What is left for you" names the one remedy, [a reinstall that keeps the
  journal](#outside-the-range-a-reinstall-that-keeps-the-journal). `--check` refuses the same way. The line before
  `x.0` is the newest line released before it. A target older than 0.8.0 declares no range, as before.
- **An earlier update's machine step still left** migrates the machine from that update's start: where that release is
  outside the range, the update is refused the same way, `refused: the machine still migrates from <its start>, and …`,
  and what is left is that machine step, then the update again.
- **The bridge to 0.8, once** (`BRIDGES`): an update to any 0.8 release also goes from **0.7.17 or later**, the first
  updater that applies the skipped releases' migrations in order (#561), so a copy on an older 0.7 release updates
  without a reinstall. From 0.7.16 it is refused. The bridge leaves with the 0.9 line.
- **Where the releases come from**: `update.mjs` reads them from the source's tags; the release check reads the
  marketplace's.
- **The target checks it too, before any migration writes**: the new copy's `train/update-migrate.mjs` refuses a
  `--from` outside its own range in `--settings`, `--prepare` and `--machine` (its releases are its own
  `CHANGELOG.md`'s), so an older updater or controller that hands it the range stops there. 0.7.17's updater on hands
  it its trial's range: it stops at `FAILED at the settings migration`, the line before it naming the range and the
  remedy, and nothing is changed. A controller from 0.7.24 on stops the activation at its staged migration, the
  installed release kept, and each tick says so again.
- **An updater of 0.7.16 or older cannot be stopped**: its trial runs no migration of the release it lays, so nothing
  in the target runs before its PR. Do not run it for 0.8 or later. The guarded way in is the new release's bootstrap,
  from a checkout of the system: `node <system>/train/setup/bootstrap.mjs --root <your product>` writes nothing over
  an installed copy and says which way it goes, `installed: update with node rational-trains/train/update.mjs` inside
  the range, or `installed 0.7.16, and 0.7.16 → 0.8.0 is outside …: reinstall, keeping the journal: …` outside it.
- **The release notice** ([A new version](plugin-ui.md#6-a-new-version), #1653) says it too: where the plugin's version is
  outside the newest release's range, the pane's box adds `⚠ <yours> → <newest> is outside the releases <newest> updates
  from (…): reinstall, keeping the journal: …`, the toast says to reinstall, and `train/watch/release-check.mjs` prints
  the same line.
- **Every release is rehearsed on both paths** (#1983): the close-out's `rehearsal.mjs --release-check` updates fresh
  fixtures into the candidate from the release before it (on both channels) and from the last release of the line
  before, read from `supportedRange` over the source's releases, each ending at the same deployment check. The
  second path takes a checkout of its own, installed at that release, then its update and health check and its
  removal, no rollback. Where the release before is that last release (a line's first release, such as 0.8.0) the
  first path is the second too, and nothing runs twice; a target older than 0.8.0 declares no range, so the report
  says the path is not walked. A path that fails fails the check, by its name, and the report lists both with their
  update rung's time ([the release check](setup-wizard.md#the-rehearsal-208)).

### Outside the range: a reinstall that keeps the journal

From a checkout of the system at the target, since your copy's own uninstall may not know `--keep-journal`:

```bash
git clone -q --branch v<target> https://github.com/<source>.git <beside your product>/rational-trains-v<target>
node <that checkout>/train/uninstall.mjs --root <your product> --keep-journal
node <that checkout>/train/setup/bootstrap.mjs --root <your product> --source <source> --to v<target>
```

Then merge the bootstrap's branch as it says, and run `/rt-setup` in your product. The bootstrap names the source and the
release: without them it installs the public repository's latest. The remedy the update prints is this sequence,
filled in; for a target from 0.8.13 on it adds `--copy` where your product holds a committed copy, which only
[`rt upgrade --pin`](#to-a-pin-2829) moves to a pin (#2830).

- **An installation from before #674**, with no `install.json`, is bound by `--keep-journal` to the checkout's
  repository, its id still none, so its records read as they did.

- **`--keep-journal`** marks the installation removed for a reinstall: `install.json` keeps its id and repository, with
  `keep: true` beside the removal. Every uninstall keeps the journal (the BigQuery dataset `rational-trains.env`
  names, or `journal.db` in the state folder) and `rational-trains.env` ([What it keeps](removing.md#what-it-keeps));
  with the flag it keeps the deployment's `dispatch-<name>.env` too (#2061). The bootstrap then sets an unset or empty
  `RT_SYSTEM_REPO` to `none`, as this update would have, so the product's items stay in the product.
- **The setup wizard's deployment step** then asks `deployment.start` with **keep** as its default, for the same
  repository under the same deployment name: keep records `install.json` again under the same id, so the journal's
  rows (`<owner>/<name>@<id>`), the inbox and the review cache are this installation's own, and its trains, costs and
  manual steps read as before. `clean`, the default without the flag, starts a history of its own and leaves the
  earlier one unread ([A reinstall under the same name starts clean](removing.md#a-reinstall-under-the-same-name-starts-clean-674)).
- A first deployment, with no `RT_DEPLOYMENT`, keeps no id: its records read as before either way.

## Is an update a release? (#599)

Only if your product says so. The copy keeps the system's own version in `rational-trains/VERSION`, so an app
version for each update adds nothing: the app has not changed, and its What's new fills with entries that say
"nothing you can see changes". `RT_COPY_UPDATE_RELEASE` in `rational-trains.product.conf` decides:

| value | the update's PR | into `main` |
|---|---|---|
| `version` (unset reads it) | the next manual version and both notes (step 5) | your queue takes the next free version, as for any release |
| `none` (a new install's default, the wizard asks it) | the copy and its record, or `rational-trains.pin` where the product is on a pin (#2758), the refreshed templates, the synced skill copies and their plugin overrides, a migration's product file, the to-do pointer in `AGENTS.md` and `CLAUDE.md` (#1432), the session rules' pointer laid (#2139), the factory's allow rules in `.claude/settings.json` (#2156), the lowered baselines; no `VERSION`, no manifest, no notes | your queue merges it with no version, no notes and no tag |

Under `none` the queue holds a version-less PR into `main` to exactly a copy update. It refuses, naming the files,
a PR that changes any other path, one whose `rational-trains/VERSION` does not move, and one on a `main` whose
product file does not say `none` already (a PR cannot make itself a copy update). A file in `.claude/skills/` is
the copy's only as the sync leaves it (#755): the same bytes as its source in `rational-trains/skills/`, or removed
with its source. `.claude/settings.json` is the copy's only when the plugin's entries are its whole change (#827),
the overrides the sync writes for a skill the copy adds, or the factory's allow rules, with the plugin registered or
not (#2156). A PR that leaves the copy where it is passes only as the factory's allow rules out ahead of a rollback:
`.claude/settings.json` alone, exactly `main`'s without the rules its last update added (#2156). The root `AGENTS.md` and `CLAUDE.md` (or the file a root
link of theirs names) are the copy's only on the update that crosses 0.7.33, and only with exactly the to-do
pointer and the `@AGENTS.md` import its migration lays (#1432); likewise on the update that crosses 0.8.4, with
the session rules' pointer it lays, and on a rollback below 0.8.4, with exactly that pointer taken out, its blank
line above with it and every other line kept (#2139). The updater that runs the rollback takes it out before the
older release's steps, under `version`; under `none` the older release's queue guards the PR and knows no such
removal, so the line stays, the trial says so, and you take it out by hand once the rollback has merged. An entry file your git ignores is left as it is,
and an ignored `AGENTS.md` gives `CLAUDE.md` no import of it, here and at the first install (#1397). Your own skills, another file of `.claude/`, a change of
yours in the settings or in either entry file, or a copy that differs from its source are refused,
when the queue starts and again on the diff as it would merge. A PR that bumps the product's
version is a release of yours, as ever.

A product on a [pin](binary-install.md) is held to the same, by its pin (#2758). Git holds none of the release's
files there, so the queue reads what it compares with, a skill's source or the settings' defaults, from the release
installed on its machine, checked against the pin's digest. Where that release is not installed, or is not the one the
digest names, the queue stops at its start, naming the release and the command that installs it.

- An update from pin to pin changes the release `rational-trains.pin` names. `rational-trains/` and `.gitignore`
  are outside it. A `rational-trains.copy` left from before may stay as it is, or go.
- The move from a copy to a pin takes every file under `rational-trains/` out of git, and the record with them or
  not, and adds the line `/rational-trains/` to `.gitignore`, nothing else there. One file left in the folder, edited
  or not, refuses the PR. A rollback over the move is the same list in reverse. Either may keep the release it is on.
- The pin's source is the one the product had, or the one the releases between the two moved it to: a PR that takes
  the system from another repository is refused.

After the merge the queue runs `rational-trains/quality/prod-verify.mjs --copy-update <the copy's version> --sha
<the merge commit> --pr <n>`, never `--version`:

- it reads the copy from git at that commit, checks every file against `rational-trains.copy` and the version
  against `rational-trains/VERSION`; of a pin it checks the release and the installed release's manifest against the
  pin's digest, and says `PIN <release> at <the commit>` (#2758);
- where you have a production and a Pages project (`RT_PRODUCTION_URL`, `RT_PREVIEW_PROJECT`), it waits for that
  project's successful deployment **of that commit**, then for your production page to answer: a build that has
  not deployed, or another project's, is no proof. A repository with one Pages project gets a check run named
  plain `Cloudflare Pages`; its project is read from the run's link (`/pages/view/<project>/`, #755). It never
  searches your page or bundle for the copy's version;
- with `RT_PRODUCTION_URL=none` it checks the copy alone;
- it writes one `copy_update_verified` row to the journal, keyed by the merge commit, never a release of your app,
  and on a failure prints `RETRY: <the same command>`.

The first update **to** this behaviour is still made by the copy you have, whose updater merges a version-less PR
by itself; set `none` once your copy reads 0.7.18 or later.
While the dispatcher's worktree is on a copy older than 0.7.17, add none of the release's new keys to
`rational-trains.env` by hand until step 7 has moved it: [a new key waits for the first
tick](#a-new-key-waits-for-the-first-tick).

## A product's release moves nothing else (#1153)

An update may be a release of your product (above). The converse never holds: **a product's train releases that
product and nothing else.** Your product, the factory, Claude Code and the external skills you use (gstack and the
like) are independent things, each with its own release, and updating one never implies updating another.

- **A product's train releases the product only.** Its cars, its close-out and its release touch the product's code
  and the product's version. They never move the copy `rational-trains/`, the plugin, Claude Code or an external
  skill, and never run `update.mjs`, a plugin refresh, `claude update`, `/gstack-upgrade` or the like.
- **The factory is released by its own trains**, in its own repository. Its tests, its release check and its
  rehearsal (`rehearsal.mjs --release-check`, the close-out's step 2c) belong to those trains only: a product's
  close-out template carries 2c as "not needed: a product release" (#1100), and the release check refuses to run in
  a copy.
- **A deployment's copy moves only by its owner's update**: `update.mjs`, a pull request of its own, as a manual
  tail of the factory's release, or a copy refresh car the owner adds to a train by their own word (`train-groom`
  proposes one when a newer release is out, #109). Never as a side effect of a product's release.
- **Claude Code and external skills are each person's or each deployment's own versions.** Nothing in a product's
  train changes them. [`autoUpdate` is a personal choice only](#two-channels-the-plugin-and-the-copy-778) is one case
  of this; the plugin's pin moves with the copy's update, never with a product's release.

Why: in a product that holds a copy the factory's rehearsal can never pass (`git clone of the candidate: repository
'…/rational-trains' does not exist`), and the first product's conductors lost time on it on two trains before #1100
rendered 2c "not needed" there. The owner's ruling (2026-11-15): a product's train releases that product only, so a
teammate who releases their product never pulls a new version of the factory, of Claude Code or of a skill with it.

What holds it: `instructions/trains.md` and `instructions/release.md` say it to every conductor and lane, the
`train-groom` skill to whoever forms a train, and `ci/test/update-templates-437.test.mjs` fails when a template a
product receives names a step that moves any of them.

## A new key waits for the first tick

**From 0.7.17 on, a key the next release knows no longer stops the ticks** (#560). The update records the names
the release it brings reads (step 5), and the loader of a copy at 0.7.17 or later lets such a name through unread
while that file lists it for a version newer than the copy. `node rational-trains/lib/settings.mjs --show` and
`lib/files.mjs --deployment` say so on stderr, `<NAME>: known to <version>, read once this deployment runs it`;
no other tool prints it, since some read a value with its stderr. Any other unknown name is still refused as
before, `a misspelt name? The nearest known one is …`, and so is a name the file lists for a version the copy
already runs. A key a release renames is read under its old name too, with a notice naming the new one; both
names set to different values are refused. `node rational-trains/lib/settings.mjs --names` prints what a copy
reads, as one JSON line, even where its loader refuses your files. The rest of this section is for a
dispatcher's worktree still older than 0.7.17: its loader has no pending names to read.

The first tick after the merge still runs the old copy's `dispatch.sh`, which asks the old copy's loader for the
deployment's name before it moves its worktree to the new `main`. That loader refuses a name it does not know
(#1440). So a key the new release adds, put into `rational-trains.env` (or the deployment's file in
`~/.config/rt-train/`) before the worktree moves, stops a **named** deployment (`RT_DEPLOYMENT` set): its tick
looks for the first deployment's worktree and refuses, `refused: --tick runs only from the dispatcher's own
worktree …`, and so does every tick after it, since none of them moves the worktree. The first deployment's tick
falls back to its own names and moves. Every other tool of the old copy refuses the key as well.

- **The wizard's machine-install step holds the keys for you** (#533). While the dispatcher's worktree is on an
  older copy than your checkout's, it writes the session hook's keys (`RT_PRIMARY_FOLLOWS_MAIN`,
  `RT_PRIMARY_BUSY_COMMAND`, `RT_PRIMARY_AFTER_MOVE_COMMAND`) into the deployment's state folder,
  `session-hook-held.json`, which no loader reads, says `held for the schedule's next run, …`, and leaves the
  hook alone. The next tick moves the worktree, writes them to `rational-trains.env` and installs the hook; its log
  line reads `wrote the held … to …/rational-trains.env; session hook: on, …`. A rerun before that tick reads the
  hold: a held answer is settled, or the question's default when it is asked again (#537). Once the worktree is on
  your copy, the step writes them at once, an earlier run's held answers with them.
- **By hand, add a new key only once the dispatcher's worktree is on the new release**: its copy's `VERSION`
  (`<the dispatcher's worktree>/rational-trains/VERSION`, the worktree being `rt-dispatcher-<deployment>`, or
  `<OLD_MACHINE_NAMES.dispatcher>-<deployment>` until `dispatch.sh --install` renames it, beside your checkout) reads the new version, after step 7 or the first tick after the merge.
- **If its ticks already refuse**: take the key out, and the next tick moves the worktree; then put it back. Or
  move the worktree now: pull `main` into your checkout, so its copy's loader knows the key, then run
  `node rational-trains/train/update.mjs --machine`.

From 0.7.16 on, the summary says this while the worktree waits (`until the dispatcher's worktree is on …, add none
of …'s new keys to rational-trains.env by hand`). The 0.7.15 updater, which runs the update to 0.7.16, does not.
From 0.7.17 on, it says it only while the dispatcher's worktree is older than 0.7.17.

## What an update migrates

**A release that renames or removes a key, or changes what the machine step installs, ships its migration** (#561,
decision 7 of #444), and **so does a setting a deployment needs to work as intended**: it is never a manual tail
(#923). The rules:

- **Expand, then contract** (#923): a release only expands (a key, a column, a view column added; an old name stays
  readable); the matching contract (a name removed, a column dropped) ships no earlier than the next release.

- **A renamed key is read under both names for one release** (#560): the loader reads the old name as the new one,
  with a notice, and refuses both set to different values. The migration then writes the new name for you.
- **A removed key is skipped for one release** (#929): every name an entry's `removed` takes out is in `RETIRED`
  (`rational-trains/lib/settings.mjs`), `{ variable, removedIn, until, what }`, `until` the release after
  `removedIn`. While the copy's `VERSION` is at most `until`, a file that still holds the name gets one notice,
  `<file>, line <n>: <NAME> (<what>) is retired in <removedIn>, read by nothing: take it out`, and no error; the
  name never resolves to a value. Past `until` it is refused as any unknown name is, its hint saying when it was
  retired. A test (`cloud-reviewer/test/settings-retired.test.mjs`) holds the window over the list: every `removed`
  name of an entry from the previous release on is in `RETIRED`, and every `renamed` pair there has a registry
  entry whose `was` is the old name.
- **The list is `rational-trains/lib/update-migrations.mjs`**, one entry per release that needs one:
  `{ version, settings: { renamed: [[old, new]], removed: [name], kept: [[name, value]], wanted: [[name, value]], values: [[name, change]], moved: [name] }, machine: [id] }`,
  each `id` a step in the new copy's `train/update-migrate.mjs`. `kept` writes into the product file what an unset
  name read until then; `wanted` writes a value the deployment needs that unset never read (#923); either value may
  be a function of the machine (its deployment, its repository, whether Google Cloud is off) that answers `null`
  where nothing is to be written, and a name the file already sets keeps its value. `values` rewrites a value in
  place in a machine file, never the product file, or takes its line out (#662). `moved` hands a key to the project
  level (#1415): the product file gets this machine's local value where it sets none, in the update's PR (read from
  `rational-trains.env` and the deployment's own dispatch file, never from the environment or from `notify.env`,
  which is every deployment's, and as the earlier due entries leave it: 0.7.19 takes out the old display name
  first, so it never moves), and once merged a machine file's line goes where it reads the product file's value; a
  line that differs stays, this machine's override. The machine step runs an
  entry's settings when it renames, removes, rewrites or moves a value. An update runs every entry above the version it starts from and up to the
  one it brings, **oldest first**, however many releases it skips; within an entry, its machine steps before its
  settings. Every step is repeatable: a rename already done, or a name already gone, changes nothing. 0.7.29's
  machine step `tw-refresh` (#1217) lays the release's `tw` over the copy this system linked as `~/.local/bin/tw`
  when it differs (so #1184's `-u` reaches it), and touches no `tw` that is a person's own, nor lays one where none
  was installed (`machine.mjs --tw` does that). 0.7.34's machine step `journal-pull` (#1340) runs the copy's
  `train/journal-pull-schedule.mjs --install`: where the journal is BigQuery, the deployment's pull is recorded in its
  state folder (`journal-pull.json`) and its dataset gets one entry on the machine, a crontab line on Linux or a
  LaunchAgent on macOS, every 5 minutes (since 0.8.7 the shortest `RT_JOURNAL_PULL_MIN` its deployments record, #2261), which pulls every live deployment of the machine on that dataset in one run
  (`--run <project>.<dataset>`, one at a time under a lock); a local journal takes its record out, and an entry no
  live deployment pulls goes; a deployment that moved to another dataset hands its old one's entry to a deployment
  still on it (#1445). A failed install fails the step, so the ledger leaves it to the next update. 0.7.45's machine
  step `history-redact` (#1780) rewrites the ledger's records an earlier copy wrote as a record is now kept (below),
  once, and says how many: `0.7.45 machine history-redact: 2 of 5 record(s) in … redacted`. 0.7.46's machine step
  `push-guard` (#1870) runs the copy's `train/push-guard.mjs --install --root <the primary checkout>`, as the setup
  wizard's machine step now does on a fresh install, so a deployment set up before it gets the checkout's push guard
  ([Train lanes §6](train-lanes.md#the-checkouts-push-guard-1503)): `0.7.46 machine push-guard: push guard: installed in
  <the checkout's hooks folder>`, or `… already`. A hook it keeps away from (`core.hooksPath`, a hook manager that reads
  its own name, a hook it cannot read) stays as it is, and the step's line names it with the line to add: it never
  fails the step. A comment,
  any other line and the part of `rational-trains.env` below `# project` stay byte for byte.
- **In the trial**, after the release is laid and before the second settings check, the new copy runs
  `train/update-migrate.mjs --settings`. It rewrites `rational-trains.product.conf` in the trial, so the PR carries
  it. Where this machine's `rational-trains.env` or the deployment's files in `~/.config/rt-train/` hold a
  renamed or removed name, it writes migrated copies for the trial alone: the trial's own `rational-trains.env`
  (your `.gitignore` keeps it out of the commit, and the update stops if it does not), and the folder's files in
  the trial's git folder, which the check, the smoke, the release step, the cloud run and the queue read through
  `RT_LOCAL_SETTINGS_DIR`. Your own files do not change before the merge. A migration that cannot apply (a file
  that sets both names, to different values) stops the update at `the settings migration (step 3)`, nothing
  committed, the trial removed, exit 1: keep the new name alone in the file it names, then run again.
- **The machine step, dry** (#947), from 0.7.26's copy on: the same `--settings` child then runs the dry run of the new copy's
  `train/update-migrate.mjs --machine --dry-run`, in process, with this machine's `HOME` and `RT_DEPLOYMENT`, so the
  migration that cannot apply to `~/.config/rt-train/`, or the unit that does not install, is found before `main`
  moves. It builds on `--prepare`'s staging, in a scratch folder removed after it: each due settings entry on staged
  copies of `rational-trains.env` and the deployment's files, the ledger copied and read, never written. Each due
  machine step says what it would do (`machine-names`: the folders it would move, the lines it would rewrite; a step
  with no dry form says it runs at the install; `tw-refresh`: whether it would update `tw`; `journal-pull`: the record
  and the entry it would write; `history-redact`: how many records it would redact; `push-guard`: what `--install --dry-run` would write, nothing in the hooks folder), then the watchdog's install as a dry run with a line diff (`git diff
  -U0`, 12 lines a file) of each unit and script whose bytes differ from the installed one: its added lines, the
  copy's own, and each hunk's line numbers, never an installed line nor the context git puts in a hunk's header,
  since an installed unit's `Environment=` may hold a person's token and these lines go into the PR (#1052), the state move it would
  make, and `lib/skills.mjs --pointers --dry-run` and `lib/session-hook-install.mjs --install --dry-run`, which read
  the staged files through `RT_LOCAL_SETTINGS_DIR`. **The dry contract**: no live file written, no journal write (the
  tables and views wait for the install), no activation record, and `~/.rational-trains/activation.lock` not taken;
  its last line says so. The trial shows its lines after the settings check as `the machine step, dry: …`, so the
  PR's trial section carries the units' diff; a copy from before it reads `skipped: the new copy has no dry machine
  step`. A dry run that fails fails the child (exit 1, `why` naming `the machine step, dry`), so 0.7.25's updater,
  which knows no such step, stops at `the settings migration (step 3)` on it, and this one at `the machine step, dry
  (step 4)`. By hand, from your checkout: `node rational-trains/train/update-migrate.mjs --machine --dry-run --from
  <version> --to <version>`, its last line one JSON line, `{"ok":true,"dry":true}`.
- **The plugin's pin moves in the same step** (#838), from 0.7.22's copy on, on every update and not once: where
  the trial's `.claude/settings.json` registers the plugin (it enables `rational-trains@rational-delivery` and names
  its marketplace), the marketplace's `github` or `git` source gets `ref: "v<the release>"` and an `autoUpdate: true`
  beside it goes (`lib/update-migrations.mjs`, `pinPlugin`); every other key, the other marketplaces included, stays.
  The child returns the file among its files, so the updater, of this release or an older one, commits it with the
  copy, and the line `.claude/settings.json: rational-delivery pinned at v<the release> (was …)` is in the trial's
  lines in the PR. A product that does not register the plugin, or has no such file, gets none; a source that takes
  no ref (a local folder) is named and left; a file that does not parse is named and left, and stops nothing.
- **The range is kept until the machine step has passed.** Before the PR, the update writes the version it starts
  from and the one it brings to `update-migrations.json` in the deployment's state folder (mode 600; an earlier
  update whose machine step never ran keeps its older start). `--machine` resumes that range, whatever your
  checkout's copy or the latest release says now, so a checkout pulled to the release before `--machine` still
  gets every step. An update with nothing left says so: `the machine step of an earlier update, … is left`.
- **The machine step migrates up to the copy it installs, and records where it stopped** (#581). Its range ends
  at that copy's version, even past the saved range's end when main moved on before `--machine`. Once it passes,
  the version it migrated to goes into the same file (`migrated`), and a `--machine` with no saved range (a
  second machine of the deployment, its checkout pulled to the release) starts there; before the first record,
  it starts from the version the dispatcher's worktree ran before the step moved it.
- **In step 7**, once the controller has switched the dispatcher's worktree (`--machine --held`; before 0.7.24, once
  the worktree has moved), the new copy runs `train/update-migrate.mjs --machine` as a child: each due entry's machine steps, then its renames and removals in your checkout's
  `rational-trains.env` and the deployment's files in `~/.config/rt-train/`, then the watchdog and the state
  with its **own** `train/machine.mjs` (so a release that renames its watchdog units installs its own names), the
  skill pointers and the session hook. Each step it applies goes into the same file's ledger, so a second
  `--machine` applies none of them twice and says so: `the migrations 0.7.17 → 0.7.19: none applied; 3 already
  applied, as … records: …`. A failed step stops the machine step (exit 1) with the steps before it recorded:
  fix what it names, then run `--machine` again. A copy with no `update-migrate.mjs` (one older than 0.7.17, a
  downgrade) gets this updater's own install, as before.
- **What a settings step rewrote is recorded, line for line** (#952), from 0.7.26's copy on. Before it writes a file,
  the machine step appends to the ledger's `history` one record per run of lines it changed there, and the
  activation's staged step (`--prepare`) does the same in the staged ledger, which the switch makes live with the
  files: `{ update, entry, file, names, line, before, after, above, below, kept, redacted, at }`. `update` is the update's
  `<from>-<to>`, `before` and `after` the raw lines (spacing, `export`, quotes, comments; a CRLF line keeps its `\r`),
  `above` and `below` the unchanged lines around them (null at the file's start or end), `kept` how many other lines
  set one of `names`. **No record keeps a value it does not need** (#1780): `above` and `below` keep a setting by its
  name alone (`SUPABASE_ACCESS_TOKEN=…`), a blank line as it is and a comment by a hash of it (`#… <16 hex>`), enough
  for the restore to find the place; a line of a name the settings registry marks secret (or its old name) is kept
  as `NAME=…` in `before` and `after` too, and named in `redacted`. The ledger stays at mode 600, as the files it
  records, and no line a tool prints shows a value.
  Every write of the ledger keeps the history (the range kept, a step applied, `migrated`); an updater older than
  0.7.26 writes the ledger once more after the machine step, without it, so the history starts with the updates that
  0.7.26's updater, or the tick of an installed 0.7.26, runs. A ledger from before 0.7.26 holds none. A ledger that
  cannot be read (not JSON, or a history this release does not read) is never taken for an empty one: every write,
  the machine step and the restore refuse it, and it stays as it is ([If it stops](#if-it-stops)).
- **`--restore` puts back only what that update wrote** (#952): `node rational-trains/train/update-migrate.mjs
  --restore --update <from>-<to> [--dry-run]` (`RT_DEPLOYMENT=<deployment>` as for `--machine`), newest record first,
  restores each record's `before` only where its file still reads its `after` between the lines it left around it
  (read by their names and hashes; or, those lines edited, where it reads so once), and only while no other line has
  set one of its keys since. Anything else is named and left as it is: an edit made since, a key set again, two places
  that read alike, the lines around a removed line changed, and a record with `redacted`, whose secret no record
  holds, so none is written back: it is set again by hand. The restored records and every applied key of their entries go, so the same update
  run again (`--machine --from <from> --to <to>`) applies those entries again; a record it left stays. The copy, the
  ledger's `migrated` and its open range stay as they are: it is the settings' half of a rollback, which `update.mjs
  --to v<the release before>` runs for you ([Roll back](#roll-back-953)). It runs
  under the machine's activation lock (refused while an activation runs), writes nothing with `--dry-run`, and its
  last line is one JSON line, `{"ok":true,"update":…,"restored":[…],"left":[…]}`. A failed activation needs none of
  it: it already puts the files and the ledger back as they were (#934).
- **The journal's tables, in every machine step** (#931), after the settings and before the watchdog: the new copy's
  `quality/journal-install.mjs --tables`, a child, brings the journal's tables up to the copy's `quality/schema/*.json`
  through the journal's adapter, **additively**. A table is created (day partitions on its `INDEXES` column in
  `quality/sqlite-schema.mjs`, clustered by the rest, its description from its `table` line in `quality/setup.sh`), a
  column added at the table's end with its description, a `REQUIRED` made `NULLABLE`. An existing column's description
  stays as the journal has it, so an older copy never rewrites a newer one's (`setup.sh --tables` refreshes them by
  hand). The plan is printed first (`PLAN`, `REFUSE`), then applied one write per table (`OK`, `FAIL`); run again, it
  sends no write.
  Any other difference is refused by name and never sent, the journal keeping what it has: a column the journal has
  and the file lacks, a type changed, a `NULLABLE` made `REQUIRED`, a new `REQUIRED` column. On SQLite
  (`RT_GCP_PROJECT=none`) the journal's own open makes its missing tables and columns, as any first write does. It runs
  under `<state root>/journal.lock`, taken without waiting: held, it leaves `another installation applies the journal;
  the next machine step does`, with the command, and the machine step goes on.
- **The journal's views, right after the tables** (#932): `quality/journal-install.mjs --views`, a child of the same
  shape, under the same lock, makes each view of the copy through the journal's adapter, labelled with the copy's
  version: a view a newer copy labelled is kept, an unchanged one is sent nothing, any other is made or replaced, and
  only while it is still as the step read it, so a machine on an older copy never replaces a newer one's views
  ([The views owned by version](quality-metrics.md#the-views-owned-by-version-932)). On a journal several deployments
  share, only the repository recorded as `legacy_repo` replaces views; any other keeps every view already there and
  makes only a missing one (#2681, [whose the views are](second-deployment.md#4a-what-only-the-first-deployment-does-395)).
- **The journal never holds an installation back** (D2 of #961): a refusal is one line of what is left, and so is a
  read or a write that failed (a 403 on the dataset, gcloud signed out), with the command to run once it is fixed;
  the machine step goes on and passes. A column only the journal has may be a newer installation's (expand, then
  contract); any other refused change is a manual tail with `**Blocks:** next train`.
- **The system's own repository updates through the same command** (#949), `node train/update.mjs` from its
  checkout. It has no copy, so its releases are its origin's own `v<x.y.z>` tags, and it opens no PR and runs no
  queue: the factory's queue already merged and tagged the release. Where it stands is the release its dispatcher's
  worktree runs (else the version the ledger's `migrated` names, where this machine has no dispatcher worktree), to
  `--to` or the latest tag; a `--to` at or below it reads `Nothing to update: this deployment is on … or later`.
  - `--check` prints that, then the trial and its lines, and discards it: a fresh worktree at the tag (its
    branch `rational-trains/v<version>`, removed after), the settings check against this checkout's, the
    settings migration and the dry machine step on the trial's own files, then the smoke. No copy is laid and no
    skill synced; nothing is committed.
  - A plain run, or `--machine`, refuses while something runs, checks the runtime, then activates the tag
    through the controller, `train/activate.mjs`, as a tick would `origin/main`: the candidate at the tag, its
    staged migration, check and smoke, then the switch, the release's own machine step (`--machine --held`) and
    the health check, or the whole rollback. By hand, from the checkout:
    `node train/activate.mjs --check --tag v<version>`, which activates as the update does: `--check` is no dry run
    (#1163). The next tick moves the worktree on to `origin/main`,
    which a release's merge puts at the same commit. A tag below the installed release is a rollback, which the
    ticks hold until a later release ([Roll back](#roll-back-953)).
- **The bare machine step stays** (#678): from the system's checkout, pulled to the release,
  `RT_DEPLOYMENT=<deployment> node train/update-migrate.mjs --machine` (no `--from`, no `--to`) runs the
  machine step up to the checkout's own `VERSION` with no activation: from a range a failed run left open, else
  the ledger's `migrated`, else `0.7.17` (`MIGRATION_FLOOR`; each step is repeatable). It opens that range in the
  ledger first and records `migrated` only once the step has passed. In a product's copy it refuses and names
  `update.mjs --machine`. With no `RT_DEPLOYMENT` in the shell it takes the name the checkout's
  `rational-trains.env` gives, and a shell that names another deployment than that file is refused (#734).
- **The root release leaves the system's own product file alone** (#2075; #949's release migrated it):
  `train/train-release.mjs`, where the system is the repository's root, applies no update migration to
  `rational-trains.product.conf` and prints `== rational-trains.product.conf: left as it is: …` (a dry run and a
  late run too). The file is in the tree the public export reads, so a value only this deployment holds (its
  billing table, its owners) never goes there: the system's own deployment sets a project-level setting an update
  adds in its processes' environment, which the loader reads before any file. A product's copy takes the same
  entries through its update, unchanged.
- **Which command moves which machine, in a release's manual tail:** a product's deployment, the update's
  step 7 or `node rational-trains/train/update.mjs --machine` from its checkout; the system's own deployment
  (`rational-trains`), `node train/update.mjs` from its checkout, or the dispatcher's next tick.

**What is left to you:**

- **The update to 0.7.17 itself** runs 0.7.16's updater, which has no migration step, and 0.7.17 adds no entry.
  Migrations run from 0.7.17's updater on.
- **0.7.18 moves the machine's names** (#494): its machine step moves `~/.config/<OLD_MACHINE_NAMES.dir>` and
  `~/.local/lib/<OLD_MACHINE_NAMES.dir>` to their `rt-train` names, a link left at each old one, points the wizard's
  `WATCHDOG_NOTIFY_CMD` at the new folder, and replaces this deployment's watchdog units with `rt-train-watchdog`'s.
  The dispatcher's worktree keeps its old name, and still ticks, until you run `dispatch.sh --install` from the
  checkout ([The machine's own names](machine-state.md#the-machines-own-names-494)).
- **0.7.18 keeps a cloud deployment's cloud names** (#609): it writes `RT_RUNNER_REPOSITORY` as `OLD_CLOUD_NAMES.runnerRepository` and the
  jobs' old names into the product file where they were unset. A deployment with `RT_GCP_PROJECT=none` (in the
  environment, `rational-trains.env` or `~/.config/rt-train/`) gets none of them, from 0.7.19's updater on (#662).
  The product file is the product's: a product with a cloud deployment and a local one is updated from the cloud
  one. A local product that 0.7.18 already gave these lines can delete them by hand.
- **0.7.19 takes out the old display name** (#682): `RT_SYSTEM_NAME=Rational Trains`, the key's meaning before
  0.7.18, goes from `rational-trains.env` and the deployment's files in `~/.config/rt-train/`, so the deployment's
  or the repository's name titles its pushes. Any other name stays.
- **0.7.35 moves the display name into the product file** (#1415): `RT_SYSTEM_NAME` is the product's, read at the
  project level, a local value still over it. The update's PR writes this machine's local name into
  `rational-trains.product.conf` where it names none, and its machine step takes the local line out where it reads the
  same; a name of the machine's own that differs stays. Every other machine of the product, a cloud run and a fresh
  conductor then name the trains with nothing set locally. A teammate's machine keeps its line until its own machine
  step, harmlessly: the same name. Older copies refuse the line in the product file, so the rollback below 0.7.35
  bridges it ([Roll back](#roll-back-953)).
- **0.7.22 pins the plugin** (#838): the update to it, run by 0.7.21's updater, turns a registration the wizard wrote
  with `autoUpdate: true` into the pinned form at `v0.7.22`, and each later update moves the pin. Once it merges,
  each person on the team refreshed the plugin once by hand; from 0.7.26 it follows the pin by itself
  ([The plugin follows its pin](#the-plugin-follows-its-pin-950)).
- **0.7.23 writes `RT_RAILGUN_BASELINE_REPO`** (#923) into the product file of the first deployment of the
  repository check-views' #1085 hand baseline was measured on, so its check reads that baseline instead of "not
  applicable". The baseline records that repository as a digest (`quality/railgun-baseline.mjs`), matched against
  the product's `RT_REPO_OWNER`/`RT_REPO_NAME` or its origin; a named deployment, any other repository and a file
  that already sets the key get nothing.
- **0.7.24 applies the journal's tables itself** (#931): from the update to it on, the machine step brings the shared
  journal's tables up to the copy, so a release's new table or column is no `setup.sh --tables` by hand. A line it
  leaves names what it could not do.
- **0.7.24 makes the journal's views itself** (#932), after the tables, so a release's changed view is no
  `setup.sh --views` by hand. Its first run replaces every view once, since none carries a version label yet; a copy
  older than 0.7.24 still replaces them all, unlabelled, when someone runs its `setup.sh --views`. From 0.8.9 on, a
  deployment whose repository is not the shared journal's `legacy_repo` replaces none of them
  ([whose the views are](second-deployment.md#4a-what-only-the-first-deployment-does-395)).
- **0.8.4 lets the product file set the team's keys** (#2158): every key says whose it is, the team's or a machine's
  ([the settings page](rational-trains-settings.md#whose-a-key-is)), and the deployment's facts (`RT_REPO_OWNER`,
  `RT_REPO_NAME`, `RT_GCP_PROJECT`, `RT_DATASET`, `RT_BOARD_NUMBER`, `RT_TODO_LIST` and the like) and the keys that
  shape how a train or a review runs (the models, the efforts, the reserves, the timeouts) may come from
  `rational-trains.product.conf` too, a local value still over it and said. The update moves no value: an operator
  moves one by a pull request once every machine of the deployment runs 0.8.4, since an older loader refuses the line
  (#1424). Its entry names the keys (`opened`), which a rollback below 0.8.4 bridges ([Roll back](#roll-back-953)).
- **A removed key, between the merge and step 7**: from 0.7.24's tick on, the dispatcher's first tick after the merge
  activates the new release, whose migration takes the key out (#934); 0.7.23's tick, which brings 0.7.24, moves its
  worktree to it, whose loader skips the key with a notice (#929) until step 7 takes it out. A copy older than
  0.7.24 has no such window and refuses the key: there, run `--machine` right after the merge, and if it stops on
  that key itself (your checkout already pulled, so its own loader is the new one), take the line out by hand,
  then run `--machine` again. Past the window (a skipped `--machine`, two releases on), the key is refused
  the same way, with the same remedy.
- **Pull `main` into your checkout after step 7** (step 8): its older copy's loader does not know a name step 7
  wrote.
- **`notify.env` is every deployment's on this machine**: step 7 migrates it for all of them, so a second
  deployment still on an older release meets the new names there before its own update. Update the deployments of
  one machine to the same release.
- What "Needs your action first" names: a step a release cannot take for you.

## The journal step (#931)

`quality/journal-install.mjs` is the one installer of the journal's shape, the machine step's and a person's alike:
its tables, then its views (#932). Nothing in it names BigQuery: it goes through `quality/journal.mjs`.

| call | what it does |
|---|---|
| `node rational-trains/quality/journal-install.mjs --tables [--diff]` | the step, under `<state root>/journal.lock`; `--diff` prints the plan, applies nothing and takes no lock. Its last line is one JSON object, `{ ok, store, plan: { changes, refused }, did, left, held?, off? }`; exit 0 done, 1 a read or a write failed, 2 usage |
| `node rational-trains/quality/journal-install.mjs --views [--diff] [<view> ...]` | the views' step, the same lock, flags and last line: every view of `VIEWS`, or the ones named (one that is no view is usage, nothing made), in `VIEWS`' order; [another deployment's](second-deployment.md#4a-what-only-the-first-deployment-does-395) are kept, only a missing one made. `setup.sh --views` runs it after its own checks, handing it the operator's token as `RT_JOURNAL_TOKEN` (#999); unset, the system's (`RT_GCP_ACCOUNT`'s) |
| `installTables({ diff, env, log, token, fetchImpl, project, dataset, dir })` | the same in process, `RT_QUALITY_OFF=1` (the tests' switch) applying nothing |
| `installViews({ diff, names, env, log, version, deployment, pause, token, fetchImpl })` | the views' step in process: `version` the copy's `VERSION` by default, `deployment` `RT_DEPLOYMENT`'s, `pause` the wait between tries |
| `planTables({ token, fetchImpl, project, dataset, dir })` | one `tableMeta` per schema file, each table's plan `{ table, create, patch, changes, refused }`: `create` the new table's spec, `patch` the whole field list to send, every live column in it |
| `planTable(table, fields, meta, descriptions)` | that plan for one table, from its schema file's fields and its metadata (`null`: no such table) |
| `applyTables(plans, target, log)` | the creates and patches, one at a time, a refusal never sent: `{ applied, failed }` |
| `planViews({ names, version, legacy, billing, token, fetchImpl })` | each view's plan: its file rendered (`renderTemplate`, the query after its `CREATE` line) against its `tableMeta`. With `legacy` (the `legacy_repo` recorded) another repository than this one, a view that is there is `keep`, whatever its version, and only a missing one `create` ([whose the views are](second-deployment.md#4a-what-only-the-first-deployment-does-395)). A billing view says the cost is not read where the export is not there |
| `planView(view, sql, meta, version)` | that plan for one view of this deployment's own, by version alone, `{ view, sql, action, etag, line }`: `action` one of `create`, `replace`, `keep` (a newer label), `same`, `refuse` (a table under its name) |
| `applyViews(plans, { version, log, pause, token, fetchImpl })` | the writes in order, three tries ten seconds apart, each after the first reading the view again; the first view not made stops the rest: `{ made, kept, same, failed, rest, owner }` |
| `VIEWS` | the views in the order they read each other |
| `tableDescriptions(text?)` | `setup.sh`'s `table` lines, each table's description; their partition and clustering are `INDEXES`' |

The adapter's calls behind it, from `quality/journal.mjs`, each refusing on SQLite: `tableMeta(table, opts)` (one
tables.get: `{ type, fields, labels, query, streaming, etag }`, `query` a view's, `streaming` whether rows still sit in
the streaming buffer, `etag` the version of the resource read; `null` where there is no such table),
`putTable(table, { fields, partition, clustering, description }, opts)` (tables.insert), `patchFields(table, fields,
opts)` (tables.patch of the schema alone), `putView(view, { query, labels }, opts)` (tables.insert of a view, standard
SQL) and `patchView(view, { query, labels }, etag, opts)` (tables.patch of its query and labels with `If-Match: etag`).
The last two throw `Contended` where BigQuery refuses the condition, a name already there (409) or an etag that moved
(412), and a `patchView` with no etag sends nothing. On SQLite, `sqliteTables({ apply })` is the journal's own open,
`{ created, added }`, or with `apply: false` what that open would do; `sqliteViews()` is that open too, the version
that owns its views after it (`_meta.views_version`, #930).

## Your checks never measure the copy

From 0.7.15, nothing your product runs counts `rational-trains/`. Your static analysis, its baselines and its
ratchet leave it out, as if it were in `.gitignore`, and the copy holds no file a default `node --test`, Jest or
Vitest glob takes for a test (`lib/test-names.mjs` alone, which passes with no test and prints nothing). The
system's own numbers are kept and held in the system's own repository
([the rule](static-analysis.md#a-product-never-measures-the-systems-copy-404)). It holds for a committed copy and for a
release laid from a [pin](binary-install.md#the-pin-replaces-the-committed-copy-step-3-2444) alike. So:

- **An update never asks you to raise a baseline.** A change inside `rational-trains/` is not yours to count. The
  first run after the update to 0.7.15 may count less than before, since the copy's share is gone; your next
  release lowers your baselines to it.
- **Two lines are yours to add**, because the system cannot change how your own lint and format run: add
  `rational-trains/` to your ESLint ignores (`ignores: ['rational-trains/**']` in a flat config), and to
  `.prettierignore` (a first install writes this one for you).
- **If your jscpd config scans your root**, add `rational-trains/**` to its `ignore`: a report that names a file of
  the copy reads "did not run", since a copy-paste count cannot be split afterwards.
- A folder of the copy that your `.semgrep.yml` names is skipped; name your own folders there.

**Two checks of your test run do read it**, in place of the system's own tests: whether it is the release it says it is
(`copy-integrity`), and whether it starts (`system-smoke`). What each compares with depends on what your product holds
(#2751); where both files are there, the pin decides:

| | a committed copy, `rational-trains.copy` | a pinned release, `rational-trains.pin` |
|---|---|---|
| `copy-integrity` compares | the files git tracks or does not ignore, with the sha256 the record has of each | every file in the folder, with the release's own `manifest.json` there, whose sha256 must be the pin's; git is never asked |
| it fails on | a file changed, added or missing | the same, a folder that is not laid, a manifest that is not the pin's, and a pin that does not read |
| what puts it right | the edit moved to the system's repository, the copy's file restored | `rt lay`, which lays the release's files again |
| `copy-integrity.mjs --write` and `copy-refresh.mjs` | write the record, and lay a newer release | refused, with nothing written: the pin is the record, and `rt upgrade` takes it to a newer release |
| `system-smoke`, with no `rational-trains/` | runs against a made-up copy: the system is not installed yet | fails: `rational-trains/ is not laid: rt lay` |

The files the run itself adds under `rational-trains/ci/`, and `node_modules`, are left out of both. A product with neither
file reads `absent`, which passes.

## A release's artifact (#942)

A tag says which commit a release is, and a tag can be moved. A release's **artifact** keeps its exact bytes beside
it, on the system's GitHub release `v<version>`, so a rollback, a fresh install and a reproduction read what was
released. `train/release-artifact.mjs` builds it from the tag (fetched through git, `fetchTag`, as a copy refresh's
`--from` and a release older than the artifacts are) and publishes and verifies it:

| asset | what it holds |
|---|---|
| `rational-trains-<version>-copy.tar.gz` | the files a copy refresh lays (`copiedFiles`: no `test/` folder, none of the system repository's own entries such as `docs/` and the root `LICENSE`), under `rational-trains/`. Its terms ride as `lib/licenses/LICENSE`, which the release's own `ci/copy-integrity.mjs --write` lays as `rational-trains/LICENSE` before it writes the record, so every refresh and bootstrap, an older release's updater included, installs the licence (#2059) |
| `rational-trains-<version>-plugin.tar.gz` | the tree the marketplace serves at the tag (its `source: ./`, every file but a `test/` folder), under `rational-trains/` |
| `install.sh` (#2667), where the tag holds `bin/install.sh` | the install script as one self-contained file: `release-source.sh` of `lib/code-host/github/` in place of its marker line ([What the installer reads](binary-install.md#what-the-installer-reads-2667)) |
| `manifest.json` | the version, the tag, the commit, each other asset's name, size and sha256, `node` where the tag holds `lib/node-release.json` (the Node release a copy runs on, with each platform's archive and its sha256, #2667), and every copied file's sha256 as `rational-trains.copy` records it |
| `SHA256SUMS` | every other asset's sha256, the lines `sha256sum -c SHA256SUMS` reads |

**What a release holds is read from its tag, never from the version of the code that builds it** (#2667): a tag from
before `bin/install.sh` and `lib/node-release.json` builds the four files it always did, so publishing an earlier release
late and verifying one published long ago both still pass.

The manifest's own sha256 is the artifact's **digest**, printed `sha256:<hex>`. Each tarball is `git archive` of the
tag (its commit's time on every entry), then `gzip -n`, with no person's or machine's git or gzip config, so two
builds of one tag on one machine are byte-identical.

| call | what it does |
|---|---|
| `node rational-trains/train/release-artifact.mjs --build --tag v<x> --out <folder>` | the release's files into the folder; nothing is published |
| `node rational-trains/train/release-artifact.mjs --publish --tag v<x>` | builds, then `gh release create v<x> --verify-tag` with those files. A release already there that holds this build's files and passes the verify's checks against it: nothing to do, its own digest printed. One with other assets or contents, or a draft: refused, never edited |
| `node rational-trains/train/release-artifact.mjs --verify --tag v<x>` | downloads the release's assets into a scratch folder and checks each against `SHA256SUMS` and `manifest.json`, then against a fresh build from the tag: the manifest's version, tag, commit, Node and files, `install.sh`, and each tarball's tar |

Each takes `--repo <owner/repo>` (by default the system's own repository: a copy's record names it, the system's own
checkout is it) and `--from <url|path>`, the git seam a test or a local source takes (by default
`https://github.com/<repo>.git`). Exit 0 built, published (or there alike) or verified; 1 a step failed or the release
does not match, each difference one line; 2 usage or refused. In process: `buildArtifact({ tag, out, from })`,
`publishArtifact({ tag, repo, from, gh, copy, log })` and `verifyArtifact({ tag, repo, from, gh, log })`, `gh` the
adapter a test stubs.

- **Only the system's own repository publishes**, by the rule its tag follows (`train/release-tag.mjs`): a product's
  copy (`rational-trains.copy`) is refused before `gh` is asked anything.
- **A release is published once.** With the repository's immutable releases on (the owner's setting), its assets can
  no longer change; where they are off, the publish and the verify each say so in a `!!` line.
- **An older release published later never takes Latest**: the mark goes to a release only where none published is
  newer. Two publishers at once cannot leave the older one Latest either (#1013 C2): one that gave its release the mark
  lists the releases again after its create, and where a newer one appeared meanwhile, it puts the mark back on that
  one (`gh release edit <newer> --latest`), the one edit a publish makes to another release. A list or an edit that
  fails there is a `!!` line naming the command, never a failed publish: the release stands.
- **A tarball another machine's gzip compressed otherwise passes the verify** when it unpacks to a fresh build's tar,
  and the line says so; its bytes still match the release's own `SHA256SUMS`, and a publish from that machine leaves
  the release as it is.
- **The Node it names is a committed file** (#2667), `lib/node-release.json`, so a rebuild of the tag gives the same bytes.
  To raise Node, run `node rational-trains/train/node-release.mjs --write <version>`: it takes the four platforms' sha256
  from nodejs.org's `SHASUMS256.txt` for that version, and writes nothing where one is missing or the version is below
  `engines.node`. `--check` says the same of the file as it is, and the system's own tests run it.
- **A copy refresh installs from it**, and checks it first
  ([A copy refresh installs from the artifact](#a-copy-refresh-installs-from-the-artifact-944)).

### The release queue publishes each release's artifact (#943)

Right after the queue tags a release into `main` (`train/release-tag.mjs` returns its tag), and before the production
check, `train/queue-artifacts.mjs` publishes and verifies that release's artifact. Then it publishes and verifies each
earlier release from **0.7.23** on, the last before the bridge, whose tag has no published release: the tags come from
`git ls-remote --tags` of the system's repository, the releases from `gh release list`. So the first release that
rides it, 0.7.25, publishes 0.7.24's and 0.7.23's too, and a later one finds them there and makes nothing twice.

- **A failure is one `!!` line, and the release stands**, as a tag that failed does: the line names the command that
  finishes it, `node train/release-artifact.mjs --publish --tag v<x>`, then `--verify --tag v<x>`. A verify that finds
  a difference says it in its own `!!` lines. Nothing undoes the merge.
- **Only a tag of the system at the repository's root** (`v<version>`) gets an artifact: a tag beside a product
  (`rt-v<version>`) is one `==` line, and a product's copy makes no tag at all.
- **Only the queue's own run publishes**: `releaseCar` publishes nothing unless handed a publisher, and the command
  hands it `publishReleases`; a test hands it one with `gh` stubbed.

### The reviewer's image is tagged by its version (#943)

`cloud-reviewer/deploy.sh` tags every image with its commit, as before, and gives it `v<VERSION>` only where its
inputs (the paths the Dockerfile copies, `VERSION` among them) are, file for file, those of the release's own source
tag (`v<VERSION>`, or `rt-v<VERSION>` beside a product). A tree whose inputs differ is its commit tag alone, whatever
its `VERSION` says.

- **A version's first image is its image.** A deploy that finds `v<VERSION>` already published builds nothing and
  runs the job on that digest (`<image>@sha256:…`). A new one is published with `gcloud artifacts tags create`, which
  never moves a tag: of two deploys at once, the second's create fails, and it runs the first one's digest, saying so.
- **A build submitted by hand never pushes a version tag**: `cloud-reviewer/cloudbuild.yaml`'s first step refuses an
  `_IMAGE` whose tag names a version.

### The shared Gemini job follows the newest release (#951)

The one `gemini-reviewer` job a project's deployments share is redeployed by `update.mjs` alone, never by a tick and
never by `activate.mjs`: a tick that activates a release leaves the job for the next `update.mjs`.

- **After a passing machine step and health check**, `update.mjs` runs the installed copy's
  `cloud-reviewer/job-sync.mjs` (its deploy's output shown as it runs, bounded at 50 minutes) and says what it did in
  one `the shared Gemini job:` line; a failure is left, with its command, and never fails the update. The activation
  has let go of the machine's `activation.lock` by then, so the image's Cloud Build of several minutes holds no other
  deployment's tick (#1163, pinned by `update-177.test.mjs`).
- **A plain `update.mjs` on a deployment already current** (a tick installed the release) checks its health and syncs
  the job, with no trial and no PR; while something runs here it leaves the job, saying so. `--check` never syncs.
- **The newest version owns it**: an older deployment's update skips the job, and two at once deploy it once
  ([Cloud reviewer](/docs/designs/cloud-reviewer.md#the-updater-redeploys-the-job-and-the-newest-version-owns-it-951)).
  `RT_GCP_PROJECT=none` reads "no cloud job".

### A copy refresh installs from the artifact (#944)

`ci/copy-refresh.mjs` reads a release from its artifact, so an update's trial, the runtime check before it and a first
copy (`bootstrap.mjs`) lay the bytes the release published, and a rollback reads the same ones. It reads through `gh`,
signed in as you, so a private system repository reads as a public one does:

1. `gh release view v<x> --repo <source>` lists the release's assets, then `gh release download` fetches the copy's
   tarball, `SHA256SUMS` and `manifest.json` into a scratch folder.
2. The tarball's and the manifest's sha256 must be the ones `SHA256SUMS` names, the tarball's the one the manifest
   names, and the manifest's version, tag and commit the tag's own: the commit as GitHub resolves the tag
   (`gh api repos/<source>/commits/refs/tags/v<x>`).
3. The tarball is unpacked only when it holds files and folders under `rational-trains/` alone. Each file the refresh
   lays must carry the sha256 the manifest records, and the manifest may name no other.
4. Only then is a file copied, and the refresh's line names the digest:
   `copy refresh: rational-trains/ 0.7.25 → 0.7.26 (<source> v0.7.26 at <commit>, artifact sha256:<hex>): …`.

Everything else stops before a file is copied:

| what gh finds | the refresh |
|---|---|
| a release older than **0.7.23** with no artifact (no release, or one holding none of its files), in a repository gh reads | fetches the tag through git, as before, and says so in one line: `v<x> of <source> has no artifact (no release), as no release older than v0.7.23 has: its tag is fetched through git, with no checksum` |
| a release from 0.7.23 on with no artifact, or any release with part of one | refused (exit 2): it installs from its whole artifact alone. The system's repository publishes it (`train/release-artifact.mjs --publish --tag v<x>`) |
| a draft release | refused |
| an asset whose sha256 is not the one named, a manifest naming another version, tag or commit, a tarball holding anything else, a file the manifest records otherwise | refused, each difference one line |
| GitHub says no: a repository gh may not read (gh's `release not found` is checked against the repository itself, as GitHub answers both alike), gh signed out, or no `gh` | refused (exit 2): `gh auth login` as an account that reads it. Never the git fallback |
| GitHub does not answer: a network failure, a 5xx, a rate limit that outlasts gh's wait | failed (exit 1): run it again. Never the git fallback |

0.7.23 is the first release the queue publishes an artifact for (#943), so only an older one may lack it; a newer one
read from its tag would be the unchecked install this step replaces. `--from <url|path>` keeps the git seam: the tag
from that URL or folder, with no artifact, for tests and a local source. In process: `fetchRelease({ source, tag, dir,
from, gh, log })`; `refresh()`, and the trial's `releaseRuntime()` and `trial()`, take the same `gh`, the adapter a
test stubs (it throws where gh fails, gh's words on it).

### Reproduce a run at its release (#945)

A failure at another installation is replayed on what ran there: its release, and the settings its run recorded
(`settings_snapshots`, [Quality metrics](quality-metrics.md)). `train/reproduce.mjs` opens a sandbox at that release:

```
node rational-trains/train/reproduce.mjs --version v<x> [--snapshot <file>] [--dir <path>] [--source <owner/repo>] [--from <url|path>]
```

1. **A new or empty folder** (`--dir`, by default a new temporary one): a folder that holds anything is refused before a
   file is written. Under it, `home/` (the sandbox's HOME), `product/` (a fresh `git init`), `tmp/` (its `TMPDIR`) and
   `enter`, the launcher. Nothing is written outside it.
2. **The release's copy from its artifact**, as a copy refresh reads it (`fetchRelease`, above: checked against
   `SHA256SUMS`, the manifest and the tag, through `gh`, signed in as you), into `product/rational-trains/`, with its
   `rational-trains.copy`. `--source` is the system's repository (by default `RT_SYSTEM_REPO`, else the system's own);
   `--from` is the git seam, as the refresh's.
3. **The snapshot replayed, by each row's level**: an `env` or a probe row into the launcher's environment, a `local` row
   into the product's `rational-trains.env`, a `project` row into its `rational-trains.product.conf`; a `system` row comes
   with the copy's own defaults. The file is the rows of one digest, a JSON array or one JSON row per line (a query of
   `settings_snapshots` by its `digest`, exported); two digests are refused. Left out, each named in a `left out:` line:
   a variable the release does not know (its own `lib/settings.mjs --names`), `RT_GCP_PROJECT`, a value that names an
   absolute path (`/…`, `folder:/…`, `name=/…`; `~/` is the sandbox's HOME), one that cannot be written on one quoted
   line. **A secret is never set**: the ones set in the run are named on `secrets left unset:`.
4. **The facts the smoke needs** (`RT_APP_DIR=.`, `RT_QA_DIR=none`, `RT_FLAG_REGISTRY=none`) where the snapshot gives
   none, named as the sandbox's own.
5. **The copy's system smoke** (`ci/system-smoke.mjs`) runs through the launcher, then the last two lines name the
   sandbox's folder and the one line that enters it: `enter: <dir>/enter (env -i HOME=… RT_PRODUCT_ROOT=… RT_GCP_PROJECT=none …)`.

**The launcher is the only way in.** `<dir>/enter [command …]` runs the command (bash by default) in the product with
`env -i` and its own environment alone: the sandbox's `HOME`, `TMPDIR` and `RT_PRODUCT_ROOT`, `PATH`, the snapshot's
environment rows, gcloud's configuration under the sandbox's HOME with the metadata server unreachable, and
**`RT_GCP_PROJECT=none` whatever the snapshot says**, so the journal is SQLite under the sandbox's HOME and nothing
reaches a real project. Nothing else of the caller's comes in: no credential (`GH_TOKEN`, an API key), no settings
(`RT_*`, `RT_LOCAL_SETTINGS_DIR`), no configuration folder (`XDG_CONFIG_HOME`, `CLOUDSDK_CONFIG`, `GH_CONFIG_DIR`), and
the caller's `~/.config/rt-train/` is never read. Exit 0 the smoke passed, 1 a step or the smoke failed (the sandbox
stays, to enter), 2 usage or refused. In process: `reproduce({ tag, snapshot, dir, source, from, gh, log })`.

## If it stops

The summary's "What is left for you" names the command. The exit code says which kind of stop it was: 0 done or
nothing to do, 1 a step failed, 2 refused (or a wrong option), 3 something runs. A stop before the PR merges leaves
your old version in place, and it keeps working. A stop after the merge (in step 7) leaves `main` on the new
release: finish with `node rational-trains/train/update.mjs --machine` once the cause is fixed, or run the same update
again ([Run it again](#run-it-again-2673)).

- **The activation fails** (exit 1, `the machine: FAILED at <step> (…); <version> (<commit>) stays installed`, #934):
  the controller's lines above it name the step and why, and the dispatcher's worktree, this machine's files and the
  ledger are as they were before step 7. Fix what they name, then run `--machine` again; meanwhile each tick runs the
  installed release and tries the activation once more, its log line ending with the same line. `activation.json` in
  the deployment's state folder keeps the last good release and the failure beside it.

- **The target is outside your copy's reach** (exit 2, `refused: <from> → <to> is outside the releases <to> updates
  from (…); nothing was changed`): nothing was changed. Reinstall, keeping the journal, as "What is left for you"
  names ([Which releases an update reaches](#which-releases-an-update-reaches-1982)).
- **Your checkout's `origin` names no GitHub repository** (exit 2, `refused: the checkout's origin names no
  GitHub repository`): nothing was changed. Point `origin` at your product's repository on GitHub, then run again.
- **The release's artifact does not check** (`does not match its artifact`, `has a release without its artifact's …`,
  `has no release`): nothing was changed. Report it, with the lines it printed, as an issue in the system's
  repository; do not lay that release another way. **gh cannot read it** (`GitHub refused … to gh`): run
  `gh auth login` as an account that reads the system's repository, then run again. **GitHub did not answer**
  (`gh could not read …`): run again later
  ([A copy refresh installs from the artifact](#a-copy-refresh-installs-from-the-artifact-944)).
- **This machine does not run the release** (exit 2, `runtime: refused, …`): nothing was changed. Do what the
  summary names, as in [Node 24 first](#node-24-first), then run again. `--machine` refuses the same way before
  it moves the dispatcher's worktree or the watchdog, and a direct `copy-refresh.mjs --to` before it removes or
  copies a file.
- **Something runs** (exit 3): it prints what runs, such as `train #12 runs, since ...`. Wait for it to end, then
  run the command again. A train held at its first car on a skew never ends by itself: [A train keeps its
  versions](#a-train-keeps-its-versions-780) has the order. `rational-trains/train/dispatch.sh --status` shows whether a train's lock is stale.
- **A setting is missing** (exit 1, `FAILED at the settings check`): each newly ❌ line names what to add, such
  as `add RT_VERSION_LINE=<major>.<phase> to rational-trains.product.conf`. Add it on your
  `main` (the trial starts from `origin/main`, not from your checkout), then run again.
- **The product's install has no verdict** (exit 1, `❌ the product's install (RT_INSTALL_COMMAND)`, #663): the
  test runner, here or in the cloud, installs by one lockfile at the repository's root (`pnpm-lock.yaml` or
  `package-lock.json`, the key unset), or installs nothing (`RT_INSTALL_COMMAND=none`); any other command is the
  runner image's profile (#457), ❌ until `RT_INSTALL_INPUTS` names the files it reads, and ❌ for any profile the
  runner's tag refuses (`ci/runner-tag.mjs`: a Dockerfile or inputs with no command, an input that is no tracked
  file, or one holding a secret; #1318). A root with neither lockfile
  is asked, never guessed:
  `node rational-trains/train/setup/wizard.mjs --only product` asks the key, or your agent does; a root with both
  keeps one. The check stops the trial here, before any PR, where an older copy's update stopped at the queue.
  A copy older than 0.7.18 does not know the key, and its loader can refuse it on `main`
  ([A new key waits for the first tick](#a-new-key-waits-for-the-first-tick)): there, commit the root's lockfile
  instead (`npm install --package-lock-only` writes `package-lock.json`), then run again.
- **A migration cannot apply** (exit 1, `FAILED at the settings migration`): the line before it names the file and
  the two names. Keep the new name alone there, then run again ([What an update migrates](#what-an-update-migrates)).
- **The ledger cannot be read** (exit 1, `…/update-migrations.json: it is not JSON. It may hold the records … so
  nothing writes over it`, #952): the file in the deployment's state folder may hold what an update's settings are
  restored from, so no step writes over it. Put it right, or move it aside (its steps then run again, each one
  repeatable, and nothing it recorded can be restored), then run again.
- **The smoke fails** (exit 1, `FAILED at the smoke`, `the new copy does not start`): report it, with the lines
  it printed, as an issue in the system's repository. Keep working on the old version.
- **You said no, the merge was withheld, or the queue stopped before the merge** (exit 0 or 1, or 3 where another release
  into your product's `main` held its release lock): the PR stays open and the trial folder
  stays. Run the update again to go on with that PR, or do it by hand: the summary names what is left: `cd <the trial folder> && GH_REPO=<owner/repo>
  node rational-trains/train/release-queue.mjs --pr <n>`, your product's repository pinned, then `node rational-trains/train/update.mjs --machine`. The queue's own lines above say why it
  stopped. Fix what its `release stopped at` line names on the PR's branch, in the trial folder, first, as the
  summary's first step says: run as it stands, the queue stops the same way. Where the cloud run at the PR's head
  failed, fix what it names there too. On `RT_GCP_PROJECT=none` the step reads `tests on the tree being merged`,
  not `cloud tests`.
- **The queue merged, then a later step failed** (exit 1, usually production not seen serving the version): the
  update still did step 7. Finish with the command the summary names, `GH_REPO=<owner/repo>
  node rational-trains/quality/prod-verify.mjs --version <version> --pr <n>` (under `RT_COPY_UPDATE_RELEASE=none`,
  `--copy-update <version> --sha <merge commit> --pr <n>`), from any checkout of your product. Do not run the queue
  again: the PR is merged.
- **The PR's state could not be read after the queue** (exit 1): look at the PR on GitHub before anything else.
  Run the queue again only if it is open and unmerged.
- **The merge was refused (exit 1), or you said no (exit 0), for a product with no version file**: the PR stays
  open, and the summary names it. Merge it on GitHub, then run `node rational-trains/train/update.mjs --machine`
  to do step 7.
- **The trial folder is already there** (from an earlier update to another release): if that
  update's PR is open, merge it and run `--machine`. Otherwise remove the folder and branch with the `git` commands it prints, and run again. A trial
  0.7.18 or older left in the shared `rational-trains-update` folder is still found by `--machine` when it is
  this checkout's.
- **macOS:** the watchdog runs as a LaunchAgent, loaded with `launchctl`. Where it does not load, the update stops
  with `the LaunchAgent is not loaded: …`; `launchctl print gui/$(id -u)/software.omicron.rational-trains.watchdog`
  (with `.<deployment>` added for a named deployment) says its state.
- **A copy from before the system's releases**: it asks for the system's repository. Add
  `--source <owner/repo>`, or put `RT_SYSTEM_REPO=<owner/repo>` in `rational-trains.product.conf`.
- **A copy edited inside `rational-trains/`** on `main` (exit 2): the update would lose that edit. Put the change in
  the system's repository instead, restore the folder on `main`, and run again. An edit you have not pushed is not
  seen: the update starts from `origin/main`, and leaves your checkout as it is.

## What it never does

- It touches nothing of your product outside `rational-trains/`, `rational-trains.copy` or `rational-trains.pin`, the system's skill
  copies in `.claude/skills/`, the release files
  your queue reads (the version file and its manifest, the two notes, and the static baselines it lowers), and
  `rational-trains.product.conf` where a release's migration renames or removes a key in it. Beside those it
  writes the plugin's pin in `.claude/settings.json`, refreshes the issue templates a release laid (a hand-edited
  one is kept), and, on the update that crosses 0.7.33 or 0.7.40, adds the to-do rule's pointer to `AGENTS.md`
  (and `CLAUDE.md`'s import of it) and the drafts of the product and principles documents where none is there;
  on the update that crosses 0.8.4 it adds the session rules' pointer to `AGENTS.md`
  (`rational-trains/instructions/sessions.md`, #2139), and a rollback below 0.8.4 takes that exact line out
  (under `RT_COPY_UPDATE_RELEASE=none` it stays, said, for you to take out after the merge).
- It never merges around your release: with a version file, or under `RT_COPY_UPDATE_RELEASE=none`, only your
  queue merges the PR. An update to a release
  older than 0.7.15, whose copy has no `update-release.mjs`, leaves the PR open for you to release.
- It never merges with nobody at the terminal unless `main` records the owner's decision for `RT_AUTOPILOT=full`, and never
  takes up a PR that a person closed or moved on (#2673).
- It never updates while a train or a release runs.
- It never touches another deployment's dispatcher or watchdog: only your checkout's own, and only on the machine
  that runs it.
- From 0.7.14, it never lays a release this machine's Node does not run: the runtime is checked before a file
  changes.
- It never leaves the old version broken: a failure before the merge leaves `main` as it was. One before the PR
  is opened removes the trial, or keeps it for a session with `--unattended`
  ([A failed stage handed to a session](#a-failed-stage-handed-to-a-session-2678)); once the PR is open, the trial is kept for the fix, and the summary says what is
  left (above). Where a removal fails, the summary prints the `git` command to run by hand.

## Roll back (#953)

One command goes back to the release before the installed one, from your checkout (the factory's own: `node
train/update.mjs --to v<the release before>`):

```bash
node rational-trains/train/update.mjs --to v<the release before>
```

It is the update's own path, downward, and ends with the same summary, its head `== Rational Trains update: <from> →
<to> (rollback)`:

1. **Only the release just before the installed one**, from **0.7.24** (the bridge) on. A `--to` below the copy is a
   rollback, and any other such target is refused with exit 2 before a file changes: a release two back (`v<x> is not
   the release before <from>: a rollback goes back one release, the one before <from>, v<the one>, …; nothing was
   changed`), one older than 0.7.23, which has no artifact (`v<x> has no artifact to lay, …`), or 0.7.23, older than
   the bridge whose controller a rollback hands the machine to. `update-changes.mjs --to` reads the same way. A `--to`
   of the installed release still reads `Nothing to update`.
   **A pinned product goes no further back than 0.8.11** (#2825), the first release that reads a pin. A `--to`
   below it is refused with exit 2 before anything changes. Under `none` the older release's own queue would judge the
   rollback's pull request, and it takes neither the pin nor `.gitignore`'s line out. The refusal names `rt upgrade --unpin`, which gives the
   product its [committed copy](#back-to-a-committed-copy-2828) back at 0.8.11; the rollback then runs as any copy's.
2. **The installed release's names are recorded** in `pending-names.json` (#560), with its version: the older loader
   then takes a key the newer release added, in the trial's check, the candidate's, and every tick after the rollback,
   with a notice (`<NAME>: known to <from>, read once this deployment runs it`), until an update installs a release that
   reads it. The file is this machine's, read where the loader knows the deployment's name: an older project loader
   that reads no `rational-trains.env` (0.7.47's) misses it for a named deployment, and a teammate's checkout has none,
   so the product file's newer lines leave in step 3 (#2073).
3. **The trial lays the previous release's artifact**, its checksums verified ([A copy refresh installs from the
   artifact](#a-copy-refresh-installs-from-the-artifact-944)), and its own settings migration moves the plugin's pin
   back to it in `.claude/settings.json`. The plugin ahead of the copy it lays is the rollback's own skew, never a
   newly red item. Its release step writes the product's note, `Rational Trains <from> → <to> (<source>): the system's
   copy, rolled back to the release before <from>, whose changes leave with it`, from the previous copy's
   `update-release.mjs` (0.7.25's, the oldest a rollback reaches, still says `updated`). A release before 0.8.7.1 reads
   no fourth digit (#2556), so there the installed copy's own tool writes that note: it stands in the trial, in
   `.rational-trains-installed/`, for that step alone and is never committed; the templates it reads are still the
   previous copy's.
   **Below 0.7.35 and 0.8.4, the bridges of the levels** (#1415, #2158, this newer updater's, since the older copy
   knows none): before the trial's settings migration and its checks, each key a release it rolls back let the
   product file set (an entry's `moved` or `opened`: `RT_SYSTEM_NAME` below 0.7.35, the team's keys below 0.8.4,
   `rollbackBridges` in `lib/update-migrations.mjs`) goes from the trial's product file, which the older loader
   refuses there, and the PR carries that; their values go into the trial's own `rational-trains.env` where no file
   of the local level names them, so the checks read the deployment as it will run. An override, the environment's
   over every file, and every other line stay; an env file there is none of is made. The update back moves none of
   them: they stay this machine's lines until an operator moves them again by a pull request.
   **Below 0.8.6, the bridge of a value** (#2168, this newer updater's): `RT_LOCAL_RUNNER=image,host`, which no loader
   before 0.8.6 takes (an entry's `bridged`, `valueBridges` in `lib/update-migrations.mjs`), reads `image` in the
   trial's own `rational-trains.env` and in a copy of the machine's files the trial, its checks and its queue read
   (`RT_LOCAL_SETTINGS_DIR`); the live files wait for the activation, and the PR carries nothing of them. The same
   value set in the environment stops the rollback before anything changes, naming the repair: unset it, or set
   `image`, whose older meaning runs on the host when no engine answers.
   **The product file's newer lines** (#2073, this newer updater's, from 0.8.0's on): before the trial's settings
   migration and its checks, each line of `rational-trains.product.conf` naming a setting this release reads and the
   previous release's registry does not know (its `lib/settings.mjs --names`) goes, or takes back the name the previous
   release knew where this one renamed it, and the PR carries that. "What it did" names each (`the rollback's product
   file: RT_OWNERS removed`); an update back to the newer release writes each again where its migration wrote it, and a
   line set by hand is yours to set again. Every other byte stays. The factory's own root keeps its file. The newer
   release is the copy on `main` before the trial lays the older one, so an update still open in the ledger, whose
   range starts at the target, changes nothing here.
   **The factory's allow rules** (#2156, this newer updater's): the rules the last update added to `.claude/settings.json`,
   read from that update's own commit, go, and every other rule and key stays, the file itself where that update made
   it. Under `version` the rollback's PR carries that. Under `none` the older release's queue takes no change to
   them, so first a PR of their own, `Rational Trains: the factory's allow rules out, before the rollback to <to>`,
   goes through this release's queue, which takes exactly that removal; once it has merged the trial starts.
4. **Its PR, `Rational Trains <from> → <to> (rollback)`**, goes through your queue as an update's does.
5. **After the merge, this newer updater's controller** (`train/activate.mjs`, which the older copy lacks for this):
   - puts back, before any older code writes the ledger, every settings record of an entry newer than the target,
     whichever update wrote it (an update that crossed several releases keeps its older entries, #952's restore with
     the target, G11); a record whose file was edited since is named in "What is left for you" and left;
   - below 0.7.45, in the same restore (#1780): the records it keeps take back the lines around them as their files
     read them now, where those lines hold no secret (a blank line, a setting the registry knows and does not mark
     secret, a comment unless it comments out any other setting), since the older copy's restore reads them verbatim; a secret beside
     one stays its name, so that record is the older copy's to leave and name. The next update's `history-redact`
     redacts them again;
   - below 0.7.35 and 0.8.4, right after that restore and before the candidate's checks (#1415, #2158): where no
     file of the local level names a bridged key (the 0.7.35 machine step took `RT_SYSTEM_NAME`'s line out and the
     restore could not put it back, or a fresh install never had one), the installed release's product file's value
     goes into `rational-trains.env` above its project part, so the deployment keeps it under the older loader, on
     every machine that rolls back; a failed activation puts the file back with the rest;
   - below 0.8.6, last (#2168): each line of `rational-trains.env` and of the machine's files that reads
     `RT_LOCAL_RUNNER=image,host` is written `RT_LOCAL_RUNNER=image  # rollback bridge: image,host until the update
     back`; an environment that sets it stops the activation first. The update to 0.8.6 again writes `image,host` back
     on each line that still reads exactly so (its entry's `bridged`), and leaves a line the operator changed since;
   - below 0.8.11 (#2765): a schedule that runs `rt tick` gets its worktree's `dispatch.sh --tick` back before the
     older release's check, which cannot read the launcher's line, and has `rt tick` again where the activation fails;
   - then activates the previous release as any activation does: its staged migration, check, smoke, switch and its
     own machine step, or the whole rollback of all of it, the restored files and the ledger included;
   - records the ledger's `migrated` at the target, every entry newer than it unapplied, so the next update applies
     them again;
   - moves every Claude account of this machine's plugin with texts down to the pin, and leaves one of pointers where it is (#2867), with this release's
     `lib/plugin-refresh.mjs --refresh --rollback`, run under the checkout that holds it, never the dispatcher's
     worktree, whose older copy holds no such tool (#1041), then runs the health check.
   The shared Gemini job is left as it is: the newer job stays, as expand, then contract allows.
6. **A teammate's plugin stays** on the newer release, since no session hook moves a plugin down. A previous release
   from 0.7.26 on admits it on its own minor line (#950), and one from 0.8.14 on admits any plugin of pointers (#2867), so nothing is left; outside that "What your teammates
   do" names the refresh (`plugin-refresh.mjs --refresh --rollback`, or the `claude plugin` commands where the copy
   has none): a step on each teammate's own machine, never this one's, whose plugin the machine step moved down, so
   "What is left for you" still reads `nothing` (#2073). The pull line follows #1032's rule, as an update's, but for a rollback whose machine step has not
   passed: then it says not to pull `main` yet, since the retry runs from the checkout as it is, whose updater carries
   these steps and the older copy's may not (#1045).

**A tick never rolls back.** Where `origin/main` (or the tag) is below the installed release, a tick or an install
activates nothing and says `a rollback is a person's, node rational-trains/train/update.mjs --machine (#953)`, so a
revert merged by hand waits for that command, which runs the steps above: with no range open and no `--to`, a
release below the one the machine ran, or below the checkout's copy, is read as that rollback (#1045).

**The factory holds the release it rolled back to** (D2 of #963). Its `update.mjs --to v<the release before>`
activates that tag through the controller, and its record keeps `rolledBack: <the release it left>`: every tick
after it leaves the tag in place (`activation: nothing activated, <version> is held, rolled back from v<x>, until a
release later than v<x> (#953)`) until `origin/main` carries a release later than the one rolled back, which it then
activates. An update to that release or later (`update.mjs`, or `--to v<x>`) ends the hold too; a tag still below
it keeps it, and `dispatch.sh --install` keeps the held release as current (#1045). A rollback's retry line names its target,
`node train/update.mjs --machine --to v<the release before>`, since the factory keeps no range in its ledger; a
forward one names none, as a tick may pass that target before the retry, which would then roll it back.

**A release whose controller keeps no hold is refused as the factory's rollback target** (#1045): the hold is the
controller's from 0.7.26 on, and an older release's own next tick would move the machine forward again. `update.mjs
--to v<it>` then exits 2 with nothing changed and names the way: the owner pauses the dispatcher first
(`train/dispatch.sh --pause`), the rollback then runs, and the pause is the hold until its owner resumes it once
`origin/main` carries a release later than the one rolled back. A health check's hold is no owner's pause.

The state folder's move (`~/.gstack` to `~/.rational-trains`) is not undone by any rollback.
