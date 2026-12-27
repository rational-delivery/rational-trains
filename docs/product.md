# Product: Rational Trains

Approved by the owner on 2026-11-26 (#1578, #1734; train #1591's manual
tail): what exists, where it is going, and who it is for. No task lists here:
the mid-term goals live in the to-do list (its **Mid-term goals** section in
the template; this deployment's list keeps them under **Куда мы идём и
зачем**), the short-term items beside them, so the two never drift apart. Every to-do item
and every car is checked against this page and
the principles, `docs/principles.md`; a conflict is one question to the owner.

## What exists

- **A way of working around Claude Code**, not an app: rules
  (`instructions/`), scripts and records that take a
  change from an issue to production. Claude writes the code, other models
  review it, tests run in the cloud or on the machine, and a journal records
  every step.
- **Trains**: a release is a train of [cars](glossary.md#car), each car one
  piece of work, one issue with its branch and its pull requests (usually
  one), reviewed by the ladder, merged by the release queue into the train's
  branch, and released once into `main`. A hotfix is a car released alone, a
  direct `0.5.N.y` release on no [vehicle](glossary.md#vehicle).
- **The station and the dispatcher**: the conductor sessions that run trains,
  the gate, the heartbeat and the watchdog, the inbox of results.
- **The journal**: BigQuery in Google Cloud, or SQLite on the machine, with
  the quality figures, the costs and the car reports read from it.
- **The Factory Center**: a local page with the trains, their cars, what
  waits for a person, the to-do list and the quality figures.
- **Setup and the update**: the wizard (`rt-setup`) installs the system into
  a product's repository as a [copy](glossary.md#system), and the update moves it
  to a newer release. Every tool also runs from a [pin](glossary.md#pin), which
  no product has yet.
- **Three deployments** on one machine: this repository, the system's own;
  the first product, which the system built and runs; and Rational
  Delivery, the system's site.

## Where it is going

- **Any product, any stack.** The system leaves the first product's facts
  behind: every product fact is a setting of the product's own file, and a
  second deployment runs beside the first on one machine.
- **One command to install and update.** The system installs on the machine
  from its release, with no administrator rights, on Linux and macOS; the
  product's repository holds only its [pin](glossary.md#pin), and the update is
  one button or one command for every deployment of the machine
  ([Install and update from the release](designs/binary-install.md), #2441).
- **Any executor.** A Claude Code plugin today, with Codex as a car's developer
  where a train names it; more Codex roles and local models later, each behind
  the same contract, installed from the release and called through one
  launcher, `rt`.
- **Any forge and tracker.** GitHub today; Gitea, its CI and other trackers
  later, each behind an adapter.
- **State in a database, not in prose.** What a train, a car or a step is
  doing moves from issue comments into SQLite (the journal), which the tools
  read and the pages show.
- **A factory a non-programmer can run** from a graphical interface: the
  Factory Center grows from a window onto the trains into the place where the
  owner decides and the factory acts.

## Who it is for

Someone technically literate who is not a programmer, and who has Claude:
they can follow a `gcloud` command and link a GitHub repository, but are not
expected to read a SQL view or reason about git internals. They stay in charge
of the few decisions a machine should never take: what to build, what ships,
what money is spent.
