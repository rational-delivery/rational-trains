# The to-do list in git (#1293)

> **Status:** built · **Issue:** #1293

Several sessions and people write one to-do list. Written through an API, a
list loses an edit when two write at once: the factory's list, a GitHub
Discussion re-read right before every write, lost entries twice on
2026-11-06. A git push does not: the remote refuses a push that does not
build on what it holds. So the list is **a Markdown file in git, written by
push**, and `train/todo-list.mjs` is its one writer.

## The place: `RT_TODO_LIST`

The deployment's setting (#1260; [the settings](rational-trains-settings.md))
takes one more kind beside a Discussion and `none`:

| value | the list | written |
|---|---|---|
| `git <remote> <branch> <path>.md` | the file `<path>.md` on `<branch>` of `<remote>` | by push, never forced |
| `https://github.com/<owner>/<repo>/discussions/<n>` | a GitHub Discussion's body | never: `--show` reads it, for the move of #529 |
| `none`, or unset | no list | never: a change is printed instead |

- **`<remote>`** is a remote's name in the checkout (`origin`), an
  `https://` or `git@` address with no login in it, or an absolute path.
  The push uses the person's own git credentials; the setting holds none.
- **A branch of the product's repository**: `git origin rt/todo TODO.md`.
  `rt/todo` is an orphan branch: it shares no history with `main`, is never
  merged into it, and holds the list alone, so no workflow file is on it and
  CI starts nothing. A host that builds a preview for every branch
  (Cloudflare Pages) is told by its project's settings to skip `rt/todo`.
- **A project wiki**, a git repository too:
  `git https://github.com/<owner>/<repo>.wiki.git master Todo.md`.

