# Glossary: the words of Rational Trains

One meaning per word (#1573). Each term below is defined here and nowhere
else: another page links to its entry (`docs/glossary.md#<term>`) instead of
defining it again, as each rule has one home in the
[rules inventory](../instructions/INVENTORY.md). An **Avoid** line names the
nearby word that is easy to confuse with the term. A word a page uses in its
ordinary sense needs no entry.

`ci/test/glossary.test.mjs` holds the page: every term once, every **Avoid**
line naming a word, and every word of the README's list a link to its entry
here.

## Terms

### train

A batch of cars released together as one version: one control issue (what
to build, in what order, what Claude may do alone and what waits for the
owner), one branch `train/<Version>`, one conductor, and its close-out. Its
`**Kind:**` line says which: `standard` (🚅), `cart` (🛒) or `ambulance`
(🚑💉). More: [Train lanes](designs/train-lanes.md),
[Train dispatcher](designs/train-dispatcher.md).

**Avoid:** "Autopilot train" as a kind of its own: every train is run by the
autopilot, and the template's name (`autopilot-train.md`) is no kind.

### car

One piece of work: one issue, its branch, and one or more pull requests
(usually one). A car rides a train, merged into the train's branch by the
release queue, or is released alone as a hotfix; the journal counts a car of
several pull requests once.

**Avoid:** "PR" for a car: a car's second pull request is still the same car.

### cart

A small train, `**Kind:** cart` (🛒), of fixes too many or too spread out for
one car: old fixes, or a hotfix that touches several independent parts. It
takes the next manual version (the fourth digit) and otherwise follows a
standard train's rules. More: [Train dispatcher](designs/train-dispatcher.md).

**Avoid:** "cart" for a single fix: a fix one car can carry is a car, and a
direct `0.5.N.y` release is a hotfix, not a cart.

### Ambulance train

A train of `**Kind:** ambulance` (🚑💉), run every few trains, that clears a
red line: it turns the open known issues and the retrospectives' carry-over
into the owner's decision list, and may start past a red standard train.
More: [The Ambulance train](designs/ambulance-train.md).

**Avoid:** "hotfix" for an Ambulance: it is a formed train with cars, never a
direct release.

### vehicle

Whatever carries cars to `main` in one release: a train of any kind. The
dispatcher finds one by its board field "Train state" and its `**State:**`
line. More: [Train dispatcher](designs/train-dispatcher.md#what-makes-an-issue-a-vehicle-1071).

**Avoid:** "vehicle" for a direct `0.5.N.y` release: a hotfix belongs to no
vehicle.

### conductor

The one Claude session that runs a train: it plans the lanes, runs the gate,
starts one developer per car, keeps the heartbeat and releases every car
through the release queue. It writes no car's code and verifies none of its
developers' findings. More: [The executor contract](designs/executor-contract.md#21-the-conductor).

**Avoid:** "dispatcher" for the conductor: the dispatcher is the scheduled
tick that starts a conductor, and is no session.

### developer

The session that builds one car, in a lane of its own: from the car's first
line to Ready for Deployment, then it stops. It fixes findings, never judges
them, and never merges. Today a developer is a Claude Code subagent with its
own worktree, or Codex where the train's `Developer executor` line says `codex`. More: [The executor contract](designs/executor-contract.md#22-the-developer-a-lane).

**Avoid:** "developer" for a person: in these pages a person is the owner.

### lane

A slot in which one developer builds one car at a time; a train sets how
many it runs side by side (`Lanes`). "The lane brief", "the lane watch" and
"a silent lane" speak of the developer working in that slot. More:
[Train lanes](designs/train-lanes.md).

**Avoid:** "lane" for the subagent itself, which is the developer, and for a
test run's suite ("the lint lane", `test:ci`, `RT_TEST_LANES`): say "test
lane" there.

### lease

The lock that says which car of which train holds a lane, and until when:
one object per lane in the lock bucket (`leases.db` on a machine without
Google Cloud). The gate takes it, the heartbeat renews it, the car's end
releases it, and it runs out by itself if the session dies. More:
[Train dispatcher](designs/train-dispatcher.md).

**Avoid:** "lock" alone: the queue's machine-wide lock and the dispatcher's
are other locks.

### gate

The check before every car, `train/gate.sh`: enough of the usage windows
left, the machine's load under three quarters of its cores, the car's
dependencies Done and the train's lane cap not reached, both read from the
journal and the leases, the lane free.
It answers GO, WAIT (and runs again in ten minutes) or STOP, and each answer
is a row in the journal. More: [Train dispatcher](designs/train-dispatcher.md).

**Avoid:** "gate" for any other pass or fail (a gating review, a ratchet, a
tool's exit code), and the "Gate" of afactory (the project #1568 studied),
a person's approval step.

### grill

An independent, read-only read of a plan against the code it will change,
before it is built: Codex, or a fresh session that did not write the plan.
Each finding is verified before it edits the plan. More:
[The grill](designs/train-grill.md).

**Avoid:** "review" for the grill: a review reads a pull request's diff, the
grill a plan.

### round

One review of one commit of a car's pull request, numbered from 1. Round 1 is
every reviewer the car names; later rounds are Sonnet's alone. More:
[Cloud reviewer](designs/cloud-reviewer.md#the-ladder-two-rounds-by-default-three-by-the-cars-line-600-1776).

**Avoid:** "run" for a round: a round holds one run per reviewer, and a
read-gate cross-check is no round of its own.

### ladder

The table that says which round runs, who reviews in it and what blocks the
merge: two rounds by default, a third only by the car's
`**Review rounds:** 3` line, never a fourth. More:
[Reviews](../instructions/reviews.md).

**Avoid:** "rung" for a round: rungs are the ride check's and the rehearsal's
steps.

### finding

One defect a reviewer reports, in a fixed form: a severity (P1 or P2), its
place, a verbatim quote, the scenario and the fix. It is kept only if its
quote is in the file, and it counts only once the verifier calls it real.

**Avoid:** "known issue" for a finding: a finding is fixed in its car, a
known issue is filed.

### verdict

The verifier's answer on one finding: `real`, `false`, `design`, `test`,
`unchecked`, or `fixed` for a last round's P1 at the pull request's head. A
real finding with no outcome holds the car.

**Avoid:** "verdict" for a reviewer's own FAIL or for a test run's pass or
fail: say "result".

### not measured

What a run says of a figure nobody took: no static tool ran (`NOT MEASURED`),
or no report and no summary counted the tests (`count unknown`). It fails
nothing, and is said with its reason. More:
[Static analysis](designs/static-analysis.md#the-verdict),
[Quality metrics](designs/quality-metrics.md).

**Avoid:** "passed", "clean" or 0 for a figure not measured: each says that
somebody looked.

### verifier

A fresh, read-only session that judges a car's findings against the code
(`cloud-reviewer/verify-findings.mjs`), and is never one of the car's
authors. More: [The executor contract](designs/executor-contract.md#24-the-verifier).

**Avoid:** "reviewer" for the verifier: a reviewer finds, the verifier
judges.

### known issue

A P3, or a reviewer's "Known issues" line that fails silently, verified real
and filed by `cloud-reviewer/known-issue.mjs` into the train's one
known-issues issue. It never starts another round or another car.

**Avoid:** "bug" or "finding" for a known issue: it is not fixed in the car
that found it.

### close-out

The end of a train, worked in order on its close-out issue once its last car
has merged: the mobile sweep, the coverage build, the review of the whole
train, the fixes, the train's one release, the manual tail and the
retrospective. More: [Trains](../instructions/trains.md).

**Avoid:** "close-out" for a car's end: a car ends at its preview check,
when it is set Done.

### manual tail

The steps of a train only a person may do, such as applying a migration,
granting access or deploying a Supabase function, listed on the train and its
close-out. A tail that is a migration or an access change holds the next
train. More: [Train dispatcher](designs/train-dispatcher.md#which-manual-tails-hold-the-next-train-1037).

**Avoid:** "polish" for the manual tail: polish is a person's hand fixes,
which never hold a train.

### ride check

`train/ride-check.mjs --train <N>`: a train's ride read back, rung by rung,
from what the installation itself recorded; it only reads. More:
[The ride check](designs/ride-check.md).

**Avoid:** "doctor" for the ride check: the doctor checks the machine before
any train, the ride check one train after it ran.

### journal

The append-only record of every fact about the work: each review, test run,
gate decision and release. It is BigQuery in the deployment's Google Cloud
project, or SQLite on the machine; it records decisions and never makes them.
More: [Quality metrics](designs/quality-metrics.md),
[The SQLite journal](designs/sqlite-journal.md).

**Avoid:** "journal" for the train issue's comments: they are the run's
memory for people, written from the journal.

### inbox

The place producers put their result files (a car's hand-back, a review, a
test run) for the station to take into the journal: `RT_INBOX`, a folder or a
bucket prefix. More: [Cloud reviewer](designs/cloud-reviewer.md).

**Avoid:** "inbox" for the Factory Center's Inbox tab, which lists the
notifications the system gave.

### snapshot

`snapshot.json`, the one status source every view reads: the trains, their
cars and what waits, written by `train/snapshot.mjs` into the state folder.
More: [The status source](designs/status-source.md).

**Avoid:** "snapshot" alone for the settings snapshot (the journal's
`settings_snapshots` rows) or the to-do list's snapshot line: name them so.

### to-do list

One list per project of the work no train has finished: its place is the
deployment's `RT_TODO_LIST`, and every write goes through
`train/todo-list.mjs`. More: [The to-do list](../instructions/todo.md).

**Avoid:** "plan" for the to-do list: a train's plan is its issue's table of
cars.

### deployment

One installation of the system for one product's repository: its settings
files, its journal rows, its dispatcher and its worktree prefix. The first
deployment has no name; any other is named by `RT_DEPLOYMENT`. More:
[A second deployment](designs/second-deployment.md).

**Avoid:** "deploy" for a deployment: a deploy is a release reaching
production.

### operator

A person who runs a deployment: gives a train its go, answers what waits for
a person, updates the system. A deployment may have several, all with the
same rights; `RT_OWNERS` lists them, and a go ticked by anyone else holds the
train. A team key the product file sets is every operator's alike, and a
machine that overrides one says so. More:
[The settings](designs/rational-trains-settings.md#whose-a-key-is).

**Avoid:** "admin" for an operator: there are no member roles, and every
operator has the same rights.

### product

The repository a deployment builds and ships, with its own code, version
and rules. The first product is the one the system built and runs; the
system's own repository is the product of its own deployment. More: [The boundary](designs/rational-trains-boundary.md).

**Avoid:** "app" for the product: a product may hold an app, services and
more, and `RT_APP_DIR` names only its app.

### system

Rational Trains itself: the rules, scripts and records that run trains,
written in its own repository. A product holds it as the release its
[pin](#pin) names, [laid](#lay) in `rational-trains/`. A product that has not
moved to a pin yet holds a **copy** there instead: the folder committed, with its
record, `rational-trains.copy`, beside it. The owner also calls the system the
factory. More: [The boundary](designs/rational-trains-boundary.md).

**Avoid:** "copy" for the system, or for a laid folder: a copy is committed, and
is what a product holds in the window before its pin.

### pin

`rational-trains.pin` at a product's root: the one file that says which release
of the [system](#system) the product runs, by its version, the digest of its
manifest and the repository that publishes it. An update moves it by a pull
request. More:
[The pin](designs/binary-install.md#the-pin-replaces-the-committed-copy-step-3-2444).

**Avoid:** "pin" alone for the plugin's version in `.claude/settings.json`, or
for an image's digest: say "the plugin's pin", "the image's pin".

### lay

To write the release a [pin](#pin) names into the checkout's `rational-trains/`,
which git ignores, and check every file against the release's manifest. `rt`
does it before it runs a command; an edit in a laid folder is written over, its
file named. More:
[How a release is laid](designs/binary-install.md#how-a-release-is-laid-2749).

**Avoid:** "install" for lay: the installer puts a release on the machine, once
for all its products; a lay puts it into one checkout.

### seam

A place where the system reaches a product's own technology through an
adapter the product declares: the install, the tests, the checks, the static
analysers, its CI. Every seam speaks one envelope. More:
[Product seams](designs/product-seams.md).

**Avoid:** "boundary" for a seam: the boundary says which files are the
system's and which the product's.

### analysis class

A purpose a repository measures of itself by: `duplication`, `mutation`,
`vulnerabilities` and nine more, a catalogue the system keeps. Tools serve a
class, and each deployment chooses its own; a class with no tool is unmapped,
never clean. More:
[Analysis by class](designs/static-analysis.md#analysis-by-class-2589).

**Avoid:** "tool" or "analyser" for a class: ESLint is one tool, `lint` the
class it serves, and Clippy may serve the same one.

### ratchet

The rule that a static-analysis rule's findings never rise above its
baseline: in `enforce` a rule above it fails the run, lowering needs no one's
approval, and raising needs the CEO's. More:
[Static analysis](designs/static-analysis.md).

**Avoid:** "threshold" for the ratchet: its number moves only down, with the
findings.

### baseline

One analysis tool's file, `.rational/baseline/<tool>.json`: its mode (`off`,
`report`, `enforce`) and the findings allowed per rule, the numbers the
ratchet holds. More: [Static analysis](designs/static-analysis.md).

**Avoid:** "baseline" for a train issue's `Baseline:` line: that is the
train's start commit; say "start commit".

### check decision

The owner's recorded choice to leave a check off: which checks, why, until
when, on which stack, and the link to the comment they said it in. It is an
entry of the file `RT_CHECK_DECISIONS` names, and only the owner makes one.
More: [The checks off](designs/doctor.md#the-deployment-checks-checks-off-2602).

**Avoid:** "decision" alone for one, or "exception": a check decision ends on
its date and is asked again when the stack changes.

## Defined on their own pages

These words have their home on the page that designs them:

- executor, harness, driver, turn, identity:
  [the executor contract's Terms](designs/executor-contract.md#terms);
- test author, locked test: [Locked reproduction tests](designs/locked-tests.md);
- focus (a reviewer's prompt): [Cloud reviewer](designs/cloud-reviewer.md#each-reviewers-focus-general-alone-for-now-1576);
- Done-when ID: [Train lanes](designs/train-lanes.md#what-is-built-and-where);
- tripwire: [Train dispatcher](designs/train-dispatcher.md#the-tripwire-a-risky-change-waits-for-the-owner-1980);
- hold-merges mode, a car held (parked) for the owner's merge, Authority's grant:
  [Train dispatcher](designs/train-dispatcher.md#hold-merges-mode-authority-is-its-own-grant-1981);
- the product's direction and its principles: [`docs/product.md`](product.md)
  and [`docs/principles.md`](principles.md).
