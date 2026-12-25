# Product seams: the envelope, the seams' tables and the validator

> **Status:** built · **Issue:** #454

**Status:** EXPERIMENTAL, contract 1, since #454 (train #1196, 0.7.31). The
contract stays experimental until a Python service has ridden every seam
(epic #444, decision of 2026-11-05); until then a change to it may still
break a document, with its note.

The factory is the conveyor; the product makes its technology choices and
reaches the factory through adapters at its seams (#444). Every seam speaks
**one envelope**, and each seam adds **its own table**: what its declaration
says and what its result carries. A person or the product's own agent writes
an adapter against them, and **`lib/seams/validate.mjs` checks it before the
factory trusts it**. An adapter the validator passed is as good as one the
factory shipped.

The cars after #454 wire each seam (the table below names them); the
static seam's registry, the first, runs a product's own analysers
([below](#the-registry-a-products-adapters-beside-the-systems-461)).

**The prepare seam is declared by two product facts** (#456), its
declaration's `command` and `outputs`: `RT_PREPARE_COMMAND` (plain words,
such as `uv sync`, or `none`) and `RT_PREPARE_OUTPUTS` (the folders it makes,
such as `.venv`). The lane brief tells the developer to run it in the car's
worktree after the install, and a local run (`ci/local-run.sh`) runs it in
its scratch tree before any test, failing on a non-zero exit or an output not
made. Where the root has no lockfile, the brief asks for none and the local
run links no `node_modules`; a pnpm or npm product keeps its install line and
its links. The cloud run's environment is the runner's image, whose install
the image profile declares ([below](#the-runner-seams-image-profile-457));
the prepare command runs where no image is.

**The release's record seam is one product fact** (#2116), `RT_RELEASE_RECORD`
(plain words, such as `npm run release-gate`, or `none`; unset: no record): a
product whose own gate must hold a record of the train's final commit gets it
from the train's release, never from a car.
- **When and where:** `train/train-release.mjs` runs it once origin/main is
  checked as merged, before it writes anything, by the shell at the root of
  the train branch's worktree at the head it releases; a late release runs it
  again at its new head. `--dry-run` runs nothing and says what it would run.
- **Its environment:** the adapters' base (`PATH`, `HOME`, `TMPDIR`, `LANG`,
  #462) and no secret, with `RT_RECORD_COMMIT` (the head) and
  `RT_RELEASE_FILES` (every path the release changes after the record,
  space-separated: the product's release files and generated output, the
  system's release writes, the lowered baselines and the notes it removes).
  It is bounded by `RT_STEP_CEILING_MIN`, its output kept in
  `release-record-<head>.log` in the deployment's state folder.
- **What it may write:** its own files alone. They go into the release commit
  beside `CHANGELOG.md` and the version, and the PR's body names them and the
  head under the baselines. A non-zero exit, a time-out, no file changed, or a
  write to one of `RT_RELEASE_FILES` or a note in `changelog.d/` stops the
  release before any write, with the exit, the seconds, the log and its last
  20 lines, and takes the record's files out again.
- **The product's part:** its own check (in `RT_TEST_LANES`, read by the
  release's queue run) accepts the paths `RT_RELEASE_FILES` named changing
  after its record, and nothing else. A record sent as a car is held by the
  queue: a PR whose branch or title names the train's own issue is no car.

## The envelope

`lib/seams/envelope.schema.json` (JSON Schema) holds three documents, each
with `contract: 1` and its `kind`:

| field | declaration | invocation | result | what it is |
|---|---|---|---|---|
| `contract`, `kind` | ✓ | ✓ | ✓ | the envelope's version, and which of the three |
| `seam` | ✓ | ✓ | ✓ | `runner`, `prepare`, `tests`, `static`, `checks` or `doctor` |
| `adapter` | ✓ | ✓ | ✓ | its `id` and `version` |
| `invoke` | ✓ | | | how the factory runs it: the command profile, below |
| `enforcement` | ✓ | | | `enforce`, or `report`: what a failed result does to the gate |
| `spec` | ✓ | | | the seam's own part, its table's `declaration` |
| `source` | | ✓ | ✓ | the `commit` and its `tree`, git object ids |
| `scope` | | ✓ | ✓ | `full`, or `affected` with its `paths`: only [a mutation tool](#the-mutation-profile-2604) is asked for `affected` |
| `component`, `target`, `environment`, `channel` | | ✓ | ✓ | each a name, or `null` where the product names none |
| `dry` | | ✓ | | the validator's run: the factory records nothing of it |
| `report` | | ✓ | | the absolute folder the adapter keeps its raw artifact in |
| `tool` | | | ✓ | the tool's `version`, and its configuration's (`config`, or `null`) |
| `state` | | | ✓ | one of the states below |
| `reason` | | | ✓ | why, where the state needs one |
| `payload` | | | ✓ | only from an executed state: the seam's table's `result` |
| `raw` | | | ✓ | the tool's own output, a path inside `report` |

A result **answers its invocation**: its `contract`, `seam`, `adapter`,
`source`, `scope` and the four identities are the invocation's. A document
of a contract the validator does not read is refused
(`$.contract: 2, not one of 1`).

## The states

One enum in the envelope, and the **state matrix** as data,
`lib/seams/states.json`: for each state, whether the adapter ran, whether a
result says why, what the journal records, and under each enforcement policy
what the gate does and what the renderers show.

| state | ran | reason | the journal records | the gate | report-only | the renderers show |
|---|---|---|---|---|---|---|
| `absent` | no | no | nothing | no step | no step | nothing: the step is removed |
| `disabled` | no | yes | state and reason | pass | pass | off by policy |
| `not-applicable` | no | yes | state and reason | pass | pass | not applicable |
| `pending` | no | no | state | wait | wait | waiting |
| `passed` | yes | no | state and payload | pass | pass | green |
| `failed` | yes | no | state and payload | fail | pass | red; amber under report-only |
| `unavailable` | no | yes | state and reason | fail | fail | red |
| `cancelled` | no | yes | state and reason | hold: it runs again | hold | grey |

- **`absent` removes a step**: the seam is not this product's, so no step
  and no "not needed" line.
- **`unavailable` is red**: a configured check that could not run is never
  an absent one.
- **`disabled` means switched off by policy**, by the product's choice.
- **Report-only is an enforcement policy on an executed result, never an
  unexecuted one**: under `enforcement: report` only a `failed` result
  passes the gate; an `unavailable` one stays red. The test holds it: every
  unexecuted state reads the same under both policies.

## The seams' tables

Each seam's table is `lib/seams/<seam>.schema.json`, its `declaration` (the
`spec`) and its `result` (the `payload`). The cars that wire them extend
them.

| seam | the declaration says | the result carries | wired by |
|---|---|---|---|
| `runner` | the `image` profile: a `dockerfile`, the `install` command (or `none`), the `inputs` that are its cache identity, a pnpm install's `filters` | the image's `tag`, its `digest`, `os` and `arch` | #457 (the host profile later, C9) |
| `prepare` | a `command` run in the tree, the `outputs` it makes | its `exit`, each output `made` or not, its `seconds` | #456 |
| `tests` | the `command`, its `report` (`junit-xml`, `vitest-json` or `none`), an optional `select` and `inventory`, structured `lanes`, an optional `ci` source | its `exit`, the `format`, the `selection` (`full` with its reason when none was made), the `totals` where the format counts them | #458, #459, #1193 |
| `static` | the `tool`, its `format` (`findings` or `sarif`), where it is `applicable`, its `limitMs`, the `classes` it serves ([analysis by class](static-analysis.md#analysis-by-class-2589), #2589), the `sources` a mutation tool mutates ([below](#the-mutation-profile-2604)), and for a factory adapter its `module` ([below](#the-module-profile-todays-static-adapters-455)) | the `rules` with counts and places, as `ci/static/run.mjs` tallies them, the `total`, the `metrics` | #455, #461, #463 |
| `checks` | the `check` (`lint`, `format` or `types`), its `command`, the `fix` a report prints, whether it names `files`, a `count` pattern | its `exit`, the `files` where it names them, the `errors` where they are counted | #460 |
| `doctor` | the `label` of its line, whether it is `required`, the `fix` it prints, optionally its `platforms` (`linux`, `wsl`, `darwin`) ([below](#the-doctor-seam-1506)) | what it `found`: one line, never a value | #1506 |

## The runner seam's image profile (#457)

The product supplies the environment its install and tests run in; the
factory asks of it only what every run needs (Node of the system's version,
git and bash) and the tools the product itself selects. Four product facts
declare the profile, each its declaration's field:

| the fact | the declaration's field | unset |
|---|---|---|
| `RT_INSTALL_COMMAND` | `install`: a command, or `none` | the old path: the root's lockfile decides (pnpm or npm) |
| `RT_INSTALL_INPUTS` | `inputs`: the files the command reads (`pyproject.toml uv.lock`) | nothing; a command is refused without them |
| `RT_RUNNER_DOCKERFILE` | `dockerfile`: the product's environment, its `FROM` and its tools | the system's image |
| `RT_INSTALL_FILTERS` | `filters`: a `pnpm install`'s selectors | none rendered |

- **A command declares the profile.** `ci/runner-tag.mjs` renders the
  Dockerfile the image is built from: the product's, then the factory's
  tail (a check, as the image is built, of Node at the system's
  `engines.node`, git and bash; `WORKDIR /app`; the inputs, `COPY
  manifests/ ./`; `RUN <the command>`). Without `RT_RUNNER_DOCKERFILE` it is
  the system's image with its install line alone replaced. The build's
  context holds the inputs only, under `manifests/`, so a product's
  Dockerfile builds the environment and copies nothing of the repository.
  `RT_INSTALL_COMMAND=none` beside a Dockerfile builds that environment with
  no install.
- **The tag is the image's identity**: a hash of that Dockerfile and of each
  input's path and bytes, never a lockfile, a script or the source.
  Unchanged inputs keep the image; a changed input, command, selector or
  Dockerfile, the system's Node floor included, is a new one. The
  declaration renders `RT_INSTALL_FILTERS` only into a command that is a
  `pnpm install`, and none unless the product names them. On the system's
  image, a command that runs a manager Node does not bring (`pnpm install
  …`) gets that manager at the version `package.json`'s `packageManager` pins.
- **The old path was untouched through Gauge I** (the grill's G5,
  2026-11-15). Gauge II took the first product out of `ci/test-runner.Dockerfile`
  (#1936): its install line is a slot that `runner-tag.mjs` fills from the
  product adapter and `RT_INSTALL_FILTERS`, and the first product's own render, its
  selectors and the note beside them, stays byte for byte, so its tag
  ([Cloud reviewer](cloud-reviewer.md#the-systems-runner-image-names-no-product-1936)).
- **The package manager is the old path's.** `managerOf` and the pnpm and
  npm tags are read only while `RT_INSTALL_COMMAND` is unset; `none` or a
  command runs the package scripts with npm, which Node brings. `run-tests.sh`
  asks for a manager only where a lane runs a package script (format, lint,
  type check, the product's lanes, the main suite), so a product
  whose lanes run none is never refused for a lockfile.
- **Where no image is, the install is a preparation.** A run on this
  machine's tools (`ci/local-run.sh`, `RT_TEST_EXECUTOR=local`) has
  `run-tests.sh` run the command in its scratch tree before the prepare
  command, by the same contract (through `sh -c`, as a `RUN` line; its output
  in `prepare.txt`; a non-zero exit stops the run before any test), and
  links none of the checkout's `node_modules`. An image run
  (`RT_TEST_EXECUTOR=image`) builds the same image and links into its tree
  what the install made there and the tree lacks (a `.venv`).
- **Only the product's tools are required.** A static tool the product's
  baselines switch on runs from its image's `PATH`; one the image lacks
  did not run (`ci/static/run.mjs`, #745), as on any machine without it.
- **What it refuses, in one sentence each**: a command with no inputs; an
  input or a Dockerfile that is not a file of the repository; a Dockerfile
  with `RT_INSTALL_COMMAND` unset (an image of the product's own never
  installs by a lockfile); inputs with no command; selectors beside `none`
  or a command that is not a `pnpm install`; an input git does not track,
  one the upload's name rule calls a credential's (`.npmrc`, `.env`, a key)
  or one holding a secret's shape, since the build uploads the inputs and
  the image keeps them (#1315: one rule with `pack_source`, in
  `cloud-reviewer/lib/scrub.mjs`). The wizard
  (`train/setup/steps/40-product.mjs`) says a command's missing inputs as a
  ❌, and the deployment check does too (`train/deployment.mjs`).
- **What it warns about, not refuses** (#1502): each `FROM` or
  `COPY --from=` image of the product's Dockerfile with no digest prints
  one line on `runner-tag.mjs`'s stderr, with the command that resolves its
  pin (`node rational-trains/ci/image-pins.mjs --resolve <image>`). The tag,
  the rendered Dockerfile and the exit are unchanged; refusing it is a later
  car's, once products have had a release to pin.
- **Images are pinned by tag and digest** (#1502, Discussion #1449 §3.4):
  the factory's own `FROM` and `COPY --from=` images and Cloud Build step
  images (the YAML configs and the coverage and nightly JSON ones) are
  written `<name>:<tag>@sha256:<digest>`, held by `ci/image-pins.mjs` and
  `ci/test/image-pins.test.mjs`. The runner image itself is pinned at run
  time: `ensure_runner` (`ci/lib.sh`) reads its digest from Artifact
  Registry and hands the tests', e2e and sweep builds `_RUNNER` as
  `<image>:<tag>@sha256:<digest>`, checked by `image-pins.mjs --check`;
  `${_RUNNER}` is the one substitution the source scan defers.
  - **The digest is the multi-platform index's**, never a platform
    manifest's: an index stays right for any platform a build asks for
    (amd64 and arm64 in one image, #2231, a Mac building natively), while a platform manifest's
    digest fixes one platform without saying so. `--resolve
    <name>:<tag>@<digest>` refuses a pin that is a platform manifest inside
    the tag's index, naming the index.
  - **A tag that serves no index** (`gcr.io/cloud-builders/docker`) is
    pinned by the one manifest it serves; `--resolve` says
    `single-platform: no index is served`.
  - **`node:24-bookworm-slim` is pinned to the index the runner in use was
    built from** (Node 24.22.2), not the one the tag served on 2026-11-23
    (Node 24.22.3, on which three SQLite journal tests fail): a pin keeps
    the runner as it is, and moving Node is its own change.
  - **A pin moves by hand**: `--resolve <name>:<tag>`, then the new
    reference in every file naming the image.

Tests: `ci/test/runner-image-457.test.mjs` (the tag, the Dockerfile, the
refusals, the warning, the CLI, the declaration against `runner.schema.json`),
`ci/test/image-pins.test.mjs` (the shipped pins, the reading, `--resolve`
with a stand-in registry, `ensure_runner`'s pinned image),
`ci/test/local-run.test.mjs` (a Python fixture's runs, host and image) and
`ci/test/run-npm-1787.test.mjs` (the manager asked only for a script).

## The product adapter (#1935)

How a product's packages are locked, installed and run is one declaration,
**the product adapter**, read by every place that used to know pnpm and npm by
name. `RT_PRODUCT_ADAPTER` in `rational-trains.product.conf` names it:

- **`js`**, the factory's reference: `lib/seams/js.adapter.json`, pnpm, npm
  and yarn as the wizard knows them, a declaration like any product's and no
  code of its own;
- **the path of a declaration** (a plain path ending in `.json`, from the
  root) of `lib/seams/adapter.schema.json`;
- **`none`**: no adapter, so nothing JavaScript is assumed;
- **unset**: `js` where the root holds one of its lockfiles, otherwise no
  adapter. This is the old path, unchanged: the first product (pnpm) and
  rational-delivery (npm) run exactly as before, and so does this repository
  (npm, `package-lock.json`).

**What a declaration says** (`adapter.schema.json`, `"kind":
"product-adapter"`):

| field | what it is |
|---|---|
| `lockfiles` | in the order they are chosen, each a `file` at the root, the `manager` that writes it, its `format`, whether the OSV gate scans it (`osv`), and whether the runner's image `installs` by it with `RT_INSTALL_COMMAND` unset |
| `managers` | each manager's `install`, how it runs a package script (`run`: the `command` that runs `<command> run <script>`, and the `separator` before the script's arguments, empty where they pass as they are), how it runs a package's binary (`exec`, the words before the binary's name) and whether its install takes `RT_INSTALL_FILTERS` (`filters`) |
| `scripts` | the manager that runs the package scripts where `RT_INSTALL_COMMAND` installs: npm in `js`, which ships with Node |

**The lockfile it reads** is the one installing lockfile at the root; two
are refused with the words the runner has always used (`the repository's
root has both pnpm-lock.yaml and package-lock.json: ...`), and none asks the
same open question as before (`... neither pnpm-lock.yaml nor
package-lock.json ... Set RT_INSTALL_COMMAND`). With no installing one, the
first other lockfile it holds is read (`npm-shrinkwrap.json`, `yarn.lock`).

**A root with no adapter names no lockfile** (#1938): with
`RT_PRODUCT_ADAPTER` unset and no adapter's lockfile at the root, the
wizard's plan (its `installNames` fact empty, the install question's why,
the step's open line), the deployment check's install note, the runner tag's
refusal and the run's say that the root has no product adapter and ask for
`RT_INSTALL_COMMAND`, or none (`the repository's root has no product
adapter: ... Set RT_INSTALL_COMMAND`). A declared adapter,
`RT_PRODUCT_ADAPTER=none` and a root with a lockfile of JS keep their words.

**Its readers**, each asking the adapter and naming no lockfile of its own:

| reader | what it asks |
|---|---|
| the wizard's product step (`train/setup/steps/40-product.mjs`) | the lockfile and its manager, whether `RT_INSTALL_COMMAND` is asked (no installing lockfile), `RT_INSTALL_FILTERS` only where the manager takes filters; two installing lockfiles are its ❌ too |
| the deployment check (`train/deployment.mjs`) | the install item's verdict |
| the OSV gate (`ci/static/osv.mjs`) | the lockfiles its `FROM_ROOT` needs one of (the declared adapter's, wherever they sit), the lockfile it scans, its parser chosen by the declared `format` ([osv](static-analysis/osv.md)); no adapter, `osv: false` and a format it has no parser for are not applicable, each with its reason; a malformed lockfile it reads fails |
| `ci/run-tests.sh` | `node rational-trains/ci/runner-tag.mjs --words`, the successor of `--manager`: the run command (`pm`), the separator (`run_sep`) and the exec words before `vitest` (`vitest_bin`), asked only where a lane, a check or the suite runs a package script (#457), never for a script in `package.json` no check runs; a local run's prepare command stands in for a lockfile the root lacks (#456) |
| `ci/local-run.sh` | `node rational-trains/lib/seams/product-adapter.mjs --held`: the checkout's `node_modules` are linked only beside a lockfile of the adapter's |
| the runner's image (`ci/runner-tag.mjs`) | `managerOf`, still exported, a thin call into the adapter; since #1936 also the lockfile it reads and its manager's install words, which fill the system Dockerfile's install slot, and the manager it installs where Node does not bring one |
| `ci/link-modules.mjs` (#1936) | whether the adapter declared at the product's root makes a `node_modules`: JS does, and one whose installing lockfile at the root is npm's, pnpm's or yarn's (#2339); any other links nothing and says so; unset and `none` link what the image installed |

**Resolved once, at launch** (G5): `cloud-test.sh` reads the value
(`product.mjs --fact productAdapter`, the environment over the file) and
hands it on as `RUN_PRODUCT_ADAPTER` on this machine and `_PRODUCT_ADAPTER`
to Cloud Build; empty is unset and `none` crosses as written. `run-tests.sh`
and `local-run.sh` give it, as `RT_PRODUCT_ADAPTER`, to the adapter's readers
alone (the words, both static stages, the held lockfiles, the image), so the
image, OSV and the tests read one selection.

**A declaration that breaks its table is refused** by every reader, the wizard
and the deployment check among them, naming the file and the field
(`adapters/mine.json (RT_PRODUCT_ADAPTER) breaks adapter.schema.json:
$.lockfiles[0].osv: string, not boolean`); it is never read as `js`.
`node rational-trains/lib/seams/validate.mjs <declaration>` checks one before
it is named.

**Another product's adapter** declares its own lockfiles and managers, the
format of each and what the OSV gate does with it. The runner's image installs
by the reference's lockfiles alone; a product of another adapter installs by
`RT_INSTALL_COMMAND`, the image profile above.

Tests: `ci/test/product-adapter.test.mjs` (the four roots across the wizard,
the deployment check, OSV and the test run; the readers' names; a broken
declaration; the lockfile formats; the first product's and rd's commands as before; the
selection across the launch), `cloud-reviewer/test/setup-product.test.mjs`,
`ci/test/osv.test.mjs` and `ci/test/local-run.test.mjs`.

## The tests seam's command and lanes (#458)

The product's main suite and its extra lanes are its test seam's
declaration, `command` and `lanes`, read from two product facts:

- **`RT_TEST_COMMAND=cmd:<command>`** runs the command by the shell
  (`sh -c`) in `RT_APP_DIR`: no package manager, no `pre<script>`, and no
  argument added (Vitest's are a script's alone). **Its exit is the
  verdict**: no report is read, so `RT_TEST_REPORT` stays unset or `none`
  (or a `junit-xml:` profile, below, for the reports the command writes),
  and another value stops the run, saying so. Its tests are counted from
  the node --test summary lines (`ℹ tests N`, `ℹ pass N`, `ℹ fail N`) in
  its output, where it printed them (#1635); with none, the car report
  says "test count unknown", never "0/0 tests". A
  script's name keeps today's meaning, and a product whose suite and lanes
  are all commands is asked for no lockfile.
- **The scope is handed in**: `RT_SCOPE` is `full` or `affected`, and
  `RT_CHANGED_FILE` names a file of the paths the change reaches (the
  changed files and `RT_TEST_ALWAYS`'s), absolute, one a line; empty under
  `full`. The command chooses its own tests from them, and the report reads
  "affected, handed to the command". Any doubt is `full`, as for Vitest
  (a coverage build, an unreadable selection).
- **`RT_TEST_LANES=<file>.json`** names a lanes file, a JSON list held to
  `tests.schema.json`'s `lanes`:

  ```json
  [
    { "name": "py", "command": "uv run pytest -q -k \"not slow\"" },
    { "name": "e2e", "command": "npm run e2e", "report": { "format": "none" } }
  ]
  ```

  Each lane's command runs by the shell at the repository's root, its
  quotes intact; its exit is its verdict, as before. A lane's
  `report.format` of `none` counts no test, in its row and in the run's
  totals alike (#1291); any other is read as before,
  from a `node --test` summary in its output, but `junit-xml`, read by
  [the JUnit profile](#the-tests-seams-junit-profile-459).
  `lib/seams/lanes.mjs` reads it: a file that breaks the table stops the
  run before any lane, every problem named, and `cloud-test.sh` checks it
  before the upload.
- **The `name=script` pairs are read for one release** (until 0.7.32): the
  run says so on each read; a product moves them into a lanes file, each
  lane's command its package manager's `run <script>`.

Tests: `ci/test/test-seam-458.test.mjs` (a `cmd:pytest -q` fixture with an
exit-only verdict, a lane whose command has quoted arguments, the file's
refusals, the report), `ci/test/test-command-1547.test.mjs` and
`ci/test/run-npm-1787.test.mjs` (today's Vitest suites, unchanged).

## The tests seam's JUnit profile (#459)

A suite or a lane that writes JUnit XML is read from its reports, not
from its exit alone, by `ci/junit.mjs`:

- **`RT_TEST_REPORT=junit-xml:<dialect>:<path or glob>[:<inventory>]`**,
  beside the command that writes the reports (`RT_TEST_COMMAND`, a script
  or `cmd:`; with none the run stops, saying so). The path or glob is from
  `RT_APP_DIR`. A lane says the same in its file:
  `"report": { "format": "junit-xml", "dialect": "pytest", "path": "out/*.xml", "inventory": "tests.txt" }`,
  from the root. A lane's `path` or `inventory` holding a space or a colon
  is refused, the lane named (#1302): the value would not parse, and the
  lane would be judged by its exit alone. So is a lane whose `command` is
  only whitespace (#1832): `sh -c " "` exits 0 having run nothing.
- **The raw XML is kept**: once the tests have run, `junit.mjs --keep`
  copies the matching files into the report folder (`junit/suite/`,
  `junit/lane-<name>/`), the inventory beside them; a file older than the
  run is an earlier run's and stays out. The report and the journal read
  only those copies.
- **The dialect says how a case names its file and its retries**: `pytest`
  (a `file` attribute under `junit_family=xunit1`; a repeated case is a
  rerun), `gradle` (no file; `flakyFailure` and `rerunFailure` inside one
  case under `mergeReruns`, a repeated case otherwise), `jest-junit` (the
  `file` attribute of `addFileAttribute`; a repeated name is another test).
  A retried case is one test, its last attempt the outcome; the same case
  in two reports is two runs of it, each counted.
- **A test that passed only on a rerun is said, never hidden** (#1840): the
  run prints `RETRIED n tests passed only on a rerun: <file> > <test>, …`
  (ten named at most), one line for the suite and one per JUnit lane, `in
  lane <name>`; `summary.json`'s `retried` sums them, the journal keeps it
  as `tests_retried` and the car report's test line reads `n retried`. A
  retried pass is still a pass: the verdict does not change. `jest-junit`
  writes no rerun, so its count is unknown (null), never 0.
- **A Vitest suite's retries come from its own reporter** (#1883):
  `run-tests.sh` adds `ci/vitest-retries.mjs` beside the JSON report, which
  writes each test Vitest ran more than once (its file, name, last
  outcome) to `vitest-retries.json`. A pass on the rerun is a `RETRIED …
  passed only on a rerun` line; a test that failed on every attempt is a
  `RETRIED … failed on every attempt` line beside its one `FAIL`; both
  count once each in `retried`. A coverage build runs `--retry=1`: a
  test's own budget stays unscaled under instrumentation, and the verdict
  on correctness is the uncovered runs', which retry nothing.
- **A file is never invented**: a case with no file attribute takes one
  only from the inventory, `<path>::<id>` lines (`pytest --collect-only -q`
  prints them; for Gradle, `<path>::<class>`). Otherwise its file identity
  is **unsupported**: the test is counted, the report and `summary.json`
  say how many, for the main suite and for each JUnit lane by its name
  (#1256), and no journal row carries it.
- **The identity** (#1197): `suite` is the lane's name, `component` and
  `target` the report's `<property name="component|target">` of its
  `testsuite`; files are counted per path and identity.
- **A report that cannot be read is `unavailable`, never `passed`**: no
  file matched, malformed XML, a root that is not `testsuites` or
  `testsuite`, a case with no name. The suite fails as `suite-crash`, a
  lane as its own gate, whatever the exit. A failed test fails the run
  even on an exit of 0.
- **Selection**: a `cmd:` suite is handed it, as in #458; a script's
  JUnit suite runs full.

Tests: `ci/test/junit.test.mjs` (pytest with `file` attributes, with an
inventory and with neither, Gradle's two targets and its `flakyFailure`,
jest-junit, the malformed reports, the keep, the report, the journal's
rows) and `ci/test/runner-retries-1840.test.mjs` (the retried lines, the
lanes, the column and both views, the car report).

## The checks seam: lint, format and types as declared commands (#460)

A product's lint, format and type checks are declared, not assumed to be
`package.json` scripts:

- **`RT_LINT`, `RT_FORMAT_CHECK` and `RT_TYPECHECK`** each take a
  package script's name, `cmd:<command>` (run by the shell, its exit the
  verdict), a declaration file (a plain path ending in `.json`, held to
  `checks.schema.json`'s `declaration`), or `none`. Lint and the type
  check run in `RT_APP_DIR`, the format check at the root.
- **Unset is the old path**: the app's `lint` and `typecheck` scripts, the
  root's `format:check`, read as ESLint, Prettier and tsc, the remedy
  `pnpm run format`.
- **Absent, never failed**: `none`, or a script no manifest names (a tree
  with no `package.json` included), is `absent`, neither pass nor fail.
  `lib/seams/checks.mjs` decides it before anything runs, without the
  package manager.
- **What a declared check says**: its exit; its files only where its
  declaration says `"files": "lines"` (one path a line of its output), else
  unknown; its errors only where the declaration gives a `count` pattern
  (each output line it matches), else `not counted`. A check that failed
  with no line matching counted nothing: `not counted` too, and the
  journal's `typecheck_errors` NULL, never 0 (#1256).
- **`RT_FORMAT_FIX`**, a script or `cmd:<command>`, is the remedy a failed
  format check prints, as written; a declaration's `fix` stands in where it
  is unset, and a declared check with neither says no fix is declared.

```json
{ "check": "types", "command": "mypy app", "count": "^\\S+:\\d+: error: " }
```

`cloud-test.sh` reads the four values as this machine resolves them and
checks a declaration file before the upload; a run writes the resolved
checks to `checks.json` in its report folder, which `report.mjs` reads.

Tests: `ci/test/checks-460.test.mjs` (a tree with no manifest, `ruff
check`, `ruff format --check` and `mypy` with and without a pattern, a
broken declaration, today's ESLint, Prettier and tsc output).

## The tests seam's CI source (#1193)

A product whose own CI already builds and tests it can name that CI as
its test source, beside the cloud run, before it declares any lanes.
**Off by default**: with `RT_TEST_SOURCE` unset, or `cloud`, every test
path is the cloud run's, as before.

- **`RT_TEST_SOURCE=ci:<file>.json`** (the project's level, in
  `rational-trains.product.conf`) names the CI declaration, a JSON object
  held to `tests.schema.json`'s `ci` table:

  ```json
  { "checks": ["test (3.12)", "build"], "timeoutMinutes": 30 }
  ```

  `checks` are the required checks by name (a commit status's context, a
  check run's name), at least one, each once; `timeoutMinutes` is how long
  a check still pending or not yet reported is waited for (unset: 30);
  `host` is whose commit-status API is read (unset, and today the only
  one: `github`). A file that breaks the table is refused, every problem
  named.
- **One commit, by its full id**: `ci/ci-status.mjs` reads the host's
  statuses for exactly the SHA it is given. A branch, a short id, or a
  status of another commit is never evidence.
- **The one host function**: `github(sha)` reads GitHub's combined status
  (`commits/<sha>/status`) and every check run (`commits/<sha>/check-runs`,
  `filter=all`) through `gh`'s own login, every page, into one list of
  `{name, sha, state, conclusion, url}`, each check run with its identity
  (#1823): its producer (`workflow:<id>` for an Actions workflow, from
  `actions/runs?head_sha=<sha>`, else `app:<slug>`), its run (the check
  suite), its attempt (a re-run workflow's jobs, `jobs?filter=all`) and its
  job. `current()` keeps what stands: a newer run of a workflow, or a later
  attempt of that run, supersedes the earlier executions of a name; an
  app's re-requested check run supersedes the one before it; same-named
  jobs of one attempt (matrix entries) each stand. GitHub carries a job it
  did not re-run into the new attempt, so a passing entry left alone still
  counts. Another host's commit-status API (Gitea's) is one more such
  function, not a rewrite; `train/wait-for.mjs --pr --check` reads through
  this one too.
- **Four states**, each required check with its name, conclusion and URL,
  and the checks not required listed beside them:

  | state | when | the gate reads it as |
  |---|---|---|
  | `passed` | every required check completed with success on that commit | green |
  | `failed` | a required check completed with anything else: failure, error, cancelled, timed out, skipped, neutral | red |
  | `pending` | none failed, and one is still running | waiting |
  | `missing` | none failed or running, and one never reported; once waited for, one still pending or unreported after the timeout; or the host could not be read | red, as `unavailable`: never passed |

  A check that is not required never decides: a green size status beside
  a required check that is missing, pending or failed is never a pass.
  Two checks of one name that stand count the worse.
- **The wait is a decorator**: `patient(ciChecks(source), minutes).read(sha)`
  reads again every 30 seconds until a required check fails or every one
  passes, and reads `missing` once the minutes have passed.
- **The same consumers as a cloud run**: `cacheRecord(result, branch)` is
  the record `cloud-test.sh` leaves for its branch (`verdict` `PASSED`,
  `FAILED`, `PENDING` or `MISSING`; `exit` 0, 1 or none; `commit` the full
  SHA; `report` the URL of the first required check that did not pass,
  else of the first one), so
  `train/queue-skip.mjs`'s `carLastRun` and `car-report.mjs`'s test line
  read it as they read a run's.
- **The command**: `node rational-trains/ci/ci-status.mjs --sha <full id> [--wait] [--branch <name>]`
  prints the reading as one JSON line and, with `--branch`, writes that
  record in the branch's place; exit 0 passed, 1 not passed, 2 no CI
  source declared, 64 usage. The entry point that collects it for a car
  (#1198) and the queue's wait on a candidate's CI (#1194) call these
  functions.

Tests: `ci/test/ci-status-1193.test.mjs` (the declaration and its
refusals, a stand-in host's four states on one SHA and another, a green
check that is not required beside each state of a required one, the wait
and its timeout, the GitHub host's pages, and the record read by the queue
and the car report as a cloud run's).

## The car's test step (#1198)

A car's readiness reads its test evidence from the branch's record
before the queue: so a product whose test source is its own CI has its
evidence collected for the PR head first, by the one entry point a lane's
brief names, `node rational-trains/ci/car-evidence.mjs`. The automatic
lane runner (`train/lane-exec.mjs`) does not read the source yet: its suite
step runs `cloud-test.sh` either way.

- **The cloud source** (`RT_TEST_SOURCE` unset or `cloud`): it runs
  `rational-trains/ci/cloud-test.sh` with the same arguments, and exits
  with its exit. The lane brief keeps its line as it was, the
  `cloud-test.sh` command.
- **The source `ci`**: it reads the worktree's branch and `HEAD`, and the
  branch's open PR through `gh`. No open PR, or a PR whose head is not
  `HEAD`, is exit 1 and nothing recorded: push and open the PR first, the
  evidence is the PR head's. Then it waits for the required checks on that
  head (`patient(ciChecks(source))`, the declared minutes), writes
  `cacheRecord` to the branch's place (`cloudRunCache`) and its journal
  row (`write-test-run.mjs`'s `writeTestRun`, source `ci`, the report link
  the first required check's page, never a report of ours), prints
  `car-evidence: PASSED|FAILED|PENDING|MISSING on <sha> (PR #N)` and exits 0
  only on passed. The factory's test runner never runs.
- **The lane brief** names the step by the source
  (`prompts/lane/brief.txt`'s `{{testStep}}` and `{{testSource}}`): the
  full suite line runs `node rational-trains/ci/car-evidence.mjs`, and one line
  more says to push and open the PR first, and never to run `cloud-test.sh`
  or `gcloud builds submit` by hand.
- **The car report** reads the record as a cloud run's: the same
  `readyToDeploy`, so green required checks on the head are Ready for
  Deployment, and the queue's skip (`passedOnHead`) reads its run as one
  already passed on that head. Its line reads `**Tests in CI:**`, the
  verdict, each required check and its link; with no record or a stale
  one, it names the step to run.

Tests: `ci/test/car-evidence-1198.test.mjs` (the step by the source, the cloud
pass-through, a stand-in host's green checks on the PR head to Ready for
Deployment and the queue's skip with no factory run, a red, unpushed or
PR-less car, and `brief-check.mjs --write` for a cloud product and a ci
product).

## The queue's wait on a candidate's CI (#1194)

A remote CI tests only a commit it can fetch, and the queue's candidate
(the PR's head with the target merged in and the release files
regenerated) is in the queue's worktree alone until it is pushed: the
PR's earlier head would vouch for another tree (the grill of the
next-trains plan, G4). With `RT_TEST_SOURCE=ci:<file>.json`,
`train/release-queue.mjs` takes one step in place of its cloud run,
`CI tests on the tree being merged` (`train/queue-ci.mjs`):

- **The tree being merged decides**: the source is read in the queue's
  worktree after the merge (`treeSource()`), as the crapper's enforcement
  is (#974). Unset or `cloud`: the cloud run, exactly as before. A
  declaration that cannot be read stops this step, every problem on one
  line, before anything is pushed.
- **The candidate is published first**: pushed to the PR's own head
  branch (`publishHead()`, the push the cloud path makes before its
  merge), the push recorded in `run.pushing`, so a stop keeps it rather
  than undo the queue's commits under it.
- **Its CI is read on that SHA alone**, through the queue's own `gh` calls
  and their time limits, every 30 seconds within the declaration's
  `timeoutMinutes`: `patient(ciChecks(source, host), minutes).read(sha)`.
  Only `passed` goes on. `failed`, or `missing` (a required check still
  pending or never reported at the end, green only on another commit, a
  host that cannot be read), stops the queue: `the candidate <sha>,
  published on <branch>, reads <state> in the product's CI: <the checks>`.
- **The candidate is kept and named**: nothing is merged, the branch stays
  at the candidate, and the stop's hint (`stopHint()`, in the train
  issue's comment) says `Its candidate <sha> stays published on <branch>,
  the PR's head now`. A fix goes on top of it; the queue run again starts
  from it and reads its CI again.
- **The merge is the cloud path's**: `push and merge` pushes nothing more,
  waits for GitHub to show the PR at the candidate, reads the target again
  right before the merge, and stops with the same `origin/<target> moved
  during the release: run the queue again` when it moved while the CI
  ran; the merge names the candidate (`--match-head-commit`).
- **A head that already passed is not read again** (into a train branch,
  a merge that changed nothing, #1780): the record `ci-status.mjs
  --branch` writes counts for the skip as a cloud run's.
- **The crapper is unchanged**: into a train branch it only says it is
  checked at the train's release; into `main` an enforced crapper still
  takes its own coverage build of the tree (`cloud-test.sh --coverage`),
  since a CI's statuses carry pass or fail and never the crapper's
  coverage. With no coverage build it can make, its refusal stops the
  release, as on the cloud path: a product whose CI is its only test run
  leaves crapper out of `RT_GATES`, or in `report`.
- **The stop's event reads `tests`**, as the cloud run's.

Tests: `cloud-reviewer/test/queue-ci-1194.test.mjs` (a stand-in run into
`main`: the candidate published once, its CI read on that SHA only, the PR
merged at it on passed; a failed check, green only on the PR's earlier
head, an informational green beside a required check still running, and
nothing reported within the timeout, each stopped with nothing merged and
the candidate kept and named; a target that moves while the CI runs; the
cloud source; a broken declaration; a dry run; an enforced crapper into
`main` after the CI passed; the source read from the tree it is given).
With the cloud source, `cloud-reviewer/test/release-queue.test.mjs` passes
unchanged.

## The command profile

How the factory runs an adapter (`invoke: { "profile": "command", "argv": [...] }`):

- `argv` runs in the tree, its working folder; an argument that opens with
  `./` or `../` is a path from the declaration's folder.
- `RT_SEAM_INVOCATION` names the invocation's file, `RT_SEAM_RESULT` the
  file the adapter writes its result to. Its exit code says nothing: the
  result's state does.
- The raw artifact goes into the invocation's `report` folder, and the
  result's `raw` names it from there.
- The adapter sees only the environment it declares
  ([below](#a-product-adapters-environment-and-its-module-462)), in the
  validator's dry run as in the stage.

## The module profile: today's static adapters (#455)

The factory's own analysers (`ci/static/<tool>.mjs`) export `run(ctx)` and
constants, not a declaration. `ci/static/declare.mjs` reads them as one:

```
node rational-trains/ci/static/declare.mjs <tool>
```

prints the static declaration of that adapter, its exports mapped:

| the adapter exports | the declaration says |
|---|---|
| `FROM_ROOT` (a path, or a list one of which will do) | `spec.applicable.files` |
| `FROM_PATH` | `spec.applicable.onPath` |
| `FROM_APP` | `spec.applicable.packages` |
| `FROM_DIRS(env)` | `spec.applicable.dirs`, read in the environment it ran in; the variables it read, `invoke.env`, so a run through `validate.mjs` is handed them (#1258) |
| `SYSTEM_ONLY` | `spec.applicable.systemOnly` |
| `LIMIT_MS` | `spec.limitMs` |
| `CLASSES` (#2589) | `spec.classes`, as written |
| `REPORT_ONLY` | `enforcement: report`, and its reason in `spec.module.reportOnly` |
| `NOT_LOCAL`, `AFTER_TESTS` | their reasons in `spec.module` |

`spec.module.file` names the adapter, and `invoke` is a command profile:
`declare.mjs --run <tool>` takes the tool's turn in the stage (the code
`run.mjs` runs, `stageTool`) on the invocation's tree and wraps it in the
envelope. The stage's own result file is the raw artifact
(`static/<tool>.json` in the report folder, the same bytes the stage
writes), and the states map as:

| the stage says | the state |
|---|---|
| `off` (its baseline, or `RT_GATES`) | `disabled` |
| `not applicable` | `not-applicable` |
| `did not run` | `unavailable`, its reason the stage's |
| `ok`, the ratchet's judgement holds | `passed`, the counts as `payload` |
| `ok`, a rule above an enforced baseline | `failed` |

A tool that exports `AFTER_TESTS` is handed the LCOV files in the report
folder's `coverage/`, as the stage's second pass is; with none it is
`not-applicable`, "no coverage on this run". `tool.config` is a digest of
the `FROM_ROOT` files the tree has. The wrapper judges with the tree's
branch context, `ci/static-context.json`, as the stage does: a config the
branch removed is `unavailable` (never `not-applicable`), and an unapproved
raise or a release's leftover slack is `failed` (`unavailable` where the
tool did not run). The stage runs the system's adapters as modules, as
before; the registry (below) runs a product's declarations. Every shipped
adapter passes the validator (`ci/test/static-declare.test.mjs`).

## The registry: a product's adapters, beside the system's (#461)

`RT_STATIC_ADAPTERS` names a folder in the product's repository (unset or
`none`: the system's analysers alone). Each `<tool>.json` in it is a static
declaration; anything its command runs lives beside it, in a sub-folder or
under another extension. Its `doctor/` sub-folder holds the product's doctor
checks ([below](#the-doctor-seam-1506)), which the static stage never reads
as tools. One registry, `ci/static/registry.mjs`, serves the
stage (`ci/static/run.mjs`), the verdict (`ci/static/ratchet.mjs`) and the
survey (`ci/survey.mjs`): the system's adapters (`ci/static/<tool>.mjs`),
then the product's.

- **A product's tool adds a tool, or replaces one of the system's** (its
  `eslint.json` runs in place of `ci/static/eslint.mjs`), **never a tool
  named `rt-*`**, a gate's name, a system check's (`reviewer`, `ci`,
  `system-smoke`, `copy-integrity`) or the taboo gate's. A declaration that
  takes such a name is never run, the system's own runs, and the run's
  static analysis **fails** with that file named until it is renamed.
- **A declaration, a module's too** (#462). The registry reads JSON
  only, and imports nothing of the product's into the factory's process; a
  module with no declaration beside it has no adapter. A
  declaration that breaks the contract (the envelope, the static table, its
  `spec.tool` not its file's name, a `format` other than `findings`, which
  SARIF joins with #463), or whose argv names a path outside the
  repository, is a tool that **did not run**, with why.
- **Adapters that judge are read at the merge base**, as the reviewers'
  facts are (`lib/product.mjs`, `reviewFactsAt`): a branch never runs a check
  it rewrote itself. `cloud-test.sh` writes the folder as the merge base has
  it, and every file a declaration's argv names from its folder (`./` or
  `../`), into the upload at `rational-trains/ci/static-adapters/`, and its
  record beside it, `ci/static-adapters.json`: the folder, the merge base's
  commit (`revision`), its files, a `sha256` digest of them, and the tested
  commit apart (`tested`); a record that cannot be written stops the run.
  A file git keeps executable (`100755`) stays executable in the copy, so a
  declaration may run `./check.sh` (#1313).
  The run runs that copy: `./` and `../` name the copy's files, and the
  tree's own files are named plainly, from its root. Each tool runs from a
  scratch copy of it in its own temporary folder, modes kept, so an adapter
  that writes beside itself (a Python import's `__pycache__`) never changes
  the copy the next read holds to its digest (#1318). The copy must hold the
  record's files and no other, matching its digest: the upload carries a
  file the branch committed there (git tracks it though `.gitignore` names
  the folder), so one beside them, or one changed, **fails the run** and
  runs nothing, and the copy check counts it too. A tool the branch adds
  runs once it is merged; one the run has no copy of (no merge base, git
  could not read it) **did not run**.
- **On this machine** (a checkout: `run.mjs` by hand, the check before the
  upload, `rt-survey` without `--cloud`) the registry reads the working tree:
  it is the person's own code on their own machine, and the cloud run stays
  the verdict.
- **The run records the adapters**: the static verdict carries
  `adapters: { folder, revision, digest, tools }` into `summary.json`, the
  log's static lines and the report's heading.
- **RT_GATES takes a product's tool by name.** The setting refuses only a
  name no product's tool may take; the verdict fails on a name that is no
  gate and has neither an adapter nor a baseline, so a typo never switches a
  tool off quietly. The static gate is enforced while RT_GATES names any
  static tool, the product's included: a product that names only its own
  analyser fails when that analyser is above its enforced baseline.
- **How the stage reads a declaration**: `spec.limitMs` as `LIMIT_MS`,
  `spec.classes` as `CLASSES`,
  `enforcement: report` as `REPORT_ONLY`, `spec.applicable`'s `files`,
  `packages`, `onPath` and `dirs` as `FROM_ROOT`, `FROM_APP`, `FROM_PATH` and
  `FROM_DIRS`. Its command runs by the command profile, in its own process
  group under the tool's limit, on an invocation with the tested commit as
  its `source`; its result's `passed` or `failed` payload is the stage's
  count (the ratchet judges it against the baseline, whatever the adapter
  said), `not-applicable` is not applicable, and any other state, or a
  result that breaks the contract, is a tool that did not run.
- The command sees only what its declaration grants (below); the
  system's own adapters see the stage's whole environment, as before.

## The mutation profile (#2604)

One result for any mutation tool (cargo-mutants, mutmut, Stryker, the
system's mutator). A tool whose `spec.classes` name `mutation` answers, in its
payload's `metrics`:

| metric | what |
|---|---|
| `caught`, `survived`, `unviable`, `timed_out`, `skipped`, `failed` | the mutants by outcome, whole numbers, none folded into another: `unviable` did not build, `failed` broke, so nothing is known of it |
| `sample` | what was mutated: `changed` (a car's files), `share` (a night's), `whole` |
| `complete` | `true` when every mutant chosen ran to an outcome. A run in partitions checks its expected mutants against the reported ones before it says so |
| `baseline` | `passed`, or `failed`: the unchanged suite, run before any mutant, did not pass |
| `files_skipped` (optional) | the files not mutated to the end, named in the reason for no score |

and each surviving mutant as a `mutant-survived` finding at its file and line.
Its table is `static.schema.json#/$defs/mutation`. A result that lacks a part, or whose sample is
not what it was asked for, is **unavailable**, naming it. `baseline: failed`
reads **failed to run**, "the unchanged suite failed before any mutant".

- **The score is the factory's**, `score_pct`: caught / (caught + survived),
  one decimal, given only where the sample is complete and one of the two is
  above 0. Otherwise there is none, and the reason is said (`no mutant ran`,
  `incomplete: 2 files not finished`). A tool's own `score` or `score_pct` is
  replaced by it.
- **What it is asked.** `spec.sources` names the files it mutates, as globs from
  the root (`["src/**/*.py"]`); a declaration without it is refused, but for a factory adapter's own (`spec.module`), which picks its files itself. A car's run
  asks `scope: { mode: "affected", paths }`, the changed files among them
  (`ci/static-context.json`), within `spec.limitMs`; where none changed it is
  not run, and no reading is due. Where the changed files are not known it did
  not run. A release run and the survey ask `full`. The night asks `affected`
  with [tonight's share](static-analysis/mutator.md#the-nightly-ledger-2233).
  A module reads the scope as `ctx.scope`.
- **Nothing to mutate** in the paths asked for: `not-applicable`, or a complete
  result of zeros. Either is no reading due. A tool that could not run is
  `unavailable`.
- **Like with like.** Two kinds of sample are never compared: a baseline whose
  [reading](static-analysis.md#where-the-counts-came-from-2603) was `full` holds
  nothing on a car's run, and an incomplete sample lowers no baseline.
- **In the journal**, as in every `metric` row, the values are numbers: a word is
  a row named by it (`sample:changed`, `baseline:passed`, each 1), `complete`
  1 or 0. No column is added, and an earlier release's rows read as they did.
- SARIF has no place for the metrics, so a mutation tool answers in `findings`.

## A product adapter's environment, and its module (#462)

A product's adapter runs in a process whose environment, from its start,
holds only what its declaration grants, so no variable of the factory's it
was not granted is in its environment, at its import or in what it runs. It
is an environment, not a sandbox (#1318): the adapter runs as the factory's
own user, so what that user may read (an ancestor process's `/proc/<pid>/environ`,
a file the factory wrote) it may read too. The base and the grants:

- **The base**: `PATH`, `HOME`, `TMPDIR` and `LANG`, as the factory has them
  (`BASE_ENV` in `lib/seams/validate.mjs`).
- **`invoke.env`**: the factory's variables it names, each passed as is.
- **`invoke.secrets`**: each name is resolved by the factory, outside the
  adapter's process, from the environment the factory runs in (a cloud
  build's mounted secret, a machine's own variable), written to a file only
  its owner reads, and handed over as a handle: `RT_SECRET_<name>`, the
  file's path, never the value. The file goes with the tool's work folder
  when its turn ends. A secret the factory does not hold is a tool that
  **did not run**, "its secret NAME is not set where the factory runs it".

**The module profile** (`invoke: { "profile": "module", "argv":
["./lint.mjs"] }`, the static seam's only) runs a product's module that
exports `run(ctx)`, the system's adapter contract: `ci/static/declare.mjs
--module <file>`, started by the command profile in that environment,
imports it on the invocation's tree, runs it and answers in the envelope (a
`notApplicable` return is `not-applicable`, a throw `unavailable` with its
message). The host exits once its answer is written, so a timer the module
leaves open never holds it to its limit (#1313). A rule's `drift` and
`notes` in an answer, a command's or a module's, reach the ratchet as the
system's own adapters' do: drift is reported, not failed, but in a release.
Its metadata is its declaration's, read as the registry reads any
(`spec.limitMs`, `enforcement`, `spec.applicable`, and `spec.module.notLocal`
as `NOT_LOCAL`, its `file` naming the module); the module's own exports are
never read, and the factory's
process never imports it. `argv` names one module, from the declaration's
folder.

The validator's dry run grants the same environment, its secrets resolved
from the environment it runs in, and runs a module by the same command. The
canary, `ci/test/static-isolation.test.mjs`, holds it: a variable set in the
factory and not granted is unreadable by the module at its import and in the
command it runs, its secret reaches it by the handle alone, and its metadata
is read with no import at all.

## The SARIF profile: a product's analyser without JavaScript (#463)

A static declaration with `spec.format: "sarif"` names an analyser that
writes SARIF 2.1.0, and nothing else: no adapter of the product's own. The
registry reads it as any declaration (from #463 on it takes both formats);
its `invoke` is the command profile, its argv the analyser's command, run in
the tree in the environment it declares (#462):

```json
{
  "contract": 1, "kind": "declaration", "seam": "static",
  "adapter": { "id": "ruff", "version": "1" },
  "invoke": { "profile": "command", "argv": ["ruff", "check", "--output-format", "sarif", "."] },
  "enforcement": "enforce",
  "spec": {
    "tool": "ruff", "format": "sarif",
    "applicable": { "files": ["pyproject.toml"], "onPath": ["ruff"] },
    "sarif": { "rules": ["F401", "E501"] }
  }
}
```

- **`spec.sarif`**: `output`, the file of the tree the command writes its
  SARIF to (`bandit -f sarif -o bandit.sarif`, detekt's `--report
  sarif:detekt.sarif`), stdout where it names none; `rules`, the rules a run
  with no result of theirs counts at 0. Only the command profile takes it:
  a module, or `spec.sarif` on a `findings` declaration, is refused.
- **`ci/static/sarif.mjs` runs it** (the validator's dry run and the stage
  alike: `argvOf` hands the declaration to it), removes a stale `output`
  first, keeps the SARIF as the result's raw artifact (in a run,
  `static/raw/<tool>/<tool>.sarif` in the report folder) and answers in the
  envelope. The analyser's exit code says nothing: ruff, bandit and detekt
  exit non-zero when they find something.
- **The profile**: each result is counted under its rule (`ruleId`, else
  the driver's rule its `ruleIndex` names, else `(no rule id)`), its
  `level` (else its rule's default, else `warning`) the severity, its first
  location the place (a `file://` URI made relative to the tree's root, a relative
  one as it is). A result with `suppressions` none of which is under review
  or rejected is counted apart, the `suppressed` metric, and one of `kind`
  `pass` or `notApplicable` is no finding. Every run of the log counts, and
  a declared rule with no result is 0, so an empty `results` array is zero
  findings with the declared rules at 0.

| the SARIF says | the state | the gate |
|---|---|---|
| it reads, every invocation succeeded | `passed`, the counts as payload | the ratchet's judgement against the baseline |
| an invocation with `executionSuccessful: false` | `failed`, its notification or exit as the reason, the counts kept | **fails the run** where the baseline enforces it, a car's run or a release; reported (amber) under `report` |
| SARIF that does not read (not JSON, not 2.1.0, a run with no `results`), a command that cannot start, or a secret not held | `unavailable`, with why | **fails the run** under either policy, red |
| no SARIF at all (the output file not written, nothing on stdout), or a time-out (#2220) | no envelope: the tool **did not run**, its cause recorded | a car's run as `RT_STATIC_MISSING` says, where the baseline enforces it (`warn` names it on the first line, `fail` fails the run); a release **fails** under either |

Neither state is zero findings, and neither is a tool that merely did not
run: the stage writes `failed` or `unavailable` as its status, the ratchet
judges it by the state matrix, and the log, the wrapper's lines and the
report say it (`!! ruff failed its run`, `STATIC ruff unavailable (which
fails the run)`). A failed run's counts are never judged and never lower a
baseline. The check before the upload (`ci/static/local.mjs`) skips an
analyser unavailable on this machine, as it skips a tool that did not run:
the cloud run judges it. `ci/test/sarif.test.mjs` holds the ruff, bandit and detekt
fixtures' counts against a hand count and both states through the run's
final verdict.

## A reference adapter: Supabase migrations (#1504)

Migrations are not in the core: a product that keeps Supabase migrations
**declares** this check through the SARIF profile above, and it is the
product's choice, never the core's (the owner's grooming condition,
Discussion #1449 §3.1). The system ships the adapter and its declaration in
a folder of their own, `ci/adapters/supabase-migrations/`, never under
`ci/static/`, which the registry reads as the system's own analysers.

`node rational-trains/ci/adapters/supabase-migrations/check.mjs <migrations folder>`
prints one SARIF 2.1.0 run, driver `supabase-migrations`, on stdout. It is
static: it reads the migration files and git, never a database, never a
token, and applies nothing. Node's `fs`, `path` and `child_process` (`git`)
alone: no package, no network, no GNU-only tool.

**What it reads.** Only the migrations the branch **added or changed**:
every other file is history and is never judged, so a product's merged
migrations raise nothing until a car touches them. The changed files come
from the static context a cloud run uploads
(`<system prefix>ci/static-context.json`: its `files`, `removed` and
`added`, the files the branch added, untracked ones and a rename's new name
included). On a checkout, where that file is not in the tree (the check
before the upload, `rt-survey` without `--cloud`), they come from git:
`git merge-base HEAD origin/main` (the context's own base where it names
one), `git diff --name-status --no-renames <base>` and the untracked files.
With neither, or with an older context that names no `added`, the run says
`executionSuccessful: false`, "the changed migrations are not known here":
the profile's `failed`, amber under `report`, never zero findings.

**The reader.** Line comments, block comments (nested), single-quoted
strings, quoted names and dollar-quoted bodies (`$$ … $$`, `$tag$ … $tag$`)
are no statement's text; the rest splits on `;` into statements, each with
the line it starts on. An unclosed one is said, and the rest of the file is
not read.

**The rules**, each a `ruleId` at level `error`, placed at the file and the
statement's first line:

| rule | what raises it |
|---|---|
| `immutable` | a migration the merge base has, changed or removed (a rename is a removal and an addition). No mark exempts it: new behaviour is a new migration. The one way past it is the ratchet's raise with its `Ratchet-Raise-Approved:` trailer. |
| `drop` | `DROP TABLE`, `DROP SCHEMA`, `DROP TYPE`, `ALTER TABLE … DROP [COLUMN]`, `ALTER TABLE … DROP CONSTRAINT`, with or without `IF EXISTS` or `CASCADE` |
| `rename` | any `ALTER … RENAME` (`RENAME TO`, `RENAME COLUMN`, `RENAME CONSTRAINT`), and `ALTER TABLE … SET SCHEMA` |
| `narrow` | `ALTER COLUMN … [SET DATA] TYPE`, `ALTER COLUMN … SET NOT NULL`, `ADD COLUMN … NOT NULL` (or `PRIMARY KEY`) with no `DEFAULT` and not generated, `ADD CONSTRAINT`, `ADD CHECK`, `UNIQUE`, `PRIMARY KEY`, `FOREIGN KEY` or `EXCLUDE`, and `CREATE UNIQUE INDEX` on an existing table (a unique constraint by another name). A `DROP CONSTRAINT <x>` followed in the same file by `ADD CONSTRAINT <x>` on the same table is **one** `narrow`, at the add: a replaced constraint. |
| `data` | a top-level `UPDATE … SET`, `DELETE FROM`, `TRUNCATE`, `MERGE INTO`, or `INSERT … ON CONFLICT … DO UPDATE`: a backfill or a clean-up rewrites rows an older release may still read |
| `mark` | a `-- contract:` mark with no reason after the colon, not on a line of its own, or with no statement directly below it; it exempts nothing |

**What runs is read, whatever its quoting** (the grill's G2). Dollar
quoting alone exempts nothing executable:

- a `DO` block's body is read command by command, in order (each `ALTER`,
  `DROP`, `UPDATE`, `DELETE`, `TRUNCATE`, `MERGE`, `INSERT` and `CREATE` in
  it, and a `DO` nested in it), and its findings are placed at the `DO`; a
  table it creates exempts the commands after it, as at the top level, and a
  routine it defines or a dollar-quoted string in it stays inert;
- a `WITH` is read the same way, so a data-modifying CTE is `data`;
- a top-level `SELECT` or `CALL` of a routine this file defines reads that
  routine's body as executed here, and so do a `SELECT`, `CALL` or
  `PERFORM` of one inside a body it reads, and a `CREATE TRIGGER … EXECUTE
  FUNCTION` naming one (#1833): a trigger set here fires on the rows written
  after it, the migration's own among them;
- what cannot be read is **reported, never passed**: a `DO` body that runs
  dynamic SQL (`EXECUTE`, but `EXECUTE FUNCTION` in a trigger), a `DO`
  without a dollar-quoted body, a top-level `EXECUTE`, an unclosed string,
  comment or body. Each is a `toolExecutionNotification` with its file and
  line, and the run says `executionSuccessful: false`: the profile's
  `failed`, its findings still counted.

**Not findings**, each with its reason:

- a statement on a table **created earlier in the same file** (a new table
  has no older reader); `CREATE TABLE IF NOT EXISTS` is not "created here",
  since the table may be an old one, nor is a temporary table, which may
  share an old table's name;
- `DROP POLICY`, `DROP TRIGGER`, `DROP FUNCTION`, `DROP VIEW`, `DROP INDEX`
  and their `CREATE OR REPLACE`: access and code, not stored data;
- the body of a stored routine's definition (a function, a trigger
  function) that nothing in the file runs: it runs later, on rows written
  then, not as the migration;
- a widening: `DROP NOT NULL`, `DROP DEFAULT`, `SET DEFAULT`, a nullable
  `ADD COLUMN`, `ALTER TYPE … ADD VALUE`.

A routine defined elsewhere and called here runs a body this check cannot
see; it reads the migration's own text, not the database's schema.

**The contract mark.** A `-- contract: <reason>` comment on the line(s)
directly above a statement (only comment lines between them) belongs to that
statement alone. Its `drop`, `rename`, `narrow` and `data` results carry a
SARIF `suppressions` entry, `kind: "inSource"`, its `justification` the
reason: the profile counts it as the `suppressed` metric, and the report
still shows it. The next unmarked statement in the file is counted as ever.
For a replaced constraint, a mark above either the drop or the add exempts
the pair.

**How a product declares it.** It copies
`rational-trains/ci/adapters/supabase-migrations/supabase-migrations.json`
into its `RT_STATIC_ADAPTERS` folder, as written:

```json
{
  "contract": 1, "kind": "declaration", "seam": "static",
  "adapter": { "id": "supabase-migrations", "version": "1" },
  "invoke": { "profile": "command", "argv": ["node", "rational-trains/ci/adapters/supabase-migrations/check.mjs", "supabase/migrations"] },
  "enforcement": "report",
  "spec": {
    "tool": "supabase-migrations", "format": "sarif",
    "sarif": { "rules": ["immutable", "drop", "rename", "narrow", "data", "mark"] }
  }
}
```

- The argv names the system's copy plainly, from the root (not `./`), so the
  registry runs the tested tree's copy, which `copy-integrity` holds to
  `rational-trains.copy`: a branch cannot rewrite the check it is judged by.
- The migrations folder is the last argument, the product's
  `RT_MIGRATIONS_DIR` written out: an adapter sees no factory variable it is
  not granted (#462).
- It carries **no `spec.applicable.files`** (the grill's G3): a branch that
  deletes or moves the last migration leaves no folder, and its `immutable`
  must still be raised.
- **Report first, then enforce.** It starts with `enforcement: "report"` and
  a baseline in `report` mode, so a product's trains keep running while the
  findings show amber; a later car of the product's turns both to `enforce`
  with every rule at 0, and from then a new finding fails the run, named by
  its file and line.

Tests: `ci/test/supabase-migrations-adapter.test.mjs` (the fixtures in
`ci/test/fixtures/supabase-migrations/`, the first product's statement shapes: a
legacy file never read, one finding per rule, a replaced check, marks, bodies
and strings, a table created here, a destructive and a dynamic `DO`, a
data-modifying `WITH`; `immutable` from a context and from a throwaway git
repository; no context and no git; the validator's dry run of the reference
declaration; the registry under `report` and `enforce`; the last migration
deleted and moved; the context's `added`, beside its `files` and
`removed`).

## The doctor seam (#1506)

A product's own needs on a person's machine (its package manager, its
installed dependencies, its database CLI) are the product's to declare, never
the core's: the doctor (`train/doctor.mjs`,
[The doctor](doctor.md#the-products-checks-the-doctor-seam-1506)) runs them
after its core list and the code host's checks. A product declares each in
the `doctor/` sub-folder of its `RT_STATIC_ADAPTERS` folder, one `<id>.json`,
held to the envelope and to `lib/seams/doctor.schema.json`:

```json
{
  "contract": 1, "kind": "declaration", "seam": "doctor",
  "adapter": { "id": "pnpm", "version": "1" },
  "invoke": { "profile": "command", "argv": ["node", "./present.mjs", "--command", "pnpm"] },
  "enforcement": "enforce",
  "spec": { "label": "pnpm installed", "required": true, "fix": "corepack enable pnpm (or npm install -g pnpm)" }
}
```

- **The declaration's `spec`**: `label`, the line it prints; `required`; the
  `fix` its `fix:` line says; optionally `platforms` (`linux`, which takes
  WSL too, `wsl`, `darwin`), elsewhere it prints nothing.
- **The result's `payload`**: `found`, what goes in brackets after the label:
  one line of at most 200 characters (`pattern` and `maxLength`), never a
  value. A payload that breaks it is a `FAIL`, never printed.
- **The command profile alone**: the module profile stays the static
  seam's. The command runs in the checkout, its `./` and `../` arguments
  from the declaration's folder, its invocation and result in a temporary
  folder of its own, with the base and what it grants (#462, above), under
  a limit of 30 s; a secret it asks for and the doctor's environment lacks
  is a `FAIL`.
- **The working tree, never a merge base copy**: the doctor runs on the
  person's own machine (the registry's "On this machine" point, above), so
  `doctorDeclarations` in `ci/static/registry.mjs` reads the folder as the
  checkout has it, and `invokeDoctor` writes the invocation and reads the
  result as the static seam's `invoke` does.
- **The static stage never reads them**: it reads `<folder>/<tool>.json`
  alone, so a `doctor/` sub-folder changes no tool's name, and its files only
  join the merge base copy's digest.

How each state reads is the doctor's table: `passed` `ok`, `failed` `FAIL`
where it is required and enforced and `warn` otherwise, `not-applicable`
nothing, and a check that did not run a `FAIL` naming its file. The
reference declarations, **pnpm installed** and **node_modules present**,
and the script both run are in `ci/test/fixtures/doctor-product/`, for a
product to copy. Tests: `ci/test/doctor-adapters.test.mjs` (each state, a
timeout, no result, a broken table, a secret not set, a broken declaration,
the environment's canary, the static stage beside a `doctor/` folder) and
`ci/test/seams-validate.test.mjs` (the worked example, a two-line `found`).

## The product's path classes and comment syntax (#475)

`.rational/paths.json` at the product's root, held to
`lib/seams/paths.schema.json` and read by `lib/product-paths.mjs`, extends
three of the factory's tables; it never takes an entry of theirs away. No
file: the factory's tables alone.

```json
{
  "generated": ["^app/build/generated/"],
  "test": ["^app/src/androidTest/"],
  "binary": ["\\.aab$"],
  "ui": ["^app/src/(screens|components)/"],
  "comments": [{ "files": "\\.nim$", "start": "^#" }]
}
```

- **The reviewers' input.** Five classes, each a list of JavaScript regular
  expressions matched against a path from the root: `generated`,
  `lockfile`, `docs` and `binary` are named to the reviewers and never
  shown; `test` is shown after the source, so over the budget a test is
  named, never the code it tests. `cloud-reviewer/lib/diff.mjs` reads the
  file **at the review's base commit**, as the reviewers' facts are read: a
  PR cannot hide its own code by adding to the list. A hand-made brief
  (`--paths`) skips the filter, as before.
- **`ui`: what a person sees** (#1508), the product's class alone: the
  factory's table has no `ui` entry. A UI file is source to the reviewers and
  to the line counts, shown as before. The release queue reads the class **at
  the merge base**, so a branch cannot drop its own paths from it: a car whose
  changed files (`base..head`) match it merges only with a proof on its head,
  a `car_proofs` row or an `e2e_runs` row whose flows all passed, or on an
  earlier head of the PR with no `ui` file changed since
  ([Cloud reviewer](cloud-reviewer.md#the-queue-merges-on-the-journals-evidence-1508)).
  No `ui` class, or none of the car's files in it: no proof is asked. Whether
  the system's own repository names `train/ops/` as UI is the owner's choice.
- **The factory's own classes now know other stacks' tests**: a `test/` or
  `tests/` folder anywhere (`app/src/test/…Test.kt` among them),
  `*Test.kt`, `*Tests.swift`, `*Spec.scala`, `*_test.go`, `*_test.dart`,
  `test_*.py`.
- **Line kinds** (`lib/line-kinds.mjs`): `//` and `/* */` comments are
  counted in Kotlin, Java, Scala, Groovy and Gradle, Swift, Dart, Go, Rust,
  C#, C and C++ beside JavaScript, TypeScript and CSS; any other syntax is
  the product's `comments` entry, tried before the factory's. The counts read
  the working tree's file; a file that breaks the table stops the count,
  every problem named, never a class read as empty.
- **The scorecard's tools come from the registry's run**: every tool that
  ran with no column of its own in `v_train_scorecard` (a product's, or a
  system tool added later) is listed in `static_other_tools` with its
  findings (`detekt 4, ktlint 0`), and the Quality history's Code health
  line shows it. BigQuery serves the column after `setup.sh --views`.

## Gauge I end to end: the smoke (#1195)

Each car above tests its own seam; `ci/test/gauge-i-smoke.test.mjs` walks
them together, so a seam that only works alone fails it. Its product is
`ci/test/fixtures/gauge-i/product/`, a small Python service with no
`package.json` and no npm or pnpm lockfile, with the system copied in as a
product holds it; `ci/test/fixtures/gauge-i/tools.mjs` stands in for `uv`,
`protoc`, `pytest`, `ruff`, `mypy` and `bandit`, so no Python is needed, and
nothing reaches a cloud, a network, a real `gh`, a push or the queue.

- **The envelope** (#454): the product's lanes, CI and type check
  declarations hold their tables, and `validate.mjs` dry-runs its two
  static adapters on its tree.
- **The runner's image** (#457, #456): `runner-tag.mjs` stages
  `pyproject.toml` and `uv.lock` under the product's Dockerfile, and only a
  declared input moves the tag.
- **The cloud step on this machine**: what `cloud-test.sh` hands over (the
  merge base's adapters materialized, the tree packed, the facts resolved),
  then `local-run.sh`. In one scratch tree: the install and the preparation
  (#457, #456), the `cmd:` suite and the lanes file (#458), their JUnit
  reports read (#459), the lint, format and type checks as declared commands
  (#460), the product's SARIF analyser and its module adapter run from the
  merge base's copy in their own environment and judged against their
  baselines (#461, #462, #463), and the journal's rows with their identity
  (#1197). A branch that adds an adapter named `rt-tsc` fails the run.
- **The review's path classes** (#475): its generated code and lockfile are
  named and never shown, a test comes after its source, and a `.pyi`
  comment is read by the product's own syntax.
- **The CI source** (#1193, #1198, #1194): the required checks of a
  stand-in GitHub on the PR head are the car's evidence, which the queue's
  skip reads; the queue's step publishes its candidate and goes on only when
  its CI is green on that SHA, never on the PR's earlier head.

It names in its first line what waits for a later gauge: Gauge II's removal
of the core's JavaScript assumptions and Gauge III's targets.

## The validator

```
node rational-trains/lib/seams/validate.mjs <declaration> [--tree <dir>]
```

1. The declaration against the envelope and its seam's table.
2. A dry invocation: the tree (`--tree`, or a one-file tree; a link is
   followed to its target, #1315) copied into a
   temporary folder and committed in a fresh repository, whose commit and
   tree are the invocation's `source`, with `dry: true`, scope `full` and no
   identities named.
3. The result it wrote against the envelope, the state matrix (a reason
   where the state needs one, a payload only from an executed state) and its
   seam's table; that it answers the invocation, and that its `raw` is in
   the report folder. An adapter that wrote a result but did not finish (the
   dry run's 120 s timeout, its output limit, or a signal) holds nothing: the problem
   names why it was cut short (#1832).

A product adapter (`"kind": "product-adapter"`, [above](#the-product-adapter-1935))
is checked against `adapter.schema.json` and its managers alone, with no dry
run.

It exits 0 when all hold, 1 with every problem on its own line
(`<declaration>: $.source.commit: missing`), 2 on a usage error, and removes
its temporary folder. The tables use only the JSON Schema it reads (`$ref`,
`type`, `enum`, `const`, `pattern`, `minLength`, `maxLength`, `minimum`, `minItems`,
`required`, `properties`, `additionalProperties`, `items`); the test refuses
a table with any other keyword, which it would skip.

**The worked examples** are `ci/test/fixtures/seams/`: a declaration and a
result for each seam and a stand-in adapter, run by
`ci/test/seams-validate.test.mjs`.
