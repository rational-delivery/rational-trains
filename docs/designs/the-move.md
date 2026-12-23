# The move, rehearsed: step 9 run on a scratch clone before the day

> **Status:** built · **Issue:** #1600

Step 9 of the first product's issue 1079
is **the move**: Rational Trains leaves this repository for its own private one,
`omicron-soft/rational-trains` (the first product's issue 1428),
with its history, and its issues follow it. It is planned as one attended day, and
until #1600 every step of it would have run there for the first time. The owner, at the
forming of train #1595: *"что-то даже наперёд, чтобы облегчить дальнейший путь"*.

`rational-trains/move/rehearse.mjs` runs #1428's steps 2 and 3, the history
rewrite and the secret scan, on a scratch clone, as often as anyone likes. The day
then re-runs something already seen green, and adds only what a rehearsal must
never do: the push and the transfer.

## What it does

Read-only toward the repository it reads. Nothing is pushed, no repository is
created, no issue moves, and the checkout it runs from is not written to.

1. **The paths that move, from the boundary, never typed** (`move/paths.mjs`). The
   system's side of `rational-trains/lib/boundary.mjs`: every top-level entry of
   `TOP` whose side is the system's (`rational-trains/`,
   `rational-trains.env.example`), every file of `HOSTED` whose side is the
   system's (the three train templates in `.github/ISSUE_TEMPLATE/`, the tracked
   copies of the system's skills in `.claude/skills/`), and `SYSTEM_DOCS`, the
   system's design pages. Each is printed with its list and its reason. #1428's own
   wording is checked phrase by phrase against those lists (`NAMED_BY_1428`); the one
   phrase no list carries, "release process' system half", is not a file (the page
   holds both sides' rules; its system half became
   `rational-trains/instructions/release.md` in #1443, which moves with the folder),
   and the report says so.
2. **The past names `git log --follow` needs.** Every file moved with `git mv` in
   #950 (`tools/cloud-reviewer/` became `rational-trains/cloud-reviewer/`, `ci/`
   became `rational-trains/ci/`, and so on). Filtering on today's paths alone would
   cut each file's history at that commit. So the history's renames are read once
   (`git log --name-status -M`, newest first, through chains), and each kept file's
   old names go into the filter as **single files**: no other file that once lived
   beside it comes along. A past name that is another file's name today is reported,
   because that file's later commits would travel too.
