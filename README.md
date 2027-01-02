# Rational Trains

**Build your own application with Claude, and ship it safely, without a team
of programmers.**

## What it is

Rational Trains is a way of working around
[Claude Code](https://claude.com/claude-code), not an app: rules, scripts and
records that take a change from an issue to production. Claude writes the
code, other AI models review it, tests run in the cloud or on your machine,
and a journal records every step.

Work goes by **trains**. A train is one release; each **car** of it is one
piece of work, one issue with its branch and its pull request, reviewed,
tested and merged into the train's branch, then released once into `main`.
You give each train its go, and the trains do the rest.

## Who it is for

Someone technically literate who is not a programmer, and who has Claude: you
can follow a `gcloud` command and link a GitHub repository, but you are not
expected to read a SQL view or reason about git internals. You stay in charge
of the few decisions a machine should never take: what to build, what ships,
what money is spent.

## What it needs

- **A Linux or macOS machine** (on Windows, WSL), with **git**
  (your name and email set), **tmux** and **Node.js 24 or newer**, which the
  install line below brings with it.
- **Claude Code**, signed in with your Claude subscription, or an Anthropic API
  key where you have none.
- **The GitHub CLI, `gh`**, signed in (`gh auth setup-git` then lets git use
  that sign-in), and your product's repository on GitHub.
- **Google Cloud only for the cloud mode** (the records in BigQuery and the
  tests in Cloud Build): the `gcloud` CLI and a project with billing on. The
  local mode keeps the records in a file on your machine and runs the tests
  there, and needs neither.

The wizard's first step checks each of these and says how to install what is
missing.

## Install

**One line installs it on your machine**, in a terminal, with no administrator
rights:

```sh
curl -fsSL https://github.com/rational-delivery/rational-trains/releases/latest/download/install.sh | sh
```

To read the script first, run `curl -fsSLO https://github.com/rational-delivery/rational-trains/releases/latest/download/install.sh`, read `install.sh`, then run `sh install.sh`.
Where it prints a line for your shell's profile, add that line and open a new
terminal. Then, in your product's folder:

```sh
rt setup
```

It puts the system's copy into your repository on a branch of its own, pushes
nothing, and prints the commands of its pull request and the way back to
`main`. Once that is merged and pulled, open Claude Code in the folder and say
*"install Rational Trains here"*, or run `rt setup` again to answer the wizard
in the terminal. Go on at step 4 below.

**The second way is the plugin**, all of it from Claude Code:

1. **Open Claude Code at your product repository's root.**
2. **Add the plugin**: type these two lines in Claude Code's prompt, not in a
   shell, and choose **project scope** when the install asks (the dialog offers
   user scope first):

   ```text
   /plugin marketplace add rational-delivery/rational-trains
   /plugin install rational-trains@rational-delivery
   ```

   Then read the last line of the install's summary: "Plugin is now active."
   means you can go on; "Run /reload-plugins to apply." means type
   `/reload-plugins` first. Claude Desktop may install at user scope with no
   dialog and need no reload; the setup then pins your project.

3. **Start the setup**: say *"install Rational Trains here"*, or run
   `/rational-trains:rt-setup`. It first puts the system's copy into your
   repository on a branch of its own and offers its pull request; once that is
   merged, the setup goes on.
4. **Answer the wizard.** It asks one thing at a time and says how many are
   left. Choose the **quick start** (only the questions that matter, a safe
   default kept for every other one, each shown to you) or the **full setup**
   (every question); the quick start is the one for a first install. Before it
   writes anything it shows a dry run of what would change, and it writes only
   on your yes. A key never passes through it: you write it into a file
   yourself. Its steps, in order:
   1. **This machine**: the tools the trains need, the machine's service
      manager, and how much work it can take at once.
   2. **Your AI keys**: which models the trains can use, found or missing (a
      key is never shown), and one test request each on your yes.
   3. **Claude**: whether your subscription runs it, or an API key where you
      have none.
   4. **This installation**: its name and repository, the name your trains go
      by, where the trains keep their records and run their tests (on this
      machine, or in Google Cloud where `gcloud` is set to a project), a board
      for your trains, a to-do list, and the reviewers your keys allow.
   5. **The trains' own account on GitHub, a GitHub App (optional)**: a name
      and a limit of their own; skip it and they use your login
      ([the page](docs/github-app.md)).
   6. **Your product**: how it is versioned, tested, installed and released.
   7. **The plugin**: the plugin registered in your repository, so your team
      gets the trains' skills, each teammate with two commands of their own.
   8. **Google Cloud (cloud only)**: the project, billing, its services, where
      the records and test reports are kept, and the accounts the trains and
      the tests run as.
   9. **This machine's install**: the system's files on `main`, the schedule
      that starts your trains and the watchdog that guards it, notices to your
      phone if you want them, and Claude Code's trust of the folders.
   10. **Telemetry**: anonymous run data, sent only on your yes.
   11. **The check**: the doctor reads this machine, then the deployment check
       reads every item of the installation.
   12. **The proof**: one small real change in your repository, built, tested,
       reviewed and merged by the trains.
5. **Run your first train, the proof.** Once the check is green, the wizard
   files one small car (a page that describes your installation) and its
   train, as issues in your repository, every go box unticked. **The go is
   yours**: read the train's issue and tick its boxes on GitHub. Ticking
   **Authority** hands every merge of that train, and its release, to its
   conductor, the Claude Code session that runs it; leave it unticked to merge
   by hand. Then start it now, or let the
   schedule pick it up: it looks for a go three times an hour. Watch it with
   `tw` in a terminal, or `/rational-trains:factory`, the Factory Center in
   your browser. The installation is finished when the proof train has
   arrived.

[Getting started](docs/getting-started.md) says the same at more length, with
what stays yours at each step and the manual path, the wizard on a terminal.

## Read more

The [documentation](docs/README.md) is ordered by who reads it: **Use** (you
run trains for your product), **Run** (you keep an installation going and
update it) and **Build** (you work on the system itself). Each word the trains
use has one meaning, in [the glossary](docs/glossary.md). What changed in each
release is in the [changelog](CHANGELOG.md), and where it may go next, as
sketches without dates or promises, in the [roadmap](ROADMAP.md).

## Licence

Rational Trains is published under the
**[Functional Source License 1.1, with Apache 2.0 as its future licence](LICENSE)**
(FSL-1.1-ALv2). Its Permitted Purpose is "any purpose other than a Competing
Use", and it specifically includes "your internal use and access": a
business's internal use is permitted, with no agreement. So are
non-commercial education, non-commercial research, and professional services
you provide to a licensee. A Competing Use, "making the Software available to
others in a commercial product or service" that substitutes for the Software,
substitutes for any other product or service the Licensor offers using the
Software that exists as of the date the Software is made available, or offers
the same or substantially similar functionality as the Software, is not
permitted; a
commercial agreement for one may be offered by the Licensor. The
[licence](LICENSE) is the full text. Each version becomes Apache-2.0 two years
after its release.
More at [rational.delivery](https://rational.delivery).

A vulnerability is reported privately, never in a public issue: the
[security policy](.github/SECURITY.md) says how.
