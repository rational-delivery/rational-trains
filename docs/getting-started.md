# Getting started: install, and a first train

This page walks you from nothing to your first train: what Rational Trains
needs, the install, the setup wizard step by step, and the proof train that
ends the install. The [README](../README.md) says the same in brief.

## 1. What it needs from you first

| what | check it with |
|---|---|
| a Linux or macOS machine (on Windows, WSL) | |
| Node.js 24 or newer, which the install line brings with it | `node --version` |
| git, with your name and email set | `git config user.name`, `git config user.email` |
| tmux | `tmux -V` |
| Claude Code, signed in with your Claude subscription (or an Anthropic API key where you have none) | `claude auth status` |
| the GitHub CLI, `gh`, signed in, and your product's repository on GitHub | `gh auth status` |
| git signed in to GitHub through `gh` | `gh auth setup-git` sets it once |
| for the cloud mode only: the Google Cloud CLI, `gcloud`, and a project with billing on | `gcloud --version` |

**Cloud or local.** In the cloud mode the trains keep their records (the
journal) in Google BigQuery and run the tests in Google Cloud Build, in your
own project. In the local mode the journal is a SQLite file on your machine
and the tests run there: no Google Cloud at all. The wizard asks which only
where `gcloud` on your machine is set to a project; otherwise it is local.

Your trains can have [an account of their own on GitHub](github-app.md) instead
of your login: the setup offers it.

Nothing has to be perfect before you start: the wizard's first step checks
each of these, and a doctor reads the machine before any question, each
problem with the command that fixes it.

## 2. Install

In a terminal, one line, with no administrator rights:

```sh
curl -fsSL https://github.com/rational-delivery/rational-trains/releases/latest/download/install.sh | sh
```

To read the script first, run `curl -fsSLO https://github.com/rational-delivery/rational-trains/releases/latest/download/install.sh`, read `install.sh`, then run `sh install.sh`.
It lays everything under `~/.local`, the Node it runs on included. Where it
prints a line for your shell's profile, add that line and open a new terminal.
Then, in your product's folder:

```sh
rt setup
```

It shows what it adds to your repository and commits it on a branch of its
own; `rt setup --dry-run` shows it and writes nothing. The name every train of
your product will carry comes from your repository's; `--label <name>` chooses
another, once. It then prints what is next, one command at a time: the push,
the pull request, and, once you have merged it, the way back to `main`. Then
open Claude Code in the folder and say *"install Rational Trains here"*, or run
`rt setup` again, which starts the wizard in the terminal, and go on at
part 4, Answer the wizard.

### The second way: the plugin

This way starts in Claude Code, which shows you the line that installs `rt` and
runs it on your yes. Open Claude Code at your
product repository's root and type these two lines in its prompt, not in a
shell:

```text
/plugin marketplace add rational-delivery/rational-trains
/plugin install rational-trains@rational-delivery
```

When the install asks for a scope, choose **project scope** (the dialog offers
user scope first): the plugin's entry goes into your repository's
`.claude/settings.json`, so your whole team gets it from the repository. If you
work alone, user scope serves every product you open; the setup asks which one
you want, and project is its default. Local scope is not supported, and the
setup stops on it with the commands that repair it.

From a shell at the same root, the same two steps are
`claude plugin marketplace add rational-delivery/rational-trains`, then
`claude plugin install rational-trains@rational-delivery --scope project`.

**Make the session see the plugin before the setup.** After `/plugin install`,
read the last line of its summary: "Plugin is now active." means you can go
on; "Run /reload-plugins to apply." means type `/reload-plugins` first. Claude
Desktop asks no scope, installs for your user and needs no reload; the setup
then asks who gets the plugin. After `claude plugin install` from a shell, a session
already open does not see the plugin: type `/reload-plugins` there, or better
open a new session, which also starts the plugin's MCP server `trains`.

## 3. Start the setup from the plugin

Say *"install Rational Trains here"* in Claude Code, or run
`/rational-trains:rt-setup`. Your agent talks you through it in your language;
the wizard does the work.

**The first commit.** The plugin brings the skills, not the system they run on.
So the setup first shows the line that installs the release on your machine and
runs it on your yes. Then it adds a few files to your repository, one of them
naming that release, in one commit on a branch of its own, nothing pushed. It shows you what it would add before it writes, and asks
the one name it keeps for good, the label every train of your product will
carry. Then it offers the push, the pull request and its merge. Once that is
merged, the setup goes on from `main`.

**Every command that is left for you comes two ways.** Your agent asks once:
it runs the command here, on your yes, Claude Code asking you before each one;
or it hands you the command as one line to run yourself. Some steps stay yours
whatever you choose, and the setup says why each time: a sign-in (`gh`,
`gcloud`, `claude`, in your browser), a key (a line you write into
`rational-trains.env` yourself: a key never passes through the setup), money
and access in Google Cloud, Claude Code's own "trust this folder?", and the go
of each train.

