# The grill: a plan read against the code, every finding verified first (#328)

> **Status:** built · **Issue:** #328

The grill is an independent, read-only read of a plan against the code it
will change. It runs before the plan is built. Until #328 it existed only as
`train-groom`'s step 9 for a whole train (#243). Every other subject was
grilled with a brief and a prompt built by hand. That happened again and
again, and each run changed the plan it read. The
[`train-grill` skill](../../skills/train-grill/SKILL.md) makes it one
procedure for every subject, and `train-groom`'s step 9 calls it for a train.

## Subjects

| `--grill` | the subject | its brief, beside `subject.md` or `train.md` | its prompt |
|---|---|---|---|
| `<N>` | a train's plan | `train.md`, `car-<N>.md` for each car, `ahead-<N>.md` for each train formed ahead of it (a lower version) | `prompts/grill/plan.txt` |
| `car:<N>` | one car | `train.md` (the formed train whose plan lists it), `car-<M>.md` for each car of a formed train that meets it in a file | `prompts/grill/subject.txt` |
| `discussion:<N>` | a Discussion | `epic-<N>.md` for each open `epic` issue, `train-<N>.md` for each formed train | `prompts/grill/subject.txt` |
| `issue:<N>` | any other issue | none beyond it | `prompts/grill/subject.txt` |
| `plan:<file>` | a plan file | none beyond it | `prompts/grill/subject.txt` |

Every subject also gets `decision-<N>.md` for each `Discussion #N` its text
cites. "Formed" is `draft`, `ready` or `running`, as `plan-lint.mjs` reads it.
A car's files are its plan row's touches, met by the queue's `touchesMeet`.
Before the car rides in a train, they are the backticked paths of its own
`## Touches` section. Both prompts ask the grill's questions, plus the owner's
(2026-11-03, after TypeSpec): **is there an existing tool or library that
already does this?** Such a finding carries `[existing tool]` in its title, and
names the tool, what it covers and what adopting it would cost.

## The run folder

`node train/grill-brief.mjs --grill <subject> --out <folder> --cwd <worktree> [--model <m>]`
rewrites `<folder>/brief/` whole and writes `<folder>/prompt.txt`, the prompt
with the brief's path as its last line. It then prints one command, which
writes `<folder>/answer.md`. With `--verify` it writes `<folder>/verify.txt`
(`prompts/grill/verify.txt`, the brief's path and the answer's) and prints the
command that writes `<folder>/verified.md`.

**The runner is never the calling session** (`runnerOf`):
- with `codex login status` at exit 0, `cloud-reviewer/codex-run.mjs --grill <subject>`,
  read-only in the worktree;
- otherwise `claude -p` on `--model` at `--effort high`, with `--safe-mode`,
  `--restricted`, the reviewers' read-only tools, `--add-dir <folder>`,
  `--strict-mcp-config` and `--no-session-persistence`. That is a new session
  that keeps nothing and resumes nothing. Without `--model` it refuses.

The verification runs on the same runner, in a separate session. It answers
one JSON list. Each finding gets CONFIRMED, PARTLY or REJECTED, its own
severity, and for a P1 or P2 the edit:
- `on`: the issue it goes on;
- `anchor`: text that occurs once in that issue;
- `mode`: `after` or `replace`;
- `text`, and `change`, a few words for the summary.

## The contract, checked before anything is written (#2615)

Until #2615 what did not parse was written down as if it were nothing: an
empty list from the verification read `none`, `CONFIRMED.` with a full stop
read as unverified, and an unread verdict was posted as `NO VERDICT`. Now both
answers are checked before the first write, and one that does not hold is
refused whole (exit 1): no issue is edited and no comment is posted. The
refusal names each item and the values allowed for it.

- **The grill's answer** (`readGrill`): its verdict is `GO`,
  `GO WITH CHANGES` or `NO GO`, on the `## Verdict` line or under it, and its
  `## Findings` lists findings or says "None.". Otherwise the grill runs again.
  `grill-brief.mjs --verify` checks this too, before a verification is paid for.
