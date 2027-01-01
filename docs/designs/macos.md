# Rational Trains on a Mac

> **Status:** built · **Issue:** #193

Rational Trains runs on Linux (WSL counts) and on macOS 13 or newer, with the
same commands on both. This page says what a Mac needs, what it does not
need, where the two differ, and how the macOS paths are proved on a project
whose own machines have no Mac (#193, from the epic #17 and #22's boundary).

## What a Mac needs

- **macOS 13 or newer**: the Login Items switch ("Allow in the Background")
  that can stop an agent is there from 13 on, and `train/deployment.mjs
  --check` reads it.
- **A macOS user who is an administrator**: Homebrew installs only for one
  (System Settings, Users & Groups). A standard user cannot install it.
- **Homebrew's `tmux`, `gh` and `node`**: `brew install tmux gh node`, or
  Node from nodejs.org's installer. Node 24 with `node:sqlite` (#214). On
  Apple Silicon, run the `brew shellenv` lines that Homebrew's installer prints
  under "Next steps" before anything else. Without them the Terminal says
  `brew: command not found`.
- **`gh auth login`**, signed in through the browser. The one-time code it
  asks for is shown in the Terminal, not sent by mail.
- **git from the Command Line Tools** (`xcode-select --install`), and
  `curl`, which macOS has. A new Mac user's git has no name or email yet, so
  set them once: `git config --global user.name "Your Name"`, then
  `git config --global user.email you@example.com`. Bootstrap and the
  wizard's machine step refuse until both are set (#380), and the name and
  email git would guess from the account and the Mac's host name do not
  count, for the commit's author or its committer
  (`git -c user.useConfigOnly=true var GIT_AUTHOR_IDENT`, then
  `GIT_COMMITTER_IDENT`, #505).
- **Claude Code from its native installer**, signed in: on a Mac its login is
  a Keychain item, not `~/.claude/.credentials.json` (below). The installer
  does not put `~/.local/bin` on the `PATH`: add the line it prints to
  `~/.zshrc` (`export PATH="$HOME/.local/bin:$PATH"`), then open a new
  Terminal. Sign in **in the Terminal** (`claude`, then `/login`), because
  the check reads that login. Signing in to the Claude desktop app does not
  count.

`node train/setup/wizard.mjs`'s machine step (#196) and the "This machine"
group of `node train/deployment.mjs --check` (#192) say which of these is
missing, with its `brew install`.

## What it does not need, and why

- **flock**: the dispatcher's and the queue's lock is `lib/lock.mjs` on macOS
  (#188), an `O_EXLOCK` open that the kernel lets go when its holder dies.
- **coreutils**: no script that runs on the person's machine calls a GNU- or
  Linux-only tool outside a line that tries the BSD or Node one first;
  `ci/test/macos-portability.test.mjs` holds every one of them to it. GNU
  `timeout`, where it is missing, is `lib/timeout.mjs`.
- **gnu-tar**: `ci/lib.sh` packs a test run's upload with what BSD tar has
  too, one `-T` a call and `COPYFILE_DISABLE=1` against its `._` files (#190).
- **bash 5**: the scripts run under the system's `/bin/bash` 3.2; the same
  test refuses `declare -A`, `mapfile`, `${x,,}` and the rest of bash 4.
- **cron**: the dispatcher's tick and the watchdog are LaunchAgents (#191).
- **Full Disk Access**: the checkout stays outside the folders macOS guards
  (next section), so a LaunchAgent reads it without it.

## Where the checkout may live, and the nights

A LaunchAgent cannot read `~/Documents`, `~/Desktop`, `~/Downloads` or
`~/Library/Mobile Documents` (iCloud) without Full Disk Access, so a checkout
there runs by day from the Terminal and fails at night. Keep it elsewhere,
e.g. `~/code/<product>`; `--check` reads ❌ "the checkout's folder" until it
is moved.

Nights run only while the Mac is awake. On AC power, `sudo pmset -c sleep 0`
(or System Settings, Battery or Energy, "Prevent automatic sleeping when the
display is off") keeps it awake; `--check`'s "sleep on AC" reads ➖ while it
may sleep.

## The two install commands

The same as on Linux, from the deployment's checkout:

1. `train/dispatch.sh --install`: the dispatcher's tick, a LaunchAgent at
   minutes 4, 24 and 44. Check it with `train/dispatch.sh --status` and
   `launchctl print gui/$(id -u)/<label>`; a tick by hand is `launchctl
   kickstart gui/$(id -u)/<label>`; remove it with `train/dispatch.sh
   --uninstall`
   ([Train dispatcher](train-dispatcher.md#installing-it-the-owners-step-after-707s-release)).
2. `node train/machine.mjs --watchdog`: the watchdog, every 600 seconds.
   Remove it with `launchctl bootout gui/$(id -u)/<label>`, then its plist
   and its copies
   ([Train lanes](train-lanes.md), "On macOS, a LaunchAgent").

Then `node train/deployment.mjs --check`: its "This machine" group reads the
platform, the commands a scheduled job finds on its own `PATH`, the Claude
login, the checkout's folder, sleep on AC, and both agents
([A second deployment §5](second-deployment.md#5-this-machine-the-dispatcher-the-watchdog-the-push-train-watch)).

## What differs from Linux

- **The lock's wrapper**: `dispatch.sh`'s `lockrun` runs `flock` on Linux and
  `node lib/lock.mjs` (flock(1)'s subset, its exits the same) on macOS. A
  `kill -9` of the wrapper alone frees the lock there while its command still
  runs.
- **The Keychain**: Claude Code keeps its login in the item
  `Claude Code-credentials`, and a second account's (a `CLAUDE_CONFIG_DIR`)
  in `Claude Code-credentials-<the first 8 hex digits of its folder's
  SHA-256>` (`lib/claude-login.mjs`, #192). Only the attributes and the exit
  code are read to say it is there; the token is read with `security
  find-generic-password -w` when the gate reads the windows, and kept in memory
  only. A dialog that asks whether `security` may use the item is answered
  Allow, never Always Allow.
- **The agents' labels**: `software.omicron.rational-trains.dispatcher` and
  `software.omicron.rational-trains.watchdog`, each with `.<deployment>` after
  it for a named deployment, in `~/Library/LaunchAgents/<label>.plist`.
- **Their logs**: the tick's in `~/.claude/logs/dispatcher.cron.log` (the
  agent's own output) beside `dispatcher.log`, the watchdog's in
  `~/.claude/logs/watchdog.log`; a named deployment's carry its name.

## The three levels of proof

1. **In the normal suite, on Linux, on every run.** Each platform switch takes
   its platform from `lib/platform.mjs`'s `platformOf()`, so a test reaches the
   darwin branch with `RT_PLATFORM_STANDIN=darwin`; recording stand-ins answer
   for `launchctl`, `security`, `sysctl` and `pmset`; the lock's darwin
   primitive is injected. What that cannot catch is a new Linux-only line,
   which `ci/test/macos-portability.test.mjs` does:
   - every `.sh` file and every bash script is listed as user-side or as
     image-side (the Linux runner image), with its reason, so a new script
     cannot dodge it;
   - a user-side script uses no bash 4 construct and no GNU- or Linux-only
     tool outside an allowed line, each allowed line a `{ file, pattern, why }`
     entry, and an entry that matches nothing fails;
   - in Node, `process.platform` is read only in `lib/platform.mjs`,
     `.credentials.json` only in `lib/claude-login.mjs`, and `flock` is
     spawned only in `lib/lock.mjs`.
2. **On a Mac.** Each `*-macos.test.mjs` has darwin-only cases, skipped
   elsewhere: the real `O_EXLOCK`, `launchctl` with a throwaway label, `plutil
   -lint`, `/bin/bash` 3.2 and BSD `date`, `ps` and `tar`.
3. **The `macos-smoke` job in GitHub Actions**, on the owner's word (#231):
   `.github/workflows/macos-smoke.yml` runs the portability test of level 1 and the cases of level 2
   on `macos-latest` or the runner its setting names (below), by hand (`workflow_dispatch`) and on a pull request
   **into `main`** that touches the platform layer's paths, with no secret, and never the
   suite: #22 keeps Actions for policy. A case that needs a signed-in Claude
   skips itself there. A car's macOS proof is its train PR's run (#990: a
   car's PR into `train/*` pushes many times, and macOS minutes bill at ten
   times a Linux minute); `gh workflow run macos-smoke.yml --ref <branch>`
   runs it by hand on any branch. Its actions are pinned by commit SHA, the
   tag in a comment beside it (`ci/test/repository-hygiene-1978.test.mjs`
   holds every workflow to that), and Dependabot's weekly `github-actions`
   update (`.github/dependabot.yml`) moves the pins (#1978).

### The check's runner is a setting, and the check says what it needs (#2169)

- **The runner** is the repository variable `RT_RUNNER_MACOS_ARM64`, named
  after the need (a macOS arm64 machine), not the check: a JSON label list,
  `["self-hosted","macOS","ARM64"]` for a lab's own Mac. Unset, the job runs
  on GitHub's hosted `macos-latest`, as before. A self-hosted runner labelled
  `macos-latest` takes no job; only the variable moves it. The owner sets it
  once the runner is registered on the repository:
  `gh variable set RT_RUNNER_MACOS_ARM64 --body '["self-hosted","macOS","ARM64"]'`,
  `gh variable delete RT_RUNNER_MACOS_ARM64` to go back
  ([the settings](rational-trains-settings.md), "the forge's repository variables").
- **The needs block** is where a check's needs live: the workflow's top-level
  `env:` line `RT_NEEDS`, one JSON object, `platform` (`darwin` or `linux`),
  `arch` (as Node names it), `tools` (commands on the `PATH`) and `session`
  (`gui`, a GUI login session: the `gui/<uid>` domain the launchd test loads
  its throwaway agent into). A key it does not know is refused, so a
  misspelt need never passes as met.
- **The preflight**, `ci/needs-preflight.mjs`, runs before any test. On a
  hosted runner a missing tool is installed as before (`brew install tmux`);
  an install that fails is a red step. On a self-hosted runner nothing is
  installed: a missing tool, another platform or architecture, or no GUI
  session (a runner started as a system service has none) **refuses** the
  job with exit 3 and one `::error title=needs refused::` line naming each
  need. A runner that does not say it is hosted (`RUNNER_ENVIRONMENT`) is
  taken for self-hosted.
- **The refusal reads as not run, never red.** Its line carries a marker
  bound to the PR head, the workflow run and its attempt; GitHub keeps it as
  an annotation of the job's check run. The code-host adapter
  (`github()` in `lib/code-host/github/ci.mjs`) reads the annotations of a failed job of
  a workflow that counts any, and only a marker of that commit, run and attempt makes it
  `not run`, with the needs in `refused`; annotations it cannot read leave it
  red. The release gate (`train/queue-red-checks.mjs`, #2155) then holds the
  merge as `not run: refused: …`, which an `**Allowed red:**` line may let
  through like any check not run. A test that fails stays red, and an earlier
  attempt's refusal never classifies a later attempt
  (`ci/test/needs-refusal-2169.test.mjs`).

### `ci/macos-check.mjs`: the one acceptance run on a real Mac

A session runs it, over SSH, on the home lab's Mac (`air-andy`, the factory's macOS
runner) and nowhere else (the owner's decision, 2026-12-27, #2815). It is never a step
the owner does by hand, so no close-out lists it among the owner's manual steps. It runs
from a clean checkout of the train branch: `node ci/macos-check.mjs`, about 15 minutes,
on power, while the runner's user is logged in to its desktop (the `gui/<uid>` domain,
which an SSH login alone does not make). Off macOS it refuses before
any stage, a platform stand-in included, and it reads no flag but `--help`.
Each stage is one line, `PASS`, `FAIL <reason>` or `SKIP <reason>`, and a
FAIL stops only the stages that need it:

- `machine`: macOS (13 or newer, or nothing else runs), the architecture,
  node and its SQLite, `/bin/bash`, git, gh, tmux, curl and claude, and a
  clean `git status`.
- `tests`: every `*-macos.test.mjs` and the portability test, with a `PATH`
  of a scratch `bin/` (`bash` → `/bin/bash`, node, tmux, gh, claude) then
  `/usr/bin:/bin:/usr/sbin:/sbin`, so Homebrew's bash and coreutils cannot
  hide a bash 3.2 or BSD fault.
- `login`, on the real HOME and read only: the default login and each named
  account's Keychain item by exit code, `train/usage.mjs`'s window line from
  the Terminal and from a throwaway LaunchAgent (the night's path, where no
  dialog can be answered), and one `claude -p` in the reviewer's environment.
  It runs on the same filtered environment as every other stage (#314): a
  shell's `GATE_USAGE_URL` would point the usage read at a stand-in.
  On the lab's Mac it is a FAIL until the owner decides otherwise: that user
  also runs CI jobs, which could read a Claude login, so it has none.
- `install`: #198's bootstrap into a scratch product from a bare clone tagged
  at `HEAD`; the product is switched back to `main` and fast-forwarded to
  bootstrap's one commit (#339), so the scratch origin `agents` clones carries
  the dispatcher. Then the wizard by an answers file (local mode, every yes/no
  answered no), whose files are committed and put on `origin/main` as a person
  would (#2815), and the read-back: `RT_GCP_PROJECT=none`, "The product's file"
  with no ❌ (a FAIL names each item that has one), and `--check`'s "This
  machine" lines.
- `agents`, under a scratch HOME: `dispatch.sh --install` for the scratch
  deployment, its LaunchAgent loaded, linted and kicked into one tick line,
  the watchdog loaded, both listed. Then the scratch product pins its own
  system, installed there as a release that does not exist (999.0.0), and
  the dispatcher's agent moves to the launcher's `rt tick` (#2765): its
  minutes, environment and log kept, loaded, and kicked into one tick line.
  A line that says no tick ran (`FAILED: rt tick`, `refused`, `skipped`) is a
  FAIL. Both agents are then unloaded.
- `release` (#2680), with no Node on the `PATH`: this checkout's own release, built and served from a local folder, then
  installed by its `install.sh` through a pipe into a home of its own in the scratch folder. Its Node is the one the release
  names, fetched from nodejs.org with its sha256 checked. Then `rt version`, a tick on the schedule's own `PATH` (it ends at
  its first line: an installed release lives in no product) and the plugin's MCP server. It passes only where every Node
  that ran is the installed one.
- `local`: SKIP until #208's rehearsal (0.7.13).

**The `release` stage and the move to `rt tick` in `agents` (#2765) have both run on a Mac**, on 2026-12-27, on v0.8.11
([the report on #193](https://github.com/omicron-soft/rational-trains/issues/193#issuecomment-8119085976)): `release` passed
in the standard run, and `agents` in a second run that passed over #2815's false FAIL of `install`. On Linux, `release`'s
test puts a local folder in place of nodejs.org, and the move's test a stand-in in place of launchd.

**It never touches** an existing LaunchAgent (it loads, kicks and boots out
only labels ending in `rtcheck-<pid>`), a Keychain item (read only: attributes and exit
codes, and the usage read takes the OAuth token into memory as `train/usage.mjs`
does; never `dump-keychain`, `add-` or `delete-`), the person's
repositories (this checkout is only cloned), `~/.rational-trains`,
`~/.config/rt-train` (and `~/.config/<OLD_MACHINE_NAMES.dir>`, its name before 0.7.18), `~/.gstack`,
`~/Library/LaunchAgents`, Google Cloud
(`RT_GCP_PROJECT=none`, `CLOUDSDK_CONFIG` in the scratch folder), GitHub
writes, or a provider key. A guard records the names, sizes and modification
times in those five folders before the first stage and compares them after
the cleanup; a difference is a cleanup FAIL naming the path. `~/.claude` is
left out on purpose: Claude Code keeps its own transcript of the one call.

**The cleanup** runs whatever happened, after a throw or a Ctrl+C: it boots
out every label of the run, `launchd-macos.test.mjs`'s `smoke-<pid>` included
when it was not loaded before the `tests` stage (#339), ends each child's process group and any tmux
server on the scratch sockets, removes the scratch folder, and checks that no
such label is still loaded. launchd keeps an "enabled" line for each scratch
label (`launchctl print-disabled`), harmless; the report's `labels:` line
names them. Exit 0 when every stage is PASS or SKIP, 1 on a FAIL, 2 on a
cleanup FAIL (with the command that removes what is left).

**The report**, pasted on #193, goes through `cloud-reviewer/lib/scrub.mjs`,
the home folder shown as `~` and the scratch folder as `<scratch>`; it names
no account, token, key or response body. Under it, what it cannot check
before 0.7.13: Google Cloud's bring-up (#201), the wizard's own machine
install and folder trust (#202), telemetry (#204, #205), Claude through an
API key (#206), the proof car and a full train and release on a real GitHub
repository (#207, #208), the push to a phone, a real night (sleep, the Login
Items switch after a restart, a checkout in a protected folder over hours),
and a tick that starts a conductor.

`ci/test/macos-check.test.mjs` runs it on Linux with stand-ins only: the
refusal off macOS, a stand-in `launchctl` that records the bootout of exactly
the run's own labels after a stage throws, a planted change in a guarded
folder, a fake token and the scratch HOME kept out of the report, and #339's
three: the scratch product on `main` after bootstrap, the login stage's
filtered environment, and a smoke label the `tests` stage left loaded booted
out, one loaded before it kept. #2680's runs the `release` stage whole on Linux, on
a release of this tree, and again on one whose Node reaches nothing, which fails.
`ci/test/macos-check-install-2815.test.mjs` runs the `install` stage alone, in a
scratch folder, with the real bootstrap, wizard and `deployment.mjs --check`.
