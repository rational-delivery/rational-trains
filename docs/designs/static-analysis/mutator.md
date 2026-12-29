# Static analysis: mutator (the mutation score of the changed files)

> **Status:** built · **Issue:** #744, #2232 (the whole code, a share a night), #2233 (its nightly ledger), #2604 (the mutation profile)

**Status:** the collector exists since #744 (train #749, 0.7.20), in
**`report`** for the system's own code
(`ci/static/system-baseline/mutator.json`), and **report-only**: its adapter
exports `REPORT_ONLY`, so a baseline in `enforce` is refused. A mutation score
is reported for two weeks before any gate (#690); the gate, and its
suppression list for equivalent mutants (`?? 0` to `|| 0` on a count that is
never 0), are a later car of #690.

One of the tools of [Static analysis](../static-analysis.md), which has the
rules every tool follows, and the second that
[waits for the tests](../static-analysis.md#a-tool-that-waits-for-the-tests-741),
after [crapper](crapper.md). This page has what is mutator's own.

## Why it exists

Coverage says a line ran; mutation says a test would notice it change. The
tool changes one token at a time (`+` to `-`, `>` to `>=`, `===` to `!==`,
`0` to `1`, `??` to `||`, a `!` deleted) and runs the tests: a mutant the
tests fail on is **killed**, one they pass with **survived**, and a site on a
line no test ran is **uncovered** and never run. The trial (#551) found real
gaps both ways: on the first product, empty-input normalisers no test feeds;
on the system, `lib/maintainability.mjs`'s `add`, whose `+` to `-` no test
notices. The tool is Robert C. Martin's
[mutator](https://github.com/unclebob/mutator), pinned by commit in the
runner image beside crapper
([#742](../cloud-reviewer.md#the-runner-image-carries-crapper-and-mutator-742)).

## What it counts

| name | what | held? |
|---|---|---|
| `mutant-survived` (a rule) | one finding per surviving mutant, at its file and line, its description the mutation and its function (`> -> >= in isPositive`) | no: report-only |
| `files` (a metric) | the changed source files mutated to the end | no |
| `files_skipped` (a metric) | the changed source files not mutated to the end: the one the limit stopped and every one after it, one whose tests failed before any mutant, one no lane test can run | no |
| `sites` (a metric) | every mutation in the finished files, uncovered ones included | no |
| `killed`, `survived`, `uncovered` (metrics) | the mutants of the finished files by outcome; `uncovered` absent when they have no site | no |
| `caught`, `unviable`, `timed_out`, `skipped`, `failed`, `sample`, `complete`, `baseline` (metrics, #2604) | [the mutation profile](../product-seams.md#the-mutation-profile-2604) in mutator's words: `caught` is `killed`; mutator names no mutant unviable, timed out, skipped or failed, so each is 0; `sample` is `changed`, or `share` in the whole-code mode; `complete` is false where `files_skipped` is above 0; `baseline` is `failed` where tests failed before any mutant and no file finished | no |
| `score_pct` (a metric) | the profile's score, so absent for a run the limit stopped short; `uncovered` is an outcome of its own beside the six and never enters it | no |

The description reaches the report page beside its file and line by #751;
`static-verdict.json` and the journal's rows keep counts and metrics only.

## Which files

- **The source files changed since the coverage build's base**: the
  changed-lines context of the run (`ci/changed-lines.json`, written by
  `ci/changed-lines.mjs`: the nightly's diff against `main` 24 hours before,
  or a wrapper's `--coverage` run against its merge base). Its **`paths`**
  list (#744) names every file of the new tree the diff touches, a file that
  only lost lines and a rename's destination included, a pure rename too; a
  deleted file never. An older context without `paths` is read by its line
  ranges' files.
- **Within the measured scope**, crapper's own (`measuredSources()`): the
  system's `tsconfig.json` scope in its own repository, the app's coverage
  scope in a product; test files, fixtures, generated files and `.d.ts` left
  out.
- **None with a mutation site** (constants alone, #2589): not applicable too,
  no reading being due, once every changed file was run to its end.
- **None**: **not applicable: no source file changed since `<base>`**. A run
  with no changed-lines context, or one whose context has no base, reads not
  applicable too, with that reason; a run with no coverage reads **not
  applicable: no coverage on this run**, as every after-tests tool does.

## How it runs

1. **A copy of the tree under `ctx.tmp`**, never the tree: every file copied
   as a real file (mutator's overlay copies a module that imports the mutated
   file only when it finds it as a file), each `node_modules` linked, `.git`
   and a nested checkout left out. `stage()` from `crapper.mjs` writes the
   lanes' LCOV, merged per file, into its `target/coverage/lcov.info`.
   mutator writes `.metrics/mutate/` and its overlays,
   `target/mutation-workers/`, there; the tree is byte for byte as it was.
2. **One `mutator` process per file**, in the files' order:
   `mutator --root <copy> --use-existing-coverage --max-workers <n> --test-command <command> <file>`.
   `<n>` is the run's own workers (`VITEST_WORKERS`, at most the cores),
   never mutator's default of one per core.
3. **Every test that can notice the file** (#551: a narrower command than the
   coverage behind it read 36.8% as a false 10.5%), chosen by
   `ci/covering-tests.mjs` (#750), with the test tiers' always and trigger
   globs. The system's: `node --test --test-concurrency=1 --import
   ./lib/test-names.mjs <files>`, so each mutant's worker runs one test file
   at a time; a file no lane test reaches runs with the whole lane suite, as
   any doubt does, never with node's own search for tests. The product's
   Vitest app: `vitest related <paths> --run --maxWorkers=1` from the app's
   folder (`vitest run` when the choice is the whole suite). Never mutator's
   default `npm test`, which the system's repository does not have.
   **The reach map narrows them** (#2232): the system's choice reads the
   machine's `<state folder>/test-reach.json` (#1511) as a car's selection
   does (#1512), so an unbounded lane test (one that lists a folder or builds
   a file's name) that the map bounds, and that neither the file nor anything
   changed since the map's commit reaches, is left out of that file's command.
   What changed counts the working tree too (an uncommitted edit, an untracked
   file), since that is the tree mutator copies. The reason says how many
   distinct tests were left out and from how many files
   (`the reach map of <commit> skipped 3 unbounded tests (for 40 of 52 files)`),
   or `reach: no map (…)` where there is none, and every unbounded test runs.
   A file the map leaves with no test at all is chosen again without the map
   (#2474), so it keeps the unbounded tests it had before the map, never the
   whole lane suite.
4. **The system's tests run as its lanes do**: with the lane's
   `RT_TEST_REAL_TOOLS` (`pnpm` when it is unset or empty), so a test the lane
   enables runs here too, and with `NODE_OPTIONS=--preserve-symlinks
   --preserve-symlinks-main`: mutator links the files it does not copy, and
   Node would otherwise follow a linked test back to the copy's unmutated
   files, as would every script that test starts. A product's Vitest gets
   neither: its pnpm tree resolves by real paths.
5. **The snapshots, read strictly**: every `.metrics/mutate/**/*.edn`
   (`{:outcomes {...} :forms [...]}`, by `ci/static/edn.mjs`), the file's own
   forms summed, each `:survived` outcome a finding at the line its byte
   offset falls on.

## The time limit

`LIMIT_MS` is 300 s, the adapter's own number below the stage's cap (600 s,
#2810): it uses all it is given, 280 of 300 s in every coverage build, so a
higher one would only make the run longer. The adapter keeps 20 s of it
(`RESERVE_MS`) to stop the tests and return, and bounds each file's whole run,
its baseline tests included (mutator gives a baseline no timeout), by what is
left. Once it is reached:

- the file running is stopped, and with it every test it started: mutator's
  own group, each test session mutator starts apart from it (the test command
  records its own), and on Linux every process that carries the run's mark
  (`MUTATOR_RUN_MARK`), a test's detached child included;
- **only the finished files count**; the stopped file and every file after it
  are `files_skipped`, and the reason says where the limit was reached.

A stop from outside the stage (a Ctrl-C, the run's own limit) reaches them
too (rt#823): the adapter records mutator's group beside the test sessions in
its tmp's `groups` file, and the stage kills each recorded group before the
adapter's own, then, on Linux, every process that still carries the run's
`STATIC_RUN_MARK_<run>` name, which the adapter's whole process tree inherits.

On the system's own code most files are reached by nearly the whole lane
suite (#750: 360 of 361 test files, since a test that reads files covers
every file), run one file at a time: the first such file's baseline alone can
outlast the limit, and the run then reads `files: 0` with every file skipped.
That is the honest reading until the covering choice narrows (#690).

**A run it cannot read throws** and reads **did not run**: no LCOV given;
mutator missing (`mutator cannot be started (ENOENT)`), or exiting with
anything but 0, 2 (its baseline failed: that file is skipped, and the reason
names it) or 3; a snapshot of another shape, or a mutant placed outside its
file. It names `mutator` in `FROM_PATH`, so a survey on a machine without it
reads not applicable, `mutator not installed`.

## The whole code, a share a night (#2232)

The stage sees only the changed files within its cap. The whole-code mode
mutates every source file of the measured scope over a pass of nights, outside
the stage, under a coverage build's LCOV:

`node ci/static/mutator.mjs --whole --report <a coverage build's report folder> [--share <nights>] [--night <1 to nights>] [--hours <h>] [--out <file>] [--file <source>]...`

- **The share**: a file's night is its path's SHA-256 modulo `--share` (7 by
  default: the whole code in a week), so a pass mutates every file once and
  never one twice, and a file added or removed moves no other. Tonight is the
  days since 1970 (UTC) modulo the share, so the nights in a row walk the
  pass; `--night` picks one. A night no file falls on reads not applicable.
- **The budget** is `--hours` (8 by default) in place of the stage's cap; a
  limit reached mid-night skips that file and the rest, said as the stage
  says it. A mutator exit the stage would throw on (anything but 0, 2 for a
  failed baseline, or 3) skips that file alone, its exit and first line in the
  reason, and the night goes on. A Ctrl-C stops mutator and its tests.
- **The report**: the result as JSON in `--out` (the stage's findings and
  metrics, and `perFile`, each finished file's sites, killed, survived and
  uncovered), and printed, each file with its survivors under it, the most
  survivors first. The changed-lines context is not read.
- **The manifest** (#2233): `--out` also names the run's `commit` (its tree's
  HEAD), its `share` (`night` from 0, `of`), its `inventory` (the files it
  chose: the night's share, or the `--file`s of it alone), each file
  `completed` or `pending` with its `kind` and `reason` (`limit`: stopped or
  not started by the limit, the stopped one with `givenMs`, the time it was
  given, #2474; `baseline`: its tests failed before any mutant;
  `exit`: another mutator exit; `no-test`: no lane test runs it; `tool`: no
  mutator to start, which leaves every file left pending rather than throwing
  the night away), and `finished`. It is rewritten after every file, so a run
  stopped mid-night still says which files it finished.

### The nightly ledger (#2233)

`node ci/mutation-nightly.mjs --report <a coverage build's report folder> | --no-coverage <why> [--out <file>] [--ledger <file>]`
is the night's mutation run: the scheduled nights run it after the coverage
build of `main`, in its worktree, through the executor's schedule
([Quality metrics](../quality-metrics.md), #2237).

- **A product's own tool** (#2604): where a declaration serves `mutation`
  ([the profile](../product-seams.md#the-mutation-profile-2604)), the night asks
  it, not mutator, for the share of the files its `spec.sources` name, by the
  same `nightOf`, within `RT_MUTATION_HOURS`, and records it as `sample:
  share`. It needs no coverage: neither `--report` nor `--no-coverage` is
  asked for, and the schedule holds it for no LCOV. Its ledger is
  `mutation-ledger-<tool>.json`, the last night's result under `last`. Several
  such tools are each asked, with a ledger and an equal part of the hours each,
  and `--out` has the tool in its name. A tool its baseline, `RT_GATES` or the
  class's policy switches off is not asked, as in any run; with none left, the
  night is mutator's. The answer names no file the tool left, so an incomplete
  share or a timeout has no score, exits 75 and **moves on** to the next share
  (the next pass asks again); a run that broke, or whose unchanged suite failed,
  keeps the share and exits 1. The rest of this section is mutator's.
- **The ledger**, `<state folder>/mutation-ledger.json`: the pass's `share`
  (`RT_MUTATION_SHARE` nights, 7), the `night` the next run takes, the
  `pass`, each finished file of the pass (`done`: its commit, time, counts
  and survivors) and tonight's `pending` files with their reasons. A changed
  `RT_MUTATION_SHARE` starts a new pass.
- **A night** takes the share its ledger names, by the files' paths as the
  whole-code mode places them, leaves out the files of it already done, and
  runs the rest through the whole-code mode within `RT_MUTATION_HOURS` (8).
  It folds the manifest into the ledger only where the manifest is of its
  share and of the tree's commit; any file the manifest does not account, a
  successful exit's included, stays pending (`not reached: …`).
- **The ledger moves on only once every file of the share is done**: then
  `night` goes to the next share, and after the last one the pass is
  recorded (`passed`: its files and survivors) and a new one begins. A night
  stopped part way keeps its finished files; the next night runs only the
  rest of the same share, never another. A manifest a stopped launcher left
  behind is folded at the next start, and the ledger saved before anything
  else runs.
- **A file too long for a night is left out of the pass** (#2474): the
  night's first file that runs to the limit with nothing finished before it,
  given at least nine tenths of `RT_MUTATION_HOURS` (its `givenMs`; a
  manifest without it is read as given the night), would otherwise come
  first every night and hold the share for good. A file stopped after one
  before it used most of the night stays pending and is tried again. It goes
  into the ledger's `tooLong` with its reason, the night is red, and the next
  nights run the rest of the share past it; the ledger moves on once every
  other file is done. It never counts as done: the report reads it unfinished
  (`complete` false, `tooLong` beside `pending`), the pass's record names it
  (`passed.tooLong`), and the next pass tries it again.
- **One launch at a time**: a night holds the ledger's lock
  (`mutation-ledger.lock`) from its read to its last write; a second launch
  beside it touches neither the ledger nor the manifest and reads `not run`
  (75).
- **Its report**: the share's survivors merged over every attempt at it, as
  JSON in `--out` (`complete`, `perFile`, `findings`, `pending`) and printed,
  each pending file with its reason.
- **Its exit**: 0 the share finished; 75 (not run) where only the limit or
  missing coverage left files; 1 where a file of the share is too long for a
  night or pending for another reason, which the night pushes as red.
- **One machine runs a night**: splitting a night across the executor's
  machines needs a mutation mode of the runner's own run (`run-tests.sh`),
  which is not built; the pass is run in parts by its nights, and a night in
  parts by its attempts.

## Where it is on

- **The system's own repository**: `ci/static/system-baseline/mutator.json`,
  in `report`, beside crapper's.
- **A product** that holds the system as a recorded copy does not read
  `system-baseline/`, so mutator is off there until its own
  `.rational/baseline/mutator.json`, which is #690's to decide.

## Tests

`ci/test/static-mutator.test.mjs`, over `ci/test/fixtures/static/mutator/`
(a small repository whose tests reach their files directly, through a helper,
through a script they start, and through an environment the lane sets): the
snapshot reader and its refusals; the test command, every covering test one
file at a time; the adapter with a stand-in `mutator` on the `PATH` (the
counts, the survivor and its description, the files chosen from the changed
paths, its arguments and environment, the tree byte for byte unchanged); not
applicable and did not run; through the stage, the survivor's place and
mutation on the rendered report and none of it in the journal's rows; a
limit reached mid-run, the first file kept, the next two skipped and no test
process left; a pass of two nights through the whole-code mode, each night its
share alone and every source file once, its survivors per file; the reach map
leaving an unbounded test out of a file it does not reach, and keeping it once
a file it reads changed since the map. Where `mutator` is installed (the runner image), the pinned
tool itself over the fixture: the script's, the helper's and the
environment's mutants killed, one survivor, the tree unchanged, and the same
limit with the real tool. The manifest's files, each completed or pending
with its reason after every file, and the ledgered nights over the whole-code
mode, a pass of two nights mutating every source file once;
`ci/test/mutation-nightly.test.mjs` holds the ledger: the share advanced only
once complete, an interrupted night resumed with the rest of the same share,
a manifest left by a stopped launcher kept, and each failure's reason and
exit; with `ci/test/mutation-nightly-2474.test.mjs`, a file too long for a
night left out of the pass with its reason, red, and tried again the next
pass. `ci/test/static-mutator-2474.test.mjs` holds a file the reach map
leaves with no test, chosen again without the map.
`ci/test/changed-coverage-1755.test.mjs` holds the changed paths: a
deletion-only edit and a pure rename in, a deleted file out.