## 4. Answer the wizard

The wizard reads your product first, then offers two tracks:

- **The quick start**: only the questions that matter, a safe default kept
  for every other one. Your agent says first what it keeps, and you can answer
  any of those too. Recommended for a first install.
- **The full setup**: every question.

It asks one thing at a time, says where you are ("the second of four: two
more, then the dry run"), and takes no answer for you: every question asked is
yours, an "ok" included. Then **the dry run**: every file it would change and
every command it would offer, in plain words, the full output on request.
Nothing is written before your yes.

Its steps, in order:

1. **This machine**: the tools the trains need (Node, git, the GitHub CLI,
   Claude Code, tmux, and the Google Cloud CLI for the cloud mode), the
   machine's service manager, and how much work it can take at once, from its
   cores and memory.
2. **Your AI keys**: which models the trains can use, each key found or
   missing (a key is never shown), and one test request each, on your yes.
   Claude Sonnet reviews every change; other reviewers join where your keys
   allow them.
3. **Claude**: whether your Claude subscription runs the trains, or an
   Anthropic API key, billed per token, where you have no subscription.
4. **This installation**: its name and repository, the name your trains go
   by, where the trains keep their records and run their tests (cloud or
   local, asked where `gcloud` is set to a project), a GitHub Projects board to
   show your trains on (or none), a to-do list (or none), and the reviewers
   your keys allow.
5. **The trains' own account on GitHub, a GitHub App (optional)**: with one,
   the trains write under a name of their own and use a limit of their own.
   Skip it and they use your login. [The GitHub App](github-app.md) says what it
   may do, who can make one and how to undo it.
6. **Your product**: how it is versioned, tested, installed and released,
   written to `rational-trains.product.conf`, your product's own file of
   settings.
7. **The plugin**: the plugin registered in your repository, so your team
   gets the trains' skills. Each teammate then runs two commands of their own,
   once, in their checkout; the setup's last list prints them.
8. **Google Cloud (cloud only)**: the project, billing, its services, where
   the records and test reports are kept, and the accounts the trains and the
   tests run as, with their roles. What only you may do there (billing, a
   project, an identity, a key, a role) comes as one script for you to run.
9. **This machine's install**: the system's files on `main`, the schedule
   that starts your trains and the watchdog that guards it, notices to your
   phone if you want them, and, last, Claude Code's trust of the folders the
   trains work in.
10. **Telemetry**: anonymous run data, sent only on your yes; off otherwise.
11. **The check**: the doctor reads this machine, then the deployment check
    reads every item of the installation, each one ✅ or ➖. While something is
    left, the setup ends with **Next steps**: what is left, whose it is, and
    its one command.
12. **The proof**: one small real change in your repository, built, tested,
    reviewed and merged by the trains (below).

**The manual path.** Whoever wants every step in their own hands runs the
wizard on a terminal, from the product's root: `rt setup`, or without the
installed release `node rational-trains/train/setup/wizard.mjs`, asks each
question itself, and `--quick` asks only the ones that matter. Both paths run the same steps.

## 5. The first train: the proof

Once the check is green, the wizard offers the proof: one small car, a page
`docs/rational-trains.md` that describes your installation, and the train that
carries it, filed as issues in your repository with every go box unticked.

1. **Read the train's issue.** It says what the train will do and which
   steps stay yours.
2. **Give the go**: tick its boxes on GitHub. That is yours alone, never the
   agent's. Ticking **Authority** hands every merge of that train, and its
   release, to its conductor, the Claude Code session that runs it, so no merge
   waits for another yes; leave it unticked to lead the train and merge by
   hand.
3. **Start it now, or later.** Every train starts the same way: the schedule
   looks for a go three times an hour. The setup offers to start it now; or
   leave it, and the schedule picks it up.
4. **Watch it.** `tw` in a terminal shows every train; `/rational-trains:factory`
   opens the Factory Center, the same trains in your browser, with what waits
   for you. Each run of the proof step shows the ladder: the build, the tests,
   the review, the report, the merge, each ✅ or ⏳.

The installation is finished when the proof train has arrived, and only the
proof step says so.

## 6. From here

- **Form a train**: file an issue, then say *"form a train from issue #N"*.
  You read the plan and give the go, as for the proof.
- **Polish by hand**: work in a local session; once the result is what you
  want, say *"train-polish"*, and it files the findings, pushes the branch and
  asks which train carries it.
- **The code analysers**: `node rational-trains/train/analysers.mjs` prints
  their install commands. Without them the trains skip those checks.
- **Ask in chat**: in a new Claude Code session in your repository, ask
  *"what is train N doing?"*.
- **Update**: `node rational-trains/train/update.mjs --check` shows what an
  update would do and changes nothing; [Updating](designs/updating.md) says
  the rest. **Remove**: [Removing or reinstalling](designs/removing.md).

The words the trains use, each with one meaning, are in
[the glossary](glossary.md); every other page is in
[the documentation's index](README.md).
