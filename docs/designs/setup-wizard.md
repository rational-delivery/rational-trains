# The setup wizard: `/rt-setup` and `train/setup/wizard.mjs`

> **Status:** built · **Issue:** #17

The wizard puts Rational Trains into a product repository on Linux or macOS
(WSL counts as Linux) and proves the installation with the deployment check
(the epic, #17). It detects first and asks second, writes files, and no
database but the local journal its final check opens (and creates when
absent), can be run again with nothing changed, shows a dry run before it
writes, and ends with the check's verdict, never with the word "done".

**Two paths, one wizard** (#669). **The default is a conversation with your
agent**: open `claude` at the product's root and say "install Rational Trains
here" (or run `/rt-setup`). The [`rt-setup` skill](../../skills/rt-setup/SKILL.md)
reads the plan, offers a quick start or the full setup, asks one thing at a
time in the person's language and says how many are left, retells the dry run
in plain words (its full output on request), relays the person's yes, and ends
with the check and its Next steps, read from the run's JSON (#194). **The
manual path** is the wizard on a terminal, `node rational-trains/train/setup/wizard.mjs`
(`--quick` for the quick start), which asks each question itself (below). A
Node script does the work, so both paths share what stays deterministic and
it runs and is tested without a model: the plan, the settings writer and its
read-back, the dry run, the deployment check as the one definition of
installed, the commands that stay the person's, and no key through either.

Every question asked is the person's to answer, never a default taken unasked;
choosing the quick start is the person's word on the defaults it keeps. A
free-text one (the deployment's name, the board, the version line, the
production URL, the session hook's commands) is asked in plain words, since a
question tool needs two options or more (#590). The agent's retelling of the
dry run names every file it would change and every command it would offer,
since the person's yes is to all of it, and shows the lines as printed on
request (#669, in place of #590's line for line).

### The person's steps, two ways (#1178)

On the Mac acceptance of 0.7.28 the person's part took five terminal
windows beside the conversation, and a newcomer stopped at the first
command handed over as text. So the conversation offers **every command left
for the person two ways**, asked once and kept for the conversation: **"I run
it here, on your yes"** (recommended for whoever does not type commands) or
**"you run it yourself"**, one line, which `! <command>` runs in the same
conversation as theirs. The agent shows each command in full before it runs
it, one command per call, and Claude Code asks the person before each one
(its default mode; a mode that runs commands unasked is switched first), so
what the person confirms is what was shown. Each hand-over ends with the
reply they can send back ("done", "yes, run it").

| on the person's yes, the agent runs | why it may |
|---|---|
| the repository's steps: bootstrap's push, its pull request and the install pull request's merge (`machine-install.install-merge`, a `yes` command while it is open), the preflight's checkout and pull, the wizard's commit and push (with the push guard installed, its branch, commit, push and pull request, #1870) | the person's own repository, each change one they confirm, and a pull request undone by a revert |
| the machine's: the schedule and the watchdog (`dispatch.sh --install`, `machine.mjs --watchdog`), the cloud step's creates and `setup.sh`, every `terminal` command, run as its argv, the confirmation standing for `--confirm`'s y/N, then the wizard again to read it back | the same command the wizard would run from the person's terminal, on the same yes |
| the proof's tick now, `dispatch.sh --kick` | a train the person has already given its go |

| stays the person's, handed over as one line | why |
|---|---|
| Claude Code's own "trust this folder?", the install's last step and its one extra terminal | only Claude Code asks it, in a session opened in that folder |
| a sign-in (`gh`, `gcloud`, `claude`) | their browser and their identity |
| a key, the phone's topic | secrets: the agent never takes, shows or writes one |
| a `person` command of the cloud step (billing, a project, an identity, a key, an IAM grant) | their money and their access |
| the teammates' plugin commands, the go boxes on GitHub | another person's checkout; the train's go is the owner's word |

The command kinds below are unchanged: a `terminal` command still never runs
from the wizard without a terminal, and a `yes` command only on its relayed
`--yes`.

## Install into your product

1. **The first install, from the installed release** (#2672). One line installs
   the release on the machine ([The install](binary-install.md#how-to-install-2669)):

   ```sh
   curl -fsSL https://github.com/rational-delivery/rational-trains/releases/latest/download/install.sh | sh
   ```

   To read the script first, run `curl -fsSLO https://github.com/rational-delivery/rational-trains/releases/latest/download/install.sh`, read `install.sh`, then run `sh install.sh`.
   Then, in the product's folder:

   ```sh
   rt setup
   ```

   With no system there it runs `train/setup/bootstrap.mjs` (#198), which
   starts the product **on a pin** (#2830): on a branch of its own
   (`rational-trains/install-v<version>`) it commits `rational-trains.pin`,
   the line `/rational-trains/` in `.gitignore` and `AGENTS.md`'s line on
   `rt lay`, with the skills in
   `.claude/skills/` (`rt-setup` among them), the train templates, a starter
   `rational-trains.product.conf`, `rational-trains.env` in `.gitignore`, and
   a `VERSION` and a `CHANGELOG.md` where the product has none. The release
   itself is laid into `rational-trains/` on this machine, and git ignores it.
   Each teammate's machine needs the install line once, and then, after a
   clone, `rt lay`, or a session's start. **`rt setup --copy`** commits the
   system's files instead ([which of the two](#a-pin-or-a-committed-copy-2830)).
   It pushes
   nothing: the push and the pull request are printed for you (the
   conversation offers them, and the merge, two ways: [above](#the-persons-steps-two-ways-1178)), then, once
   it is merged, the way back to `main` (#656):
   `git -C <product> checkout main` and
   `git -C <product> pull --ff-only origin main`, so the wizard's files land
   on `main` and the session hook, which moves only a checkout on `main`,
   follows it. Its last line is `rt setup` again, which then starts the
   product's own wizard ([what it does by what is there](binary-install.md#rt-setup-2672)).

   **The other way to the same commit** is a checkout of the system; the
   plugin's `rt-setup` skill runs `rt setup` too (#2869):

   ```
   rt setup [the options below]
   node <system>/train/setup/bootstrap.mjs --root <product> [--to v<version>]
     [--source <owner/repo>] [--from <url|path>] [--copy]
     [--label <side label>] [--yes labels] [--dry-run]
   ```

   Exit 0 made, 1 a step failed, 2 refused with nothing written, 64 usage.
   - **Refused, nothing written**: `--root` is not a git checkout's root; its
     `origin` is not a GitHub repository; it is the system's own checkout (it
     holds the system at its root, or its origin is `--source`); its tree has uncommitted changes
     or an untracked file (every one counts, whatever `status.showUntrackedFiles` says),
     but for one: `.claude/settings.json` changed, staged or untracked by the
     plugin's project-scope install alone (`pluginChangeAlone` against `HEAD`,
     #1099), which the dry run names and the commit carries; a run that fails
     puts that file's bytes and index entry back as they were;
     it holds a `rational-trains.pin`, laid or not, so it is installed: `rt
     setup` lays its release and goes on, `rt upgrade` moves it (#2827);
     it holds a laid release and no pin, as `main` does between a pinned
     start's merge and the pull: the line names the pull, and says never to
     commit the folder (#2830);
     it already holds `rational-trains/` or `rational-trains.copy` (update with
     `rational-trains/train/update.mjs`); the install branch is there already
     (the line names the way back to `main` once its pull request has merged);
     or its git ignores a file the commit would hold; and what a pin cannot
     start with ([below](#a-pin-or-a-committed-copy-2830)).
   - **The committed copy** is `ci/copy-refresh.mjs`'s, at `--to` (`rt setup` names
     the installed release's) or the newest `v<x.y.z>` tag of `--source` (default `rational-delivery/rational-trains`);
     `--from` fetches it from another URL or path. A fetch refused for
     credentials reads "the system's repository is private: gh auth
     setup-git, and ask for read access".
   - **The side label, chosen once, before anything is written** (#800): the
     label every train, close-out, car and known issue of the product
     carries, by which the trains find them, so it never changes after. A
     product file that names one keeps it, and `--label` differing from it is
     refused. Otherwise `--label <name>` gives it, else the repository's name
     where it is a valid label, else one made from it: the name's first 42
     characters (from its first letter or digit, without a trailing `.`, `_`
     or `-`) and `-product`, so a reserved name (`ops`) or one past 50
     characters still makes a label (`ops-product`); `product` where nothing
     is left. The dry run names it and where it came from, so the choice is
     made before the real run (`rt-setup` asks it). The starter product file,
     the templates and the label commands all carry it; a product file with
     no label line gets one.
   - **The product's files**, each only where the product has none: the three
     train templates, labelled with the product's side label, from the fetched
     release's `train/setup/templates.json` (#437: the copy leaves `.github`
     out). A shipped template names no product: `<side-label>` holds the
     label's place (#800), where a release before 0.7.21 put the core's old
     fallback label, and both render as the product's label; an earlier
     release's text is matched under either. One that equals a template an earlier release laid is replaced, and
     the line names that version; one that matches no release is the product's
     own, kept and reported with the command that shows its diff; one whose
     history cannot be read (a release without the file) is a ❌ line, kept. The starter
     `rational-trains.product.conf` (`RT_APP_DIR=.`, `RT_QA_DIR=none`,
     `RT_FLAG_REGISTRY=none`, which the product step completes), `VERSION`
     (`package.json`'s version, else the newest `v*` tag, as three parts, else
     `0.0.0`) and `CHANGELOG.md` (its heading and the anchor line the release
     writes under). `rational-trains.env` goes into `.gitignore` when git does
     not ignore it already.
   - **One commit** on `rational-trains/install-v<version>`, cut from the
     current `HEAD`. A commit hook that rewrites the copy or its record, or
     the pin, or that adds a laid file, fails the run, named. A step that fails after the
     branch is made puts the tracked files back, removes only the paths
     bootstrap created, the laid folder and the pin among them (never a
     `git clean`), and deletes the branch. The installed releases stay as they
     are. A URL's
     user and password are never printed.
   - **The labels and the first milestone** (`train/deployment.mjs`'s
     commands, for the repository the origin names) are printed and made only
     on your yes: `--yes labels`, or y/N on a terminal.
   - `--dry-run` prints the plan and writes nothing.

   Its tests are `cloud-reviewer/test/setup-bootstrap.test.mjs`, on scratch
   repositories with a local tag as `--from` and a stand-in `gh`, and for the
   pinned start `ci/test/pin-start-2830.test.mjs` and
   `ci/test/pin-start-refused-2830.test.mjs`.
2. **Then talk to your agent in the product**: open `claude` at the product's
   root (Claude Code asks once to trust the folder: accept) and say "install
   Rational Trains here", or run `/rt-setup`. The skill runs the wizard below,
   step by step, until the check is green. **The manual path**, for whoever
   wants every step in their own hands: `rt setup` again, or
   `node rational-trains/train/setup/wizard.mjs`, from your own terminal, which asks each question itself.

The wizard never asks for a key and never takes one. A key it needs is a line
of `rational-trains.env` you fill in yourself (the line and where to get the
key are printed); then run the wizard again.

### A pin or a committed copy (#2830)

A new product starts on a [pin](../glossary.md#pin); a product already
installed is moved to one by `rt upgrade --pin` alone
([To a pin](updating.md#to-a-pin-2829)). The first line of the run, and of its
dry run, says which of the two it is, and how to have the other.

**A committed copy** is what `--copy` asks for. It is also what a product gets
where no pin can be, and then the first line and the pull request say why:

| Where | How to have a pin |
|---|---|
| the release is older than 0.8.13: its wizard does not know a pinned product | a newer `--to` |
| `--from` is given: the copy is fetched from there, and a pin is laid from an installed release | leave `--from` out |
| `--source` is not `rational-delivery/rational-trains`, and that release is not installed on this machine: the installer reads no other source | install it, then the same command |
| `--source` is not `rational-delivery/rational-trains`, and its tag names another commit than the release of that number installed here, or could not be read: that release may be another source's | install that source's own release, then the same command |

**Refused, with nothing written**, the dry run included. Each line names its
repair, and `--copy` as the way round it:

- this machine has no `rt`, or one from before the pin: the schedule and `rt
  lay` go through it, so the install line comes first;
- the product's CI calls `rational-trains/` with no lay step proven to run
  before it: the step to commit is printed
  ([Who calls the folder from outside](binary-install.md#who-calls-the-folder-from-outside-2759));
- `.gitignore` is a link, which git does not read.

## The runner

```
node rational-trains/train/setup/wizard.mjs [--plan] [--answers <file>] [--dry-run] [--only <step>]
  [--confirm] [--yes <ids>] [--quick] [--root DIR] [--json]
```

Exit 0 finished (no ❌), 1 not finished (`not finished: <N> left, below`, or a
terminal run stopped or not said yes to), 2 refused before anything ran (the
answers file, or a question named by a key), 64 usage.

**A run ends with Next steps** (#688): after its last line (`finished: …`,
`not finished: <N> left, below`, or a dry run's), a numbered block, one
entry per left step: what is left, whose it is, and its one command.

```
not finished: 2 left, below
Next steps:
  1. product: the version line (RT_VERSION_LINE)
     yours: node rational-trains/train/setup/wizard.mjs --only product
  2. machine-install:
     - Claude Code does not trust your product's folder yet
     - the watchdog's timer, enabled: not enabled
     yours, in your own terminal: node rational-trains/train/setup/wizard.mjs --only machine-install --confirm
```

- The command, by the step's commands not yet run (a failed one first), in
  the step's own order (#758): its first is a `person` command, yours, its
  own words; else a `terminal` one left makes it yours, the step again with
  `--confirm` from your own terminal; else its `yes` ones are this tool's
  next run, `--only <step> --yes <their names>`; none is yours, then
  `--only <step>` reads it again. So the proof's `proof.ready`, a `yes`
  command before the person's `dispatch.sh --kick`, is never hidden behind
  it. `--root` is carried when the run had it; `--answers` only by a dry run
  (or a preflight that stopped it), whose answers were not kept.
- An entry of several open items lists them one per line under its step,
  never joined into one; `--json`'s `what` holds them one per line too.
- Every command is printed whole on one line, its own, short: a run's
  answers are kept (below), so no command names a session's scratch file.
- The check's ❌ items each name the step that repairs them (`next` in its
  `apply`), and an item whose step already has an entry adds none.
- A finished run says so and what next: the whole run after an `--only`
  run, else `deployment.mjs --check` to read the installation again. A dry
  run with nothing left names the run itself. The conversation's own dry run
  prints none, its line naming what is left as before: its next step is its
  `Run it now?` question.
- `--json` keeps `finished` and `unfinished` as they were and adds `next: [{ step, what, whose, command }]`, `whose`
  `yours`, `terminal` or `wizard`.

**The steps are files, found by name**: every
`train/setup/steps/NN-<id>.mjs`, in file-name order, exports

```js
export const step = { id, title, detect(io, ctx), questions(facts, ctx), settled?(facts, ctx), apply(facts, answers, io, ctx) };
```

- `detect` only reads, and returns the step's facts; `ctx.facts.<id>` hands
  them to every later step. Every step's `detect` runs before any `apply`, so
  the answers are checked against every question first.
- `questions` returns `[{ id, text, default, why, valid?, consent?, essential?, fresh? }]`
  (`essential`: a quick start asks it too, below; `fresh`: only an answer given
  to this run counts, never one kept from an earlier run, #2599). A
  question that sets a setting is named by its variable
  (`deployment.RT_REPO_NAME`) and is held to the registry's validator
  (`lib/settings.mjs`); `valid` is a question's own. A `consent` question
  (`telemetry.sync`, #362) takes only an explicit answer: unanswered, it is
  left out of `apply`'s answers, never filled from its default.
- `apply` gets the answers (or each question's default) and returns
  `{ lines: [{ mark, text }], status, commands }`. A ❌ line, or a status
  other than 0, makes the run not finished. Under `io.dryRun` a step writes
  nothing (the settings writer, #195, plans the edit and shows its diff).
- `after(facts, io, ctx)`, optional (#201): once any of the step's commands
  ran, passed or failed, the runner calls it and prints its lines, and they,
  not `apply`'s, are the step's verdict. A step that makes something reads it
  again this way; when nothing ran it is not called.

**The preflight, before any step** (#656): a checkout on bootstrap's
branch (`rational-trains/install-v<version>`) whose pull request merged
into `main` goes back to `main` first, since the deployment step can already
write the tracked product file there and the commit would need a second pull
request. Merged is read from git (the branch's `HEAD` in `origin/main`), else
from the pull request (`gh pr list --head <branch> --base main --state merged`),
never from the copy's blob, which a squash leaves the same. The runner
then offers two `yes` commands, `preflight.checkout` (`git checkout main`)
and `preflight.pull` (`git pull --ff-only origin main`, only after the
first ran), and reads no step until both ran: without their yes, under
`--dry-run`, or when one fails, it prints them and ends `not finished`
(exit 1; `--plan --json` reads `{ "preflight": …, "steps": [] }`). With
them, `--plan` too, every step's `detect` reads `main`. It stops with a ❌
and its repair instead when tracked files are changed (`git stash`, the two
commands, `git stash pop`), when `main` is checked out in another worktree
(run the wizard there), or when the pull request cannot be read
(`gh auth status`). Any other branch, a detached `HEAD` and an install branch
whose pull request has not merged read as before; so does a facts branch with
no commit past `main`, which carries nothing a pull request merged (#1950). A later `--yes
preflight.*` on `main` is no ❌. **A checkout already on `main` whose pull
has not run** (#726: `preflight.checkout` ran, `preflight.pull` waited or
failed) is offered `preflight.pull` alone, and no step reads before it ran:
a local install branch that `HEAD` lacks while `origin/main` holds it (or
its pull request's merge commit, read with `gh`), and `HEAD` behind
`origin/main`. A `main` behind for another reason reads as before. The
printed continuation keeps the run's `--only`, so a `--only check` run never
becomes a whole installation. Its tests are in
`cloud-reviewer/test/product-on-main-592.test.mjs`, on scratch repositories.

There is no list of steps: a later car adds a step by adding a file, so cars
in parallel lanes never touch the same file. A file named `NN-<id>.mjs` that
exports no `step` of that id stops the wizard with its name.

**What a person reads is plain** (#653, a part of #669): a step's `title`
and each question's `text` and `why` name no issue number (`#N`), no setting
(`RT_*`), no script path and no factory word (worktree, lease, journal, Train
Guard, dispatcher, loader, "decision N"); each question says what its answer
is used for and what a product without that thing answers. A command in
backticks is the person's to run, so its script path is allowed; a JSON
sample and a settings file's diff line are data, shown as they are. The ids
stay as they are: answers files and `rehearsal.mjs` answer by them, and the
settings live under their own names in `--plan --json`, the files and the
docs. `cloud-reviewer/test/setup-voice-669.test.mjs` holds it: it runs every
step through a stand-in `io` twice, once on a blank machine and once with
everything signed in and a cloud project named, and refuses any such word in
a title or a question, and any change of a question id. The lines every step
prints (and their commands' reasons) read 0 such words (#684, #685): the
check's too, run on the stand-in product through a stand-in `io`, and the
runner's own lines (a settled answer, a refusal, a command not run or
failed).

**Each ❌ is three parts** (#684 for `deployment`, `product` and
`machine-install`, #685 for every other step and the runner): what happened,
one command that fixes it (or the answer to give), then "run this step
again"; the Next steps block prints that run's command. A refusal before any
step ends `Nothing ran: <its fix>, then run the wizard again.`; a command
that failed reads `❌ failed (exit N), its output not shown here: run it
yourself to read why, then run this step again`. A command in backticks may name the setting it sets or unsets
(`` `unset RT_BOARD_NUMBER` ``), as it may name its script. A loader's
refusal is quoted after `the settings:`, since it names its own file and
line. A file's diff is shown one line each, as data (`  + RT_X=…`), never
joined into a sentence. The product step's settings left unset read as one
line of plain names ("extra test lanes; notes for your reviewers; …"), and
those the machine or the system keeps as a count.

**What a person reads is said plainly; `--json` keeps the ids** (#685). A
command reads `$ <its argv>   (<whose>: <why>)`, whose being "on your yes",
"from your own terminal" or "yours to run", a `yes` one adding the
`--yes <step>.<id>` that runs it; its kind and its name stay in `--json`. A settlement that opens with a setting's line shows
that line as code (``Keep current (`RT_TELEMETRY=off`)``), and `--plan --json`'s
`settled` keeps it as written. Where a key was found is said as code
(`` found ✅ (`DEEPSEEK_API_KEY`) ``), the facts keeping it as found.
`node cloud-reviewer/test/setup-voice-669.test.mjs --print` prints every
string it collects, the runner's last, for a copywriter to read.

**`io`** is what a step may touch: `root`, `home`, `env`, `dryRun`, `tty`,
`run(file, args)` (no shell, a 30 s timeout, its output kept and never echoed
on a failure), `gh(args)`, `say(line)`, `prompt(question)` (a line typed at
the terminal, `null` once its input ends: Ctrl+D or Ctrl+C), `ask(question)`
(the y/N of `--confirm` and of the run, read through `prompt`: the input's end
is a no) and `settings()`, the loader for the root.
Tests pass a fake one (`cloud-reviewer/test/setup-wizard.test.mjs`).

The runner's `main()` only parses the arguments and hands each part of the
run to a function of its own (#1234): the answers, the settings and the last
run's kept answers, each refused before any step reads (`runOf`); the
preflight back to `main` (`moveToMain`); every step's `detect` and the
answers' refusals (`readSteps`); then `--plan` (`showPlan`), the
conversation (`converse`) or the run itself (`applyAll`).
`cloud-reviewer/test/setup-wizard-main.test.mjs` runs the refusals before
any step through `main()`.

**`--plan [--json]`** runs every `detect` and prints each step's facts and the
questions still open. For a person, the facts are `key: value` lines, a
nested one by its dotted key (`origin.owner: acme`), never one line of JSON
(#686). Each question comes with its default, why and `choices`: the words a
question's `valid` closes it to (`["yes", "no"]` for any yes/no spelling,
`["cloud", "local"]`), or `null` for free text, so the skill asks each in its
shape and never guesses it (#590). In the JSON each question carries
`progress`, `{ step, steps, question, questions }`, the numbers the terminal
shows (below), for the agent to say in its own words. A question a step's `settled` names is
not asked, and the plan says so in one line, `➖ <name>: Keep current
(<settlement>), not asked` (`settled: [{ name, by }]` in the JSON, #654). A
question still asked whose value is already set shows `Keep current (<value>)`
in place of its default, and its JSON carries `current` beside a `default`
that is the same value (#687, below). The facts pass a scrub:
a string that holds the value of a registry entry marked `secret` (from the
environment or the local files) is dropped with its key, never printed. A
settings file the loader refuses stops the wizard before anything is read.

**A run keeps its answers for the next one** (#758): a run that is not a
dry run writes the answers it had (the file's, and the conversation's) to
`setup-answers.json` in the deployment's own state folder (`stateDir`, the
deployment as `rational-trains.env` names it once the run's steps have
written it; mode 600) with the checkout's path, and a run from the same
checkout reads them from there before any `--answers` file, whose answers
win; another checkout's are neither read nor dropped. So the install's later runs, and every
command a person is handed, need no `--answers`. A whole run that finishes
(no `--only`) drops the file, so a later run is a repair that offers Keep
current, never an old answer; a finished `--only <step>` run drops that
step's answers alone, so the next `--only` of it asks again (#822 C15); an
unfinished run's are asked again too by an `--only <step>` conversation in a
terminal, Enter keeping the last answer, so a kept yes to the push or a kept
no to the plugin is taken back without a hand edit (#1248); the
uninstall drops it with the state folder's other disposable files. A kept
answer goes through the same refusals as a file's, and a refusal names the
file, except a kept answer to a question its step no longer asks (a local
journal's `deployment.journal`, say), which is dropped; the same answer
given now is still refused (#822 C16). Answers that could not be written
(the folder not writable) say so in a ❌ line naming `--answers` again.

**`--answers <file>`** is a JSON object `{ "<step>.<question>": value }`.
Refused with "the wizard never takes a key: put it in rational-trains.env
yourself", and nothing runs, when:
- a name is a secret variable of the registry (`ANTHROPIC_API_KEY`,
  `keys.ANTHROPIC_API_KEY`);
- a value starts with a known key prefix (`sk-`, `ghp_`, `github_pat_`,
  `AIza`, `gho_`, `ghu_`, `ghs_`, `ghr_`), whatever its question;
- a value is 32 or more characters of `[A-Za-z0-9+/=]` alone, unless its
  question's validator accepts it (a repository name, a dataset, a project
  id) or it is a path, one that starts with `/` or `~/`
  (`/Users/johnsmith/Documents/projects/myapp`): a value with a `/` only
  inside it is a key, not a path (#296).

The first two, and the third for a question named by a registry variable, are
checked before any step's `detect`; the third for a question with a validator
of its own once the questions are known, before any `apply`. An unknown name
is refused with the nearest known one, and a value its validator refuses with
the validator's words; a refusal never quotes the value. Under `--only`, an
answer for another step is kept for that step's run. An answer to a question
no longer asked because it is settled (`telemetry.sync` once `RT_TELEMETRY`
is set, `cloud.gcpAccount` once `RT_GCP_ACCOUNT` is set or in local mode (#654), `machine-install.push` once the deployment has its own `WATCHDOG_NOTIFY_CMD` (#661), the product's
`RT_VERSION_LINE`, `RT_PRODUCTION_URL`, `RT_TEST_COMMAND`, `RT_POSTHOG_PROJECT_ID`, `RT_COPY_UPDATE_RELEASE` and `anchor` once
its file holds them, its `RT_AUTOPILOT` once a choice of the mode in effect is recorded (#2599), the session hook's three once a file or the hold holds
them) is skipped with
`➖ <name>: Keep current (<settlement>), the answer is not used`, so one answers
file runs the wizard again unedited (#441). A step names its own settled
questions with an optional `settled(facts, ctx)`, `{ <question>: <settlement> }`,
from which its `questions` leaves them out, so the two cannot drift (#537);
since #687 every step that settles a question has one (telemetry's too), and
the wizard keeps no list of its own.

**A rerun is a repair: each value already set offers Keep current** (#687). A
question still asked whose value a file already holds carries `current`, that
value, and an unanswered one keeps it: the runner hands it to the step in
place of the default, and a `consent` one reaches its step unanswered, which
then keeps what its file says. Which questions carry it:
- `deployment`: each value its env file keeps (the name, the trains' name, the
  project, the dataset, the region, the board), the test machine resolved
  above the system, cloud or local once the step has written
  `RT_GCP_PROJECT`, the board as none and each offered reviewer as yes or no
  once installed (or once the product file lists the reviewers);
- `machine-install`: the session hook's three under `--only machine-install`,
  and the push as no where the hook was answered but no push command was
  written (a yes always writes one), and as yes where the command is the one
  the wizard wrote (#1179);
- `telemetry`: its answer under `--only telemetry`, as yes or no.
A rerun over a full install demands no answer: every question offers Keep
current, Enter through them all, then y, changes no byte (the tests run it
through the deployment step, and through the product, machine-install and
telemetry steps on a terminal).

**On a terminal, with no `--answers`, the wizard asks its questions itself**
(#686): the manual path. Run from the person's own terminal (standard input
and output both a TTY), with no flag or with `--only`, `--confirm`, `--yes`
or `--dry-run`, it says how many questions are open, then asks each in turn
under `Step N of M · question K of L`: N is the question's step among the
run's M steps (a step with no question counts too), K its place among the L
open questions. Each shows its text, its why and its default:
- **Enter keeps the default**, as an answers file that leaves the question out
  would (a `lateDefault` one gets `null`); with no default the question stays
  unanswered. A question whose value is set reads `Enter: Keep current
  (<value>)`, a `consent` one too, and Enter keeps it (#687). The count opens
  with the questions to answer and the set values to keep or change
  (`No questions to answer and 9 set values to keep or change, then a dry
  run: …`), then each settled one as the plan says it. A choice question takes one of its words or the start of one
  (`y`, `n`, `c`).
- **A `consent` question takes only a typed answer**: a bare Enter is refused
  and the question asked again (#362), unless it has a current value to keep.
- **Every typed answer goes through `keyRefusals` and `answerRefusals`**, as
  an answers file's does. A refused one is named without its value
  (`❌ that answer looks like a key, and the wizard never takes a key: …`,
  `❌ that answer is not valid (the value is not shown)`) and asked again. A
  question named by a secret variable is never asked: the run is refused
  (exit 2) before the first one. A default holding a secret's value reads
  `(a secret, not shown)`.
- **The input's end** (Ctrl+D, Ctrl+C) stops it, nothing written: exit 1.

Then the dry run of those answers, exactly as `--dry-run --answers` prints
it, then `Run it now? [y/N]`: on y the run, every step read again; anything
else ends with nothing written, exit 1. With `--dry-run` it ends at the dry
run. Each command still waits for its own yes, `--confirm`'s y/N or `--yes`,
as with an answers file. `--plan`, `--json` and `--answers` never ask, nor
does a run with no terminal (the skill's).

**A quick start, or the full setup** (#669). `--quick` asks only what a
person must decide themselves: a question its step marks `essential`, a
`consent` one (telemetry, and how far the trains run on their own, #2599), and one with no default (a `lateDefault` one has
its step's). The essential ones are where the records live and the tests run
(cloud costs money, local nothing), whether to keep an earlier installation's
records, the version line (a released number stays), the install command
(never guessed), the notices to your phone, and the session hook (it changes
each Claude Code account's settings). Every other question keeps the value
already set or takes its default, as an answers file that leaves it out
would, and the dry run shows each; a set value is not asked again. On a
terminal the count opens `Quick start: N questions to answer, …`, then `The
other M keep their defaults or the values already set, each shown in the dry
run.`, and `Step N of M · question K of L` counts the quick questions alone.
`--plan --json --quick` lists the questions it asks, their `progress` counted
among them, and each step's `defaults`, `[{ name, text, default }]`, the ones
it keeps; `--plan --quick` prints each as `➖ <name>: <value>, a quick start
keeps it, not asked`. A run's `--json` carries each command's `why` beside its
`argv`, which the skill hands over with it. `quickAsks` (`wizard.mjs`) is the
rule, and `cloud-reviewer/test/setup-wizard.test.mjs` holds the real steps'
questions to it.

**The kinds of command** a step returns, `{ id, kind, argv, why }`, and the
runner alone decides how each runs. Each is shown as its exact argv first,
named `<step>.<id>`:

| kind | runs | for |
|---|---|---|
| `yes` | after the person's yes: `--yes <step>.<id>,…` (the skill relays it), or y/N with `--confirm` on a terminal | GitHub labels, the proof car's issues, `notify.sh --test`, a key's one test call |
| `terminal` | only from the person's own terminal, on a TTY, y/N per command with `--confirm`; without a TTY it is printed and not run | cloud resources' creates, `setup.sh`, crontab, systemd, launchd |
| `person` | never by the wizard: printed | billing, a project, an identity, a key, every IAM grant |

`--dry-run` runs no command, whatever `--yes` or `--confirm` say, and writes
nothing. **A dry run reads what the earlier steps would write** (#591): a
step's `apply` may return `planned`, the values it would write (the
deployment step returns its `rational-trains.env` lines and the product
file's reviewer lines), and the runner lays them over the environment the
later steps read, where the environment leaves them unset (the environment
wins over a file, as the loader reads it). So a local install's dry run reads
the cloud step ➖ and names the conductors' folder of the deployment it will
write, as the real run does. A command that fails is ❌ with its exit status; its output is not
shown, since it may quote a value. A `--yes` id no step returned is ❌ too.

## The steps, in order

| file | step | detects | asks | writes | commands | car |
|---|---|---|---|---|---|---|
| `10-machine.mjs` | machine | the OS, Node and `node:sqlite`, git and gh (logins, scopes), claude's login, gcloud, tmux, curl, the service manager, cores and memory | nothing | nothing | none | #196 |
| `20-keys.mjs` | keys | each model's key in `rational-trains.env` or a login, found or missing, never a value; the env file's mode and ignore | a test call per model found, default no | nothing | `yes`: one test call per key | #197 |
| `25-claude-access.mjs` | claude-access | the keys step's Claude (the subscription, the API key or none), `RT_CLAUDE_ACCESS`, and whether `ANTHROPIC_API_KEY` is in `rational-trains.env` | nothing | `RT_CLAUDE_ACCESS=api-key` where the keys step found the key in that file and no subscription | none | #206 |
| `30-deployment.mjs` | deployment | the origin, the Google Cloud project, the Gemini job | the deployment's name, its trains' display name (#470), cloud or local journal, the board (or a new one, #1104), the reviewers the keys allow | `rational-trains.env`, the product file's display name (#1415) and reviewer lines | none | #200 |
| `35-github-app.mjs` | github-app | the host, the App in use, the Apps of the same account this machine holds, whether owners are named | on GitHub only: reuse, kept, connect, make or skip, default skip; to connect, a client ID, a key file's path and a yes to replace a key; who gives a go, where nobody is named | the key's file in `~/.config/rt-train/github-apps/`, then, once every check passes, `RT_OWNERS` and `RT_GITHUB_APP_FILE` ([the App](code-host/github-app.md#the-setups-step)) | none; a new App is made only on a terminal | #2966 |
| `40-product.mjs` | product | the product's tree: its package, scripts, version, changelog, migrations | the version line, where a release is served, the test script | `rational-trains.product.conf`, every project key a value or `none` | none | #199 |
| `45-plugin.mjs` | plugin | `.claude/settings.json` (a file that does not parse is ❌, never written over), whether it enables `rational-trains@rational-delivery` with the rule's overrides, the source the pin names, else the copy's record (#2827); each Claude account's own settings, and the release of every deployment here (#2869) | who gets the plugin, `project` (the default), `user` or `skip` (#2869), a quick start asks it; asked again only under `--only plugin` once registered; it names a teammate's commands and the access they need (#871) | `.claude/settings.json`, merged: the marketplace, the plugin, the skill-loading rule's overrides, every other key kept, in Claude Code's order (`enabledPlugins`, then `extraKnownMarketplaces`, last); a new file is marked for git (`add --intent-to-add`); or, for `user`, each account's own `settings.json` and the record of it (#2869) | none; the teammates' commands, or the person's own, as Next steps items | #763, #2869 |
| `50-cloud.mjs` | cloud | the project, billing, APIs, the dataset, its tables and views, the three buckets, the runner's Docker repository (`RT_RUNNER_REPOSITORY`, `rt-tools` for a new install, #609), the two service accounts and their roles (cloud mode only) | nothing | nothing | `terminal`: the APIs, the creates and `setup.sh`; `person`: the project, billing, the dataset (unless gcloud's account may make it, #591), the image repository (the same, #675), the accounts and a key, every grant | #201 |
| `60-machine-install.mjs` | machine-install | the pin, else the copy, merged into `main` (the same blob, else the install pull request's state), the wizard's product file and anchor on `origin/main` (#592), and `.claude/settings.json` where the plugin's entries are its only change (#763), Claude Code's folder trust in every account, the push topic in `notify.env`; after its commands, `dispatch.sh --status`, the check's "This machine" items and `push-guard.mjs --status` (#1870) | the push, default yes, of every deployment without its own `WATCHDOG_NOTIFY_CMD` (#661) | `WATCHDOG_NOTIFY_CMD` (a path it builds) in `dispatch[-<deployment>].env`; the push guard's `pre-push` in the primary checkout's hooks folder, by the checkout's own `push-guard.mjs --install` (#1870) | `terminal`: `dispatch.sh --install`, the watchdog; `yes`: the install pull request's merge while it is open (#1178), `machine.mjs --tw` until installed (#732), `notify.sh --test`, and the commit and the push of the wizard's files while `origin/main` lacks them, on a branch with its pull request once the push guard is installed (#1870) | #202 |
| `70-telemetry.mjs` | telemetry | `RT_TELEMETRY` in the local files, whether this machine's token file is there (registered), cloud or local | anonymous run data to Omicron, default yes, with an example; asked again only under `--only telemetry` once set | `RT_TELEMETRY`; on a yes, registers this machine with the receiver (`RT_TELEMETRY_URL`), its token in `~/.config/rt-train/`, unless the environment's `RT_TELEMETRY` says otherwise | none | #205 |
| `90-check.mjs` | check | nothing | nothing | nothing | none | #194 |
| `95-proof.mjs` | proof | nothing (`apply` reads the check's verdict, then the proof train in the journal, and while it is `draft` the train issue's go boxes through `gh`, ahead of the dispatcher's next tick; #400) | one small real car, default yes | nothing | `yes`: the car's and the train's issues (`proof.file`), the car's facts naming where the system's version is held, never its number (#2827), with `plan-lint.mjs --train <N> --json`'s verdict and each ⚠️ under it, each saying whether a proof train expects it ("What's new" is the conductor's; no ⚠️ holds the go, and a proof train is never "not grilled yet", #595); before the go is asked, there and at each reading of a go not given yet, the schedule's tick run and waited for (`dispatch.sh --kick --wait`), so the go binds to the configuration as it stands, its failure a ⚠️ with the next tick's time (#1855); then `signal.mjs --set-state <train> ready` once its go is ticked, which reads the go into the journal first, and on the train read `ready` the go the journal holds, ✅ or ⚠️ with what to do (#1855) (`proof.ready`; ticking the go's **Authority** box hands the car's merge and the train's release to the conductor, which asks no further yes, #601, and a person who keeps the merges leaves it unticked and leads the train by hand), with the question "start it now, or let the schedule pick it up?": the dispatcher's checks an hour, the time now and its next tick (`SCHEDULE`, the same for cron and the LaunchAgent), asked again while the train reads `ready` (#1183); `person`: `dispatch.sh --kick`, a tick now, the answer "now", which starts a train on a green signal where `--start` refuses it (#1105); the filing and every reading before the arrival end with how to watch it (#1181): `tw`, the train issue's link, and Train Guard's board's link, read from GitHub (`gh project view`, its `--web` command when unread), only when `RT_BOARD_NUMBER` names a board; the arrival ends the install with the finale (#1187): the train and its version from the journal, what now runs (the schedule, the watchdog, `tw`), the code analysers as the next step, the checks that are off, those the owner decided on a line of their own (`checksHere`, `lib/seams/check-decisions.mjs`, [the checks off](doctor.md#the-deployment-checks-checks-off-2602)), with the break-in car the first train puts first and what lifts the hold on the others (#2104, #2602), the phrases to say (`train-groom`, `train-polish`), the [glossary](../glossary.md) (#1573), a new session for the trains' chat tools, the page, the update and the removal, the switches still off (board, reviewers beyond Sonnet), the pushes-off line (`pushesOff`, `train/push-verdict.mjs`, #2104), and "Enjoy building!"; a no to the proof car ends the install with the same finale once the check is green, "installed and checked", with no train or version (#2104) | #207 |

### A question that waits for another answer (#2966)

A question's `when: { question, is }` names another question of its step and the
answers it is asked after. The plan lists it with its `when` while that other
question is open. A conversation leaves it out, and out of its count, until the
answer calls for it. A quick start neither asks nor lists one whose condition
does not hold.

### A step that changes what others read (#2966)

A step's `apply` may return `reread`, the ids of steps whose facts it changed.
The runner detects each again. One still to run gets the new facts. One that ran
is applied again, and its part of the report, the tally and the next steps
replaces the old one; every other step's stays. So a step named there may only
read where it runs before.

Each step's file comes with its car; until then the wizard runs the steps it
finds. The settings writer every writing step goes through is
`lib/settings-file.mjs` (#195, [below](#the-settings-writer)): one
edit per line, the person's lines byte for byte, a dry-run diff, and never a
key.

## The settings writer

`lib/settings-file.mjs` (#195) is the one writer of
`rational-trains.env` and `rational-trains.product.conf`, so a second run
changes nothing, a dry run writes nothing, and no line the person wrote (their
keys, their comments, their project's keys below `# ---- project ----`) moves
or changes. It is a library: the steps call it.

- **`planFile({ file, level, entries, registry, example })`** plans the edit
  of `rational-trains.env` (`level: 'local'`) or the product file
  (`'project'`) and writes nothing; `entries` is `[{ variable, value }]`, and a
  `value` of `null` takes the setting's lines out (#2966). At
  the local level it also takes the dispatcher's own file,
  `~/.config/rt-train/dispatch.env` or `dispatch-<deployment>.env` (#202):
  a new name goes at its end, under the wizard's one-line header, and the
  read-back is the loader's for that folder and deployment.
  Before anything is planned, each entry is held to the loader
  (`lib/settings.mjs`) and refused in its words: a name the registry lacks
  (with the nearest known one), a name of another level (naming that level's
  file), a value its validator refuses. **A secret is refused**, "the wizard
  never writes a key", with one exception by name: `WATCHDOG_NOTIFY_CMD` with
  `builtValue: true`, the path the wizard builds itself.
- **The edit.** The last `NAME=` line above the project line takes the new
  value in place, its `# comment` kept. A missing name goes under its
  `# NAME=` placeholder, else at the end of its group, else with its group's
  header, in `rational-trains.env.example`'s group order; in the product file,
  at the end. A missing file starts with one line naming the wizard. Every
  other line stays byte for byte, its line ending included. A value is written
  bare, `'…'` or `"…"`, whichever a shell (`set -a; . file`), systemd and the
  loader read alike; a value none of them can hold is refused.
- **The result** is `{ file, level, before, after, changed, diff }`: `diff`
  lists `- NAME=old` / `+ NAME=new` for the changed lines only, and a secret's
  line reads `NAME=(a secret, not shown)`. The same entries twice:
  `changed: false`.
- **A linked worktree** with no `rational-trains.env` of its own reads its
  primary checkout's whole: the writer refuses to create one there, which
  would hide every line of that one, and names the file to write instead.
- **`applyFile(plan)`** writes only a plan that changes something, and only
  onto the text it read (a file edited since is refused: plan again). It
  writes beside the file and renames over it, the env file at mode 600 (the
  product file keeps its mode), then reads it back with `parseEnvLines` and
  the loader's check. A refusal there puts the previous text back (a file it
  created is removed) and throws the loader's line.
- **`gitignored(root, file)`**: whether git ignores the file
  (`git check-ignore -q`). A tracked env file is not ignored, and the wizard's
  steps report it as ❌; `null` is git unable to say (no repository).

Its tests are `cloud-reviewer/test/setup-settings-file.test.mjs`, on scratch
files.

## The machine

`steps/10-machine.mjs` (#196) only reads: nothing is installed, enabled or
written, and it asks nothing. One line per probe, ✅, ❌ (required and
missing, with the install line for this OS) or ➖ (optional and missing):

| probe | how | required | the fix it prints |
|---|---|---|---|
| the OS | `platformOf()` and `isWsl()` (`lib/platform.mjs`): Linux, Linux (WSL) or macOS | yes | any other platform in `platformOf`'s words ("use WSL"), and nothing else is probed |
| runtime | `lib/runtime.mjs`'s one verdict on the system's own tree, the same check a refresh or an update makes of a release (#304): `process.versions.node` against `package.json`'s `engines.node` (`>=24`), then `lib/sqlite.mjs`'s `loadSqlite()` in a child node, so no experimental warning reaches the output; the refusal's words on a ❌ | yes | `brew install node@24` / `nvm install 24` |
| git, gh | on the shell's `PATH` (`command -v`) | yes | `brew install …` / `sudo apt install …` |
| gh's login | `gh auth status`, the active `github.com` account: signed in, the token's `repo` scope (❌ without), `project` (➖ without: a board needs it, #209) | yes | `gh auth login`, `gh auth refresh -s repo` / `-s project` |
| git's credential | `git config --get-urlmatch credential.helper https://github.com`: a helper is set, which the first copy of the private system needs | yes | `gh auth setup-git` |
| claude | installed; `defaultLogins().claude` (`claude auth status`, the subscription) and `signedIn` (`lib/claude-login.mjs`) for each account the gate reads (`RT_CLAUDE_ACCOUNTS`, `main=~/.claude` by default; #337): signed in when any one of them holds a stored login, in the Keychain on macOS, its presence only, and is on the subscription (`claude auth status` under its own `CLAUDE_CONFIG_DIR` for a folder other than `~/.claude`); a refused `RT_CLAUDE_ACCOUNTS` is ❌ in the loader's words | yes | `claude auth login`; `/login`; correcting `RT_CLAUDE_ACCOUNTS` |
| gcloud, bq | installed; an active account (`defaultLogins().gcloud`); `gcloud config get-value project`, never set here | no | Google's install page; `gcloud auth login`, activating only here, where no account is active to move (#758); `gcloud config set project` |
| tmux, curl | installed | yes | `brew install …` / `sudo apt install …` |
| crontab, flock | installed, on Linux; on macOS crontab is ➖ when missing and flock is not probed (`lib/lock.mjs` stands in) | Linux | `sudo apt install cron`, `util-linux` |
| the service manager | `systemctl --user is-system-running` (running or degraded) on Linux, `launchctl print gui/<uid>` on macOS | yes | WSL: `[boot] systemd=true` in `/etc/wsl.conf`; a booted systemd with no user manager: `loginctl enable-linger` |
| cores, memory | `os.availableParallelism()`, `os.totalmem()` | — | — |

Install lines on Linux are apt's. **The suggested lanes** (#67) are
`min(3, floor(cores / 4), floor(GiB / 8))`, at least 1, and the test workers
`cores ÷ lanes`, at least 2: a printed suggestion, which #67's setting writes
once it exists.

**The facts**, `ctx.facts.machine`, hold verdicts and counts, never a path in
a login's folder or a login command's output:
`{ platform, wsl, node, sqlite, git, gh: { installed, signedIn, repo, project, gitCredential }, claude: { installed, signedIn }, gcloud: { installed, account, project, bq }, cloud, tmux, curl, crontab, flock, serviceManager, cores, memoryGiB, lanes, workers }`;
`{ platform: null }` on a refused OS. `cloud` is true only with gcloud, an
active account and a project, which #200 offers as the journal's.

Its tests are `cloud-reviewer/test/setup-machine.test.mjs`, on a stand-in
`io` for Linux, WSL, macOS and `win32`: no test runs a real probe.

## The keys

`steps/20-keys.mjs` (#197) never asks for a key. It reads where each model's
key is, through the loader (`settings.resolve`) and `defaultLogins` in
`lib/config.mjs`, never its value, and prints one line per model:
`found ✅ (<variable or login>)` or `missing, so it is not used`.

| model | found by | its test call |
|---|---|---|
| Claude | the subscription: `claude auth status` (asked with no `ANTHROPIC_*` or token in its environment, so it reads the stored login), or `CLAUDE_CODE_OAUTH_TOKEN` in the environment | `claude -p`, one word, `--max-turns 1`, no `ANTHROPIC_*` in its environment |
| OpenAI (Codex) | `OPENAI_API_KEY` in the environment, or codex's own login file | `GET https://api.openai.com/v1/models`; none for the login file, which is never read |
| DeepSeek | `DEEPSEEK_API_KEY`, or the file `RT_DEEPSEEK_KEY_FILE` names | `GET https://api.deepseek.com/models` |
| Kimi | the file `RT_KIMI_KEY_FILE` names | `GET https://api.moonshot.ai/v1/models` |
| Gemini | `GEMINI_API_KEY` in the environment | `GET https://generativelanguage.googleapis.com/v1beta/models` |

- **The environment alone.** A key whose reader takes it from the environment
  alone (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`,
  `ANTHROPIC_API_KEY`) and that is set only in `rational-trains.env` is
  missing, in `checkSettings`' words ("only in rational-trains.env, and its
  reader takes it from the environment alone"): nothing exports the file into
  a conductor's environment, so a reviewer offered on it would fail at the
  close-out.
- **A rejected key is ❌** (#334): a value the loader refuses reads ❌ with
  its reason and leaves its model missing, whatever login it has, since its
  reader meets the value before the login (Claude's token or API key alike).
  A key only in the env file is not rejected: a login still covers it.
- **Claude is the subscription, or the API key where there is none** (#206).
  With the subscription, an `ANTHROPIC_API_KEY` beside it is ➖ "an API key
  is there too, and it is never used: your subscription runs Claude". The key alone, in
  `rational-trains.env`, is found ✅ "no subscription, so Claude runs on the API
  key, billed per token", and the `claude-access` step below writes
  `RT_CLAUDE_ACCESS=api-key`: the conductor's `claude` then asks the loader for
  the key through `apiKeyHelper`, and runs without Remote Control, which needs a
  claude.ai login ([Train dispatcher](train-dispatcher.md)). Neither is ❌:
  Claude is required. The subscription is any account the gate reads
  (`RT_CLAUDE_ACCOUNTS`), not `~/.claude` alone (#363): with only another
  account subscribed (`claude auth status` under its `CLAUDE_CONFIG_DIR`),
  Claude is found ✅ "RT_CLAUDE_ACCOUNTS: the subscription of <name>", the key
  is never chosen, and no test call is offered, since the probe asks
  `~/.claude`.
- **The env file** is mode 600, else ❌ `chmod 600`, and ignored by git
  (`gitignored`), else ❌, and the step looks for no key and offers no call.
- **The facts**, `ctx.facts.keys`, are
  `{ claude, codex, deepseek, kimi, gemini: 'found' | 'missing', via: { <model>: <variable or login> } }`
  and nothing else; #200 offers the reviewers found.
- **The questions**: `keys.<model>`, "Check that <the model's name> answers,
  with one small request?", default no, one per model found whose key the probe can send. A yes offers
  the `yes` command `keys.<model>`, which runs on `--yes keys.<model>`.

`train/setup/key-probe.mjs <claude|anthropic|codex|deepseek|kimi|gemini> [--root DIR]`
is that call: one request, 20 s, the key read where its reviewer reads it (the
environment, or `readKey` for DeepSeek and Kimi; `RT_DEEPSEEK_KEY_FILE` is read
only when `DEEPSEEK_API_KEY` is not set), sent in a header to a
constant URL, a redirect never followed. It prints fixed words only, never a
body or a header, since one may quote the key: "answered 200: the key works"
(exit 0), "answered 401: the key was refused" (1, and 403 alike), "answered
<status>: the key neither works nor was refused" (2), "no answer (network)"
(3), "no key: …" (4). The wizard shows the exit, never the output. `anthropic`
tests an API key, for #206. Its tests are
`cloud-reviewer/test/setup-keys.test.mjs`, against a stand-in server: no test
calls a provider.

## The deployment

`steps/30-deployment.mjs` (#200) decides the installation's shape and writes
only what the defaults do not give: `rational-trains.env` (`level: 'local'`)
and the reviewer lines of `rational-trains.product.conf` (`level:
'project'`), both through the settings writer. A checkout with no
`RT_DEPLOYMENT` reads as the first deployment, the first product's (#147), so the name is
asked first.

- **`detect`** reads the env file the loader reads, the product file's two
  reviewer lines, `git remote get-url origin` (`parseRemote`), and the facts
  of the machine step (`cloud`, `gcloud.project`, `gh.project`) and the keys
  step. In cloud mode with an active account it asks
  `gcloud run jobs describe gemini-reviewer` once, through `io.run`. Without
  the machine step's facts (`--only deployment`) Google Cloud is offered only
  for a project the env file names already; without the keys step's, no
  reviewer is offered and a list already written is kept.
- **`deployment.RT_DEPLOYMENT`**: the default is the env file's, else the
  repository's name as a short name (`Shop_App` → `shop-app`; `isDeployment`,
  so neither name of `RESERVED_DEPLOYMENTS`). An answer the validator refuses stops the
  wizard (exit 2); a repository whose name makes none is ❌ until answered.
  **An installed deployment with no name stays the first deployment** (#681):
  where the env file holds a setting of this step (`RT_REPO_NAME`, the
  project, the display name, the board, the store) and no `RT_DEPLOYMENT`, the
  name is settled, never asked, an answer for it unused, and no
  `RT_DEPLOYMENT` is written: a name would rename its worktrees, files and
  leases. The machine's state it reads from the system's defaults stays
  there, never switched to SQLite. Naming it is a person's edit of the env file. Another step's line
  alone (`RT_GCP_ACCOUNT`, the session hook's) is no installation, nor is a file whose
  `RT_REPO_OWNER`/`RT_REPO_NAME` names another repository, a copy of another installation's (#733).
  The name is the file's alone: a shell that exports `RT_DEPLOYMENT` over an installed first
  deployment stops the step with `unset RT_DEPLOYMENT`, never a rename.
  **`RT_REPO_OWNER` and `RT_REPO_NAME`** are the origin's, written, never
  asked; an origin that names no GitHub repository is ❌.
- **`deployment.start`** (#674), asked only when the name's state folder on
  this machine holds another install's records: `install.json` marked removed
  by the uninstall, or naming another repository, or a folder the checkout's
  `rational-trains.env` does not name yet. `clean`, the default, records a new
  install id in `install.json`, which keys the install's caches, inbox and
  journal rows, so nothing the earlier one left is read; `keep` carries them
  on under its id, and is the default where `uninstall.mjs --keep-journal`
  removed an installation of the same repository (#1982). The dry run says which, and writes nothing; a first install
  of a name, or a re-run, records `install.json` with no id, every name as
  before ([Removing](removing.md#a-reinstall-under-the-same-name-starts-clean-674)).
  It is asked of the name the step reads: a `deployment.RT_DEPLOYMENT` answer
  that moves onto another install's records stops the step with ❌, nothing
  written, and names the line to write by hand before the step runs again
  (#725), never a clean start in place of the answer it could not ask.
- **`deployment.RT_SYSTEM_NAME`** (#470), "The name your trains go by: in
  the notices to your phone, on the board, …": free text (#590), its default this machine's own
  name in the env file, else the product file's, else the repository's name, always written and
  read back. **It is the product's** (#1415): written into `rational-trains.product.conf`, which
  the install's PR carries, so every machine, every cloud run and a conductor on a fresh machine
  name the trains with nothing set locally. It goes into `rational-trains.env` only where this
  machine keeps a name of its own there (a line its person wrote, or kept from before): that
  line is an override, and the product file keeps its own. It titles the
  pushes (`<name> trains`, a name beyond printable ASCII as an RFC 2047 word, #1823),
  the Factory Center's header (#1261) and the reports' headings (`shownName`); an answer that is not one line of
  at most 100 characters without a backtick is refused. The deployment check the wizard and
  `rt-setup` end with says where the name comes from in its product file's group, `the name
  the trains go by (RT_SYSTEM_NAME)`: ✅ the product's, or this machine's own over it, and ⚠️
  where neither names it, the deployment's name then standing in; the settings check
  (`lib/config.mjs --check`) says the same in its GitHub group, `(project:
  rational-trains.product.conf)` or `(local: rational-trains.env)`, with its warning.
- **The journal**, one switch (#216, #213): `deployment.journal`, `cloud` or
  `local`, asked only when the machine step found gcloud signed in with a
  project, or the env file names one; its default is the env file's choice,
  else `cloud`. Cloud writes `RT_GCP_PROJECT` (`deployment.RT_GCP_PROJECT`,
  the detected project) and `RT_DATASET` (`rational_trains`), then the
  region and the test machine (#69): `deployment.RT_GCP_REGION`, the env
  file's, else the system's default (`europe-central2`), which a person whose
  organisation's location policy names another changes here; and
  `deployment.RT_TEST_MACHINE`, what resolves when a level above the
  system's names it (the environment, the env file, the product file), the
  system's `E2_HIGHCPU_32` for an install whose env file names a project
  already, else `E2_HIGHCPU_8` for a new cloud install: the system's is sized
  for a suite of thousands of tests (#509). The region is written in cloud
  mode, the machine only when the answer differs from what resolves, so a
  re-run changes nothing. Local writes
  `RT_GCP_PROJECT=none` and nothing else for the journal or the runner: unset
  would take `gcloud config get-value project`'s project, so a configured
  gcloud is never borrowed, and `lib/config.mjs cloud` reads `off`.
- **The board** (#209): `deployment.RT_BOARD_NUMBER`, `none` by default and
  then not written; a number is written (➖ when gh lacks the `project`
  scope), and so is `none` over a number already there. An `RT_BOARD_NUMBER`
  the environment exports wins over the file, so an answer it overrides
  reads ➖ `the board: #N, kept by RT_BOARD_NUMBER in the environment` (#338).
- **A new board on a yes** (#1104): `deployment.board`, "Create a Train
  Guard board for `<owner>/<repo>`?", default no, asked in the quick start
  too, only while `RT_BOARD_NUMBER` is unset and gh has the `project` scope
  (without it, #1180: ➖ `gh auth refresh -s project`, then
  `wizard.mjs --only deployment` without `--quick`, whose question a kept no
  would otherwise skip; rt-setup offers the refresh at its first check, before
  the quick start's questions, and its summary carries the line). Without the machine step's
  facts (`--only deployment`) the step reads `gh auth status` itself
  (`ghLogin`). The dry run says it in `+` lines; a yes, in
  `train/setup/board.mjs`, copies the template board `RT_BOARD_TEMPLATE`
  names (`copyProjectV2`, no draft issues) into the repository owner's
  Projects, a user's or an organisation's, so every board reader finds it by
  `RT_REPO_OWNER` and the number, as "Train Guard: `<repo>`", links the
  repository, gives it every field and option `boardFieldsVerdict()` reads
  (`FIELD_TYPES`, from `quality/board-fields.mjs`'s one list, #1112; Status's four, Train state's five), checks it reads whole,
  and writes `RT_BOARD_NUMBER`.
  - **The view comes with the copy**: GitHub's API makes a view
    (`createProjectV2View`) but takes no grouping or sorting for it, so the
    template's "🚦Train Guard 🚂" view (grouped by Train, sorted by Car #,
    filtered `-no:Train`) is copied, never assembled. Only where GitHub
    refuses the copy, or `RT_BOARD_TEMPLATE=none`, is the board made field
    by field (`createProjectV2`), ⚠️, and its Next steps name the grouping
    and the sorting as the one step left by hand
    (`gh project view <n> --owner <owner> --web`).
  - **Whole or not at all**: `board-attempt.json`, in the deployment's state
    folder, is written before the first write, with a random mark the new
    board's title carries until it is renamed, then the board's id and
    number as soon as GitHub answers, before the link. A re-run resumes that
    board (a refused link, a refused settings write), or makes another only
    once GitHub says it is gone. A write whose answer was lost is looked for
    by the mark on the owner's boards before any retry or fallback; a board
    of the same title alone is never taken as it. A finished board drops the
    file; a no with one left says it is not finished.
  - **The template** is `omicron-soft`'s public board #5, "Train Guard
    (template)", made once by `train/setup/board-template.mjs --owner
    <login> --from <board number> [--dry-run]`: this repository's board
    copied with no items, its Train options cleared to one placeholder (no
    train's number, flags or manual mark reaches a new board, where
    `ensureTrainOptionNamed()` would take them up), its Train states worded
    for anyone. Run again, it finds the template and makes no second one.
    A template that holds items is refused before anything on it changes
    (`the template holds N items: remove them and run this again (nothing
    was changed)`): remove the items from the board, then run it again. The
    board is made public last (#1148), once its Train options and states are
    cleaned and read back whole: a run that stops on the way leaves a private
    board private, never a public one with a train's numbers or items on it.
- **The reviewers** (#185), each a y/N question, default no (yes when the
  product file's line, else the system's list, names it already; each name
  trimmed, as the validator reads it, #338): `codex`, one question for both
  lists (#1639, below), when OpenAI's key or codex's login was found; at the
  close-out, `closeout-deepseek` for DeepSeek's key; per car, `car-deepseek_agentic` and `car-kimi_agentic` for
  their keys, `car-gemini` when the Gemini job answers, written in cloud mode
  only. A yes writes the whole list (`RT_CLOSEOUT_REVIEWERS=claude,codex`), a
  no takes a name off a line already there, and no yes on a product with no
  line writes none, so the system's defaults (`sonnet`, `claude`) hold.
  **Codex is one question for both lists** (`codex`, #1639). An answer is
  kept in the installation's state folder (`codex-choice.json`, #1950), even
  one that matches the defaults, so the next run reads a choice: Codex named
  in a list, or that record, is kept unasked by a quick start; a list written
  for another reviewer is no answer about Codex. With neither (Codex
  installed after the first run, or never asked), a question whose default
  would leave it off takes only an explicit answer: a run with no person
  there records nothing, and the next quick start asks it.
- **The proof**: after the write, `settings.check()` and every value written
  read back through the loader (one the environment overrides is ❌, naming
  what the loader reads), then `checkSettings({ root })`, whose refusal lines
  are ❌; the last line is `read back: <name>, Google Cloud on|off, the
  reviewers …`. `--dry-run` prints both diffs and writes nothing; a second run
  changes nothing.

Its tests are `cloud-reviewer/test/setup-deployment.test.mjs`, on scratch
repositories with a GitHub origin and stand-in machine and keys facts; no
test runs `gcloud` or `gh`. The board's are
`cloud-reviewer/test/setup-board-1104.test.mjs`, on a stand-in GitHub of
Projects in memory: no test creates or copies a project on a real account.

## The product step

`steps/40-product.mjs` (#199) writes `rational-trains.product.conf` so that
no product fact is left unset by accident: an unset fact reads the first
deployment's old path (#17, the move day's first lesson).

- **`detect`** reads the product's tree only: the app (`.` when the root's
  `package.json` has a `test`, `lint`, `typecheck` or `build` script, else
  the one workspace package that has one, from `package.json`'s `workspaces`
  or `pnpm-workspace.yaml`'s `packages:` list, block or flow `[...]`, a
  trailing space or comment after `packages:` read past, a leading `./`
  followed and a `!` exclusion held; where the workspace names no one app, its root stands in with a
  ⚠️ line that says why, several packages with scripts or a glob it does not
  follow, such as `**`, bootstrap's `RT_APP_DIR=.` kept or not, #1813), its
  lockfile, its `test*` scripts (npm's "no test specified" placeholder is
  none), the version (the newest of `VERSION`, the app's `package.json`
  `version` and the newest `v*` tag; `0.0.0` is no version), the changelog
  and its anchor line, `supabase/migrations/`, `supabase/functions/`, `e2e/`
  or `tests/e2e/` (taken as `RT_QA_DIR` only with the system's
  `flows/index.mjs`), `.rational/baseline/`, and the product file's own
  lines (#336: a registered secret, a secret's name or a secret-shaped value
  is kept as `(a secret, not shown)`, so the plan names the key and never
  prints the value).
- **A line the file already gives is kept**, never replaced (bootstrap's
  starter lines among them, its side label too; a kept `RT_APP_DIR` that
  differs from the tree's is reported).
- **Every other project-only key** gets the detected value, else `none`
  where its validator takes it. The release files are never `none` by
  detection: `RT_VERSION_FILE=VERSION` and `RT_NOTES_CHANGELOG=CHANGELOG.md`
  (bootstrap makes both), `RT_VERSION_MANIFEST` the app's `package.json` when
  it carries a string `version`, else `none`; `RT_NOTES_CLIENT` and
  `RT_NOTES_GENERATE` are `none`. Also: `RT_SYSTEM_LANES=skip`,
  `RT_TEST_REPORT=vitest-json` only when the chosen test script runs vitest,
  `RT_INSTALL_FILTERS=none` for npm and `<the app's package name>...` for
  pnpm.
- **Left out, named in one plain line** (#684): `RT_TEST_LANES` and
  `RT_REPO_CODE` (they take no `none`), `RT_REVIEW_FACTS` and
  `RT_TEST_ALWAYS` (`none` would name a file or a glob), `RT_NOTES_GENERATED`
  (refused beside a `none` command), `RT_INSTALL_COMMAND` (never `none` by
  detection, which would install nothing: unset, the install goes by the
  root's lockfile; a root with none is asked, below, #604); one left out
  that the person must fill (a pnpm app's package with no `name`, a
  generated notes file with no command) has a line of its own with its fix.
  The keys the operator's or the system's level holds too (`RT_SONNET_EFFORT`,
  `RT_TEST_SCOPE`, …), whose defaults hold, are counted. `RT_AUTOPILOT_DECIDED`
  is left out until the owner answers its question (below).
- **The questions**: `product.RT_PRODUCT_LABEL` only where the product file
  names no label (#800), written once; the person may give another,
  `--answers` too. Its default is the label in effect: the environment's
  `RT_PRODUCT_LABEL` where it sets a valid one; else, beside a product file
  that leaves the line out, the core's fallback, which that product's trains
  and close-outs already carry (bootstrap and the 0.7.21 update write the
  line, so only a running product lacks it, and its question says so); with
  no product file at all, proposed as bootstrap proposes it, from the
  `origin` remote's repository name (the folder's name without one). Never
  `RT_SYSTEM_NAME`, which is display text.
  `product.RT_VERSION_LINE` (`1.0` with no version, else
  the version's `major.minor`, one phase up where `VERSION` is behind it, so
  the first train is above every version the product has, #336; its reason
  quotes the version as the product writes it, `VERSION says 0.1.0`, never
  the four-part form, #653),
  `product.RT_PRODUCTION_URL` (where the product is live, which each release
  checks serves the new version: the site's root, a space, and `bundle` (the
  version is in its JavaScript bundle) or `page` (in the page itself); `none`,
  the default, for a product with no site, whose release ends at its merge),
  `product.RT_POSTHOG_PROJECT_ID` ("Does your product send its usage to PostHog?",
  its project id or `none`, default `none`, written to the product file so
  the close-out's reliability reading never refuses an unset key, #600; a
  value at the local level, `rational-trains.env` or the machine's folder,
  settles it, and the product file leaves the key out rather than write
  `none` over it for every other machine, #642),
  `product.RT_COPY_UPDATE_RELEASE` (whether an update of the system's copy is
  a release of the app: `none`, the default, no version and no notes, or
  `version`, the next manual version and both notes; an answers file may
  carry either,
  [Is an update a release?](updating.md#is-an-update-a-release-599), #599),
  `product.RT_TEST_COMMAND` when several `test*` scripts are found,
  `product.RT_INSTALL_COMMAND` when the root has no `package-lock.json` or
  `pnpm-lock.yaml`, the two the runner installs by, so `npm-shrinkwrap.json`
  alone is asked too (#642) (the command that installs the product's dependencies, or
  `none`; no default, since the system never guesses a stack from its files:
  the driving agent reads the product to answer it, #604; unanswered, the
  step is ❌ and nothing writes the key; a command other than `none` is the
  runner image's profile, #457, and the step is ❌ until `RT_INSTALL_INPUTS`
  in the product's file names the files it reads, then says the image is
  rebuilt when one changes, and not by a lockfile the root has; the line
  names the cloud test run in cloud mode and the test run on this machine in
  local mode, #591), and
  `product.anchor` when the changelog lacks
  `<!-- new entries go directly below this line -->`: `yes` adds it under
  the `# ` title, else above the first heading (#336), in the same diff, or
  a path names another notes file.
- **How far the trains run on their own is the owner's decision** (#2599).
  `product.RT_AUTOPILOT` ("How far do your trains run on their own?") offers
  `full`, the default, with which Rational Trains runs as a full-cycle ADLC,
  the AI Factory, and `soft`, where every trip and every change to the plan
  after the go waits for the owner
  ([the mode](train-dispatcher.md#the-tripwire-a-risky-change-waits-for-the-owner-1980)). It is a
  `consent` question, so a quick start asks it too and its default is never
  taken for an answer, and it never carries `current`.
  - **An explicit answer writes two lines**: `RT_AUTOPILOT=<mode>`, in place
    where the file already had one, and `RT_AUTOPILOT_DECIDED=<mode> <day>`
    (UTC), the owner's recorded choice. Only this question or the owner
    writes that key; the environment and a local file are refused it.
  - **The recorded choice counts only while it names the mode in effect**. It
    then settles the question (`RT_AUTOPILOT=full, chosen on 2026-12-08`).
    With no choice recorded, or one that names another mode (the line changed
    by hand since, or the factory's default changed), the question is asked
    again, its reason naming the mode and where it comes from: the factory's
    default, or the product's file. So a `soft` nobody chose is asked about,
    never carried forward.
    Only an answer given to this run counts (`fresh`), never one an unfinished
    install kept from an earlier run, so a kept answer never undoes a change
    made by hand since.
  - **Unanswered, neither line is written**, and the mode in effect is never
    changed in silence.
  - **Every run of the step ends with the mode's line**, ✅ with a recorded
    choice and ⚠️ without: the mode, its level, file and line, the factory's
    default, the recorded choice, what the mode does with a fix car added
    after the go, and without a choice the command that asks,
    `node rational-trains/train/setup/wizard.mjs --only product`. The same
    line (`train/autopilot.mjs`) is in the deployment check
    (`how far a train runs on its own (RT_AUTOPILOT)`, never ❌), in an
    update's summary and in the make-up lint.
- **The write** goes through the settings writer; `--dry-run` prints the
  diff and writes nothing. The read-back runs `loadProduct` and `loadFacts`
  on the written file, then `loadReleaseFiles()` and the first train's
  version (`1.0.0.0` on a blank product after bootstrap); a refusal, a
  version file or anchor that is not there, or a first train not above the
  newest `v*` tag (#336), is ❌ with its line.
- **An existing product** (a version or scripts) is told that its first
  train is the survey (`ci/survey.mjs`, README step 7); nothing is run.

Its tests are `cloud-reviewer/test/setup-product.test.mjs`, on scratch
products, the blank one after bootstrap's `VERSION` and `CHANGELOG.md`
among them, with `system-smoke.mjs`'s blank smoke over the result.

## The plugin, and one listing per skill (#763)

`steps/45-plugin.mjs` asks who gets the plugin: `project`, the default, everyone on the product's team (Discussion #757, A1); `user`, one
person ([below](#the-plugin-for-one-person-2869)); or `skip`, nobody yet. `yes` and `no`, its answers before #2869, are still read, from a
kept file and from `--answers`, as `project` and `skip`. On `project` it
**merges** into the product's committed `.claude/settings.json`
`extraKnownMarketplaces["rational-delivery"] = { source: { source: "github", repo: "<the copy's source>", ref: "v<the copy's version>" } }`
and `enabledPlugins["rational-trains@rational-delivery"] = true`, both names read from
`.claude-plugin/marketplace.json` (#762), and the rule's overrides below. The source is **pinned at the copy's
release** (the product's own `rational-trains/VERSION`, under `--root` too, never the runner's, #909), with no `autoUpdate` (#838): the repository decides the plugin's version, as
it does a dependency's, and `update.mjs` moves the pin with the copy in one PR
([Updating](updating.md#two-channels-the-plugin-and-the-copy-778)); a copy whose `VERSION` names no release stops the
step with that file's name. `autoUpdate` stays a person's own choice in their Claude Code, never the product's
file. Every other key is kept. A file that does
not parse, or a key among those that is not an object, stops the step with the file's name, written over never.
The dry run prints each entry it adds or changes as a `+` line, its JSON exact. The plugin counts as registered only
with both keys, so a file that turns the plugin on without its marketplace is asked again and reads ❌ in the
check (#822 C21); in the system's own repository the step is settled and asks nothing (#822 C22). The machine-install step commits the
file with the product file once the plugin's entries are its only change against `origin/main`; a change of the
person's own in it stays theirs to commit. Its push of `main` is offered only when every commit ahead of
`origin/main` changes the wizard's files alone, each as the wizard does against its parent, so a commit the working
tree took back is named, never published (#822 C20). `lib/plugin-settings.mjs` holds the reading, the merge,
the removal and the listing model.

**A teammate runs two commands** (#871, #1064). Once the file is on `main`, a teammate's trust of the folder is not
enough: Claude Code fetches the marketplace and shows the plugin as enabled, but never installs it ("Plugin
rational-trains not cached", found by the rehearsal, Claude Code 2.1.319 and 2.1.321). Nor does `claude plugin install`
alone: it never reads the project's `extraKnownMarketplaces`, so in an empty profile it fails `Plugin "rational-trains"
not found in marketplace "rational-delivery"` (the release rehearsal of 2026-11-12, and a probe in an empty profile,
trusted or not, Claude Code 2.1.323). Each teammate, once, in the trusted folder, adds the marketplace at the release the
file pins, then installs:
`claude plugin marketplace add <its repository>@v<the copy's release>`, then
`claude plugin install rational-trains@rational-delivery --scope project` (or `/plugin marketplace add` and
`/plugin install` in Claude Code), with read access to the marketplace's repository and git signed in to GitHub
(`gh auth setup-git`, or any credential helper: a private marketplace is cloned with git). **An account that already has the
marketplace leaves the first command out** (#2900): held at another release, Claude Code 2.1.352 refuses it ("its source doesn't
match its extraKnownMarketplaces entry in user or managed settings"). The second alone installs the plugin of the release the
account holds, and where that is older than 0.8.14 the plugin's refresh follows. The Next step and the read-back line say so. The step's question and its
read-back line name both, and a run that writes the registration adds them to the Next steps as the teammates' two items
(`teammateSteps` in `lib/plugin-settings.mjs`, the source read from the file by `pinnedSource`). The file is written in
Claude Code's own order, `enabledPlugins` then `extraKnownMarketplaces` last (2.1.323 re-adds both at the end; 2.1.321
moved `enabledPlugins` alone, F5), so that install rewrites nothing and leaves the teammate's tree clean, and the guards that read a settings change as the plugin's alone (`pluginChangeAlone`: the
machine-install step's commit and push, the copy update's check) compare the rest key-order-blind, an array's order and
every value still counted.

**The skill-loading rule: each system skill is listed once in a session.** A skill reaches a session three ways:
the product's project copy (`.claude/skills/<name>`, laid by bootstrap and the update's sync), a machine-wide pointer
(`~/.claude/skills/<name>` and each `RT_CLAUDE_ACCOUNTS` folder's, #425, [what one holds](updating.md#the-skill-pointers-2865)) and the plugin (`rational-trains:<name>`).
Claude Code lists a personal skill and a project skill of one name once (the personal one wins), and a plugin's skill
apart, under its own name. So:

1. **A product without the plugin** gets its skills from its copies and the pointers, one listing per name, as before.
2. **A product that enables the plugin** gets them from the plugin alone: the same file sets each system skill's bare
   name `off` in `skillOverrides`, which hides its copy and any pointer of that name in the product's sessions, and
   the plugin's own name `on`, so the bare name never hides the plugin's (a plugin skill with no override of its own
   takes its bare name's). The copies stay in the tree: the copy check, the boundary and the uninstall read them, and
   they serve again once the plugin is gone.
3. **Bootstrap and the update keep it.** `lib/skills.mjs --sync`, which both run from the new copy, writes the
   overrides of a skill the copy adds into a product that enables the plugin and prints `wrote .claude/settings.json`,
   the line the update's trial stages it by.
4. **An account's pointers leave a plugin deployment out.** `pointerPlan` drops a deployment whose checkout enables the
   plugin, so with no other deployment no Claude account gets a pointer; `~/.agents/skills`, which the plugin never
   reaches, has them all the same (#2865). Another deployment's pointers stay on the machine, shared, and rule 2 hides
   them in the plugin product's sessions. An account whose own settings turn the plugin on gets none at all for the
   skills it carries.
5. **The checks say it.** `lib/skills.mjs` (exit 1) and the deployment check's "the plugin's registration" name a skill
   whose overrides are missing in the product's file, with `lib/skills.mjs --sync` as the fix. The check says where the
   plugin is on: the product, or the account it runs for (`CLAUDE_CONFIG_DIR`, else `~/.claude`), whose file it names
   (#2870). Either is ✅, and so is neither, the plugin being optional. On in both is a ⚠️ that names the one to take out:
   the account's, since the team loads the plugin by the product's, whatever the setup was answered before, with
   the skill overrides the account's leaves behind; the product's only where it names no marketplace. What the product's
   file lacks is ❌ first, on in both or not.
   On in the account alone, the check reads the plugin the account installed, never the checkout's, which may be another
   release (#2900): not installed, or its marketplace not registered or on another source than the settings declare, is a ⚠️
   with the cause and the commands that repair it, and a skill the installed plugin lacks is the product's copy, listed once.
   A skill listed twice there is a ⚠️ too, with `--only plugin` as the fix. A product that turns
   the plugin on and names no marketplace, as an install from an unpacked folder leaves it, is ❌ until the step runs:
   `project` writes what is missing, `user` makes it the ⚠️ above, and after `skip` it stays ❌, since the team's file
   turns on a plugin no teammate can fetch.

A teammate who has not run that command yet sees the system skills under none of the names, since
rule 2 hides the others: `/plugin install rational-trains@rational-delivery` brings them. The rule rests on
Claude Code's `skillOverrides` setting, a per-name listing override any settings file may carry.

Its tests are `cloud-reviewer/test/setup-plugin-settings.test.mjs`: the merge and its dry run, the stop on a broken
file, each skill listed once after bootstrap, after an update that adds a skill, and beside a second deployment's
pointers, the uninstall's removal, and the machine-install step's commit; `setup-bootstrap.test.mjs` bootstraps a
product that enables the plugin, and `setup-smoke-689.test.mjs` walks the install with it to `origin/main`.

## The plugin for one person (#2869)

A person who works alone answers `user`. The plugin then goes into the settings of their own Claude accounts, `RT_CLAUDE_ACCOUNTS`' folders,
else `~/.claude`, and **nothing in the product changes**. An account whose folder is not there is skipped and named. `lib/plugin-accounts.mjs`
writes it, one account after another:

- `extraKnownMarketplaces["rational-delivery"]` on the product's source with **no release**, since one plugin of pointers serves products on every
  release ([updating](updating.md#two-channels-the-plugin-and-the-copy-778)). An entry that names no release already, a folder's too, is the person's
  and stays; so does one at v0.8.14 or later, which an update's refresh leaves there;
- `enabledPlugins["rational-trains@rational-delivery"] = true`;
- the skill-loading rule's `skillOverrides`, so a product's own `.claude/skills` are not listed beside the plugin's.

**The care is the product file's.** The dry run prints each line it would add. Every other key is kept. Every account is read before the first is
written, so a file that does not parse stops the step with its name and nothing written. A write that fails names its file, which is as it was, and
the accounts written before it; the step run again ends the rest. While an activation of this machine runs, nothing is written.

**It is offered only where one plugin can serve them all**: this product and every deployment the machine's schedule names run 0.8.14 or later
(`POINTER_READERS_SINCE`), and each was read. Otherwise `user` is not among the choices, the question's reason names those to update, and
`--answers` with it is refused (exit 2) in the same words.

**What is left to the person** is printed once per account, as Next steps: `claude plugin marketplace add <the source>`, unless the account has
it from that source already, then `claude plugin install rational-trains@rational-delivery --scope user` (`update`, where the installed plugin is
from before the pointers). A declaration alone does neither: with Claude Code 2.1.352, `claude plugin install` in an account that only declares the
marketplace fails with "it hasn't been added" (tried on 2026-12-29 in an empty home). `marketplace add` over another source moves it and keeps
what is installed. Until they have run, the account's sessions list the system's skills under no name, as a teammate's do.

**Claude Desktop** asks no scope: its `/plugin install` installs for the user (#2281) and writes no overrides. The step asks all the same: `project`
adds the team's entry, `user` the overrides.

**No registration moves by itself.** A product registered at project scope keeps its entry on every answer and through every update; `user` in it
says so, and which lines to take out by hand, the system skills' `skillOverrides` among them, which would hide the product's own copies from
everyone. After `user`, a run while another deployment is older than 0.8.14, or is not read, has `skip` as its current answer (#2900): the
product and the accounts stay as they are, and the question names what to update.

**A skill shipped later.** Once the plugin an account installed lists a skill that was not there at the setup, the pointers' step
(`lib/skills.mjs --pointers`, which a machine step runs, and each tick) adds its two overrides to the accounts the setup wrote into. Not before: a
bare name turned off while the plugin lacks the skill would hide the product's copy. A name the person set stays as they set it, and one of the
setup's they took out stays out. Its dry run writes nothing.

**The record**, which lets it all be undone, is `plugin-accounts` in the machine's `state.db` (`lib/state-db.mjs`). The write of a file and of its
record are one: where the record cannot be written, the file goes back.

```json
{ "<the account's real folder>": { "<container>": { "<key>": { "before": <what the key held>, "wrote": <what the setup wrote>, "empty": true } } } }
```

- the containers are `extraKnownMarketplaces`, `enabledPlugins` and `skillOverrides`, and only a key the setup changed is there;
- `before` is left out where the key was not there. It is the first one: a later run changes `wrote` alone;
- `empty` is there only where the container was, holding nothing: then it stays, empty, once its keys go;
- an update's refresh that moves the marketplace's entry to its release moves `wrote` with it, only while the entry is still what the setup
  wrote, and a refresh that fails puts both back (#2870);
- an entry that already said the same is the person's: not written, not recorded. An account with nothing written is not in the record;
- `restored(settings, account)` gives the settings with the writes undone: a value that is still `wrote` goes back to `before`, or out; any other is
  the person's and stays; a container left empty goes. The uninstall of the machine's last deployment does it for each account, and takes the
  account out of the record ([removing](removing.md#the-plugin-in-your-own-claude-accounts-2870)).

Its tests are in `cloud-reviewer/test/setup-plugin-settings.test.mjs`, the refresh's in `ci/test/plugin-refresh.test.mjs` and the undo's in
`cloud-reviewer/test/uninstall-plugin-2870.test.mjs`.

## Google Cloud

`steps/50-cloud.mjs` (#201) brings up what a deployment in cloud mode runs
on, the same mechanics as the first product's (the owner's decision 4): the journal in
BigQuery, the lane locks, and the test builds in Cloud Build
(`ci/cloud-test.sh`). It asks nothing and writes nothing. It reads first,
everything, and what is missing becomes commands of two kinds; billing, an
identity, its key and **every grant stay the owner's**, printed and never run
(README, "The roles, and who sets them").

- **Local mode** (`RT_GCP_PROJECT=none`, #200's answer): one ➖ line, `local
  mode (RT_GCP_PROJECT=none): no Google Cloud to read or make`, and nothing is
  read or run. Nothing is asked either (#654): `cloud.gcpAccount` is settled,
  in local mode as read, and on a first run where the deployment step finds no
  Google Cloud project to offer (no `gcloud` project, none kept), since it then
  writes `RT_GCP_PROJECT=none`; the plan says so in its one ➖ line.
- **The names** are the settings': `RT_GCP_PROJECT`, `RT_DATASET` and
  `RT_GCP_REGION`, which the deployment step writes; without the first two the
  step is ❌. On a first run `apply` reads them again, after the deployment
  step has written them, and reads the project anew when they changed.
- **The reads**, through `io.run` alone: `gcloud projects describe`, `gcloud
  billing projects describe`, the enabled services, `bq show` on the dataset
  (its access list too) and `bq ls` (the tables and views the check counts),
  `describe` on the three buckets, the runner's repository
  (`RT_RUNNER_REPOSITORY`) and the two service accounts, and
  `get-iam-policy` on the project, each bucket, the repository and
  `ci-tester`, and `gcloud iam roles describe` on a role an account holds
  there. A grant item asks for the **permissions** the system uses from its
  role (#440, `NEEDS`: `storage.objects.create` for Object Creator,
  `bigquery.jobs.create` for Job User, and so on), held through any role
  bound on the resource or on the project above it, so `objectAdmin`, Viewer,
  Editor or a custom role that holds them reads ✅ whatever its name (a
  custom role is described by its short id with `--project` or
  `--organization`, which gcloud asks for, #540). A real
  gap still plans the narrowest role, the one in the table below. A role
  whose permissions cannot be read leaves an uncovered item not read, never
  missing. Each item reads ✅, ❌ `missing` (its command follows), or ❌
  `not readable by this account: run this step as the project's owner,
  gcloud's active account left as it is: env CLOUDSDK_CORE_ACCOUNT=OWNER_ACCOUNT
  node rational-trains/train/setup/wizard.mjs --only cloud` (#676: never a
  `gcloud auth login`, which makes the owner gcloud's active account), which
  plans nothing: what cannot be read is never taken for missing, and a
  binding held only under a condition reads the same, since the step does
  not evaluate the condition (#364). A grant to `claude-agent` or `ci-tester`
  while that account is not there yet reads `missing`, whatever policy this
  account cannot read, so the first pass lists every grant of both, `ci-tester`'s
  on the dataset among them, never a second pass (#677). The tables and views read from `bq ls`:
  an empty dataset, which `bq ls` answers with nothing at all and exit 0,
  reads `missing` with the `setup.sh` commands; a `bq ls` that fails reads
  not readable, quoting bq's own line (`bq ls: Access Denied: …`, #591). A project
  gcloud cannot describe counts as missing, since gcloud answers a project
  that is not there as one the account may not read. The facts hold the
  verdicts alone, never a policy.
- **The commands, in README order** (steps 1, 2, 3 and 5, then the cloud test
  runner), each named `cloud.<id>` and printed with its reason:

  | id | kind | what |
  |---|---|---|
  | `project`, `billing` | `person` | `gcloud projects create`; `gcloud billing projects link … --billing-account=BILLING_ACCOUNT_ID` |
  | `apis` | `terminal` | `gcloud services enable` for those of BigQuery, Storage, Cloud Build, Cloud Run and Artifact Registry not on |
  | `agent`, `agent-key` | `person` | `claude-agent`'s account, and a key for it in `~/.config/gcloud/` (or impersonation, README step 2) |
  | `dataset` | `person`, or `terminal` where gcloud's active account holds `bigquery.datasets.create` (#591) | `bq --location=EU mk --dataset <project>:<dataset>`; the permission is asked as that account (`gcloud auth print-access-token`, then the project's `testIamPermissions`), since the wizard's commands run as it, never as `RT_GCP_ACCOUNT`, and only where the project is there and the dataset missing |
  | `tables`, `views` | `terminal` | `bash quality/setup.sh --tables`, then `--views`, from the `--root` checkout's own copy, whose `lib/config.mjs` names the project and dataset and whose `schema/` and `views/` are the tables and views counted; a checkout with no copy is ❌ (#364) |
  | `locks`, `reports`, `staging` | `terminal` | `gcloud storage buckets create` for `<project>-train-locks`, `<project>-test-reports` and `<project>_cloudbuild`, in `RT_GCP_REGION`, `--uniform-bucket-level-access --public-access-prevention`, no lifecycle rule |
  | `repository` | `person`, or `terminal` where gcloud's active account holds `artifactregistry.repositories.create` (#675) | `gcloud artifacts repositories create <RT_RUNNER_REPOSITORY> --repository-format=docker --location=<RT_GCP_REGION>`: `rt-tools` unless the setting names another, as an install updated from before 0.7.18 does (`OLD_CLOUD_NAMES.runnerRepository`, #609); the permission is asked as the dataset's is, in the same `testIamPermissions` call |
  | `tester` | `person` | `ci-tester`'s account, which every test build runs as (`ci/cloudbuild-tests.yaml`) |
  | `agent-…`, `tester-…` | `person` | each binding below, on the one resource it is for (`gcloud … add-iam-policy-binding`; for the dataset BigQuery's `GRANT … ON SCHEMA`, as `bq --project_id=<project> --location=EU query --use_legacy_sql=false`, since `bq add-iam-policy-binding` there needs allowlisting (#554); or its console's Share). The dataset's grant reads back from its access list (`bq show --format=json`), so one made either way reads ✅ |

  `terminal` commands run only on the person's own TTY, each after its own
  y: `wizard.mjs --only cloud --confirm`. No grant is ever `terminal` or
  `yes`. A `person` command is printed as `env CLOUDSDK_CORE_ACCOUNT=OWNER_ACCOUNT
  gcloud …` (or `… bq …`), so it runs as the owner and gcloud's active account
  stays as it is (#676); the report and the journal never hold the owner's
  account itself.
- **One script for the person** (#1190: the Linux check of 0.7.28 handed over
  sixteen lines over two accounts, `OWNER_ACCOUNT` in each). Where a
  `person` command is planned, a real run (a dry run says `would write`)
  writes every planned command, in the order above, as one script,
  `cloud-commands.sh` in the deployment's state folder (mode 0700), offered
  first as `cloud.script`, a `person` command, so the run's Next step is its
  one line, `bash <that file>`. Each
  command is echoed with its exit code, and the run goes on past a non-zero,
  counting them at the end with the wizard's `--only cloud` to read what is
  left. The person's commands run as `env CLOUDSDK_CORE_ACCOUNT="$OWNER_ACCOUNT"`,
  the owner's account written into the script alone: gcloud's active account
  where it is a person's, else the one person's account gcloud's
  configurations hold (that of the configuration naming the project first).
  None found, the script stops at its first owner command with one line:
  `OWNER_ACCOUNT=owner@example.com bash <that file>`, with the project owner's
  Google account, which
  `/rt-setup` asks the person for once. The commands stay listed one by one
  in the report, each with its kind, as before. Once a real run plans no
  `person` command and reads every item (local mode too), an earlier run's
  script, which holds the owner's account and the old list, is removed; a dry
  run, a refused step or an item it could not read keeps it, and a removal
  that fails is a ⚠️ line, the wizard going on (#1813).
- **After the commands** (the runner's `after`, once any ran) the step reads
  everything again and prints the result, which is its verdict. An
  explicit `cloud.gcpAccount` answer that `apply` could not write yet is
  tried again there: written once the agent can (below), its ❌ kept
  until then, so the step never ends finished with `RT_GCP_ACCOUNT`
  unwritten (#540).
- **`RT_GCP_ACCOUNT` is always settled in cloud mode** (#556). The
  `cloud.gcpAccount` question carries no `consent` flag, so an answers file
  without it takes its default, the agent service account; it is asked
  whenever the account is unset and the run is not local (above), also before the deployment step names the
  project and dataset in the same run, and `apply`, which reads the target
  again, then takes that target's agent. The agent is written once it can
  make the system's calls, asked as the agent itself, so the same whichever
  account gcloud has active (#676: the owner's reading of a missing bucket
  grant held it back, where the agent's own reading, not readable, wrote it):
  its token comes (`gcloud auth print-access-token <agent>`), and
  `testIamPermissions` with it holds the deployment check's project
  permissions. Otherwise the step is ❌ at once, `the account the trains run
  as is not saved yet: <agent> first needs …: the commands this step offers
  make them, then run this step again`, naming its sign-in here or each
  project grant that lacks a permission. Its grants on the buckets, the dataset, the repository
  and `ci-tester`, which only the owner reads, hold nothing back: written, a ⚠️
  names those not ✅ yet, and they stay ❌ on their own lines for the owner's
  commands or run. With `RT_GCP_ACCOUNT` unset the step
  is never finished, and the deployment check's item is ❌ (in local mode
  it is ➖, no gcloud runs). A cloud deployment without the key therefore
  cannot take this release (`train/update-trial.mjs` refuses a newly red
  item) until it is set. The Gemini job is not this step's: Sonnet alone reviews
  by default (decision 4), and adding Gemini is the Cloud reviewer notes'
  setup. The agent's runtime roles on the project (`lib/gcloud.mjs`,
  `RUNTIME_ROLES`) are proposed in cloud mode whatever `RT_CAR_REVIEWERS`
  says: a car's own `**Reviewers:**` line may name Gemini, and the market
  panel calls Vertex as the agent (#540).
- **A sign-in never moves the account another session runs as** (#758:
  on a Linux acceptance an owner's `gcloud auth login` rewrote, twice, the
  account of the configuration the agent used). Every login the system
  prints for an account carries `--no-activate` (`signInFix`, and the
  check's `gcloud logged in` with none set: `gcloud auth login <the
  account> --no-activate`, then `RT_GCP_ACCOUNT=<that account>`). The
  machine step's `gcloud auth login` alone activates, as it is printed only
  where no account is active, so it moves none, and the owner's commands
  need one. The check reads the account the system's children run as,
  `gcloudEnv`'s, by its token (`accountVerdict`): an operator whose own
  active account is another, or none (`gcloud logged in` ➖), fails nothing
  while `RT_GCP_ACCOUNT` gives a token; unset, or no token, is ❌. The
  operator's configuration is never written.

**The roles**, each on the one resource it is for. The rehearsal's cloud
repository (#208) confirms the list on a real project before the handover,
and this page records what it took.

| account | role | on | why |
|---|---|---|---|
| `claude-agent` | BigQuery Job User | the project | runs the journal's queries |
| `claude-agent` | BigQuery Data Editor | the dataset alone | writes the journal's rows |
| `claude-agent` | Storage Object User | `<project>-train-locks` alone | its lock files; never `storage.admin` (README) |
| `claude-agent` | Cloud Build Editor | the project | submits the test builds: Cloud Build grants on the project alone |
| `claude-agent` | Logs Viewer | the project | streams the build's log, which the run's verdict waits on |
| `claude-agent` | Service Account User | `ci-tester` alone | runs a build as `ci-tester` |
| `claude-agent` | Storage Legacy Bucket Writer | `<project>_cloudbuild` alone | stages the source: `gcloud builds submit` reads the bucket before it writes there, which Object User does not allow |
| `claude-agent` | Storage Object Viewer | `<project>-test-reports` alone | reads the reports and the runs' result files |
| `claude-agent` | Artifact Registry Reader | `RT_RUNNER_REPOSITORY` alone | finds the runner image before a build (`ensure_runner`) |
| `ci-tester` | Logs Writer | the project | writes the build's log |
| `ci-tester` | Artifact Registry Writer | `RT_RUNNER_REPOSITORY` alone | pushes the runner image and pulls it |
| `ci-tester` | Storage Object Viewer | `<project>_cloudbuild` alone | reads the staged source |
| `ci-tester` | Storage Object Creator | `<project>-test-reports` alone | writes the report and the run's result file, and reads or deletes none |
| `ci-tester` | BigQuery Data Editor | the dataset alone | writes the run's rows; never Job User: it never queries ([Quality metrics](quality-metrics.md)) |

A secret a build reads (the app's `.env`, `RT_APP_ENV_SECRET`) is the owner's
to create, with Secret Accessor for `ci-tester` on it alone; this step plans
none, and a build runs without one.

**`setup.sh --views` in a deployment's own dataset.** The views file a row
with no `repo` under this checkout's repository, so where the journal records
no first deployment, one that names itself (`RT_DEPLOYMENT`) makes them only
where no journal table of its dataset holds such a row: one query, a
`COUNT(*) … WHERE repo IS NULL` per table of `quality/schema/`, before any view
is made. A row found is a refusal, exit 2 and no view made; a count that
cannot be read (a table not made yet: `--tables` first) is exit 1. Where the
journal records another repository as the first deployment, the views there are
kept and a missing one is made, and the wizard reads the kept billing views as
that deployment's, never against this one's setting
([A second deployment](second-deployment.md#4a-what-only-the-first-deployment-does-395), #2681). **The billing views read
what `RT_BILLING_EXPORT` says** (#1986): `v_costs` and `v_gemini_reconcile`
are always made. Where the setting names a table this account reads, in its own
project and dataset, they read it; with `none`, unset, or a table not there or
refused, they read no bill and say the cost is not read, with a `PLAN` or `WARN`
line, and the views after them are made. A check of the table that gets no
answer (a 5xx, a timeout) fails the views' step and leaves the views as they
are. The check's item "the billing export's views" reads ✅ for a table read,
➖ for `none`, and ❌ for a table not read or views made otherwise; the wizard
reads them back by the same contract. README step 3 says the same.
**A view BigQuery refuses is tried again**
(#591): three tries, 10 seconds apart, each
failure a `WARN` line in BigQuery's words, since a burst of
views meets BigQuery's limit on a dataset's metadata updates (2026-11-06: 40,
then 50, then 53 views over three runs). A view still refused stops the run
with exit 1 and names every view not made, itself and those after it in the
order the views read each other, with the `journal-install.mjs --views <them>`
command that makes them once the cause is fixed. Since #932 `setup.sh --views`
makes no view itself, and since #2681 no check of whose they are: it hands them to
`quality/journal-install.mjs --views`, which labels each with its version
([The views owned by version](quality-metrics.md#the-views-owned-by-version-932)).
Its tests are `ci/test/setup-views-retry-591.test.mjs`, with a stand-in BigQuery.

Its tests are `cloud-reviewer/test/setup-cloud.test.mjs`, with stand-ins for
`gcloud` and `bq`: no test runs either.

## The machine install

`steps/60-machine-install.mjs` (#202) puts the trains on the person's machine:
the dispatcher's schedule and the watchdog are required (the owner's decision 8),
the push to a phone is strongly recommended and optional. Every machine-wide
change is a `terminal` command, run from the person's own terminal,
between trains: `wizard.mjs --only machine-install --confirm`; in the
conversation the agent runs each one on the person's yes, Claude Code asking
before each ([two ways](#the-persons-steps-two-ways-1178)).

1. **The copy on `main` first.** The dispatcher's worktree is cut from the
   product's `main`, so before the install pull request is merged its cron
   fails every tick (second deployment, §8 item 13). The copy is on `main`
   when `HEAD:rational-trains.copy` and `origin/main:rational-trains.copy`, as
   last fetched, are the same blob, whatever the merge method (a merge, a
   squash, a rebase; #400). Else the install branch's pull request says
   (`gh pr list --head <branch> --state all --json state,mergeCommit`):
   merged is ✅ and the step goes on, naming the merge commit; open is ❌
   "gh pr merge <branch> (any merge method), then run this step again", with
   the merge as a `yes` command (#1178), `gh pr merge <branch> --repo
   <owner/repo> --merge` (`--yes machine-install.install-merge`; a repository
   that takes no merge commit refuses it, and the merge is then the person's
   on GitHub), after which the step reads the pull request again; closed
   unmerged is ❌ "gh pr reopen <branch> && gh pr merge <branch>"; none yet is
   ❌ "merge the install pull request, then git -C <checkout> fetch origin".
   Until it is ✅ nothing below is offered. In a pinned product the same is
   asked of `rational-trains.pin`, and the lines name the pin (#2827). A
   checkout with neither file is the system's own: ➖, and the step goes on.
   **Then the wizard's own files on `main`** (#592): the dispatcher's
   worktree reads `origin/main`, so `rational-trains.product.conf` as the
   product step wrote it, and the notes file's anchor line if it added one,
   must be there. While either is uncommitted or unpushed the step is ❌, and
   offers two `yes` commands: `git commit -m … -- <those files>` (they alone:
   nothing else staged or changed rides along) and `git push origin main`
   (another branch: its push, then a pull request into `main`). A notes file
   with other changes beside the anchor is left out and named: those are the
   person's. No push is offered while it would carry nothing of the
   wizard's, nor while `main` holds commits ahead of `origin/main` that
   change any other file: those are named, and their push is the person's
   (#642). **Once the push guard is installed** (#1870, item 3), `main`
   takes no push, so on `main` the step offers instead a branch of the
   wizard's own, `rational-trains/facts-<8 hex>` (named by what its files
   hold on `origin/main` as fetched, so a retry names the same branch and a
   later change, back to an earlier value too, another), and four `yes`
   commands: `git switch -c <branch>` (`product-branch`, every other change
   of the person's left as it is), the commit, `git push -u origin <branch>`
   and `gh pr create --repo <owner/repo> --base main --head <branch>`
   (`product-pr`). Commits of the wizard's already on `main` ride the branch,
   and `git branch -f main origin/main` (`product-main`) takes them off
   `main`, so the pull request's merge, by any method, reaches `main` as a
   fast-forward; it is offered whenever `main` is ahead of `origin/main`, a
   file with a commit of the wizard's and a new edit beside it too (#1950). A
   run interrupted on its facts branch resumes there: `product-main` comes
   after the commit and before the push once `main`'s commits ahead are the
   wizard's alone and the branch holds every one; otherwise `main` is left
   as it is, and a ❌ says why. A branch of that name already there is taken
   again only where its tip is `HEAD`, else the next free name (`-2`, `-3`,
   …), so an earlier run's branch and the commits on `main` stay. Each command after the branch is `chained`: it runs only
   once the one before it ran, so a branch not made commits nothing on
   `main`. The same checks hold: only the wizard's files, and nothing while
   `main` holds a commit of the person's. The person merges the pull request on GitHub (any merge
   method); the next run's preflight then takes the checkout back to `main`,
   as for the install branch (#656). The step and the check read the checkout the wizard wrote in, a
   linked worktree too, never its primary checkout (#642); the check's item
   reads ➖ on an update's trial branch (`rational-trains/v<version>`), whose
   migrated product file reaches `origin/main` with the update's pull request.
   A checkout behind `origin/main` is on it. Until it is ✅ nothing below is
   offered; after the commands ran, run the step again. Once they read
   them on `origin/main`, the step reads "step 2 of 3: the facts are on
   `main`; next, the schedule", and the wizard's last line leads with it in
   place of "not finished" (#1105): the second round is a step, not a
   failure.
   `deployment.mjs --check` reads the same as its item "the wizard's changes
   on origin/main".
2. **Claude Code's trust** of the checkout's folder, in every account the
   gate reads (`RT_CLAUDE_ACCOUNTS`, else the home's `~/.claude` alone; #400):
   `projects.<folder>.hasTrustDialogAccepted` in the account's own
   `.claude.json` (`~/.claude.json` for the home's `~/.claude`,
   `<its dir>/.claude.json` for any other), for the primary checkout or a
   folder above it, as Claude Code reads it; nothing else of the file is read
   or kept. ✅ only when every account trusts it. With one account, untrusted
   is ❌ with the one instruction: open `claude` in the checkout once and
   accept "trust this folder?" (§8 item 17); with more, one ❌ per account
   that does not, with the command that opens it there
   (`CLAUDE_CONFIG_DIR=<its dir> claude`, or `claude` for the home's). The
   same read, by the same rule, covers **the conductors' folder** (#432:
   `conductors/` in the deployment's state folder, which the step makes),
   where the dispatcher starts every conductor in a worktree of its own on
   `origin/main`. Before each such start the dispatcher writes that
   worktree's own `hasTrustDialogAccepted` in the starting account's
   profile (#1857: the first train of v0.7.43's Linux acceptance stood 15
   minutes at "trust this folder?" under a trusted `conductors/`), every
   other field of the file kept, under Claude Code's own lock on that file
   (`<profile>.lock`, so no other deployment's start and no session's write
   is lost); a lock held past two seconds, or a profile it cannot write, is said in the
   start comment and starts the conductor all the same. The person's trust
   of `conductors/` is what allows it: an account that does not trust it
   gets no entry written and has its conductors
   started in the primary checkout, as before, and `deployment.mjs --check`
   reads it ⚠️, never ❌ (#532: an update's trial refuses a newly red item,
   and before this step the folder is not even made), with the command that
   trusts it per account, and the step's own while it is not made. The
   step says its trust lines last, after the schedule and the push (#1105),
   and a dry run, which makes no folder, asks for no trust of the
   conductors' folder: one ➖ says it is asked once the step's run has made
   it.
3. **The dispatcher and the watchdog**, the same two `terminal` commands on
   Linux and macOS: `dispatch.sh --install` (the crontab line and the
   worktree) and `node machine.mjs --watchdog` (#180: the copies and the
   systemd instance); on macOS both write #191's LaunchAgents. Both are the
   checkout's own copy (`rational-trains/train/`, or `train/` in the system's
   own checkout), never the wizard's, since `--root` may name another
   checkout; a checkout with neither is ❌. Without a TTY neither runs.

   Beside them, **`tw`** (#732), the dashboard of every deployment's
   `train-watch` on the machine ([Train dispatcher](train-dispatcher.md#the-command-to-watch-a-train-111)):
   a `yes` command, `node machine.mjs --tw` (`--yes machine-install.tw`),
   offered until it is installed, so asked once. It copies `train/watch/tw`
   to `~/.local/lib/rt-train/tw.sh`, the machine's own, and links
   `~/.local/bin/tw` to it; a `~/.local/bin/tw` of the person's is left as it
   is (➖, no command), and a `~/bin/tw` of theirs is named as one that can
   go, never touched. Installed and current, it is ✅ with no command; after
   the commands, one not run reads ➖ with its command. A copy of the system
   with no `train/watch/tw` offers nothing.

   With them, **the push guard** (#1870; [Train lanes §6](train-lanes.md#the-checkouts-push-guard-1503)):
   the step runs the checkout's own `push-guard.mjs --install --root <the
   primary checkout>` itself, as it runs the session hook's installer, so a
   new deployment's primary checkout refuses a force-push and a push to
   `main` from its first train; a dry run runs it with `--dry-run`, ➖ what
   it would install, nothing written in the hooks folder. Its lines are the
   step's: ✅ installed, or installed already, a `pre-push` of the person's
   kept as `pre-push.kept` and said; ❌ where it writes nothing, with the
   line to add at the top of the hook it names: `core.hooksPath` set, a hook
   manager that reads the name it runs under (`$0`: husky v4, yorkie), a hook
   it cannot read, `pre-push.kept` taken. A copy with no `push-guard.mjs`
   says nothing. Its undo is `push-guard.mjs --uninstall`, which the
   uninstall runs too.
4. **The push**, one question, "Send the trains' notices to your phone?
   (recommended)", default yes, asked of every deployment without a
   `WATCHDOG_NOTIFY_CMD` of its own (#661), a second product on a machine
   whose `~/.config/rt-train/notify.env` another deployment wrote included:
   that shared topic does not turn this deployment's push on (#661 reverses
   #400). A deployment with its own command is not asked: "the push: on, not
   asked", and the check reads both push items. An operator's own command
   (any other value, or one in another settings file) is kept and named with
   its file, under `--only machine-install` too. The command the wizard wrote
   itself (`~/.local/lib/rt-train/<deployment>/notify.sh` in
   `dispatch[-<deployment>].env`) is settled in a full run, its Keep current
   naming `--only machine-install`, and asked again there, current yes (#1179):
   a no writes the empty command over it, "over the push command this wizard
   wrote", so phone notices go off without a hand edit of the file.
   - Yes: a topic already in `notify.env`, shared by every deployment on the
     machine, is ✅ and kept; else how to choose one in the ntfy app and put `NTFY_TOPIC=…` into
     `~/.config/rt-train/notify.env` yourself (the topic is a secret: the
     wizard never shows it and never writes it; ❌ until it is there). The
     wizard writes `WATCHDOG_NOTIFY_CMD=~/.local/lib/rt-train/<deployment>/notify.sh`,
     the watchdog's installed copy, into
     `~/.config/rt-train/dispatch-<deployment>.env` (`dispatch.env` for the
     first deployment) through the settings writer, mode 600, unless a
     command is already set there; and offers `notify.sh --test` as a `yes`
     command (`--yes machine-install.notify-test`).
   - No: an empty `WATCHDOG_NOTIFY_CMD=''` is written to the same
     `dispatch[-<deployment>].env` (#726), which the loader reads as unset,
     so the check reads both push items ➖ "optional, no push channel
     (decision 8)". The watchdog's unit names its `notify.sh` whatever the
     answer; its installed copy reads that empty line as the deployment's
     no and sends no phone push (the issue comment still goes). No line
     there at all is no answer, and the unit's command pushes as before.
5. **After the commands** (the runner's `after`): `dispatch.sh --status`,
   the check's "This machine" items and `push-guard.mjs --status`, read back,
   are the step's verdict.

Its tests are `cloud-reviewer/test/setup-machine-install.test.mjs`, on a
stand-in `io` for Linux and macOS: no test runs `dispatch.sh --install`,
`machine.mjs --watchdog`, `crontab`, `systemctl` or `launchctl`. The push
guard's are `ci/test/setup-push-guard-1870.test.mjs`, on throwaway
repositories with the real guard and git, the rest stood in.

### What a session may do: two layers (#2156)

A session of the trains meets two gates before a command runs, and the
system can fill only the first.

1. **The product's narrow allow rules**, `permissions.allow` in its committed
   `.claude/settings.json`, which Claude Code applies once the folder is
   trusted, before auto mode's classifier. The list is
   `train/setup/templates/claude-allow.json`: each rule one factory script
   under the copy, its arguments fixed or one trailing ` *`
   (`Bash(node rational-trains/train/heartbeat.mjs *)`), the shape auto mode
   keeps; a broad one (`Bash(*)`, `Bash(node:*)`, a wildcarded path, a package
   manager's run, `Agent`, `Monitor`) fails `claude-settings.mjs`'s check and
   its test. They are read-only commands and reports; a release, a merge or
   the reaper's `--apply` stays the classifier's to judge, and so does any
   script that runs a command its arguments name (`wait-for.mjs --launch`),
   which no rule with a trailing ` *` may name. Bootstrap's first
   commit lays them (every other rule and key kept, none into a file git
   ignores); this step writes any still missing before the wizard's files go
   to `main`, the commit offered with them; an update forward to 0.8.4 or
   later adds the ones missing, and the queue takes that change as the
   copy's, beside the plugin's entries or with no plugin on. A rollback takes out
   what its last update added, read from that update's own commit (the
   rules, and whether the file, `permissions` and `allow` were there before
   it), and keeps every other rule: under `version` its PR carries that;
   under `none` the older release's queue takes no such change, so the
   rollback first sends the removal alone in a PR of its own through the
   current release's queue, which takes exactly that removal and nothing
   else, then the rollback's own PR follows.
2. **Auto mode's lines**, `autoMode.environment` in each conductor account's
   own `settings.json` (`~/.claude/settings.json`, or each folder
   `RT_CLAUDE_ACCOUNTS` names). Claude Code never reads `autoMode` from a
   product's settings, so a repository cannot widen what the classifier
   allows, and no session changes a machine-wide setting. The lines are
   `train/setup/templates/auto-mode-environment.txt`: what the deployment
   runs, who authorises a release and how, that sending a PR's code to the
   configured reviewers is part of every train. This step prints them, with
   each account's settings file that lacks them, after `"$defaults"`, or the
   Auto mode tab of `/permissions` in a session of that account; it reads
   those files and writes none. `node rational-trains/train/setup/claude-settings.mjs --auto-mode`
   prints the block again, and the doctor warns once for each account
   without a line naming the factory, and once when the product's settings
   lack one of its rules.
3. **The conductor's announcements** (#2377): `SendMessage` and `ListAgents`
   are in the same template, allowed by name, the only bare tools its check
   lets through, so setup and the update write them into the product's
   settings with the rest. A headless conductor also needs
   `"crossSessionInbound": "accept"` in its account's own `settings.json`, or
   a message to it expires after 5 minutes; that is a user-scope setting, so
   this step prints the line with each account's file that lacks it and
   writes none. The doctor's row `conductor.announce` reads both through the
   conductor host's adapter (`CLAUDE_ANNOUNCE` in `train/conductor-worktree.mjs`):
   the project's rules once, an account's own rule standing in, and the key
   in each conductor account (with fewer than two accounts, the one the
   start inherits: `CLAUDE_CONFIG_DIR`, else `~/.claude`); a host without the
   contract has no row. The uninstall leaves the two bare tools, which name
   no script and may be the product's own.

## The check

`steps/90-check.mjs` runs `checkDeployment(defaultIo({ root }))` from
`train/deployment.mjs` ([A second deployment](second-deployment.md)) and
prints its items, then one ❌ line per failed item with the step that owns its
group (`` <item>: the wizard's <step> step sets it up: `node …/wizard.mjs --only <step>`, then run the check again ``,
or `Rational Trains' own code, which no step sets up: an update of Rational
Trains fixes it, then run the check again`), each also a Next steps entry.
**The check's words are said plainly** (#685): each item is its mark and its
label, its own words only on a ❌ or a ⚠️; a setting's name in brackets, an
issue number and "(decision N)" are left out, a factory word is said plainly
(the journal: the trains' records; the dispatcher: the schedule; a worktree:
a working copy), and a script path or a setting's name left in its words is
shown as code (`plainWords` in `90-check.mjs`). The check's own lines, as it
printed them, are the step's `detail` in `--json`, and `deployment.mjs
--check` prints them for a person who wants them whole.

**This machine's analysers** (#747): in local mode the check's *This
machine* group names each static-analysis tool the runner image has and this
machine lacks, as one ⚠️ line that names `train/analysers.mjs`, which
prints the commands that install them at the image's pin (#1105), never runs
them; no new question. Its words are in
[static analysis](static-analysis.md#a-tool-not-installed-on-the-machine-745).

| the check's group | the step |
|---|---|
| The checkout | deployment |
| The product's file | product |
| GitHub | deployment |
| Google Cloud | cloud |
| This machine | machine-install |
| In the code | none: the system's own code |

**A GitHub item no step sets up names what makes it** (#723, `MAKERS` in
`90-check.mjs`): the labels and an open milestone name
`` `node …/train/deployment.mjs --labels` ``, which prints the commands that
make them; `gh logged in` names `gh auth login`; the board's fields and the
Gemini reviewer's token are settings on GitHub, which the check's own words
name (a board the deployment step made has every field, #1104). Each is its command's Next steps entry, the labels and the milestone
one entry. An item that reads "needs … first" goes to the deployment step,
which writes every setting an item needs.

Any ❌ ends the run with exit 1 and its Next steps; exit 0 only
when the check has none. A dry run does not run the check (it opens the
journal as its first write would) and never says "finished". The proof car
(#207) runs the check again after its merge.

## The rehearsal (#208)

The acceptance of an installation from nothing: fresh GitHub repositories with
generated tasks, Rational Trains installed into each from scratch to a merged
proof car, and in the local one a canary cart ridden to `arrived` (the owner's
decision 12, and D1 of discussion #239). A person runs it, on Linux, after the
release; macOS is the testers' (below). No session runs `--create`,
`--delete` or `--release-check` but the close-out's: they make and delete GitHub
repositories, private and named with the rehearsal's prefix only (D5 of #963).

```
node train/setup/rehearsal.mjs --create --owner <login> [--count 2] [--initial v<x.y.z> --target v<x.y.z> [--from <candidate>] [--source <owner/repo>]]
node train/setup/rehearsal.mjs --install [--resume] [--via checkout|plugin] [--mode local,cloud] [--project <id>] [--yes proof,canary] [--from <url|path>] [--to v<x.y.z>]
node train/setup/rehearsal.mjs --release-check [--owner <login>] [--initial v<x.y.z>] [--target v<x.y.z>] [--from <candidate>] [--source <owner/repo>] [--walk v<x.y.z>,v<x.y.z>] [--train <N>]
node train/setup/rehearsal.mjs --delete --owner <login>
```

Each takes `[--scratch DIR]`, `~/rt-rehearsal` by default, which holds the
state (`rehearsal.json`), the clones and the report. Exit 0 done, 1 a rung ❌,
2 refused with nothing done, 3 waiting for your terminal or your yes, 64 usage.
It runs from the system's own checkout or from any installed copy (#957): the
fixture product ships as one file, `train/setup/rehearsal-product.json`, at a
path the copy and its artifact keep.

**Every call is the person's**, whatever GitHub App the factory has (#2967):
with one set and no `gh` login that works, each mode refuses before its first
call (exit 2), and what it starts is given no App.

**Every `gh repo create` and `gh repo delete`** goes through one guard, which
refuses a name that is not `rt-rehearsal-<date>-<n>` before `gh` runs (#957).

**`--create`** makes `rt-rehearsal-<date>-<n>` private repositories (`gh repo
create`), pushes to each the fixture product
(`train/setup/rehearsal-product.json`'s files: a small Node package with its test
script, README and `package-lock.json`, by which the cloud runner's image
installs it, no history of trains) and files its three tasks
(`tasks.json`: a parser's bug, a flag on its command line, a function with its
tests) as issues. A repository enters the state only once GitHub made it (#366). A scratch folder that holds a rehearsal already is refused. Each
name takes the first number of today's date free on GitHub and in this
scratch folder and `~/rt-rehearsal` (#672). The clone rung refuses a clone
whose origin is not its repository's.

**`--install`** walks each repository's rungs, in a scratch clone, and stops a
repository at its first rung that is not ✅ (a teammate ❌ excepted, below); `--install --resume` goes on from
there, the stopped rung read again (`--install` alone, once an install is under
way, is refused). `--mode local,cloud` sets each repository's mode, one value
for all or one per repository, `local` without it; a mode once set stays. A
cloud repository needs `--project <id>`, and a `--project` that makes no cloud
repository is refused (#673).

| rung | what it runs | ✅ when |
|---|---|---|
| clone | `git clone` of the repository | cloned |
| bootstrap | `bootstrap.mjs --root <clone> --yes labels` (`--from`, `--to` passed on) | exit 0; another exit is ❌ with its last line, its whole output said under it and kept in the report under its exit and time, past a later run that passes (#1813) |
| merge | the install branch pushed, merged into `main` fast-forward, `main` pushed | each git step exit 0 |
| wizard | `wizard.mjs --plan --json`, then `--answers <file> --json`: the deployment's name (the repository's), the journal (`local`, or `cloud` with the project), telemetry yes, the push no, the checkout following main yes (`RT_PRIMARY_FOLLOWS_MAIN`, so the session hook moves it after an update and the update leaves no pull line, #1032), each only where the plan asks it. A cloud repository needs the journal question open, or, on a `--resume` after it was answered, the plan's machine step reading gcloud signed in with a project and its cloud step reading `mode: cloud` (#1097); else ❌ "cloud mode is not offered" | every step before `cloud` and `machine-install` has no ❌ |
| conf | `rational-trains.product.conf`, `CHANGELOG.md` and `.claude/settings.json` committed alone (when the wizard changed them: its plugin step registers the plugin by default on a checkout too, #1062), then `main` pushed: the dispatcher's worktree is `origin/main`, whose trains need the wizard's facts, `RT_VERSION_LINE` among them (#366); then the wizard runs again with the same answers, since `machine-install` offers the dispatcher only once they are there (#592). On a clone whose copy is older than the version under test, where that run's `machine-install` still offers to commit files as the wizard's own (`product-commit`, as an older release's wizard does when it lays its own words in `AGENTS.md` over those the candidate's bootstrap laid, #2371), those files are committed alone and `main` pushed too, and the wizard runs once more; the version under test's own offer is left for the machine rung to find | each git step exit 0, and the last run's report |
| machine | first, the `terminal` and `person` commands of `cloud` and `machine-install` and their ❌ lines (Claude Code's folder trust among them), printed for your terminal and written to the report: exit 3, "waiting for your terminal". On `--resume`, the read-back: `dispatch.sh --status`, and the check's "This machine" items ("Google Cloud" too for the cloud one) | installed, and each item ✅ or ➖; a command you skipped is its item's ❌ |
| check | `deployment.mjs --check` | no ❌ |
| proof | `wizard.mjs --only proof`, its `yes` commands on your yes (`--yes proof`, or y on a terminal): `proof.file`, then `proof.ready` once you ticked the go boxes, whose Authority box hands the merges to the conductor (#601) | "proved: the train has arrived" |
| canary | local only: on your yes (`--yes canary`), `rehearsal.mjs --file-canary` from the clone's own copy files the first two tasks as one cart (`**Kind:** cart`, the fourth digit, both linked and labelled), every go box unticked; then ride-check's states rung is read from the journal, and a cart already ready, running or arrived there is past the go (#366); otherwise, once you ticked them, `signal.mjs --set-state <cart> ready`; then the dispatcher rides it | ride-check's states rung ✅ |
| telemetry | local only: `quality/telemetry.mjs --export`, then `--send`, once (the tick sends once a day) | both exit 0 |
| ride-check | local only: [`ride-check.mjs`](ride-check.md) `--train <cart> --wait 240` | exit 0 |

**The plugin path** (#777): `--install --via plugin` walks the path a colleague takes after a release
(`/plugin marketplace add`, `/plugin install rational-trains@rational-delivery`,
then "install Rational Trains here"); `checkout`, the default, is the table
above. **It is the check before giving anyone access after a release that
touches the install** (the plugin, bootstrap, the wizard's plugin step). The
choice is made once: `--resume` keeps it, and another `--via` is refused.

Every command of it runs in an **isolated Claude profile** in the scratch
folder, `<repository>.profiles/profile/`, as its `HOME` with
`CLAUDE_CONFIG_DIR` under it, so Claude's defaults, the accounts the wizard
enumerates (`RT_CLAUDE_ACCOUNTS` read from that home), folder trust, session
hooks and skill pointers all land there; no `ANTHROPIC_*` or `CLAUDE*`
variable of the caller's is passed on, and the rehearsal never signs in: the
profile's sign-in is yours (#871 F1, below). `gh`, git and
`gcloud` read this machine's own config files where they are (`GH_CONFIG_DIR`,
`GIT_CONFIG_GLOBAL`, `CLOUDSDK_CONFIG`, #828: so cloud mode finds your gcloud
login), never copied. The commands for your terminal carry the
same profile as an `env HOME=… CLAUDE_CONFIG_DIR=…` prefix, but the machine
install's (#1098, below).

**The ticks run on your own `HOME`** (#828). The dispatcher's crontab line
carries no `HOME`, so cron runs its ticks as your account, and they write the
journal and the state folder under your home, not the profile's. So what reads
or drives the train's state runs on your `HOME` too, with the profile's
`CLAUDE_CONFIG_DIR` and nothing else of yours: the proof (`wizard.mjs --only
proof`), the canary's filing (`rehearsal.mjs --file-canary`, which drafts it,
#1186), its `ride-check.mjs` and its `signal.mjs --set-state`, and the
ride-check rung. The removal's uninstall runs on the profile's `HOME`, then
on yours, where the ticks wrote. The cron line is left as it is: a `HOME` on
it would start the canary's conductors in the profile, where nothing signs in.

**So the machine install is yours too** (#1098). The machine rung hands you
the `machine-install` step as `wizard.mjs --only machine-install --dry-run`
reads it on your own `HOME`: `dispatch.sh --install` and `machine.mjs
--watchdog` with no profile prefix, so the crontab line's log, the watchdog's
copies and its timer's link land where cron and your systemd run them, and
the trust lines in your own account (a plain `claude`, no
`CLAUDE_CONFIG_DIR`), for the conductors' folder under your `HOME`, made
before the dry run reads its trust (#1147), where the ticks start the
conductors; the `cloud` step's commands keep the profile. The wizard wrote the
deployment's own settings file, `~/.config/rt-train/dispatch-<name>.env` with
the push's no in it, in the profile, while cron's ticks and the watchdog read
it on your `HOME`: the rung hands you one command that copies the lines yours
lacks from the profile's (#1147), their values never printed. The read-back
runs `dispatch.sh --status` on your `HOME`, reads that file there again, and
runs `deployment.mjs --check --ticks-home <your HOME>` in the profile: the
items the ticks read (the jobs' commands on their `PATH`, the crontab line, the
timer or LaunchAgents, the watchdog's copies, the Claude login, the
conductors' folder and its trust, both push items) are read there, with the
settings loaded on that `HOME` (its claude command, its accounts, its push
command, #1147), the rest in the profile. Their check after the update and
the rollback reads the ticks' items on yours too, as the machine rung's does
(#1147).

**The update runs with your `HOME` as the ticks'** (#1484). The update and
rollback rungs run `update.mjs` in the profile with `RT_TICKS_HOME=<your
HOME>`: it keeps the ledger, the activation record, the state folder
(`health.json`, the pause), the deployment's `dispatch-<name>.env` and
`notify.env` and the watchdog's copies on that `HOME`, where cron's ticks read
them, and hands its machine step (`update-migrate.mjs --machine`, under an
activation too) the same split: the skill pointers, the session hook and its
copy, and the plugin's refresh with its locks and log stay on the profile's
`HOME`, so your own Claude files stay byte for byte as they were. Both
updaters run in these rungs, N's in the update and N+1's in the rollback, so
the split is on only where N is 0.7.36 or later; from an older N they
run on the profile's `HOME` as before, and the update rung's line says so. The
ledger, the settings files' digests and the `health` rung's state folder are
read where `update.mjs` wrote them.

| rung | what it runs | ✅ when |
|---|---|---|
| plugin | in place of the checkout's bootstrap, with the profile emptied first: `claude plugin marketplace add <--from, or this checkout>`, `claude plugin install rational-trains@rational-delivery --scope project` in the clone, `claude plugin list --json`; then `.claude/settings.json`, the install's one change, left for bootstrap to commit, as a person's install leaves it (#1099; a plugin of 0.7.27 or older whose bootstrap's dry run still refuses it, an N from before #1099, gets it committed alone first; from 0.7.28 on a refusal is the bootstrap rung's ❌, #1145) | the installation's folder is in the profile, its version is the one under test (`--to`'s, else the source's `plugin.json`), neither unread (#1813), and the tree has no other change: bootstrap refuses any other |
| bootstrap | the **installed plugin's** `train/setup/bootstrap.mjs` (its folder in the profile's plugin cache, the entry `rt-setup` uses), never this checkout's | exit 0 |
| wizard | as above; where every ❌ before the machine is the profile's Claude sign-in (`claude auth login` in its line: the machine and keys steps' refusal in a profile nothing signed in to, #871 F1), it is a person's step: `env HOME=… CLAUDE_CONFIG_DIR=… claude auth login` printed for your terminal, exit 3, and `--resume` runs the wizard again, which reads the sign-in back. Any other ❌ beside it is the rung's ❌ | as above |
| conf | as above | as above |
| teammate | after the push: a fresh clone of the remote and a second, empty profile, `<repository>.profiles/teammate/`; the clone's `.claude/settings.json` read for the marketplace and the plugin; then a teammate's acts (#871 F2, #1064): the folder trusted, and the two commands the README names, `claude plugin marketplace add` of the source the clone's settings pin (`<repo>@<ref>`) and `claude plugin install rational-trains@rational-delivery --scope project`, in the clone; then the clone's tree read, and a real `claude -p` session, whose start (`stream-json`'s `init`) lists the plugins and skills, and the plugin's interface asked of this machine's own Claude Code (below, #2549). No `--plugin-dir`, nothing of the first profile | the install exit 0 and the tree left clean (F5; while N predates #1064, whose wizard writes Claude Code's key order, a `.claude/settings.json` Claude Code only reordered, the same parsed content, is listed and put back as committed, #1092), the plugin loaded at the clone's copy's version (`rational-trains/VERSION`, the pin's: F4), and each skill of the copy listed exactly once; reading the files alone never passes |

**The plugin's interface** (#2549): a session says nothing of a hooks module it
refuses, so wherever a rung starts a session on the release under test it also
asks this machine's own `claude plugin validate` about the installed plugin, and
a refusal, in the CLI's words, or no verdict is the rung's ❌. The release it
updates from is not asked: a published N that Claude Code refuses (0.8.7) cannot
be mended, and would hold the very release that mends it.

**A teammate ❌ is the finding, not a stop** (#871 F6): it is kept in the state
at once, and the rungs after it still run (machine, check, proof, update,
health, remove), each wait an exit 3 as ever; at the end the run exits 1. Once a later
rung has started, `--resume` keeps that ❌ and never runs the teammate rung
again, its clone and profile left as they are, through every wait, an
interrupted removal and after the removal is done.

**The owner's Claude files** are read before the first rung of each run and
after it: each account's `settings.json`, `settings.local.json`, `skills/` and
`plugins/known_marketplaces.json`, byte for byte, and each entry of its
`plugins/cache/` as one digest of every path, file content and link target under
it (#1189: trusting a product's folder in your account adds its marketplace and
the plugin's cache there), and its trust of any folder in the scratch (`.claude.json` itself
changes with each session of yours, so only that trust is read of it). The
report's first line says they are byte-identical at the run's end, or names what
changed, and a change during a run fails it (exit 1). A change between two runs
may be your own edit or a tick of the rehearsal's dispatcher: it is said as a
⚠️ line, read it, and it fails nothing. One change fails the run whenever it
was made (#957): an account of yours whose `rational-delivery` marketplace is a
rehearsal's releases repository, which a tick of the rehearsal's dispatcher does
when its activation refreshes your plugin to the rehearsal's pin (#950, the
newest pin winning); the line names the account and the command that puts it
back, `node rational-trains/lib/plugin-refresh.mjs --refresh --rollback` from
your own product.

**The update and the removal** (#781, on real artifacts since #957):
`--create --initial v<N> --target v<N+1>` also makes the rehearsal's own
releases of the system, in one more private `rt-rehearsal-<date>-<n>`
repository:

- **N is the system's previous release, as published**: `train/release-artifact.mjs --verify --tag v<N> --repo <source>`
  checks its release against a fresh build from its tag (`--source <owner/repo>`, the copy's `source` or this
  checkout's repository by default); then its four files (the copy's and the plugin's tarballs, `manifest.json`,
  `SHA256SUMS`) are downloaded, each must carry the sum `SHA256SUMS` names and the manifest the digest the verify
  read, and its tag's commit must be the manifest's and in the candidate's history. **A relabelled N** (a commit
  of the candidate given N's version, or any release the candidate never held) is refused, and nothing is made.
- **N+1 is the candidate** (`--from <candidate>`, this checkout by default), tagged `v<N+1>` at its `HEAD` when
  its `VERSION` reads N+1, as a release PR's head does, else after one commit moving `VERSION`,
  `.claude-plugin/plugin.json` and a `CHANGELOG.md` entry; then built into its artifact the same way,
  `release-artifact.mjs --build`, in the scratch folder. It is a clone of the candidate's commit: where the
  candidate's checkout has uncommitted changes, a ⚠️ line says how many N+1 leaves out, and the report's
  releases line keeps it (#1813).
- Both tags are pushed, and each is released (`gh release create --verify-tag`) with its four files, N's byte for
  byte as published, so the updater, bootstrap and the plugin's marketplace read them as the system's own: since
  #944 each installs from a release's artifact. The clone stays in the scratch folder at N+1.

The state keeps both versions and the repository, so every `--resume` reads
them; with them, `--install` takes no `--from` or `--to`: bootstrap (`--to v<N>
--source <its repository>`, from N's artifact), the plugin's marketplace
(`claude plugin marketplace add <its repository>@v<N>`, GitHub at N's tag, so
its ref moves only with the update's pin), the teammate's committed registration
(the copy's `source`) and the updater all read the rehearsal's own releases.
On both channels four rungs follow the last, N to N+1 and back to N:

| rung | what it runs | ✅ when |
|---|---|---|
| update | via the plugin, from a pinned install (#838: the clone's `.claude/settings.json` pins `rational-delivery` at its repository's `v<N>`, no `autoUpdate`, else ❌ before anything moves); first the deployment's settings files are read by their digests, never a value (#958: the clone's `rational-trains.env` and `.claude/settings.json`, and the deployment's `dispatch-<name>.env` and `notify.env` under the `HOME` update.mjs keeps them on, yours via the plugin from an N of 0.7.36 or later (#1484), else the one it runs on; not the product file, which rides the PRs and stays as `main` has it after a rollback, #953's expand, then contract); then the copy's own `train/update.mjs --to v<N+1> --source <its repository> --yes`, which opens its PR, merges it and runs the machine step itself; the plugin follows through `lib/plugin-refresh.mjs` in that machine step (#950), never through the rung. Any line under its "What is left for you" is ❌, each listed in the report: a step left for a person is what the rung finds. The lines under "What your teammates do", steps on each teammate's own machine and never this one's, are listed too and never ❌ (#2073). A failed update also lists the lines its updater printed above the summary, the last 30 but the items that block nothing, each setting's value out, then the summary's FAILED step (#2073). Only the two lines an N from before #1032 leaves for what the session hook takes over since, the pull (`pull main into your checkout, …`) and, via the plugin, each person's refresh (`once main is pulled, each person's plugin to v<N+1>, …`), are listed and never ❌ (#1052): the rung makes the pull and reads the plugin itself, below. Then the clone moves to `origin/main` fast-forward, as the session hook moves it at the next session start (#1032) | update.mjs exit 0 with nothing left, the clone on `origin/main` with its copy on N+1 and the machine's ledger closed; via the plugin also the pin at `v<N+1>`, the plugin at N+1 in the profile, the plugin and the copy read equal, and a session listing each skill once; and the check with no ❌ |
| health | reads the verdict the update's health check (#948) kept, `health.json` in the deployment's state folder (via the plugin: your own `HOME` from an N of 0.7.36 or later, the profile's before it, #1484) | `health_passed` for N+1 and the dispatcher not paused; a failure is ❌ with its check, its push and the health check's hold, an unknown verdict or a missing one ❌ too |
| rollback | #958: the same command one release back, `train/update.mjs --to v<N> --source <its repository> --yes`, #953's rollback: its PR restores N's copy and the pin, and the newer updater's controller restores the settings records newer than N, activates N and moves a plugin with texts down; one of pointers stays at N+1, and the ✅ says so (#2867). Any line left for a person is ❌, as in the update, and the teammates' steps and a failed trial's lines are listed as there (#2073); then the clone follows `origin/main` again | as the update's, at N: nothing left, the copy, and via the plugin the pin and a plugin with texts, at N, the ledger closed, the check green; and each settings file the update rung read byte for byte as before the update, the values the rollback restored included (a file not so is ❌, named; while N predates #1064, a `.claude/settings.json` with the same parsed content in another key order is listed, #1092). Outside #950's window (an N before 0.7.26, or on another minor line than N+1's), the rollback names each teammate's plugin refresh under "What your teammates do", a step on their own machines: the rung lists it and says so in its ✅ once every check above passes, and a step left on this machine beside it is still ❌ (#2073) |
| remove | from the rehearsal's own N+1, which outlives the copy the uninstall's commit takes away: `train/uninstall.mjs --root` on the clone, on your `HOME` (via the plugin: on the profile's, then on yours, #828), until its machine side reads back as gone; via the plugin then on the teammate's clone, and in each profile `claude plugin uninstall … --scope project` and `claude plugin marketplace remove rational-delivery`, each only while there. Each stage is kept in the state once done, so `--resume` goes on from the one that failed | nothing of the system left: in the clones the copy, `rational-trains.copy`, the pin and its `.gitignore` line (#2832), the env example, the skills' folders and the two keys of `.claude/settings.json`; in both profiles the marketplace, the installation, the plugin's cache and data folders and the skill pointers; on the machine the crontab line, the timer or LaunchAgents, the watchdog's copies, telemetry and any state file, `health.json`, the pause and its lock among them, and in the profile's `HOME` the plugin refresh's locks. What the uninstall keeps on purpose (every database, `reports`, the session hook's log, the install's receipt once marked removed, the dispatcher's and watchdog's logs, and in the profile's `HOME` the plugin refresh's `plugin-refresh.log`) is listed apart in the report, each with its path, and anything else is a ❌ naming it |

**`--release-check`** (#957) is the system's own close-out's: from a
product's copy (`rational-trains.copy` beside it) it is refused, exit 2,
before it reads `gh` or makes the scratch folder, and a product's close-out
template carries its 2c as not needed (#1100). It runs create, install, update,
health, rollback (#958), remove and delete, on both channels, the moves to a pin
and back and a start on one ([below](#a-release-check-on-a-pin-2832)), and the bridge
walk (below), with no proof, canary or ride-check, the rungs that need your
ticks or a ride. Its first run makes the
rehearsal (the owner `gh`'s login without `--owner`; N+1 the candidate's
`VERSION` without `--target`; N the newest release of the source before it
without `--initial`) with one local repository per channel, a checkout's and
the plugin's, and a third checkout for the walk, and walks all three with
nothing run by hand (#1063, below). **A four-part candidate is rehearsed as
the next three-part release** (#2561): a release older than 0.8.7.1 reads three
parts, passes over a hotfix or a cart and gets its code as the next three-part
release (#2548), so where N, a release of the walk or the last of the line before
is one of those, a check of `0.8.7.1` without `--target` builds the candidate's
commit as `0.8.8`, and every rung updates to that number and rolls back from
it. N is still the newest release before the candidate's own version, the
same command again resumes the same check, and the output and the report say
in one line the candidate's own version, the number it was rehearsed under
and why. A given `--target` wins, and where every release it starts from
reads four parts the candidate keeps its own number.
**Both paths of the supported range**
(#1983, [Which releases an update reaches](updating.md#which-releases-an-update-reaches-1982)):
the two channels' update is the path from the release before; the last
release of the line before, read by `supportedRange` from the source's
releases (a listing that fails, or that fills its limit of 1,000 and may
leave the line before out, is ❌: never an empty list that walks no path),
is verified and released again as N is, and a fourth checkout
is installed at it, its rungs those of the checkout's channel, then update
(to N+1, `the last of the line before` in its line), health, remove and
delete, no rollback. Where the release before is that last release the
first path is the second too and no fourth repository is made; a target
that declares no range walks no second path. A path whose repository ends
❌ fails the check; after the rungs the check says each path in one line,
`<mark> the release before, v<N> → v<N+1>: …` and `<mark> the last of the
line before, v<x.y.z> → v<N+1>: …`, each repository with its update rung's
time, or the rung that stopped it (a path with no repository made yet
reads ⏳), and the report lists them under `The paths into v<N+1>`; an activation the walk waits for is an
exit 3 as in `--install`, and `--release-check`
again goes on. After each repository's removal its `delete` rung deletes it
from GitHub, and once all are gone the releases' repository goes last. One
`gh repo delete` refuses (a token without the `delete_repo` scope, or a
session not allowed to delete) is never a ❌ (#1095): its rung reads ➖ with
gh's own words, the releases' repository is kept as `owed`, never marked
deleted, and the check prints and reports the owner's lines (`gh auth refresh
-s delete_repo`, then one `gh repo delete` each) and exits 4 once every
other rung is ✅. **With `--train <N>` they are the train's manual step too**
(#2334): a run that is over (exit 4, or a ❌) and owes deletions adds one step
of train N through `train/manual-step.mjs`, of kind `access`, which waits for
the owner as any manual step does. Its title names every repository whole; the
journal keeps 200 characters of a title, so names that do not fit go into a
further step. The state keeps each step's id and names, so a resume adds none
twice. Without `--train`, or when the write fails, the check prints the
`manual-step.mjs --add` line to run instead, its exit is the same, and the
next run finds a step added that way by its title.
The next `--release-check` reads a repository as deleted by
its owner only when GitHub no longer finds it by name (`gh repo view`, #1247),
never from the owner's listing, which misses what a token cannot see. Via the plugin, the removal also clears
Claude Code's cache of it from both of the rehearsal's own profiles, which
`claude plugin uninstall` leaves. A
finished check in the scratch folder starts a fresh one, its report beside the
last; one whose `--create` stopped is refused until `--delete`.
**A check resumes only for the candidate it was made for** (#1247): its
state records the candidate's target version and head commit, and a
`--release-check` for another one (the next release PR's head) never
resumes it. One still under way refuses with `--delete` or another
`--scratch`. One that owes only deletions never holds the next train's check
(#2334): each owed repository is deleted or read gone, and a fresh rehearsal
starts under names of its own. What still stands is said (`⏳ left from the
earlier check, still for the owner to delete: …`) and handed on in the new
state, each repository with its own owner: the owner's lines, the report, the
manual step and the next check carry it until GitHub no longer finds it by
name, and the new check exits 4 until then. A check state with no releases
recorded (a `--delete` dropped them) is settled the same way. **A check goes on
under its own owner alone**: `--release-check` with another `--owner` starts
afresh as for another candidate, and `--delete` or `--install` with another is
refused, so no deletion reaches a repository of the same name elsewhere.
**A candidate that moved in its notes alone goes on** (#1422): where the
new head differs from the check's commit only in `CHANGELOG.md` and
`changelog.d/` (a second `train-release.mjs` run for a car merged after the
release commit), an unfinished check goes on in the same scratch folder, its
state moved to the new head and its report naming the commit its N+1 was
built from. Any other change, or another target, is said in one line before
the check is settled as above: `rehearsal: the release check in <scratch>
cannot go on for this candidate: …`, with the files beyond the notes (five
at most) or both versions. A finished check starts a fresh one, as before.

**A release check runs each repository on a machine of its own** (#1063;
`train/setup/rehearsal-machine.mjs`), its
isolated profile `<repository>.profiles/profile/` taken whole, on every
channel and every rung: setup, the checks, the bridge's activation, the
update, the rollback and the removal. A private `HOME` alone would not do:
`crontab`, systemd's user manager and launchd are one per account, not per
`HOME`. So:

- **Its service managers are stand-ins**, written before each rung into its
  `~/.local/bin`, first on the PATH of every tool it runs (and on
  `dispatch.sh`'s own, which puts `$HOME/.local/bin` first), with
  `DISPATCH_CRONTAB` naming its `crontab`. `crontab` keeps a crontab file in
  its `HOME`; `systemctl --user` links an enabled timer under
  `~/.config/systemd/user/timers.target.wants/` as systemd does and removes
  it on `disable`; `launchctl` records a bootstrapped LaunchAgent and boots it
  out. They record and run nothing: no line of that crontab, no timer and no
  LaunchAgent ever starts, and a verb they do not know is an error, never a
  silent yes. **These are the simulated service checks**: the check's
  crontab line, the watchdog's timer and the LaunchAgents read back what the
  stand-ins recorded, and `dispatch.sh --status` reads that crontab.
- **The commands its scheduled jobs find** (`tmux`, `git`, `gh`, `node`,
  `claude`, `curl`) are linked into the same folder from where yours are, as
  the check looks for them on the jobs' PATH.
- **The machine rung does the person's part there**: the checkout and the
  conductors' folder trusted in its one Claude account as the "trust this
  folder?" dialog records it (where the trains read it), then each command the
  wizard leaves for a terminal, which must be the clone's own tool
  (`dispatch.sh --install`, `machine.mjs --watchdog`): one that is not is ❌
  and none of them runs. Then the read-back, as above.
- **Claude is never signed in there** (#871 F1): the wizard's sign-in lines and
  the check's "the Claude login" item are that machine's, listed in the report,
  never a wait or a ❌; nothing the check runs needs the sign-in (the plugin's
  commands and a session's start do without, and the health check passes the
  gate's WAIT). The plugin channel's sign-in wait stays `--install`'s.
- **The removal takes it all back**: the uninstall on that machine's `HOME`
  alone (no tick of yours wrote anything), its crontab line, timer and
  LaunchAgents read gone through the stand-ins, and the trust the rung gave
  taken back, which the uninstall keeps by design (#759).
- **Yours are read, never written**: the owner's window spans every
  repository of a release check and reads your crontab's text, your user units,
  timer links and LaunchAgents by digest besides the Claude files; a change
  during the run fails it. gh, git and gcloud read their config where it is,
  as before.
- **Nothing of yours moves it** (#1082): every name `lib/settings.mjs` lists
  as a stand-in that moves a place or a program (`DISPATCH_STATE_DIR`,
  `DISPATCH_WORKTREE`, `DISPATCH_CHECKOUT`, `DISPATCH_LOG`, `RT_PRODUCT_ROOT`
  and the rest) is dropped from its environment, so the wizard holds and takes
  back that machine's settings, never your dispatcher's; so is your
  `RT_DEPLOYMENT`, so each repository's wizard writes and reads back its own
  name, never the conductor's (#1813); a test's own isolation (`RT_TEST_*`,
  `*_OFF`) is kept.
- **A check from before #1063 is never resumed** (#1082): a check's state
  records `machine: 1063` when it is made, and one without it, whose rungs ran
  on your own machine, is refused with the `--delete` command that removes it
  there.

**The bridge walk** (#958, row 9 of Discussion #921: the pre-bridge release, then
the bridge, then the candidate, with an activation failure): `--walk
v<pre-bridge>,v<bridge>`, by default `v0.7.23,v0.7.24` (the first release with an
artifact, then the bridge whose controller, #933, activates a release only once
its candidate checkout's check and smoke pass). Both are the system's own
releases, verified, downloaded and released again in the releases' repository as
N is, the bridge the later, both below N+1; a `--walk` out of that order, or
with any mode but `--release-check`, is refused. The third repository is a
checkout whose bootstrap installs the pre-bridge from its artifact (`--to
v<pre-bridge>`), its wizard answered no to the session hook (#1092: the
pre-bridge's own hook, on its own machine, reads older than the bridge, and
its trial, from before #936, takes that as newly ❌); after its check and
telemetry, in place of the update, health and rollback, three rungs walk it:

| rung | what it runs | ✅ when |
|---|---|---|
| bridge | the clone's own (the pre-bridge's) `train/update.mjs --to v<bridge> --source <its repository> --yes`, then the clone follows `origin/main` | exit 0, the dispatcher's worktree runs the bridge, the check with no ❌. The two lines an updater from before #1032 leaves for the session hook (`pull main into your checkout, …`, which the rung makes, and `once main is pulled, each person's plugin to v…`, #1052) are listed in the report, never ❌; any other line left for a person is ❌, the candidate's own machine step's among them |
| inject | a candidate whose smoke fails: one commit on `main` appending a `throw` to the copy's `cloud-reviewer/car-report.mjs`, which only the smoke imports (#933's `validate`), pushed once and kept in the state with the commit the dispatcher's worktree ran; then the installed bridge's own `train/activate.mjs --check`, from its worktree, as a tick runs it (a tick or an activation that holds the lock is ⏳, and `--release-check` again goes on without a second commit); then the bridge's `train/dispatch.mjs --dry-run` from the same worktree; then the commit reverted on `main` | the activation's JSON line reads `failed` at `smoke`, the dispatcher's worktree is still at the commit the injection found, and the dry tick exits 0: the old installation keeps running and ticking. An activation that switched to the candidate is ❌, and stays ❌ on a resume |
| candidate | the bridge's `train/update.mjs --to v<N+1> --source <its repository> --yes`, as the bridge rung | as the bridge rung's, at N+1 |

Then its removal and its deletion, as the other two's.

The session needs no login: an unsigned `claude -p` prints its start before it
stops at the API. A marketplace registered from GitHub (the wizard writes
`{ source: "github" }`) is cloned by Claude Code with git, so the teammate's
profile reads your git config where it is (`GIT_CONFIG_GLOBAL`): a teammate
without a credential helper for GitHub fails there "Failed to clone" (F3). On
the folder's trust alone the plugin is enabled and never installed, signed in
or not (2026-11-09, Claude Code 2.1.319 and 2.1.321), which is why the rung runs
the teammate's install command: a ❌ there is the finding to read before
anyone gets access.
The ticks of a rehearsal deployment run as your own account (above): the ⚠️
line between runs names any write they make in your Claude files.

**The report**, `rehearsal-<date>.md` in the scratch folder (a later rehearsal
of the same day writes `rehearsal-<date>-2.md`, and so on, #734), is written again
by every run but `--delete`, which leaves it as the install left it (#366): the releases' line (N, N+1, the bridge walk's two, and when their
repository was deleted), a release check's two paths with their marks and times (#1983), each repository's rungs with their mark, time (UTC) and line, under its channel (the walk's marked `the bridge walk`), the
commands for your terminal while the machine waits, the proof's ladder,
ride-check's lines and what the update, the rollback or a walk's updater left for a person. It holds no value of any setting (the owner reads
`<owner>`, one an earlier check left repositories under `<earlier owner 1>`, the
project `<project>`). Attach it to #208.

**`--delete`** lists the owner's repositories with the rehearsal's name
(`rt-rehearsal-<date>-<n>`, nothing else) and first prints, for your terminal,
each one's machine removal, one line per clone (#603):
`node <system>/train/uninstall.mjs --root <clone>`, which takes out its
dispatcher, watchdog (the timer, or a Mac's LaunchAgents), copies, worktrees,
telemetry and folders, so no dispatcher of a deleted repository keeps
ticking. Then it deletes only the names you type
back; a name typed that is not the rehearsal's is left alone. The read-back
names what of each is still on the machine (its crontab line, its timer or
LaunchAgents, its copies), exit 1. A repository the state holds and GitHub no
longer lists drops from the state, the releases' repository too, so a
`--release-check` after it starts afresh (#1095). The scratch folder is yours to remove.

Its `main()` only parses the arguments and hands each step to a function of
its own (#1233): the arguments and every refusal they meet before anything is
made are `train/setup/rehearsal-args.mjs`; the state it works on, the install
of every repository and each mode's run stay in `rehearsal.mjs`.
`cloud-reviewer/test/setup-rehearsal-main.test.mjs` runs `--file-canary --out`
through `main()`.

Its tests are the four `cloud-reviewer/test/setup-rehearsal-<path>.test.mjs`
files (#1665: `checkout`, `plugin`, `teammate` and `profile`, each test laying
its own world) and, for N and
N+1, the update, the rollback, the bridge walk and `--release-check`, the seven
`setup-rehearsal-release-<rung>.test.mjs` files (#1664: `update`, `bridge`,
`settings-remove`, `machine`, `owed`, `fresh` and `range`, #1983, so `node --test` runs them side
by side; their shared read-only helpers are `rehearsal-release-helpers.mjs`; what a
check leaves to its owner is also in the `rehearsal-*-2334.test.mjs` files), on
one world of stand-ins (`ci/test/fixtures/rehearsal-world.mjs`): a stand-in `gh`
over local bare repositories and their releases, N a real artifact built from a
local tag, `--release-check` run from a copy built and unpacked where the
factory's checkout is not, the real bootstrap from a local tag or N's artifact, stand-in
`crontab`, `systemctl` and `launchctl` for the owner's machine, each call logged, so a
release check is seen to only read your crontab and to leave your `HOME` byte for
byte (#1063), the release check's own stand-ins driven by the real `machine.mjs`,
`launchd.mjs` and crontab reader, stand-ins of the clone's own tools, and the canary's
filing on the real template; for the plugin path a stand-in `claude` that runs
only in a scratch profile (its marketplace, install, update, uninstall, listing
and session start; an install or update takes the plugin at the `ref` the
clone's settings pin, from the releases' tag, never the newest checkout; an
install finds only a marketplace added to its profile, never one its settings
declare, and rewrites them in Claude Code's order, `enabledPlugins` then
`extraKnownMarketplaces` last; a session loads the plugin only where it is
installed, #871, #1064), and
for the update and removal stand-ins of `release-artifact.mjs`, `update.mjs`
(which moves the copy and the pin, merges, moves the dispatcher's worktree, a
real git worktree of the clone, refreshes the plugin through the
stand-in `claude` and keeps a health verdict, and leaves the clone behind
`origin/main` as the real one does), `activate.mjs --check` (which refuses a
`main` that holds the injected failure at the smoke), `dispatch.mjs --dry-run`
and `uninstall.mjs` (which removes
the disposable state by the real list) beside the real versions' reading.

**The integration mode** (#1191) stands in nothing of the system: the same
world's `integration(w, <repository>)` runs the installed candidate's own
scripts as subprocesses (the plugin's bootstrap and hook, the copy's wizard
and steps, the deployment check, `dispatch.sh --install`, `machine.mjs
--watchdog`, `signal.mjs`, `snapshot.mjs`, `train-watch` and the uninstall)
on the release check's machine of its own (#1063), with stand-ins of the
external commands alone: `gh` (pull requests and their merge, labels,
milestones, issues and an issue's GraphQL read), `claude` (a local-scope
install too), `gcloud` and `bq` (every read answers not found, every call
logged with its account), `tmux` (no server) and `ssh` to the local bare
repositories, so the origin still reads as GitHub's.
`cloud-reviewer/test/colleague-polish-1191.test.mjs` walks the Colleague
Polish train's colleague path on it, one step per car, the release check
(#1095) beside it in a thread of its own. Two things it leaves out: the
make-up check, which the stand-in GitHub cannot answer (the proof train's go
is `signal.mjs --set-state <train> ready --force`), and the kick the proof
offers, whose tick runs in cron's environment, outside the stand-ins.

### A release check on a pin (#2832)

`train/setup/rehearsal-pin.mjs` takes the check's two repositories between N and
N+1 to a [pin](binary-install.md#the-pin-replaces-the-committed-copy-step-3-2444) and back, so that
no release's own move is walked first on a real product. What each does follows from the two
versions and `PINNED_START_SINCE` (0.8.13, `lib/pin.mjs`), the first release that starts a product on a pin:

| N → N+1 | the checkout's repository | the plugin's |
|---|---|---|
| N+1 older than 0.8.13 | a committed copy, the rungs above alone | the same |
| N+1 from 0.8.13 on, N before it | a copy: `update`, `health`, `pin`, `unpin`, `rollback`, `remove`, `start` | the same, with no `start` |
| both from 0.8.13 on | installed on a pin: `update`, `health`, `rollback`, `remove`, all on it, then `start` | installed with `--copy`: as in the row above |

The bridge walk's repository, the line before's and every `--install` stay on a copy, with no rung of
these. The report says in one line per repository which of the two it ran on.

- **Releases laid first.** Before a rung that needs one, the release is put under `versions/` of the
  repository's own `HOME` (its profile's, or the teammate's), from the artifact of the rehearsal's own
  system once that checks (`fetchRelease`), with its `manifest.json`, the launcher in `~/.local/bin` and this
  Node as the release's. It is whole or not there. A `HOME` outside the scratch folder, yours among them, is refused.
- **A pull lays too.** Where a clone holds a pin, each pull is followed by `rt lay --no-fetch`; a lay that
  fails is the rung's ❌ in its own words.
- **A teammate's clone of a pinned product** has no `rational-trains/`. The plugin's repository starts on a copy,
  so its `pin` rung runs the teammate rung again: a fresh clone lays its release, then shows what it shows on a copy.

| rung | what it runs | ✅ when |
|---|---|---|
| pin | `rt upgrade --pin --deployment <name> --yes` with `RT_VERSION` naming N+1, so GitHub is not asked for the newest release. Where the command waits for the owner's merge of its pull request, the rung merges it on GitHub as a person does, then runs the same command again. No choice of the owner's (`RT_AUTOPILOT`) is made for that | it ends on a pin; git tracks no file under `rational-trains/` (one that it does is named), the tree is clean, `ci/copy-integrity.mjs --check` passes, and the dispatcher's worktree holds the pin; via the plugin the teammate rung passes again, on a fresh clone of the pinned product |
| unpin | `rt upgrade --unpin`, the same way | no pin and no ignore line is left, the tree is clean, and the committed copy is file for file the one the release holds |
| start | after `remove`: the removal's commit merged into `main`, so the product holds no system; then `rt setup` at N+1 as a stranger runs it, its commit merged and pulled; `dispatch.sh --install` and one `rt tick`; then the `remove` rung again. Each stage is kept in the state once done | the setup's commit holds the pin and no file of the system (one it does is named), the release is laid whole, the tick exits 0 and read the product as idle, and the second removal leaves nothing |

## macOS, for the testers

The same rehearsal on a Mac, [Rational Trains on a Mac](macos.md) beside it:

- **The machine**: Homebrew's `tmux`, `gh` and `node` (Node 24), git from the
  Command Line Tools, Claude Code signed in, its login a Keychain item (#192),
  which the machine step reads as present, never its value.
- **The scratch folder** outside `~/Documents`, `~/Desktop`, `~/Downloads` and
  iCloud (`--scratch ~/code/rt-rehearsal`): a LaunchAgent cannot read them.
- **The machine rung's commands** are the same two, `dispatch.sh --install` and
  `machine.mjs --watchdog`, which write LaunchAgents on a Mac (#191) in place of
  the crontab line and the systemd timer; the read-back is the same check.
- **`--delete`** prints the same `node <system>/train/uninstall.mjs --root
  <clone>`, which on a Mac boots out the LaunchAgents (#603).
- **What to send back**, as a comment on #208: the report and the check's lines
  (`node rational-trains/train/deployment.mjs --check` in each clone), and your
  macOS version. Never `rational-trains.env`, a `dispatch*.env`, `notify.env`,
  a token or a key.
