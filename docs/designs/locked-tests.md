# Locked reproduction tests: a bug fix's failing test, written by another session (#1577)

> **Status:** built · **Issue:** #1577

> **Approved by the owner on 2026-11-26** (#1734), after train #1591's
> release, as the train's manual tail. §1, the marking, is built (#1739,
> [as built](#the-marking-as-built-1739)), and §2's record, the role and the
> settings (#1740, [as built](#the-authors-record-as-built-1740)), §2's
> run (#1748, [as built](#the-authors-run-as-built-1748)), §3's lock
> (#1741, [as built](#the-lock-as-built-1741)), §4's way back (#1742,
> [as built](#the-way-back-as-built-1742)), and §5's cost and §6's measure
> (#1743, [as built](#the-measure-as-built-1743)). Its five
> implementation issues
> ([the last section](#the-implementation-issues-filed-once-approved)) are
> filed and linked from #1734.

Discussion #1122 asked whether Rational Trains is test-first. It is not.
Today one developer session writes a car's code and its tests, so it can fit
a test to its code or loosen a test until it passes. The owner chose two
options there. Option 1 is a reproduction test for a bug fix. Option 2 is
acceptance tests from a feature car's "Done when". The owner leaned to Codex
as the author ("the most exacting reader we have"). This page designs
option 1 only. Option 2 follows only if option 1 shows a gain
([how that is measured](#6-the-ab-how-the-gain-is-measured)).

The whole design in five lines:

1. A car is a bug fix when its issue says `**Bug fix:** yes` in its head lines.
2. Before the developer of a locked car starts, a separate session writes a
   test that fails on the bug: Codex first, then another model, then a fresh session of the
   developer's own model. It is never the developer's session.
3. The test's commit and its files' blob ids go into the journal. At its
   start step the release queue holds the car if a locked file at the car's
   head differs from that record.
4. A developer who thinks the test is wrong flags it. The test's author then
   revises it or keeps it, and both answers go into the journal. The
   developer never edits the test.
5. Half of the bug-fix cars are locked and half are not, by the parity of the
   issue number. A view compares the two halves: how much the developer
   edits tests, review rounds, escapes after the merge, and cost.

## 1. How a car is marked as a bug fix

**A head line on the car's issue: `**Bug fix:** yes`.** It says what the car
does: it mends a defect. That is not the changelog fragment's kind
([changelog.d](../../changelog.d/README.md)), which says what a release
does to the people who update: a bug fix that needs a schema change, a
changed flag or a changed instruction is `breaking` there. So the issue line
gets its own word, and the queue compares the two words one way only (below).

- **A head line, not a label and not a branch prefix.** A car's settings are
  head lines on its own issue (#989). `train/settings.mjs` reads them against
  one allowlist, `CAR_LINES`. A value outside the allowlist stops the car's
  start at the gate, and the station journals each line as
  `car:<n>:<line>` in `train_inputs` (#1859). Nothing in the system reads the
  `bug` label as a setting. The `fix/` branch prefix is the lane's choice of
  name.
- **The planner sets it.** `train-groom` sets it in step 1, where it already
  sets the developer effort and the touches. It also sets it on a close-out
  fix car, an Ambulance's fix car and a polish car that mends a defect.
  `train-polish` and the close-out file their cars with the line.
- **No line means not a fix.** A feature car carries no line, so the trains
  already formed keep running.
- **The queue checks the line against the fragment, one way.** A fragment
  that opens with `**Change:** fix` says the car mends a defect, so the queue
  holds such a car when its issue has no `**Bug fix:** yes` line, and the
  hold names the line to add. A fix cannot ride unmarked and dodge the lock.
  A car with `**Bug fix:** yes` may bring a `fix` or a `breaking` fragment,
  and the queue holds it only with a `feature` one, which no defect's repair
  is.
- **Two readings of the line, each for its own check** (#1702 L1). The
  fragment check reads the **newest** `**Bug fix:**` row in `train_inputs`,
  so the line added at the hold's word counts and the hold clears. The lock
  (§3) reads the line **in force at GO**, as the gate journalled it with its
  GO (below). A car whose two readings differ, a fix now but not at its GO,
  was never locked: it merges unlocked, its arm is `late`, and the A/B leaves
  it out (§6).
- **The one opt-out:** `**Locked test:** none: <why, three words or more>`
  (the same rule as a Done-when item's `no test:`, #1509). It is for a fix no
  test can show: a prompt's wording, a build machine's setting, a cloud
  permission. The planner writes it, or the test's author answers that way
  (§2). **The lock reads both lines as the gate journalled them with the
  car's GO** (#1702 L2): the gate reads the car's `**Bug fix:**` and
  `**Locked test:**` lines from its issue when it says `GO`, and writes them
  into that `gate_runs` row. Neither `settings.mjs --post`, which rewrites
  only the plan table's effort column, nor `train_inputs`, which takes the
  lines at the dispatcher's next tick, may have them yet at the GO. A
  `none:` added after the car started counts for nothing.

### The marking as built (#1739)

- **The lines** are `CAR_LINES.bugFix` and `CAR_LINES.lockedTest`
  (`train/settings.mjs`). `**Bug fix:**` takes `yes`, or `no`, which sets
  nothing, as no line does; `**Locked test:**` takes `none: <why>` alone.
  Any other value is refused: the gate stops the car, and the make-up lint
  shows it. The gate's `settings:` lines print neither: they mark what the
  car is, not how it runs.
- **The station's rows:** `car:<n>:bug_fix` is `yes`, `no` or `refused`
  from its first read, `no` included, so a reader can tell a station that
  reads the line from one older than it, which writes none;
  `car:<n>:locked_test` is said once a line is there.
- **The go's digest** covers both as `effective:<n>:bug_fix` and
  `effective:<n>:locked_test`, and only once a car carries the line. A go
  recorded before the marks holds, and a line added after the go asks for a
  fresh one.
- **The GO row:** `settings.mjs --marks-file` writes the lines it read,
  and `gate-row.mjs` puts them in the `gate_runs` row of a car's GO
  (`bug_fix`, `locked_test`), null on every other row. **A car's GO is its
  first GO row in its train** (`goMarksSql`): its start. A table set up
  before the columns takes the row without them, said once.
- **The fragment check** is in the queue's note step
  (`train/queue-notes.mjs`), on a system car's fragment, the one with a kind.
  It reads the newest `car:<n>:bug_fix` row of any train, a train the car
  left (`none`) aside. No row at all, as under a station older than #1739,
  is said and not checked; an unread journal holds the car. The step runs
  after the start holds (#1861), so it reads the row the Done-when hold's
  ingestion of the train wrote for a car added after the last tick. A row
  that holds the car is read once more after another ingestion
  (`ingest.mjs --refresh --train <T>` under the tick lock), so a line fixed
  at the hold's word clears it with no tick; a second hold names that
  command.
- **The arm** is `cars.set_locked_test`: `quality/sync.mjs` reads the car's
  first GO row for a car whose issue says `**Bug fix:** yes` and writes
  `locked` (even), `control` (odd), the GO's `none: <why>`, or `late` (its
  GO row did not mark it, or it has none); null when the GO row cannot be
  read. `cars.set_bug_fix` is the line, true or false.

## 2. Who writes the test, and in which session

### The test author, a role

The **test author** is a role of its own, beside the developer and the
verifier (#1574). The executor contract (#1583) names it with this section's
terms:

| | the test author |
|---|---|
| **is** | one fresh session per write or revision, started by `train/locked-test.mjs`, never the car's developer session, never a reviewer's or a verifier's |
| **reads** | the car's issue as GitHub serves it (its Why, its bug report, its Done when with the IDs), the repository at the train branch's commit the car was cut from, the product's test conventions (its facts, `RT_TEST_COMMAND`), and the `writing-tests` skill (#2606), which wins over a neighbouring test that waits on time or writes into the tree |
| **never reads** | anything the developer wrote: no diff, no comment, no message from the lane (at a revision, the developer's flag alone, §4) |
| **writes** | new test files only, under a test path (`isTestPath` in `lib/paths-of-tests.mjs`: a `test`, `tests`, `spec`, `__tests__` or `e2e` folder, or a `*.test.*`, `*.spec.*`, `*_test.*`, `test_*.*` file). It never edits an existing file and never touches code |
| **cites** | the car's Done-when ID for the bug on the test's `// protects:` line or opening its quoted name (#1510), so `done-ids.mjs` counts it held |
| **answers** | `locked` (the files, which fail), or `none: <why>` (it found no way to show the bug with a test) |
| **is recorded** | as an author of the car with the role `tester`: `execution-identity.mjs --author <car> --role tester`, under the session's explicit identity (`RT_EXECUTION`, as `verify-findings.mjs` sets it). An author never gives a finding's verdict (`verifierHold`, `cloud-reviewer/lib/ladder.mjs`), so the tester never judges findings on its own test either |

### In which order the author is chosen

The first one that can run writes the test. This is the grill's order, with
the owner's middle step (2026-11-22: "another model writes the tests when
one is available, otherwise the same model in a separate session"):

1. **Codex** on the ChatGPT plan, once `planLogin` (`cloud-reviewer/codex-pr.mjs`)
   confirms the login. It never falls back to the Platform key (#1567). It
   runs `codex exec` in the car's worktree, in a sandbox that can write there
   and run the test.
2. **Claude on another model**: a fresh `claude -p` session on a model that
   is not the developer's: the first other one in `RT_TEST_AUTHOR_MODELS`
   (by default a Sonnet when the developer runs on an Opus, and the other
   way round).
3. **Claude on the developer's model**, in a fresh session.

The order is a setting, `RT_TEST_AUTHORS` (`codex,claude-other,claude-same`
by default), and so are the authors' models and effort (#2596, below). A product may put Gemini or DeepSeek in it once their harness
can write a file and run a test. For now they only read.

A Claude session runs with `--no-session-persistence`, as the verifier's
does (`sessionArgs`, `cloud-reviewer/verify-findings.mjs`), so it leaves no
transcript in the car's worktree. `quality/sessions.mjs` finds a car's
developer cost by the worktree's name, and it would add the author's tokens
there. The author's cost goes into the journal with its own row instead (§5).

### When it runs

It is **the lane's third act** on a car marked `**Bug fix:** yes` whose arm is
`locked` (§6), before any edit. A car of the `control` arm skips it. The first act is the sandbox rule, the second the developer's own
authorship. The command is
`train/locked-test.mjs write --car <car> --train <train>` (a tool to build,
run from the car's worktree),
run under `train/lane-run.mjs` with its ceiling. The lane brief carries the
step for such a car (`brief-check.mjs`'s template).

The tool refuses to start unless:

- the worktree is clean,
- its HEAD is the train branch's commit the car was cut from,
- the branch has no commit of its own.

So the developer has had no chance to shape the tree the test is written
against.

The tool, and not the model, then:

1. builds the prompt (`prompts/locked-test/write.txt`, `lib/prompts.mjs`)
   from the car's issue;
2. starts the first author the order allows, and goes on to the next one if
   it gives no answer, refuses, or hits the plan's limit, each attempt named;
3. checks the answer's diff: new files under test paths only, and nothing
   else changed;
4. **runs the new files alone, and requires them to fail**. A failure is a
   failed test case in the runner's report (Vitest's JSON, a JUnit
   `<failure>`). A file that fails to load (a collection error, a JUnit
   `<error>`, a syntax error) reproduces nothing and goes back to the author
   once with the runner's last lines. A second such answer is `none: the test
   did not run`. The product's command for one file is a new fact,
   `RT_TEST_ONE` (`npx vitest run {file}` here);
5. commits the files as `test(#<car>): reproduce <the issue's title>`, with
   the trailers `Locked-Test-Author: <identity>` and
   `Locked-Test-Model: <model>`, and pushes the branch. A car never
   force-pushes (#1503), so the commit stays in the branch's history;
6. writes the snapshot (§3) and the `car_events` row `test_written`, then
   prints the files to the lane. From then on the developer works as on any
   car, and the brief says that these files are not its to edit.

**When no test is locked** (no author ran, each attempt failed, or an author
answered `none:`), the car goes on unlocked. The journal holds
`none: <the attempts' reasons>` with its cause (`none_cause`, §3),
the car report says so, and the A/B leaves the car out (§6). A tool hiccup
does not block the car. The count of such cars is a figure of the trial.

### The author's record as built (#1740)

The record half of §2 and §3 is built; the run that fills it
(`locked-test.mjs write`) is #1748's.

- **The role:** `execution-identity.mjs --author <car> --role tester`
  takes `tester` beside `developer` and `conductor` (`AUTHOR_ROLES`), and
  any other word is refused. A tester is recorded only under the identity
  its launcher set (`RT_EXECUTION`): without it the command exits 1, so the
  lane's own session is never recorded as the car's tester. The ladder's
  `verifierHold` refuses a verdict any author gave, so a tester's verdict on
  the car's findings holds the merge as the developer's does.
- **The order, `RT_TEST_AUTHORS`** (`codex,claude-other,claude-same` by
  default; a machine or a product may shorten or reorder it, each name
  once). `testAuthors(<developer's model>)` (`lib/execution-identity.mjs`)
  gives each as a run, its model and effort from the three settings below
  (`claude-same` on the developer's own model).
  With no developer's model it refuses the order's Claude authors rather
  than guess one that may be the developer's own: the caller passes the
  car's developer model (its train's `**Developer model:**`).
- **The authors' models and effort** (#2596):
  - `RT_TEST_AUTHOR_MODELS`, the Claude models `claude-other` may run on,
    each id once: it takes the first that is not the developer's, a date
    suffix or a `[1m]` set aside. A name that is no exact id (`sonnet`,
    `sonnet-5-6`) may be any model of its family, so another family's is
    taken; `write` refuses one that is no model name (`Sonnet 5.6`, #2655).
    With none other the author is skipped and named, and the next one is tried.
  - `RT_TEST_AUTHOR_EFFORT`, every author's effort. Codex takes no `max`:
    its author is then skipped and named, never run at `xhigh` instead.
  - `RT_TEST_AUTHOR_CODEX_MODEL`, Codex's model, never a Claude name; unset,
    the driver's own (`CODEX_MODEL`, `cloud-reviewer/codex-train.mjs`).

  A revision's author (§4) is started at the same effort: Codex on this
  setting's model, Claude on the model the lock recorded. A refused value
  stops the write or the flag, naming its key, before anything is recorded.
- **One file's run, `RT_TEST_ONE`**: the report the command writes, a
  space, then the command, `{file}` and `{report}` once each; run with no
  shell in `RT_APP_DIR`, `{file}` the file's absolute path. Here it is
  `node-tap node --test --import ./lib/test-names.mjs --test-reporter=tap --test-reporter-destination={report} {file}`
  (`rational-trains.product.conf`): the node lanes' run with their made-up
  names. A Vitest product's is
  `vitest-json npx vitest run --reporter=json --outputFile={report} {file}`,
  a pytest one's `junit-xml pytest --junitxml={report} {file}`. `none` or
  unset: no locked test can be run.
- **The verdict is the report's, never the exit's alone**
  (`train/one-test-run.mjs`, `testOne(file)`): `failed` only where a test case
  ran its body and failed (node's `testCodeFailure`, a Vitest case
  `failed`, a JUnit `<failure>`), nothing broke, and the exit is not 0;
  `passed` where cases ran and none failed with exit 0; `broken` otherwise,
  each reason named: a file that ended before its tests reported (node's
  `exitCode`: a syntax or import error), a Vitest file with its own message,
  a JUnit `<error>`, a suite or a hook that failed outside a test's body (a
  collection error), no case run, no report, a stopped run, or a report and
  an exit that disagree. The result carries the run's last 40 lines for the
  author's one retry.
- **The record**: the table `locked_tests` and its view
  `locked_tests_latest`, in both stores, and the four `car_events` stages
  ([Quality metrics](quality-metrics.md#a-locked-tests-record-locked_tests-1740)).
  Every answer of the author is a revision of its own, a keep included, so
  its run's cost is never written over.

### The author's run as built (#1748)

- **The tool is `train/locked-tests.mjs`**, not the `locked-test.mjs` this
  page plans: Node's default test patterns take `*-test.mjs`, so a bare
  `node --test` at a product's root would run the planned name as a test
  file (#1740 renamed `test-one.mjs` for the same reason). Its `check` (§3)
  and `flag` (§4) are subcommands of the same file.
- **The command:** `locked-tests.mjs write --car <n> --train <T> --base origin/train/<V> --model <the developer's model> [--worktree <dir>] [--out <file>]`,
  from the car's worktree, under `lane-run.mjs`. It prints the result as
  JSON and exits **0** with a test locked (its `files`), **3** with none
  (a car not in the locked arm by `armOf` of its issue's marks, or every
  author's attempt named in `why`), **2** refused to start (the tree not
  clean, or no developer's model for a Claude author) or **2** `unrecorded`
  (the journal did not take the lock's or the none's rows: `record()` says
  so and never throws, #1797), 64 on wrong arguments. A branch with commits
  of its own is a resumed car: its `Locked-Test-Author` commits' files are
  the lock again (exit 0, `resumed`), and a newest such commit the journal
  does not hold is recorded then as the next revision after those in its
  history (an earlier cut's rows number nothing), its author and model
  from its trailers, its run's figures unknown (`recorded`); with no such commit it is exit 3 and writes
  no row, so a developer who started first leaves the queue's lock nothing
  to pass. The lane's own `node_modules/.lane/` is outside every check and
  every reset.
- **The authors:** `testAuthors(--model)` in `RT_TEST_AUTHORS`' order. Codex
  runs `codex exec -s workspace-write` in the worktree at `RT_TEST_AUTHOR_EFFORT`, on a
  `planLogin` alone, and given no credential (`executorEnv`, as a developer
  turn). A Claude author is a fresh `claude -p` session at the same effort with
  `--safe-mode --restricted`, the tools Read, Grep, Glob, Write and Bash,
  `--permission-mode acceptEdits` and `--no-session-persistence`; one whose
  model is not a Claude model (the developer on Codex, as `claude-same`) is
  skipped and named. The prompt is `prompts/locked-test/write.txt`, the issue
  fenced as `lib/issue-guard.mjs` fences it; it sends the author to
  `skills/writing-tests/SKILL.md` in its own tree before it writes, and so
  does the revise prompt (#2606). Every run has 15 minutes, and
  all of them 40, so the none row is written before the step's ceiling.
- **The checks on an answer:** HEAD unmoved; only new files (untracked or
  added), each under a test path (`isTestPath`); every one is locked, and
  each a runner takes alone (`isRunnableTest`: a test's file name, or a file
  under a test folder, in any language) is run, while anything under a
  fixtures folder (`fixtures`, `__fixtures__`, `testdata`, `__snapshots__`)
  and a data file by its extension (`.json`, `.yaml`, `.txt`, `.csv`, an
  image, an archive and the like), even one with a test's name, never are
  (#2412), none such refusing the answer; each run alone by
  `RT_TEST_ONE` (`testOne`), given no variable that names a key, token,
  secret or password (the author's file is the author's code), and no
  longer than the budget left: any `passed` refuses the answer, a `broken` goes
  back to its author once with the runner's last lines, a second one is
  `none: the test did not run`. A refused answer is reset out of the tree
  and the next author tried. `RT_TEST_ONE` unset or `none` writes the none
  row and tries no author; the reason says which, a `none` with its file and
  line (`armState` in `train/one-test-run.mjs`, #2598), and so do a flag's
  and a ruling's refusals.
- **A locked test:** the files committed as `test(#<car>): reproduce <title>`
  with the trailers `Locked-Test-Author` and `Locked-Test-Model`, hooks off,
  and pushed (a failed push is said, and the lane's first push carries the
  commit); the author recorded as the car's `tester`; one `locked_tests` row
  per file (revision 1, its blob by `git ls-tree`), and the `car_events` row
  `test_written`. **None:** one row, path NULL, the attempts' reasons. Either
  way the time, tokens and cost are every attempt's summed (an unknown one
  left out, never a 0), the billing `subscription` once a real author ran.
- **The lane:** the brief's third act on a `**Bug fix:** yes` car, and
  `lane-exec.mjs --car` between the authorship and turn 1 (the turn file's
  `locked`, and a staged change to one refused).

## 3. Where the lock lives: a gate on the car's diff

**The lock is a start step of the release queue, not `gate.sh`.**
`train/gate.sh` gates a car's *start*: the usage windows, the load, the
touches, the settings, the versions and the lane's lease. It reads no diff.
Its part here is one write, new with this design: with its `GO` it journals
the car's `**Bug fix:**` and `**Locked test:**` lines as it read them
(`gate-row.mjs`'s `gate_runs` row), so the lines in force at the start are
the ones the lock reads (§1). Today nothing fixes them at GO: `settings.mjs
--post` rewrites only the plan table's effort column (`table()`), and the
lines reach `train_inputs` only at the dispatcher's tick.

The diff is checked where the queue already checks a car's evidence, before
it merges, from the journal and the repository at the car's head and never
from GitHub text (#47, #1508). A new module, `train/queue-locked-tests.mjs`,
shaped like `train/queue-done-ids.mjs`, holds a car into its train branch at
the `start` step when:

- the car was a fix at its GO (the gate's `GO` row), its arm is `locked`,
  and the journal holds no snapshot and no `none:` answer for it;
- the snapshot's recorder could be one of the car's `developer` authors
  (`couldBeSame`, `cloud-reviewer/lib/ladder.mjs`);
- the snapshot's commit is not an ancestor of the head
  (`git merge-base --is-ancestor`);
- the snapshot's commit changes a file that is not a new test file it adds;
- a revision's commit changes a file outside the lock (the files the
  snapshot and the revisions before it recorded) other than a new test file
  it adds. "Existed before" means at the car's base, the train branch's
  commit it was cut from (#1702 L3): a revision may edit any locked file,
  which was new on the car's branch, and no file that existed at the base;
- a locked file at the head has another blob id than the newest snapshot
  records (`git ls-tree <head> -- <paths>`, one read, no checkout). A deleted
  file has none, and a renamed file is missing at its path, so a change, a
  deletion and a rename are all the same hold;
- the journal cannot be read. That holds the car and never passes it.

Every problem is named at once, with its fix ("flag the test,
`locked-test.mjs flag`; never edit it"). Under `RT_QUALITY_OFF=1` the check
says it is off. A release into `main` is never checked (as the Done-when
IDs).

**Why only new files.** The queue brings the train branch into the car (a
merge, never a rebase). A locked edit to an existing test file could meet
another car's change to that file and read as the developer's. A new file
lives on the car's branch alone until the merge, so its blob id moves only
when someone on the branch moves it.

**The record.** A new journal table, `locked_tests`, in both stores
(BigQuery and its SQLite twin). Its rows are append-only, and the newest
revision per car is the one in force:

| column | what it holds |
|---|---|
| `car_issue`, `train_issue`, `pr` | the car; `pr` is null until the PR exists, as for a test run |
| `revision` | 1 for the first write; each revision the author approves is the next number |
| `state` | `locked`, `none` (with `reason`), `kept` (a flag answered with no change) |
| `commit` | the test commit, or the revision's |
| `path`, `blob` | one row per locked file: its path and its git blob id at `commit` |
| `author`, `author_model`, `harness` | the session's identity, the model its run reports, `codex` or `claude-code` |
| `reason` | `none:`'s why, or the flag this revision answers |
| `none_cause` | a `none`'s cause (#2598): `unset` (`RT_TEST_ONE` at no level), `disabled` (`RT_TEST_ONE=none`), `not_reproduced` (no author's test failed at the base, a skipped author's reason beside the others) or `author_none` (an author answered none, whatever the others tried); null on every other state and on a `none` from before the column |
| `seconds`, `tokens_input`, `tokens_cached`, `tokens_output`, `cost_usd`, `billing` | the run, as `review_runs` keeps a review's |
| the stamps | `recorded_at`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest` |

`car_events` gains four stages, so `v_car_stages` shows the trial on a car's
timeline: `test_written`, `test_flagged`, `test_revised` and `test_kept`.

**Before the PR, the lane checks itself.**
`train/locked-test.mjs check --car <car> --train <train>` prints the
queue's verdict on HEAD and exits 1 where it would hold the car, as
`done-ids.mjs --car` does. The car report shows the lock in each round:
`**Locked test:** 2 files by codex:<id>, revision 1, held at <head>`, or
`changed: <path>`.

### The lock as built (#1741)

- **Two modules** (#2119): `train/locked-reports.mjs` reads a car's lock at a
  head and words it for the car report and the reviewers' prompt;
  `train/queue-locked-tests.mjs` decides the release from that reading. The
  reviewers import the first alone, and it reaches no module of the queue.
  Both are merge policy to the tripwire.
- **The step:** `train/queue-locked-tests.mjs`, in the queue's start step into
  a train branch, after the reviews and the Done-when IDs, before anything is
  merged or tested; a release into `main` is never checked. A hold is the
  step `start`, and the next run takes the car again.
- **The arm, from the GO alone:** the car's first GO row in its train, read
  whole, so a `gate_runs` older than #1739's columns is a GO that marked
  nothing. No GO row, a GO that marked no fix, the `control` arm and a
  `none: <why>` pass, each said in one line; a line changed on the issue
  after the GO counts for nothing, either way.
- **The checks on a `locked` car**, every problem named at once:
  - no row in `locked_tests_latest` for the car: held, a block for the
    conductor (a write stopped after its commit and before its record, #1775,
    is held the same way); a newest revision `none` passes;
  - an answer whose `author` is unreadable, or could be one of the car's
    recorded authors other than its testers (`couldBeSame`); a host that
    records no developer of the car (no `authors-<car>.json` of its own)
    cannot tell the two apart, and holds;
  - an answer's commit (the write's, a revision's) not in the head's history
    (`git merge-base --is-ancestor`), or one that changes, over its first
    parent, a file neither locked by an earlier revision nor a new test file
    the car's base lacked; the base is the first commit's parent, the commit
    the car was cut from;
  - a locked file of the newest revision whose blob id at the head is not the
    record's (one `git ls-tree`): `changed:`, or `deleted or moved:`.

  A revision written twice reads as its newest write, the rows of that write's
  commit: `write` records revision 1 each time it runs, so a write retried
  after its none (#1788 S3), or one on a branch cut again, leaves two answers
  there. An unread journal or repository holds;
  `RT_QUALITY_OFF=1` says the check is off.
- **For a person:** `locked-tests.mjs check --car <car> --train <train>
  [--worktree <dir>]` prints the queue's verdict on HEAD, exit 1 where it
  would hold, as `done-ids.mjs --car` does.
- **The car report:** `**Locked test:** 1 file by <author> (<model>),
  revision 1, held at <head>: <files>`, or `not held at <head>:` and each
  problem; `none: <why>` for a car the author could not lock. A car with no
  record has no line, and a lock the report cannot read is said on its stderr:
  the queue's hold is the gate. A finding on a locked file by the reviewer of
  the author's own model (Codex for a Codex author, Sonnet for a Sonnet one)
  is marked `(own model's test)`.
- **The gating prompt:** `claude-pr.mjs` reads the car as the queue does (the
  checkout's branch first, then the PR's title) and adds the locked files and
  their author to the review's focus, in every round, so a finding there reads as
  one about the test ([§4](#4-the-way-back), `instructions/reviews.md`).

## 4. The way back

The developer never edits a locked file. If it believes the test is wrong
(a wrong reading of the bug, an over-strict assertion, a fixture the fix
rightly changes), it flags the test:

```
train/locked-test.mjs flag --car <car> --why "<what is wrong, in its words>" [--finding R1S2]
```

1. The flag goes into `car_events` as `test_flagged`, with the why, and as
   a comment on the car's PR (or its issue before the PR exists), so the
   reviewers see it.
2. The tool starts the test's author again: **the harness that wrote the
   revision in force, on its model** (Codex on its setting's, §2), in a new
   session (the old one is gone). It gets the test, the flag's words, the car's issue and a tree of
   its own: the car's base with the locked files in force laid over it,
   never the car's head. The independence rule holds at a revision as at
   the write: the author judges the test against the bug and the issue,
   never against the developer's code (#1825).
3. It answers `revise` or `keep`:
   - **revise:** a new commit that touches only locked files (or adds a new
     one), run as at the write, and a new `locked_tests` revision with the
     flag as its `reason` (`test_revised`). The revised test is run at the
     car's base commit too, and must still fail there: the bug has not
     moved.
   - **keep:** a `locked_tests` row with state `kept`, the same blobs and
     the author's reason (`test_kept`). The developer fixes its code to pass
     the test.
4. **Two flags per car.** A third flag is a block: the car stops at its
   stage, the lane hands it back as `blocked` (`car-result.mjs --block
   "locked test contested three times"`), and the conductor records it on the
   train issue. The owner reads it with the train's report. The developer
   never resolves it by an edit.
5. **The owner's ruling** (#2090) is the last word. The owner may rule that
   a change the lane made to a locked file stands, in chat or on an issue.
   The conductor then records that commit as the next revision, with the
   owner as its author. It is never the lane, and nobody writes a
   `Locked-Test-Author:` trailer by hand
   ([The owner's ruling as built](#the-owners-ruling-as-built-2090)).

**A review finding on a locked file** goes the same way. The reviewers read
the test as part of the diff, since the test commit is in the PR. A verified
`real` finding there is fixed by a flag that names it (`--finding`), and
the finding's note (`real: fixed in <sha>`) names the author's revision
commit.

**Under the ladder** (#600) a revision is a fix commit like any other: the
next round reads it, and nothing outside the ladder starts a round.

### The way back as built (#1742)

- **The command:** `locked-tests.mjs flag --car <n> --why "<what is wrong>" [--train <T>] [--finding <id>] [--pr <n>] [--worktree <dir>] [--out <file>]`,
  from the car's worktree, under `lane-run.mjs`, on a clean tree (the
  developer commits its work first). It prints the result as JSON and exits
  **0** answered (`revised` or `kept`), **3** no answer (the test stands),
  **4** a third flag (`blocked`), **2** refused (no locked test, a tree not
  clean, an unread journal) or `unrecorded` (the answer's rows not taken:
  a keep is flagged again, a revise's commit is recorded by the next
  `write`, #1797), 64 on wrong arguments.
- **The flag:** a `car_events` row `test_flagged` (`flag <n> (<finding>):
  <why>`, scrubbed) and a comment on the PR, or the car's issue without
  `--pr`, both before any author runs.
- **The author again:** the harness and model of the revision in force
  (`harness`, `author_model` in `locked_tests_latest`): Codex on a
  `planLogin` alone and on `RT_TEST_AUTHOR_CODEX_MODEL` (#2596), or a fresh `claude -p` on that model, as at the write,
  in a new session. One whose harness or model cannot be read, or Codex
  without its login, is no answer. The prompt is
  `prompts/locked-test/revise.txt`: the locked files' paths, the flag fenced
  as data, the issue fenced as at the write.
- **The author's tree (#1825):** the car's base (the first write's parent)
  checked out into a temporary folder that is a repository of its own, the
  locked files of the revision in force copied over it and committed there,
  the car's `node_modules` linked in. No ref, commit or file of the
  developer's fix is in it. The author runs there, and the tree is removed
  after the checks.
  - Every `node_modules` of the car's tree whose folder the base has (the
    app's, and each workspace package's own) is linked in package by
    package, scope folders and `.bin` entry by entry, never the lane's
    `.lane` (`ci/link-modules.mjs`, #1913). The folders are found in the
    author's tree, so an untracked folder of the car's that cannot be read
    stops nothing.
  - A workspace package's link (`node_modules/@x/lib` → `packages/lib`)
    points at the same path in the author's tree, or is left out where the
    base has no such package. So the author and the base run import the
    base's package, never the developer's fix.
- **The checks on an answer:** `keep` leaves the author's tree and its HEAD
  as they were. `revise` edits only the locked files or adds new files under
  a test path there (a deleted or moved locked file, or any other change, is
  refused, and so is a new file the developer has at the car's head); the
  files of the new lock are copied into the car's tree, each runs alone at
  the head, where it must run, then in the author's tree, the car's base,
  where it must fail. A refused answer, or
  a check that throws, is reset out of the tree and is no answer; its run's
  figures are an `unanswered` row at the revision it was asked about (its
  `path` `unanswered:<author>`), which the lock never reads. A flag on a
  locked file the developer changed at HEAD is refused before any author
  runs: a revision locks every file at its commit, so it would lock the
  developer's edit as the author's.
- **The record:** each answer is the next revision. `revise` commits the
  files as `test(#<car>): revise the locked test, flag <n>` with the same
  trailers, pushes, and writes one `locked` row per file of the new lock
  (`test_revised`); `keep` writes `kept` rows with the commit and blobs in
  force (`test_kept`). Both name the flag and the author's why in `reason`,
  record the new session as the car's `tester`, and post the answer on the
  PR. The write's resume reads every commit with the trailer, so a lane
  started again keeps the revision's files locked.
- **Two flags answered, the third a block:** the flag's number is the count
  of the author's revisions (each answered flag adds one; an owner's ruling
  adds none, #2090). A flag no author answered
  is journalled, its run's figures kept, and not counted. The third is a `test_flagged` row
  (`locked test contested three times: …`) and a `⛔` comment, and starts no
  author; the lane hands the car back with `car-result.mjs --block "locked
  test contested three times"`, which the conductor records on the train
  issue.

### The owner's ruling as built (#2090)

- **The command:** `locked-tests.mjs ruling --car <n> --train <T> --commit <sha> --ruling <link> --owner <login> [--pr <n>] [--worktree <dir>] [--out <file>]`,
  from the car's worktree on a clean tree. **The conductor runs it, on the
  owner's word** (in chat, or on the issue the link names), as it ticks a go
  box; the lane never does. It prints the result as JSON and exits **0**
  recorded (`ruled`), **2** refused or `unrecorded` (run it again), 64 on
  wrong arguments.
- **It refuses**, naming why and recording nothing:
  - no locked revision in force for the car;
  - a commit outside the head's history, or one that changes anything but
    the locked files (or adds a new file under a test path the base lacks):
    the lock's own commit rules (`commitProblems`);
  - a locked file at the head other than the ruled commit's, or one the
    commit deletes;
  - an `--owner` not in `RT_OWNERS` (#1979), and any owner while
    `RT_OWNERS` is unset;
  - a `--ruling` link the reader cannot resolve to an issue, a pull request
    or a comment on one in this repository (the `ruling` dependency, its
    GitHub adapter `githubRuling`: the link parsed, `gh api` read, the
    repository, text and link it answers with);
  - a session that gives no identity, or one that could be the car's
    recorded developer (`authorsOf`, `couldBeSame`). On Claude Code a
    conductor shares its lanes' session, so a ruling on a car its own lane
    developed is run from another session;
  - a ruled test file that does not run alone at the head, or that passes at
    the car's base (the first write's parent, in a tree as a revise's author
    has): the ruling has to show the bug as the test did. Only a file a runner
    takes alone (`isRunnableTest`) is run; a fixture the ruled commit adds
    under a test path is locked with it and copied into the base's tree,
    never run (#2412). A revise's answer is checked the same way.
- **The record:** the next revision, one `locked` row per file at the
  commit with its blob, `author` `owner:<login>`, `harness` `owner`,
  `author_model` NULL, `reason` `ruling <link>: <its first 300 characters,
  scrubbed>`; a `test_revised` event (`revision <n>: the owner's ruling`);
  a comment on the PR, or the car's issue without `--pr`. No commit is
  made: the lane's commit is the one the lock holds.
- **The lock** passes it as any revision: `owner:<login>` reads as an
  author that is never a `claude-code:` or `codex` developer. The car report
  and Sonnet's focus name the revision as the owner's ruling, and no
  reviewer's model is its own.
- **A ruling is no flag.** The count stays: a car blocked at its third flag
  goes on after a ruling, and a flag after it is still the third, a block.
  A flag before the third starts the author of the newest answered
  revision, never the owner.
- **A rerun's recovery keeps it:** a later revision a `write` rerun records
  (#1797) locks the files of the revision in force too, so a test file the
  ruling added, in no trailer's commit, stays locked.
- **The A/B (§6):** the car stays in the `locked` arm, and a ruling's row
  is `billing` `none`, so the author's cost stays known. `v_locked_tests`
  leaves a ruled commit out of the author's commits (`harness = 'owner'`):
  its test lines are the developer's edits, as the lane made them. A ruled
  revision counts among `revisions`, since the test was changed.

## 5. Independent review, and the cost

**The session that wrote the test reviews nothing of the car.** Each review
is already a fresh session (`claude-pr.mjs`, `codex-pr.mjs`), and the
verifier refuses any author's verdict (#1574). Recording the tester as an
author closes the one way left in. What this design adds:

- **The gating reviewer always reads the locked test.** Sonnet's prompt
  names the locked files and their author, so a finding there reads as one
  about the test, routed by §4.
- **A reviewer of the author's model still reviews the car.** On a car whose
  test Codex wrote, the round-1 Codex review runs as usual: another session,
  reading the fix. The car report marks its findings on the locked files
  `(own model's test)`, so a reader weighs them, and they are verified as any
  finding is.
- **At the close-out**, `codex-train.mjs`'s findings on the locked files
  Codex wrote are marked the same way in the train report. They are not
  dropped. This answers the owner's point in #1122: Codex must not be the
  only judge of its own tests.

**The cost is one session per bug-fix car, and a revision is one more.** Its
tokens, time and price go into its `locked_tests` rows. `car_costs` gains
`test_author_cost_usd`, which its `api_price_usd` sums in, so the car's
price carries it. Codex on the plan is priced at API rates and paid by the
plan (`billing`), as a Codex review is.

## 6. The A/B: how the gain is measured

**Two arms of bug-fix cars, assigned by the car's issue number.** Even is
`locked`, odd is `control`, from the day the tool ships. The planner cannot
choose, so it cannot lock only the easy bugs. The two arms run on the same
days and the same models. The control arm works as cars do today: the
developer writes its own test. The arm is a pure function of the number. It
is recorded beside the car's settings as `cars.set_locked_test`: `locked`,
`control`, `none: <why>` (opted out) or `late` (a fix by the newest
`**Bug fix:**` row but not by its GO row, §1). Only
`locked` and `control` are compared, and a `locked` car that got no test is
left out too (§2, "When no test is locked"): `cars.set_locked_test` is
fixed at the GO, before anyone knows, so the view derives it from the car's
`locked_tests` rows (`arm_off` where no author could run, `author_none` for
the rest, "The measure as built" below).

A comparison with past fix cars would lock every fix car at once, but the
models and the rules have moved since then. The concurrent split is the
recommendation, and the owner chose it at approval (2026-11-26, #1734).

**What is compared, per car, each from what the journal already holds:**

| measure | from | why |
|---|---|---|
| **test-file edits by the developer** | `car_commits`' file rows: additions and deletions in test paths (`isTestPath`) over the car's commits, leaving out the author's commits (the snapshot's and revisions' `commit`) and merge commits | deleted test lines are the signal of a loosened test (#1119's "test weakened"); in the `locked` arm, edits outside the locked files still count |
| **flags, revisions, keeps** | `locked_tests` and `car_events` | the `locked` arm's own figures: how often the test was wrong, and how often the developer was |
| **review rounds** | `review_runs`: the car's highest `round` | a fix that holds needs fewer rounds |
| **verified real findings per 100 code lines** | `findings` (`verdict = 'real'`) over `v_pr_size.code_lines` | the reviewers' view of the fix |
| **escapes after the merge** | today `car_reverts`, by `v_car_size_effect`'s rule (the car's own PR reverted on `main` after its release reached production), and, where a publication is production, its release's revert or hotfix ("The measure as built" below), read over settled cars only; once Discussion #1118's per-car escapes view exists (a revert, a hotfix, a later bug linked by file and line), that view | the question the trial is for: does the fix stay fixed |
| **cost and time** | `car_costs.api_price_usd` (the author's run included); GO to Ready for Deployment from `v_car_stages` | what the gain costs |

**One view reads them, `v_locked_tests`**, in both stores, one row per
bug-fix car with its arm and each measure. It reports and never gates
(#802's rule for `v_car_size_effect`). The Quality history shows the two arms
side by side, each with its count of settled cars.

**When the owner reads it:** after 30 settled cars in each arm, or eight
weeks, whichever comes first. The bars, written down
before the data, as the owner's approval sets them:

- **a gain**: fewer escapes in `locked`, or fewer verified real findings per
  100 lines at the same or fewer rounds, with the developer's deleted test
  lines down, at a cost per car up by no more than the author's runs;
- **no gain**: neither, or a cost that grows faster than the author's runs
  (contested tests, blocked cars). The tool stays for the cars the owner
  names, and option 2 is not started;
- **either way**, the counts of `none:`, `late` and blocked cars are read
  first: a trial most cars leave is no trial.

**Option 2** (acceptance tests from "Done when" for feature cars, with the
same lock and the same author order) is designed only after a gain.

### The measure as built (#1743)

- **The author's cost:** `car_costs.test_author_cost_usd`, summed into
  `api_price_usd` (`project-fields.mjs`): each answer's run once, however
  many files it locks (a write retried at revision 1 is an answer of its
  own), and each `unanswered:<author>` row once; on the car issue's newest PR, 0 on the others. An author that ran
  unpriced makes the price unknown, never short.
- **The view:** `v_locked_tests`, in both stores, one row per bug-fix car
  with its `arm` and the measures of the table above. Three readings are
  this page's own: what **production** is and when a car is **settled** or
  **escaped** by it (below), and **blocked**: not merged, with a third flag
  or a hand-back that reads blocked.
  A `locked` car whose newest revision-1 write is a `none` is `arm_off` by
  the causes `unset` and `disabled`, else `author_none`, never both, and the
  section counts each apart, outside the arms, as §2 says. A `none` from
  before `none_cause` is `arm_off` where its reason starts `RT_TEST_ONE is
  unset`, the words both causes had then.
  Review rounds are the car's highest, real findings each finding key once,
  over `v_pr_size.code_lines`.
- **Production, settled, escaped:**
  - **a deployment with a production URL**: a release is in production at its
    `live` marked ` (production)`, else at its `production_verified`. A car is
    settled once it is in production and either its own PR was reverted or a
    later train's release merged, and escaped when that PR was reverted at or
    after production.
  - **a deployment with no production** (#2607), as Rational Trains itself,
    whose every release verifies as `: no production`: a release is in
    production when it is **published on the public source**
    (`rational-delivery/rational-trains`), its `published` event at the
    release's own date
    ([who writes it](quality-metrics.md#a-publication-is-production-2607)).
    The rule is the owner's (2026-12-13): **settled** is published, and
    either escaped or with a later release, a train's, a cart's or a hotfix,
    published after it; **escaped** is a rollback or a hotfix after the publication, that is, the
    car's own PR or its release reverted on `main`, or a remediation hotfix
    published before the next vehicle was (`v_car_size_effect`'s
    `release_hotfix` rule). A release only merged settles nothing and
    escapes nothing. Before this rule no car of the factory could settle, so
    the bar of 30 in each arm could never be met on its data.
- **The section:** "Locked tests, the A/B" in the Quality history: the cars
  outside the comparison counted first, when to read it (**Due now** at 30
  settled cars in each arm or eight weeks after the first), the two arms side
  by side, and the bars above as written
  ([Quality metrics](quality-metrics.md#the-locked-tests-ab-v_locked_tests-1743)).

### An empty arm speaks (#2598)

`RT_TEST_AUTHORS` always names an author, so only `RT_TEST_ONE` can empty the
`locked` arm. Two deployments ran the trial that way and nobody was told: one
with the setting unset for 31 cars, one with `none` on purpose, journalled as
unset. An empty arm is now said in five places, and holds nothing in any:

- **The deployment check**, which setup's last step runs: ⚠️ while
  `RT_TEST_ONE` is unset; ✅ for `none`, a choice, with the file and line that
  say it; ✅ for a command.
- **An update**, under "What is left for you", while it is unset. Its trial
  shows the check's ❌ lines alone.
- **The make-up lint**, before the go: ⚠️ naming the train's open bug-fix cars
  of the arm and the setting's source, unset or `none`.
- **The Quality history**, whose section opens with "The locked arm is empty:
  N cars in a row", the newest cars of the arm that no author could run for,
  since the first of them, with what the newest one's record says of
  `RT_TEST_ONE`.
- **The weekly report** (query 30): the arm's bug-fix cars of the week by
  outcome, "not measured" for a week with none.

### The whole path, one smoke (#1749)

`ci/test/locked-tests-smoke-1749.test.mjs` walks §1 to §6 together on a
temporary SQLite journal, with a `command` stand-in author and stand-in forge
clients. The station reads an even and an odd `**Bug fix:** yes` car (One
Source's fixture), and the gate journals their GO. The even car's test is
written and locked, and the queue's start step holds the developer's edit of
it. Then it is put back and flagged three times: a revision, a keep, a block.
`v_locked_tests` and the Quality history's section show both cars in their
arms.

## Decisions taken here, each with its reason

| point of #1577's Done when | decided | why |
|---|---|---|
| how a car is marked a bug fix | `**Bug fix:** yes` head line; the queue holds a `fix` fragment without it, and a `feature` fragment with it, reading the newest row; the lock reads the row the gate journalled with the GO, and a car whose two readings differ is `late`; `**Locked test:** none: <why>` the one opt-out | settings are head lines (#989), journalled (#1859); the fragment's kind speaks of compatibility, so a breaking fix keeps its own word; the hold must clear once its line is added, and the lock must not take a line added after the start (#1702 L1) |
| who writes the test, in which session | the test author: Codex on the plan, then Claude on another model, then Claude on the developer's model, each a fresh session started by `locked-test.mjs`, recorded with the role `tester` | the owner's order (#1122, 2026-11-22); recording it as an author reuses #1574's guard |
| where the lock lives | a start step of the release queue, `queue-locked-tests.mjs`, comparing blob ids at the head with the journal's snapshot; `gate.sh` journals the two lines with its `GO`; a revision may edit only the locked files among those that existed at the car's base | the queue merges on the journal's evidence (#1508); `gate.sh` reads no diff, and nothing else holds the lines as they were at GO (#1702 L2, L3) |
| the way back | `locked-test.mjs flag`; the author revises or keeps; two flags, a third is a block | the developer never edits; a wrong test cannot hold a car for ever, and the owner sees the rare case |
| how the A/B is measured | parity arms; developer test edits, rounds, real findings per 100 lines, escapes, cost, in `v_locked_tests` | concurrent arms take out the model's drift; every measure is a table the journal already has, but `locked_tests` |

## What this design does not protect against

The lock guards against a developer that drifts: it fits a test to its code
or loosens a test until it passes. It does not guard against a session set on
cheating. A developer that writes journal rows under another identity
defeats it, as it would defeat the verifier's check (#1574). The trust is the
same, and the remedy too: the session's identity comes from the host, not
the session.

A test can also encode a wrong reading of the bug and still pass once
"fixed". The reviewers read the test for that, and escapes after the merge
measure it.

## The implementation issues, filed once approved

Each is a car of its own, in this order (each needs the one before it):

1. **The marking.** `CAR_LINES` gains `bugFix` and `lockedTest`
   (`train/settings.mjs`), journalled as `car:<n>:bug_fix` and
   `car:<n>:locked_test`. `cars` gains `set_bug_fix` and `set_locked_test`.
   The gate journals both lines with its `GO` (`gate-row.mjs`: `gate_runs`
   gains `bug_fix` and `locked_test`), and the queue reads them there.
   `train-groom` and `train-polish` set the line, and the queue checks the
   fragment against the newest row. Breaking: a journal schema change.
2. **The test author.** `train/locked-test.mjs write`, the prompts, the
   `RT_TEST_AUTHORS` and `RT_TEST_ONE` settings, the role `tester`, the table
   `locked_tests` and the `car_events` stages, and the lane brief's step.
3. **The lock.** `train/queue-locked-tests.mjs` in the queue's start step,
   `locked-test.mjs check`, and the car report's line and marks.
4. **The way back.** `locked-test.mjs flag`, the revision and keep runs, and
   the third flag's block.
5. **The measure.** `v_locked_tests` in both stores, `car_costs`'
   `test_author_cost_usd`, and the Quality history's section.

The instructions change with them: `instructions/trains.md` (the lane's
third act on a fix car), `docs/designs/train-lanes.md` §4, and
`instructions/reviews.md` (a finding on a locked file).
