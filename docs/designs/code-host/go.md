# The go's evidence: who approved the plan, and which plan stood there

> **Status:** approved · **Issue:** #1582
>
> **Built so far:** the evidence from a body's edits on GitHub, and the hold where a tracker keeps none (#2910). The second form, the owner's comment, is a contract: the Forgejo adapter builds it (#1968).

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
in `train/signal.mjs`), whose go counts (`RT_OWNERS`) and the plan's digest
(`train/plan-digest.mjs`) are the system's, the same on every host. The signal
takes the tracker from [the chooser](../code-host-port.md#the-chooser-2906), with
its own `gh`.

## On GitHub

`githubRevisions` in `lib/code-host/github/revisions.mjs`, part of
`githubTracker`; the two queries are those the signal sent before it (#1592),
word for word.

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

## What the evidence proves

**The account, never the person.** On the trial's Forgejo a session ticked the go
under the owner's account, and it was recorded as the owner's. The same holds on
GitHub: a go that a session ticks on the owner's word in its chat is that
account's edit, and the words beside it are the session's record of them (#2302).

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
