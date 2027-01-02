# The code-host port (#1582, #1997)

> **Status:** approved · **Issue:** #1582
>
> **Built so far:** part 1, the release queue on the port (#1997, #1998, #1999); the contract of all three ports, their fakes and the list of the places still outside them (#2905); the setting `RT_CODE_HOST` and the chooser (#2906); the issue tracker on GitHub (#2907), the go's evidence with it (#2910); CI on GitHub, as a port of its own (#2909); the setup, the doctor and the machine's checks (#2920); the updates, the copies and the pins (#2912); the lanes, the conductor's start and the messages (#2914); one train taken end to end with no `gh` (#2922), and once more on GitHub as its App (#2968). The cars of train #2542 move the rest.

What the system asks of the host its code is on, behind interfaces, so a GitHub
App (#1966), GitLab (#1967) and Forgejo (#1968) plug in later without a tool
knowing which host it talks to. The release queue, the release's files, the
waiter and the tripwire ask all three (#2911).

## The three ports (#2905)

`lib/code-host/port.mjs` holds the types of all three, each only the operations
the system uses. A page each has what GitHub, GitLab, Forgejo and Bitbucket have
for them, lack, or answer otherwise:

| port | what it is asked | its page |
|---|---|---|
| `CodeHost` | pull requests with their base and draft state, branches, releases, tags, a file at a commit | [the code host](code-host/code-host.md) |
| `Ci` | the checks at a commit, whether all of them have registered, what a job said | [the CI](code-host/ci.md) |
| `IssueTracker` | issues, comments, labels, milestones, a train and its cars, the go's evidence; optionally the board and discussions | [the tracker](code-host/tracker.md), [the go's evidence](code-host/go.md), [the board](code-host/board.md) |

- **The names are the system's.** `carsOf`, `trainOf` and `link`, never a
  "sub-issue"; and an answer is the port's own shape, whatever the host's body
  held. An id is opaque.
- **An operation a host does not have refuses with the reason `unsupported`**
  (`unsupported(op)`), never an empty answer. Nothing was sent, so such a write
  is settled. An adapter is made with `completed(ops, has)`, which gives every
  operation it leaves out that refusal.
- **A repository is named with its host** (`RepoRef`): the product's repository
  and the system's own may be on two. A port is one repository's, so a call goes
  where its reference says, never where a text beside it points
  ([the chooser](#the-chooser-2906)).
- **A read names its fields**, so a host is asked for no more than its caller
  uses. A list is whole or refused, and a batch answers each number apart: one
  that could not be read leaves the others.
- **A body has a revision of its own**, apart from the last activity
  ([the tracker](code-host/tracker.md#a-bodys-revision)).
- **What only GraphQL answers on GitHub is optional**: a body's revisions, the
  board, discussions, a pull request's commits with their co-authors, the end of
  a draft, a pin. Every other operation has a REST form there too, and each page's
  table says so.

## The chooser (#2906)

`lib/code-host/hosts.mjs` is the one place that says which host a repository is
on and gives its ports. **It reads the reference and nothing else**: the Forgejo
trial chose the host by text found in a call's arguments, and a comment that only
mentioned the system's issues went to the wrong host.

| function | what it gives |
|---|---|
| `productRepo()` | the product's repository, on the host `RT_CODE_HOST` names ([settings](rational-trains-settings.md)) |
| `sourceRepo('owner/name')` | a repository of the system's own source: GitHub, wherever the product is |
| `portsOf(ref, { gh, sh, fetch, env })` | its `codeHost`, `ci` and `tracker` |
| `webOf(ref)` | its web addresses |

- **`RT_CODE_HOST` is `github`**, the default and the one value today. Any other
  is refused by its name before the product's repository is named
  (`lib/settings.mjs`), and a reference to a host no adapter serves is refused too:
  nothing falls back to GitHub. An instance's address and the wizard's question
  come with the second host (#1968).
- **The runners are the caller's.** `gh` takes a command's arguments and answers
  its text, `ghText` by default; the queue hands `sh`, which takes the command too
  and which all three ports then call `gh` through (#2911). A function that is
  handed a `gh` today passes it on, and its calls stay the same argument for argument.
- **A call goes to the reference's repository.** `gh` asks the checkout's own
  where a command names none, which is right for the product. For any other
  repository the GitHub side (`lib/code-host/github/ports.mjs`) hands its name to
  the adapter, which names it in every call and never in a text a call carries.
  A release of the system goes through `portsAt`, so it is asked for by name from
  whatever folder the command runs in (#2911).
- **The addresses are the host's**: `lib/code-host/github/web.mjs` writes an
  issue's, a pull request's, a commit's, a file's at a branch, a wiki page's, a
  comment's and the clone address; an anchor in a page is its caller's to add.
- **A reader that calls no function takes them as text** (#2924). `templatesOf(ref)`
  gives the issue's, the pull request's and the commit's, `{n}` and `{sha}` left to
  fill, which the snapshot carries to the Factory Center's page
  ([status source](status-source.md)). A host's `sql` holds the same for each of the
  journal's two stores, and says which pull request addresses are its own, so
  `v_cars` links each row to that row's host
  ([the views](quality-metrics.md)). A record that names no host is `LEGACY`'s, GitHub.
- **`lib/code-host/remotes.mjs` is the part below the settings.** `remoteOf` reads
  a git remote into host, owner and name, on any host; `HOSTS` are the hosts
  known; `webOf` and `sourceRepo` are there for a module the adapters import,
  which cannot import the chooser. It also hands on what a runner of commands asks
  of a host's command line (`lib/code-host/github/gh/calls.mjs`, #2911): `hostCall`,
  whether a call only reads, so the queue repeats only that; `hostCalls`, a runner's
  `gh` alone; `BY_HAND`, the commands a message gives a person. `parseRemote` (`lib/settings.mjs`) still
  answers for a GitHub address alone, and loads this file only when it is called:
  the installed session hook's copy of the settings' loader has none beside it.

## What a host brings to the setup (#2920)

The setup, the doctor and the deployment check know no host by name. They take
the adapter `hostFor(io)` gives: the one a test's `io.host` brings, else the one
the settings name, `chosenHost(settings)`.

| of the host | what it holds | who reads it |
|---|---|---|
| `needs` | its name, the tools a scheduled job runs, its sign-in (the check's label, the variables that stand for it, the command that asks, the setting that gives the factory an account of its own instead) | the settings' check (`lib/config.mjs`), the scheduled jobs' commands (`jobCommands`), the deployment check |
| `setup.checks` | the doctor's rows | `train/doctor.mjs` |
| `setup.machine` | the machine step's lines and facts: the tool, who is signed in, git's credentials | `10-machine.mjs` |
| `setup.signIn` | whether a person is signed in, and a board in reach | `30-deployment.mjs` |
| `setup.account`, optional | the state of the factory's own account there, in effect or a candidate ([the App's](doctor.md#with-a-github-app-2965)) | the doctor's rows, the deployment check |
| `setup.commands` | what a person types, or the setup runs on their yes: an argv, or words to print | the steps, the bootstrap, `--labels` |
| `boards` | the project boards' functions, or null where the host has none | the board's steps and checks |
| `runner` | runs a call whose caller has no runner of its own | the wizard, the deployment check, the bootstrap |

- **`needs` is plain data below the settings**, in the host's `web.mjs`: the
  settings' check cannot load an adapter, which loads the settings.
- **`portsAt(host, 'owner/name', runners)` names the repository in every call.**
  The setup's target is often another checkout than the one it runs in, so
  `gh`'s own reading of the folder would be the wrong repository.
- **`valueOf(result)`** gives the answer, or throws what the call threw, so a
  message stays as it was.
- The bootstrap uses `sourceHost`: it lays the system's own source, which is on
  GitHub wherever the product is.

## The reviews and the cloud runs (#2919)

`productPorts(limits, gh)` gives the product's three ports with the caller's time limit; the reviewers, the car report
and the car's evidence call it. A host also gives `checkout` (the ssh address a build clones from and the `known_hosts`
lines that pin its keys), which `ci/cloud-checkout.mjs` binds into both nightly templates before the settings, or renders
nothing; `alerts` (its dependency alerts, or null); `refusal` (how a check says its needs were refused); and `ownPr` (a branch's
pull request, never a fork's, which the port's `prs` gives too).

## The system's source and the product, two hosts in one update (#2912)

An update deals with two repositories, and each has its own host:

- **The system's source**: its tags, its change log, a release and its files,
  the commit a tag names. `sourceCode(repo, gh)` in
  [`lib/code-host/source.mjs`](../../lib/code-host/source.mjs) gives its port,
  on the source's host. The copies, the pins, the release check and the star
  read through it.
- **The product**: the update's pull request, opened, read and merged.
  `repoAt(address)` in the same file reads the checkout's `origin` into a
  repository and its host, and every call names that repository.

What a person is told to type is the host's own, in
[`lib/code-host/words.mjs`](../../lib/code-host/words.mjs): the command that
views or merges a pull request, or names its merge commit, and what a failure
of the host's tool means. A host with no words there is refused by its address.

An update's pull request is read by the number its run recorded, else by its
branch through the host's `ownPr`, which gives no fork's.

## What an agent runs (#2921)

The texts an agent reads name one command, `train/host.mjs`, which takes `gh`'s
arguments and answers for the deployment's repository ([the one command](code-host/command.md)).
A binary answer comes out byte for byte (#2955).

## The places outside the ports (#2905)

`node lib/code-host/outside.mjs` reads what a release ships (scripts, shell and
Docker files, the build templates, the browser page, the SQL views and the texts
an agent reads) and finds what reaches the host past the ports:

| kind | what it is |
|---|---|
| `command` | `gh` run as a program, its arguments, or a `gh` command written out |
| `import` | a file under `lib/code-host/github/` imported, copied or named |
| `address` | a host's address, or its pinned ssh key, written by hand, a command inside a JSON file's string included |
| `wrapper` | a function that takes `gh`'s arguments and hands on nothing else, so a REST twin or a time limit never reaches the call |

It reads the lines through `lib/taboo.mjs` (its files, its reader, its kinds of
line) and compares them with `lib/code-host/outside/`. A line of a list is `<file> <kind> <key> [times]`,
the key a hash of the place's line. The lists may only shrink:

- a place no list holds fails, and the message has the line a list would need;
- a listed place that is gone fails too, until `--write` takes it out;
- a listed line that only changed is both, and gets its new key by hand.

`on-purpose.txt` is the one list left (#2922): what stays, each group under its reason, and `*` there
stands for every kind or every line.
`--list` prints every place. A wrapper is looked for over the whole text, not
by the line, since a function's head and its call are often two lines. A comment
is no place, but a type imported in one is.

## The operations of the release queue

| operation | what it answers | the `gh` call on GitHub |
|---|---|---|
| `field(pr, name)` | one field of a pull request: `head`, `state`, `title`, `branch` or `mergeCommit` | `gh pr view <pr> --json <field> --jq <path>` |
| `view(pr)` | the head commit, head branch and title in one read | `gh pr view <pr> --json headRefName,headRefOid,title` |
| `openPrs()` | the open pull requests of the repository's own branches, never a fork's, each with its number, title and head branch | `gh pr list --state open --limit 200 --json number,title,headRefName,isCrossRepository` |
| `files(pr)` | every path the pull request changes, a rename's old path too | `gh api --paginate repos/{owner}/{repo}/pulls/<pr>/files?per_page=100 --jq …` |
| `releases(repo)` | the releases' tags, each draft or published | `gh release list --repo <repo> --json tagName,isDraft --limit 1000` |
| `setTitle(pr, title)` | nothing | `gh pr edit <pr> --title <title>` |
| `merge(pr, head)` | nothing; a merge commit only while the head is exactly `head` | `gh pr merge <pr> --merge --match-head-commit <head>` |

The other two operations the queue waits on are [the CI port's](code-host/ci.md),
and the code host has neither (#2911):

| operation | what it answers | the `gh` call on GitHub |
|---|---|---|
| `checks(sha)` | the checks at a commit, as `github()` in `lib/code-host/github/ci.mjs` reads them | that host's own calls |
| `registration(pr, sha)` | whether every producer of checks that applies to the pull request has registered at its head `sha` (#2155): `none`, `complete`, `incomplete` or `unknown`, with each registered run | `gh pr view <pr> --json headRefOid,headRefName,baseRefName`, then once per commit the files, the workflow files at `sha` (one GraphQL read) and `actions/workflows`, and at every read `actions/runs?head_sha=<sha>` |

## The issue tracker (#2608)

`IssueTracker` in `port.mjs` is what a tool that files an issue by itself needs,
in the same results and refusals. The rest of the tracker's operations and
their `gh` calls are on [its own page](code-host/tracker.md#githubs-calls-operation-by-operation) (#2907).

| operation | what it answers | on GitHub (`githubTracker` in `lib/code-host/github/issues.mjs`) |
|---|---|---|
| `openIssueWith(marker)` | the open issue whose body holds the marker, or null | `gh issue list --state open --search '"<the marker's words>" in:body' --json number,url`: GitHub finds it, and no tool reads a body |
| `createIssue({ title, body, kind, priority, side })` | its number and URL; a refusal is `indeterminate` | `gh issue create`, the labels `bug`, `P1` and the product's side |
| `advisories()`, optional | the open critical and high advisories, each with its package, id, vulnerable range and first patched version | Dependabot's alerts, by the reader in `lib/code-host/github/advisories.mjs`, and only where `gh api repos/<repo>` says `private`: an issue of any other repository would publish them |

A tracker with no advisories leaves the third out, and its caller goes on
without. `fakeTracker(world)` in `lib/code-host/fake/tracker.mjs` is the tests'.

## A recorded approval (#2602)

A decision the owner records links the comment they said it in. `Approvals`,
a part of the tracker, has one operation, `approval(ref)`: who wrote the comment,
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
`lib/code-host/github/gh/run.mjs`, every `gh` call's one wrapper
([how it meets GitHub's limits](code-host/transport.md)).

## The GitHub implementation

`lib/code-host/github/pr.mjs`, `githubHost({ sh, gh })`: each operation is
the exact `gh` call its caller makes today, through the runner the caller
injects, `sh` (the queue's `liveSh`, with its time limits and retries) for
every call but a release's and `gh` (`ghOnce` in `lib/code-host/github/gh/once.mjs`, by
default) for those ([the code host](code-host/code-host.md) has what the
operations beyond the queue's send, #2908). The port is synchronous, as that runner is.

## The queue's helpers on the port (#1999)

`train/queue-notes.mjs` (`prAtHead`: `view`), `train/queue-ci.mjs`
(`publishHead`: `field(pr, 'branch')`; the candidate's CI: `checks`) and
`train/queue-artifacts.mjs` (`publishReleases`: `releases`) make no `gh` call of
their own. Each takes the port it needs, by default the chooser's on the runner it
is handed (`portsOver` in `train/queue-ci.mjs`), so the queue's calls stay argv for
argv. A refusal is said in today's words: `prAtHead` puts its `reason` in the
same hold, and keeps refusing a view with no head commit; the others throw
its `cause`, the error the runner threw (`valueOf` in `hosts.mjs`). The labels
`carNoteRefusal` reads are the tracker's `issue` (#2911).

The release's own files go the same way (#2911): `train/release-artifact.mjs`
publishes and checks an artifact through the code host of the repository it is
given, `quality/published.mjs` and `train/wait-for.mjs` read through theirs, and
`train/train-release.mjs` opens the release's pull request with `prs` and `openPr`.
It asks `prs` for the repository's `own` ones: a fork can have a branch of the
train's name, and `gh pr list --head` finds that one too.

## The queue on the port (#1998)

`train/release-queue.mjs` makes no `gh` call of its own either.
`releaseCar` takes a `host`, a `ci` and a `tracker`, by default the chooser's on the
queue's `sh`, and hands that one host to every step that reads or writes a pull request: the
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
before. The train's body (`issue`), its cars (`carsOf`) and the queue's comments on the
train (`comment`) are the tracker's, and so is what the queue compares of a car's
Done-when list: its body's revision, `bodyRevision` (`train/queue-done-ids.mjs`),
which a comment elsewhere that mentions the car does not move on a host that has
one of its own ([the tracker](code-host/tracker.md#a-bodys-revision)). One that
cannot be read holds the car. The board's Status has its own reader, `quality/statuses.mjs`, on
the chooser's `boards` (#2917).

**The tripwire asks the CI port** (#2911): `train/tripwire.mjs` takes the folders of
`workflowFolders`, each of which trips as a workflow, and judges a changed workflow by
the port's `policy` under full autopilot ([the CI](code-host/ci.md#the-cis-own-files-2909)).

## The dispatcher's tick on the ports (#2913)

`train/signal.mjs` and its parts, `train/ingest.mjs`, `train/dispatch.mjs`,
`train/heartbeat.mjs`, `train/arrival.mjs` and `train/dispatch-kick.mjs` make no
`gh` call of their own. Each is handed the ports, or builds them on the `gh` it is
handed.

- **The time limit stays the caller's.** `train/gh-bounded.mjs` bounds the host's
  runner, and the ports send through that: `ghWithin`, the queue's `queueExec`, the
  tick's `TICK_WAITS`.
- **Bodies and lists stay off GraphQL's hourly points** whatever the deployment's
  transport: `restTracker` is the product's tracker under `rest`.
- **The board stays beside the ports** and is asked only where the setting names one.

`ci/test/port-dispatcher-2913.test.mjs` takes a ready train to its start on the three
fakes. The start's make-up is `train/plan-check.mjs`'s
([the plan on the ports](#the-plan-on-the-ports-2915)).

## The plan on the ports (#2915)

Forming, accepting and grilling a train, the go's record, the manual steps, the close-out,
the locked tests' comments, the check decisions and the issue guard ask the ports. A
function handed a `gh` builds its port on that runner.

- **A car's body is compared by its `bodyRevision`** at the make-up and in
  `train/done-ids.mjs --car`, which says a refused read with its operation and its reason.
- **The issue guard trusts the collaborators alone.** The `association` it prints is the
  tracker's standing, `UNKNOWN` where the tracker gives none.
- **The board's Status in the train's one read** stays GitHub's (`trainOnBoard`), where a
  board is on.

## The quality journal on the ports (#2917)

A car's rows, the board's fields, the live check and the backfills ask the ports
through `portsOn` in `quality/host.mjs`, on the runner their caller hands in, text or
JSON. `quality/sync.mjs` turns the port's pull request into the node the row builder
reads, so a row keeps its keys and its values; `ci/test/port-journal-2917.test.mjs` holds
that on the fakes, with no `gh`. With no board nothing asks for one.

## The Ambulance and the known issues on the ports (#2916)

`train/ambulance.mjs` and `cloud-reviewer/known-issue.mjs` read, file, edit and close
issues through `filingTracker` (`quality/host.mjs`), which gives the product's tracker,
or the one of the system's repository, and waits out a rate limit on every call, a new
issue's too. `ci/test/port-ambulance-2916.test.mjs` holds both on the fake tracker.

## The status comment and the reports on the ports (#2918)

The train status, the car summary, the Quality history, the discovery comment, a car's
size and its lines ask the ports. The three comments are each found and edited by one
helper, `ownComment` and `putOwnComment` in `quality/host.mjs`; a write the host refused
is said in the host's own words. `ci/test/port-reports-2918.test.mjs` holds their text on the fakes.

## The lanes and the messages (#2914)

`train/lane-exec.mjs`, `train/lane-watch.mjs`, `train/conductor-start.mjs`,
`train/worktree-reaper.mjs`, `train/ride-check.mjs` and `train/say.mjs` ask the ports, built
on the `gh` they are handed. The to-do list, the health view, the car's hand-back and the
notifications take each link from the host's builder.

- **A lane's pull request is its own**: one from a fork with the branch's name is passed over.
- **A caller that can hold no port is handed the host's words.** A host's `argv` gives the
  command that comments on an issue and the one that gives a star, each run by its caller;
  the train pane takes the star's from `argvOf`.
- **The installed watchdog takes them from the beat** (`host`, written by
  `train/heartbeat.mjs`): it reads no settings and imports nothing of the repository. A beat
  from before this release has none: it is on GitHub, so it gets GitHub's comment, the one
  place of these files kept outside on purpose, and its push has no link.
- **`train/notify.sh` writes no address.** Its senders give it `RT_ISSUE_URL`, an issue's
  address with `{n}` left to fill; with none the push has no link.

## The red-check hold (#2155)

`macos-smoke` was red on the release PRs of trains 0.7.37 to 0.8.0, and the
queue merged them: it read only the checks `RT_TEST_SOURCE` names. Now
`train/queue-red-checks.mjs`, beside #2117's review hold in
`train/queue-release-review.mjs`, reads every check on a train's release PR
into `main` at its merge candidate, after the queue's own commits and their
push, through the CI port's `checks(sha)` and `registration(pr, sha)`:

- **What stands**: the checks of the candidate's commit, through the port's
  `current()`: a later run or attempt of a workflow replaces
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

Each port has its fake in `lib/code-host/fake/`, and `lib/code-host/fake.mjs`
exports them: `fakeHost`, `fakeCi`, `fakeTracker` and `fakeApprovals`. Every
operation of the contract is there; `lacks` in a world names those a poorer host
does not have, which refuse with `unsupported`
(`ci/test/port-outside-2905.test.mjs`).

`fakeHost(world)`: pull requests and releases in memory, with `fail` to make an operation time out or fail, and
`calls` to read what was asked. `fakeCi(world)`: a check keeps its workflow, run, attempt and
job, its conclusion and URL as given; `registrations` and `runners` are the
world's word on what registered and which runners are online, and `world` is
the CI's own copy, which a test changes between two reads (#2155). `ci/test/code-host-port.test.mjs` runs one
contract on both it and the GitHub implementation (the latter on a simulated
`gh`), and records the GitHub implementation's argv against the queue's
calls of today. `ci/test/queue-helpers-port-1999.test.mjs` runs the
helpers on the fake host, and `ci/test/queue-port-1998.test.mjs` the queue:
a car's merge, the release into `main` with its title, a held car, a merge
refused, stopped or unanswered, and the touches check, with no `gh pr` call
reaching the runner; it also fails on any `gh pr` call left in the queue.
`ci/test/port-queue-2911.test.mjs` runs it on the three fakes with a runner that
refuses `gh` altogether.

`ci/test/port-smoke.test.mjs` takes one train from its forming to its arrival
over the three fakes, set as a host poorer than GitHub, with the network and
`gh` refused (#2922). It cannot prove a real second host (#1968).
`ci/test/github-app-smoke-2968.test.mjs` takes the same walk (`port-smoke/walk.mjs`) over GitHub's own
adapter, as its App and with no login of a person
([One train end to end](code-host/github-app.md#one-train-end-to-end-2968)).
