# The doctor: one read-only preflight of this machine

> **Status:** built · **Issue:** #1505

`node rational-trains/train/doctor.mjs` (#1505) answers one question before
anything is installed, and again whenever something stops: can this machine
run the trains, and if not, what fixes it. It gathers what three places
checked apart (`lib/config.mjs --check`, the wizard's `10-machine` step and
`train/deployment.mjs --check`), reusing their code, and adds what none of
them checked: Claude Code's permission mode and the traps of each platform.
The adapters add their own checks to the same list (#1506): the code host's, the one
`RT_CODE_HOST` names (GitHub's are in `lib/code-host/github/doctor.mjs`), and the product's, which it
declares through the doctor seam. The wizard's last step runs it before the
deployment check.

```sh
node rational-trains/train/doctor.mjs [--json] [--before-setup] [--root DIR]
bash rational-trains/train/doctor.sh [--json] [--before-setup] [--root DIR]
```

`--root` reads that checkout instead of the one the copy runs from, as the
wizard's check step does: its Next-step names the doctor with the wizard's
own `--root` (#1814).

`doctor.sh` is the entry point for a machine whose Node may be missing or too
old: in bash 3.2 and POSIX tools, it reads the Node floor from the copy's
`package.json` (`engines`, `>=24`), prints its own `FAIL` line with a `fix:`
line and exits 1 when `node` is missing or older, and otherwise `exec`s the
doctor with its arguments.

It is not the deployment check. `deployment.mjs --check` reads an installed
deployment (the board, the journal, the crontab line, the watchdog) and fails
on a machine before the install by design; the doctor reads the machine and
its settings only, and stays green on a machine that is ready to install.

## The output contract

```
ok   git installed (2.47)
warn Claude Code's permission mode (~/.claude/settings.json makes bypassPermissions the default for every session on this machine)
     fix: remove "defaultMode": "bypassPermissions" from ~/.claude/settings.json; the trains start their conductors in auto mode themselves
FAIL WSL: the checkout in the Linux filesystem (/mnt/c/Users/…/product)
     fix: clone it into the Linux home (~/), not under /mnt/<drive>/: bind mounts there are slow and lose executable bits
2 ok, 1 warn, 1 FAIL
```

- **One line per check**: `ok`, `warn` or `FAIL`, padded to five columns,
  the check's label, and in brackets what was found.
- **Under each `warn` and `FAIL`, one `fix:` line**: a command to run, or the
  one place to change.
- **A last line**: `<n> ok, <n> warn, <n> FAIL`.
- **Exit 0** with no required failure (warnings included), **1** when a
  required check fails, **2** on a usage error.
- **`--json`**: `{ checks: [{ id, label, level, required, found, fix, source }],
  status }`, `level` one of `ok`, `warn`, `fail`, `source` one of `core`,
  `code-host`, `product`, and `status` the exit code, for the wizard (#1506)
  and a bug report. The printed line does not show the source.
- **`--before-setup`**: what the wizard supplies (the settings, Claude Code's
  sign-in) is a warning, never a `FAIL`; a missing tool, a trap or auto mode
  switched off still fails. The `rt-setup` skill runs it once bootstrap has
  laid `rational-trains/` and before the wizard reads, and stops on exit 1
  with its fix lines.
- **Read-only.** It writes no file, opens no journal, takes no lease, and
  asks no network but what a check's own tool does (`claude auth status`,
  `gh auth status` and `gh api`, and the logins `config.mjs --check` reads).
  A product's check runs from a temporary folder of its own, removed when
  its turn ends. **Its own checks print no value**: a found
  item is a version, a mode, or a path written from `~`, never a token, a key
  or a setting's value, and every line passes `scrub()` as a net. A product's
  check prints what it reports, and `scrub()` catches only the shapes it
  knows: read the output, a product's lines above all, before pasting it into
  a bug report.

## The checks

A check is `{ id, label, required, platforms, setup?, source?, run(io) }`,
`run` returning `{ level, found, fix }`, or nothing where it has nothing to
say on this machine. **Three sources, one list**, in this order: the core
list (`train/doctor/core.mjs`) and the traps of this platform
(`train/doctor/traps.mjs`), then the code host's checks, then the product's
declared ones ([below](#the-code-hosts-checks-1506)). A check that throws is a `FAIL`
with its message, never a crash; a check whose `required` is false never
fails the run, its `FAIL` read as `warn`. Every read of the machine goes
through `io` (the files, the commands, the settings), so a test stands in
the kernel release file, `/etc/wsl.conf` and the managed settings.

**`rt doctor` outside any product** (#2680), as right after the install, reads
the machine alone: an installed release lives in no product, so the rows
about one, the plugin's interface and the settings, are left out until it is
called in a product's checkout or given `--root`.

**The core list names no vendor**: no code host, no package manager, no
product's install (a test reads both files for them). The code host's and
the product's adapters add their checks to the same list (#1506), and no
file of the doctor's own (`train/doctor.mjs`, `train/doctor/`) names `gh`
(`ci/test/doctor-adapters.test.mjs`).

- **the platform**: Linux, Linux (WSL) or macOS (`lib/platform.mjs`);
  anything else a `FAIL` in `PlatformError`'s words, and nothing else runs;
- **Node**, `runtimeVerdict` (`lib/runtime.mjs`): the floor of
  `package.json` and the journal's SQLite check, for the Node that runs the
  doctor, then for the one `bin/rt-node` starts the plugin's server and the
  session hook on, where it is another (#2671); a `FAIL` where it finds none;
- **git, tmux, curl and Claude Code installed**, and on Linux **crontab and
  flock**, each with its version where it says one, else a `FAIL` with its
  `brew` or `apt` line from the `INSTALL` table, which the wizard's machine
  step imports from here; Claude Code is the `PATH`'s `claude`, else the
  newest one Claude Desktop bundles (`~/.config/Claude/claude-code/<version>/`
  on Linux, `~/Library/Application Support/Claude/claude-code/<version>/` on
  macOS: `claudeCli` in `lib/config.mjs`, #2305), and its `FAIL` names both
  places; the gate's plugin check (`lib/plugin-version.mjs`), the car
  reviewer (`claude-pr.mjs`) and the close-out reviewers run the same one, or
  `~/.local/bin/claude` before Desktop's, by its absolute path
  (`claudeToRun`, #2400), so a conductor's bare `PATH` never hides it;
- **`rt` starts the launcher** (`launcher`, #2670): where the launcher is laid
  in `~/.local/bin` and the `PATH`'s first `rt` is another program (Request
  Tracker's), a `warn` naming it, with the two ways round it: the order of the
  `PATH`, or the launcher's other name, `rational-trains`. No row where no
  launcher is laid, or no `rt` is on the `PATH`
  ([the launcher](binary-install.md#the-launcher-as-built-2670));
- **Claude Code signed in**: the subscription, through `defaultLogins(…).claude`
  and `signedIn` for each account the trains use (`RT_CLAUDE_ACCOUNTS`, else
  `~/.claude`), or `RT_CLAUDE_ACCESS=api-key` with a key set; every
  `claude auth status` runs the `claude` the row above found, as the wizard's
  machine and keys steps do;
- **Claude Code's permission mode**, read from the files, never by running
  `claude`: each account's `settings.json`, then the managed settings of this
  platform (`/etc/claude-code/` on Linux and WSL, `/Library/Application
  Support/ClaudeCode/` on macOS: `managed-settings.json`, then
  `managed-settings.d/*.json` in name order). `"disableAutoMode": "disable"`,
  at the top or under `permissions`, is a `FAIL`: every conductor starts with
  `--permission-mode auto` (`train/dispatch.mjs`), and without it every
  command waits on a prompt nobody answers. `permissions.defaultMode`
  `bypassPermissions` is a `warn`: it reaches every session on the machine,
  and the trains never need it (Discussion #1449);
- **each skill listed once** (`skills.listed-once`, #2159): for each
  account the trains use, what a session in this checkout lists, read from
  the files by the plugin's own listing rule (`sessionListing` in
  `lib/plugin-settings.mjs`): the account's `settings.json`, the
  project's and its `settings.local.json` turn the plugin on or off and give
  the overrides, a personal pointer goes over a project copy of its name, and
  an override hides a bare name. A machine-wide pointer another deployment
  keeps is no duplicate while the overrides hide it; a skill still listed
  twice is a `warn` per account, naming the skills and one command: the
  sync, where the product's file turns the plugin on, else the setup's plugin
  step, `--only plugin`, answered `user`, which writes the overrides into that
  account's own file (#2870). Where the account's own settings alone turn the
  plugin on, its skills are those of the plugin it installed; one not
  installed, or whose marketplace is missing or on another source than
  declared, is a `warn` with the commands that repair it (#2900);
- **the plugin's interface loads** (`plugin.interface`, #2549): whether this
  machine's own Claude Code, which may be newer than the one a release was
  checked under, accepts the installed plugin's hooks module (`claude plugin
  validate`, read by `lib/plugin-interface.mjs`). `claude plugin list` shows a
  refused plugin as enabled, and no session draws its status line, band or
  pane: a refusal is a `FAIL` naming the file, the line and the cure. Where the
  product holds a copy or a pin (`rational-trains.pin`, laid or not) newer than
  the plugin, that is the plugin's refresh to its release
  (`lib/plugin-refresh.mjs --refresh --to <release>`, with `--config-dir` where
  `CLAUDE_CONFIG_DIR` names the account asked), after `rt lay` for a pin, whose
  release holds that file; beside any other copy it is the
  copy's update (`train/update.mjs`), and beside any other pin `rt upgrade`
  (#2755); with neither, the marketplace's and the plugin's own update. With no plugin here, no CLI or no
  verdict the row is a `warn`, "not read", never an `ok`. An absent plugin's
  cure is a teammate's two commands, the marketplace at the product's pin and
  the install at the project's scope, where `.claude/settings.json` registers
  the plugin, else the wizard's plugin step (`wizard.mjs --only plugin`, with
  `--root` where the doctor read another checkout than its own). A run of the
  CLI that fails is named by its code (`ETIMEDOUT`), never by its path. The
  system's own repository, which never loads the plugin, has no row (#2557). It
  asks in the account the doctor runs in (`CLAUDE_CONFIG_DIR`, else
  `~/.claude`). The probe, the plugin's discovery and the cure are the
  conductor host's adapter's (`train/doctor/claude-host.mjs`); the core renders
  what a host reports, and a host with no such probe has no row;
- **the settings**: `checkSettings` once, `ok` with no required group
  missing, else a `FAIL` naming the groups, its fix `node
  rational-trains/lib/config.mjs --check`, whose lines say what each item
  needs;
- **on Linux, the conductors' tmux server outside a session**
  (`conductor.detached`, #2375): for each of the deployment's sockets with a
  server up, its `/proc/<pid>/cgroup`; one in a session's scope or another
  user service (an Orca chat's `orca-serve.service`) is a `warn` naming it,
  one in its own `rt-conductor-…` unit or outside the user's manager is `ok`,
  and nothing is said where no server runs
  ([Starting the conductor](train-dispatcher.md#starting-the-conductor));
- **the shared git store's objects** (`git.objects`, #2335): the empty loose
  objects in the store every worktree of the checkout shares, which a host
  that dies during a commit leaves behind, and after which `git fetch` fails
  in every worktree. `ok` with `no empty object`; else a `warn` with their
  count, the first three paths, and each local branch and detached worktree
  head they break: its last commit is empty, git cannot walk it, or a file in
  it is an empty object. Its fix is in words: the empty files moved aside and
  kept, each branch pointed back at its last sound commit, then a fetch. It
  only reads (`train/git-store.mjs`), and walks the branches only where an
  object is empty; an empty `objects/pack/*.keep` is git's own and is not
  counted. A store that cannot be read is a `warn`, "not read"; no row with
  no checkout;
- **on macOS, the checkout's folder** (not under `~/Documents`, `~/Desktop`
  or `~/Downloads`) and **sleep on AC** (a `warn`), the deployment check's
  own `folderVerdict` and `sleepVerdict`;
- **the product's CI lays the folder before it calls it** (`pin.ci-lays`,
  #2759): while the product holds a committed copy, the CI calls
  `ci/pin-callers.mjs` finds no lay step proven before are a `warn` naming
  each file and line, five at most, its fix the command that says why and
  prints the step to add; `ok` with the number of calls where each is proven.
  No row where the CI calls nothing of the folder, beside a pin, or in the
  system's own repository
  ([Who calls the folder](binary-install.md#who-calls-the-folder-from-outside-2759)).

## The traps: one row each

`train/doctor/traps.mjs` holds a table, one row per trap, `{ platform, id,
label, required, test, fix }`. **A trap found at an acceptance that the
doctor can see from the machine is one row here and one test case** (its ok
and its problem, in `ci/test/doctor.test.mjs`, or `doctor-macos.test.mjs`
for a Mac's, which the macOS smoke runs); one that needs more than a row is
a car of its own. A `wsl` row runs where the kernel release file says
Microsoft, a `linux` row on Linux and WSL alike.

| platform | trap | level | fix |
|---|---|---|---|
| WSL | the checkout under `/mnt/<drive>/` | FAIL | clone it into `~/` in the distribution |
| WSL | `core.autocrlf` is `true` | warn | `git config --global core.autocrlf input` |
| WSL | `node`, `git` or `claude` on the `PATH` resolves under `/mnt/` (Windows' own) | FAIL | install the Linux one, or `appendWindowsPath=false` under `[interop]` in `/etc/wsl.conf`, then `wsl --shutdown` |
| WSL | systemd off (`[boot] systemd=true` missing from `/etc/wsl.conf`) | FAIL | put it there, then `wsl --shutdown` |
| Linux | your systemd instance does not linger | warn | `loginctl enable-linger $USER` |
| macOS | a job command found only on the shell's `PATH` (Homebrew), not on the scheduled jobs' (`jobEnv`); or a `claude` other than the one the dispatcher starts (`DISPATCH_CLAUDE`, else `~/.local/bin/claude`, else Claude Desktop's newest, read at each start: `conductorClaude`, #2305) | FAIL | `brew install <name>`; `DISPATCH_CLAUDE=<its path>` in the dispatcher's env file |

A path is printed from `~`, and a Windows user's folder under `/mnt/<drive>/Users/` as `<user>`: no user name reaches the output.

## The code host's checks (#1506)

A host brings its own list, and the doctor prints the one of the host that
`RT_CODE_HOST` names, knowing none by name (#2920): `setup.checks` of the
adapter the [chooser](code-host-port.md#what-a-host-brings-to-the-setup-2920)
gives. Settings that do not read give the default host's, so the doctor still
says the rest. GitHub's are in `lib/code-host/github/doctor.mjs`, with the
machine step's lines for `gh` and git's credentials and `ghLogin`, the reader of
`gh auth status`. A person's sign-in with `gh auth login` is GitHub's own.
With a GitHub App the rows are [other ones](#with-a-github-app-2965).

| check | ok | otherwise |
|---|---|---|
| **gh installed** | its version | `FAIL`, `brew install gh` or `sudo apt install gh`; on WSL a `gh` under `/mnt/` (Windows' `gh.exe`) is a `FAIL` too, and on macOS one the scheduled jobs' `PATH` cannot find |
| **gh signed in to github.com**, with the scopes the enabled operations need | `with repo`, or `with repo and project`; `GH_TOKEN` set counts as signed in, its scopes not read | `FAIL`, `gh auth login`; a missing scope, `gh auth refresh -s <scopes>` |
| **the repository can be read on GitHub** (`gh api repos/<owner>/<name>`, as the deployment check reads it) | `read` | `FAIL` naming what GitHub answered; a `warn` while the settings name no repository yet (before the wizard) |
| **the factory's own account** | `none`, and that a GitHub App can be connected | with an App, the lines below |

**The scopes come from the operations, never a fixed list** (the grill's
G6): reading the repository needs `repo`, and a board needs `project` only
where one is set (`RT_BOARD_NUMBER` neither unset nor `none`). No operation
the doctor checks needs `workflow` or `read:org`, so neither is asked for: a
boardless installation whose token lacks `project` passes, here and at the
wizard's last step. A token that lists no scopes (a fine-grained one) is
`ok`, its scopes unread. The repository's name is a setting's value, so it
is never printed.

### With a GitHub App (#2965)

Where `RT_GITHUB_APP_FILE` names [the factory's App](code-host/github-app.md), the two rows of the person's login give way to
the App's lines, in the doctor and in the deployment check alike. The settings' check counts the App as the sign-in, and the
machine step says that no login is asked for.

| line | ok | otherwise |
|---|---|---|
| **the App's key file** | mode 600, outside every checkout | `FAIL`: what is wrong with the file |
| **the App, by its key and this clock** | GitHub takes its signature | `FAIL`: the clock and by how much it is off, the key, another slug than the file's, or no answer |
| **the App is installed on the repository** | `read` | `FAIL`: the page that adds the repository, or who lifts a suspension |
| **the App's permissions** | all the trains need | a line for each of [the table](code-host/github-app.md#the-permissions) that is missing, `FAIL`, or `warn` for an optional one with what goes without it; the fix is the page where a person accepts it, and first the App's own page where the App does not ask for it yet |
| **the board, by the App's reach** | no line | `warn` where a person owns the board: no App reaches it, so that person's login is used |
| **the rules of main**, **of a train's branch** | none that stops the App | `warn`, below |
| **what still uses a person's login** | the list for this deployment | |
| **who gives a go beside the App** | `RT_OWNERS` names somebody | `FAIL`: an App never gives a go |

**The rules** are those of `main` and of a name such as `train/1.0.0`, which stands for every train's branch. A required
approval, a restriction on who may push, merge or make the branch, signed commits and a linear history, which the trains'
merge commits are not, are each a warning with its ruleset; on a train's branch so are a rule that every change come by a pull
request and required checks, since the trains push there, the release commit too (#2988). On `main` alone required checks are
none: a release waits for them. A rule against
deletion or a forced push is none. A ruleset whose bypass list lets the App pass is left out, as GitHub answers for the one
that asks (`current_user_can_bypass`); where GitHub does not say, the warning stands.

The older branch protection is read where the App has the optional `administration: read`. Of `main` it is the branch's own.
Of the trains it is each one whose pattern takes the name above, whether a branch of it is there or not, and the one on each
train's branch there is; a rule that several hold is said once (#2988). Without that permission one that is there on `main` is
said as not read, and so are the trains', as no branch tells of a pattern.

In the deployment check the App's lines are printed whole: a deployment is often called as its repository is, and so is the
App, so a name put in its place would break each link (#2988). Every other line puts `RT_DEPLOYMENT` for the name.

**For a candidate.** `setup.account({ env, settings, repo, file, owners })` of the host gives the same lines. `file` and
`owners` stand in for `RT_GITHUB_APP_FILE` and `RT_OWNERS`, so the setup reads an App before it switches it on (#2966): it
works where no line has the level `fail`. `connected` is `false` where there is no App at all.

GitHub is asked by `lib/code-host/github/app/check.mjs`, a process that only reads. No line holds a key or a token, and the
repository's name is left out.

## The product's checks: the doctor seam (#1506)

A product declares a check in the `doctor/` sub-folder of its adapters
folder (`RT_STATIC_ADAPTERS`), one `<id>.json` each, held to the envelope
(`seam: "doctor"`) and to `lib/seams/doctor.schema.json`
([Product seams](product-seams.md#the-doctor-seam-1506)). The doctor reads
the folder through the static registry (`doctorDeclarations` in
`ci/static/registry.mjs`), in the working tree, the folder named by the
target's own product file (the wizard's `--root`, never the checkout it
runs from), and runs each declaration by
the command profile (`invokeDoctor`, which writes the invocation and reads
the result as the static seam's `invoke` does): in the checkout, its
invocation and result in a temporary folder of its own, with only the
environment its declaration grants (#462), under a limit of 30 s. Nothing of
the product's is imported into the doctor's process.

| its result | the line |
|---|---|
| `passed` | `ok`, its `found` |
| `failed` | `FAIL` with the declaration's `fix` where it is `required` and its `enforcement` is `enforce`; else `warn` |
| `not-applicable`, `absent` or `disabled`, or a `platforms` list without this one | nothing |
| `unavailable`, `pending` or `cancelled`, a `.json` whose name is not an envelope name, a broken declaration, a timeout, no result, a result that breaks the table, a secret not set | `FAIL`, "the product's check <id> did not run: <why>", its `fix:` the declaration's file, whatever `required` says |

The reference declarations are in `ci/test/fixtures/doctor-product/`
(`.rational/adapters/doctor/`): **pnpm installed** and **node_modules
present**, the two assumptions the core list never makes, both run by one
small script, `present.mjs`, which a product copies to its own folder.

## The deployment check's analysis classes (#2589)

What a repository does not measure of itself is an installed deployment's
question, so it is an item of the deployment check, which the wizard's last
step runs after the doctor: **the analysis classes (RT_ANALYSIS_CLASSES)**. It
reads the files alone (the declarations, the baselines, the operator's record;
`classesVerdict` in `ci/static/class-files.mjs`) and runs no tool:

- ✅ when every [class](static-analysis.md#analysis-by-class-2589) is mapped to
  a tool with a baseline, or inapplicable by the record;
- ⚠️ naming each unmapped class and each awaiting its first reading, with `node
  rational-trains/ci/survey.mjs` as the fix; where the runs are on this
  machine (`RT_TEST_EXECUTOR=local`), also each whose tool is not installed
  here; and any product declaration that is refused, with why;
- ❌ only for a record that cannot be read, which fails every run.

## The deployment check's checks off (#2602)

A check that is off neither passes nor fails a train's cars, so a train does
not start on one the owner has not decided about. The deployment check says
so before a train is formed, in its item **the checks off
(RT_CHECK_DECISIONS)**: ✅ `none`, or with only decided ones; ⚠️ while any has
no owner decision, naming each with why. The setup's last word says the same.

**What is off** (`checksOff`, `lib/seams/checks.mjs`), read from the files, no
run asked:

- `lint`, `format`, `typecheck`: the
  [checks seam](product-seams.md#the-checks-seam-lint-format-and-types-as-declared-commands-460) runs
  none, or `RT_GATES` leaves its gate out. `lint` and `typecheck` are on where
  a tool with a baseline serves their analysis class, and none of the three is
  asked for where the record of the classes says the class does not apply;
- `test count`: the suite is read from no report (`RT_TEST_REPORT=none`) and
  its command prints no `node --test` summary, which only the `spec` reporter
  writes, or `RT_GATES` leaves `tests` out; with no suite, no lane counts a
  test either. A package script the command calls with `npm`, `pnpm` or `yarn`
  is followed to what it runs, in the folder it runs in; one picked by a
  workspace flag (`-w`, `--filter`) is not (#2659);
- `test lanes`: `RT_TEST_LANES` names lanes and `RT_GATES` leaves `lanes` out;
- `class:<id>`: an [analysis class](static-analysis.md#analysis-by-class-2589)
  that is unmapped, awaits its first reading or whose tool is not installed
  where the runs are: its tool's baseline is `off`, its policy is `off`,
  `RT_GATES` leaves its tool out, or no tool serves it. One inapplicable by
  the record, with its reason, is not off, nor is one whose tool only reports:
  its reading is shown.

**The owner's decision** ([check decision](../glossary.md#check-decision)) is
an entry of the JSON list in the file `RT_CHECK_DECISIONS` names
(`lib/seams/check-decisions.mjs`):

```json
[
  {
    "checks": ["format"],
    "reason": "no formatter is chosen for this code",
    "decided": "2026-12-22",
    "until": "2027-03-22",
    "approved": "https://github.com/<owner>/<repo>/issues/<n>#issuecomment-<id>",
    "stack": ["package.json"]
  }
]
```

`node rational-trains/lib/seams/check-decisions.mjs --draft format` prints one
with the day and the stack filled and the owner's words empty. The owner
writes a comment on an issue, a pull request or a Discussion of the repository
that names each check, the reason and the review date (`YYYY-MM-DD`); the
entry copies them and links it. An entry covers its checks while all of these
hold, and the readers say which one does not:

- today is on or before `until`;
- no manifest of a new kind or in a new folder has joined the repository
  since (`lib/stack.mjs`: `package.json`, `Cargo.toml`, `pyproject.toml` and
  the like as git tracks them, and `RT_INSTALL_INPUTS`' files; a test
  fixture's and the system's copy are left out). One that went away asks
  nothing;
- the comment is there, is by one of `RT_OWNERS` (the repository's own owner
  where that is unset), and says the entry's checks, reason and date in its
  own words: a quoted line or a hidden comment says nothing. The
  [code host](code-host-port.md#a-recorded-approval-2602) is asked at each
  reading, and no answer is no yes.

**Who reads it.** The make-up lint: a check with no decision is a ❌, which
holds `--set-state ready` and a start by hand; a decided one is an ℹ️ with its
date and link. Three trains start with checks off, each said as an ℹ️: the
proof train, a train whose first car is a
[break-in car](../../skills/train-groom/SKILL.md), and any in a rehearsal's
repository. The signal prints the held ones as `!! checks off with no owner
decision …` and the decided ones as `== checks off by the owner's decision:
…`. The tripwire holds a car that changes the key, or the file as the car's
base names it, as a security change
([Train dispatcher](train-dispatcher.md#the-tripwire-a-risky-change-waits-for-the-owner-1980)).

## The wizard's check step (#1506)

`train/setup/steps/90-check.mjs` runs the doctor (its `--json` rows, in the
target's root and environment, as the deployment check is, #523) before the
deployment check. Its lines come first, in the step's marks (`ok` ✅, `warn`
⚠️, `FAIL` ❌), a `fix:` line under each `warn` and `FAIL`. A required
`FAIL` makes the step's status 1, and its Next steps entry names the item
with `node rational-trains/train/doctor.mjs`, which prints its fix again.
The deployment check still runs after it, so the person sees both at once.
A dry run runs neither.
