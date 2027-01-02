# The Ambulance train: the owner's decision list, the audits, the 🚑💉 mark

> **Status:** built · **Issue:** #687

*The epic is #661 (the owner, 2026-10-09). Its tooling, this page's subject, is
#687, built in train #707 (Train Ops, 0.5.2). The first Ambulance is #702.*

Every train files its minor findings (P3) as known issues and moves on (#529,
#600), and every train ends with a retrospective whose **Carry over** names
what it leaves (#662). Left alone, both pile up. **Every few trains an
Ambulance train runs** (`**Kind:** ambulance`, marked 🚑💉): it collects what
the earlier trains left open, asks the owner what to do with each item, audits the
code, and pays the debt down. It is released as a full train version, like any
other train. The owner forms it: every third train, or sooner when the open P3s
pile up or grow old (the epic's proposal: 30 of them, or one older than 30
days; the decision list prints both figures).

**The ratchet.** Ordinary cars may not make the code-health numbers worse (the
static analysis epic, #669, and the scorecard, #663); the Ambulance only ever
makes them better. Without it, a "hardening" train becomes the place debt is
put off to.

The control document is its own template,
`.github/ISSUE_TEMPLATE/ambulance-train.md` (section 5).

## 1. Step 0: `collect`

```
node rational-trains/train/ambulance.mjs collect --train <the Ambulance's issue> [--post] [--json]
```

Without `--post` it writes nothing and prints the list. With `--post` the list
is **one comment on the Ambulance's issue**, `<!-- ambulance-decisions -->`,
edited in place; past GitHub's 65,536-character limit, a second part
(`<!-- ambulance-decisions:2 -->`) and so on, a section split between two
parts named again as "(continued)". A list that an owner's login wrote before the
factory had an App is [gone on from](code-host/tracker.md#the-factorys-own-comments)
in a new comment, with its ticks (#2962). It refuses a train whose `**Kind:**` line
is not `ambulance` or `cart` (a [cart](../glossary.md#cart) may pick its cars
the same way).

**What it collects, in this order:**

1. **Every open issue labelled `blocks-trains`.** These come first and must
   each be decided, one by one: the dispatcher's guard 4 (#705, [Train
   dispatcher](train-dispatcher.md) §4) says each is fixed in this Ambulance,
   or the owner says why the line may stay red.
2. **Every open item of the known-issues issues**, found by title, in their
   bodies and their comments:
   - `Known issues from train #N (P3)` (`known-issue.mjs`'s `issueTitle`);
   - `Train #N known issues (P3): …`, the form before it (#538, #590);
   - `Mobile sweep for train #N (…): P3 findings`, the sweep's batch (#543,
     #607).
   - `Shrink candidates for train #N (P3)`, the Ambulance's own Shrink step
     (section 1a, #2160);
   - `Known issues reported from <owner/name>`, in the system's repository:
     the one open list `known-issue.mjs` keeps there for a product's items,
     with no train's number (#122, #164).
3. **The Carry over of every retrospective since the last Ambulance**: a
   comment whose first line opens with `## Retrospective` (#662's contract),
   its `### Carry over` section, one item per top-level bullet, what is under
   a bullet folded into it, `None.` for none.

**Since the last Ambulance** means: the last train whose `**Kind:**` says
`ambulance` and whose state is `arrived` or `closed`, by version. With none
(today), everything open. With one, the retrospectives of that Ambulance and
of every train after it, and of the one train just before it (its
retrospective may have come in after the Ambulance's decisions), less those
the Ambulance's own list already carried (the list links each one). **The
known-issues issues have no such cut:** every open line in them is collected,
whatever its age, because a line an Ambulance decided is ticked off (section
2), and a line still open was not decided.

**What counts as an item in a known-issues issue.** A `- [ ]` line, at any
depth, with the lines indented under it folded in; a ticked box is done, and
one inside a fenced block or an HTML comment is no item. Three of the issues
list their items another way: #590's car comments and #649's sweep comment as
bullets with no box, #573 as numbered sections (`## 2. …`). Such a body or
comment, with no open box, is **one item, decided as a whole**: splitting its
bullets would take their context lines ("What held, on every profile") for
items. It is not one when its first line carries an Ambulance's note (decided
already), nor when its boxes are all ticked and it has no numbered section
(done: the bullets left are context). Bullets and headings inside a fenced
code block are an example, not items, and are not counted (#728). An issue with no open item at all is
named at the top of the list: close it.

**The list.** One line per item: its key, its link, its age, what it says;
and the owner's boxes under it:

```
- `K625-1952e6` · #625 · 2 d · a Gemini run on a 4th commit that was cancelled by hand keeps … (PR #624, session verify KI1)
  - [ ] fix:
  - [ ] drop:
  - [ ] backlog
```

- **The key** is stable across runs: `B<issue>` for a `blocks-trains` issue,
  `K<issue>-<hash>` for a known-issues item and `R<train>-<hash>` for a
  carried-over one, the hash of the item's first line (`-2` on for a second
  line saying the same). The count runs over every line, ticked or not: when
  the first of two identical lines is decided and ticked off, the second keeps
  its `-2`, so it never takes the first one's key and reads as applied
  (#728). An item reworded at its source is a new item.
- **The link** is the issue, or its comment; comments are reference links
  (`[#538 (comment)][c6028236253]`), defined at the end of each part, so the
  raw text the owner edits stays readable.
- **The age** is that of the body or comment the item is in, in days. A line
  that `known-issue.mjs` appended to a body later is as old as the body.
- **What it says** is one line of at most about 180 characters, cut at a word.
  A `known-issue.mjs` line shows its place and title, then where it came from
  ("`where`: title (PR #648, Sonnet SK1)"), and leaves its verification note
  to the line itself. Everything is made inert: no mention, link, image, HTML
  or bold survives, and a code span is cut only with its backticks closed.
- **The sections** are the `blocks-trains` issues, then each known-issues
  issue, the oldest first, then each retrospective in version order. **A
  section of more than one item has its own boxes**, which decide every item of
  it with none of its own ticked: one tick can send all 59 of #649's lines to
  the backlog. A section's `fix:` with no group is one car for the section,
  and its `backlog` one backlog issue. The `blocks-trains` section has none:
  each of those is decided alone.
- **The backlog density** (#1483) is a line under the counts: the list's items
  over the product's code lines (the non-blank lines of the tracked files that
  `quality/pr-size.mjs` `sizeClass` calls code, as a car's size counts them,
  by `train/ambulance-density.mjs`), the quotient, and the threshold,
  `RT_AMBULANCE_LINES_PER_ITEM` (one item per 500 lines by default). Over it
  means more items than the lines over the threshold. **The audits that find
  new work run only while the backlog is at or under its density**: over,
  `/cso`, `/test-audit` and `/simplify` are not run, their lines say
  `not run: backlog over 1 per <N> lines`, and the Ambulance pays down what is
  open; `/health` runs either way, as the baseline. A brake on finding new work
  (Discussion #1138 §3.4), not a trigger to form an Ambulance sooner.

**How the owner decides.** In the list, by ticking one box (the boxes are task
items, so a tap ticks them on GitHub, on the phone too) and, for a reason or a
group, editing the comment:

| box | means | words after it |
|---|---|---|
| **fix** | the item becomes a car of this train | a group's name, optional: the items of one group share one car |
| **drop** | the item is closed | **the reason, required** |
| **backlog** | back to the backlog, as a P3 issue of its own, in no train (a section's: one issue for the section); words after `backlog:` name a group, whose items share one backlog issue, `Backlog from Ambulance #<train>: <group>` | none |
| **keep red** | (a `blocks-trains` issue only) it stays open, and keeps standard trains red | **the reason, required** |

An item with no box ticked waits for the next Ambulance. Two boxes ticked, or a
drop with no reason, is left as it is and named by `apply`. **A re-run of
`collect` keeps every tick, reason and group**, and every applied mark;
an applied item that its source has closed since stays, under "Applied
earlier", so what the train did stays on its list.

**The list names a role, never a person** (rt#471): its heading is "The
owner's decision list", and the issues and comments `apply` writes say "the
owner". A re-run of `apply` finds the issues it made before by their first
line (`madeBefore`, and `isAmbulanceMade` in `move/sides.mjs`), so for one
release both read the wording before rt#471, "the owner's decision list", beside
the new one: a re-run over an old list files no duplicate. #496 retires the old
wording (`OLD_LIST_NAME_496`).

## 1a. The Shrink step (#2160)

The known issues and the retrospectives say what went wrong; nothing in them
says where the code has grown too many places for one decision. So before the
go, beside the collect, the conductor runs `node
rational-trains/quality/coupling.mjs` (the paths three or more trains touched,
#2036, and the pairs of files changed together, #2042) and hands its output
to `/deslop-shared-libs`, as Ambulance #5 did by hand (#1783). Each candidate
that names **the decision it would centralise** (how an amount is rounded,
when a call is retried) becomes one `- [ ]` line, with its files, of an issue
titled `Shrink candidates for train #<the Ambulance> (P3)`. A candidate that
names no decision is left out: a shared helper with no rule behind it is a
merge of two files, not a shrink. `collect` reads that issue as it reads a
known-issues one (`KNOWN_TITLES`), so the owner decides each line in the same
list, fix, drop or backlog, and `apply` ticks it off.

**One comment-cleanup area per Ambulance.** Beside the candidates, one folder
of the tree, the conductor's pick by its comment share
([ESLint, "The comment share"](static-analysis/eslint.md#the-comment-share-1771)),
is its own car: its comments brought to `AGENTS.md`'s comment rule and
nothing else, proved by `node rational-trains/ci/static/comment-only.mjs
--base origin/train/<Version>` (#2161: exit 0, `comments only: N files`). One
folder an Ambulance keeps the car small and its review a read of comments.

## 2. `apply`

```
node rational-trains/train/ambulance.mjs apply --train <the Ambulance's issue> [--dry-run]
```

It reads the list as it stands, collects again (so it acts on what is open
now, not on what was open when the list was written), and does what the ticks
say. **With `--dry-run` it writes nothing** and prints each step, and which
known-issues issues it would close.

**It does nothing at all while a `blocks-trains` item is undecided**, or open
and not on the list yet (collect again, then decide it). Every other item may
wait.

| decision | a known-issues item | a carried-over item | a `blocks-trains` issue |
|---|---|---|---|
| **fix** | a car: a new issue "… (Ambulance #T)", P3, in the train's milestone, on the board in Todo, linked as a sub-issue of the train; one per group | the same | the issue itself becomes a car: a sub-issue of the train (moved from any other parent) |
| **drop** | its line ticked off, with the owner's reason | the list records it | closed as not planned, with the owner's reason |
| **backlog** | a P3 issue of its own (a section's: one for the section), in the train's milestone, on the board in Todo, in no train | the same | it loses `blocks-trains` (and P1 or P2) and becomes a P3 |
| **keep red** | — | — | a comment with the owner's reason; it stays |

- **Each known-issues line it decided is ticked off** (`[x]`) with a note of
  where it went: `→ car #812 (Ambulance #702)`, `→ backlog #813 (…)`,
  `→ dropped: <reason> (…)`. An item decided as a whole has no box: the note
  goes on its first line, and marks it decided. One write per body or comment.
  A line found moved is found by its text; one edited since is not touched.
- **An issue left with no open item is closed** ("every open line was
  decided …"): it has done its job.
- **Each item done is marked `applied` in the list at once**
  (`· **applied:** car #812`), the list written after every step, so a run cut
  short never makes a second car. A car is marked in stages, `car #812, not
  linked yet`, then `car #812, not on the board yet`, then `car #812` (a backlog
  issue: `not on the board yet`, then done): when a link or a board write fails,
  the list says where it stopped and the next run finishes it there (#725
  review). **A source line is ticked off only after the list has recorded the
  issue** (#728): when that list write fails, the line stays open, and the next
  run finds the issue already made for it (its body names the train and the
  item's key) before it would make another. A second run otherwise only ticks
  off what is still open at the source.
- Writes are paced a second apart, and a rate limit is waited out
  (`filingTracker` in `rational-trains/quality/host.mjs`, #2916).
- **A backlog issue takes its side from its items** (#122): one whose every
  item names only the system's files is labelled `rational-trains`, or, with
  `RT_SYSTEM_REPO` set, made in the system's repository with its references
  written in full, and the list says `backlog <owner/name>#N`; any other is
  labelled with the product's label (`RT_PRODUCT_LABEL`), as is every car and the train's records;
  in the system's own repository an item naming no file is neutral and a car is `rational-trains` (#2253)
  ([the boundary](rational-trains-boundary.md#an-item-found-in-a-product-is-filed-by-its-side-122)).
  The dry run says where each would go.
- **In train #707 it was run only as a dry run.** No real Ambulance train
  existed, so no issue was created, closed or relabelled; the code paths that
  write are tested against a stand-in `gh`.

## 3. The guards, and the signal

The dispatcher's signal (#705, [Train dispatcher](train-dispatcher.md) §4) is
what keeps the Ambulance from looping:

- **An empty decision list does not start** (guard A3): with no open
  sub-issue the Ambulance is red. Its cars are what `apply` links.
- **No Ambulance right after an Ambulance** (A2) unless its issue has the
  ticked box `- [x] Ambulance after Ambulance: yes`. The template carries the
  box unticked, which the signal reads as "no" and which never holds the go.
- **The open `blocks-trains` issues come first at step 0**: `collect` puts
  them first, and `apply` refuses until each is decided.
- The dispatcher never creates a train: an Ambulance is formed by the owner, from
  this template.

## 4. Train Guard: 🚑💉 and 🛒

`trainLabel()` (`rational-trains/quality/train-options.mjs`, re-exported by `project-fields.mjs`, #1247) starts a train's group
label with **its kind's mark**: 🚑💉 for `Kind: ambulance`, 🛒 for `Kind: cart`,
🚅 for any other train. The rest is unchanged (#605):
`🚑💉 · 2026-10-09 · Ambulance #1 · v0.5.8 ·`. The parts are composed in one
place, in their order, so a part to come is one more entry (#715 adds
`🫵⛏️` for a train that needs the owner's hand).

- **The kind is read as the signal reads it**: the first word of the first
  `**Kind:**` line outside an HTML comment, an unknown word or none being a
  standard train. `kindOf()` cannot import `signal.mjs` (that module imports
  `project-fields.mjs`), so a test holds the two readings together.
- **The 🚩 count follows the flag's `train`** (#685): an entry whose `train` is
  this train counts for it, whatever its owner; an entry with no `train`, from
  before #685, counts by its owner being the train or one of its cars.
- `train-board.mjs --post` relabels an existing option only when every input
  was read (#605), so a train's mark changes with its next full run. For #708
  (Cart, 0.5.3), checked dry on 2026-10-09: it has no option yet, and its first
  run makes `🛒 · 2026-10-09 · Cart · v0.5.3 ·`; its date then becomes its first
  car's PR day, as for every train.

## 5. The template

`.github/ISSUE_TEMPLATE/ambulance-train.md` is `autopilot-train.md` with the
Ambulance's parts: the `**Kind:** ambulance` line, **step 0** (collect, collect
again once the train before it has arrived, the Shrink step and its
comment-cleanup area, the owner's decisions, apply), a go box
for the decided list and the optional "Ambulance after Ambulance" box, **the
audits** (`/health`, `/cso`, `/test-audit`, `/simplify`, `/deslop-shared-libs`,
their findings triaged like the reviewers': P1 and P2 fixed as cars, P3 to the
next Ambulance; they finish before the first car starts, never beside a lane,
#964; the three that find new work wait while the backlog is over its density,
#1483), and **the scorecard before and after** (#663, once it
exists). The owner's three standing sections (Authority, the gate, the mobile
sweep) are copied as written, and a test fails when they differ from
`autopilot-train.md`'s: change them there first.

## Choices made, and their limits

- **A body or comment with no boxes is one item.** Its items cannot be told
  from its context lines without guessing, so the owner decides the whole: a fix is
  one car whose issue links the comment, and the car's session reads it there.
- **A drop's reason is typed by editing the comment.** A tap ticks a box; it
  cannot write a reason. A drop with none is held, as the issue asks ("drop,
  with a reason").
- **A known-issues line is as old as its body.** GitHub keeps no date per line.
- **"Backlog" is a P3 issue in the train's milestone, Status Todo, in no
  train.** The board has no Backlog status and the repo no backlog label, and
  this car creates no label.
- **`apply` collects again before it acts.** An item closed at its source
  since the list was written is skipped, and named in the list as having left
  it.
- **Every train's comments are read once a collect**, for the
  retrospectives: about one call per train that ran since the last Ambulance.

## What is built, and where

| file | what |
|---|---|
| `rational-trains/train/ambulance.mjs` | `collect` and `apply`: the sources, the items and their keys, the list, its parts, the plan, the writes |
| `rational-trains/quality/project-fields.mjs` | `kindOf()`, `flagsOf()` by the flag's train |
| `rational-trains/quality/train-options.mjs` | `trainLabel()` with the kind's mark, and the rest of the board's Train field (#1247: moved out of `project-fields.mjs`, which re-exports it) |
| `.github/ISSUE_TEMPLATE/ambulance-train.md` | the Ambulance's control document |
| `.github/ISSUE_TEMPLATE/autopilot-train.md` | the gate's weekly-window bullet (#705's rule, now written) |
| `rational-trains/cloud-reviewer/test/ambulance.test.mjs` | the titles, #662's contract on the close-out skeleton, the item formats, the list and its parts, the ticks kept, the plan, `apply` against a stand-in `gh`, the label, the template's standing sections |
| `rational-trains/cloud-reviewer/test/ambulance-shrink.test.mjs` | the Shrink candidates issue read by `collect` as a known-issues one, and the Shrink step in the template and this page (#2160) |
| `rational-trains/ci/test/port-ambulance-2916.test.mjs` | `collect` and `apply` on the fake tracker, a new issue whose answer was lost found by the next run (#2916) |
