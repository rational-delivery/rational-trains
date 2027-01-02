# Static analysis: deps (dependencies as telemetry)

> **Status:** built · **Issue:** #1756

**Status:** the collector exists since #1756 (train 0.5.38), **report-only**.
It runs where a deployment's baselines name it (`RT_STATIC_BASELINES`); the first product
turned it on in #1763 with `.rational/baseline/deps.json` in `report` (and the
same file in the old copy `rational-trains/ci/static/baseline/`, for the
calibration).

One of the tools of [Static analysis](../static-analysis.md), which has the
rules every tool follows. This page has what is the `deps` collector's own.

## Why it is telemetry, never a gate

Discussion #1744. OSV already gates critical and high vulnerabilities in every
run ([osv](osv.md)). Dependabot's alerts lived only on GitHub (9 open on
2026-10-26), and how far the packages are behind was not counted at all. Both
are figures to watch, not defects: an old version is not a bug, and a
Dependabot alert repeats what OSV already holds. The system's own repository
also has Dependabot open its update pull requests, from
`.github/dependabot.yml` (#1978): weekly, npm's minor and patch updates
grouped in one, the GitHub Actions in another, and a few open at a time.

So **the ratchet refuses `enforce` for it**. The adapter exports
`REPORT_ONLY` with that reason: under a baseline in `enforce` the stage does
not run it, and the ratchet reads that baseline as one that cannot be read,
which **fails the run**. Its modes are `off` and `report`.

## What it counts

Two halves, each counted or not on its own.

| half | where from | its rules |
|---|---|---|
| Dependabot | `GET /repos/{owner}/{repo}/dependabot/alerts?state=open`, the repository from `rational-trains/lib/config.mjs`, 100 a page, following GitHub's `Link` header (on `api.github.com` only, so the token never goes to another host) | `dependabot-critical`, `dependabot-high`, `dependabot-medium`, `dependabot-low`, by the advisory's severity; `dependabot-unrated` for an alert with none |
| outdated | the product's package manager, by the root's lockfile (`managerOf()`, as osv reads it, #1753): `pnpm outdated --recursive --format json`, or `npm outdated --json` | `outdated-major`, `outdated-minor`, `outdated-patch`, by the first of the three numbers that differs between the version in use and the latest; `outdated-other` for a pre-release, a version ahead of latest, or one that cannot be read |

- **A half that counted writes every one of its rules**, a 0 included, so
  "none open" is a 0 in the journal: `dependabot-unrated` too (#172), so a
  week whose alerts all had a severity reads 0 there, not NULL.
- **A half that did not count writes no rule at all**, never a 0, and says why
  in the tool's reason, which the log line, the report and the tool's journal
  row carry: `dependabot not applicable: no token (...)`. The tool is `ok`
  while the other half counted; with **both** halves not counted it **did not
  run**, with both reasons.
- **Counts only in the journal.** Each finding's place is the package's name,
  so `static/deps.json` in the run's report folder names the packages, while
  `static_findings` holds the rule rows' counts and no name (`testRuns.mjs`
  writes no place).

### When a half is not counted

| the half | what happened | its reason starts |
|---|---|---|
| Dependabot | no token: `RT_GITHUB_ALERTS_TOKEN` empty, and `gh auth token` not there or not signed in | `not applicable` |
| Dependabot | with a GitHub App (#2960): the App has not the permission, or its token cannot be made | `not read`, with what mends it |
| Dependabot | GitHub answers 401, 403 or 404 (the token cannot read the alerts, or they are off) | `not applicable` |
| Dependabot | another status, GitHub not reached (the network error's code only), no list, more than 50 pages | `did not run` |
| Dependabot | the read before the tests (#1420): GitHub silent for 60 s, the read failed, or `report/dependabot.json` is not JSON or holds no half | `did not run` |
| the whole tool | no lockfile at the root (`FROM_ROOT`, as osv; #1763): a blank product reads it as not applicable, never a failed release | `not applicable` |
| outdated | both lockfiles (`managerOf()`'s `ConfigError`, caught) | `did not run` |
| outdated | no registry: the manager exits with no list (`ERR_PNPM_META_FETCH_FAIL`, an npm `E…` code) | `did not run` |
| outdated | an exit status other than 0 or 1, or one that disagrees with the list (1 with nothing listed, 0 with something) | `did not run` |

## The token

- **Where it comes from:** the environment's `RT_GITHUB_ALERTS_TOKEN`; else, where
  the deployment has a GitHub App, a token of the App's for this repository's
  alerts alone (#2960), and `gh` is not asked; else, on a developer's machine,
  `gh auth token`. In a cloud run, only the read before the tests (below) has it.
- **In the cloud:** the Secret Manager secret `ci-github-alerts-token`, a
  fine-grained token for this repository only with *Dependabot alerts: read*,
  readable by `ci-tester`. **A person creates it**: no agent creates a secret.
- **Until it exists nothing fails.** A build that asks Secret Manager for a
  secret that is not there fails before it starts, so the launchers ask only
  when it exists:
  - `rational-trains/ci/cloud-test.sh` runs `gcloud secrets describe
    ci-github-alerts-token` and, without it, takes out every line of
    `cloudbuild-tests.yaml` marked `# alerts-token`. The `secretEnv:` and
    `availableSecrets:` lines are marked `# secrets` and go only when neither
    the app's `.env` (`# app-env`, #1694) nor the token is fetched.
  - `rational-trains/ci/coverage-daily.sh` drops the token from the rendered
    nightly build the same way. The scheduler keeps the copy it was given, so
    once the secret exists, run `coverage-daily.sh schedule` again.
- **Read before the tests, held by no process after it** (#1420). The build
  hands the secret to the one `tests` step, which runs the product's install,
  lanes and Vitest too, as the same user, who can read every process's
  `/proc/<pid>/environ`. An `unset` changes what a shell's children get, not
  that file (close-out #1312, L6), and the static stage runs beside the
  product's lanes. So `run-tests.sh` begins with it: before anything of the
  product runs, the collector's `deps.mjs --before-tests
  report/dependabot.json` asks GitHub with the token, 60 s at most, and writes
  the Dependabot half; then the script starts again under `env -u
  RT_GITHUB_ALERTS_TOKEN`, the same process with an environment that never had
  it. The stage's `deps` reads that half from the run's report folder
  (`ctx.reportDir`) and asks GitHub nothing, so no lane, no static tool and no
  file of the run holds the token. A half older than an hour
  (`BEFORE_TESTS_MAX_AGE_MS`) is a past run's, left in a report folder a local
  run reuses: the stage leaves it out and reads the half afresh, or says why
  it could not (#1462).
- **The other secrets of the tests build.** The app's `.env` (`APP_ENV`) is
  the product's own, written to disk for its tests, and stays in their
  environment. The nightly builds' `NTFY_TOPIC` and `DEPLOY_KEY` stay in steps
  and containers of their own. Still in reach: the build's service account,
  whose token any code of the step can take from the metadata server, and
  which reads this secret. Closing that is a change of service accounts and
  their access, a person's step.
- **Never printed, logged or written.** It goes into one request header. A
  reason carries a status code or an error's code, never a response, a
  message or a header. `deps-1756.test.mjs` runs the adapter with a token and
  looks for it in every result and reason.

## Not in the check before the upload

The adapter exports `NOT_LOCAL`: `local.mjs` (#1779) skips it and names why
(it asks GitHub and the registry over the network, and holds nothing). The
cloud run counts it.

## The scorecard

`v_train_scorecard` takes `dependabot_open` (the `dependabot-*` rules summed)
and `outdated_major` from the train's run, **with no mark**. Each is NULL when
the tool did not run, and `dependabot_open` is NULL too when the Dependabot
half was not counted (no rows), never 0
([Quality metrics](../quality-metrics.md#the-figures)).

## Tests

`rational-trains/ci/test/deps-1756.test.mjs`, with a stand-in GitHub API and a
stand-in `outdated` output: the counts by severity and lag over two pages, a
`Link` to another host not followed, no token and a 403 as not applicable, no
registry and no lockfile as did not run, both halves gone as did not run, the
token in no output, `enforce` refused by the stage and the ratchet, `local.mjs`
skipping it, and the builds fetching the secret only where it exists.

`rational-trains/ci/test/alerts-token-1420.test.mjs` runs `run-tests.sh
--workspace` on a scratch tree with a stand-in token and a stand-in GitHub:
the product's install, prepare step, extra lane and suite each look through
`/proc` at their ancestors up to the script and at everything the script
started, the static stage among them while its `deps` runs, and find the token
nowhere; GitHub was asked once, with it, and the stage counted those alerts. A
control shows the same look finds a shell that only unset it and a sibling
given it. The read's 60 s bound and an unreadable half are tested there too.
