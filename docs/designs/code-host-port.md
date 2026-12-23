# The code-host port (#1582, #1997)

> **Status:** approved · **Issue:** #1582
>
> **Built so far:** part 1, the port, its GitHub implementation and the fake host (#1997); the queue and its helpers move onto it in #1998 and #1999.

The release queue's pull-request reads, checks and merge, behind one
interface, so a GitHub App (#1966), GitLab (#1967) and Forgejo (#1968) plug in
later without the queue knowing which host it talks to. Part 1 (#1997) is the
port and its GitHub implementation; the queue moved onto it in #1998 and its
helpers in #1999, with no change in behaviour.

## The operations

`lib/code-host/port.mjs` names the operations the queue uses, and only those:

| operation | what it answers | the `gh` call on GitHub |
|---|---|---|
| `field(pr, name)` | one field of a pull request: `head`, `state`, `title`, `branch` or `mergeCommit` | `gh pr view <pr> --json <field> --jq <path>` |
| `view(pr)` | the head commit, head branch and title in one read | `gh pr view <pr> --json headRefName,headRefOid,title` |
| `openPrs()` | the open pull requests, each with its number, title and head branch | `gh pr list --state open --limit 200 --json number,title,headRefName` |
| `files(pr)` | every path the pull request changes, a rename's old path too | `gh api --paginate repos/{owner}/{repo}/pulls/<pr>/files?per_page=100 --jq …` |
| `checks(sha)` | the checks at a commit, as `ci/ci-status.mjs`'s GitHub host reads them | that host's own calls |
| `registration(pr, sha)` | whether every producer of checks that applies to the pull request has registered at its head `sha` (#2155): `none`, `complete`, `incomplete` or `unknown`, with each registered run | `gh pr view <pr> --json headRefOid,headRefName,baseRefName`, then once per commit the files, the workflow files at `sha` (one GraphQL read) and `actions/workflows`, and at every read `actions/runs?head_sha=<sha>` |
| `releases(repo)` | the releases' tags, each draft or published | `gh release list --repo <repo> --json tagName,isDraft --limit 1000` |
| `setTitle(pr, title)` | nothing | `gh pr edit <pr> --title <title>` |
| `merge(pr, head)` | nothing; a merge commit only while the head is exactly `head` | `gh pr merge <pr> --merge --match-head-commit <head>` |

The tracker (sub-issues, labels, comments) and CI are not here: they are other
ports, but for the part below.

## The issue tracker (#2608)

`IssueTracker` in `port.mjs` is what a tool that files an issue by itself needs,
in the same results and refusals:

| operation | what it answers | on GitHub (`githubTracker` in `lib/code-host/github/issues.mjs`) |
|---|---|---|
| `openIssueWith(marker)` | the open issue whose body holds the marker, or null | `gh issue list --state open --search '"<the marker's words>" in:body' --json number,url`: GitHub finds it, and no tool reads a body |
| `createIssue({ title, body, kind, priority, side })` | its number and URL; a refusal is `indeterminate` | `gh issue create`, the labels `bug`, `P1` and the product's side |
| `advisories()`, optional | the open critical and high advisories, each with its package, id, vulnerable range and first patched version | Dependabot's alerts, by `ci/static/deps.mjs`'s reader, and only where `gh api repos/<repo>` says `private`: an issue of any other repository would publish them |

A tracker with no advisories leaves the third out, and its caller goes on
without. `fakeTracker(world)` in `lib/code-host/fake.mjs` is the tests'.

## A recorded approval (#2602)

A decision the owner records links the comment they said it in. `Approvals`
in the same file has one operation, `approval(ref)`: who wrote the comment,
whether the host says the repository is theirs, and its text; `null` where the
repository holds no such comment, and a refusal for a reference of no shape
the host's comments have. `githubApprovals` (`lib/code-host/github/owners.mjs`)
reads an issue's or a pull request's comment, a review, a review's comment and
a Discussion's comment over REST, once, with no wait at a rate limit; whether
the words approve anything is the caller's to judge.

## A result or a refusal

Every operation answers `{ ok: true, value }` or a refusal,
`{ ok: false, op, reason, timedOut, indeterminate, cause }`; none throws, and
none hands back a raw `gh` string. `reason` is the runner's own words, so a
caller's message stays word for word; `cause` is what the runner threw.
`timedOut` says the runner stopped the call at its limit. `indeterminate` is
set on a write (a title or a merge): its answer does not settle whether it
landed, so the queue reads the pull request's state before it says nothing
was merged, as it does today.

## The transport (#2289)

Every adapter reaches its host over REST, and where the host has GraphQL too,
`RT_CODE_HOST_TRANSPORT` orders the two
([settings](rational-trains-settings.md)): `graphql-then-rest`, GraphQL first
and REST where GraphQL refused a call or, for a read, did not answer (a
timeout, a server error); `rest`, REST first; `graphql`, no fallback. An
adapter names its default: GitHub's, the system's default in
`settings.defaults.conf`, is `graphql-then-rest`, and GitLab will say the same;
Forgejo, which has no GraphQL, `rest`. `port.mjs` names the values
(`Transport`), and `lib/settings.mjs` holds them (`TRANSPORTS`).

A write turns to REST only after a refusal that proves it did not land. One
whose answer was lost may have landed: its refusal is `indeterminate`, and
the caller reads the state before it writes again. The fake host honours it:
`World.transport`, and `World.graphql` as `refused` (a rate limit, before
anything is done) or `lost` (done, its answer gone); `sent` lists each
request's operation and transport. A refused operation is answered over REST
under `graphql-then-rest`; a lost read is too, and a lost write is done once
and refused `indeterminate` with `timedOut`; under `rest` GraphQL is never
asked, under `graphql` nothing turns. On GitHub the order lives in
`quality/gh/run.mjs`, every `gh` call's one wrapper
([quality metrics](quality-metrics.md#githubs-rate-limits)).

## The GitHub implementation

`lib/code-host/github/pr.mjs`, `githubHost({ sh, gh })`: each operation is
the exact `gh` call the queue makes today, through the runner the caller
injects, `sh` (the queue's `liveSh`, with its time limits and retries) for
the pull-request calls and `gh` (`train/release-artifact.mjs`'s `ghOnce`, by
default) for the release list. The port is synchronous, as that runner is.

## The queue's helpers on the port (#1999)

`train/queue-notes.mjs` (`prAtHead`: `view`), `train/queue-ci.mjs`
(`publishHead`: `field(pr, 'branch')`; the candidate's CI: `checks`) and
`train/queue-artifacts.mjs` (`publishReleases`: `releases`) make no `gh pr` or
`gh release` call of their own. Each takes a `host`, by default
`githubHost` on the runner it is handed, so the queue's calls stay argv for
argv. A refusal is said in today's words: `prAtHead` puts its `reason` in the
same hold, and keeps refusing a view with no head commit; the others throw
its `cause`, the error the runner threw. The labels `carNoteRefusal` reads
are the tracker's, and stay a `gh issue` call.

## The queue on the port (#1998)

`train/release-queue.mjs` makes no `gh pr` call of its own either.
`releaseCar` takes a `host`, by default `githubHost` on the queue's `sh`, and
hands that one host to every step that reads or writes a pull request: the
PR's head at the start (`view`), the touches check (`openPrs`, then `files`
of each other car's PR), the push (`field(pr, 'branch')`), the release's
title (`field(pr, 'title')`, then `setTitle`), the wait for GitHub's head
(`field(pr, 'head')`), the merge at the tested head (`merge`), the state
read after it (`field(pr, 'state')`), the merge commit
(`field(pr, 'mergeCommit')`), the CI checks and the Authority's hold
(`train/queue-authority.mjs`'s `park`, which publishes the candidate). A
refusal throws its `cause`, so the merge whose answer was lost, the merge
stopped at its time limit and the state that cannot be read keep their words
and their `merged` mark. The `sh` seam stays: the queue's tests hand it in as
before, and the train's body, its sub-issues and the queue's comments on the
train stay the tracker's `gh issue` and `gh api` calls.

## The red-check hold (#2155)

`macos-smoke` was red on the release PRs of trains 0.7.37 to 0.8.0, and the
queue merged them: it read only the checks `RT_TEST_SOURCE` names. Now
`train/queue-red-checks.mjs`, beside #2117's review hold in
`train/queue-release-review.mjs`, reads every check on a train's release PR
into `main` at its merge candidate, after the queue's own commits and their
push, through `checks(sha)` and `registration(pr, sha)`:

- **What stands**: the checks of the candidate's commit, through
  `ci-status.mjs`'s `current()`: a later run or attempt of a workflow replaces
  the earlier, and each matrix job of one attempt counts.
- **Each check's outcome**: success, skipped and neutral pass; a failure holds,
  named with its URL and the commit; `cancelled` is **not run**
  (`ci-status.mjs` no longer counts it as failed, and `wait-for.mjs` ends on it
  with exit 5); a check still queued or running is waited for.
- **Registration**: an empty list of checks is no evidence. On GitHub a
  workflow whose filters skip a commit records no run, so the adapter
  (`lib/code-host/github/workflows.mjs`) reads the commit's workflow files,
  skips the disabled ones, and decides from each `on:` whether GitHub starts it
  for the pull request (its `pull_request` branches, paths and types against
  the PR's base and files; its `push` branches against the PR's branch). One it
  starts and that has no run yet is `incomplete`; one whose `on:` it cannot
  read, a `push` filtered by paths, or a path filter over more files than
  GitHub reads (300) is `unknown`; with no workflow left to come, `none` or
  `complete`. A run not finished, with no job of its own still running that no
  line allows, is still starting jobs: an allowed job never stands for the jobs
  after it. The registration is read before the checks, so a run it calls done
  has its last jobs in the same reading.
- **A run with no check** (#2359): each registered run carries its latest
  attempt and, once done, that attempt's conclusion (`run_attempt` and
  `conclusion` of `actions/runs`). A done run whose conclusion is not success,
  skipped or neutral, with no check of the reading at both its run and its
  attempt, failed before any job (an invalid workflow file's
  `startup_failure`, or a rerun that started none after a green attempt): it
  holds as `<workflow> failed with no job: <conclusion>`, or `not run` for
  `cancelled`. A host that gives no conclusion leaves its runs to their
  checks, and checks that cannot be read say nothing of any run.
- **A runner that is not there**: a queued job of a self-hosted pool (its labels
  name `self-hosted`) whose labels no online runner carries reads `noRunner`,
  only where the runner list is every runner the job could take (the
  repository's own, under an owner that is a user, every page read). A hosted
  job, or a list that is not the whole, stays pending to the limit.
- **The wait**: up to 30 minutes (`ci-status.mjs`'s `MINUTES`), polled every
  30 seconds; a failed or unrun check holds at once. At the limit what has not
  settled holds: a queued job with no runner as **not run**, the rest as still
  running or not registered. A dry run reads once.
- **The owner's line**: `**Allowed red:** <check name>: <why>` on the train
  issue, one line per check, its name exactly as `checks` gives it; a run with
  no check is named by its workflow's name exactly as `registration` gives it,
  and goes through as red or not run, said as a workflow with no job, while
  that line lets none of the workflow's reported jobs through. Such a
  check is not waited for, though its run is; at the limit a run whose every
  registered check the lines name goes through as not finished. The queue says
  each in its output and in its release comment as red, not run, not settled or
  not finished, and says once, then ignores, a line whose check is green or not
  there.

## The fake host and the contract test

`lib/code-host/fake.mjs`, `fakeHost(world)`: pull requests, checks and
releases in memory, with `fail` to make an operation time out or fail, and
`calls` to read what was asked. A check keeps its workflow, run, attempt and
job, its conclusion and URL as given; `registrations` and `runners` are the
world's word on what registered and which runners are online, and `world` is
the host's own copy, which a test changes between two reads (#2155). `ci/test/code-host-port.test.mjs` runs one
contract on both it and the GitHub implementation (the latter on a simulated
`gh`), and records the GitHub implementation's argv against the queue's
calls of today. `ci/test/queue-helpers-port-1999.test.mjs` runs the
helpers on the fake host, and `ci/test/queue-port-1998.test.mjs` the queue:
a car's merge, the release into `main` with its title, a held car, a merge
refused, stopped or unanswered, and the touches check, with no `gh pr` call
reaching the runner; it also fails on any `gh pr` call left in the queue.
