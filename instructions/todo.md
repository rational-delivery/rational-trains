# The to-do list: reconcile, then write

Read before a session ends (its owner closes or archives it, or its work is
done) and before any write to the to-do list (#1294). Every session reads it:
the deployment's root `AGENTS.md` points here, and setup and the update put
that pointer there. Each rule is a line or two; the writer and its conflict
rules are on [The to-do list in git](/docs/designs/todo-list.md).

**One list per project, holding only its own work.** Where a deployment's list
lives is its setting, `RT_TODO_LIST` (a file on a branch of the product's own
repository, `git origin rt/todo TODO.md`, a GitHub Discussion, or `none`); no
instruction, skill or template names a concrete list. Rolling the system out
into a product (a copy update, a release's manual tail, the product's hooks
for the system) is the system's work and goes into the system's list; the
product's own work (a screen, a bug, a metric) into the product's. One list may
link to the other's item, never copy it. Under `none` there is no list: the
session's open items go into its final report.

**Every write goes through the writer**, `rational-trains/train/todo-list.mjs`
(`--show`, `--add`, `--tick`, `--edit --expect <rev>`, `--init`): it fetches
the list right before the write, changes only the session's own lines, refreshes
the snapshot and pushes, never forced. A copy read earlier is never written
back, and a local file is a draft, never the source.

## The step before a session ends

1. **Read the list first**, with `--show`, and the live state it points at
   (the issue, the journal, the repository); `--show` prints the direction
   and the principles beside it, each read, missing, unreadable or none.
2. **Check each of the session's open items against it**, each one an
   `--item` of `--show`:
   - **already solved**: an item there, or a step done since, covers it: not
     added; say so with the evidence;
   - **overlap**: the same thing under another name: merged into that item
     (`--edit`), never a second line;
   - **contradiction**: it disagrees with the list's plan or a decision
     recorded there (a superseded plan, an older version, an undone step):
     not added as it is; the conflict is one question to the owner.
   - **against the direction or the principles** (#1578): `--show` reads the
     product's direction and its principles too (`RT_PRODUCT_DOC`,
     `RT_PRINCIPLES_DOC`; `docs/product.md` and `docs/principles.md` unless set)
     and names each line an item touches. An item that goes against one is
     not added as it is: the conflict is one question to the owner, never a
     silent pass. A document `--show` reports missing or unreadable is said
     so in the session's report; nothing is assumed in its place.
   - **The principles in two strengths** (#2326): a principles document's
     `## Product principles` bind, as above (a `contradiction`); its
     `## Engineering recommendations` advise, as the `engineering-principles`
     skill does: an item against one is a `recommendation`, added with the
     divergence explained in it and noted to the operator in the report,
     never a question and never a stop. A document with neither heading
     binds whole, as before. `--show` prints each verdict's strength.
3. **Only then write what is left** (`--add`):
   - what waits on the owner (a decision, with the recommended option; a step
     only they can do);
   - what is left for a session, and in which mode (manual or auto);
   - where the session's results are recorded (an issue, a PR, a
     Discussion, a file), so nothing lives only in the chat.

**Every item says why, and whose** (the owner's or a session's). **One item
per thing**: search the list before adding; a new fact about an item goes into
that item.

**Tick a step right after it is done and verified**, with its evidence
(`--tick --evidence`), never batched at the end. The owner's own steps count
too: when they say they did something, or a check shows it done, its item is
ticked in the same turn. A turn that changed something ends with that
reconcile: which open item does it close or change.

**An item's state comes from its source, read now**: the issue's comments,
the journal, the repository; never the code host's search index (it lags by hours)
and never memory. A "not done" or "not found" names what was read and when.

## The list's shape

**The sections** (the writer's `--init`, as the Factory Center reads them):
**Mid-term goals** (checkboxes, the goals of the next months; they live here
alone, never also in the product's direction, which says where the product is
going and holds no task; `--init` adds this section to a list from before it,
every other line kept), **Next stage: the trains** (the next trains, each with its cars), **Waits for
you** (the owner's decisions and steps), **Candidates for cars** (work no
train takes yet; "add to the to-do list" puts an item here, and forming a
train, `train-groom`, reads it first; an item leaves it when it joins a train,
ticked with the train's number), **Exploring (no decision yet)** and **On the
side**. **Done items leave the body**: the writer moves each into the archive
beside the list in the same commit.

**The snapshot at the list's top**, refreshed by every write: the time (UTC),
`origin/main`'s commit and every train branch not yet in `main`, with how far
ahead, read in the same command, never typed. A session that finds the code
moved past the snapshot (`--show` says **behind**) re-checks the
code-dependent items against the fresh `main` and the branches in flight before
relying on them.

**A session that does not read this file** (one started before the rule, or
one given no `AGENTS.md`): its items stay open until a session that reads this file reads the
result in its source and ticks them.
