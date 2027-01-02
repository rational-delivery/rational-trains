# The CI port: checks, registration and annotations

> **Status:** approved · **Issue:** #1582
>
> **Built so far:** the contract and its fake (#2905), and GitHub's adapter, `githubCi` in `lib/code-host/github/ci.mjs` (#2909). The queue and its tripwire ask this port (#2911).

`Ci` in `lib/code-host/port.mjs`, one of [the three
ports](../code-host-port.md): what ran on a commit, whether all that should run
has registered, what a job said of itself, and what a change to the CI's own
files risks.

How to read the table: **GitHub** says whether the operation has a REST form,
so that `RT_CODE_HOST_TRANSPORT=rest` answers it, or is GraphQL's alone.
**Forgejo** is what the two trials on Forgejo 17 measured (#1968, the second
over the first where they differ); what neither met says *not tried*, with the
call Forgejo's own API description names, read as of version 18's development.
**GitLab** (#1967) and **Bitbucket** Cloud are read from their published API
documentation, on 2026-12-31: nobody has run them here, and the car that builds
one checks its column first.
**Refuses** is the answer `unsupported`: the host has no such thing. An
**optional** operation may refuse on any host, and its caller says what it does
then; every other one is needed for a train to run.

## The operations on four hosts

| operation | GitHub | GitLab | Forgejo 17 | Bitbucket |
|---|---|---|---|---|
| `checks` | REST: the check runs and the commit statuses | the jobs of the commit's pipelines, retries included when asked, and the external statuses | REST: `actions/runs`, then `runs/{id}/jobs` with an `attempt`, and the jobs' logs at `jobs/{id}/logs`; the commit statuses beside them | `pipelines?target.commit.hash=`, their steps and logs, and the commit's build statuses |
| `appRuns` | REST: the first hundred check runs, earlier runs of a name too | the commit's external statuses | the commit statuses an app gave | the commit's build statuses |
| `registration` | the workflow files at the commit (GraphQL, or REST's trees and blobs), then REST's list of runs | the pipelines at the commit; the rules of `.gitlab-ci.yml` may make none, which it cannot say beforehand: `unknown` | **answers `complete`** from its runs and the workflow files, once a run is taken as the producer and its jobs as the checks | the pipelines at the commit, by the patterns of `bitbucket-pipelines.yml`; what no pattern takes is `none` |
| `annotations`, optional | REST, on the check run; a commit status has none: refuses | none on a job: refuses | none: refuses | on a report of the commit, not on a step |
| `workflowFolders` | `.github/workflows` | one file, `.gitlab-ci.yml` unless the project says another | `.forgejo/workflows`, then `.github/workflows` | one file, `bitbucket-pipelines.yml` |
| `policy`, optional | the reader of a workflow's token, jobs, steps and weakened checks (#2193) | none is written: refuses | none is written: refuses | none is written: refuses |

**A host that cannot say holds.** `unknown`, a check still to come and a word
the adapter does not know never pass. An empty list of checks is never read as
"none applies" ([the red-check
hold](../code-host-port.md#the-red-check-hold-2155)): `registered` in
`port.mjs` decides for every adapter, and one that hands it no list of workflows
gets `unknown`.

## Two levels, and who a check belongs to (#2909)

**A check is named by its workflow and its job**, never by a number of GitHub's.
What tells its executions apart is the host's level:

| | a host with runs and jobs | a host with commit statuses alone |
|---|---|---|
| which | GitHub, GitLab, Forgejo 17, Bitbucket | one whose Actions are off, or that has only an outside CI |
| a check | `workflow`, `name` (the job), `run`, `attempt`, `job` | `workflow`, `name` (the job) and `at`, when the status was given |
| which one stands | the newest run, its latest attempt; two entries of one attempt both | the newest `at`; two of one moment both, and one with no time |
| a producer | a run: it is done when its last job is | a job of a workflow: `workflow` and `job`, no `run` |
| `complete` | each workflow that applies has a run | each job of each workflow that applies has a status |

`current` in `port.mjs` keeps the executions that stand. **A check is of a
producer** (`isOf`) by `run` where both name one; else by `workflow`, and by the
job's name where the producer has a `job`. Two that both lack a `run` are no match
by that. The red-check hold asks it which check speaks for a producer, so an
unrelated green one hides no failure, and an owner's line for one job is not lost
to another.

The first trial took Forgejo for the second level, with its Actions switched off;
the second ran them and corrected it.

**A status is given in the port's words**: `passed`, `failed`, `not run`,
`pending`. An adapter has a table of its host's words, and `seenAs` reads a word
the table lacks as `failed`: it never passes, and nothing waits for it. The
`conclusion` keeps the host's word for the person who reads the hold.
`skipped` and `neutral` are the two conclusions the tools let through, so an
adapter gives them only for a job that had nothing to do.

## The CI's own files (#2909)

**Where they are is the host's to say**, `workflowFolders`, a list in order: a
host reads the first that is there. The registration and the queue's tripwire
(#2911) ask for the one list, and a change in each folder of it trips. On a host with
a single file an entry is that file. A list that cannot be read holds the car.

**What a change to one risks is the host's too**, `policy`: a `CiPolicy` with
`owns`, the files it can judge, and `risks`, a list in words no host owns
(`permissions`, `job`, `step`, `check`). A host with no such judgement answers
`unsupported`, and a workflow file the policy does not own has not been judged:
both hold under full autopilot, and neither is an empty list of risks
(`workflowRisks` in `train/tripwire.mjs`, #2911). So a file in GitHub's folder that is
no workflow, a README there, holds too: nobody judged it.

**On GitHub** (#2954) a workflow with no `permissions:` block names no scope, so
each scope a block added to it writes is a risk, `contents: write` too: it asks the
owner once. Its triggers are read by `triggersOf`, the registration's own reader. A
risk is a `pull_request` or `push` that is gone or that its filters narrow (an entry
taken out or excluded, a filter put where there was none), a `pull_request_target`
or `workflow_run` added, and an `on:` it cannot read on one of the sides, unless only
the jobs changed and no alias outside them may read one. An entry added to a filter is none.

## Forgejo's form, written down from the trial

Nothing of it is built here: it is #1968's. What the second trial ran is marked;
the rest is read from Forgejo's API description and *not tried*.

- **A run is the producer**: `actions/runs`, its id the `run` of its checks (ran).
- **Its jobs are the checks**: `runs/{id}/jobs`, each with its `attempt` (ran; a
  re-run and a cancelled run were *not tried*).
- **The workflow** is the run's file, whose `name:` is the producer's `name` (ran).
- **The files** are read from the first of `.forgejo/workflows` and
  `.github/workflows` that is there (ran).
- **A commit status** has its word in the field `status`, where GitHub's has
  `state` (ran). `success` is `passed` and `pending` is `pending`; `failure`,
  `error` and **`warning`** are `failed`: a warning never passes. Its `at` is
  `updated_at` (*not tried*).
- **Annotations** there are none, and **no judgement** of a changed workflow until
  #1968 writes one: every such change holds.

## The GitHub adapter: what each operation sends (#2909)

`githubCi({ sh, repo })` runs every call through the `sh` it is handed, as
`githubHost` does, and names `repo` in each; without it `gh` asks the worktree's
own remote. `checks` is `github()`, today's reader, call for call, and
`registration` is `registrationOf` in `lib/code-host/github/workflows.mjs`, which
reads the workflow files once for a commit. A list of more than ten pages of a
hundred is refused, never cut: the check left out may be the red one.
`annotations` reads the check run's, every page. `appRuns` is the one read the
journal makes of a deployment (#2917): when the product's Pages project went live. `workflowFolders` and `policy`
(`lib/code-host/github/ci-policy.mjs`) send nothing. The chooser's `portsOf`
([#2906](../code-host-port.md#the-chooser-2906)) gives this port whole as `ci`.

`lib/code-host/ci-hosts.mjs` has the host a product's CI declaration names
(`RT_TEST_SOURCE=ci:<file>.json`, its `host`), GitHub alone today, and
`ci/ci-status.mjs` reads the declared one through it. `fakeCi` is either level: `runs: false` is a host with statuses alone, `workflows` and
`folders` its files, `words` its words, `risks` its judgement.

## The GitHub adapter: its REST forms

Moved here from the page of the quality metrics (#2905).

- the registration's one GraphQL read, the commit's workflow files and their texts (#2155), is answered from the git trees and blobs at that commit, in whichever folder the read names: a folder that is not there is `null`, as GraphQL says, a binary file has no text, and a file GitHub may cut or read in another encoding declines. A folder or file whose read fails leaves the registration unread, and the queue holds.
