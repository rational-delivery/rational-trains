# Static analysis: crapper (CRAP per function)

> **Status:** built · **Issue:** #743

**Status:** the collector exists since #743 (train #749, 0.7.20). Since #883
(train #889, 0.7.23) it is in **`enforce`** for the system's own code
(`ci/static/system-baseline/crapper.json`), held by its first counts, and the
release queue holds each release into `main` against it
([below](#the-queue-holds-it-on-a-coverage-build-at-the-release-into-main-883-1227)). A product turns it on
with a baseline of its own, `.rational/baseline/crapper.json`.

One of the tools of [Static analysis](../static-analysis.md), which has the
rules every tool follows, and the first that
[waits for the tests](../static-analysis.md#a-tool-that-waits-for-the-tests-741).
This page has what is crapper's own.

## Why it exists

CRAP joins the two numbers the stage measured apart, complexity and coverage,
per function:

```text
CRAP = CC² × (1 − coverage)³ + CC
```

A complex function that the tests do not reach scores high; the same function
fully covered scores its complexity alone. The trial (#551) measured it on the
system: 65 functions of `lib/settings.mjs`, 10 above CRAP 10 and 3 above 30.
The tool is Robert C. Martin's
[crapper](https://github.com/unclebob/crapper), pinned by commit in the
runner image ([#742](../cloud-reviewer.md#the-runner-image-carries-crapper-and-mutator-742)).

## What it counts

| name | what | held? |
|---|---|---|
| `crap-over-30` (a rule) | one finding per function above CRAP 30, at its file | **by the ratchet**, once the baseline is in `enforce`; in `report` it is counted only |
| `functions` (a metric) | the functions crapper scored | no |
| `crap_over_10` (a metric) | the functions above CRAP 10 | no |
| `crap_over_30` (a metric) | the functions above CRAP 30, the rule's count as a figure | no: a class's [policy](../static-analysis.md#the-owners-policy-per-class-2603) judges the rule |
| `crap_max` (a metric) | the highest score | no |
| `files` (a metric) | the measured files | no |
| `files_uncovered` (a metric) | the measured files the build's merged LCOV names nothing for | no: it says whether the build is [complete](#an-incomplete-coverage-build-is-taken-again-2342) |

The metrics are journaled as `metric` rows, never held.

- **Its complexity is crapper's own**, not ESLint's `complexity`: a nested
  callback is charged to the function around it, and `??` and `?.` count as
  decisions (#551). The rule is ratcheted against itself, never compared with
  ESLint's baseline.
- **A finding names the file, never a line.** crapper's snapshot names a
  function and its dotted module (`lib.settings`, or `lib.settings.Loader`
  for a method); the adapter maps the module back to the measured file it
  came from, by crapper's own rule (the path from the root, `src/` and what
  precedes it dropped, the extension too). **An entry no one file maps to**
  (two files with one module name) **is counted, not dropped**: it is in the
  metrics, a finding with no place when above 30, and the tool's reason says
  how many.
- **Each function above 30 is kept whole beside the count** (#1430): its
  name, module, file and score, and its line, found by its definition in
  that file (a declaration, a bound function or a method; a name defined
  twice keeps every line and reads "line ambiguous", one found nowhere
  "line not found"). The list goes from the result (`functions`) through
  the ratchet into `summary.json` and the coverage build's record, never
  cut; `static-verdict.json`, the store's, leaves it out.
- **A function the LCOV does not mention scores 0% covered**, as crapper
  scores it: a file no test loads counts its every function at `CC² + CC`.

## What it measures

- **In the system's own repository** (where the system is the root): the
  system's code, `tsconfig.json`'s scope, the one
  [rt-tsc](rt-tsc.md) checks (every `.js`, `.mjs`, `.cjs`, `.ts` and `.mts`
  but `test/`, `fixtures/`, `coverage/` and `.d.ts`).
- **In a product**: the app's code within the coverage build's own scope,
  `COVERAGE_SCOPE` in `ci/coverage.mjs` (`src/` and `functions/`, but
  `src/test/`, generated files and `.d.ts`), the copy of the system never.
- Test files are left out in both (`*.test.*`, `*.spec.*`, a `test/`, `spec/`
  or `__tests__/` folder), and so are `node_modules/` and every folder whose
  name starts with a dot (a worktree inside the checkout is not the code).

## How it runs

1. **Only in a coverage build.** The adapter exports `AFTER_TESTS`, so it runs
   in the pass after the tests, given `ctx.lcov`; on any other run it reads
   **not applicable: no coverage on this run**.
2. **A scratch root under `ctx.tmp`**, never the tree: crapper reads LCOV
   only under its root's `target/coverage/**/lcov.info` and writes
   `.metrics/crap.edn` there. The adapter copies the measured files into it as
   real files at their paths, and writes the lanes' LCOV as one
   `target/coverage/lcov.info`. So a run leaves no `.metrics/` or `target/`
   in the repository. `stage()` in `ci/static/crapper.mjs` does both; mutator
   (#744) reuses it.
3. **The lanes' LCOV, merged per file.** crapper keeps one record per file
   and replaces a file's record with a later one, so two lanes' coverage of
   one file would read as the last lane's alone. The adapter merges them
   first: the `SF:` path is made the measured file's (relative, under the
   app for Vitest's, or the longest tail of an absolute one; `node_modules`
   and files outside the scope dropped), line hits are summed, and **a branch
   is a block of a function, named by its offsets** (below), counted in every
   lane: where a lane did not list a block, it counts what its innermost
   listed block around it ran, and a lane that never ran the function counts
   0. Any other branch id (Vitest's) is summed by its id.
4. **`crapper --use-existing-coverage --root <scratch> <files>`**, never
   crapper's own coverage run: without that flag it runs the package's whole
   Vitest suite and installs `@vitest/coverage-v8` (#551).
5. **The snapshot, read strictly**: `.metrics/crap.edn`,
   `{:entries [{:name :namespace :complexity :coverage :crap}]}`, by
   `ci/static/edn.mjs`, a small reader of the EDN crapper and mutator write,
   which throws on anything else.

**A run it cannot read throws** and reads **did not run**, its reason the
first line of what failed, never a count: no LCOV given; no source file in
the measured scope; an LCOV that names none of the measured files (every
function would read 0%); a line of `DA:` or `BRDA:` it cannot read; crapper
killed, exiting non-zero or writing no snapshot; a snapshot of another shape,
or an entry with no coverage. **A missing `crapper`** reads as any missing
tool does: `crapper cannot be started (ENOENT)`, did not run. It names
`crapper` in `FROM_PATH`, so a survey on a machine without it reads
not applicable, `crapper not installed`.

## The lanes' LCOV is built from the raw coverage (#981)

Two coverage builds of one tree read crapper 250 and 251 (#889's release,
#883's queue): the same lines, different branches. **Node's own coverage
merge depends on the order its processes ended.** The runner reads each
process's raw V8 coverage in the order the folder lists it and merges as it
goes, keeping or dropping an untaken block by what came before it, and
numbers a file's branches by where each landed; the lanes were then merged
by the n-th branch of a line, which paired different blocks from one build
to the next. On the two builds of #889, 68 of 307 files read differently,
and one function crossed CRAP 30.

So a coverage build's system lane runs with `NODE_V8_COVERAGE` (no
`--experimental-test-coverage`), and `ci/v8-lcov.mjs` turns every
process's raw file into the lane's `system-<lane>.lcov`, then deletes them:

- a function's blocks are **every range any process listed**, each counted
  in every process (V8 leaves out a block that ran as often as the one
  around it, so the count of a block a process did not list is that of its
  innermost listed range);
- a branch's id is the function's offsets and its own,
  `BRDA:<line>,<fn start>:<fn end>,<start>:<end>,<count>`, so the same block
  has the same id in every build and every lane, and the lanes merge by it
  as the processes did;
- the lines are counted as Node counts them (a line inside a range takes the
  innermost one's count), in each process apart and then summed, and a
  dependency, a test file and a file gone by then are left out, as Node
  leaves them;
- **ranges that cross** (#1083): V8 coalesces neighbouring blocks of one
  count, so two processes can list `161:198` and `187:224`, neither inside
  the other. Where two ranges cross, their overlap is a block too
  (`187:198`), until none is missing, so the smallest block that holds a
  range lies inside every block that holds it. Each block keeps the count
  of the innermost range that holds it whole, in each process, and
  `mergeLcov` makes the same overlaps from every lane's blocks, so a lane's
  blocks read back count as the processes behind them did. Ranges that only
  nest read exactly as before.

No order of processes or of lanes changes the result, nor which lane a
process ran in; only what the tests ran does. Processes that give a function
the same ranges, in the same order and of the same kind, are held as one with
their counts added, so the converter's memory follows the different shapes and
not the number of processes (#2952, `ci/test/v8-lcov-2952.test.mjs`).

**A raw file cut short is left out, never the lane** (#2798). Node writes the
file as it exits, so a process killed at that moment leaves a part of it. The
converter skips a file whose text is no whole JSON and prints a `v8-lcov: `
line with its name, its size, whether its process still runs and the first
three scripts its text still names outside `node_modules`, then one with the
count (`v8-lcov: 1 of 2143 raw files left out`). Only that process's hits are
lost, which can raise CRAP and never hide an excess. More than 5 files left
out, or no whole one beside them, is another fault (a full disk): no LCOV is
written and it exits 1. The build's log repeats these lines under the lane's
own, with `!! <lane>: its coverage was not written` where the converter
failed; the queue's check of an incomplete build (#2342) stands behind it.

## Where it is on

- **The system's own repository**: `ci/static/system-baseline/crapper.json`
  in `enforce` (#883, decision box D4 of train #889): its first counts came
  from the car's own coverage build, written by
  `ratchet.mjs --update crapper --raise --approved <link> --run <folder>` on
  the owner's go. `crapper` is in `RT_GATES` here, so no car may add a
  function above CRAP 30.
- **A product** that holds the system as a recorded copy does not read
  `system-baseline/`, so crapper is off there until its own
  `.rational/baseline/crapper.json`. A zip install with no record is the
  same: `system-baseline/` is read only where the system is the repository's
  root, so crapper is off there too until the product's own baseline turns
  it on.

## The queue holds it on a coverage build, at the release into main (#883, #1227)

`enforce` alone holds nothing: crapper runs only in a coverage build, and a
car's run, the queue's run of it and a release run are not one, so each reads
crapper **not applicable** and passes. So when the tree being merged enforces
crapper and `RT_GATES` names it (`crapHeld()` in `train/queue-crap.mjs`, both
read from the queue's worktree after the target is merged in, never from the
settings the queue cached before the merge: #974), the release queue takes one
more step after the tests **into `main`** (`crapStep()` in
`train/queue-crap.mjs`):

- **a coverage build of that very commit**: the head's own, when
  `cloud-test.sh` recorded one (`<branch>.coverage.json` in the wrapper's
  cache, clean, of the head), else `cloud-test.sh --coverage release-queue`
  now;
- **crapper's result decides, never the build's verdict**: `ok` and within its
  baseline lets the release through, even where an instrumented test timed
  out; a count above the baseline, `did not run`, **not applicable** (no
  coverage) or no record of its own stops the release, naming the run, the
  rule and both counts. Nothing is merged;
- **no slack either** (#974): a count below the baseline stops the release
  too, as every enforced tool's does at a release (#1381), with the command
  that lowers it from that run.

**A car's merge into a train branch takes neither** (#1227, the owner's
decision on spike #1224), unless the car
[changes coverage](#a-car-that-changes-coverage-is-read-before-it-merges-2342):
the queue logs one line, `crapper: checked at the
train's release into main`, and merges on the ordinary run. A coverage build
took ~24 minutes after each car's ordinary run, in every merge's path; the release into
`main` measures every car's change at once. So a function a car pushes above
CRAP 30 is found at the close-out, not at the car's merge: first by step 0b
([below](#the-close-out-reads-it-at-0b-as-the-release-will-1430)), then by
`train-release.mjs`'s lowering, whose coverage build of the train branch's
head refuses a count above the baseline (below), then by the queue's step
into `main`. Either stops the
release, naming the rule and both counts, and the close-out fixes it in its
own PR into the train branch. A car that wants to know sooner runs
`ci/cloud-test.sh --coverage` on its own branch.

**The release lowers it from a coverage build** (#974). `train-release.mjs`
lowers every other baseline from the released commit's last cloud run, where
crapper reads not applicable; crapper's it lowers from a coverage build of
that same commit (`releaseBaselines()` in `train/queue-crap.mjs`): the train
branch's own when `cloud-test.sh --coverage` recorded one at the head, else it
takes one, as the queue does. A dry run takes none: with none recorded it
says so and lowers the rest. The release PR's section names both runs. The
queue's coverage build of the release commit then reads crapper at its new
baseline; a build that counts one function more or fewer than the one the
release lowered from stops the release, and is run again.

A product whose crapper is `report` or `off`, or whose `RT_GATES` leaves it
out, takes no coverage build in the queue or at the release.

## An incomplete coverage build is taken again (#2342)

One build on train #1751 left the `system-reviewer` lane's LCOV alone. crapper
scored every file it lacked as untested and read 879 functions over 30 against
199, long-stable ones among them; the same commit's next build was within the
baseline. crapper itself refuses only an LCOV that names no measured file at
all, so the count of what a build left out is judged first:

- **The build's count**: `files` and `files_uncovered`, in the adapter's
  metrics and, through the ratchet's `brief`, in the run's record.
- **The baseline's count**: `functions.uncovered` in `crapper.json`, the
  `files_uncovered` of the coverage run its list came from, written by the
  same lowering. A baseline with none, or a record with none, checks nothing,
  and the reading says so: "whether the build is complete is not checked".
- **The margin**: more uncovered files than the baseline's by more than 5, or
  by more than 2% of the measured files where that is larger. Beyond it,
  `crapRefusal()` says, before any count, "an incomplete coverage build: N of
  M measured files have no coverage, against K in the baseline's build …: take
  it again", with the command (`ci/cloud-test.sh --coverage`, or
  `ci/coverage-worktree.sh train/<version>` at 0b), and names no function. A
  car that adds that many files no test loads reads the same: load them in a
  test.
- **The queue takes its own incomplete build once more**, and a second one
  holds, as incomplete. 0b takes none of its own.
- **No baseline is lowered from one**: `ratchet.mjs --update crapper` refuses
  such a run by name, so its larger count never becomes the baseline's. Only
  an approved `--raise` takes it, for a tree whose files truly went uncovered.

## A car that changes coverage is read before it merges (#2342)

#1832 unset `NODE_V8_COVERAGE` in one test and took five unchanged functions
out of the coverage crapper reads. Nothing read crapper before the close-out,
whose fix car cost an hour and 40 minutes. So into a train branch too, where
crapper is enforced, `crapStep()` reads the car's diff against its target
(`train/coverage-touch.mjs`), and takes the coverage build and the gate before
the merge, slack allowed, when the diff holds:

- a file of **the coverage machinery**: `ci/cloud-test.sh`,
  `ci/coverage-worktree.sh`, `ci/coverage.mjs`, `ci/lcov.mjs`,
  `ci/reach-map.mjs`, `ci/reach-trace.mjs`, `ci/run-scope.mjs`,
  `ci/run-tests.sh`, `ci/static/crapper.mjs`, `ci/static/functions.mjs` or
  `ci/v8-lcov.mjs`; `ci/run-parts.mjs` and `ci/merge-parts.mjs` are not in it,
  since a coverage build never runs in parts (#2236); or
- **an added or removed line** naming `NODE_V8_COVERAGE`, `VITEST_COVERAGE`,
  `--experimental-test-coverage`, `coverage.include` or `coverage.exclude`, in
  any file but a Markdown page. A file only moved changes none.

The queue's log names the file or the line. The build costs about half an
hour; the car's own `ci/cloud-test.sh --coverage` at its head is reused when
the merge changes nothing. The count it is held by is the whole tree's, so an
excess an earlier car of the train brought in holds it too, its functions named.

## The close-out reads it at 0b, as the release will (#1430)

Train #1296 met its one new function above 30 at the release, an hour and a
half after the close-out had otherwise passed. So where crapper is enforced,
the close-out's step 0b is not optional, and its reading is the release's:

- **`ci/coverage-worktree.sh train/<version>`** takes the one coverage build
  in a detached worktree, recorded as the train branch's
  (`train-<version>.coverage.json`), then runs
  `train/queue-crap.mjs --check --branch train/<version> --commit <sha>` in
  that tree. The check is `crapGate()` with `build: false`: the record of
  exactly that branch and commit, crapper `ok` and within its baseline,
  never a build of its own; a missing, stale or failing record refuses
  (exit 1), crapper not held exits 3 and the build's own exit stands. Held,
  crapper's reading is the step's exit, not the instrumented suite's.
- **An excess names the functions the train added**, each with its file,
  line and score, against **the baseline's list**: `functions` in
  `crapper.json`, `{ run, commit, uncovered, list }`, the module and name of every
  function above 30 in the coverage run a lowering took (`ratchet.mjs
  --update crapper --run <run>`, or the release's from its coverage build),
  written only when no count of that tool was refused. Matching is by module
  and name, as a multiset, so a function that only moved is not new. A run
  from before the list, or a baseline that has none yet (the count-only
  baseline until the first release after #1430 writes it), reads **which
  functions are new cannot be said**, never an empty list, and the count
  decides as before.
- **The excess is a fix car of the close-out**, beside the triage's, so the
  release's own check passes the first time; the release keeps that check
  unchanged and reuses 0b's record when the head has not moved (one build).
- **The pass holds for its commit only.** Before 2b, after every fix car and
  merge from `main`, `train/queue-crap.mjs --check --branch train/<version>`
  reads the record against the branch's head; a moved head refuses, and 0b
  runs again.
- **A fix car reads its own** (#1838): `--branch` takes a car's branch too
  (`<kind>/<car>-<slug>`), whose record is the one its worktree's
  `ci/cloud-test.sh --coverage` wrote (`<branch>.coverage.json`), in a car's
  words: a pass names the train's 0b as still to come once the car merges,
  and a stale or missing record asks for that build again, never
  `coverage-worktree.sh`. Any other branch is the usage line (exit 64).

## Tests

`ci/test/static-crapper.test.mjs`, over `ci/test/fixtures/static/crapper/`:
the EDN reader and its refusals; the measured scope of the system and of a
product; two lanes that each cover half of one function (built by
`v8-lcov.mjs` from real runs) merged into one fully covered record, each
block once, in either order; three processes' raw coverage turned into one
LCOV in three orders, byte for byte the same, and a lane apart merging to
what one lane gives (#981); a raw file cut short left out and named, too many
failing the lane (#2798, `ci/test/v8-lcov-2798.test.mjs`); two processes whose ranges cross, one lane
merging to what the two lanes give, in either order, a line counted only by
the process that ran it, and a block one lane listed whole and another in
parts keeping its own count (#1083); a namespace back to its file; the adapter with a stand-in `crapper` on the
`PATH` (the six metrics, the findings, the unmapped entry counted, crapper's
arguments, the tree left clean); through the stage, no LCOV not applicable
and a missing `crapper` did not run; and, where `crapper` is installed (the
runner image), the pinned tool itself over the fixture, where the function
each lane covered half of does not score above 10.

`cloud-reviewer/test/queue-crap-883.test.mjs` holds the queue's step: only a
clean coverage build of the head with crapper `ok` and within its baseline
holds a car (another commit, a dirty tree, not applicable, did not run, no
result and a count above the baseline refuse); the gate read from the merged
tree and `RT_GATES`; the head's own record reused, else a build taken, a
build that failed with crapper within its baseline let through.
`cloud-reviewer/test/queue-crap-974.test.mjs` holds the close-out's fixes:
`RT_GATES` read from the merged tree's own file, a crapper below its baseline
refused into `main` only, and the release's lowering taking crapper from the
coverage build and every other tool from the ordinary run; and the queue's
step (#1227): into a train branch no build and no gate for a car that leaves coverage as it is, only the one line;
into `main` the build, and a count above or below the baseline refused; with
crapper not held, neither target takes a step.
`ci/test/closeout-crap-1430.test.mjs` holds 0b: a function's line by its
definition, ambiguous and missing ones said; every function over 30 carried
whole to the record; the baseline's list written from a lowering's run and
not from a refused one; new functions by module and name (a missing list
unavailable, an empty one genuine, a moved line not new); an end state one
over the baseline failing 0b with the function named and no build, the fix
passing at 0b and the release reusing that build; a head moved after a pass
refused until 0b runs again; crapper in `report` exiting 3; and
`coverage-worktree.sh` running one build, then the gate in the detached tree.
`ci/test/crapper-completeness-2342.test.mjs` holds the counts from the LCOV to
the record and the baseline, `cloud-reviewer/test/queue-crap-completeness-2342.test.mjs`
the margin, the one more build and 0b's words, and
`ci/test/coverage-touch-2342.test.mjs` which car is read before it merges, over
real git diffs.
