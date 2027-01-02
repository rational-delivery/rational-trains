# The issue tracker: issues, trains, cars and the go's evidence

> **Status:** approved · **Issue:** #1582
>
> **Built so far:** the contract and its fake (#2905); on GitHub every operation (#2608, [#2907](#githubs-calls-operation-by-operation), [the go's evidence](go.md) #2910). The vulnerability issue, the go's and Authority's reading, the queue (#2911) and the dispatcher's tick (#2913) have moved to them; the next cars of train #2542 move the other tools.

`IssueTracker` in `lib/code-host/port.mjs`, one of [the three
ports](../code-host-port.md). It may be on another host than the code. The
release queue asks it too (#2911).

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

**Bitbucket has no tracker.** Its API description names no issue, label or
milestone any more, so every operation refuses, and a deployment there names a
tracker on another host.

| operation | GitHub | GitLab | Forgejo 17 | Bitbucket |
|---|---|---|---|---|
| `issue`, `issues` | REST | REST; the number is `iid`, and `id` is another | REST; labels and the milestone come with ids; **`updated_at` moves when another issue's comment mentions this one** | refuses |
| `openIssueWith`, and `issues` by words | `search/issues`, `{ total_count, incomplete_results, items }`; its index lags | `search=` with `in=title,description` | `issues?q=&type=&state=` of the repository: rows alone, and the body is searched too, so the adapter checks the title itself | refuses |
| `issuesOf` | GraphQL in one query; REST one number at a time | `iids[]=` in one read | no GraphQL: one number at a time | refuses |
| `carsOf`, `trainOf`, `link` | sub-issues, over GraphQL or REST | links between issues (`relates_to`, `blocks`) over REST, or a work item's parent over GraphQL | **no sub-issues**: issue dependencies, where the train depends on its car, and a car's train is what it `blocks` | refuses |
| `withCars`, `carIssue` | GraphQL in one query, or REST | the issue, then its links | the issue, then its dependencies | refuses |
| `comments`, `comment`, `editComment`, `deleteComment` | REST; `author_association` gives the standing, [a `MEMBER`'s not known](#whose-word-a-comment-is) | notes, the system's own among them, which are left out; the standing is the member's access level | REST; **no `author_association`**: the owner is known by the repository, anyone else's standing from `collaborators`, and `null` where that was not read | refuses |
| `approval` | REST, by the comment's address | REST, by the note's address | the same form of address on another host | refuses |
| `createIssue`, `editIssue`, `closeIssue` | REST; labels and the milestone found by name first | REST; labels by name, the milestone by its id | REST; **labels and the milestone by id**, a milestone having no number; the adapter finds both by name | refuses |
| `labels`, `createLabel` | REST, though not in the order `gh label list` gives | REST | `labels`, REST | refuses |
| `milestones` | REST | REST | REST | refuses |
| `account`, `identity` | REST | REST | `GET user` | refuses |
| `revisions`, `bodiesAt`, optional: the go's evidence | `userContentEdits`, GraphQL alone | `DescriptionVersion`, by a system note, GraphQL alone; which plans give it is not said there | **none**: refuses, and [the go is held](#the-gos-evidence) | refuses |
| `discussion` and the five after it, optional | GraphQL alone | none (its "discussions" are the threads of an issue): refuses | none: refuses | refuses |
| `pinIssue`, optional | GraphQL alone | none: refuses | `issues/N/pin` (*not tried*) | refuses |
| `board`, optional: null | [the project board](board.md) | boards made of labels, with no fields of their own: null | null: version 18's description has projects with columns and no fields | null |
| `advisories`, may be left out | Dependabot's, REST | on a paid plan | none | none |

**The train and its cars are a relation, never a host's word for it.** `carsOf`,
`trainOf` and `link` are named by what the system means. The trial carried them
on issue dependencies through filing, the make-up and the queue.

**A label or a milestone is given by name**, and its id is the adapter's matter.

## A body's revision

Whether a body was read since its last edit is asked at the make-up, at a start
and at the queue's Done-when check. It is **not** the time of the last activity:
on Forgejo `updated_at` moves when another issue's comment mentions the issue,
and a train read as "edited, not ingested since" is held for nothing.

So every read that answers a body (`issue`, `issues`, `issuesOf`, `carsOf`) has
beside it `bodyRevision`, a token, and `updatedAt`, the activity:

- **It is compared for equality and nothing else**: no order, no time, no part of
  it is read. Two reads with one token have one body.
- **It moves with an edit of the body.** A host with no history of edits may make
  it from the body it answered, as the fake does.
- **`null` is "not to be had"**, and a check of freshness holds on it. A read that
  failed is a refusal, never a token made up in its place.
- **It approves nothing.** It names no author and keeps no earlier body: the go
  asks `revisions`, never this.

**On GitHub the token is the value the code records today, `updatedAt`** as
GitHub writes it, and `done_revision` in the journal's rows keeps its meaning:
a row written before this contract compares equal to a read made after it. That
token also moves with a comment or a label, as it always has: a second reading,
never a missed edit. A better token would be a new value for every recorded row,
so it is a change of its own, never made in passing.

Who takes it up: #2907 the GitHub adapter and the fake's contract test, #2913 the
batch reads and `train/ingest.mjs`'s `done_revision`, #2911
`train/queue-done-ids.mjs`, #2915 `train/plan-lint.mjs` and `train/done-ids.mjs`.

## Whose word a comment is

A comment has its author's `standing` (#2907): `owner` where the repository is
theirs, `writer` where they may write to it, `none`, or `null` where the host
does not say. **Nobody is trusted on `null`**, as an owner or as a collaborator.

GitHub says it with each comment, `author_association`: `OWNER` is `owner`,
`COLLABORATOR` is `writer`, and the words for a contributor or a stranger are
`none`. `MEMBER` is `null`: a member of the organisation that owns the
repository, and GitHub does not say that one may write to it. So is a word the
adapter does not know. A `COLLABORATOR` is whoever was invited, as in the list
`lib/issue-guard.mjs` trusts today; in an organisation's repository one of them
may be invited to read alone. The list itself, `collaborators`, is the code
host's operation, not the tracker's.

An App is never a person of its name (#2955): an issue's `author` has the login
its comments have, `name[bot]`, which no account can take. GitHub writes that login
three ways, `name[bot]` over REST, `name` of the type Bot over GraphQL and
`app/name` in `gh`'s `--json`. The tracker gives the first for an issue, a comment
and a Discussion's comment, by the account's type (#2962), and asks a search by
author for `app/name`, the form GitHub's search documents. The REST twins of `gh`'s
own commands still write what `gh` writes: a twin is `gh`'s answer, and it is the
tracker that reads one form out of it.

## The factory's own comments

A tool that keeps one comment in place (the train's status, the signal, the
make-up, the grill, the car's summary and its report, the Ambulance's list) finds it
by its mark and its author. `account` says who that is, and where the factory has an
account of its own it says `formerly` too (#2962): the logins it may have written by
before. On GitHub they are `RT_OWNERS`, since without an App the factory writes by an
owner's login. A person's account has no `formerly`, and nothing changes for it.

- **This account's own comment is edited**, as ever, and wins over any other.
- **A former login's is never edited.** The next change of its text is a new comment,
  whose last line says that it goes on from the old one and links it. The line stays
  through every later edit, and the old comment is left as it was.
- **The Ambulance's list** may be several comments. Its parts are posted first, with
  every tick read from the old ones, and the line is added to the first part last: a
  run cut short loses no decision. From then on the old parts are not read.
- **A search for what the factory filed** asks once for each of these logins.
- With `RT_OWNERS` unset there is no former login, so each old comment is followed by
  a new one with no link.

`quality/host.mjs` holds this for every tool but the Ambulance's list (`ownComment`,
`putOwnComment`). GitHub's pages let who has write access edit another's comment and do
not say whether an App may. Nothing here needs it.

An App's account is asked of GitHub once and kept beside [its
tokens](github-app.md#the-cache), since its id never changes.

## The go's evidence

`revisions` answers a page of a body's edits, the newest first, each with the
account that made it, and `bodiesAt` each body as it stood at a moment. The
account is never the person: on the trial's Forgejo a session ticked the go under
the owner's account and it was recorded as the owner's, so an agent has an
account of its own (#2910). A host with neither operation refuses, and the go and
the Authority hold: the current body is no stand-in for a history. What an
adapter has to give, what holds without it and the second form of evidence are on
[a page of their own](go.md).

## GitHub's calls, operation by operation

`githubTracker({ gh, repo })` in `lib/code-host/github/issues.mjs` (#2907). Each
operation is the `gh` call the system's own tools made before it, through the
`gh` its caller hands in: the retries, the time limit and the waits are that
runner's. `openIssueWith`, `createIssue`, `advisories` and `approval` hand it
options of their own, no wait at a rate limit, which a caller's runner may
replace. `--repo` is always named.

| operation | the call | what the adapter does besides |
|---|---|---|
| `issue` | `gh issue view <n> --json <fields>` | asks for the address too: gh answers a pull request's number, which is no issue here |
| `issues` | `gh issue list --state --label --author --search --limit --json` | with `title` or `text`: GitHub reads a phrase without its punctuation, so the words are checked again in what it found, and a page its `--limit` cut, best match first, is asked once more whole. With no `limit`, 1,000 rows or more are a refusal, never a shorter list. One state's issues by `title` alone are GitHub's search itself (`search.mjs`, #2913), whose count says when a list was cut: every page, or a `limit` of those updated last |
| `issuesOf` | one GraphQL query by alias, `readBatch` | a number that is not there is `null`, one with another error a refusal, the others stand |
| `carsOf`, `trainOf` | `subIssuesOf`, `parentOf` | each issue's repository is read too: GitHub ties issues of two repositories, and a number of another one is a refusal, whose cause says `elsewhere`: the signal and the ingestion hold that train alone (#2913) |
| `withCars` | `subIssuesOf`, the train's own fields read with its cars' first page (#2293) | the train's body and its cars are of one moment; a car of another repository is refused, as by `carsOf` (#2917) |
| `carIssue` | one GraphQL query of an issue and its parent, with a REST form (#2296) | a pull request's number is no issue |
| `link` | `gh api repos/<repo>/issues/<car> --jq .id`, then `POST …/issues/<train>/sub_issues` with `replace_parent=true` | |
| `comments` | `gh api --paginate …/issues/<n>/comments` | `edited` is `null` for a hidden comment, whose time moved with the hiding |
| `comment`, `editComment`, `deleteComment` | `gh issue comment --body-file -`; `PATCH` with `--input -` and `DELETE` on `…/issues/comments/<id>` | the new comment's id is read off its address |
| `editIssue`, `closeIssue`, `pinIssue` | `gh issue edit`, `close`, `pin` | a body goes in on stdin |
| `labels`, `createLabel` | `gh label list --limit 1000`, `gh label create` | 1,000 labels are a refusal |
| `milestones` | `gh api --paginate …/milestones?state=open&sort=due_on` | GitHub's own order |
| `account`, `identity` | `gh api user`, an App's `users/<its login>`; nothing is asked | the address its commits carry is GitHub's noreply one; an App's has [`formerly`](#the-factorys-own-comments) |
| `revisions`, `bodiesAt` | `userContentEdits` over GraphQL, `lib/code-host/github/revisions.mjs` | [the go's evidence](go.md#on-github) |
| `discussion` and the five after it | GraphQL, `lib/code-host/github/discussions.mjs` | a new Discussion's category is found by name first; a reply under a comment is not read |

**Under `RT_CODE_HOST_TRANSPORT=rest`** `issue`, `issues` by state and labels, and
`carsOf` are REST's own calls (`restLists` in `issues.mjs`, #2913), so a failure names the
call that was made; a filter or a field with no REST form keeps the call above. The
dispatcher's tick reads its bodies this way whatever the deployment's transport.

**A search lags**: GitHub's index has a new issue, or a new title, a moment
later. **The board** (`tracker.board`) is `lib/code-host/github/board.mjs` as it
stands where the setting names one and the tracker is of the deployment's own
repository; else `null`, and nothing is asked. **An issue's comment and a
Discussion's have ids of two kinds** (a number, a GraphQL node), and
`editComment` and `deleteComment` take an issue's.

## The GitHub adapter: its REST forms

Moved here from the page of the quality metrics (#2905). How a call chooses between GraphQL and REST is [the transport](transport.md).

- the four **issue commands** the system uses have a REST twin too (#2291, `lib/code-host/github/gh/twins/issue-commands.mjs`), read off gh 2.100's source:
  - `issue list` with `--state`, `--label`, `--limit`, `--json` (`number`, `title`, `body`, `state`, `url`, `labels`, `milestone`, `createdAt`, `updatedAt`, `closedAt`; an author has no REST form there) and a `--jq` of one row's plain path (`.[0].url // empty`); or with `--search` and `--author`, through REST's advanced search, the one gh asks (the default one finds issues gh does not). Pages follow GitHub's own link to the next, and pull requests are left out;
  - `issue create` and `issue edit` with `--title`, `--body` or `--body-file -`, `--label` (`--add-label`, `--remove-label`) and `--milestone`. A label or an open milestone is found by its name first, since REST would make a label it does not know; one not found declines. One GitHub drops in silence is thrown, with the issue's URL;
  - `issue close` with `--comment` and `--reason` `completed` or `not planned`; an issue closed already is left as it is, as gh leaves it.
  Any other flag, value or `--jq`, half a search (`incomplete_results`) and a pull request's number to close take no fallback. A close with `--comment` reads the issue's comments of the last ten minutes first and leaves out one already there: gh comments, then closes, and a refusal between the two has left the comment (#2289);

- **a train's sub-issues and an issue's parent are read by one reader** (#2293), `lib/code-host/github/issues.mjs`: `subIssuesOf(issue, fields, { own })` (every sub-issue with `fields`, and the issue's own fields read with the first page) and `parentOf(issue)`. Each is a GraphQL query with a REST twin of its own (`ghRun`'s `twinOf`), so the transport routes it as any call: the twin reads `issues/<n>` and every page of `issues/<n>/sub_issues` (`restPages`, now in `lib/code-host/github/gh/pages.mjs`), and answers the whole list in GraphQL's shape in one answer: a GraphQL cursor never crosses to REST, so a second GraphQL page has no twin. A parent is REST's `parent_issue_url`; an answer with no `sub_issues_summary` either is unread, since REST says no parent by leaving the field out. A pull request's number, or a field REST lacks, declines. The tracker's `carsOf` and `trainOf` (and through them the signal, ingestion and the heartbeat, #2913), the gate's `settings.mjs` (`trainAndCars`), Train Guard's `readTrain` and parent, and the status comment's sub-issues all read through it. **The board's item reads start in `lib/code-host/github/board.mjs`**: a car's Status (`STATUS_ITEMS`) has a REST form, read off the board's REST items (`users/` or `orgs/` by the owner's type, the Status field by name), the one item every reader keeps; a train's item (`ITEMS`) asks when each single select last changed, which REST does not give, so it is GraphQL's alone and is read apart from the train's cars. **The discovery's title search** (`lib/code-host/github/search.mjs`) has a REST twin too: `search/issues` (`sort:updated-desc` as `sort=updated&order=desc`), every page for the open search; a page GitHub marks `incomplete_results`, and a count the pages did not reach (the 1,000-result cap among them), are unreadable, never a train missed;

- **the batched reads of many issues and pull requests** go through one reader (#2294), `readBatch` in `lib/code-host/github/batch.mjs`: the caller's aliases (`c12: issueOrPullRequest(number: 12) { … }`) in one GraphQL query, as before, and a REST twin derived from that very text, so the two never drift. REST has no batch and no list endpoint filtered by number, so the twin reads each number alone (`issues/<n>`, and for a pull request `pulls/<n>` with the first page of its `files` and `commits` where asked), **one request at a time**: GitHub's secondary limit counts requests in flight, and the transport's calls are synchronous, so the cap is one. It answers GraphQL's JSON (a merged pull request `MERGED`, the first 30 labels, a file's status as GraphQL's `changeType`) and says its cost once, `== gh: <N> issues and pull requests read over REST in <M> calls, one at a time`. A number GitHub does not have, or refuses with an HTTP error of its own (#2913), is null among the others and fails the read as GraphQL's does, the rest of the answer on the error's stdout, where `partly` reads it. A rate limit, a refused sign-in, a timeout and a batch with no number read are thrown as they came: none of those is one number's. A selection it does not know declines the whole read to GraphQL: a board's values, and an issue's revisions. The tracker's `issuesOf`, the code host's `prsOf`, ingestion's car diffs (`diffsOf`) and Train Guard's `prFiles` read through it. **The approval history stays GraphQL's alone**: the go's and Authority's approving edits (`goEdit`, `authorityEdit`) and each car's body at the go (`bodiesAt`) come from a body's revisions, which REST does not keep, and a current body is no stand-in for one. When GraphQL does not answer them, the go and Authority read `unread` and hold, a grant recorded earlier included (`goVerdict` in `plan-digest.mjs`, `authorityOf` in `authority.mjs`);