- **The verification's answer** (`readVerification`): one row for each finding
  id of the grill, and none for any other id; `CONFIRMED`, `PARTLY` or
  `REJECTED`; `P1`, `P2` or `P3`, on a rejected finding too; and for a
  CONFIRMED or PARTLY P1 or P2 an edit with an anchor, a text and a known mode.
  The words are read in any case.

**The way back:** `grill-brief.mjs --verify` run again puts what the refused
`verified.md` broke into the new prompt, so the session that answers next
corrects it. A `verified.md` older than `answer.md` belongs to an earlier
grill and is left out.

## Edits and the comment

`node train/grill.mjs --apply <folder> --grill <subject> --runner "<who>"` reads
`answer.md` for the verdict word and `verified.md` for the findings.
- **Only a CONFIRMED or PARTLY finding at P1 or P2 changes anything.** Its text is applied, marked `<!-- the grill of <date>, verified -->`.
- **The marker never lands in a value the tools read, nor in a table** (#507).
  It goes at the end of the line where the edit's text ends, a comment the
  head-line readers drop, so `**Developer effort:** high` still reads `high`.
  When that line is a table row, it goes on its own line under the table.
- **A table keeps its rows together.** A row added after a row goes on the
  next line. Any other text added after a row goes after the table.
- **An anchor that is missing, or found more than once, refuses that edit**,
  and the summary says so. A text that already holds the edit, from any
  day's grill, is left as it is, so a second `--apply` adds nothing, on a
  later day too. **An edit whose text is empty or missing is refused too**
  ("its text is empty", #429), the issue's text left as it was: until then
  it was reported applied, or written as a bare marker.
- A REJECTED finding or a P3 changes nothing, and gets its own row.
- **An edit goes only on the subject**, or for a train or a car on a car
  whose `car-<N>.md` is in the brief. A plan file's edits always go into the
  file. An `on` that names any other issue is refused by name: the
  verifier's JSON is a model's output, read over text nobody checked.
- **A confirmed P1 or P2 that was not applied is named in the verdict line**
  (#2615), whatever the reason: its anchor missing or found twice, its target
  outside the brief or unreadable. Its table cell gives the reason.

The edits go where the text lives:
- an issue's body, through `gh issue edit`;
- a Discussion's body, through `updateDiscussion`;
- a plan file, in place.

The comment is the one #243 defined: `### 🔥 Grill of the plan, <date>`, then
`**Verdict:** <word>: N verified P1/P2 applied, M rejected (<who>).` (with
`K not applied (G2, G5), ` before the rejected when there are any), then a
table of finding, verdict and change. A finding of an existing tool shows as
`🧰 existing tool:`.
- An issue's comment (a train's, a car's) is keyed by its dated first line.
  A second `--apply` the same day edits that day's comment and reports the
  same counts. A later grill posts a new comment, and an older grill stays.
  `grillOf` reads the newest, which is what `plan-lint.mjs` shows as
  "grilled <date>: <verdict>". `grillResult` reads the comment back, one
  posted before #2615 too: the make-up is ❌ on `NO GO`, on a verdict that is
  none of the three words, and on a confirmed P1 or P2 its table says was not
  applied.
- A Discussion gets a new comment through `addDiscussionComment`.
- A plan file's is printed.

## The journal row

Each Codex run writes one `review_runs` row through #292's wrapper, with
`source` `grill`, so the views count it as `codex grill` in the planning
scope. A verification on Codex is a run of its own, so it writes a second row.
No column is added:
- **a train's grill** keeps its number in `train_issue`, its `gate` NULL when
  it answered, as before;
- **any other subject** leaves `train_issue` NULL, so no car or Discussion is
  read as a train, and names itself in `gate`: `on car #328`, or
  `FAIL (empty answer) on discussion #323` when it failed. The views read
  `gate` only for a leading `FAIL (`.

A grill run by `claude -p` writes no row: the subscription pays for it, and no
wrapper records it yet.