**The install asks it** (#1639): the wizard's deployment step asks for the
place in the quick start too, though its default is `none`, `rt/todo` offered
first, then a Discussion's address, then `none`; a place already written is
kept, not asked. Whoever gets the Factory Center gets its To-do tab, so the
`rt-setup` skill lists the question among the quick start's. Left at `none`,
the tab says how to turn the list on later (the
[Factory Center](operations-center.md#the-to-do-lists-place-rt_todo_list)).

## One reader for the CLI and the Factory Center (#1298)

`readPlace` in `train/todo-list.mjs` reads the list where the setting names
it, read-only: a `git` place fetched now (the writer's own read, its ref
under `refs/rt-todo/`, `GIT_TERMINAL_PROMPT=0`, 30 s at most per network
call), a Discussion through the host's runner, in a process of its own
(`train/ops/node/todo-source.mjs`). Its
sections come from the one parser (`parseSections` in
`train/ops/core/todo.mjs`), each item with its rev, the archive's apart.
`--show` prints it; the status MCP's `todo` tool answers it as it is, and the
Factory Center's To-do tab reads that answer. Its `state` keeps an unread
list apart from an empty one:

| `state` | the place | `--show` |
|---|---|---|
| `listed`, `empty` | read: a list with items, or with none | prints it, exit 0 |
| `missing` | read, holding no list yet (no branch, no file) | refused, exit 1: `--init` creates it |
| `malformed` | read, its text with no `##` section and no item | refused, exit 1 |
| `unavailable` | not read (a remote that does not answer, `gh` failing): `why` says why | exit 2 |
| `none` | no list set | prints that nothing is set |

A list on a GitHub remote links to its file (`/blob/<branch>/<path>`, a
wiki's page for a wiki); on any other host the answer has no link.

## The writer: `train/todo-list.mjs`

```
node rational-trains/train/todo-list.mjs --show [--item <text>]... [--json]
node rational-trains/train/todo-list.mjs --init
node rational-trains/train/todo-list.mjs --add <section> <text>
node rational-trains/train/todo-list.mjs --tick <match> --expect <rev> --evidence <text>
node rational-trains/train/todo-list.mjs --edit <match> --expect <rev> <text>
```

- **`--show`** fetches the list and prints its sections, each item with its
  state and its **rev** (a hash of its state and text). Each `--item` is one
  of the session's open items, reconciled against the list: **already solved**
  (it matches a ticked item), **overlap** (an open one: merge into it, never a
  second line), **contradiction** (an item struck through or saying it was
  superseded, replaced, rejected, dropped: one question to the owner), or
  **new**. An item matches by an issue number they share (never one either side
  only cites, `after #N`, `blocked by #N`, #1397), by its whole text,
  or by most of the shorter one's words; where several items share the
  number, the **Candidates for cars** item wins and the others are named
  beside it (#1411). It prints the direction and the principles and checks
  each item against them too (below, #1578). It also says whether the snapshot at
  the list's top is **behind**: `main` moved past it, a train branch is new,
  moved or merged since.
- **`--add`** puts `- [ ] <text>` at the end of the one section whose title
  or label starts with `<section>` (`Candidates`, `Кандидаты`: the Russian and
  English headings read alike, as the Factory Center's parser,
  `train/ops/core/todo.mjs`, reads them). An item already there with the same
  text is not added twice.
- **`--tick`** and **`--edit`** name exactly one item, by words of its text or
  by its rev, and carry `--expect <rev>`, the rev `--show` printed when the
  session reconciled. A tick appends `**Done:** <evidence>`, and the item
  leaves the list for its archive in the same commit (below). An edit writes
  one line, so an item with indented text under it is refused: edit it by
  hand (#1411).
- **`--show`** prints the archived items too, by section, apart from the open
  ones, and reconciles a session's items against them: an archived item is
  **already solved**.
- **`--init`** creates the branch as an orphan with an empty list, or adds the
  file to a branch that has none (a wiki). On a list already there it adds
  the **Mid-term goals** section where the list has none (#1578), before the
  first section the template puts after it, every other line kept; a list
  that has it is left as it is, so a second `--init` writes nothing.

## The mid-term goals, the direction and the principles (#1578)

The list holds the **mid-term goals** (checkboxes, the next months) beside the
short-term items: `--add Mid-term <text>` adds one, `--tick` completes it and
the archive takes it, as any item. They live in the list alone, never also in
the product's direction, so the two cannot drift apart.

Beside the list each deployment keeps two Markdown files of its own
repository, their places two settings of the product file with the system's
defaults (`RT_PRODUCT_DOC=docs/product.md`, `RT_PRINCIPLES_DOC=docs/principles.md`,
either `none`):
- **the direction**: what exists, where it is going, who it is for, and no
  task lists;
- **the principles**: why the work is done this way; they change rarely, and
  where `AGENTS.md` disagrees with them, `AGENTS.md` is fixed.

**Who writes them.** The wizard's deployment step asks for both places and
writes a deployment-neutral draft at each where no file is, with `AGENTS.md`'s
pointer to them below its own lines; the update that crosses 0.7.40 does the
same at the places the product file resolves, and never rewrites a document
that is there. A file the product's git ignores is left as it is. The owner
writes and approves the drafts.

**Who reads them.** `--show` prints each one, read (with its headings),
missing, unreadable or none, never an empty read in place of a missing one,
and checks every `--item` against their lines as well as against the list:
an item that shares most of its words with a line is **touches**, and one
that shares them with a line that forbids it (`no`, `never`, `not`,
`without`) while the item does not is a **contradiction**, printed as one
question to the owner. An item's own negation covers its topic too: the words
before it, or the clause before it, are not said where its scope names
another forbidden word ("customer passwords are never stored in plaintext",
#1696). The check is a pointer for the session's judgement,
which `instructions/todo.md` and `train-groom` make: a conflict is one
question, never a silent pass. The Factory Center's To-do tab shows both
documents above the list, from the product's checkout, each with its state.

**Every write** fetches the branch now, applies its one change to that text,
refreshes the snapshot (the time in UTC, `main`'s commit and every
`train/*` branch not in it, with how far ahead, read from `origin` in the
same command), commits it beside the checkout's own work (a temporary index,
no checkout, no branch switched) and pushes. **A refused push** (the remote
moved) fetches again and applies the same change again, up to five times,
**never forced**.

**What is refused, with nothing written** (exit 1):
- an item that changed since its rev was read, before the first write or on
  a retry: another writer's edit, or a tick with other evidence, is never
  laid over;
- a match that names no item or several, a section that names none or several;
- any write to a Discussion.

A change the list already holds (the same tick with the same evidence, the
same edit, the same item) is done, exit 0, nothing pushed. With `none` every
command prints the change and writes nothing.

## The two strengths of the principles (#2326)

The owner's decision of 2026-12-10: engineering principles are
recommendations for agents, written as prose, never a gate. A principles
document therefore has two sections, named by their exact headings:
- **`## Product principles`** bind, as every line did before: an item or a
  car that goes against one is a **contradiction**, one question to the
  owner;
- **`## Engineering recommendations`** advise: an item that goes against one
  is a **recommendation**, printed with a note for the operator in place of
  the question. The divergence is explained in the item or the car's plan and
  noted to the operator; it never stops the to-do step, the forming or a car.

A document with neither heading is the legacy shape and binds whole, its
report exactly as before; any other section of a sectioned document binds.
`--show` says the strength of each verdict of a sectioned document
(`contradiction (binding)`, `recommendation (advisory)`, `touches
(advisory)`), its JSON a `strength` on each and a `strengths` map on the
document, and the document's line the strengths it found, under
`RT_TODO_LIST=none` too. `docs/product.md` keeps one strength.

The general recommendations ship with the factory as the
[`engineering-principles` skill](../../skills/engineering-principles/SKILL.md):
`train-groom` and the planning session read it with the document, and the
independent grill and its verifier are sent to both documents and the skill
by their prompts, where a divergence from a recommendation alone is one line
under Known issues, never a P1 or P2 and never a question to the owner. No
check fails a car, a merge or a start on a recommendation.

The wizard's draft carries both headings, the second pointing at the skill,
and `AGENTS.md`'s pointer says both strengths in its one line. The update
that crosses 0.8.4 rewrites that marked line, the one naming #1578, in these
words, and nothing else: no other line of `AGENTS.md`, and neither document,
a missing one included; a second run changes nothing, and a copy update's
check takes the line as the update's own.

## The archive of done items (#1297)

The rule (#1294) keeps done items out of the list's body, as #529 has done
since 2026-11-15 with its archive comments. In git the archive is **one file
beside the list**, `TODO.md`'s `TODO.archive.md` on the same branch, never
one per month: one file to read, and git keeps its history.

- **Every write but `--init` moves every done item** of the list, a tick's own and any
  ticked by hand, to the archive, **verbatim** (its text and its
  `**Done:**` evidence) under a heading with its section's title, **in the
  same commit** that takes it out of the list. A done item moves with its
  sub-items and its indented text; one with an open sub-item, or a done
  sub-item under an open item, stays until its item is done.
- **The same conflict rules as every write**: the move is planned on the
  fetched text of both files, and a refused push reads both again and plans it
  again, so a second writer's archived items stay and no item leaves twice.
  An item the archive holds already under the same section, with each of its
  sub-items, is taken out of the list and not added again; one whose text an
  archived item has but with a sub-item it lacks is archived whole (#1397).
- **A tick of an archived item** with the same evidence is done, nothing
  pushed; with other evidence it is refused as changed since it was read. An
  archived item is never edited by the writer: edit the archive by hand.
- A Discussion's archive comments are not read: `--show` of a Discussion
  prints its body alone.

## Why git: the spike of 2026-11-17

Gitea and GitLab by hand, Azure DevOps by its docs:

| a second writer, between the first one's read and its write | GitHub | Gitea | GitLab | Azure DevOps |
|---|---|---|---|---|
| an issue's body, a Discussion, a wiki page, through the API | first edit lost | first edit lost | first edit lost | (not tried) |
| **a git push** | **refused** | **refused** | **refused** | **refused** (its docs) |
| a re-read and a re-apply after the refusal | (not checked) | both edits stand | both edits stand | (not checked) |

This repository's own test (`ci/test/todo-list.test.mjs`) runs the same race
against a local bare repository that refuses a forced push. The whole path,
from setup to a second clone reading the list and its archive, is one smoke
(`ci/test/todo-list-smoke.test.mjs`, #1299): the wizard's `rt/todo`, the
writes and reads through the CLI and the status MCP, `train-groom`'s ticks,
three writers at once, a Discussion and `none`, with no network and no
tracker call.

The list becoming a view of the journal is #1203.
