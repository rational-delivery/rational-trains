# The go's evidence: who approved the plan, and which plan stood there

> **Status:** approved · **Issue:** #1582
>
> **Built so far:** the evidence from a body's edits on GitHub, and the hold where a tracker keeps none (#2910); whose word counts once the factory has an account of its own (#2963, #2987). The second form, the owner's comment, is a contract: the Forgejo adapter builds it (#1968).

A train starts on the owner's go and its cars merge on their Authority, both
ticked in the body of the train's issue
([the go as a grant](../train-dispatcher.md#the-go-as-a-grant-checked-twice-1592),
[Authority](../train-dispatcher.md#hold-merges-mode-authority-is-its-own-grant-1981)).
A ticked box alone says neither who ticked it nor which plan they saw, so both
are read from the history of the body's edits. This page is what
[the tracker](tracker.md) has to give for that, and what holds where it cannot.

## What the tracker gives, and who judges it

| operation | what it answers |
|---|---|
| `revisions(issue, page)` | a page of the body's edits, the newest first: each edit's id, its time, the time it was last written again, the account that made it and the body it left; beside them the body now, and who opened the issue and when |
| `bodiesAt(issues, at)` | each body as it stood at a moment: a car's lines as the go saw them |

- **A tracker has both or neither.** One that keeps no edits answers
  `unsupported` to both.
- **An empty page says the body was never edited**, and then whoever opened the
  issue did tick its boxes. So a tracker that keeps no edits refuses, and never
  answers an empty page: that would make the issue's author the approver.
- **What it does not know it refuses**: a moment before the oldest edit it kept,
  a body it does not give. Never the body of now.
- **`bodiesAt` of no issue answers an empty list and sends nothing**, so a caller
  learns whether the tracker keeps a history without a request.

The adapter decides nothing. Which edit gave the go (`goEdit` and `authorityEdit`
in `train/signal.mjs`), whose go counts (`RT_OWNERS`,
[below](#whose-word-counts)) and the plan's digest (`train/plan-digest.mjs`) are
the system's, the same on every host. The signal
takes the tracker from [the chooser](../code-host-port.md#the-chooser-2906), with
its own `gh`.

## On GitHub

`githubRevisions` in `lib/code-host/github/revisions.mjs`, part of
`githubTracker`; the two queries are those the signal sent before it (#1592),
with the type of each account asked beside its login (#2963): an App reads
`name[bot]`, which no person's login is, so it is never the person of its name.

| operation | the call | what the adapter does besides |
|---|---|---|
| `revisions` | `userContentEdits` of one issue, over GraphQL | a page that says another follows and gives no cursor is a refusal |
| `bodiesAt` | `userContentEdits(first: 30)` of every issue asked, by alias in one query (`readBatch`) | an answer GitHub gives in part is refused whole, so the go reads `unread` and is asked again at the next tick, never recorded as one whose plan is lost |

REST keeps no revision, so neither has a REST form under any transport. A deleted
revision has no body (`null`), and proves no go.

## A tracker with no history

| the tracker's answer | the rows `go_edit` and `authority_edit` | the signal and the queue |
|---|---|---|
| the edits | the edit that ticked the boxes, or `none` | judge it |
| a refusal: it was not read | `unread` | hold until a tick reads it |
| `unsupported` | `no history` | hold, and say that the tracker keeps no history of a body's edits |

A grant recorded earlier passes nothing while the row says `no history`. **The
author of the issue is never taken for the one who approved it**: the first trial
on Forgejo did that, and called it unsafe itself.

With the journal off (`RT_QUALITY_OFF=1`) no row is written and the boxes alone
decide, as they always have. On a tracker with no history they do not: the
signal is red, and the queue stops before the merge, for the same reason.

## Whose word counts

Without an account of its own the factory writes by a person's login, so the
record cannot tell the owner from a session, and the rules are those of
[`RT_OWNERS`](../train-dispatcher.md#the-go-as-a-grant-checked-twice-1592) as
they were. Once it has one (on GitHub an App, [the page](github-app.md); on
another host a bot's account), the record can, and these hold (#2963). The code
asks the host for that account (`ownLogin` in `lib/code-host/words.mjs`) and never
whether there is an App.

| what | with an account of the factory's own | without |
|---|---|---|
| a go or Authority box the factory's account ticked | no go, no Authority, listed in `RT_OWNERS` or not | there is no such account |
| `RT_OWNERS` unset, or naming that account alone | **nobody's go or Authority counts**, and the reason says to set it in the product file | any person's does, with a notice, for one release (#923) |
| a go given in chat (#2302) | counts in the owner's name when its recorder, the account that made the edit, is an owner or the factory's own; the `go_chat:` and `authority_chat:` rows name the recorder | counts whoever recorded it |
| an `**Allowed red:**` line on the train (#2155) | counts when the edit that wrote it was an owner's, whoever edits the body later; any other is said and ignored | counts as it stands |
| a ticked box with no edit read: the journal off, or a row older than the grants | no Authority | the box decides |
| an issue or a comment the factory's account wrote | a writer's, for the issue guard, a finding's verifier and the make-up's check of names | the person's |

- **Another App is a stranger in both columns**: what it ticks is no go, and what it
  writes is untrusted text.
- **The edit that wrote a line** is found as the go's is: the oldest of the
  unbroken run of edits that hold the same check and the same reason, with the
  body before it read and lacking them. A line taken out and written again, or
  given another reason, is a new one. Where that edit is not found (a revision
  was deleted, or 50 newer ones stand over it) the line is ignored, and the
  queue says why.
- **A go or Authority recorded before the types were asked** is read once more, on
  the first tick after the update. Where an App gave it, any App, a second grant beside the
  old row names the App, and holds.
- **Where that reading does not find the edit** (more than 50 newer ones cover it, a
  revision was deleted), the go or Authority reads `unread` and allows nothing, and each
  tick asks again until both authors are read (#2987). If the edit stays out of reach, a
  fresh go is the way on. Without an account of the factory's own the grant stays as
  recorded meanwhile.
- **A go in chat names its owner and stays.** Its record is kept beside the grant on every
  tick. Where a state file lost it, the edit itself proves it: the line it wrote, the
  time of it and a recorder that may record one. The record is then written again. The
  recorder's name alone proves nothing (#2987).
- **An account that cannot be read is one too**: a broken key file makes the rules
  no looser.

## What the evidence proves

**The account, never the person.** On the trial's Forgejo a session ticked the go
under the owner's account, and it was recorded as the owner's. The same holds on
GitHub: a go that a session ticks on the owner's word in its chat is that
account's edit, and the words beside it are the session's record of them (#2302).

An account of the factory's own narrows this and does not end it:

- a session that writes with the owner's login, which stays on the machine after
  an App is connected, is not told from the owner;
- a go in chat that the factory's account recorded shows that one of the factory's
  sessions wrote those words, never that the owner said them.

## The second form: the owner's comment

For a host that keeps no edits of a body. The owner chose it on 2026-12-30, over a
label whose author the host's timeline names. **No adapter has it yet**, and until
one does, the go and Authority hold there.

The go is **a comment on the train's own issue that names the plan's digest**,
`Plan digest: <16 hex digits>` as the signal's line prints it, and counts while
all of this is true:

1. **Its author is one of `RT_OWNERS`**, compared as the tracker's `identity`
   writes a login. Being the repository's owner (`standing`) is not enough, and
   with `RT_OWNERS` unset nobody is named, so no comment is a go.
2. **It was never edited**: `edited` is `false`. `null`, a host that cannot say, is
   no go. A changed mind is a new comment.
3. **The digest is that of the plan now.** The comment approves that plan alone, so
   no older body has to be read; a plan that moved wants a new comment.
4. **Agents have an account of their own.** This is a condition of the form, not
   advice: where an agent writes as the owner, its comment is the owner's go. The
   account the system's calls run as (`account`) is none of `RT_OWNERS`, or the
   form gives nothing.

Left to #1968, with its tests: the words by which such a comment hands over the
merges, for a go never carries Authority by itself; how one is withdrawn; and the
rows that record it.