3. **A scratch clone**: a new folder (`rt-move-…`) under `--scratch` (the system's
   temporary folder by default), a fresh repository holding only the ref it reads,
   **`origin/main` by default: the pushed history**, not the primary checkout's
   `main`, which is stale on purpose. The clone fetches the **commit** the ref
   named when the plan was read, by its SHA, and checks it holds that commit
   before anything rewrites it: a ref another process moves meanwhile cannot hand
   it a second snapshot (#1633). Then `git filter-repo --paths-from-file`
   there, every path written `literal:` so that no name is read as a glob or a
   comment.
4. **gitleaks over the extracted history, twice**: as the new repository's first
   scan sees it, with **its own `rational-trains/.gitleaks.toml`** (#1612; the
   root `.gitleaks.toml` is the product's and stays; a ref without the file is
   scanned with gitleaks' own rules alone), and with the source's `.gitleaks.toml`. The history baseline
   (`.gitleaksignore`, #1265's key) names commits by their old ids, so it is mapped
   onto the rewritten ones through filter-repo's `commit-map`. Findings are sorted
   into **new**, **known** (the baseline) and **let go by the source's
   `.gitleaks.toml` and not by the new repository's own** (none, since #1612). Every
   scan runs `--redact`; a report holding a finding that is not redacted is refused
   whole, and only a finding's rule, file, commit, line and fingerprint are ever
   read. No value is printed or posted.
5. **What would break** (`move/checks.mjs`), the reverse of the
   [dry check](rational-trains-boundary.md#the-dry-check-1551): every kept file read
   for a path the move leaves behind (a file it does not keep, or a folder none of
   whose files it keeps), each by the worst way it names it: **import** (the tool or
   test fails when it runs; the path on the line of its `import(`, `require(` or
   `from`, or on a later one, #1633), **code** (a tool's line names it: a default path, a page
   it writes), **link** (a dead Markdown link), **fixture** (a test's made-up path)
   and **text** (prose, or a comment, trailing ` // …` included). Each is then
   matched with the dry check's own arguments
   (`rational-trains/ci/test/dry-check-allowlist.mjs`, as the moved tree has it): an
   `old-path` entry names the issue that removes the line (#1581), a `fixture` entry
   says it is a sample. What no entry covers is **not filed**.
6. **The rest of the picture**: the commit count and the packed size of the result,
   files planned but missing (none expected) or present but not planned, and
   `git log --follow` of every moved file, counted in the source and in the result:
   each must reach as many commits on both sides.
7. **The report**, printed, and with `--post <issue>` one comment there. The
   temporary folder is removed at the end whatever happened; `--keep` leaves it and
   says where.

### What keeps it read-only

- **The scratch folder is refused**, before anything is written, when it is inside
  the source's git folder, inside any worktree of the source (the checkout it is
  called from among them, read from `git worktree list`), or inside any other git
  checkout. It must exist; the clone goes into a new folder inside it.
- **The clone is checked to be its own repository** (its git folder is its own
  `.git`, not the source's) before filter-repo runs. filter-repo is run with
  `--force` only because the clone was not made by `git clone`; that check is what
  `--force` would otherwise skip.
- git's own variables (`GIT_DIR`, `GIT_WORK_TREE`, …) are dropped from every child's
  environment, so no command can be pointed at another repository than the one it
  names.
- A missing tool stops the run **before** the clone, naming the tool.
- `rational-trains/cloud-reviewer/test/move-rehearse-1600.test.mjs` proves the
  refusals on a throwaway repository (the checkout, a folder inside it, its git
  folder, a linked worktree, another checkout), that a failed run leaves the
  scratch folder empty, and, where both tools are installed, a whole run.

## How to run it

The two tools are not in the repository and need not be installed machine-wide.
Pin them as the runner image does (`rational-trains/ci/test-runner.Dockerfile`),
checked against their published checksums, into a folder outside every checkout:

| tool | version | where | SHA-256 |
|---|---|---|---|
| gitleaks | 8.30.1 (the runner image's pin, so its rules are the cloud run's) | the release's `gitleaks_8.30.1_linux_x64.tar.gz` | `551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb` |
| git filter-repo | 2.47.0 | PyPI's `git_filter_repo-2.47.0-py3-none-any.whl` (one Python file, `git_filter_repo.py`, run as a script) | `2cd04929b9024e83e65db571cbe36aec65ead0cb5f9ec5abe42158654af5ad83` |

Then, from a checkout of the product's repository that holds the system nested
as `rational-trains/` (the rehearsal reads that layout only), after `git fetch`:

```
node rational-trains/move/rehearse.mjs --paths-only
node rational-trains/move/rehearse.mjs --tests --gitleaks <tools>/gitleaks
node rational-trains/move/rehearse.mjs --history --filter-repo <tools>/git-filter-repo --gitleaks <tools>/gitleaks
node rational-trains/move/rehearse.mjs ... --json <file> --post 1428
```

Each run names one mode; with none, it stops and names the three (#2156).

| flag | what |
|---|---|
| `--tests` | the day's export and both lanes run in it: [the tests, rehearsed at the root](#the-tests-rehearsed-at-the-root-2156) below |
| `--history` | the filter-repo rehearsal this page describes above: the history, the past names, gitleaks twice. The day no longer moves the history (below), so it stays only behind this flag, as the record of what the first product's history holds |
| `--paths-only` | the plan alone: the paths, #1428's phrases, the past names; no clone, no tool needed |
| `--ref <ref>` | the ref to rehearse, a branch or a remote branch; `origin/main` by default |
| `--scratch <folder>` | where the temporary clone goes (it must exist, outside every checkout); the system's temporary folder by default |
| `--filter-repo`, `--gitleaks` | the tools, when they are not on `PATH` as `git-filter-repo` and `gitleaks` |
| `--json <file>` | the whole result as JSON, every break line included (the comment keeps to GitHub's size) |
| `--post <issue>` | the report as one comment on the issue |
| `--source <folder>` | the checkout to read, when it is not the one the command runs in |
| `--keep` | leave the scratch clone, and say where |

**Exit codes:** `0` green; `1` red: for `--history`, a new secret, a moved file
whose past did not travel, a planned file missing, or an import of a path left
behind that no issue removes; for `--tests`, a lane with a failing file, a
finding in the tree, or a gitleaks that did not run; `2` refused or could not run (nothing left behind either
way). On this repository a `--history` run takes about 20 seconds.

## The first rehearsal (2026-10-24)

Run on `origin/main` (`aeec7d53`, v0.5.32.0) and on `origin/train/0.5.33`; the
report on #1428 is the latter's. **Green on both.**

- **The result:** the system's own commits and files, a small part of the
  source's, on both refs. 17 paths from the boundary
  and 284 past names, one per moved file (`tools/cloud-reviewer/` 103,
  `tools/quality/` 89, `tools/train/` 33, `ci/` 50, `tools/lib/` 4, and a few
  renames inside the folder). No past name is another file's name today.
- **`git log --follow`:** 284 of 284 moved files reach as many commits as in the
  source. #950's `git mv` holds.
- **gitleaks:** no new finding, and nothing of the history baseline: #1265's key
  (in the app's old scaffold) does not travel. **9 findings in 2 files are let go
  only by the first product's `.gitleaks.toml`**: the made-up tokens of the system's own tests
  `e2e.test.mjs` and `train-dispatch.test.mjs`, at today's paths and their old ones.
  The new repository needs those two allowlists in a file of its own.
- **What would break:** every import of a path left behind (11 paths, in
  `e2e.test.mjs`, `sweep.test.mjs`, `release-pr-checks.test.mjs` and
  #1550's test) is one of #1581's old copies, removed after the pilot
  and the move. Not filed until then: 5 paths a tool's code names (the product
  doctrine page `rules-inventory.mjs` reads, the generated settings page
  `settings-page.mjs` writes, the ambulance page and the product's holdings
  template in `ambulance.mjs`'s text, the TypeScript page the report links) and 14
  files the system links that the move does not carry (pages outside `SYSTEM_DOCS`,
  `AGENTS.md`, `CHANGELOG.md`). They are filed as
  the first product's issue 1612, with
  the new repository's `.gitleaks.toml`.

## The break list, closed (#1612)

Each item above was decided once, and the reasons are on the boundary page
([the move's break list](rational-trains-boundary.md#both-sides-knowledge-in-one-place)):
- **The system's pages joined `SYSTEM_DOCS`**: this page, the generated settings
  page, the Ambulance train, and the static stage with each tool's page.
- **The product's pages stay**, and are cited the way the citing file can: a
  system design page links them by their address on `main`, a file under
  `rational-trains/` or a skill names them in words (no system file names the
  deployment's repository, #944), and code names none: the rules inventory reads
  the product doctrine's name from `CLAUDE.md`'s import.
- **The new repository's `.gitleaks.toml`** is `rational-trains/.gitleaks.toml`:
  the two allowlists above, with their reasons, at today's paths and their past
  ones, and none of the product's. The rehearsal's first scan reads it, so its
  "let go by the source's `.gitleaks.toml` and not by the new repository's own"
  list should read 0. On the day it goes to the new repository's root.

The reading over the car's own tree (the break check of `move/checks.mjs` with
the dry check's allowlist, no clone) found 20 unaccounted paths before and none
after: "Not filed, and it fails or misleads" reads `none`. Words naming a
product page in prose remain, as the `text` kind: a page that stays with the
product, said to be the product's.

## The issues, mapped (#1601)

#1428's step 4 moves every issue labelled `rational-trains` with
`gh issue transfer`, epics first. `rational-trains/move/issues-plan.mjs` reads
what that would do, before the day:

```
node rational-trains/move/issues-plan.mjs [--json <file>] [--post <issue>] [--to <owner/name>] [--no-board] [--scope labelled|open-linked] [--keep <n,…>]
```

Read-only: every call is a REST `GET` (GraphQL, which GitHub's
secondary limit blocks first, is not used), and its one write is the report as a
comment with `--post`. It never transfers, labels, edits or creates an issue, and
writes nothing to the new repository or the board. `--to` names the new
repository (`<owner>/rational-trains` by default); `--no-board` skips the board.
It exits `0` whenever the map was made (it is a map, not a gate) and `2` when it
could not read. The pure half is `move/issues.mjs`; its tests are
`rational-trains/cloud-reviewer/test/move-issues-1601.test.mjs`.

What it reads and how it judges, in `move/issues.mjs`'s words:

- **Who moves**: every issue, open and closed, by its side label. An issue with
  none or both is listed with why (filed before the side labels of 2026-10-16,
  or after them without one) and a hint: its parent's side, its sub-issues'
  side, or the paths its text names (the system's folders today and the
  folders its files lived in before #950, against the product's). A train's
  side says nothing of its cars', so no hint passes through a train.
- **Links that cross**: a sub-issue link or a "blocked by" whose two ends are on
  different sides becomes a link between two repositories.
- **Labels and milestones** of moving issues that the new repository has no
  namesake of. GitHub keeps them on a transfer only where the target has the
  same name.
- **The board**: moving issues' items on the Projects board and the custom
  fields set on them. The board is the owner's, not the repository's, and
  GitHub's docs say an issue stays on such a project; the count is what would
  have to be re-set if it did not.
- **Bare `#N` references** in the moving issues' bodies and comments (code and
  `owner/repo#N` aside; code by its own delimiters, #1633: a fence ends only on a
  run of its own character at least as long as its opener, a code span on a run
  of exactly its length, so a quoted block holding `~~~` hides no prose after it;
  and, since #1642, a `#N` inside a web address or anywhere in a link,
  `[#12](…)` or `[Summary](#1-summary)`, which GitHub does not read as a
  reference; since #1675, a fence inside a list item or a quote is code too,
  a link may run over a line end or hold parentheses in its target, and a web
  address may hold a pair of parentheses). After the transfer each resolves in the new
  repository: to whatever issue gets number N there. They are counted by what
  they name: a moving issue, an issue that stays, a pull request, nothing.
  The first product's own `#N` naming a moving issue survive through GitHub's redirect.
- **Open pull requests** whose closing keyword names a moving issue: after the
  transfer the keyword resolves in the first product and closes nothing.
- **The train issues**, known by the train templates' titles (never a typed
  name), by side, and how much of the above hangs on them.
- **The order**: epics (an issue with sub-issues, or labelled `epic`) first,
  then parents before children and blockers before the blocked, then by number.
- **The day's writes** against GitHub's secondary limits (80 content-creating
  requests a minute, 500 an hour), paced at nine in ten.

### The first map (2026-10-24)

On #1428, read from every issue, pull request and comment of the repository.

- **The issues labelled for the system move**, the product's stay, and every
  pull request stays (a transfer moves issues only). **More than half the issues
  have no side label**, none has both: nearly all of them closed, most filed
  before the side labels existed. Of the few open ones, most are the trains' known-issues lists and a close-out: **the tools that file
  them give no side label** (`known-issue.mjs` and `ambulance.mjs` label `P3`
  only, and `train-close-out.md` none). A known-issues list holds both sides'
  findings, so no single label is right for it either.
- **The train issues are the whole problem of links.** Most control issues with
  a side label carry `rational-trains`. They hold **all but three of the links
  that would cross** (their cars are mostly the product's) and most of the bare
  references. The other three: two
  system cars of cart #1349 (#1381, #1392), and #1195 under #1191.
- **Labels:** 10 of the 12 the moving issues carry are missing in
  `omicron-soft/rational-trains` (`rational-trains`, `P1`–`P3`, `ops`, `infra`,
  `epic`, `discovery`, `quality-history`, `review-discovery`; it has `bug` and
  `enhancement`). **Milestones:** both missing, Phase 5 and Phase 6.
- **The board:** nearly all the moving issues are on it, with their fields set
  (the cars' numbers, Status, Train).
- **References:** bare `#N` in the moving issues' bodies and, far more, their
  comments: about a third name a moving issue, most of the rest an issue that
  stays or a pull request, a few nothing. The first product's own text naming moving issues
  survives.
- **Open pull requests closing a moving issue:** none.
- **Writes:** the transfer itself (the transfers, the labels and the
  milestones) is about an hour paced. With every repair (re-links, every text
  rewritten, the board re-set) it would be about ten hours.

### The transfer's plan

From that map. Each choice is the recommended option and is for the person who
runs the day to confirm; nothing here was done.

1. **Before the day: every open issue gets a side.** They are listed in the
   report with their hints. A known-issues list or a close-out stays with the
   product (it is a train's record; see 2). The filers that gave no side label
   (`known-issue.mjs`, `ambulance.mjs`, the close-out template) give the product's label
   since #1641, so the list does not grow back; `move/sides.mjs` sets the rest
   ([The sides, before the day](#the-sides-before-the-day-1641)).
2. **The train issues stay in the first product** (decided: the owner, 2026-10-24, the go of
   train #1647, option 1). A first-product train's control issue and
   close-out are the record of the first product's road: its cars are mostly the product's,
   its version and its board numbers are the first product's, the journal keys its rows by
   this repository's numbers, and after the move the first product's trains still run here,
   with the system as a plugin (#1079 step 7). So they are relabelled with the product's label
   before the day (the side rule, "where the change lands", does not fit a
   train). Measured on the same day's data with those relabelled: fewer issues
   move; the crossing links fall by more than a quarter, and each is now
   one kind, a system car whose parent is the first product's train in the other repository;
   the bare references to rewrite fall to about a third; the transfer with every
   re-link and rewrite (the board aside), to well under half its writes. Moving
   the trains instead would leave their product cars with a parent in
   the system's repository, and most bare references naming the first product's issues in
   text that has left it.
3. **Closed issues with no side stay.** A decision on each about history buys little:
   a closed issue reads the same in either repository, and the system's closed
   issues before 2026-10-16 stay readable here. The ones whose text clearly
   names the system's paths are in the report for anyone who wants them moved.
4. **The new repository first:** the 10 labels and 2 milestones (12 writes), so
   nothing is dropped.
5. **References rewritten before the transfer, not after.** A bare `#N` in a
   moving issue's text becomes `<owner>/<product repository>#N` while the
   issue is still here. Then no map of new numbers is needed: a qualified
   reference to an issue that later moves follows GitHub's redirect. Bodies
   first (about half an hour); comments as the day allows, or
   left as history under a pinned note in the new repository saying that a bare
   `#N` in moved text means the first product's. The rewrite is `move/refs.mjs`, run
   attended on the day ([The references, qualified](#the-references-qualified-1642)).
6. **A canary**: one closed system car with a parent that stays, a milestone and
   a board item (#1381 is one), transferred alone. Check that its labels and
   milestone came, that its board item and fields stayed, that its parent link
   to the first product survived, and that its old URL redirects, in the browser and through
   `gh api`. What fails there decides 7's repairs.
7. **The transfer**, in the map's order, one every 8 seconds, then the map run
   again: every moving issue gone from here, no open pull request closing one.
   Its scope is no longer every labelled issue: decided on the move day (D1,
   omicron-soft/rational-trains#1, 2026-11-01), it is **the open `rational-trains`
   issues and the closed issues they hang on**, and the tool is
   `move/transfer.mjs` ([The transfer](#the-transfer-2209)).

Not mapped here, for the day: the extracted history's commit messages name
the first product's numbers (`Merge pull request #1592`), which the new repository will link
to its own issues; and the freeze (above) covers issues too, since a car filed
during the transfer misses its order.

## The sides, before the day (#1641)

Points 1 and 2 of the plan, as tooling. **A train's record is the product's**:
a train's control issue, its close-out, its known-issues list and the issues an
Ambulance makes from them take the product's label, whatever their cars' sides.

- **The filers give it.** `known-issue.mjs` files a known-issues list with `P3`
  and the product's label; `ambulance.mjs` makes its cars and backlog issues with `P3` and
  the product's label (a car whose touches land on the system's side is relabelled at its
  forming, where the side check holds a label its touches contradict); the
  close-out template carries the product's label in its `labels:` and says to give it on
  `gh issue create`, which reads no template.
- **The checks read it.** The `train-groom` skill files a train issue with
  the product's label (it was `rational-trains` until #1641); `touches.mjs --sides
  --labels --train <T>` reads the train issue's own label beside its cars' and
  holds anything but the product's label alone; `plan-lint.mjs` lists it in the make-up,
  a ❌ before the go and a ⚠️ once the train has run.
- **`move/sides.mjs` sets the rest.** Read-only by default (REST GETs): every
  issue, open and closed, and a map of what each one's side labels become, and
  why: every train issue to the product's label alone; a known-issues list (a sweep's P3
  batch among them) to the product's label when open, or when it carries `rational-trains`;
  an open issue an Ambulance made with no side to the product's label; any other open issue
  with no side by #1601's hint; the rest listed for a person and never written.
  `--save <map.json>` keeps the map, and `--apply <map.json>` sets exactly that
  map (REST, one issue a second): each issue read again first and skipped when
  its sides changed since, then read back. Run `issues-plan.mjs` after it: no
  open issue with no side, the train issues with the product's label.

```bash
node rational-trains/move/sides.mjs --save /tmp/sides.json   # read, print the map
node rational-trains/move/sides.mjs --apply /tmp/sides.json  # set it, read back
```

The first map (2026-10-24): **none for a person.** To label: the train issues
(control issues and close-outs, open and closed: those that carried
`rational-trains` and those with none), the known-issues lists (open ones with
no side, closed ones that carried `rational-trains`, and #1104, a sweep's P3
batch), and the open issues an Ambulance made with no side. The open issues
with no side are all among them. The map is applied on the decision's word, by
whoever holds it; this page's car built and read it and wrote nothing.

## The references, qualified (#1642)

Point 5 of the plan, as a tool: `rational-trains/move/refs.mjs` rewrites every
bare `#N` in a moving issue's body and comments to
`<owner>/<product repository>#N` (the repository the config names),
before the transfer.

**What is a reference is decided once, by the map's own reader.** `move/issues.mjs`
gives the prose of a text with each character's place in the original
(`proseMap`) and the bare references in it (`bareRefs`), and both the map and the
rewrite read through them. Code by its own delimiters (#1633), `owner/repo#N`,
`page.html#14`, `&#123;` and a `#N` inside a word are not references; nor, since
this car, a `#N` inside a web address (`?q=#12`), anywhere in a Markdown link,
its text or its target (`[#12](https://…/issues/12)`, `[Summary](#1-summary)`,
a table of contents' anchor), or in an HTML `href`/`src`: a link already points
where it points, so the transfer changes nothing there, and rewriting a target
would break it. **The close-out's fixes (#1675)** read those cases as GitHub
renders them: a fence inside a list item has its indentation read from the
item's content column (a fence indented 4 under `1. ` is code), a fence inside a
quote has its `>` markers taken off, and either ends, unclosed, where its
container ends (a quote inside an item leaves the item open around it); a link
is read as CommonMark reads one, its text over line ends (no blank line) and
with an escaped bracket or a pair of brackets in it, its target `<…>` or a run with no space whose parentheses pair
up (`[x](a(b)#5)`), with one line end on either side (`#1-summary` on a line of its own between
`[Summary](` and `)`),
while `[x](see #5 here)`, no link, keeps its reference; and a web address keeps
a pair of parentheses in its path (`https://host/wiki/A_(b)#5`). So a `#N` the map counts
is exactly one the rewrite qualifies, and who moves is the map's too (the
`rational-trains` side label). The rewrite only inserts the qualifier: a second
run changes nothing.

```bash
node rational-trains/move/refs.mjs --plan /tmp/map.json --save /tmp/refs.json   # read, print the plan
node rational-trains/move/refs.mjs --apply /tmp/refs.json --day 2026-11-02     # on the move day only
```

| flag | what |
|---|---|
| `--plan <file>` | a map `issues-plan.mjs --json` saved: what it predicted, printed beside today's count |
| `--save <file>` | keep the plan: each text's key (`body:<issue>`, `comment:<id>`), its count, and digests of its text before and after; never a text |
| `--samples <n>` | how many texts to show line by line, before and after (5) |
| `--apply <file>` | rewrite the saved plan's texts |
| `--day <YYYY-MM-DD>` | required by `--apply`, and must be today (UTC): it runs on the move day, attended, never on a train |
| `--journal <file>` | where `--apply` records each text done (`<plan>.journal` by default) |

- **Without `--apply` it only reads** (REST GETs: every issue and every comment,
  two listings) and prints each text's count, a sample of its lines before and
  after, the writes and their time, and **the map's totals on the same read**:
  a difference exits `1`.
- **`--apply`** reads each text again first. One already rewritten is recorded
  as done; one whose text changed since the plan is skipped and named, never
  overwritten. The rest are written (REST `PATCH`, one every 8 seconds, as the
  transfer is paced: 450 an hour, under GitHub's 500) and read back. The pause
  comes **before** a text is read, never between its read and its write
  (#1675): an edit made during the 8 seconds is read, and the text skipped,
  rather than overwritten by a write whose read-back still matches. Every text
  done is a line in the journal with the digest of the text it left, so a
  stopped run resumes where it stopped, a write that went through before a stop
  is found done, and a plan made again after an edit reads the edited text
  again rather than taking an old journal line for it.
- **A text the rewrite would grow past GitHub's 65,536 characters** is named by
  the dry run (`!!`): its write would be refused. Shorten it by hand first, or
  leave it as it is.
- Exit `0` the plan was made, or every write read back; `1` a write failed or
  read back otherwise; `2` it could not read, a wrong argument, or `--apply`
  refused.
- Not rewritten: issue titles (the map counts none either) and commit messages
  (above).
- Tests: `rational-trains/cloud-reviewer/test/move-refs-1642.test.mjs` (the
  fixture: code, web addresses, links' text and targets, HTML addresses, `#N` inside words, qualified
  references, and a second run that changes nothing; #1675's fences in list
  items and quotes, links over lines or with parentheses, and addresses with
  parentheses; `--apply`'s refusals, its read-back, its journal and its pace,
  the pause before the read, on stand-ins).

**The first dry run** (2026-10-24, 23:13 UTC; read-only, this car wrote
nothing). The sides map of #1641 was being applied meanwhile. The bare `#N` in
the moving issues' bodies and comments, counted by the rewrite and by the map
on the same read, were the same. The reader before this car would have counted
more: the ones it no longer counts are all in a link's text (the car reports' `[#1003](https://…)` tables); no `#N` inside a
web address, a link's target or an HTML address was found. **One text would grow past GitHub's limit:** the body of
#557, the pinned Quality history issue. Its table is regenerated by `prod-verify.mjs`, so on the day it is
left as it is or regenerated after the move, not rewritten.

**The dry run after #1675** (2026-10-25, 05:21 UTC; read-only): the rewrite's
count and the map's on the same read the same, and the reader before the car
on the same texts gave the same count text by text: none of the close-out's
cases is in today's issues, so the fixes guard what may be written before the
day. The one text still too long is #557's body.

## The transfer (#2209)

Point 7 of the plan, as a tool, for the scope the day chose (D1 and D5 on
omicron-soft/rational-trains#1, 2026-11-01).

**The scope.** `issues-plan.mjs --scope open-linked --keep 557,1265,1428` maps
the open issues labelled `rational-trains`, and the closed issues they hang on:
their parent, its parent and on up (an epic), and their blockers. The walk up
stops at an open issue that does not move itself. An issue with the product's label
never moves, a closed sub-issue of a moving epic stays, and a kept issue stays
whatever its labels: #557 (the Quality history, regenerated by the first product's
`prod-verify.mjs`), #1265 and #1428 (the record of the day). Without
`--scope` the map is as before, every labelled issue (`labelled`). The order is
the map's (epics, then parents and blockers before what hangs on them, then by
number), and `--json` keeps it as `scope.issues`: each issue's number, title,
state, and why it moves (`labelled`, or `linked`).

**The comments stay as history.** Only the open scoped issues' bodies are
qualified before the transfer (`refs.mjs`, its plan filtered to them); a bare
`#N` in a moved comment means the first product's issue, which a pinned issue in the new
repository says.

```bash
node rational-trains/move/transfer.mjs --plan /tmp/map.json                       # read-only: the order, the writes, the time
node rational-trains/move/transfer.mjs --apply /tmp/map.json --to omicron-soft/rational-trains --day 2026-11-01 --only 1381  # the canary
node rational-trains/move/transfer.mjs --apply /tmp/map.json --to omicron-soft/rational-trains --day 2026-11-01            # the rest
```

| flag | what |
|---|---|
| `--plan <map>` | prints the map's issues in order, what the journal holds done, and this run's transfers and minutes; reads no GitHub |
| `--apply <map>` | transfers them; refused unless the map is of this checkout's repository |
| `--to <owner/name>` | the new repository, required by `--apply` (never the map's own) |
| `--day <YYYY-MM-DD>` | required by `--apply`, and must be today (UTC): it runs on the move day, attended |
| `--only <n,…>` | only these of the map (the canary); a number the map lacks is refused, so the canary's map must hold it |
| `--limit <n>` | only the first n not yet done |
| `--journal <file>` | where each issue done is recorded (`<map>.journal` by default) |

- **Each issue is read again first** (REST `GET`). One already in the new
  repository (the old address redirects) is recorded **found done**: a
  transfer that went through before a stop. One gone (404) is skipped and named,
  and so is one whose labels no longer put it in scope (a `labelled` issue must
  still carry `rational-trains` alone, a `linked` one not the product's label).
- **Then `gh issue transfer`, then the read back**: the new address gh prints is
  read in the new repository, its title the same, and the journal gets a line
  with the old number, the new one and its address.
- **One every 8 seconds**, the pause before the read (as `refs.mjs`): a
  relabel made during it is read, not transferred past.
- **It stops at the first failed transfer or read**, rather than move what hangs
  on that issue first; the journal resumes the run, and an issue done in it is
  not read again.
- **The journal is bound to its pair** (#2215): each line carries the source
  repository and the destination (`repo`, `to`) beside the old and new number.
  `--apply` trusts a journal only when every line names its own source and
  `--to`; a line for another pair, or a line with neither (a journal from
  before), refuses the whole file with exit `2`, naming the file and both
  pairs, before anything is read or transferred. `--plan`, which names no
  destination, takes the first line's and prints it beside the count; a journal
  of two destinations is refused there too. A journal left from another run
  is moved aside, or the run names another with `--journal`.
- Exit `0` the plan was printed, or every issue was transferred, found done or
  skipped; `1` a transfer failed or read back otherwise; `2` a read, an
  argument, or a refusal.
- Tests, on stand-ins (no network):
  `rational-trains/cloud-reviewer/test/move-transfer-2209.test.mjs`.

## What the day adds

The rehearsal stops where the day's irreversible steps begin. Run the rehearsal
first, on the ref the day moves, and read it green. Then, in manual mode:

1. **The freeze** (#1079's decisions, 2026-10-22): from the filter-repo until the
   first train has run in the new repository.
2. **One tree, one commit** (the owner, #1428, 2026-10-31: no history, no tags). The
   export `--tests` makes and tests: the moving paths at the commit the day
   moves, the system at the root, gitleaks over the tree, and one commit,
   "Rational Trains 0.7.0, extracted from the first product at `<sha>`". The first product keeps the full
   history, and an old defect is investigated there from that commit; the `rt-v*`
   tags stay in the first product.
3. **The push**: the extracted commit, then the terms the new repository already
   holds (`README.md`, `LICENSE`, `EVALUATION.md`) re-committed on top, and one
   force-push into the near-empty `omicron-soft/rational-trains`.
4. **The issue transfer** of D1's scope, epics first (#1428 step 4), by
   `move/transfer.mjs` from a map `issues-plan.mjs --scope open-linked` made on
   the day ([The transfer](#the-transfer-2209)).
5. **The first product keeps a pointer**: its trains use the system from the new repository
   (#1079 step 7), the dispatcher and its cron and systemd units on the new path.
6. **The system's lanes change sides** (#2154): the first product's
   `rational-trains.product.conf` gains `RT_SYSTEM_LANES=skip`, and the new
   repository's own says `run`, so its tests run there and nowhere else.

The day's export is `--tests`'s, never the plugin's `git archive`:
`rational-trains/.gitattributes` keeps every `test/` folder out of an archive
(#2154), and the new repository needs its tests.

Decided on #1428 (2026-10-31): the system is the new repository's root (a
product that adopts it holds a `rational-trains/` folder), and no history or
tag travels. Open for the day: each item of #1612.

## The system finds its own root (#2153)

The code reads either layout, the system as a product's `rational-trains/`
folder or as its repository's root, from
`rational-trains/lib/system-root.mjs`, three functions and no I/O but one
`git rev-parse`:

| function | gives | how |
|---|---|---|
| `systemRoot()` | the system's own folder | the folder that holds `lib/`, from the module's own place |
| `productRoot()` | the product's checkout | `RT_PRODUCT_ROOT` when it is set; else git's top level at the system's root; with neither (a cloud run's tree has no `.git`), the folder above a system called `rational-trains`, else the system's own |
| `systemPrefix()` | the system's place in the product's paths | `rational-trains/` while it is a folder, `''` at the root; an error naming `RT_PRODUCT_ROOT` when the product's root does not hold the system |

`lib/settings.mjs`'s `REPO_ROOT` is `productRoot()`. Each path the code wrote
as `rational-trains/…` was read by what it means:

- **a path a tool opens** goes through `systemRoot()` (the views, `notify.sh`,
  `cloud-test.sh` for a survey, the test selector) or through the prefix
  against the product's root (a context file, a fragment folder, a release
  file, a file git shows at a commit);
- **a path named to a person** (a usage line, a hint, a comment's footer, the
  settings page) takes the prefix, so it reads right in both layouts; the
  settings registry's `readers` stay written as a product holds the system and
  the page renders them with the prefix;
- **a product's tree** is read with `SYSTEM_FOLDER`, the folder a product holds
  the system in: the boundary's lists (`lib/boundary.mjs`) and the system
  smoke, which runs in a product's tree (`ci/system-smoke.mjs`; the blank
  product's copy is this system, from `systemRoot()`);
- **text that only names the folder** stays: the side label, the boundary's
  reasons and its value check's places, the views' made-up rows
  (`quality/pr-size-check.mjs`, `quality/railgun-check.mjs`), the size status's
  context name (`rational-trains/size`) and #1428's phrases (`move/paths.mjs`).

The two shell scripts find the system from their own place: `ci/run-tests.sh`
as `$rt` (the folder relative to the uploaded tree, `.` at the root) and
`train/gate.sh` as `$here` (the folder above `train/`). `RT_PRODUCT_ROOT` is not a
setting: it names the checkout to a tool run where git cannot say it, and no
file sets it. The system's own tests stop reading the first product's root in their own
cars (#2157, #2158).

**The tests take their roots from the helper too** (#2157). No test under
`cloud-reviewer/test/` or `ci/test/` resolves the product's checkout with
`'../../..'` (or `'../..'` from a system folder) to reach a system file: it
imports `systemRoot()`, `productRoot()` and `systemPrefix()`. The same three
readings as the code's, from the test's side:

- **a file the test opens** joins `systemRoot()` (`path.join(systemRoot(),
  'ci/run-tests.sh')`), or the prefix against `productRoot()` where one reader
  serves the product's files and the system's;
- **text the code under test writes or reads with the running system's
  prefix** takes `${systemPrefix()}`: a command it names to a person
  (`node ${systemPrefix()}train/plan-lint.mjs …`), a stand-in's match of a
  command it runs (`${systemPrefix()}ci/cloud-test.sh`), the cron line
  `dispatch-cron.mjs` installs, a file list it builds from the checkout;
- **a stand-in product** that holds a copy of the system keeps its
  `rational-trains/` folder: that is the layout it stands in for, and the code
  run from inside it finds its own prefix.

What stays written out is fixture text: paths handed to a pure function, a
made-up repository's tree, a product's facts (the first product's `package.json`, the
settings registry's `readers`). What still fails with the system at the root is
of the other kinds #2158 and #2159 take: a first-product file read, a real tool called,
or a test whose subject is the two sides (a product car's note against a system
car's), which coincide when the system is the repository.

**The tests stop reading the first product's files** (#2158). Each test that read a file
the first product holds now reads one of three places:

- **the fixture product**, `rational-trains/ci/test/fixtures/product/`, where
  the first product's file is only data for the system's code: its product file, manifests,
  `.gitignore`, `.gitleaks.toml`, flag registry, flows' covers, hot files, the
  reviewers' facts page, a skeleton of its folders for the dry check, and a
  stand-in doctrine for the release text check. `fixtures/product.mjs` hands it
  in (`PRODUCT`, `readProduct`, `productSettings`, `productTextCheck`), and
  `fixtures/as-product.mjs`, imported first, hands its folders in through the
  environment to a test whose samples are its app's paths;
- **the checkout itself, skipped where it holds none** (`notHeld()`), where the
  file is the subject: the checkout's rule files and docs index, the first product's own
  tree and setup (the "the first product:" tests), and the first product's way back until #1581 (the
  fallback drill, the old copies of the QA tests, the old release text check).
  A test that needs the app's own packages (`@babel/parser`, `espree`,
  `eslint`) skips naming the one the checkout lacks: the new repository installs
  them for its lanes, or those tests do not run there;
- **The first product's own suite**, for a check of the first product itself: #2162's two, and the
  other product-specific checks.

The export the rehearsal runs carries the new repository's own
`rational-trains.product.conf` (it names `RT_SYSTEM_LANES=run`, #2154, and the
three folders the loader never defaults): without any product file the
system's tools stop by design. What still fails there for the checkout's own
facts, after #2158, is listed on the car's PR.

**The system's release tags change name** (#1748). In the first product's repository the
release queue tags a release that moves `rational-trains/VERSION` as
`rt-v<version>`, since the repository's own tags are the product's. In the new
repository the version is the repository's own, so its releases are tagged
plain `v<version>`, continuing the same numbers. The `rt-v` tags
already made do not travel: no tag does (decided on #1428, above).

## The tests, rehearsed at the root (#2156)

`node rational-trains/move/rehearse.mjs --tests [--ref <ref>] [--gitleaks <exe>]`
is the day's first step, and the train's last car proves it:

1. **The export.** The boundary's moving paths (`move/paths.mjs`) at the
   commit the ref names, laid out as the new repository (`rootLayout()`):
   `rational-trains/` becomes the root, the hosted templates and skills and the
   system's pages keep their paths (`.github/ISSUE_TEMPLATE/`, `.claude/skills/`,
   `docs/designs/`). The files are read from git's objects, never through `git
   archive`, so the `test/` folders travel; two files given one place stop the
   run. Beside them, the new repository's own `rational-trains.product.conf`
   (`OWN_PRODUCT_CONF`: its app is its root, no QA folder or flag registry,
   `RT_SYSTEM_LANES=run`). No first-product file is written. The settings page is
   written again there (`lib/settings-page.mjs --write`, #2189): its readers
   are named by their place, which is the root now.
2. **gitleaks over the tree**, with the tree's own `.gitleaks.toml` (the
   system's, at the root now), before git holds it, with `--ignore-gitleaks-allow`
   as the history scan and the cloud run's own (#2192): a `gitleaks:allow` on a
   line lets nothing go. A gitleaks that cannot start
   is named in the report ("not run") and makes the verdict red: a green
   rehearsal has scanned the tree.
3. **One commit**, `git init` and "extracted from `<ref>` at `<sha>`" (the
   day's own message is step 2 of "What the day adds"). Then **`npm ci`** of
   the system's own lockfile (#2189): its devDependencies, among them ESLint and
   espree for its own checks and `@babel/parser` for its tests, which a
   product never installs; `.gitignore` keeps `node_modules/` out of the tree.
   A machine also needs `gitleaks`, `gh`, `gcloud`, `bq` and `git` installed by
   hand (the system's README).
4. **Both lanes, as `run-tests.sh` runs them** (`node --test --import
   ./lib/test-names.mjs`), from the root: `cloud-reviewer/test/` and `ci/test/`,
   **one file at a time**, never a folder at once, and each file bounded
   (`fileCommand()`): pinned to two cores with `taskset` (node's runner sizes its
   own concurrency from the affinity, so a lane a test starts inside its file
   runs one file at a time too), `nice`d, and its whole process group killed
   after 300 seconds by `timeout`. A test that starts a lane of its own (#2156's
   rehearsal met one, below) cannot fan out over the machine. Each file's environment is built from
   nothing: the export's stubs first on `PATH` (`ci/test/fixtures/bin/`), then
   node's folder and the system's (`/usr/local/bin`, `/usr/bin`, `/bin`), so no
   real `gh`, `gcloud`, `bq`, `claude`, `codex`, `gemini` or `pnpm` is reached;
   `HOME` and `TMPDIR` inside the rehearsal's folder, so nothing is written
   outside it; no `RT_*` or credential variable.
5. **The report**: the verdict, gitleaks, each lane's files and tests, and
   every failing file with its failing tests by name (`--json`: each failing
   file's output too). The folder is removed at the end; `--keep` leaves it.

The refusals are `--history`'s: the scratch folder outside every checkout,
git's variables dropped. `cloud-reviewer/test/move-rehearse-tests.test.mjs`
runs it on a throwaway product: the root layout, one commit, no product file,
every stub tool found on the export's own `PATH`, `HOME` and `TMPDIR` inside the
folder, a failing test named, and the folder gone after a run.

What the run on the train branch's end showed, and what fails at the root still,
is on the car's PR.

**A test that copies the system** for a stand-in product copies it with
`copySystem()` (`ci/test/fixtures/product.mjs`, #2189): at the root the system's
folder is the repository, and a whole copy would carry its `.git`, its product
file and the hosted entries, so the copy would read itself as the product and
run its own lanes inside the test. The helper leaves those out, as a product's
`rational-trains/` never holds them. It leaves out the launcher's files too
(`LAUNCHER_FILES` in `ci/copy-integrity.mjs`, #2425): they are one run's
inputs, and one removed between the copy's directory read and its `lstat`
crashed a lane on `ENOENT`. No test writes such a file into the system's own
tree: `release-mark-1392.test.mjs` plants its marked context in a scratch copy.

## The export to the public repository (#1970)

The public repository (#1782) gets one commit per release, built from the
release tag's tree. It runs from the factory's own checkout: it reads the
fence's list, `ci/test/fixtures/taboo/patterns.json`, which the export leaves
out. Its first part is the dry run, which writes only inside a
temporary folder and pushes nowhere:

    node move/publish.mjs --dry-run --tag v<x.y.z> [--repo <checkout>] [--exclude <file>]

1. **The tag's tree, never the working tree**: `git ls-tree` and
   `git cat-file` at `refs/tags/<tag>`, so an uncommitted change is never
   published. An `rt-v<x.y.z>` tag, the system nested in a product's
   `rational-trains/`, is exported at the root (`rootLayout`).
2. **The system's paths, by the tag's own layout** (`exportPaths` in
   `move/paths.mjs`): at the root, its own inventory, every top-level entry of
   the system's repository with its reason (the runtime folders,
   `package.json`, `VERSION`, `LICENSE`, `.claude-plugin/` and the rest, the
   grill of 2026-12-03); nested, the boundary's lists (`boundaryPaths`). An
   entry neither names is left out as "not a system path", never published by
   default.
3. **The exclude list**, `move/publish-exclude.json`: each entry a path, a
   folder (with or without its slash) or a glob (`*` and `?` within a folder,
   `**` across folders, dot names included) with its `why`. An entry with no
   reason is refused, naming it. The scrub (#1972) and the public pages
   (#1987) add theirs; the close-out of 0.8.0 (#2059) leaves out the archive
   of a release from before the scrub with every file that reads it, and the
   tests that assert the factory's own `README.md` or `docs/README.md`, which
   the overlay replaces. Its `binary` list names, the same way, each
   published file with a NUL byte that a person has read (the plugin UI's
   screenshots). The list and the taboo patterns are read from the
   checkout that runs the dry run, so today's fence holds for an older tag too;
   gitleaks reads the tree's own settings, whose allowlists name its own
   made-up tokens.
4. **The overlay**, `public/`: each file there replaces the path it names (the
   public `README.md`, the docs index, the roadmap), listed
   `published (overlay)`; the file it replaces is listed as left out, and
   `public/` itself is never in the tree. An overlay wins over the exclude
   list.
5. **What the exported tree must be**, each finding by its file and line, and
   no flag skips one:
   - it holds every file an install reads (`INSTALL_FILES` in `move/paths.mjs`);
   - every relative import outside the tests resolves from the importer's
     place in the exported tree (a file left out, or a nested system's import
     of its product, is a finding);
   - gitleaks finds nothing by the tree's own `.gitleaks.toml` (gitleaks'
     defaults where it has none, no `.gitleaksignore` read), each allowlist
     with its reason (`scanFolder` in `ci/static/gitleaks.mjs`);
   - no published line matches a taboo pattern
     (`ci/test/fixtures/taboo/patterns.json` with its exceptions; the copy's
     taboo debt is not read);
   - no published file has a NUL byte, which the taboo scan cannot read,
     unless the `binary` list names it (#2059).
6. **The output**: a `published`, `published (overlay)` or `left out` line
   per path of the tag, each left out with its reason, then each `!!` finding
   and the verdict. Exit 0 green; 1 red (a finding, an install file missing,
   an exclude entry with no reason); 2 usage (no `--dry-run`, not a release
   tag, no such tag).

The first run, on `v0.7.47` (2026-12-03): 1736 paths published, 6 left out,
no gitleaks finding, every install file there, and 3869 taboo lines, the
tests' fixtures and the pages that name the first product, which the scrub
(#1972) clears before the first publish.

### The publish: one commit and its tag per release (#1971)

    node move/publish.mjs --tag v<x.y.z> --author <ID+login@users.noreply.github.com> [--target <url|path>] [--repo <checkout>] [--exclude <file>]

1. **The dry run first, on the same tag**: its report is printed, and a red
   one publishes nothing (exit 1).
2. **The target** is the public source, `PUBLIC_SOURCE` in
   `lib/system-root.mjs` (#1969), by its GitHub URL; `--target` names it
   another way (`https://`, `ssh://` or `git@github.com:`), or a local bare
   repository, which is how the tests run it. Any other target is refused
   before anything is read.
3. **The commit**: its tree is exactly the dry run's published list, each
   path the tag's own blob and mode, written in a scratch repository that
   reads the source's objects in place (nothing is written into the
   checkout). Its parent is the target's `main` (none on an empty
   repository), its author and committer the `--author` address, which must
   be a GitHub noreply address (its login the name; never guessed, never a
   setting), its message `Rational Trains <x.y.z>` with the trailer
   `Rational-Trains-Release: <x.y.z>`. The annotated tag `v<x.y.z>` (an
   `rt-v` tag publishes as `v` too) is made on it by the same identity.
4. **Before it leaves**, the release's artifact is built from that commit
   (`buildArtifact` in `train/release-artifact.mjs`), so a tag whose
   `VERSION` or marketplace no artifact can be built from is never pushed.
   Then `main` and the tag are pushed together (`--atomic`), with a lease on
   the `main` it read (`--force-with-lease=refs/heads/main:<the commit read>`,
   empty on an empty repository). That commit is the new one's parent, so
   the push is a fast-forward of exactly it or nothing, never a force, and a
   `main` that moved since it was read, even back to an older release,
   refuses both.
5. **The artifact**: once the release service reads the target's tag at the
   same commit, as an install checks, `publishArtifact` builds the copy and
   the plugin from the public commit and makes the release in the public
   source (`--repo` named in its notes), never from the factory's tag, whose
   tree and commit differ.
6. **Refused, each naming what it found, the target unchanged** (exit 2): a
   commit on the target's `main` without the trailer (the repository is
   created empty: a README or a licence GitHub adds is such a commit); the
   tag already there on another tree; a release on `main` not older than
   this one; a target that is not the public source.
7. **Again, the same version**: the tag on the export's tree is left as it
   is, and only the release is checked. A release whose artifact failed
   after the push (exit 1, saying so) is published by the same command run
   again; with both there it says `nothing to do` and changes nothing.
8. **The journal** (#2607): on the public source, either way, it runs
   `quality/published.mjs --post`, which records every public release the
   factory's journal lacks
   ([a publication is production](quality-metrics.md#a-publication-is-production-2607)).
   Its failure is one `!!` line, never the publish's.

The first publish was the owner's, by hand, once the scrub had made the dry
run green: no tool run creates the public repository.

### The release runs the publish (#2344)

On 2026-12-10 the public source held only `v0.8.1` while the factory had
released 0.8.2 and 0.8.3: the publish was a step nobody ran, and an update that
crossed 0.8.0 pinned two copies and their plugin to a `v0.8.3` the public source
did not hold. So the publish is now a step of every factory release, and no
copy is pinned to a release its source lacks.

1. **Where it runs**: the release queue's post-merge path into `main`
   (`publishReleases` in `train/queue-artifacts.mjs`), after the factory's tag
   and its artifact are published and verified, only where the repository is
   the factory (`FACTORY_REPO`). In order: `move/publish.mjs --dry-run --tag
   v<x.y.z>`, `move/publish.mjs --tag v<x.y.z> --author <address>`, then
   `train/release-artifact.mjs --verify --tag v<x.y.z> --repo <PUBLIC_SOURCE>`.
   A factory release the public source lacks between its newest and this
   one (read from the factory's remote, `git ls-remote`, its tag fetched
   before its dry run) goes first, oldest first, with the same three steps: the publish
   keeps one commit per release in their order (point 6 above), so a later
   release published over a missing one would leave that one unpublishable.
2. **The author**: the noreply address of the account the release runs as,
   read from the forge at the step (`gh api user`:
   `<id>+<login>@users.noreply.github.com`, `releaseAccount` in
   `lib/code-host/github/releases.mjs`), and its login checked against
   `RT_OWNERS`. Never guessed, never a setting, never a secret: an account
   outside `RT_OWNERS`, or `RT_OWNERS` unset, publishes nothing.
3. **A step that stops never stops the release**: a red dry run, a refused
   account, a publish or a verify that fails leaves the factory's tag, artifact
   and merge as they stand. The queue says why in one `!!` line with the
   commands for each release still to publish, in their order, and, on a
   train's release, adds them to the train's manual tail (`manual-step.mjs
   --add`). The same commands run again are the retry: a tag already
   published is left as it is and only its release is checked (point 7
   above).
4. **The manual fallback** is those three commands, run by an owner from the
   factory's checkout, the dry run first.
5. **Which releases go public** is #2134's question, the owner's; until it is
   decided, every release is published.

**No copy is pinned to a release its source lacks.** The source an update
reads is the one the copy will name after it (#1969's moves: an update across
0.8.0 and 0.8.3 ends on the public source). One rule, `eligibleTarget` in
`train/copy-offer.mjs`, gives the notice, the upgrade screen's hop
(`update-changes.mjs --hop`) and `update.mjs` the same target: a release
whose tag and whole artifact that source holds.

- `update.mjs --to` a release it lacks is refused before any trial or pull
  request (exit 2), naming the source, the newest release it holds and the
  publish's commands; without `--to`, the update takes the newest release it
  holds and names each newer one not published yet.
- `lib/plugin-refresh.mjs` reads the pinned tag in the marketplace's
  repository (`git ls-remote`, as `marketplace add` fetches it) before it
  removes the marketplace, and leaves it as it is where the tag is missing,
  saying so; a read that does not answer goes on, and the add's own failure
  puts the marketplace back.
- The deployment check (`train/deployment.mjs`, items from
  `train/source-release.mjs`) says whether the copy's record names a release
  its source holds with its artifact, and whether each account the check's
  own settings name (`RT_CLAUDE_ACCOUNTS` at its `--root`) registers the
  marketplace at a tag its repository holds. The update's trial and the
  activation run that check, so a copy laid at a release its source lacks is
  newly red there and stops them. The marketplace's item only warns (⚠): an
  account's registration is no product file the trial could put right, and
  the plugin refresh after the merge moves it. A read the forge does not
  answer is ➖, never ❌.

### The read before the first publish (#1989)

The scans catch a secret and a listed word; they do not catch a name of the
first product they do not list, a figure in prose, a host, a person, a claim
the code does not back or a sentence a stranger cannot follow. So, before the
first publish, Codex reads everything a stranger sees, never the session that
wrote it:

    node move/publish-review.mjs --tag v<x.y.z> [--at <rev>] [--dry-run] [--part <n>] [--repo <checkout>] [--exclude <file>] [--out <dir>] [--model <m>] [--timeout <seconds>]

1. **What it reads**: the dry run's published files (#1970: the tag's tree,
   the exclude list, the overlay), and of them the user-facing ones: the
   front page, `ROADMAP.md`, `LICENSE` and `NOTICE` where there is one, every
   page under `docs/`, `.github/SECURITY.md`, each `skills/*/SKILL.md` and the
   plugin's two manifests, and (#2059) `CHANGELOG.md` and `changelog.d/`,
   `AGENTS.md` and `instructions/`, every file under `prompts/` and
   `market/prompts/`, and the Markdown of `.github/ISSUE_TEMPLATE/` and
   `train/setup/templates/`. `--at` reads a commit before its tag exists (the
   train's head), tagged in a scratch repository alone, never in the
   checkout.
2. **The briefs**: the files in order, packed into briefs of at most
   `BRIEF_BYTES` (350,000) bytes of text, a larger page alone, each opening
   with `prompts/publish-review.txt`, which gives the fence's own list (the
   taboo patterns where the checkout has them; the export leaves them out,
   so a public checkout reads with none listed) and asks for four kinds of finding, each by its file, line
   and quote: a **leak** (the first product's names, ids or hosts, a cost or
   a figure, personal data), a **claim** the exported code does not back,
   **wording** a stranger cannot follow, and a broken **promise** of the
   licence or the roadmap.
3. **The read**: the exported tree is written to `<out>/tree`, and each brief
   (or `--part <n>` alone) goes to Codex there, read-only, through
   `cloud-reviewer/codex-run.mjs`, which writes its `review_runs` row at the
   tag's commit. Each brief's text and answer stay in `<out>/brief-<n>/`.
4. **`--dry-run`** lists each file it would send, with its size and brief,
   each brief's size and the export's taboo count, and sends nothing.
5. **Every finding is verified against the tree** before it counts; only a
   verified one is fixed, in the file the exported text comes from (a
   `public/` overlay or the page itself). Exit 0 every brief answered (or
   listed); 1 a brief failed; 2 usage.
