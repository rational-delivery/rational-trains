# Tests in the cloud: the full suite, static analysis, coverage and the reader flows

Read before a push or a full test run (#1443: `CLAUDE.md` names this
file and loads none of it). The small loop between fixes is the
product doctrine's (the page `CLAUDE.md` imports, "Running and testing the app").
Each rule is a line or two; its reasons are on the page it links.

**The full suite runs where the deployment runs it** (#468):
`rational-trains/ci/cloud-test.sh [label]` from any worktree,
uncommitted changes included: the linter, the format check (#1543), the type check, the node lanes, the
static analysis and Vitest, at the run's tier (below), with a one-page report: in Google Cloud, with `gcloud` signed in to the project
`rational-trains.env` names (#944), or on this machine without it (below)
([Tests in the cloud](/docs/designs/cloud-reviewer.md#tests-in-the-cloud)).

- **Without Google Cloud the same command runs here** (#213): with
  `RT_GCP_PROJECT=none`, `cloud-test.sh` keeps its name and flags and runs the
  build's step on this machine (`ci/local-run.sh`), **one run at a time on the
  machine** (a lane's run waits for the slot, saying so). The report is in
  `<state folder>/reports/<run>/`, a `file://` link, kept 30 days; the cache,
  the journal's rows and the inbox's result file are a cloud run's, and the
  car report reads **Tests on this machine**.
  `node rational-trains/lib/test-executor/select.mjs --choose` says which
  executor a run takes. A `RT_GCP_PROJECT=none` set for one run, on a
  deployment whose files name a project, runs it here and still records it in
  the deployment's journal, BigQuery, never in the pull's local copy (#1474).
  **`RT_TEST_EXECUTOR`** (#2221) says where the step runs, whatever the
  journal: `cloud-build`, `local`, **`image`**, `image,local` or `kubernetes`
  (#2229). Cloud Build and Kubernetes run in the parts their free capacity
  allows, one part where it cannot be read, merged into one verdict (#2236). Unset, Cloud Build with a project and this
  machine without; `RT_LOCAL_RUNNER` (`host`, `image`, `image,host`) is its
  legacy alias, said once when read. `image` runs that step inside the cloud's
  runner image, with its tools, built here by `docker` or `podman` when its
  tag is missing (a few minutes, once) and run by its id with your uid and gid
  (#746), for the machine's own architecture, amd64 or arm64 (#2231).
  With neither engine answering, `image` stops the run with the reason before
  it starts (exit 64, nothing recorded), and **`image,local`** runs it on the
  host, its record saying it fell back from `image` (#2168); `local` requires
  no container runtime. The journal's `runner` column, the cache and the car
  report's line name where each run ran
  ([In the runner image](/docs/designs/cloud-reviewer.md#tests-in-the-cloud)).

- **A pinned product's run carries the release its pin names** (#2753):
  `cloud-test.sh`, `cloud-e2e.sh` and `cloud-sweep.sh` first have the
  installed `rt` lay and check that release in `rational-trains/`
  ([How a release is laid](/docs/designs/binary-install.md#how-a-release-is-laid-2749)),
  then start again from it, once, before they read a setting. The bundle takes
  the release's files from the checked folder, as git, which ignores them,
  lists none. An edit made there is laid over and named, so it never reaches a
  run. With no `rt` in `~/.local/bin`, a digest that is not the pin's, or a
  release that cannot be fetched, the run stops with the reason and nothing
  goes up. The build itself never lays and never fetches: its copy check holds
  the unpacked folder to the pin. A product with a committed copy runs as
  before. The two scheduled builds start from a clone, so their own `lay` step
  installs and lays the release the clone's pin names, before anything runs
  from the folder (#2757). A release that cannot be laid fails the build by its
  name and pushes that line to the phone (#2801).
- **Before a push, that is the whole test step**, once:
  `rational-trains/ci/cloud-test.sh`, which records its own run (the journal,
  the report, the inbox's result file; no gstack binary, #110). Do not also run the
  linter or the lanes locally. A car's run is the **car tier**: affected under
  `RT_TEST_SCOPE=affected`, full under `full`.
  A product whose test source is its own CI (`RT_TEST_SOURCE=ci:<file>.json`,
  #1198) runs `node rational-trains/ci/car-evidence.mjs` instead, after the push
  and the PR: it waits for the required checks on the PR head and records
  them where a cloud run's record goes; never `cloud-test.sh` by hand
  ([The car's test step](/docs/designs/product-seams.md#the-cars-test-step-1198)).
- **A run in Cloud Build stops itself before the build's limit** (#2810): its
  tests end 240 s before the build's 3000 s, and the report still goes up,
  FAILED, with a line per lane or check stopped: `STOPPED the ci lane at 2760 s,
  240 s before the build's limit: 1 test file had not ended (…); 41 had not
  started`. Read the files it names first: a hang names the same one again, a
  slow machine others. A log with no `== tests started` line is a build whose
  script never began
  ([The run stops itself](/docs/designs/cloud-reviewer.md#the-run-stops-itself-before-the-builds-limit-2810)).
- **A failed test is flaky only on the same commit's evidence** (#1482, rt Discussion #1138):
  - The evidence is a `test_files_flaky` row whose `commit` is the failing
    commit (full runs only, no dirty, coverage or affected ones), or a failed
    run followed by a passing run on the same commit (the board's Flaky runs).
  - The Factory Center's `flaky_files` groups the commit away: it points at
    files known to be flaky, and is never evidence (#1556).
  - A car's run is affected-scope, so the evidence on a car is one more run
    of the same commit with `cloud-test.sh --full`. Run it once, never a third time.
  - A pass on an earlier commit is no evidence.
  - Without the evidence, the failure is unresolved and is the commit's: fix
    it, or triage it and say so on the car's PR.
  - A build, static-analysis or infrastructure failure is never a flake: triage it.
- **Test Tiers: which tests a run runs** (#1837). The linter, the format and
  type checks, the product's lanes and the static analysis always run whole;
  the tier is Vitest's, and on a car's run the system's own lanes' (#1229:
  `test:reviewer` and `test:ci` run the covering tests of the car's changed
  files; any doubt, or more than 0.55 of their files, runs them whole).
  - **Car: affected.** A car's run, and the queue's run of it into the train
    branch, run the tests its change can reach: `select-tests.mjs` hands its
    changed files and the product's `RT_TEST_ALWAYS` to `vitest related`.
    **Any doubt is full**: a file `RT_TEST_FULL_TRIGGERS` matches, a deleted
    file, a base that cannot be read, no change, a product that cannot select.
  - **Release and nightly: full.** The release into `main` (`--release`),
    every coverage build (`--coverage`, the nightly's), a survey, whatever
    `RT_TEST_SCOPE` says.
  - **The train branch, nightly: full** (#1828). the nightly train job
    (`RT_NIGHTLY_TRAIN_JOB`) runs the whole suite on the running `train/*` branch, so a break between two
    affected cars shows the next morning, not at the release.
  - **To force full**, `rational-trains/ci/cloud-test.sh --full [label]`: a
    change whose reach the import graph cannot show.
  - **The report's head says the tier**: `Tests: affected, N of M files
    (reason)` (N the files Vitest ran, M the app's test files) or `Tests: full
    (reason)`; the same in the wrapper's `TESTS` line and the car report's
    "Tests in the cloud" line. An affected green is the car's verdict, never
    the suite's: the suite's health figures count full runs only (#1826).
  - **Train #1837 ships `RT_TEST_SCOPE=full`**: every run stays full, as before
    the tiers, until #1835 flips the default to `affected` after the manual
    tail (`setup.sh --tables`, `check-views.mjs --unchanged`, `setup.sh
    --views`)
  ([Test Tiers](/docs/designs/cloud-reviewer.md#test-tiers-what-a-run-tests-1822-1823-1827),
  [which runs each view counts](/docs/designs/quality-metrics.md#which-runs-each-view-counts-1826)).
- **The machine follows the run's kind** (#1663): a car's run, the queue's into
  a train branch and a `--full` one by hand take `RT_CAR_TEST_MACHINE`
  (`E2_HIGHCPU_8`); `--release`, `--coverage`, `--survey` and the nightly
  builds take `RT_TEST_MACHINE` (`E2_HIGHCPU_32`). Each run is priced at its own
  ([Tests in the cloud](/docs/designs/cloud-reviewer.md#tests-in-the-cloud)).
- The lanes: the system's own, `test:reviewer`
  (`rational-trains/cloud-reviewer`) and `test:ci` (`rational-trains/ci/`),
  and the product's, by its facts (#1547): its main suite, the app's
  `RT_TEST_COMMAND` script in `RT_APP_DIR`, and the extra lanes `RT_TEST_LANES`
  names, all in `rational-trains.product.conf`
  (`node rational-trains/lib/product.mjs --show` prints them). The product's
  lanes by name are its doctrine's.
- **The release into `main` traces the system lanes** (#1511): its run
  records what each lane test reaches into its report's `test-reach.json`, and
  leaves the machine the newest; no other run traces, the trace costing more
  than a tenth of the lanes' time
  ([The test reach map](/docs/designs/cloud-reviewer.md#the-test-reach-map-1511)).
  A car's run skips an unbounded lane test the machine's map bounds and nothing
  changed since reaches; a map missing, unreadable, of another version or of a
  commit the checkout lacks runs them all and says `reach: no map (…)` (#1512).
- **The system's lanes run only where the system is tested** (#1810, #2154):
  the product's `RT_SYSTEM_LANES` (`run` or `skip`, in
  `rational-trains.product.conf`) decides; without the line, a named
  deployment's run (`RT_DEPLOYMENT` set) skips them, and so does a copy of the
  system that came without its test folders (the plugin's zip carries none);
  any other run, the first deployment's, runs them. Skipped, `test:reviewer`
  and `test:ci` read `skipped: tested where the system lives`, neither pass nor
  fail (their tests read the first product's files and assert its content);
  the product's own lanes run as ever. On the move day the first product's file gains
  `RT_SYSTEM_LANES=skip` and the system's own repository says `run` (#1428).
  In their place, two checks that fail the run:
  **the system smoke** (`rational-trains/ci/system-smoke.mjs`, seconds: the
  settings loader, the product's file, the entry points imported once,
  `gate.sh`) and **the copy's integrity**
  (`rational-trains/ci/copy-integrity.mjs --check`: every file under
  `rational-trains/` against the record `--write` made in
  `rational-trains.copy`, or against the release `rational-trains.pin` names;
  neither is `absent`). A run that keeps the lanes
  runs neither and is as it was
  ([A second deployment](/docs/designs/second-deployment.md#7-what-a-products-cloud-run-checks-of-the-system-1810)).
- **What a product must provide** (#1694): `RT_APP_DIR` and its
  `package.json`; the rest it may lack. The app's `lint` or `typecheck` script
  missing is `absent`, `RT_TEST_COMMAND=none` is "no tests ran", neither fails;
  the system's lanes run by their own command, with no `test:*` script; the
  app's `.env` is `RT_APP_ENV_SECRET`'s secret or `none` (unset: `ci-app-env`
  for the first deployment only); a static tool whose packages the app does
  not install, or whose files the repository lacks (#1753), is
  `not applicable`, never a failure, a release's included
  ([What a product must provide](/docs/designs/cloud-reviewer.md#what-a-product-must-provide-and-what-it-may-leave-out-1694)).
- **A product's browsers go into the runner image, at `/opt/ms-playwright`**
  (#2534): the system's image sets `PLAYWRIGHT_BROWSERS_PATH` to it, and every
  executor's run reads it, whatever its home or user. The image ships no
  browser: `RT_INSTALL_COMMAND` runs
  `npx playwright install --with-deps chromium` after the packages, with
  `RT_INSTALL_INPUTS` naming the manifest and the lockfile. The same command
  installs a lane's worktree and a host run, where `--with-deps` asks for
  sudo, so keep the browser to the image's root:
  `npm ci && if [ "$(id -u)" = 0 ]; then npx playwright install --with-deps chromium; fi`.
  The folder is readable and writable by every user, so a test run may install
  a browser itself. A product's own Dockerfile (`RT_RUNNER_DOCKERFILE`) sets
  its own `ENV` and opens the folder the same way. This change of the image
  rebuilds each product's once (its tag hashes the template).
- **Static analysis** (#670) runs in the cloud run beside Vitest. Each tool has
  one file, `.rational/baseline/<tool>.json` (the product's calibration, where
  `RT_STATIC_BASELINES` says, #1080; `none`: no product baselines, only the system's
  tools run, #1811; the old copy in `rational-trains/ci/static/baseline/`
  is read only under `RT_PRODUCT_FACTS=off`): its mode (`off`, `report`,
  `enforce`) and the findings allowed per rule. **In `enforce` a rule above
  its baseline fails the run**, naming the rule, both numbers and the places
  in the files the branch changed: **fix the new finding, never raise the
  number**, and a suppression carries its reason next to it. A tool that **did
  not run** fails nothing in a car's run (an enforced one is named on its first
  line, and one that timed out or left no result fails it under
  `RT_STATIC_MISSING=fail`, #2220), and holds nothing until it runs again; **a release into `main` does not open without every enforced tool's
  result** (#1700): there it fails the run, naming the tool and why, and the
  queue runs it once more before it stops. **Nor does a car merge into a train
  branch without them** (#2341): the queue reuses no car run whose record
  lacks an enforced tool's result, runs its own once more when that one lacks
  it, and holds the car at a second such run, naming the tool and why; a tool
  only not installed holds nothing. **Only the train's release lowers a
  baseline** (#2341), on the merged tree and with no approval: a car that
  removes findings leaves the baseline as it is, and a car's run into a train
  branch fails on a count it lowered; put the count back
  ([Static analysis](/docs/designs/static-analysis.md#lowering-a-baseline)). **A raised
  baseline needs the CEO's approval** (#1704): `--update <tool> --raise
  --approved <the link to the CEO's approving comment>` writes it and prints
  the trailer its commit must carry, `Ratchet-Raise-Approved: <link>`. Every
  cloud run fails a baseline raised over the merge base's (by the flag or by
  hand, in either baseline folder) unless the commit of the branch that raised
  that rule carries that trailer; an uncommitted raise has none
  ([A raise needs the CEO's approval](/docs/designs/static-analysis.md#a-raise-needs-the-ceos-approval-1704)).
- **Before the upload, the static stage runs here** (#1779): `cloud-test.sh`
  runs `rational-trains/ci/static/local.mjs`, the cloud stage's adapters,
  baselines and ratchet, at most half the cores the machine's load leaves free
  at once, and **a rule above its baseline stops the run before
  anything goes up**, with its places, in about half a minute. It writes no
  baseline and nothing to the journal. A tool that cannot run here (no binary,
  no rules: Semgrep, OSV-Scanner, gitleaks) is **skipped and named, never a
  "did not run"**, and the cloud run judges it; the raise check (#1704) and a
  release's rules (#1381, #1700) stay the cloud's, and a `--release` or
  `--coverage` run skips the check. `--no-local-static` sends a run up anyway.
  **The cloud stage stays the verdict**; the car report shows both times
  ([The check before the upload](/docs/designs/static-analysis.md#the-check-before-the-upload-1779)).
- **A repository nobody measured starts with a survey** (#1757):
  `node rational-trains/ci/survey.mjs [--cloud]` (bin `rt-survey`) runs every
  product collector once in report mode and the suite's coverage once within
  `RT_SURVEY_COVERAGE_MINUTES`, gating nothing, and commits draft baselines
  (mode `report`) and its report to a new branch `survey/<date>`, never to the
  current one; a pull request accepts them. `--cloud` is
  `cloud-test.sh --survey`, a coverage build labelled survey, so no pass rate
  counts it
  ([The first pass: survey](/docs/designs/static-analysis.md#the-first-pass-survey-1757)).
- **An error fails the lint lane; a warning is held by the ratchet** (#670,
  on since #671: `.rational/baseline/eslint.json`). Every rule of the config
  is counted, and one the baseline does not name is allowed 0,
  `exhaustive-deps` among them: a rule above its baseline fails the cloud run
  like any other tool's
  ([reading a failure, lowering a baseline](/docs/designs/static-analysis.md#reading-a-failure)).
- **Coverage is a build of its own** (`rational-trains/ci/cloud-test.sh --coverage`). The
  nightly one's verdict is read (#1699): a red night fails its Cloud Build,
  pushes to the phone, and shows in the Quality history and the weekly report
  (query 12); its figures count either way
  ([Quality metrics](/docs/designs/quality-metrics.md)). A build that lost a
  lane's coverage is **incomplete, never an excess** (#2342): crapper counts
  the measured files its LCOV names nothing for, and one far above the
  baseline's own build is refused as one to take again, naming no function.
  The queue takes its own once more, then holds
  ([crapper](/docs/designs/static-analysis/crapper.md#an-incomplete-coverage-build-is-taken-again-2342)).
- **A reader's flows run end to end in the cloud** (#667), `rational-trains/ci/cloud-e2e.sh`,
  **dev only**, at every train's close-out and for a car whose change touches
  a flow; not part of the test run. A writing test account writes only the
  rows it names as its own and removes them; a read-only one only reads
  (the product's End-to-end flows page, `docs/designs/e2e-flows.md`: the flows
  and their accounts are the product's).
- **A car runs the flows its change reaches** (#1830), once its PR is open and
  its preview is built, before Ready for Deployment:
  `node rational-trains/ci/e2e-select.mjs` prints them (a flow whose `covers`
  folders, #1829, hold a changed file, or whose own file changed; none for a
  docs-only change or `RT_QA_DIR=none`), and when it prints any,
  `rational-trains/ci/cloud-e2e.sh --url <the car's preview> --flows <them> car-<issue>`
  runs them on dev. The car report shows the selection or the run: each flow,
  pass or fail, and the report link with every step's screenshot. **A failed
  flow is a finding of the car**, verified like a review's
  (`car-report.mjs --e2e-verdict <flow>=real|false:<why>`): a real one is
  fixed as a P1/P2 is, and the result **never holds the car by itself** (it is
  not in `readyToDeploy`)
  (the product's End-to-end flows page, "When it runs").
  An entry of `covers` takes one of two forms (#2451), both written by the
  product in `COVERS`, in `<RT_QA_DIR>/flows/index.mjs`:
  `holdings: ['src/pages/holdings/', ':/packages/domain/src/']`. An entry is a
  path from the app's folder (`RT_APP_DIR`); one that opens with `:/` is a path
  from the repository's root, for code the app uses from outside its folder.
  Both match by prefix, so a folder ends with its `/`. A `:/` entry with
  nothing after the mark, or with an empty, `.` or `..` part, stops the
  selection (exit 1), naming the flow and the entry. A product with a check of
  its own on `covers` widens it to take `:/` when it adopts the form.
