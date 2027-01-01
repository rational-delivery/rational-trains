# Cloud reviewer: Sonnet on every car, Claude on the train, the others where the product's lines name them

> **Status:** built · **Issue:** #463

**Status:** ACTIVE from v0.1.180 (epic #463: #464 gate, #465 job, #466 `/ship`
skill, #467 train close-out, #468 tests in Cloud Build); Sonnet replaced
Codex as the per-car reviewer in v0.1.183 (#479). Decisions are the owner's, of
2026-10-05. **DeepSeek V4 Pro reviews round 1 beside them, on trial, from
0.5.13** ([#847](#deepseek-v4-pro-a-third-voice-on-trial-847)), and **from
0.5.18 with tools on every call**
([#1049](#deepseek-with-tools-on-every-call-the-toolless-runner-retired-1049)):
the toolless runner and its Cloud Run Job (#891) are retired. **From 0.7.37
Codex reviews every car's round 1 again**, beside Sonnet, on the ChatGPT plan
alone and never gating: #479's money reason is gone
([#1567](#codex-per-car-in-round-1-on-the-chatgpt-plan-1567)).

## What it is

Every autopilot car gets **Sonnet's review** of its PR, and in its first round
**the other reviewers `RT_CAR_REVIEWERS` names** (the system's default is
`sonnet` alone), with the same review task and the same quote gate (the owner, 2026-10-05,
#479: "a local run with sonnet 5.5 with high effort + check the free gemini
response ... Codex still check the arrived train in the end"):
- **Sonnet 5.6 at high effort**, locally, on the Claude subscription
  (`rational-trains/cloud-reviewer/claude-pr.mjs`). Its triaged verdict gates the merge.
- **Gemini on Vertex AI, through Antigravity (`agy`) on this machine**
  (`gemini-agy.mjs`, #2096), read-only in a mount namespace of its own (#2095),
  on the Google for Startups credits, where the car's list names it. Its model
  is `RT_AGY_MODEL`, Gemini 4 Neon by default
  ([below](#gemini-through-antigravity-on-this-machine-2096)). Until #2096 it
  was a **Cloud Run Job** running Gemini CLI (`cloud-run.mjs`), on the job's
  `REVIEW_MODEL`: **Gemini 3.1 Pro**, again since 2026-10-15, after Gemini 4
  Argon's trial on trains #970 and #988 ended on what a car cost
  ([below](#the-model-comes-from-the-job-gemini-31-pro-after-the-argon-trial-974)). It does not gate (#475), and
  it reviews **round 1 only**: rounds 2 and 3 are Sonnet's alone
  ([#774](#gemini-in-round-1-only-774)).
- **Gemini in one request, toolless, in that review's shadow** (#1023): the
  same model handed the changed files in ONE Vertex request, no tools and no
  CLI, run on this machine by choice (`gemini-direct.mjs`), never gating:
  [below](#gemini-in-one-request-the-toolless-harness-in-the-clis-shadow-1023).
- **DeepSeek V4 Pro, a third voice on trial** (#847), **with tools**: Sonnet's
  harness against DeepSeek's Anthropic-format endpoint, on the local key
  (`claude-pr.mjs --reviewer deepseek`, #1020). Round 1 only, in the
  background, and it never gates:
  [below](#deepseek-with-tools-on-every-call-the-toolless-runner-retired-1049).

The session running the train orchestrates both and verifies every finding.
The `train-review` skill (formerly `cloud-gemini-run`, #1040) starts them once the car's PR is open, triages
what they found and posts the **car report** on the PR: the cloud test run,
then the reviews side by side with what was verified real, time and cost.
**Codex reviews the whole train once at its close-out** (#467), before any
migration, with the OpenAI Platform key: on `gpt-6.1-sol` from 0.5.15 (#896),
on `gpt-6-sol` until then ([its model](#codexs-model-896)). Per car it reviews
round 1 where `RT_CAR_REVIEWERS` names it (`codex-pr.mjs`, #1567, below).
gstack's own per-car Codex is off (`codex_reviews: disabled`).

On #478 the three found different things: Codex 2 real, Gemini 3 real, Sonnet
1 real, none false.

### Codex per car in round 1, on the ChatGPT plan (#1567)

**The reversal.** #479 (2026-10-05) took Codex off the cars for money alone:
on the OpenAI Platform key every car paid, more with every round. Since
2026-11-04 Codex runs on the ChatGPT plan (#289), which has room to spare
(the owner, 2026-11-22). Meanwhile the car review
lost its reach: DeepSeek and Kimi reviewed nothing after 2026-11-12 (no
balance, over quota), Sonnet's share of changed files read fell from 0.66–0.77
to 0.41–0.60 a train, and the car review's share of all real P1/P2 fell from
0.35 to 0.21, the close-out finding the rest. At the close-out Codex opens
87–89% of the changed files of cars up to 400 code lines; a pilot on 8 merged
car heads read 90% of their changed files, in a few minutes a car, nothing in
cash.

**The rule.**
- `RT_CAR_REVIEWERS=sonnet,codex` on this repository's product line; DeepSeek
  and Kimi come back with one line when their keys are topped up. The 0.7.37
  update takes out a local `RT_CAR_REVIEWERS=sonnet,codex` (the hand-set line
  of #1546) only where the product file sets the same; any other local value
  stays.
- **Round 1 only**: rounds 2 and 3 are Sonnet's alone (`ROUND_ONE_ONLY` in
  `cloud-reviewer/lib/ladder.mjs`). Repeat rounds were what made per-car Codex
  expensive in October.
- **Sonnet alone gates**: `GATING` is `['sonnet']`, so a round takes its place
  by Sonnet's review only, and the read gate (#1136, #1544) is Sonnet's, live
  and saved. Codex's files-read share is shown beside it, report-only.
  Codex's verified real P1 and P2 are fixed before the merge, as any reviewer's.
- **The plan alone**: `codex-pr.mjs` starts Codex only on a confirmed ChatGPT
  login; an API-key, unknown or unreadable login spawns no review and writes a
  result whose gate is `FAIL (Codex: not run: no ChatGPT login; …)`. A plan
  limit is never retried on the Platform key per car (`perCar` in the runner's
  context): its gate is `FAIL (Codex: plan limit reached, not run; …)`. The
  close-out keeps its fallback.
- **Never held**: Codex runs in the background beside Sonnet, with a start
  marker the report reads ("running (not blocking)", "not started", "started,
  no result collected"). A run that fails, times out or did not start is its
  column's word, and the car goes on Sonnet's round.

**The experiment, written before the data** (the car's issue holds it in
full). Compared with the RT cars since 2026-11-12 (Sonnet alone in practice),
per train: the car review's share of real P1/P2 (baseline 0.21) and its real
P1/P2 per car (0.30); the close-out's real P1/P2 per car (1.15) and fix cars
after arrival; Codex's unique real P1/P2, precision and files read; read-gate
holds; the plan's weekly share; GO → merged minutes per car. After two full
trains: **keep** if the car review's share rises to 0.30 or more, the
close-out's per car falls, Codex finds unique real P1/P2 on at least 1 car in
10, and the plan stays under 50% with no per-car run on the key; **drop**
(back to `sonnet`, one line) if its unique real P1/P2 are under 1 in 20 cars,
or GO → merged grows over 20% with no change in the close-out's yield; in
between, the owner decides with the numbers.

### The reviewers, written once (#1246)

**Every reviewer is one entry in `rational-trains/lib/reviewers.mjs`**: its key
(the journal's `reviewer`, its cache folder, a car's **Reviewers:** line), its
name, its findings' letter, its column's heading, who pays, its harness, how
it reads, whether it gates, whether it reviews round 1 only, whether a report
asks for it again, whether a car starts it by default, and its series in the
scorecard. Every list the tools read is derived from it: the journal's
`REVIEWER_KEYS`, `BILLING` and `HARNESS` (`quality/reviews.mjs`), the car
settings' allowlist and `DEFAULT_REVIEWERS` (`train/settings.mjs`), the car
report's columns, `LATE_KEYS`, `NEVER_AGAIN` and `DUE_IN_ROUND_ONE`, the ride's
order, the name, letter and cost maps of the summary, the history, the train
report and the known-issue filer, and the railgun's sums. Before, the list
lived in about 14 places that agreed only because each was edited by hand; a
seventh reviewer is now one entry.

**Two copies stay, on purpose**: `ROUND_ONE_ONLY` and `GATING` in
`lib/ladder.mjs`, and `BILLING` in `lib/deepseek.mjs`. `review.mjs` loads both
files inside the Gemini job's image, which holds `rational-trains/cloud-reviewer/`
alone, so they cannot import from `rational-trains/lib/`.
`one-definition-1246.test.mjs` holds them to the registry, and fails on any
new line that lists three reviewer keys outside it.

### Each reviewer's focus: general alone for now (#1576)

**Every entry of `lib/reviewers.mjs` carries a `focus`**, the lens its review
reads with, from `RT_REVIEW_FOCUS` (`settings.defaults.conf`: `general`). The
one allowed value is `general` (`REVIEW_FOCUSES` in `lib/settings.mjs`), and
any other is refused with the allowed values named. The prompt is chosen by
it: `FOCUS_TASKS` in `cloud-reviewer/lib/prompt.mjs` maps `general` to
`prompts/review/task.txt`, today's task word for word, so the method's version
stays 1 and only its fingerprint was pinned again (`lib/methodology.mjs`).

**The focus travels with the review**: the car report's table has a `focus`
row, its data block carries `focus` for every reviewer that ran (none for one
that did not) and for each finding, and so does each round saved in
`rounds-<pr>.json` and each saved finding. A run whose result names its own
`focus` keeps it; a round or finding saved before #1576 reads `general`, which
every review was. So a later focus can be measured against `general`.

**Adding a focus later** is a task file under `prompts/review/`, its entry in
`FOCUS_TASKS` and its value in `REVIEW_FOCUSES`: never a change to the ladder
(`cloud-reviewer/lib/ladder.mjs`). Which ones (security, conciseness, the
`bugs` and `correctness` of afactory, Discussion #1568) is decided later.

### Why review at all, and at what size

Pre-landing review earns its keep here. In an earlier run it found critical
defects across two branches that reading had missed, including a form that
wrote `0.00` because `Number('') === 0` is finite. So
the rule is not "review less". It is "review at the right size, and do not
waste wall-clock time on the shape of the run".

**Dispatch every specialist in ONE message, then analyse.** They are
independent and run concurrently; sent one at a time they serialise, and a
six-specialist pass that should take ten minutes takes an hour. Read all the
reports, deduplicate by fingerprint, and only then start fixing: a finding
from one specialist often explains or cancels another's.

**Size the pass to the risk, not to the line count.** gstack's own thresholds
are mechanical (specialists at 50+ lines, red team at 200+), which gave a
362-line dialog the same machinery as a rewrite of the return model. The
table of passes by what a diff touches (money and schema, logic, UI, docs) is
in `instructions/reviews.md`, and every pass includes Sonnet, and Gemini where the
product's line names it (`RT_CAR_REVIEWERS`).

### P1 and P2 only (#529)

Every model is asked for **[P1] and [P2] findings only** (the owner, 2026-10-06:
"пора заканчивать, если серьезного ничего нет - пора останавливаться, иначе
можно бесконечно шлифовать"). Anything smaller that fails silently goes on one line under
the prompt's **"Known issues"** side section (the rest is left out, #1159), with no severity tag and no quote.
The gate reads that section like the other two, so a report of only known
issues passes. The car does not fix them. Those that fail silently (#1159)
go into ONE known-issues issue (P3), never into another review round or another car, and a train stops once
no P1 or P2 is open. Train #520 is why: it existed only to work through the
minor tails of #343's rounds, and it produced four more of them.

### What P1 means here (#712)

The same prompt then says what a **[P1]** is, in one step every model reads
on every car (#504's retrospective, item 6). At #504's close-out Codex called
5 findings P1 over the 12 cars and **none survived verification**: two were
within the documented replay policy, three were P2 (an admin-only log, an
admin page, the diagnostics), and one more "P1" over the two fix PRs was a P2
too. Severity was the miss, not the finding. So the step says:

- **P1:** a reader's money or data wrong, or shown to another person; a page
  or an action a reader uses broken; or a security hole.
- **[P2] at most:** an admin-only page or log, the diagnostics, and the
  internal tooling under `rational-trains/` and `tools/`, unless the defect puts wrong
  code or data into production or leaks a secret.
- **Not a defect:** what a documented rule allows. The one named is a
  policy the product's own analytics page documents. A disagreement goes
  under "Disputed design".

It is kept to a few lines on purpose: it rides in every prompt. It moves a
severity, it hides no defect: a real P2 still blocks a car in every round
before its last, and what a documented rule allows was never one. `release-pr-checks.test.mjs`
holds the step, its length and the replay policy it cites against
`analytics.md`.

### The ladder: two rounds by default, three by the car's line (#600, #1776)

Each [round](../glossary.md#round) is reviewed in round 1 by Sonnet, and
Gemini where the product's line names it (`RT_CAR_REVIEWERS`), and by Sonnet
alone after it (#774).
The owner, 2026-10-08: a car could be sent through the reviewers again and again,
each round finding something new. The rules disagreed. CLAUDE.md said a second
round needs a real P0/P1, but the skill the cars follow said "`stale: true`:
review again", and every fix push makes a review stale. #488 (PR #549) is the
case: round 1 kept four real P2s and no P1, they were fixed, round 2 ran
anyway (one more real P2, two false), and nothing would have stopped a round 3.
Rounds were also most of what per-car Codex cost in October. What those rounds taught still holds: on the #417 train the first fix
of a Codex finding introduced a double count, and only the next round caught
it. So a fix is reviewed once more, and the ladder says when that stops.
Since #600 the three documents carry one table, and
`rational-trains/cloud-reviewer/test/ladder.test.mjs` fails when one of them, or this
page, drifts from `lib/ladder.mjs`:

| round | who reviews | when it runs | what blocks the merge | everything else |
|---|---|---|---|---|
| **1** | Sonnet, and whoever `RT_CAR_REVIEWERS` adds (Codex and Gemini among them) | always | verified real **P1 and P2**: fix them | P3 and "Known issues" lines: verify against the code, then into the train's ONE known-issues issue if they fail silently (#1159) |
| **2, the last by default** | Sonnet alone | only after round 1's fixes | verified real **new P1**: fix it; a car with `**Review rounds:** 3` fixes a new P2 too, a two-round car one that is its own regression or in its subject, at its head with no new round (#2164). None found: **green light** | another P2 of a two-round car: verify, then append to the known-issues issue; P3 as round 1 |
| **3**, only with `**Review rounds:** 3` | Sonnet alone | only if round 2 found and fixed a P1 or P2, and the car's issue says `**Review rounds:** 3` with its reason (#1776) | verified real **P1**, and a **P2 that is the car's own regression or in its subject**, fixed at its head with no new round (#2164) | **another P2: verify, then append to the known-issues issue; P3 as round 1** |
| 4 | — | **never** | — | — |

- "New" means not reported in an earlier round: something missed earlier, or a regression the fixes caused.
- A stale review is not a reason for a round on its own. Only the ladder starts a round.
- Gemini (#774) and Codex (#1567) review round 1 only. Rounds 2 and 3 start neither, and the car report reads "not run (round 1 only)" there: never a missing review, and never a reason to run a model again.
- Two rounds by default (#1776). A car takes a third only with a `**Review rounds:** 3` line on its issue and the reason under it, as money code may; without it the review tools refuse round 3.

What enforces it:
- `car-report.mjs` reads the car's last round from its issue (`lastRoundOf`,
  `rational-trains/train/settings.mjs`: `**Review rounds:** 3`, else 2, #1776;
  a read that fails is 2) and shows the round as `n / 2` or `n / 3`, in the
  heading and in the earlier-rounds table. Recording the last round prints the
  rule and puts it at the top of the report. A round past it is refused, with the rule and the cached results
  to move aside if the review ran by mistake. A round that `saveEarlierRounds`
  keeps (a review of an earlier commit whose fix was pushed before any report,
  #621) counts toward the car's rounds, so nothing has to be recorded by hand before a
  fix is pushed.
- **The ladder is read before a reviewer starts, too** (#860). Until then a
  round-4 review ran and was paid for, and only its record was refused.
  `withPrCheckout` (claude-pr.mjs for Sonnet and DeepSeek, codex-pr.mjs,
  gemini-direct.mjs) and `cloud-run.mjs start` read `rounds-<N>.json` and
  refuse a commit that would be a round past the car's last, before anything runs.
  `known-issue.mjs` files a P2 only from the car's last round, and only one
  the verifier called `other` (#2164). A
  review of a commit that already has its round is that round again, and runs.
- **A last round's own P2 is fixed by the car** (#2164). The verifier gives a
  real P2 its kind with the evidence, read from the car's issue and its whole
  diff against the base, past 80,000 characters the diff of the files the
  asked P2s name (`prompts/verify/p2-kind.txt`): `regression`, `in-subject`
  or `other`, never `other` from a diff cut, not whole or not read, nor from
  an issue or its comments not read (#2358), kept
  on the finding as `p2Kind` beside its verifier, through the verdict store,
  the saved rounds and the journal's copy of them. `reviewsHold` holds the
  release on a last round's `regression` or `in-subject` P2 as on a last
  round's P1, until a fix verified at the head (#1575), and on one with no
  kind until `verify-findings.mjs` (`kindsToGive`) has a session give it one;
  an `other` P2 holds nothing.
- **A known issue in the system's own files goes to the system** (#122): with
  `RT_SYSTEM_REPO` set, `known-issue.mjs` appends an item whose place and
  title name only the system's files to the system repository's one open list,
  "Known issues reported from <owner/name>", its references in full; the
  train's one list stays in the product, a record
  ([the boundary](rational-trains-boundary.md#an-item-found-in-a-product-is-filed-by-its-side-122)).
- **A checkout with a symbolic link out of it is refused** (#1144). A reviewer
  with a Read tool follows a link, so a PR that commits one to a local secret
  (`~/.deepseek/auth.json`, `supabase/supabase-token.env`) next to a prompt
  injection could have that file sent to the model's provider.
  `withPrCheckout` checks every tracked file of the fresh checkout
  (`linksOutOfCheckout`) and, when a link resolves outside it (by an absolute
  path, a climb, or dangling), throws naming each `link -> target` before the
  reviewer starts; a link inside the checkout is allowed. `runTrain`, the
  close-out's train-wide checkout (`codex-train.mjs`, `deepseek-train.mjs`),
  and `review.mjs`, the Gemini job's script (its gate reads `FAIL (symbolic
  links out of the checkout ...)`), refuse the same way. The quote gate
  (`lib/check-quotes.mjs`, `readInside`) reads a cited file only when it is a
  regular file whose real path is inside the checkout, as `collectFiles` in
  `lib/deepseek.mjs` does; anything else is "file unreadable", and a
  critical claim on it fails the gate. The first product's repository tracks no symbolic
  link, so its trains see no change.
  - **Where a link points is the system's answer, not a path string's**
    (#1587, C1). Node's JS `fs.realpathSync` resolves a link's text with
    `path.resolve` before following the links in it, so `a -> b/../../x` with
    `b -> ../..` (back to the checkout's root) collapsed `b/..` and read as
    inside, while the system follows `b` first and climbs out from where it
    lands. `linksOutOfCheckout` and `readInside` use
    `fs.realpathSync.native` (realpath(3)); a dangling link is judged by
    `osPath`, which resolves the longest part that exists the same way and
    then looks where the system would. A link whose place cannot be told (a
    loop, a `..` after a part that does not exist) counts as out.
  - **A tracked link inside the checkout is unreadable, never "not found"**
    (#1587, A1). The quote gate's `resolvePath` named only regular files and
    turned a tracked link (or a tracked folder) into "file not found", which
    a critical claim did not count against: a P1 citing such a link was
    dropped and the gate passed. It now returns the tracked path and
    `readInside` refuses it (`ESYMLINK`, `ENOTREG`), so a P1 or P0 on it fails
    the gate as uncheckable. git lists no folder and the first product tracks no link, so
    the first product's reviews read the same.
- **A Gemini start marker stops counting when the job's time is over**
  (#860). Only `cloud-run.mjs wait` writes its `ended`, so an execution
  cancelled by hand read as running for ever and kept the report refusing. A
  marker older than the job's 30 minutes and five more no longer counts, and
  a refusal that a running Gemini review causes names the marker file.
- **"Known issues" lines are verified too.** The quote gate does not read that
  side section, so a model could put a hallucinated item there. Each line is
  now a row of the car report (SK1, GK1…, a late Gemini review's R1GK1) that
  takes a verdict like a finding, without counting as kept, real or false in
  the statistics and without a row in the journal's `findings`. Sonnet and
  Codex results list them as `knownIssues`; Gemini's come from its side notes.
  Since #860 the side notes start at a "Known issues" heading of any level
  (Gemini writes `### Known issues`, and before, its lines never reached the
  report; the Cloud Run job has it after `deploy.sh gemini`). A fenced code
  block is skipped, so a heading quoted inside a finding is no section. A
  bullet that only says there are none ("None.") is no item, and a run that
  was no review (an exit, nothing read) lists none. A `|` in a line is escaped
  in the report's tables.
- `known-issue.mjs` files verified items into the train's ONE known-issues
  issue ("Known issues from train #N (P3)", created the first time, P3, on the
  board in Todo). It refuses anything whose verdict is not `real`, so a false
  item stays named in the car report and goes nowhere else. **Only a line that
  fails silently is filed** (#1159): a wrong figure, state or decision with no
  error, on an input that really occurs. The prompt asks for nothing else
  under "Known issues" since then, and the triage files nothing else: on
  2026-10-17, 278 lines across 13 lists held 3 worth fixing, and the lists were
  closed. Filing twice files
  once, and so does naming one item twice in one call (`--id SK1 --id R1SK1`,
  #860). The filed line keeps the verdict's whole note, up to 1,000
  characters, and says what a dropped or stray claim is. An earlier round's item is named `R<n>` + its id (`R1SK1`), for the
  verdict (`car-report.mjs --verdict R1SK1=real:...`) as for the filing: once
  the next round reuses `SK1`, that is the only way left to reach it.
- **An earlier round's findings are listed to judge** (#971). A finding is
  usually fixed in the next round and reported after the fix moved the head.
  Until #971 the report then listed only its "Known issues" lines, not its
  findings, so nobody could give them a verdict: car #963's reviews found four
  real defects (Gemini's P1 among them, found independently of Sonnet's P2),
  each fixed in the next round, and the board recorded `Findings real: 0`.
  The report now carries "Earlier rounds' findings", each by its `R<n>` id
  with its verdict, and `car-report.mjs` names on stderr each one still
  pending. A verdict given by an `R<n>` id goes into that round's saved copy
  and into the verdict store under the same id and that round's head, so it
  survives the next report and a rounds file rebuilt from the cached results,
  and the car's totals (and the board's Findings real) count it.

"Run that one model again, once", for a review that did not happen (an empty
answer, no files read, a timeout), is the same round, not a new one. The car
report counts a commit as a round only when a review on it happened: a PASS,
or a FAIL about what it found ("1 critical finding"). A commit whose every
review failed without reviewing shows "– (no review)" and uses up no round
(#600, Sonnet's round 1 on PR #624). Since #860 that review must be the gating
one, Sonnet's (Codex's on a car from before #479 counted until #1567, and
never since): a commit only Codex, Gemini or DeepSeek reviewed, Sonnet's run having failed, takes no place either, so a
Sonnet-only round 2 never follows a round Sonnet did not review. The report
then asks for Sonnet, and not again for a model whose review did happen; a
real P1 or P2 of that commit's Gemini review still keeps the car from Ready
for Deployment until Sonnet has reviewed its fix. A round 2 or 3 without a
Gemini review is not such a case: none was due, so the report names the model
to run again (Sonnet there) and never Gemini.

A reviewer's column heading names the effort its run recorded (`Sonnet 5.6
(xhigh)`), never a fixed "(high)" (#860). A bare id such as `G1` that names a
row of an older commit's review, which the report does not show, goes to the
row it does show for the same finding (a late review's `R1G1`, or the round's
`R1S1`), or is refused, saying why. Each reviewer's per-head copy of its
result (`<reviewer>-<N>-<head>.json`) is kept in the review cache whatever
`--out` the run had, where the report reads it, and a failed write of it is
a warning, never the end of the run. A change with nothing to open (deletions
only) reviewed from the diff alone is a review, whatever the quote gate's
"read no file" says. A Gemini run of round 1 that was no review, run again
once and landing after the head moved on, is that round's late review
(`R1G1`…), and the failed run's own findings and places leave the round, so
`R1G1` names the rerun's row alone (#1179). A verdict already given to one of
those findings follows the same finding (title and place) to the rerun's row,
unless that row has one of its own. An earlier round's `R<n>` is its place in the saved rounds, also
when the PR was pushed back to an older commit.

**`tokens_input` is the whole prompt for every reviewer** (#860, the start
audit's P1). Gemini's result keeps `input` as the uncached part, which its
pricing reads, and `review_runs` had recorded it so, while Sonnet's, Codex's
and DeepSeek's include their cached tokens. The journal's writer
(`quality/reviews.mjs` `inputTokens`, and `train-reviews.mjs`) now adds
Gemini's cached tokens in. Gemini rows written before 0.5.20 are not
backfilled: their whole input is `tokens_input + tokens_cached`.

### Gemini in round 1 only (#774)

Experiment E1 of the review Discovery (#773; the owner, 2026-10-10: "remove
Gemini's second round"). **Round 1 stays Sonnet's, and Gemini's where the
product's line names it. Rounds 2 and 3 are Sonnet's alone.** Sonnet already gates the merge, and nothing else in the
ladder moves: what blocks in each round, the known-issues issue, round 3's
P1-only rule.

Why, from the baseline in #773 (taken on 2026-10-10):

- **Gemini's rounds 2 and later:** 50 reviews, 16 real findings, at **more
  than twice round 1's cost per real finding**, and more with retries
  counted.
- **Every kept finding is verified against the code by the conductor**, and 7
  of the 23 kept in rounds 2 and later were false. The point of the
  experiment is that time, more than the credits.
- **Of their 15 unique real P1/P2, 12 were in the train tooling.** Codex,
  reviewing the whole train at the close-out, is strongest exactly there.

What holds it:
- **The skill's words and the report, not a refusal.** `gemini-agy.mjs`
  (`cloud-run.mjs` before #2096) refuses no round by its number: the
  `train-review` skill and `lane-exec.mjs` start it for round 1 only. A Gemini
  run in a later round stays possible by choice, and is then shown as any review (running while it is out, its gate and numbers once
  it lands).
- **The car report** (`car-report.mjs`): in a round 2 or 3 with no Gemini
  review, Gemini's column reads **"not run (round 1 only)"** for its gate and
  its files, with dashes for its counts, and one line under the table says
  why. It never reads "did not run", "stale: reviewed …" or "running (not
  blocking)", although Gemini's round-1 result and its start marker are still
  in the cache. The earlier-rounds table says the same for a round it did not
  review. The round is counted from the ladder: a second attempt at round 1,
  after a commit on which no review happened, is still round 1, and there a
  missing Gemini says why it is missing (#987): **"not started"** when no
  start marker names this commit, **"started, no result collected"** when one
  does and the run is no longer out ([below](#not-started-is-not-a-dash-987)).
- **Nothing waits for it.** Ready for Deployment follows Sonnet's round
  (`readyToDeploy`), as it did. A commit whose review failed asks for the
  model that ran, and never for Gemini in rounds 2 and 3.
- **No row for a review that did not happen:** the journal's `review_runs`
  gets one row per reviewer that ran in a round, so the views count no Gemini
  failure. The **car summary** on the car's issue adds the line "not run
  (round 1 only)" in Gemini's place for such a round (`summary.mjs`); the
  train's status comment and the train report sum what each reviewer did and
  show no row per round.
- A report or summary of a car from before the rule, made again, uses the same
  words for a round 2 Gemini missed then. Nothing posts those again by itself.

The rule's start date and version are in #773's E1 row, for comparing the
next trains with the baseline.

### Gemini through Antigravity, on this machine (#2096)

The job ran Gemini CLI, which is switched off on 2026-12-18. Since #2096 a
car's round-1 Gemini review runs Antigravity (`agy`) on the conductor's
machine, through #2095's runner (`lib/agy.mjs`: read-only, in a mount
namespace of its own, never unisolated). Nothing switches it on: whether
Gemini reviews, and on which cars, stays the owner's `RT_CAR_REVIEWERS` (or a
car's own `**Reviewers:**` line), and `RT_AGY_MODEL` chooses Neon or Hydrogen.

- **`gemini-agy.mjs --pr <N> [--focus "..."] [--detach]`**, on the shape of
  `gemini-direct.mjs`: the PR's fresh checkout (`withPrCheckout`), the ladder
  read before anything starts, the prompt every reviewer gets (`promptFor`
  with the product's facts), `runAgy` with `RT_AGY_MODEL` and `RT_AGY_EFFORT`
  within `RT_GEMINI_TIMEOUT_SECONDS`, then agy's answer through the quote gate
  with the files it opened. A run that opened none of the changed files
  reviewed nothing, as in `review.mjs`.
- **The job's files and records, under the reviewer key `gemini`**: the start
  marker `gemini-<N>.start.json` (`execution`, `head`, `startedAt`,
  `timeoutSeconds`, `pid`); the verdict through `cloud-run.mjs`'s
  `keepVerdict` (`gemini-<N>.json`, its per-head copy, the marker ended); a
  `gemini_runs` row with source `agy`; the `review_start` and
  `review_landed` events; the PR's comment of `lib/comment.mjs`. The verdict
  carries `runner: 'agy'`, `agyVersion`, the model and effort, the tokens and
  `costUsd`, and the rest of `review.mjs`'s fields, so the car report and
  `runRow` read it unchanged. A run that did not review writes its
  `FAIL (…)` verdict the same way, never nothing, and exits 1.
- **`--detach`** makes the start's checks, writes the marker, starts the
  review in a process of its own (its log `gemini-<N>.log` beside the marker)
  and prints `{ execution, pr, head }` in seconds: an agy review takes 5 to 11
  minutes (rt#2044), and the lane's review step waits for every command it
  starts. `lane-exec.mjs` starts it in round 1 when the car's list names
  `gemini`; `stillOut` and the car report's "running" read the marker.
- **One run of a PR at a time**: a run claims `gemini-<N>.lock` atomically
  before anything else (`--detach` for the run it starts) and gives it back
  once its verdict has landed. A second start while it is held is refused,
  since the two would share one checkout and bill twice; a lock whose process
  is gone, or that is past its budget and five minutes, holds nothing.
- **Its price, before it starts**: a model with no row in
  the [rates catalog](quality-metrics.md#the-rates-catalog-what-each-model-costs-2594)
  is refused before agy starts, as `deploy.sh` refuses
  one for the job, since its cost would be unknown. Gemini 4 Neon is $3.00
  input, $0.15 cached and $15.00 output per 1M tokens, Hydrogen $1.50, $0.075
  and $7.50: flat, on the global endpoint, their SKUs in the rows, read on
  2026-12-04 from the Cloud Billing catalogue and the Vertex pricing page, and
  the bill of that day at exactly list (1,528,805 Neon output tokens, $22.93),
  with a promotion credit and no discount. agy's tokens are input without the
  cache reads (the reviewer's `uncachedInput`), cached, and output with its
  thinking: #2690's run 1, 276,584 in, 2,421,275 cached and 43,556 out, is
  $1.846 on Neon. The telemetry's model list takes both.
- **The install is the machine's**, the owner's step in #2095's notes
  (bubblewrap, the pinned agy, the service account's key, `RT_AGY_BIN`).
  Without it the verdict reads `FAIL (RT_AGY_BIN is not set: …)` or
  `FAIL (no isolation: …)`, and nothing runs. Each machine that runs trains
  with Gemini in its list needs it.
- **No Gemini column unless the car's list names it.** The car report shows a
  non-gating reviewer in round 1 where the car's list names it, and in any
  round where it ran, is still out, landed late or reviewed an earlier round;
  Gemini took a column on every car before, "did not run" where nobody had
  asked for it. The list is the car's `**Reviewers:**` line, else
  `RT_CAR_REVIEWERS` (`lib/report-reviewers.mjs`, through
  `train/settings.mjs`'s resolver), and the report's data keeps it as
  `requested`, apart from its columns and its `notStarted`. The train report
  counts a reviewer "not started" on a car only where that car asked for it;
  a report saved before #2096 has its car's list read again, so the `gemini`
  it saved in `notStarted` counts nothing, and with no reviewer counted its
  columns are the cars' lists. The car summary owes Gemini's
  "not run (round 1 only)" line only on a car it reviewed in a round of its
  own (`roundsByRule`).
- **Left as it was**: the `gemini-reviewer` job, `review.mjs`'s CLI path and
  `cloud-run.mjs start` stay deployed and untouched, and cannot review after
  2026-12-18; retiring them is a car of its own.

### How Sonnet runs (#479)

`claude -p --model claude-sonnet-5-6 --effort high --safe-mode --restricted
--tools Read,Grep,Glob --strict-mcp-config --no-session-persistence
--output-format stream-json`, in a fresh worktree at the PR's pushed head, with
the prompt on stdin and an environment cut down to what the CLI needs to find
its login:
- `--safe-mode`: no CLAUDE.md, skills, hooks, plugins or MCP servers. A probe
  with a CLAUDE.md saying "answer in French" was answered in English.
- `--restricted` and `--tools`: the only tools are Read, Grep and Glob, confined
  to the checkout. Bash is not registered, so there is nothing to refuse.
- **Files read** are the successful Reads, and Greps on one file, inside the
  checkout, and since #1319 every file whose lines a successful content-mode
  Grep over a folder printed: its result's `path:line:text` matches,
  `path-line-text` context lines, and with `-n` off `path:text` matches and
  `path-text` context lines (#1340: the Grep's own `-n` setting says which, so
  a preview that showed only before-context still counts), a path
  counting only when it is a file in the checkout (the longest such prefix of
  a context line, so `run-12-e2e.js` is not read as a file `run`; the preview
  only, for a result too large to show whole). A Grep on one file credits that
  file alone: its lines carry no path. A `files_with_matches` or `count` Grep
  reads nothing, and neither does a file under the searched folder whose lines
  the output did not show.
  A review that opened none of the changed files fails the gate, the files cut
  from the diff for size counted among them (#1380). On #1316, a
  pure move, Sonnet checked the moved imports with Greps over `src/` and gated
  "reviewed without reading any file" three times. The agentic DeepSeek runs
  go through the same parser.
  **Such a Sonnet round runs once more by itself** (#1108), its `--focus`
  naming the changed files, before it is recorded: on a rehearsal train both
  lane rounds of one car gated that way (0/2 files) and the conductor re-ran
  them by hand. The gate's rule is unchanged, so a second empty read still
  fails; `result.json` keeps the first try's gate under `rerun`, and its cost,
  calls, turns and tokens are all both tries' (#1828: before, the tokens were
  the second try's alone, so the inbox row's cost and tokens disagreed). The
  two tries are one review: one `review_start` under its tag, one
  `review_landed`. DeepSeek and Kimi are never run again (#891).
  **A gating review that read too little of a large car gets one cross-check,
  then counts** (#1136, #1544). On a car of `RT_REVIEW_READ_GATE_FILES`
  changed files or more (8), a Sonnet review that opened under
  `RT_REVIEW_MIN_READ_PERCENT` of them (30%, the owner's word of 2026-11-22;
  50% under #1136 held #1478 for 11 hours) is run once more by
  `reviewReading`, its focus naming the unread changed files (`reviewLocal`'s
  `unread`), the first try kept under `rerun.thin`. The files read are the
  union of both tries, the first try's findings and known-issue lines are kept
  beside the second's, each once (#1828), and after that one extra session the round counts
  whatever its share: `decide` saves no `thinRead` but a `crossCheck` (the
  union's share, and the run alone's), and the report's line under the
  reviewers' table says "read N of M changed files across the run and its
  cross-check". Never a third run; a round that read nothing has its one
  re-run already. The rule is `cloud-reviewer/lib/read-gate.mjs`; the
  decision is saved with the round, so the queue reads the same verdict
  later. `countsOnLadder` leaves out only a thin round with no cross-check (a
  run recorded before this rule, or a Codex review), and with no counted
  round `reviewsHold` names it. **A run that failed is no review, so never
  thin** (#1527): `decide` saves it no `thinRead`, a saved one is taken back,
  and with no counted round the queue says "the review failed (failing)",
  its kind by `failureOf`, never a read share. A saved round is brought to this rule the
  first time the car report, the review start (`refuseBeyondLadder`) or the
  queue (`queue-reviews.mjs`) reads it, written back to the rounds file: one
  measured before #1136 takes its decision; a #1136 thin decision with its
  re-run had (`again`) becomes its cross-check, and one at today's share is
  no longer thin; measured counts, findings and verdicts stay. `ladder.mjs`
  reads no setting: the Gemini image holds `cloud-reviewer/` alone. Since
  2026-11-01, Sonnet's PASS rounds on cars of 8 or more files read under 50%
  in about two of five. The other reviewers' share stays report-only.
- **Cost** is the CLI's `total_cost_usd`, what the run would cost at API
  prices. It runs on the subscription, and the report labels it so.

First run, #478 at `3b47b1e`: 64 s, PASS, one real P3 (an invented removed
line could ride through the gate on a real context line). It opened 3 of the 5 changed files where Codex opened all 5, so the
triage checks `changedRead` against `readable`.

### DeepSeek with tools on every call; the toolless runner retired (#1049)

Measured on cart #988's own cars (the Reviewer Trial), 2026-10-15:

| harness | runs | failed | real | false | cache hits |
|---|---|---|---|---|---|
| **agentic** (`claude-pr.mjs --reviewer deepseek`, #1020: Read, Grep, Glob through the Anthropic-format endpoint) | **17** | **0** | 6 | 0 | **most** |
| toolless (#847, the job of #891: the changed files whole, one request) | 7 | **5** | 2 | 1 | **none** |

The five failures were DeepSeek's own 900-second queue timeout, a broken
stream with an empty answer, and a 25-minute timeout: 221–1,501 s of a car's
wall clock each, and nothing back (a run that returns nothing returns no usage
either, so no cost). The owner, 2026-10-15: *"надо сделать agentic подход
для него при любом вызове… нет никакого смысла долбиться, если закрыто - так
мы просто делаем систему более нестабильной"*, and *"держать безынструментный
не надо"*. So:

- **A car starts DeepSeek with tools and nothing else**: `claude-pr.mjs --pr
  <N> --reviewer deepseek`, round 1 only, in the background, never waited for,
  never gating (#847, #1020), where `RT_CAR_REVIEWERS` names it. Its column,
  "DeepSeek V4 Pro, agentic (high)", is then in every round 1 of the car
  report (`DUE_IN_ROUND_ONE`), and reads "not started" when nobody started
  it.
- **The toolless code is deleted, not kept behind a flag**: `deepseek-pr.mjs`'s
  `review` and command, `deepseek-job.mjs`, `cloneAt` in `lib/pr-checkout.mjs`,
  the job's half of `cloud-run.mjs` (`start --reviewer deepseek` and
  `collect` now only say where the review went), the job in `deploy.sh` and
  the `Dockerfile`, and their tests. What the DeepSeek reviewers share (the
  key, the rates and the price, the scrub with the key redacted) and what
  Gemini's one-request review uses (`collectFiles`, `changedNames`,
  `estimateTokens`, `retryWait`) moved to `lib/deepseek.mjs`
  (`estimateTokens` is `rational-trains/lib/tokens.mjs`'s since #2120).
  `deepseek-pr.mjs` stood for a while as six names passed on to
  `claude-pr.mjs`, whose import was another lane's file on train #940 (#948);
  #950 moved that import to `lib/deepseek.mjs` and deleted the file.
- **The close-out is unchanged**: `deepseek-train.mjs` (#987) already read
  with tools, and keeps its own pair of columns.
- **History keeps its column.** Cars reviewed before carry `deepseek` results
  (findings `D1`…); the report shows that column only on the cars that have
  one, and no journal row is rewritten. The sections below about the
  toolless runner and its job are that history.
- **The cache is observed now.** #898's prerequisite 0 said no DeepSeek run
  had ever shown a cache hit, so its economics came from the pricing page.
  The agentic harness makes many small requests over a stable prefix, and
  93.2 % of its input was cache hits.

**Still live in Google Cloud, removed by a person in manual mode, never by
this code:**
- the Cloud Run Job **`deepseek-reviewer`** in `europe-central2`;
- the Secret Manager secret **`deepseek-reviewer-key`**, deleted only after
  the key it holds is known to be available elsewhere: it is the same key as
  `~/.deepseek/auth.json`, which is a file on one machine;
- with them, the service account `deepseek-reviewer@` and its two secret
  grants (on `deepseek-reviewer-key` and `github-reviewer-token`), and
  `claude-agent@`'s `roles/iam.serviceAccountUser` on that account, all made
  by hand on 2026-10-13 (#891).

### DeepSeek V4 Pro: a third voice, on trial (#847)

_The toolless runner described in this section and the next is retired
([#1049](#deepseek-with-tools-on-every-call-the-toolless-runner-retired-1049)): kept as history._

The owner, 2026-10-12: "I set up a DeepSeek API account: a very tasty price on
**V4 Pro**, which does well in results. I want to add it as a reviewer,
**aiming to replace Codex**, but before that it has to be tried on cars **as
a third reviewer**." So from 0.5.13 every car's round 1 is Sonnet, Gemini
and DeepSeek, and **Codex stays the goalkeeper at the close-out, unchanged**.
Replacing Codex is the owner's decision on the trial's numbers, and a later car.

**What it is.** One function, `review` in `rational-trains/cloud-reviewer/deepseek-pr.mjs`:
the PR's pushed head in a fresh checkout (`lib/pr-checkout.mjs`), the shared
task (`lib/prompt.mjs`), the shared quote gate (`lib/check-quotes.mjs`), and a
result with the answer's text. Two things call it:
- **the Cloud Run Job `deepseek-reviewer`** (`deepseek-job.mjs`), for every
  car's round 1: [below](#where-it-runs-a-cloud-run-job-beside-geminis-891).
  Its result lands under `~/.cache/rt-reviews/deepseek-<N>/pr-<N>/`
  (`result.json`, `answer.md`), with a copy per reviewed head
  (`deepseek-<N>-<head>.json`), which is where the car report reads it;
- **`deepseek-pr.mjs` itself, locally**, shaped like `codex-pr.mjs`: the dry
  run on a merged PR (`--merged`), and an open PR only with `--local`, by
  choice, when the cloud is out. It writes the same files, with `prompt.txt`
  and `reasoning.md` beside them.

The `train-review` skill starts the job in round 1 beside Sonnet and Gemini.

**How it reads the code** (decision 1, the owner, 2026-10-13). DeepSeek's API is a
chat API, not a tool, and the script calls it directly: no CLI, no harness,
**no scout and no tools**. One request carries the shared task, the diff and
the **whole current text of every file the PR changes**, in a `<files>` block
of data, and a `<tools>` note says that is all it has opened. Every file sent
counts as read, so the quote gate and the report's "changed files read" see
what it read, as they do for Sonnet and Gemini.
- **No cap per file; one total of 600,000 prompt tokens** a request
  (`MAX_PROMPT_TOKENS`, decided on #987; 400,000 from #847 until then). The
  total is estimated high, UTF-8 bytes ÷ 3. **A prompt over it is not sent**:
  the run is a `FAIL` that names the estimate, the cap and the largest
  changed files, before anything reaches DeepSeek, not even its model list.
  It is never trimmed to fit. Until #987 files were left out whole to get
  under the cap, which no car report showed (a review of part of the PR read
  as a review of all of it), and a diff alone over the cap was sent anyway
  (#886). Why 600,000: it fits (`deepseek-v4-pro`'s context is 1M, and 600,000
  in plus 128,000 out is 728,000); it has room (the largest of the 33 car
  prompts on record was 367,676 tokens, PR #992, 92% of the old cap, and with
  a refusal instead of a trim the headroom is the coverage); and it still
  bounds the bill, which is what a cap is for: at most about $0.79 of
  cache-miss input and $0.51 of output at the peak price, about $1.30 a
  review. A PR over it is one for DeepSeek with
  tools ([below](#deepseek-with-tools-its-anthropic-format-endpoint-1020)),
  which opens only what it needs.
- **`reasoning_effort: "high"`, `max_tokens: 128,000`** (decision 4), sent as
  DeepSeek's API reference names them: `thinking: { type: "enabled",
  reasoning_effort: "high" }`. 128,000 is the API's own default at its
  highest effort; the model stops on `finish: "stop"` well before it, and a
  trial run used more reasoning tokens than 64,000 would have held.
  Streamed, so a run that is cut off keeps what it had. A cut-off answer
  (`finish` other than `stop`) never passes the gate. **#987 kept it on
  purpose.** It is the "128k cap" #987 set out to lift, but it bounds the
  answer, not the prompt, and the job's own timeout binds first: DeepSeek
  wrote about 75 output tokens a second in the runs on record, so 128,000 is
  about 28 minutes, past the
  25-minute timeout. A bigger budget would buy a longer wait, not a longer
  answer.
- **Its own timeout, 25 minutes**; a run took up to 11 in the trials. A 429,
  500, 502, 503 or 504 before the answer starts is tried again twice inside
  it, waiting what `Retry-After` says (a minute at most).
- **The model is read, not guessed:** the V4 Pro id DeepSeek's own
  `GET /models` lists (`deepseek-v4-pro` on 2026-10-13).

**What it never sees** (decision 3, confirmed by the owner on 2026-10-13: "yes, as
written"), in the job exactly as on a laptop, because the same code decides
(`collectFiles` and `scrub`, called by the one `review`):
- anything but **tracked** files of the fresh checkout at the PR's head
  (`git ls-files` there): nothing untracked or ignored (`.env`,
  `supabase/supabase-token.env`), nothing under `~/`. A changed path that is
  a symlink is never followed, one that resolves outside the checkout is never
  read, and another AI system's skill files (`.claude/skills/` and their source, `rational-trains/skills/`, the prompt's
  own boundary) and binaries are named, not sent;
- a secret-shaped string: the **same `scrub` as `codex-train.mjs`** runs on
  every text sent (the files, the diff, the title, the focus) and on every
  text written, and the key itself is redacted from anything written.

What was sent stays readable afterwards for a local run: its `prompt.txt`.
The job keeps no file, so its verdict carries the prompt's SHA-256 and length
(`promptSha256`, `promptChars`) and names every file sent and not sent; the
prompt is a function of the two commits, the title and the focus alone.

**Its key.** Decision 2 (the owner, 2026-10-12) was a local file and nothing else:
`~/.deepseek/auth.json`, mode 600, field `DEEPSEEK_API_KEY`, written by the owner's
own `~/bin/deepseek-login`, with "No Secret Manager, nothing in the repo".
**#891 changes that decision, on purpose** (the owner, 2026-10-13): the job's key
is the Secret Manager secret **`deepseek-reviewer-key`**, which only the job's
service account may read. The key moved from a 600 file on a laptop to a
Google-managed secret, because a job cannot read a laptop's file.
- The job takes it by reference (`secretKeyRef`, as the Gemini job takes its
  GitHub token), into the request's `Authorization` header and nowhere else:
  never a command line, a log line or a file. `deepseek-job.mjs` removes it
  from the environment before anything else runs.
- The local file is still what a local run reads (a dry run, `--local`): a
  file that is missing or unreadable gives `not logged in: run deepseek-login`
  and the script stops; one other users can read is refused.
- **Nobody reads the secret back.** `claude-agent` has no access to its
  payload, and no session asks for the key. A wrong key shows as DeepSeek's
  own gate, `FAIL (the key was refused (401): ...)`, and the owner replaces it
  with a new version of the secret: the job reads `latest` at each run.

**What it costs.** Real money, on DeepSeek's prepaid balance: the report
labels it `platform key`, and `To Pay (USD)` counts it with Codex's
([Quality metrics](quality-metrics.md#cars-and-their-reviews-live-since-488)).
It is priced from the [rates catalog](quality-metrics.md#the-rates-catalog-what-each-model-costs-2594),
or this machine's `~/.config/deepseek-rates.json` where that names the model:
DeepSeek's pricing page with the day it was read: per million tokens, cache
hit $0.022, cache miss $0.66 and output $1.98 off-peak, twice that at peak,
which is 01:00–04:00 and 06:00–10:00 UTC on weekdays. Reasoning is billed as
output. A run is priced by its start (`pricedAt`); a Chinese public holiday,
which is off-peak, is priced at peak, so the figure can be high and is never
low. No rate means no price, never $0. The dry runs below are the script's
own.

**It never holds a car up.** Like Gemini: the car report shows its column
(`D`, after Gemini's) in every round 1, as "not started" when nobody started
it on this commit (#987), "running (not blocking)" while it is out, its
findings as `D1`…, its dropped critical claims as `DD1`… and its "Known
issues" lines as `DK1`…, triaged and verified like the others'. In rounds 2
and 3 it reads "not run (round 1 only)" (`lib/ladder.mjs`, `ROUND_ONE_ONLY`).
A review that lands after its round was saved is a late review (`R1D1`…),
counted in its round. A failure (a 429, a timeout, an empty answer, a
refused key, no balance, a job that ended with no verdict) is its gate in the
report and changes nothing else: Ready for Deployment follows Sonnet's round
(`readyToDeploy`), and nobody runs it again. Its rows in the journal say
`reviewer = 'deepseek'`.

#### Where it runs: a Cloud Run Job beside Gemini's (#891)

**Why.** Its second real run, on train #849's first car (PR #890), returned
nothing, and the car stood for **61 minutes** waiting for it. The empty answer
was the laptop going into Modern Standby with the request open: the WSL2 VM
froze with the host and the stream's connection died. The lost hour was
something else. The skill already said twice that a car never waits for
DeepSeek, and the car waited anyway, because `deepseek-pr.mjs` was one call
that lived until the answer came: "do not wait for it" was a promise the car
made to itself. Gemini never had the problem, because `cloud-run.mjs start`
starts a job, prints a name and exits. So DeepSeek got the same shape (the owner,
2026-10-13), and both halves are settled at once: **a car cannot wait for a
result that no process of its own holds, and a job in Google Cloud does not
care that a laptop went to sleep.**

**The job.** `deepseek-reviewer`, in the project and its region, running as
`deepseek-reviewer@<project>`: 1 vCPU, 1 GiB, 30 minutes at most, no
retries (a retried review is a second bill). It runs the cloud reviewer's one
image with its own command, `node /opt/reviewer/deepseek-job.mjs`, and never
touches Gemini CLI or the bash entrypoint. One execution:
1. takes `DEEPSEEK_API_KEY` and `GITHUB_TOKEN` **out of the environment**, so
   no child process inherits either;
2. reads its brief (`BRIEF`: the PR, its title, the base and head commits, a
   focus), refusing a commit id that is not forty hex digits;
3. **clones the repository fresh at the PR's head** (`cloneAt`,
   `lib/pr-checkout.mjs`). The token rides as an HTTP header in that one git
   process's environment: never a command line, the remote URL or
   `.git/config`. The clone is refused unless it is exactly the commit asked
   for and holds nothing git does not track;
4. calls `review`, the function the local run calls, on that clone;
5. prints **one JSON line**, `kind: "deepseek-review"`, with the result and
   the answer's text (kept under 100 KB: a log entry's limit is 256 KB).
   Every line is cleaned as a value first: scrubbed, both secrets redacted.
   The job posts nothing on the PR and writes to no bucket.

A job that cannot review (a bad brief, no key, no clone) still prints a
verdict, a `FAIL` that says why, and ends red in the console.

**Why DeepSeek may run in a job that holds a GitHub token, and Codex may not**
([below](#the-train-close-out-codex-over-the-whole-train)): Codex has a shell,
and a prompt injection in a diff could have it print `/proc/1/environ`.
DeepSeek is an HTTP call with **no tools at all**. Nothing in the job can be
asked to read anything: the only files opened are tracked, regular files of
the clone, chosen by `collectFiles` before the request is built.

**Start, and one look** (`cloud-run.mjs`):

```bash
# retired by #1049: both lines now only say where DeepSeek's review went
# node rational-trains/cloud-reviewer/cloud-run.mjs start --pr <N> --reviewer deepseek [--focus "..."]
# node rational-trains/cloud-reviewer/cloud-run.mjs collect --pr <N>
```

- `start` builds the brief from the PR (its pushed head, the merge base with
  its base branch, its title, scrubbed), starts the execution without waiting,
  and writes `~/.cache/rt-reviews/deepseek-<N>.start.json`. That marker is
  what the car report reads as **"running (not blocking)"**, for this head,
  until a result lands or the job's own 30 minutes and five more have passed.
- `collect` describes the execution **once**. Still running: it says so and
  exits, with nothing written. Ended: it reads the verdict from Cloud Logging,
  prices it from `~/.config/deepseek-rates.json` (the job has no rates file),
  and saves it where the report already reads a DeepSeek result. So
  **`car-report.mjs` did not change**. It has no loop, no sleep and no
  timeout, and `cloud-run.mjs wait` refuses DeepSeek: there is no command
  left that waits for it. A job that ended with no verdict at all (it failed
  before one) is saved as a `FAIL` that says so, once the log has had two
  minutes to catch up.
- The look may come the next morning, or after the merge: `collect` reads the
  log **30 days** back, which is what the project's log keeps (`gcloud logging
  read` goes back one day unless told, and the review's first round found
  it). A look that finds no verdict never writes that `FAIL` over a result
  already saved for the same execution.
- An older commit's review that lands late keeps its own copy and its own
  answer file, and never replaces the newer one's result, as Gemini's (#476).
- `deepseek-pr.mjs` now **refuses an open PR** unless `--local` is given.

**Deployed against what already exists.** `rational-trains/cloud-reviewer/deploy.sh
deepseek` builds the image and creates or updates the job, and makes nothing
else. The owner created the rest by hand on 2026-10-13, with his own account: the
service account `deepseek-reviewer@`, the secret `deepseek-reviewer-key`,
`roles/secretmanager.secretAccessor` for that account on it and on
`github-reviewer-token`, and `roles/iam.serviceAccountUser` on that account
for `claude-agent@`, without which no job could be deployed to run as it.

**The first run**, 2026-10-13, execution `<execution>`, the image
built at `8c00abf4`: a dry run on merged PR #890, the PR whose review the
sleeping laptop had lost.
- `PASS`, one kept [P2] (`<app>/src/pages/property/monthLedger.js:244`, `<app>` being the app's folder, `RT_APP_DIR`)
  and one "Known issues" line, neither verified by a triage: a dry run is not
  a car.
- 6 of 6 changed files sent whole; `finish: "stop"`, one attempt; a few
  minutes, after a 4-second clone; off-peak.
- Its log: the start line, eight heartbeats, and the verdict as one entry of
  4.6 KB. Nothing secret-shaped in any line, and no header.
- **The job sent what a laptop would have sent, byte for byte.** The verdict's
  `promptSha256` (`f7c3f43e…310c7ad9`, 154,534 characters) is the digest of
  the prompt the local path builds for the same PR with the network cut off.
- It is also the proof of the key, whose payload nobody read back: DeepSeek
  accepted it.

**What `claude-agent@<project>` may do**, the one Google Cloud identity the
sessions on this machine have. Its roles live only in the project's IAM, so a
wall there was found by walking into it (#891); this is the list, read on
2026-10-13:
- on the project: `roles/aiplatform.user`, `roles/apigateway.admin`,
  `roles/cloudbuild.builds.editor`, `roles/cloudscheduler.admin`,
  `roles/logging.viewer`, `roles/run.developer`, `roles/viewer`;
- on the service accounts `gemini-reviewer@` and `deepseek-reviewer@`:
  `roles/iam.serviceAccountUser`, to deploy a job that runs as them;
- on a single resource, written where that resource is described: Data Editor
  on the journal's dataset ([Quality metrics](quality-metrics.md)).
  The list above is the project's own bindings and the two accounts'; it
  does not walk every bucket and dataset;
- **no Secret Manager write, and no read of a secret's payload.** It cannot
  create a secret or a version (the only predefined role that could,
  `roles/secretmanager.admin`, also reads every other secret in the project),
  it cannot create a service account, and it cannot grant a role: on IAM it
  is a viewer. A step that needs one of those is a person's, done by hand.

**DeepSeek's stated data policy, read on 2026-10-13.** The repository is
private, and this sends a car's changed code to DeepSeek's API. What DeepSeek
says, and does not say, about it:
- Its [Open Platform Terms of Service](https://cdn.deepseek.com/policies/en-US/deepseek-open-platform-terms-of-service.html)
  (effective 2026-04-29): the user keeps whatever rights there are in the
  Inputs, and DeepSeek assigns its rights in the Outputs to the user (§4.2).
  They say **nothing** about using API inputs or outputs to train its models,
  and give **no retention period** for them; personal information is left to
  the privacy policy (§5.5). They are governed by the law of mainland China.
- Its [Privacy Policy](https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html)
  (last updated 2026-02-10): it collects inputs, "prompt, uploaded files ...
  chat history" among them, and names training as a purpose ("to train and
  improve our technology, such as our machine learning models"). It offers an
  opt-out of training by email to privacy@deepseek.com, and does not say
  whether that covers the API. It keeps data "for as long as necessary to
  provide our Services", and stores it in the People's Republic of China.
- **Read plainly: assume what is sent may be kept, for an unstated time, in
  China, and may be used for training.** That is why it gets tracked files
  only, scrubbed, and never anything that belongs to a client. Asking DeepSeek
  for the training opt-out is the owner's call; nobody has asked.

**The trial is measured** (point 7 of #847; the owner, 2026-10-13: "we simply check
Sonnet, Gemini and DeepSeek against each other on a few trains"). After the
first ten cars, or the first two trains, a comparison comment on #773 gives
its metrics per reviewer, DeepSeek against Sonnet and Gemini on the same cars:
findings kept, verified real, false, precision, seconds and cost
(the journal's `v_reviewer_stats` has them by train). Recall varies from run
to run (#847's fourth round: one bug was a [P2] in two runs, a "Known issues"
line in one and missing in two), and that is what the trial measures. Not
measured: a review past about 125K tokens of input.

**Dry runs** (#847, done when 1): `deepseek-pr.mjs --pr <N> --merged`
reviews a merged PR at its merge commit against its first parent, the PR's
own change as it landed. It writes under `~/.cache/rt-reviews/dry-run/`,
which no car report reads, and records no ride and no per-head copy. The job
does the same from `cloud-run.mjs start --pr <N> --reviewer deepseek --merged`
(#891), collected by the execution's name into the same folder.

The first three, on 2026-10-13 from 00:49 UTC (off-peak), each at its own
merge commit, `reasoning_effort: "high"`, one attempt, `finish: "stop"`, no
cache hits (a first read):

| PR | files sent, whole | gate | kept | "Known issues" lines |
|---|---|---|---|---|
| #833 (docs and templates) | 7 of 7 | `PASS (no findings)` | 0 | 0 |
| #841 | 15 of 15 | `PASS` | 1 P2 (`rational-trains/ci/flag-context.mjs:58`) | 3 |
| #843 | 12 of 12 | `PASS` | 1 P2 (`rational-trains/train/dispatch.mjs:539`) | 0 |

- **The estimate ran 15–24% above DeepSeek's own count**, so the 400,000
  cap holds about 320,000 to 350,000 real tokens.
- **#843's P2 is #850's first scenario**, the bug the hand trials found and
  none of Sonnet, Gemini or Codex had: a transcript line above a dialog read
  as the dialog's question in `promptOf`. Its line was repaired from 562 to
  539 by the gate, the quote being real. This time it was a finding, not a
  "Known issues" line; #847's fourth round saw it come and go between runs.
- **#841's P2** says `rational-trains/ci/flag-context.mjs` strips only `**`, `__` and
  backticks before reading a `Version:` line, where `versionToken` strips
  every `*`, `_` and backtick, so `_0.5.11_` would read as no version there.
  Its third "Known issues" line (a commented-out `Version:` line read as live)
  is the subject of one of Codex's three P2s on #841. Neither has been
  verified against the code by a triage yet; a dry run is not a car.
- Every file each PR changes was sent whole: the hand trials' harness had cut
  a test file of #843 at 60,000 characters.

**Its own side times out sometimes.** On 2026-10-15 the job returned no
review on two cars of cart #988 in a row, car #986 (PR #1021) and car #1018
(PR #1024): DeepSeek kept the request in its own queue for 900 s and answered
nothing (`FAIL (... empty answer)`). Said in the car reports, not chased, as
the rule is.

### DeepSeek with tools: its Anthropic-format endpoint (#1020)

**Why.** The toolless review above opens nothing: it is handed the changed
files, and that is all it can read. Codex, which DeepSeek is being measured
against at the close-out (#987), reads the repository with a shell. So a
comparison of the two had the harness as its largest variable. A spike on
2026-10-15 (the owner's word, the first product's issue 988)
gave the same model tools and ran it on the identical prompt Sonnet had for
PR #1011, at the same commit:

| | DeepSeek toolless | DeepSeek agentic | Sonnet 5.5 high |
|---|---|---|---|
| files it opened | none (no tools) | 8, beyond the diff | 1 of 8 changed |
| turns | 1 | 11 | — |
| verified real P2 | 1 (became #1018) | 1, **a different one** | 0 |

The two harnesses found disjoint real defects on the same commit, both
verified by running the code: tools change *what* is found, not only how
much. Cost is a wash.

**The endpoint.** `https://api.deepseek.com/anthropic` speaks Anthropic's
Messages API, authenticated with a DeepSeek key (`x-api-key`, or a bearer
`ANTHROPIC_AUTH_TOKEN`). It maps model names: `claude-opus*` is
`deepseek-v4-pro`, `claude-sonnet*` and `claude-haiku*` are flash, and any
name it does not know is flash too. Tools are supported (`name`,
`input_schema`, `description`; `tool_choice`), and so is `thinking`, with
`budget_tokens` ignored and `output_config.effort` honoured. Ignored or not
supported: `cache_control`, `top_k`, `mcp_servers`, `anthropic-beta`,
`anthropic-version`, `document` and `search_result` blocks. **`cache_control`
ignored does not mean no cache**: DeepSeek caches on its own, and the spike's
run came back with most of its input read from the cache. The cache is there; it is only not steerable.

**How it runs.** The runner Sonnet already has, with one more reviewer:

```bash
node rational-trains/cloud-reviewer/claude-pr.mjs --pr <N> --reviewer deepseek [--focus "..."]
```

The same fresh worktree at the PR's pushed head, the same shared prompt, the
same quote gate, the same flags (`--safe-mode --restricted --tools
Read,Grep,Glob --strict-mcp-config --no-session-persistence`), and Claude Code
pointed at DeepSeek: model `claude-opus-5-5`, which the endpoint serves as
`deepseek-v4-pro`, at effort `high`. `--model` takes only a Claude name, so
the record says what the endpoint's map serves; a name it would serve as
flash under another label is refused before anything runs. The result is
`~/.cache/rt-reviews/deepseek_agentic-<N>/pr-<N>/result.json`, with
`prompt.txt`, `events.jsonl` and `answer.md` beside it, a copy per reviewed
head (`deepseek_agentic-<N>-<head>.json`) and a start marker
(`deepseek_agentic-<N>.start.json`). The result names `reviewer:
deepseek_agentic`, `harness: agentic`, `model: deepseek-v4-pro` and `alias:
claude-opus-5-5`.

**Two environments that never meet** (the reason the car was `xhigh`). The
child's environment is built from nothing, per path (`childEnv`), and checked
again right before the spawn (`checkEnv`), which refuses one that mixes the
providers:
- **Sonnet's**, as since #479: what the CLI needs to find its subscription
  login (`PATH`, `HOME`, `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_OAUTH_TOKEN`,
  `XDG_CONFIG_HOME`, `LANG`, `LC_ALL`, `TERM`, `TMPDIR`). Never
  `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY` or a
  `CLAUDE_CODE_USE_*`: a Sonnet run that inherited a base URL from a shell
  would review on another provider while the report said Sonnet. Under
  `RT_CLAUDE_ACCESS=api-key` (#206, a machine with no subscription) it holds
  `ANTHROPIC_API_KEY` from the settings loader instead of the subscription's
  token, and no other `ANTHROPIC_*`; `checkEnv` allows the key in that mode
  alone, the run's `billing` is `platform key`, and the report line names the
  access (`on the subscription`, `on the API key`).
- **DeepSeek's**: `PATH`, `LANG`, `LC_ALL`, `TERM`, `TMPDIR`, and then its
  own. `HOME` and `CLAUDE_CONFIG_DIR` are a fresh empty folder, made for the
  run and removed after it, so the CLI cannot find the operator's stored
  login; `ANTHROPIC_BASE_URL` is the endpoint; `ANTHROPIC_AUTH_TOKEN` is the
  DeepSeek key; `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` keeps the CLI
  from calling anything that is not the review. **Never
  `CLAUDE_CODE_OAUTH_TOKEN`**: a DeepSeek run that carried it would offer an
  Anthropic subscription credential to a third-party endpoint.

`test/deepseek-agentic-1020.test.mjs` holds both, from an operator's shell
with both providers' variables set, and at the process boundary with a fake
`claude` that writes down the environment it was started with. It was seen
failing first: today's allowlist with DeepSeek's two variables added handed
the DeepSeek child `CLAUDE_CODE_OAUTH_TOKEN`.

**The key** is the setting `DEEPSEEK_API_KEY` in `rational-trains.env`
(#1430); when that is unset, `readKey` in `lib/deepseek.mjs` falls back to its
old place, the file `RT_DEEPSEEK_KEY_FILE` names (`~/.deepseek/auth.json`, mode
600, a JSON object with the field `DEEPSEEK_API_KEY`). It goes into the
child's environment only. **Never the Secret Manager secret**, which is the
job's. With neither, the run says `not logged in: run deepseek-login` (the
code's word for "no key"), in its column too.

**The price** is the rates catalog's or `~/.config/deepseek-rates.json`'s,
as the toolless run's is, peak or off-peak by the run's start, cache reads at the cache-hit
price and the rest of the input at the miss price, each model the CLI used
(`modelUsage`) priced as the model the endpoint served for it
(`priceAgentic`). **Never the CLI's `total_cost_usd`**: the CLI prices every
run at Anthropic's list price for the name it sent, and read several times
what the spike's run cost. That figure is kept in the result as
`cliListCostUsd`, and nothing adds it up. `billing` is `platform key`.

**What it can read, unlike the toolless run.** Any tracked file of the fresh
worktree at the PR's head, as Sonnet can: a fresh worktree has nothing
untracked or ignored in it (`.env`, the Supabase token file), and
`--restricted` keeps the file tools inside it. What it opens goes to DeepSeek
as it is in the file. The prompt itself (the diff, the title, the focus) is
scrubbed as the toolless run's is, but a file read through a tool is sent
unscrubbed, and the skill files are kept out by the prompt's boundary, as for
Sonnet, not mechanically. So decision 3's "only the changed files, scrubbed"
is the toolless run's; this one trades it for tools, and DeepSeek's data
policy ([above](#where-it-runs-a-cloud-run-job-beside-geminis-891)) applies
to everything it opens.

**The route is supported by nobody**, Anthropic or DeepSeek: a request field
the CLI adds tomorrow can break it. So it fails loudly and never gates. A run
that is no review (a refusal, a 429 the CLI gave up on, an empty answer, a
model name the CLI rejects, nothing read) writes its `FAIL` where the car
report reads it, prints its result, and ends with the runner's own last line,
`claude-pr: no review ran (exit 1)`, the #971 lesson. Its failure is said and
never chased (#891): nothing runs it again, and Ready for Deployment follows
Sonnet's round as before.

**In the car report and the ledger.** A column of its own, after DeepSeek's,
headed `DeepSeek V4 Pro, agentic (high)`; its model row reads `
deepseek-v4-pro ` (sent as ` claude-opus-5-5 `). Its findings are `A1`…, its
dropped critical claims `AD1`…, its "Known issues" lines `AK1`…, late ones
`R1A1`…; it reviews round 1 only. While it runs, its column reads "running
(not blocking)" from its marker. In the journal it is `reviewer =
'deepseek_agentic'`, and `review_runs.harness` says how every review read:
`agentic` or `toolless` ([Quality metrics](quality-metrics.md#cars-and-their-reviews-live-since-488)).

**It was a trial, and is the default since #1049.** Until then a car's round 1
started the toolless job (`cloud-run.mjs start --reviewer deepseek`); the
measurement said otherwise, and the job is retired. The agentic run is by choice: the conductor starts
it beside the others, in the background, and never waits for it. It runs on
this machine, so a sleeping laptop can lose it as it lost #890's; that is
said, not chased. **The measurement** is the one the owner set (#773): the same
cars reviewed by both harnesses, side by side with Codex at the close-out, on
unique verified real P1/P2 (`v_reviewer_stats`: `deepseek · deepseek-v4-pro`
beside `deepseek_agentic · deepseek-v4-pro`). #987's train-level DeepSeek
decides with this harness in hand whether to read the train with tools.

**Its own timeout is an hour** (Sonnet's stays 30 minutes). It is slow at
peak hours: DeepSeek takes about a minute a turn there.

**The first runs on a car**, PR #1025 (this car, 13 changed files) at
`f0c32dd`, 2026-10-15, during DeepSeek's peak hours, beside the other three:

| | Sonnet 5.5 high | Gemini 3.1 Pro | DeepSeek toolless (job) | DeepSeek agentic, run 1 | DeepSeek agentic, run 2 |
|---|---|---|---|---|---|
| gate | `PASS (no findings)` | `PASS (no findings)` | `FAIL` (DeepSeek's own 900 s queue timeout, empty answer) | `FAIL (killed by SIGKILL, empty answer)` at the old 30 minutes | `PASS (no findings)` |
| changed files read | 6 of 13 | 8 of 13 | (13 sent, never answered) | 10 of 13, 26 tool calls when killed | 11 of 13 |
| turns / time | 30 / 2 min 0 s | — / 5 min 42 s | — / 15 min 3 s | — / 32 min 45 s | 24 / 26 min 22 s |

Both of its "Known issues" lines and Sonnet's named the same gap (the
scorecard has no pair for the agentic harness: deliberate until the
measurement, filed as a known issue). Run 1 was the runner's own acceptance
test failing on its timeout, which is why the timeout is now an hour; run 2
is the same runner with it. A car's failed DeepSeek review is still never
run again.

### Kimi K3.1 Pro with tools: Moonshot's Anthropic-format endpoint (#1708)

**Why.** The attended spike, the first product's issue 1743
(verdict, 2026-10-25) chose Kimi K3.1 Pro as the candidate for the per-car
pass in place of Gemini 3.1 Pro: cheaper per review and per real P2 than
Gemini 3.1 Pro, as many real findings, lower precision, none unique yet. **Never at a train's close-out**:
that stays Codex's. This harness makes it a reviewer of the factory; #1707
runs it in the shadow and then decides the swap.

**How it runs.** DeepSeek's harness, above, with a third reviewer:

```bash
node rational-trains/cloud-reviewer/claude-pr.mjs --pr <N> --reviewer kimi [--focus "..."]
```

The same fresh worktree at the PR's pushed head, the same prompt and quote
gate, the same flags (Read, Grep and Glob only, `--safe-mode --restricted`),
the same private empty `HOME`, the same scrub of the prompt, the title and
every file written, with the key redacted. What is its own:
- **The endpoint** is `https://api.moonshot.ai/anthropic` (`KIMI_ENDPOINT`), a
  constant and not a setting: a setting could send the key anywhere.
- **Every Claude Code model tier is the model** (`RT_KIMI_MODEL`,
  `kimi-k3.1-pro`): `ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_OPUS_MODEL`,
  `ANTHROPIC_DEFAULT_SONNET_MODEL`, `ANTHROPIC_DEFAULT_HAIKU_MODEL` and
  `CLAUDE_CODE_SUBAGENT_MODEL` (`MODEL_TIERS`). The spike found that a tier
  left unset fails silently, so `checkEnv` refuses Kimi's environment unless
  all five name the same model, and still refuses any of them in DeepSeek's.
- **The key** is `KIMI_API_KEY` in `~/.kimi/auth.json` (`RT_KIMI_KEY_FILE`,
  mode 600, a JSON object with the field `KIMI_API_KEY`, which the operator
  writes), and nowhere else: never DeepSeek's key, never
  `rational-trains.env`. Without it the run writes `FAIL (not logged in: run
  kimi-login)` (the code's word for "no key file") where the car report reads
  it. What it shares with DeepSeek
  (the key file's checks, the scrub, the rates file) is `lib/deepseek.mjs`'s,
  by the provider's name (`PROVIDERS`).
- **Effort `high`** (`RT_KIMI_EFFORT`): low missed what high found on the
  spike, and the provider's default, `max`, is the dearest.
- **The price comes from the run's own usage**: the result event's `usage`
  (input, cache read, cache write, output, with `thinking_tokens` inside the
  output and never added again) at the [rates catalog's](quality-metrics.md#the-rates-catalog-what-each-model-costs-2594)
  prices (`priceKimi`), never per-message events, which miss the output. A
  machine's own `~/.config/kimi-rates.json` (`RT_KIMI_RATES_FILE`) wins over
  it: flat prices, a cache write at its own `input_cache_write` price:

  ```json
  { "read": "2026-10-25", "source": "https://www.kimi.ai/membership/pricing",
    "models": { "kimi-k3.1-pro": { "input": 2.0, "input_cache_hit": 0.2, "input_cache_write": 2.0, "output": 10.0 } } }
  ```

  **Never the CLI's `total_cost_usd`**: it is Anthropic's price for a model it
  does not know, about 2.8 times Kimi's, kept as `cliListCostUsd` and never
  summed. For the same reason **`--max-budget-usd` is no guard** (on the spike
  it stopped a run at about a third of its budget): the timeout is,
  `RT_KIMI_TIMEOUT_SECONDS`, 30 minutes (the spike's runs took 4 to 6). A
  model neither prices has no cost: `costNote` says why, never $0.
- **Its result** is `~/.cache/rt-reviews/kimi_agentic-<N>/pr-<N>/result.json`
  (`reviewer: kimi_agentic`, `harness: agentic`, `model: kimi-k3.1-pro`,
  `endpoint`, `billing: platform key`), with a start marker and a copy per
  reviewed head, as DeepSeek's. A run that is no review ends with
  `claude-pr: no review ran (exit 1)` and is never run again. It never gates.

**In the car report and the journal since #1707** (below): the registry entry
`kimi_agentic` (findings `K1`…, `KD1`, `KK1`), its column, its `review_runs`,
`findings` and `car_events` rows, and its `v_cars` columns.

`test/kimi-agentic.test.mjs` holds the environment, the price (#1517's
recorded run), the key and, end to end with a fake `gh` and a fake
`claude` that echo a planted key everywhere, that no key reaches a file the
runner writes or a line it prints.

### Each local review into the inbox, in shadow mode (#1853)

Every review `claude-pr.mjs` runs (Sonnet, DeepSeek, Kimi), once its
`result.json` is written and the result printed, is also put into the inbox
(`RT_INBOX`, by default the local folder `~/.rational-trains/inbox`) as a
`car-review` result file (Rational Trains anywhere, the first product's page `rational-trains-anywhere.md`):
subject `{ reviewer, pr, head }` with the journal's reviewer key (`sonnet`,
`deepseek_agentic`, `kimi_agentic`), and one `review_runs` row built by the
car report's own `reviewRunRows`, without `round` (the car report numbers the
rounds). Nothing of the prompt, the diff, the answer, the title or a key is in
it; `test/claude-pr-inbox.test.mjs` pins the fields.

- **The reviewed car** (#1995): `--car <issue>`, else the car the PR's own
  head branch names on GitHub (`headRefName`: `feat/<car>-<slug>`,
  `fix/<car>-<slug>`), never the local checkout's, which may be another car's
  branch at the same commit. It is kept in
  `result.json` as `carIssue` (null when unknown, never a guess) and goes on
  the file's `review_runs` row as `car_issue` from 0.8.0 ([the
  journal](quality-metrics.md)). A `--car` that is not a whole number stops the
  run before the review.

- **Shadow:** the station records only its fingerprint (gate, seconds). The
  `review_runs` and `findings` rows still have one writer, `car-report.mjs
  --post`, and the review's `car_events` are written as before; #1855 compares
  the two before the kind turns `append`.
- **A failed put never fails the review**: one `== inbox: not put (...)` line
  on stderr, and the exit code, the printed JSON and `result.json` are as they
  would be. A run again on the same head replaces its own file.
- **Off under `RT_QUALITY_OFF=1`**, as `record()` is, unless `RT_INBOX`
  names an inbox of its own: so no test that starts the runner fills the
  operator's real inbox.
- The Gemini Cloud Run job is not a producer: it retires with #1707's swap.

### The per-car reviewers, and Kimi in Gemini's shadow (#1707)

**Who reviews a car's round 1 is a setting, `RT_CAR_REVIEWERS`**: reviewer
keys of `lib/reviewers.mjs`, comma-separated, each once, `sonnet` always (its
review gates the merge). Levels local, project and system, as
`RT_CLOSEOUT_REVIEWERS`; the owner, 2026-10-27: switching reviewers must not take
a PR.

| level | where | value |
|---|---|---|
| system | `rational-trains/settings.defaults.conf` | `sonnet` alone since #185 (a new installation's default; before it, `sonnet,gemini,deepseek_agentic`) |
| project | `rational-trains.product.conf` | The first product's: `sonnet,deepseek_agentic,kimi_agentic`; a product keeps the old three with `RT_CAR_REVIEWERS=sonnet,gemini,deepseek_agentic` |
| local | `rational-trains.env` (gitignored), or the environment of one run | e.g. `RT_CAR_REVIEWERS=sonnet,kimi_agentic`, this machine only, no commit |

A car's own `**Reviewers:**` line still wins for that car. What reads it:
- `lib/reviewers.mjs` `carReviewers()` → `CAR_DEFAULT`, which is the gate's
  default (`train/settings.mjs` `DEFAULT_REVIEWERS`), so the gate's `settings:`
  line names the reviewers the lane starts;
- the car report: a non-gating reviewer on the list has its column in every
  round-1 report ("not started" when nobody started it, #987), and a round-1
  report says where the list came from: `**Round 1's reviewers:** Sonnet,
  Gemini, DeepSeek agentic, Kimi, from RT_CAR_REVIEWERS (project level)`.

A value the loader refuses (a name no reviewer has, no `sonnet`, a name twice)
is the gate's `GATE: STOP` (`gate.sh` resolves it, at any level), naming the file and line;
a tool that only imports the registry is not stopped by it, and the car report
says the list could not be read. `node rational-trains/lib/settings.mjs
RT_CAR_REVIEWERS` prints the value in force.

**Kimi in the shadow** (the CEO's option 1 on #1739): the first product's value adds
`kimi_agentic` beside Gemini on the next one or two trains. Kimi reviews round
1 only, never gates, is never waited for and never run again after a failure
(`neverAgain`), as DeepSeek; Gemini stays. Its review is
`claude-pr.mjs --pr <N> --reviewer kimi`, in the background. Its numbers are
`v_cars`' `kimi_agentic_kept`, `_real`, `_false` and its `review_runs` rows; it
has no scorecard pair yet (`series: null`): the comparison is one comment on
#1707 from the journal, Kimi against Gemini 3.1 Pro on the same cars.

**The swap is the CEO's decision on #1707**, and it is one line of
`rational-trains.product.conf`: `gemini` replaced by `kimi_agentic` (the
Gemini job stays deployable, one value back), or `kimi_agentic` taken out.
Neither is done without his word there.

### Why both: the comparison of 2026-10-05

The same three PRs (#470–#472), identical briefs, the same gate:

| | Codex | Gemini |
|---|---|---|
| findings kept | 5 | 4 (3 distinct) |
| verified real | 2 (one P1: a service-role key passing the upload scan) | 3 (all minor, in the gate's own parsing) |
| false | 1 | 0 |
| real P0/P1 | 1 | 0 |
| runs failed closed (asked for a shell) | 0 | 2 of 3 |
| time per PR | 180–207 s | 239–554 s |

Neither found anything the other found. Codex is faster and found what
mattered. Gemini found real things Codex missed, for free. The car reports
keep measuring this, and each train's close-out adds them up
(`car-report.mjs --train`). Since #488 every posted report is also data:
each review, finding and moment of the car's ride lands in BigQuery
([Quality metrics](quality-metrics.md#cars-and-their-reviews-live-since-488)),
the 25 cars before it backfilled.

**Gemini does not gate the merge** (#475, the same day). On our own tooling
code its kept findings were about half false: 4 real (all P2/P3) against 5
false, every P1 among the false. It takes 4–13 minutes to Codex's 3–4. A car
merges on the cloud tests and Codex's triaged verdict. Gemini's lands when it
lands and is triaged then; a real P1/P2 becomes a follow-up fixed before the
train closes. Whether the gap is the model or the CLI harness (it read 5 of 14
changed files in one run) is measured on #475.

**Removed code is checked against the base** (#477, v0.1.182.0). A quote of
`-` lines is looked up in the base version of the file (`git show
<base>:<file>`), as is any quote of a file the change deleted; a kept finding
says `base version, line N`. Before, such a quote failed to match the new file
and was dropped as invented, so a real P1 about a removed guard turned the run
into a PASS (seen twice in the #475 A/B). With no base version of the file
(no base, or a renamed or new file), a critical one fails the run as
uncheckable. A quote mixing context and `+`/`-` lines is
matched by its after-version, its markers read in the diff's own column first
(a context line that is itself a `- item` is not a removal). A renamed file's
removed code is checked under its old name (`git diff -M`).

### The car report opens with its Review and Proof sections (#1507)

The owner reads the evidence at the merge, not only in the journal, and reads exactly what the release queue's gate will read (#1508): the rows. `car-report.mjs --post` writes its `review_runs`, `findings` and round events first, then reads them back, with the car's test and end-to-end runs and its stored proofs, and puts two sections first, under the report's heading (`cloud-reviewer/lib/report-evidence.mjs`):

- **`## Review`**: every finding of the PR, every round, from `findings_latest`: its id, round, reviewer, severity, title, place and **outcome**, the row's `verdict` and `note` (`real: fixed in <sha>`, `false: <why>`, `design: #<issue>`, or `pending`).
- **`## Proof`**: the head's runs and proofs, each linked: its `test_runs_latest` runs (no dirty or coverage run), its `e2e_runs_latest` runs (the flows passed, the failed ids, the report with every step's screenshot) and its `car_proofs_latest` rows ([Quality metrics](quality-metrics.md#the-evidence-a-car-works-car_proofs-1507)).
- **From the write store alone** (`{ from: 'write' }`, never a pulled copy that may be minutes old), and this deployment's rows alone: a row of another head, PR or repository is not shown.
- **Nothing from memory.** A section with no rows says so ("No finding recorded for this PR.", "No proof recorded for `<head>`."); a journal that cannot be read says so in both ("Not shown: the journal could not be read: <why>"), so a write that did not land shows as missing, never as present. Each read stands alone: a journal with no `car_proofs` table yet, before the deployment's update makes it, shows the findings and the runs, and names the proofs as not shown. Without `--post`, or under `RT_QUALITY_OFF=1`, both sections say they are not read.
- The report's own tables follow, as they were, under `### The rounds`; removing what the two sections repeat is a later decision.
- A failed flow's verdict (`--e2e-verdict`) stays where it was, the local file and the report's e2e lines: written as a `findings` row it would count as a reviewer's in the scorecard views. Where it belongs in the journal is a follow-up car.

### The queue merges on the journal's evidence (#1508)

The release queue lets a car into its train's branch only on the journal's rows, never on the PR's text: the text on GitHub is a rendering, and an edit to it changes nothing. `checkReviews` (`train/queue-reviews.mjs`) runs the ladder's check on the PR's rounds as the loader gives them (`reviewsRefusal`; the local `rounds-<pr>.json` until the journal's activation, its rows after it: [Quality metrics](quality-metrics.md#every-reader-through-one-loader-the-journals-authority-staged-1597)), then `evidenceRefusal` (`train/queue-evidence.mjs`), which reads the write store through the report's own reader (`evidenceOf`, with a queue-only history query of the PR's commits) and holds the car by three rules:

1. **Every finding has its outcome.** No `findings_latest` row of the PR is `pending`, and no `real` row has an empty `note`: "R1S1 is real and names no outcome: give it, `--verdict R1S1=real:fixed in <sha>`, and post the car report again".
2. **The journal holds what the report counted.** Every finding of every round in the rounds file, a late review's among them, has its row at its head with the same verdict. A missing or older row: "the journal lacks R2C1 (its write failed or has not landed): post the car report again (`car-report.mjs --pr <n> --post`), which writes the rows again".
3. **A UI car has a proof on its head.** A car whose changed files match the product's `ui` class, read at the merge base ([Product seams](product-seams.md#the-products-path-classes-and-comment-syntax-475)), needs a `car_proofs` row or an `e2e_runs` row whose flows all passed, on its head or on an earlier commit of the PR such that `git diff --name-only <that commit> <head>` touches no `ui` path: a later fix to other files keeps its proof. Both lists are the check's own git reads, unquoted (`-z`, `core.quotePath=false`) and with a move as both of its paths (`--no-renames`), so a non-ASCII name or a file moved out of the class is still a UI change (PR #1658's R1C1, R1C2). Held: "PR #<n> changes the product's UI (`app/src/Inbox.tsx`, …) and has no proof on `<head>` or after its last UI change: record one (`ci/car-proof.mjs --pr <n> --file <screenshot> --caption "…"`), or run its flows". No `ui` class, or none of the car's files in it: no proof is asked.

- **Holding, never failing.** Each refusal throws at the `start` step, before anything is merged or tested, so the queue's next run takes the car again. A journal that cannot be read, a git that cannot answer, or a `ui` table that does not parse is a hold of its own ("the evidence is not known, so the car waits"), never a pass.
- **A store without `car_proofs_latest` holds every car** and names its install: `journal-install.mjs --tables`, then `--views car_proofs_latest`. A deployment's update makes the table and the view before the gate first runs; the install stays outside the gate.
- **`RT_QUALITY_OFF=1`** writes no row, so the check says it is off, in one line, and does not hold.
- **Out of it**: the release into `main` (its cars were checked one by one), and rebuilding the ladder from the journal: the rounds file stays its input.

## Why Gemini, and why not instead of Codex

#402's nine Codex reviews were replayed through Gemini on the same briefs and
code (`69f7924`, v0.1.150.0):

| | Codex gpt-6-sol | Gemini, Codex's prompt | Gemini, this prompt + quote gate | the same, in the cloud |
|---|---|---|---|---|
| runs that opened the code | all | 3 of 9 | 9 of 9 | 8 of 9 (one empty answer, failed closed) |
| #402's 28 confirmed findings found | 28 | 7 | 4–6 | 5 |
| false among findings kept | — | 9 of 34 (26%) | 1 of 17 | 0 of 12 |

Gemini finds a different, smaller set. Some of what it found Codex had missed,
such as an empty field shown as a payment of 0. So it is an
**addition**: cheap, on every car, and **never the last word**.

## How a review runs

`rational-trains/cloud-reviewer/`:

| file | job |
|---|---|
| `lib/diff.mjs` | the source diff, tests included (#1072: a tests-only car is not reviewed blind; tests come after source, so over the cap a test is the one named). A test folder's fixtures, snapshots, generated files, copy, release bookkeeping and lockfiles are left out; copy only while the car changes other source, since a car that changes nothing but tests and pages (`docs/`, Markdown) has those pages as its result, shown after its tests and counted by the read gate (#2108). Over 140k characters, the rest are *named* so the reviewer can open them. A hand-made brief's file list (as #402's) is used as given. **Renames are detected** (`-M`, never a machine's `diff.renames`, and past any `diff.renameLimit`: every git call passes `-c diff.renameLimit=0`, as `plan-check.mjs` does, #1340), and a renamed file is diffed with its old path beside it, under its new one (#1317): a pure move costs four lines, a near-move shows only its change, and a source file moved to a name the filter drops (into `test/fixtures/`, to a `.md`) is still shown |
| `lib/ladder.mjs` | the review ladder (#600): the table the skill, CLAUDE.md and the train template quote, the round-3 rule, the round-4 refusal, and the parser of a review's "Known issues" lines |
| `known-issue.mjs` | files verified items (verdict `real` only) into the train's ONE known-issues issue, creating it the first time (#600) |
| `lib/prompt.mjs` | the prompt's assembly, in English, shaped by Google's Gemini 3 guidance: data first, instructions last; read the code before judging; a verbatim quote and `path:line` per finding; [P1] and [P2] only (#529), with what P1 means here (#712); "Disputed design", "Needs a test" and "Known issues" for what is not a defect. Its words are `rational-trains/prompts/review/`, the product's facts its own page (#1444, below) |
| `lib/check-quotes.mjs` | **the gate**: see below |
| `lib/stream.mjs` | reads Gemini's event stream (`-o stream-json`): the answer, the tokens, and which files it really opened |
| `lib/deepseek.mjs` | what the DeepSeek reviewers share (#1049): the key, `DEEPSEEK_API_KEY` through the settings loader, else its old place `~/.deepseek/auth.json`, said once (`readKey`, #1430), the operator's rates file and the price (`readRates`, `costOf`), the scrub with the key redacted (`cleanWith`), and a no-review result where the report reads it (`noteNoReview`); and what Gemini's one-request review hands over (`collectFiles`, `changedNames`, `estimateTokens`, `retryWait`) |
| `gemini-agy.mjs` | a car's Gemini review in Antigravity on this machine (#2096): the checkout, the price check, `lib/agy.mjs`'s run, the quote gate, and the verdict where the job's went; `--detach` returns once the start marker is written |
| `cloud-run.mjs` | the laptop's side of the Gemini job: `start` and `wait`, and `keepVerdict`, which `gemini-agy.mjs` keeps its verdict with. `start --reviewer deepseek` and `collect`, the retired DeepSeek job's (#891), only say where its review went (#1049) |
| `lib/pr-checkout.mjs` | a PR's head, checked out fresh in a worktree for a local reviewer, with nothing in it that git does not track |
| `lib/local-review.mjs` | **one review of `base..head` in a local checkout, through the pull-request path's own steps** (#789): `reviewLocal({ cwd, base, head, reviewer, round, prLine, focus })` builds the diff and the prompt (`promptFor`, which `review.mjs` builds its prompt with too), runs the reviewer read-only with the model and effort the settings give, applies the quote gate, and returns the kept, dropped and stray findings with the method's version. `claude-pr.mjs` calls it after its checkout, with its own run (the journal's events, the start marker) and the files it keeps; the benchmark's arm B (#790) calls it on a task's diff. Sonnet, DeepSeek and Kimi run through `claude-pr.mjs`'s runner, Gemini through `review.mjs` itself, never a copy. On a checkout that is not the PR path's, it refuses uncommitted changes and a checkout not at `head`, and hides the agents' rules for the run as the Gemini job does. The ladder holds: Gemini, DeepSeek and Kimi review round 1 only. Its `costUsd` is DeepSeek's or Kimi's run priced from the rates file as `claude-pr.mjs` prices it (`priceOutside`), `null` when the file cannot price it, with the CLI's list price apart as `cliListCostUsd` (#864). A test holds the two paths' prompts equal byte for byte |
| `review.mjs` | preflight → diff → prompt → Gemini → gate → one JSON line (also `result.json`). Retries once on an empty answer, and the cost counts both attempts. On a failed run, the tail of Gemini's stderr travels with the result |
| `lib/comment.mjs` | the PR comment. The model's text is shown as code, so it cannot mention anyone, load an image, add a link or break the comment |
| `Dockerfile`, `entrypoint.sh` | the Gemini job's image. Its build context is `rational-trains/` (#1444): it lays out the reviewer, the system's `lib/`, `prompts/` and `settings.defaults.conf` under `/opt/rational-trains` as in the repository, with `/opt/reviewer` the reviewer's folder as before. The entrypoint clones the repo at the brief's commit, prints a heartbeat each minute, can comment on the PR |
| `cloudbuild.yaml`, `deploy.sh` | build in Cloud Build (never on a laptop) and deploy the Gemini job: `deploy.sh` (`deploy.sh deepseek` says the DeepSeek job is retired, #1049). It submits `rational-trains/` and refuses uncommitted changes in what the image holds (`cloud-reviewer/`, `lib/`, `prompts/`, `settings.defaults.conf`): the image is tagged by the commit. In a pinned product it refuses a laid folder that is not the pin's release ([From a pinned release](#from-a-pinned-release-2754)) |

### Where the prompts live, and how a product adds its facts (#1444)

**The words are data, in the system's folder: `rational-trains/prompts/`**,
one `.txt` file each, read by `rational-trains/lib/prompts.mjs` from the
tool's own tree, never from the checkout under review. A prompt names a slot
as `{{name}}`; filling it refuses a slot with no value and a value with no
slot, so a renamed slot fails instead of reaching a model.

| file | what it is | who fills it |
|---|---|---|
| `review/boundary.txt` | what a reviewer never reads (#948, #1443); `{{system}}` names the system's `skills/` and `instructions/` **of the checkout under review**, never of the reviewer's install (#81): `rational-trains/` in a product, nothing at the system's own root, where they are the code under review and stay readable | `lib/prompt.mjs`, `boundaryFor(reviewedSystemFolder(checkout))`, which every reviewer passes to `buildPrompt` as `rt` |
| `review/role.txt` | the reviewer's role; `{{product}}` is the product's sentence | `buildPrompt` |
| `review/task.txt` | the task; `{{calibration}}` is a step the product adds, `{{example}}` the format example's `File` line and quote | `buildPrompt` |
| `review/example-finding.txt` | the system's own format example, for a product that adds none | `buildPrompt` |
| `review/read-only-tools.txt`, `review/no-tools.txt` | what a reviewer with read tools, or with none, is told (#466, #847) | `buildPrompt` |
| `train/focus.txt` | the focus of a train-wide review (#987) | `trainFocus`, `lib/train-run.mjs` |
| `train/release-focus.txt` | the focus of the release PR's review at the close-out, its commits after the train's last merge (#2117) | `resolveRelease`, `codex-train.mjs` |
| `conductor/start.txt`, `conductor/plan.txt` | the conductor's start prompt (#832, #1443, #1070) | `conductorCommand`, `train/dispatch.mjs` |

`lib/prompt.mjs` keeps the assembly: the blocks, their order, the fences
(`fence`, `filesBlock`, `buildPrompt`).

**The system's prompt names no product.** What it said of the first product (the product
sentence of the role, the blind spots, the P1 calibration with the
session-replay policy, the example path) is the **product's addition**: its
facts page, named by `RT_REVIEW_FACTS` in `rational-trains.product.conf`
(the first product's facts for the reviewers' prompt are its page `reviewer-facts.md`).
Each `## Product`, `## Blind spots`, `## Calibration` and `## Example finding`
section holds one fenced `text` block, put byte for byte into its place; a
section left out leaves the system's prompt alone there (no product sentence,
no `<known_blind_spots>`, no calibration step, the steps renumbered, the
system's example). A product with no `RT_REVIEW_FACTS` gets the system's prompt
alone.

**The facts are read at the review's base commit, never at the head under
review** (`reviewFacts(repo, base)` in `lib/prompt.mjs`, through
`reviewFactsAt` in `rational-trains/lib/product.mjs`): the `RT_REVIEW_FACTS`
line and the page both, from git. Every reviewer passes its own base: the
merge base with the target branch for an open car (`claude-pr.mjs`,
`gemini-direct.mjs`, `codex-pr.mjs`), `--base` in the Gemini job, merge^1 for
a merged car at the close-out (`codex-train.mjs`, `deepseek-train.mjs`). So a
pull request cannot change what its own review is told. `buildPrompt` takes
the facts as a required argument (`null` for none): a reviewer that forgot
them fails, never reviews without them. A page the line names that the base
lacks, a path that is not plain, or a facts block that would close a block of
the prompt stops the review naming it. Only that one line of the product's
file is read at the base: its other keys are its own checkout's loader's to
check, so an image older than the commit it reviews is not stopped by a key
added since.

`test/prompts-1444.test.mjs` holds every reviewer path's prompt, the train
focus and the conductor's start to the code that built them before the move,
byte for byte (`test/fixtures/prompt-before-1444.mjs`,
`texts-before-1444.mjs`), the Gemini image's prompt included; and no file of
`prompts/` names the product: not its name, a folder of its side of the tree
(`promptProblems` in `rational-trains/lib/boundary.mjs`), its policies or a
line of its facts.

### The gate: what a quote proves, and what it does not

A finding is kept only when every line of its quote is in the cited file, in
order. A wrong or missing line number, or a wrong directory with a unique file
name, is **repaired**, not punished. Replay 2 lost three real findings to a
missing line number before this rule.

A run that did not review does not pass, whatever it reports:
- it fails when it opened **none of the changed files**, and the result names
  each changed file it never opened (`unreadChanged`). The changed files the
  gate counts are the diff's included files that exist at the head, so a
  renamed file counts under its **new path**; its old path is gone and is never
  a read (#1317). For Sonnet and the agentic DeepSeek (`claude-pr.mjs`), since
  #1380 that count is **the PR's changed source files**: every file the diff
  filter keeps, whether its diff was inlined or cut by the size cap (named in
  `<also_changed>` as "cut for size or no text change"). It is
  `changedReads` in `lib/check-quotes.mjs`, the one definition, and the car
  report's "changed files read: X/Y" shows it. Before, only the inlined files
  counted, and a split PR's new modules, whole-file adds the cap cuts, were
  read for nothing: on #1379 (51 changed files) the gate counted 17 and
  credited Sonnet with 9, where its recorded stream opened 32 of the 40
  changed source files (`test/read-gate-moves-1380.test.mjs` replays it).
  Still not counted: the files the filter skips (test fixtures and
  snapshots, docs, bookkeeping),
  binaries and deleted files. Gemini's job (`review.mjs`), the toolless
  harness (`lib/direct.mjs`) and the close-out's Codex (`codex-train.mjs`)
  still count the inlined files only;
- an answer with no findings passes only when it says `NO FINDINGS`;
- a critical finding the gate cannot check fails the run, and so does one
  about a file the change deleted;
- a `[P0]` or `[P1]` outside any finding fails the run as a claim the parser
  did not read, **unless its own clause denies it** (#971): "I found no [P1]
  or [P2] defect" and "no defect meets the [P1]/[P2] bar" are the correct way to
  report nothing, and both of Sonnet's reviews of #969 were failed for them.
  A denial reaches only to the next punctuation or turn ("no tests, but
  money.js is a [P1]" is a claim), and a new statement after it ("no doubt
  that this is a [P1]") is a claim too (`claimsCritical`, `lib/check-quotes.mjs`).
  The Gemini job reads the change once it is redeployed (`deploy.sh gemini`);
  Sonnet and DeepSeek read it from the checkout;
- the checkout must hold the commit under review, unless the brief names
  another one on purpose (`--allow-other-checkout`, which the job passes for
  the #402 replays).

The gate stops **invented code**: `bucket.byTicker.get(...)`, a `valuePLN`
field, a "Cash" stream. Each of those came with a confident `file:line`. The
gate does **not** stop wrong reasoning about **real** code. In one cloud run of
#388 it kept two P1s whose quotes were genuine and whose claims were false.

Hence the two rules for whoever reads a review:
- every kept finding is verified before anything is fixed;
- a Gemini `FAIL` does not block a car by itself.

Run-to-run variance is high: the same brief gives a different set each time.

### The prompt's `@`s, and a heap that ran out (#1327)

Gemini CLI reads the prompt as a user message, and in a user message every
`@word` is a file reference. One it cannot find at the checkout's root it
searched for over the whole checkout, `**/*word*`, once per occurrence, and
read the first match into the prompt. A diff that adds JSDoc carries hundreds
(`@param`, `@type`, `@returns`, and every hunk's `@@`). PR #1326's prompt had
927 and PR #1330's 1,124, where #1321 and #1322, reviewed fine the same morning,
had 345 and 285. All four runs on #1326 and #1330 died 25 s in, before the
model was asked anything, with V8's `JavaScript heap out of memory` at 1041 MB.
That is the default heap of a Node in the job's 2 GiB: `review.mjs` sets
`GEMINI_CLI_NO_RELAUNCH` (so the CLI never relaunches itself with half the
memory) and passes no `NODE_OPTIONS`.

Measured with the job's CLI (0.62) at that heap, on #1326's prompt: 28.7 s and
1.19 GB resident with the search on, **1.6 s and 261 MB** with it off. #1330's
died locally as it did in the cloud, and took 3.8 s and 272 MB with the search
off. So `gemini-settings.json` sets
`context.fileFiltering.enableRecursiveFileSearch: false`. The setting governs
only that search, and the CLI's @-completion in the interactive UI. The model's
own `glob`, `grep_search` and `read_file` tools are unchanged.

What is left: an `@path` that names a real file or folder at the checkout's
root is still read into the prompt, and a folder whole. No diff so far has had
one: `@mui/material`, `@acme/app` and `@@` name nothing there.

The heap is not raised. With the search off a review starts at about a quarter
of it. A larger V8 heap in a 2 GiB container would trade a clean V8 abort,
which leaves a verdict line, for Cloud Run's kill of the whole container,
which leaves none.

**A heap that runs out says so.** `heapOutOfMemory` (`lib/stream.mjs`) reads
V8's message in the CLI's stderr. The gate then reads `FAIL (out of memory:
Gemini CLI's Node heap ran out at 1041 MB, killed by SIGABRT, ...)` instead of
`FAIL (killed by SIGABRT, no result event, empty answer)`. The stderr tail
drops V8's native stack frames, which had pushed the `FATAL ERROR` line out
of #1330's tail. Such a run is not retried: the same prompt dies the same way.

### Each run names its repository (#1645)

The job `gemini-reviewer` is one for every deployment in the project, and it
used to learn its repository once, at deploy time (`deploy.sh`: `REPO` on the
job). A second deployment's car would have been reviewed against the first product's tree,
and redeploying the job for the other repository would have broken the first product's
reviews. So:

- **`cloud-run.mjs start`** of every deployment overrides `REPO` for that
  execution, with its own owner/name (`RT_REPO_OWNER`/`RT_REPO_NAME`), and its
  printed line carries it as `repo`. The first deployment's too (the first product's, no
  `RT_DEPLOYMENT`, since #1049): a job a named deployment recreated carries
  that deployment's `REPO` as its default, which no first deployment's run
  may take. An execution override of `REPO` works on the image deployed
  before #1645 too: its entrypoint already read the variable.
- **`entrypoint.sh`** refuses a run whose `REPO` is empty or not owner/name,
  before anything is cloned, rather than guess; the start line names the
  repository it clones (`"repo"`), and the clone and the PR comment use it.
  `cloud-run.mjs` hands it the clone's and the comment's addresses in the
  brief (`cloneUrl`, `commentUrl`, #2919). `lib/job-addresses.mjs` takes them
  only where they are a registered host's own for that repository, since the
  job's token goes to both: whoever may start the job may not read the token.
  A brief with neither, by hand or from an older release, goes to GitHub.
- **`deploy.sh`** from the first deployment's checkout puts that deployment's
  repository on the job, as before. From a named deployment it **keeps the
  job's own `REPO`** (read before the deploy, like `REVIEW_MODEL`; a failed
  read stops it) and says so: the job's default stays the first deployment's,
  and only a job that does not exist yet takes the named deployment's.
- **`quality/gemini-runs.mjs`** files each run under the repository it
  reviewed. The journal's writer stamps the writing deployment's repository on
  every row (#1638), so each deployment writes only its own runs (`ownRun`), by
  the start lines' `repo`: a named deployment the runs naming its repository,
  the first deployment those and the runs naming none (the job's default, its
  own). While no other repository has a run, that is every run, and the first product's
  rows stay what they were. The image before #1645 logs no `repo`, but it does
  log the execution's label, and a named deployment's label starts with its
  repository (`owner/name PR 7 ...`, `executionLabel`), so its run is never
  filed under the first deployment, before the redeploy either (`labelRepo`).

What stays a person's step: **redeploying the job** after the train's release
(`rational-trains/cloud-reviewer/deploy.sh gemini` from a worktree of `main`,
in manual mode, keeping the job's `REVIEW_MODEL`), so a run refuses a missing
repository and names the one it clones. And **the reviewer token's reach**: `github-reviewer-token`
must be able to read and comment on the second deployment's repositories, a
GitHub setting granted by the owner; a run whose token cannot reach its repository
fails at the clone, loudly, never a review of the wrong tree.

### The updater redeploys the job, and the newest version owns it (#951)

The redeploy after a release is no person's step any more: `update.mjs`, a
person's command, runs the installed copy's `cloud-reviewer/job-sync.mjs`
once its machine step and health check have passed
([Updating](/docs/designs/updating.md#the-shared-gemini-job-follows-the-newest-release-951)).
Every deployment of a project shares the one job, so:

- **The job says what it runs.** `deploy.sh` labels it `rt-version`
  (`v<VERSION>` spelt `v0-7-26`, #943's version tag) and `rt-inputs`, the
  first 16 hex of a SHA-256 over `git ls-tree -r -z HEAD` of `image_paths`
  (`job-sync.mjs --inputs`, which reads the list from `deploy.sh` itself), less
  every entry `git archive` leaves out (`export-ignore`, the system's `test/`
  folders, which a copy never has, #1049): the same in the factory and in a
  product's copy of one release, and in a pinned product (below).
- **An ownership record** in the locks bucket, `jobs/<region>/gemini-reviewer.json`:
  `installed` (`version`, `inputs`, `deployment`, `at`) and `pending`, the
  same with the operation and a deadline. Every write is conditional on the
  generation read; a 412 is a lost race, skipped and said.
- **One operation at a time**, under a lease of its own,
  `jobs/<region>/gemini-reviewer.lease.json`: ten minutes, renewed every two
  while `deploy.sh` runs, released at the end; a run that finds it held skips
  and names the holder. The lifecycle is the lanes' own (`claimObject`,
  `renewObject`, `releaseObject` in `train/lease.mjs`, on `gcsStore`).
- **Under the lease:** a pending claim first. Before its deadline (the deploy's
  45-minute bound and 15 minutes for a remote deploy still landing) the run
  skips; after it, the job's labels decide: they match, and the claim is
  recorded installed; they do not, and it is dropped. Then the newer of the
  record's version and the job's own label owns the job: an older copy skips,
  the same version and inputs deploy nothing (a missing record is written),
  anything else records `pending`, runs `deploy.sh gemini`, reads the labels
  back, and records `installed` only when they match. A deploy whose labels
  do not read back exits 1 and keeps the earlier claim. One stopped before it
  ended (its 45-minute bound, or a signal to `job-sync.mjs`) also keeps its
  `pending` claim until the deadline, since a job deploy it sent may still
  land (#1049); `deploy.sh` runs in a process group of its own, and the stop
  ends the whole group, `gcloud` with it.
- **A downgrade** is `job-sync.mjs --downgrade --to v<this copy's version>`, by
  hand, once every deployment that reviews through the job is ready for it.
  `--dry-run` reads and says what it would do, taking no lease and writing
  nothing. With `RT_GCP_PROJECT=none` it reads "no cloud job".

#### From a pinned release (#2754)

In a product with a `rational-trains.pin`, git ignores `rational-trains/`, so git can say nothing about the image's inputs. There
they are read from the laid folder, and only once it passes
[the check against the pin's manifest](binary-install.md#how-a-release-is-laid-2749).

- **One release has one `rt-inputs`** in the system's repository, in a committed copy and in a pinned product: each laid file's git
  blob id and mode are computed from the file and joined as `git ls-tree` prints them. So two deployments of one release never
  redeploy the job over each other. The mode is the file's executable bit, which a lay sets and the check does not read.
- **An empty list of inputs is an error** in every layout, and names the folder: it is never hashed.
- **`deploy.sh` asks `job-sync.mjs --clean`** before its first `gcloud` call. Just before the upload it reads the answer and
  the hash again, and stops where either moved, as by a commit made meanwhile. Each layout has its
  own answer:

  | The system is | The deploy stops on | The image gets `v<VERSION>` where |
  |---|---|---|
  | the repository itself | an uncommitted change in the inputs | the inputs are those of the tag `v<VERSION>` |
  | a committed copy | the same | the inputs are those of the tag `rt-v<VERSION>` |
  | a pinned release | a laid file that is edited, added or missing, anywhere in the folder, by its path; or an uncommitted change of the pin | always: its inputs are the release's |

- **The tags stay as they were** (#943): the commit's tag is the product's own HEAD, and a version that is published already is
  deployed by its digest, never built again.
- **A stopped deploy is put right** with `rt lay`, which writes the release's files again.

### Safety

- **The GitHub token is kept from the model by what the model can do, not by
  `unset`.**
  - It comes from Secret Manager into the entrypoint and is moved into an
    unexported variable before Gemini starts.
  - It is stripped from the clone's remote URL; the reflog keeps no copy,
    because git anonymizes the clone URL there (verified on PR #471).
  - A full clone, not a partial one: a lazy blob fetch would need the token for
    the whole run.
  - It does stay in the container's starting environment, `/proc/1/environ`,
    as in any container (#467 close-out review). Gemini cannot get there: its
    only tools are file reads, and Gemini CLI refuses any path outside the
    workspace or matched by `.gitignore` (verified in 0.62's source). That is
    why the CLI version is pinned, and why Codex, which has a shell, does not
    run in this job.
- **A local run** of `review.mjs` (the fallback when the cloud is out) is
  guarded the same way. Gemini's reads refuse the gitignored `.env` and
  Supabase token file in a working worktree. A fresh worktree
  (`git worktree add --detach`) is still the safer place for it.
- **Gemini's tools are an allowlist of file reads** (`gemini-settings.json`):
  no shell and no web. A prompt injection inside a diff therefore has nothing
  to run and nowhere to send anything. This was verified: asked to run a
  command, it answered `NO_SHELL`.
- **Read-only by construction, not by request.** `--approval-mode plan` alone
  is not read-only headless in Gemini CLI 0.62 (`exit_plan_mode` switches to
  YOLO). So `review.mjs` gives Gemini a private HOME holding the allowlist, an
  allowlisted environment, a hard kill at the timeout and a pinned CLI version.
  It refuses a checkout carrying Gemini workspace config, and a run that used
  any tool outside the allowlist fails.
- **Service accounts:**
  - `gemini-reviewer` runs the job. It holds only `aiplatform.user` and read
    access to the one token.
  - `deepseek-reviewer` ran the DeepSeek job (#891), retired by #1049. It
    holds no project role at all: only read access to its two secrets,
    `deepseek-reviewer-key` and `github-reviewer-token`. It is removed by
    hand with the job and the secret
    ([#1049](#deepseek-with-tools-on-every-call-the-toolless-runner-retired-1049)).
  - `reviewer-builder` builds the image. It can read the build bucket, push
    to the runner's repository (`RT_RUNNER_REPOSITORY`) and write logs. The organization gives the default
    compute account no roles, and it was not widened.

### Where to look

- Runs: Cloud Console → Cloud Run → Jobs → `gemini-reviewer` → **Executions**
  (the project's region, `RT_GCP_REGION`). Each execution carries a
  `REVIEW_LABEL` such as "PR #388 (#402 replay)". Its **Logs** tab has the start
  line, a heartbeat each minute and the JSON result; a failed run's result
  carries `stderrTail`, the reason Gemini gave.
- DeepSeek's runs before #1049: the same place, the job `deepseek-reviewer`,
  until it is removed. Since #1049 a car's DeepSeek review is a local run, its
  result under `~/.cache/rt-reviews/deepseek_agentic-<N>/`.
- Builds: Cloud Build → History (europe-central2).
- **The reviews' cache on this machine** (#1637): every result, the Gemini
  job's start marker and verdict, the triage's verdicts and a train's
  train-level reviews are under one folder, built in one place,
  `reviewsDir()` in `rational-trains/lib/reviewers.mjs` (four files built it
  by copy before). It is `~/.cache/rt-reviews` for the first deployment.
  Its files are keyed by PR and train number, and two
  repositories' PR #5 would read each other's review, so a second deployment
  on the machine (`RT_DEPLOYMENT`, [Train
  dispatcher](train-dispatcher.md#two-dispatchers-on-one-machine-1636)) keeps
  its own, `~/.cache/rt-reviews-<deployment>`. A test fails any other file
  that builds the folder's name.
- **Every machine-local cache is named the same way** (#453): `cacheDir()` in
  `rational-trains/lib/files.mjs` gives `~/.cache/rt-<what>[-<deployment>]` for
  `cloud-test` (the wrapper's run records), `cloud-e2e` (the e2e selection and
  run), `quality` (the status refresh's stamps, the session-usage cache) and
  `reviews`. For one release a machine whose new folder is absent keeps using
  the old name's (`ratio-<what>[-<deployment>]`, `OLD_CACHES`), so a review or
  a run in flight at the update is not lost; #496 retires the old names. The
  old folders are never moved or deleted.
- For a car: the review comment on its PR. The session that ran it adds a
  second comment with the triage, one line per kept finding: real and fixed, or
  false and why (`rational-trains/skills/train-review`).

### Running one by hand

**A runner that refuses exits 1, and its last line says so** (#971):
`claude-pr: no review ran (exit 1)`, the same for `codex-pr`,
and `cloud-run: no review was started (exit 1)` for a `start`. The usual refusal
is a checkout that is not the PR's pushed head (run it from the car's own
worktree, after the push). Read that line, or the exit status of the runner
itself: never the status of a pipe. On 2026-10-14 `claude-pr.mjs --pr 969 ...
2>&1 | tail -20` exited with tail's 0 while the runner had refused, and a review
that never ran was nearly taken as a pass. The runners also start through a
symlink or from a path with a space (`lib/main.mjs`, `isMain`): the guard they
had before compared a URL with a path and, there, ran nothing and exited 0.

For a PR:

```bash
node rational-trains/cloud-reviewer/gemini-agy.mjs --pr <N> [--focus "..."]   # in Antigravity here (#2096): the verdict, as JSON
node rational-trains/cloud-reviewer/cloud-run.mjs start --pr <N> [--focus "..."]   # the job, until it is retired: prints the execution
node rational-trains/cloud-reviewer/cloud-run.mjs wait <execution>                 # the verdict, as JSON
```

For any other brief, write one (the fields are at the top of `entrypoint.sh`), then:

```bash
gcloud run jobs execute gemini-reviewer --project <project> --region <region> --async \
  --update-env-vars "BRIEF=$(base64 -w0 brief.json),REVIEW_LABEL=PR 465 by hand"
```

`REVIEW_LABEL` must not contain a comma: `--update-env-vars` splits on it.
The same review runs locally, without the job, as
`node rational-trains/cloud-reviewer/review.mjs --repo . --base origin/main --head HEAD --out <dir>`
on a clean checkout. It needs Application Default Credentials for
the project.

DeepSeek by hand (with tools, the only DeepSeek since #1049):

```bash
node rational-trains/cloud-reviewer/claude-pr.mjs --pr <N> --reviewer deepseek                     # with tools, through its Anthropic-format endpoint (#1020), on the local key
```

Kimi by hand (#1708), the same way, on its own key file and rates file:

```bash
node rational-trains/cloud-reviewer/claude-pr.mjs --pr <N> --reviewer kimi
```

After a change to `rational-trains/cloud-reviewer/`, commit it, then
`rational-trains/cloud-reviewer/deploy.sh` rebuilds the image in Cloud Build and updates
the Gemini job. A job
keeps running the image it was last deployed with: a merge deploys nothing.

Codex by hand runs read-only, with the prompt on stdin, through the wrapper
that writes its journal row (#292; a bare `codex exec` records nothing):
`node rational-trains/cloud-reviewer/codex-run.mjs --review --cwd <worktree> < prompt.txt`,
or `--grill <train>` for a plan's grill
([Quality metrics](quality-metrics.md#codexs-whole-spend-grills-and-ad-hoc-reviews-their-scope-and-the-weekly-cash-292)).

## The train close-out: Codex over the whole train

Gemini reviews every car. Codex reviews the whole train once, when its last
car has merged, before any migration is applied (#467). It reads with more
depth and costs real money when it reviews each car; one pass per train is
cheaper. It uses the OpenAI Platform key the box already has
(the owner, 2026-10-05), or a ChatGPT plan the operator logged Codex in with
([How Codex is billed](#how-codex-is-billed-a-chatgpt-plan-or-the-platform-key-290)).

`rational-trains/cloud-reviewer/codex-train.mjs --train <train issue> --from <sha> --to <sha> --post <issue>`
(or `--prs 459,460`) writes one brief per PR of the train. `--to` is the
train's last merge, never a moving `origin/main`. Only merge-commit PRs: a
range holding a squash or rebase merge is refused, not half-reviewed. Each brief:
- is the PR's own diff (`merge^1..merge`), migration SQL included;
- is reviewed at the train's END state, because later cars may have changed
  the code, and the close-out judges what is live;
- uses the same prompt and quote gate as Gemini, so a Codex finding is checked
  against the real code too.

Three PRs run at a time. A finding needs a read: a run whose commands named
none of the changed files fails, as Gemini's does. On the close-out issue it
posts a summary table and, per PR, each finding's severity, title and place.
**Never Codex's full text**: that stays in the local report for the triage. The issue template
(`.github/ISSUE_TEMPLATE/train-close-out.md`) lists what comes after: triage,
migrations, Supabase functions, email templates, the report.

**The run is recorded against the train** (#986), through
`rational-trains/quality/train-reviews.mjs`, the one entry point every train-level
reviewer calls (DeepSeek's `deepseek-train.mjs` from #987 too). `--train` names
the train; without it, the train is the one the PRs' car issues are
sub-issues of, and PRs that name none, or two, stop the command before
anything is paid for. Each finding gets an id unique in the train (`C1`, `C2`…;
a dropped critical claim `CD1`), shown on the close-out issue beside its
severity, title and place. The triage gives its verdicts by those ids,
`node rational-trains/quality/train-reviews.mjs --train <N> --verdict C1=real:<note> --verdict C2=false:<why>`,
and every run of the train is written to the journal again with them: the
same fields as a car's review, on the train's row
([Quality metrics](quality-metrics.md#train-level-reviews-recorded-against-the-train-live-since-986)).
`car-report.mjs --train --issue <train>` shows the train-level reviews in a
section of their own, beside the cars' table and never added into it.

**Why it runs locally, not as a Cloud Run Job.** Codex has a shell; Gemini has
only file reads. In a job holding the GitHub token, a prompt injection in a
diff could have Codex print `/proc/1/environ`, where the container's starting
environment keeps the token after the entrypoint unsets it. Locally there is no
GitHub token to hand it. What still separates Codex from the box's secrets:
- Codex runs read-only (`codex exec -s read-only`);
- it runs in a fresh worktree at the train's end, so nothing gitignored is
  there: no `.env`, no Supabase token;
- its environment is cut down to PATH, HOME, its own key (none on a ChatGPT
  plan, but on its one retry after the plan's limit) and the locale, and the
  commands it starts get no `*KEY*` variable
  ([the retry](#when-the-plans-limit-ends-a-run-one-retry-on-the-platform-key-291));
- anything secret-shaped is scrubbed from what is written, and what is posted
  is only titles and places, with any long encoded-looking run redacted.

**What that does not stop.** Read-only still reads. Codex can read this
machine's files outside the checkout, the operator's credentials included, and
a prompt injection in a diff could ask it to. It could then hide one, encoded,
in a finding's text (#467 Codex). That text is never posted by the runner. It
reaches the issue only through the triage, which reads it first and writes its
own words. A job with no developer credentials anywhere near it would close
this for good; that is a follow-up, not this car.

**Cost** is reported in tokens, and priced request by request from the
[rates catalog](quality-metrics.md#the-rates-catalog-what-each-model-costs-2594) or
this machine's `~/.config/codex-rates.json`: an invented rate that looks
authoritative is worse than none.

**The close-out's cost follows the cached-input price** (#2148). Most of a
close-out review's input tokens are cache hits, and the share rises with the train's size:
72% at 162K input, 90% at 1.2M, over the five stored `codex-train` runs of
2026-10-13. The run sends one brief per PR over the same repository context.
Moving Codex to a model with the same input price but half the cached price
cut those runs by 14%. So a per-car cost comparison, measured on
single-request runs that report no cache, never carries over to the close-out.
The same holds for every close-out reviewer that sends many requests over a
shared prefix (DeepSeek and Claude below), and for Codex's review of the
release PR (`codex-train.mjs --release`, #2117), priced by the same `costOf`.

### DeepSeek beside Codex at the close-out (#987)

The owner, 2026-10-14: DeepSeek per car behaves well, and its one verified real
finding on train #702 was one nobody else found, which is the figure #773
measures; and Codex runs on the OpenAI Platform key, where the first product's spend is
visible to his colleagues, while DeepSeek is his own account. So DeepSeek reads
the whole train too, beside Codex, and the two are compared on **unique
verified real P1/P2**. **Nothing is switched off**: whether Codex stays is
decided after two trains of both (#970 and #940), not by this car.

`rational-trains/cloud-reviewer/deepseek-train.mjs --train <issue> --from <sha> --to <sha> --post <issue>`
(or `--prs`) takes Codex's arguments and does what Codex's run does, through
the same code (`lib/train-run.mjs`, which `codex-train.mjs` now uses too): the
same range rules, **one brief per PR** of its own diff read at the train's end
state, never the whole train in one prompt (Codex's input over the four PRs
of #702 was more than any context holds), the shared prompt and quote gate, the
record against the train, and the close-out comments with titles and places
only.

**How it reads: with tools.** Each brief is reviewed by DeepSeek V4 Pro through
the agentic harness of #1020 (`claude-pr.mjs`'s runner, reused, not copied):
Claude Code headless against DeepSeek's Anthropic-format endpoint, Read, Grep
and Glob only, in a fresh worktree of the end state, the child environment
built from nothing (no Anthropic credential ever reaches DeepSeek), the key
from `~/.deepseek/auth.json`. Not the toolless harness: the defect a train
review exists for, #702's car #871 adding a guard whose assumption another
car's sign-out broke, is in no single PR's diff, and a reviewer handed one PR's
files cannot open the other car's. Its result counts the files it opened beyond
the PR's own (`otherFilesRead`). **The comparison is therefore of two reviewers
with tools, not of two equal harnesses:** Codex reads with a shell, DeepSeek
with Read, Grep and Glob. The summary on the close-out issue says so, and the
train report's train-level section has a row **how it read** for each run.

**Recorded** as reviewer `deepseek_agentic` (the key #1020 gave DeepSeek with
tools; its findings `A1`, `A2`…), `harness = agentic`, `source =
deepseek-train`, through `recordTrainReview`. A finding at the place of one of
Codex's, on the same merge commit, is matched both ways, so neither is unique.
The scorecard's DeepSeek close-out pair (`deepseek_closeout_*`) reads
`deepseek_agentic close-out`
([Quality metrics](quality-metrics.md#the-scorecard-one-row-of-figures-per-train-663)).

**Priced** as a car's DeepSeek review is (`priceAgentic`), each brief
by its own start: off-peak, or peak at twice the price (01:00–04:00 and
06:00–10:00 UTC on weekdays; in Warsaw 03:00–06:00 and 08:00–12:00). The
summary says `priced at off-peak`, or the mix, and the train section has a
**priced at** row: a close-out that slips past 03:00 Warsaw on a weekday pays
double, which is worth a line in the retrospective. The CLI's own figure,
Anthropic's list price for the alias, is kept as `cliListCostUsd` and never
summed. DeepSeek's endpoint ignores `cache_control` but caches by itself: the
spike on #988 read most of its input tokens from its cache, so the
per-PR shape stays affordable on this route too.

**Its timeout is an hour a brief** (#1020's): one agentic car review took
26 minutes at peak. Three briefs run at a time (`--parallel`). A brief that is
no review (a refusal, a timeout, an empty answer) is its `FAIL` in the table,
and the others go on.

**It never holds the release** (`.github/ISSUE_TEMPLATE/train-close-out.md`,
step 1): it starts beside Codex; a run that fails is said and not run again;
one still out when the triage is done is triaged when it lands, and a real P1
or P2 it finds then is a follow-up fixed before the train closes, as Gemini's
late reviews are on a car.

### Claude at the close-out (#184)

The owner's decision 7 (2026-11-02): a car is reviewed by Sonnet at high effort, a
train at its close-out by **Opus 5.5 at xhigh**, and Codex only where its key
is. An installation with Claude access alone had no train-level reviewer.
`rational-trains/cloud-reviewer/claude-train.mjs --train <issue> --from <sha> --to <sha> --post <issue>`
takes DeepSeek's arguments and runs the same per-PR brief
(`lib/claude-train-pr.mjs`, which `deepseek-train.mjs` now calls too), with
Sonnet's environment: the operator's own Claude login and
`CLAUDE_CONFIG_DIR`, never an `ANTHROPIC_*` variable. Its model, effort and
timeout are `RT_CLAUDE_TRAIN_MODEL`, `RT_CLAUDE_TRAIN_EFFORT` and
`RT_CLAUDE_TRAIN_TIMEOUT_SECONDS`; two briefs run at once (`--parallel 2`),
since three Opus briefs at xhigh eat a 5-hour window. Its cost is the CLI's
figure, at API prices on the subscription, as Sonnet's.

**One post per run** (#1108): the posted summary ends with a hidden key, the
reviewer and the train's end commit (`postMark` in `lib/train-run.mjs`). A
second start of `claude-train.mjs --post` that finds it runs nothing, and a
finish of any close-out reviewer that finds it records and posts nothing
again: on a rehearsal train a background start that printed nothing was
started again and both posted, its one finding as L1 and L2.

**Recorded** as reviewer `claude` (findings `L1`, `L2`…, since C is Codex's
and P would read as a severity), `source = claude-train`. The registry marks
it `trainOnly`: it is in every by-key lookup and in `REVIEWER_KEYS`, never in
a car's lists (`CAR_KEYS`, the car report's columns, `v_cars`, a car's
**Reviewers:** line), and it has no scorecard pair yet (that needs a view
deployed by hand). The ride's order (`RIDE_ORDER`) ends with it, so the train
status's **Cost so far** pays for its close-out, with no column (#251). It runs only where `RT_CLOSEOUT_REVIEWERS` names `claude`,
which the default does.

### Not started is not a dash (#987)

The owner saw dashes in train-watch and asked what they were. A dash was three
different things: a reviewer nobody started, one that ran and was never
collected, and one with nothing to say. On train #972 DeepSeek was never
started on 3 of 6 cars, and the train report then priced it at 0% precision on
half a sample; on #988's car 1 it ran, held a real P2, and was read only after
the car had merged. So, for the non-gating reviewers (Gemini, DeepSeek with
either harness):
- **The car report** (`buildCar` reads each one's start marker for this head)
  shows the columns of the reviewers the car's round 1 starts in every round 1
  (its list, `DUE_IN_ROUND_ONE` where it has no line of its own; Gemini only
  where the list names it since #2096). One with no review of this commit says **"not
  started"** when no marker names this commit, and **"started, no result
  collected"** when one does and the run is no longer out. Its counts are
  dashes, never a 0 that reads as "found nothing". The retired toolless
  DeepSeek has a column only on the cars it reviewed. The report's data names the reviewers not
  started (`notStarted`), and the train report says **"0 (not started on
  N)"** beside the cars a reviewer reviewed.
- **The train's status comment** (`rational-trains/quality/ride.mjs`, which train-watch
  shows) says the same from the car's ride, on a car someone has reviewed: a
  non-gating reviewer with no round there reads **"not started"** (no
  `review_start` event), **"running"** (started, not landed), or **"in no
  round"** (it landed and no car report took it in). One that read the car
  only at the train's close-out (a row with no round, no ride of its own)
  reads **"close-out"**. A dash is left for a car nobody has reviewed yet, and
  for Codex, which reviews no car.

### Codex's model (#896)

- **`gpt-6.1-sol` from 0.5.15**, per car and at the close-out alike: one
  constant, `CODEX_MODEL` in `codex-train.mjs`, which `codex-pr.mjs` reads too,
  so the two cannot drift onto two models. `--model` still overrides it for
  one run. Train #849's close-out (0.5.14) was the last on `gpt-6-sol`.
- **The switch is two series, not a step.** Every review's row carries the
  model it ran on, and `v_reviewer_stats` and `v_reviewer_daily` group by
  reviewer **and model**
  ([Quality metrics](quality-metrics.md#reviewers-cost-per-real-finding-unique-findings-and-both-by-day-896)).
- **What the scripts read and what they do not.** `GSTACK_CODEX_MODEL` in
  `~/.bashrc` and `model` in `~/.codex/config.toml` set the interactive
  `codex` only. No train reads them, and no session changes them: they are
  machine-wide settings.
- **A model needs its rate first.** `costOf` records no cost for a model that
  neither the [rates catalog](quality-metrics.md#the-rates-catalog-what-each-model-costs-2594)
  nor `~/.config/codex-rates.json` prices, deliberately never $0. So a
  switch without a rate loses exactly the figure it is measured by, and the
  run would not say. Both scripts now say it on stderr before the review
  starts (`rateWarning`), and go on. `gpt-6.1-sol` was added there by hand on
  2026-10-13: input $2.00, cached input $0.10, cache write $2.50, output
  $10.00 per million tokens. That is `gpt-6-sol`'s list price with half its
  cache price. The cache-write rate is the owner's finding, not one a session read
  off the source page, and the file says so.
- **The car report's column is headed "Codex"**, with no model in it: a
  heading that names one would be untrue for the other.

### How Codex is billed: a ChatGPT plan or the Platform key (#290)

Codex runs on whichever login the operator gave it: `codex login` (a ChatGPT
plan) or `codex login --with-api-key` (the OpenAI Platform key). Discussion
#289 asked for the plan; until #290 the system could not tell the two apart
and labelled every Codex run `platform key`.

- **The login is read once per run**, from `codex login status`, for its
  kind only: `Logged in using ChatGPT` is a plan, `Logged in using an API
  key` is the key. The line names the key, so it is never printed or kept.
  Not logged in, the run stops and names both ways in.
- **Each run carries its billing**: `subscription` on a plan, `platform key`
  on the key. Any other status (workload identity, an access token, a line a
  later CLI words differently) is recorded as `platform key`, so cash is
  never under-reported, and the run's log says so.
- **A plan's run gets no OpenAI key.** A key in Codex's environment pays over
  the login (the 0.156 CLI reads `OPENAI_API_KEY`, `CODEX_API_KEY` and
  `CODEX_ACCESS_TOKEN`), so on a plan `OPENAI_API_KEY` is left out; the other
  two are never passed on either login. On the key, the command and the
  environment are exactly as before.
- **The billing goes with the run to the journal**: the per-head result,
  the car report's rounds and totals, the close-out record's per-PR entries,
  and both row writers (`result.billing`, else the registry's `platform key`
  for a run recorded before #290; today's login never relabels an old run).
  `cost_usd` stays the API-price figure either way. A subscription row is
  not To Pay, in the car summary and on the board.
- **Every cost label is the run's billing**: the car report, the train
  report, the close-out section, the car summary and the train status's
  "Cost so far" (its query groups by billing too). A total over runs of both kinds
  shows its parts: `$3.50 (subscription $1.25, platform key $2.25)`. The
  close-out's head keeps its total first, `~$3.5 (subscription)`, because
  the status brief reads the first `~$N` after "Kept findings:" as the
  total.
- **Before switching to a plan, the operator checks that it has no purchased
  Codex credits and no auto top-up.** A run past the plan's allowance would
  then spend cash recorded as `subscription`, and the repository cannot see
  it.

### When the plan's limit ends a run: one retry on the Platform key (#291)

OpenAI publishes no weekly limit for a ChatGPT plan, and a night of trains can
reach it (Discussion #289). Without a fallback, a review that hits it does not
run and the car waits for a person; the Platform key is kept for this.

- **The limit is the CLI's own error event, by its code or its sentence.** A
  plan's run that fails is a limit hit only when an `error` or `turn.failed`
  event of its JSON stream carries `usage_limit_reached` (the 0.156 CLI's
  code), or when that event's message (`message`, `error.message`) opens with
  "You’ve hit your usage limit", either apostrophe: the 0.166 CLI sends no
  code (#2745). `limitOf` in `codex-train.mjs` reads the whole stream for
  both. The CLI alone writes these events, so nothing the model writes spends
  the key.
- **Nothing else is a limit:** the sentence further inside a message or in
  another event, a message that only names the code, stderr, any other
  failure. It is not retried and fails as before, and so does a limit message
  that a later CLI words otherwise and sends with no code. On an API-key login
  nothing is retried.
- **The reset time is `resets_at` alone.** Without it the time stays unknown,
  never guessed from the sentence, which names no time zone.
- **One retry, the key in that child alone.** The key is read only then,
  through the settings loader (`OPENAI_API_KEY`, the environment's, else
  `rational-trains.env`'s), and set as `CODEX_API_KEY` in the retried
  `codex exec`'s own environment object: `process.env` and the saved login
  are never touched, and the key is never an argument, a log line or a file.
  With no key there is no retry, and the gate reads `FAIL (the plan's limit
  is reached, no fallback key)`, with the reset time when the stream gave one.
- **The model's own commands get no key.** Every invocation, on either login,
  passes `-c shell_environment_policy.exclude=["*KEY*"]`, so a command Codex
  starts inherits no `*KEY*` variable whatever the CLI's default; on the API
  key that is the only change to the command.
- **One row per review, never one per attempt** (`review_runs_latest` would
  count the review twice). `plan_limit_hit` is true when the plan's attempt
  ended on the limit, with or without a retry after it; `fallback` is true
  when the retry ran. `billing`, `cost_usd` and the tokens are the attempt
  that produced the review: the retry's on a fallback (`platform key`, a cost
  it did not report NULL, so To Pay counts it unknown), else the one attempt.
  `plan_cost_usd` holds the plan's attempt at API prices on a fallback row
  only, NULL when it reported no usage. Every cash reader (`v_cars`,
  `v_costs`, the car summary, the board's To Pay) reads the row as before:
  To Pay is the retry's cost alone. A plan's run with no limit hit carries
  both marks false; an API-key run and every other reviewer carry none.
- **The marks reach the journal on both paths**: `reviewPr`'s result,
  `modelStats` and the saved rounds for a car's review, the close-out
  record's per-PR entries for a train's, both row writers through
  `planColumns` in `quality/reviews.mjs`, which sends a column only when its
  mark is set. A rewritten verdict keeps them. `resets_at` goes to the run's
  log and its `result.json`, and the close-out's local report.
- **A table without the columns loses no row.** BigQuery refuses a whole
  request for one unknown field, so `recordLate` in `quality/record.mjs`
  sends a refused request once more without the late column the refusal names
  (`LATE_COLUMNS`: these three, and `cars.set_feature_flag`), as often as each
  new refusal names another, every late column only when it names none (#866),
  and says so on stderr; the inbox's station does the same. Every
  writer that sends review rows with others uses it: the car report's
  `review_runs`, `findings` and `car_events`, the close-out's run and its
  verdicts. The release's manual tail runs `quality/setup.sh --tables`; SQLite
  adds the columns itself.
- **One push per window.** The first fallback in a 5-hour window pushes one
  line through `train/notify.sh`; a marker file created exclusively in the
  reviews folder keeps the close-out's three parallel briefs, and any other
  process in that window, from pushing again.
- **A mixed close-out** (some briefs on the plan, some fallen back) keeps its
  total first and the parts after it, `~$8.1 (subscription $5.0, platform key
  $3.1)`, as #290 left it.

### Gemini's price, and the discount beside it (#896)

`rational-trains/cloud-reviewer/lib/gemini-rates.mjs` prices what `review.mjs` runs:
each model's list price, its SKUs and the day it was read are the
[rates catalog's](quality-metrics.md#the-rates-catalog-what-each-model-costs-2594), and the
**dated discounts** on it are the module's own. Gemini 3.1 Pro: $2.00 input, $0.20 cached, $12.00
output per million tokens, and $4.00 / $0.40 / $18.00 for a request whose
prompt is above 200k tokens, a tier that is per request and that no review of
ours has reached ([Quality metrics](quality-metrics.md#gemini-31-pro-above-200k-tokens-a-price-per-request-and-our-rows-are-right-974)).
Gemini 4 Argon (#974): $4.00 / $0.20 / $20.00 at any prompt size. A review's `costUsd` is always
the list price. A discount in force on the day the run ends is named beside
it (`discount`, `costEffectiveUsd`) and never folded in, so the day it ends
the factor stops applying and nothing else changes. A model with no price
gets no cost, never $0. Of the two discounts recorded, Argon's launch price
(half, 2026-10-14 to 2026-11-30) applied through 2026-11-30 and 3.1 Pro's
does not:
[Quality metrics](quality-metrics.md#the-list-price-and-the-discount-beside-it)
says why, and how to put one in force. The image copies `lib/` and
`quality/rates/` whole, so the job prices from the catalog every local reviewer
reads; like any change here, it reaches the Cloud Run Job at the next
`deploy.sh`. **The car report shows what was paid** (#1023): the effective cost
in each review's cost cell, with the list price beside it where a discount made
them differ (`$2.00 (credits; $4.00 at list)`), and the train report adds the
paid figures up. The owner had read twice what two Argon reviews cost. The
report's hidden data and `review_runs.cost_usd` stay the list price, the
figure every reviewer is compared by, and the views apply the discount
themselves.

### The model comes from the job: Gemini 3.1 Pro, after the Argon trial (#974)

**Which model the cloud Gemini reviews on is the job's `REVIEW_MODEL`**, the
way its time budget is `REVIEW_TIMEOUT_SECONDS`. `entrypoint.sh` passes it to
`review.mjs` as `--model`, and its first log line names it. **Unset or empty,
it is `gemini-3.1-pro-preview`**, the image's own fallback in `entrypoint.sh`:
the model the reviewer was built and measured on, and the system's default
(both are settings since #1442: [The reviewers' settings](#the-reviewers-settings-1442)).

- **`deploy.sh` sets it**, in the same `--set-env-vars` that sets the job's
  other variables, and reads it back from the job before it says it is done.
  A variable set on the job by hand alone would be gone at the next deploy,
  because `--set-env-vars` replaces the whole environment.
- **`deploy.sh` keeps the job's own model unless told otherwise** (#1442).
  Told is `REVIEW_MODEL` in the environment or in `rational-trains.env`; not
  told, it reads the job's `REVIEW_MODEL` first and deploys that, says so
  (`keeping the job's own REVIEW_MODEL`), and only a job with none gets the
  system's default. So a model switched on the job by hand stays switched,
  and a deploy for another reason (the conductor's after a release) never
  moves it: the #1022 trap, where a default in `deploy.sh` would have put
  Argon back on a job the owner had put on 3.1 Pro, stays closed. A model it keeps
  is checked for a price and HIGH thinking like any other. A job it cannot
  read (a login, a permission, the network; anything but "not found") stops
  the deploy before anything is built: read as "no model", it would put the
  default back.
- **Gemini 4 Argon was a trial for trains #970 and #988** (GA 2026-10-13,
  reached on the `global` endpoint the job already uses). **It is off since
  2026-10-15**, not for its per-token price but for what a car cost with it:
  several times a 3.1 Pro car, even after the discount. The owner put the job
  back on 3.1 Pro by hand that night, and `deploy.sh`'s default and
  `test/review-model-974.test.mjs` say 3.1 Pro since #1023, or the next deploy
  would have put Argon back (`--set-env-vars` replaces the environment). The
  cause was the harness, not the model:
  [the toolless harness](#gemini-in-one-request-the-toolless-harness-in-the-clis-shadow-1023).
  What the trial measured:
  [Quality metrics](quality-metrics.md#reading-the-argon-trial-train-970).
- **It thinks at HIGH, as 3.1 Pro does.** 3.1 Pro gets HIGH from Gemini CLI
  0.62's own alias chain (`chat-base-3`); 0.62 knows nothing of `gemini-4`, so
  Argon would fall back to bare `chat-base` and the model's default, MEDIUM.
  `gemini-settings.json` gives it an alias under `modelConfigs.aliases`, with
  `extends: "chat-base"` (temperature 1.0, as `lib/prompt.mjs` requires) and
  `thinkingLevel: "HIGH"`. **Both the `aliases` level and the `model` field are
  load-bearing, and each fails in silence**: without `aliases` the entry is
  ignored and Argon thinks at MEDIUM while the file looks applied; without
  `model` the run dies at its first call. No CLI pin moves and no image
  changes for it, and the CLI's built-in aliases stay (3.1 Pro keeps its HIGH).
- **Proving it, offline:** `node rational-trains/cloud-reviewer/thinking-probe.mjs` runs
  the pinned CLI the way `review.mjs` does, against a stand-in Vertex endpoint
  on 127.0.0.1, and prints what each request carried: the model it went to,
  the thinking level and the tools declared. No Google call, no model, no
  cost. Run it after any change to `gemini-settings.json` or to the CLI pin;
  the reviewer lane runs it too where the CLI is installed. On 2026-10-14:
  Argon and 3.1 Pro both HIGH, the four read-only tools and nothing else; on
  the settings before #974, Argon carried no level.
- **Proving it on a real review:** the first Argon review's `tokens.output`
  (`total − input`, so thinking included) against 3.1 Pro's ~30k.
- **A model needs two things before it reviews anything:** a price in
  the [rates catalog](quality-metrics.md#the-rates-catalog-what-each-model-costs-2594)
  (or its reviews are recorded with no cost) and its
  thinking level in `gemini-settings.json`. `deploy.sh` refuses a
  `REVIEW_MODEL` that lacks either before it builds anything (a typo would
  otherwise deploy in silence), and `test/review-model-974.test.mjs` holds its
  default model to both.
- **The car report names no model in Gemini's heading**, as with Codex since
  #896. Its `model` row says what each review ran on.

**Switching, and rolling back:**

| what | how | rebuild? |
|---|---|---|
| deploy the job, keeping its model | `rational-trains/cloud-reviewer/deploy.sh gemini` | yes (Cloud Build) |
| deploy it on another model | `REVIEW_MODEL=<model> rational-trains/cloud-reviewer/deploy.sh gemini` | yes |
| switch the model at once | `gcloud run jobs update gemini-reviewer --project <project> --region <region> --update-env-vars REVIEW_MODEL=<model>` (`--remove-env-vars REVIEW_MODEL` is 3.1 Pro) | no |
| make the switch stick | nothing: the next deploy keeps the job's own model (#1442) | no |
| change the default for a job with none | `REVIEW_MODEL=` in `rational-trains/settings.defaults.conf` (and `entrypoint.sh`'s fallback with it: a test holds them equal) | at the next deploy |
| see what the job runs | `gcloud run jobs describe gemini-reviewer --project <project> --region <region> --format=json`, `REVIEW_MODEL` under the container's `env` | no |

### The reviewers' settings (#1442)

**Every model, timeout, cap and file place a reviewer reads is a setting**,
read through the settings loader (`rational-trains/lib/settings.mjs`, #1440):
the environment first, then this developer's `rational-trains.env` (local),
then the product's `rational-trains.product.conf` (project), then the
system's `rational-trains/settings.defaults.conf` (system). A default lives
in one of those files and nowhere in the code, and
`node rational-trains/lib/settings.mjs --show` prints each value with its
level and where it came from. The reviewer's files read them through one
module, `lib/reviewer-settings.mjs`.

| variable | level of its default | default | what reads it |
|---|---|---|---|
| `REVIEW_MODEL` | system | `gemini-3.1-pro-preview` | `deploy.sh` (keeps the job's own unless told), `review.mjs` and `gemini-direct.mjs` without `--model` |
| `REVIEW_TIMEOUT_SECONDS` | system | `1560` (60 to 1740) | `deploy.sh` puts it on the job; `entrypoint.sh` |
| `RT_GEMINI_CLI_LINE` | system | `0.62` | `review.mjs`: the CLI line whose tool allowlist was verified (#464) |
| `RT_GEMINI_TIMEOUT_SECONDS` | system | `1800` | `review.mjs` without `--timeout`, `lib/direct.mjs` (`gemini-direct.mjs`) |
| `RT_TOOLLESS_MAX_PROMPT_TOKENS` | system | `400000` | `lib/direct.mjs`: the most one toolless request carries |
| `RT_SONNET_MODEL`, `RT_SONNET_TIMEOUT_SECONDS` | system | `claude-sonnet-5-6`, `1800` | `claude-pr.mjs` |
| `RT_SONNET_EFFORT` | system (a product's file may set its own) | `high` | the gate's review effort for a car with no `**Review effort:**` line (`train/settings.mjs` `reviewEffortOf`), and `claude-pr.mjs` without `--effort` (#185) |
| `RT_DEEPSEEK_MODEL`, `RT_DEEPSEEK_TIMEOUT_SECONDS` | system | `claude-opus-5-5`, `3600` | `claude-pr.mjs`, `deepseek-train.mjs` through it |
| `RT_DEEPSEEK_EFFORT` | system | `high` | `claude-pr.mjs --reviewer deepseek` and `deepseek-train.mjs` without `--effort` (#1492), through `lib/deepseek.mjs` |
| `RT_CLAUDE_TRAIN_MODEL`, `RT_CLAUDE_TRAIN_EFFORT`, `RT_CLAUDE_TRAIN_TIMEOUT_SECONDS` | system (a product's file may set its own) | `claude-opus-5-6`, `xhigh`, `3600` | `claude-train.mjs` without `--model`, `--effort`, `--timeout` (#184) |
| `RT_CLOSEOUT_REVIEWERS` | system (a product's file may set its own) | `claude` since #185 (before it `codex,deepseek`, which a product keeps with its own line) | `codex-train.mjs`, `deepseek-train.mjs` and `claude-train.mjs` first, through `lib/train-run.mjs` `closeoutOff`: one it leaves out exits 0 with `== <reviewer> at the close-out: off by RT_CLOSEOUT_REVIEWERS (…)`; the status brief shows each reviewer the list names, in its order, and any other whose review was posted (#1705, #185) |
| `RT_CAR_REVIEWERS` | system (a product's file, or `rational-trains.env`, may set its own) | `sonnet` since #185 (before it `sonnet,gemini,deepseek_agentic`) | `lib/reviewers.mjs` `carReviewers` first: the gate's default reviewers and the car report's round-1 columns (#1707, above) |
| `RT_DEEPSEEK_KEY_FILE`, `RT_DEEPSEEK_RATES_FILE` | system | `~/.deepseek/auth.json`, `~/.config/deepseek-rates.json` | `lib/deepseek.mjs` (`~/` is the user's home) |
| `RT_KIMI_MODEL`, `RT_KIMI_TIMEOUT_SECONDS`, `RT_KIMI_EFFORT` | system | `kimi-k3.1-pro`, `1800`, `high` | `claude-pr.mjs --reviewer kimi` (#1708): the model on every tier, the guard against a runaway bill, the effort without `--effort` |
| `RT_KIMI_KEY_FILE`, `RT_KIMI_RATES_FILE` | system | `~/.kimi/auth.json`, `~/.config/kimi-rates.json` | `lib/deepseek.mjs` by the provider's name (#1708) |
| `RT_GEMINI_SETTINGS` | system | `rational-trains/cloud-reviewer/gemini-settings.json` | named only: `review.mjs` copies the file from beside itself, `deploy.sh` checks it |

Any of them is overridden for this developer by a line in
`rational-trains.env`, or for one run in the environment (`RT_GEMINI_CLI_LINE`
and `RT_GEMINI_SETTINGS` by the environment alone: the line is a safety check,
and the image copies one settings file). A flag (`--model`, `--timeout`,
`--effort`) still wins for its run.

**The Gemini job's image holds the loader** since #1444 widened its build
context to `rational-trains/`: the Dockerfile copies the system's `lib/` and
`settings.defaults.conf`. The job's environment is its first level:
`deploy.sh` resolves each of `IMAGE_VARIABLES` (`rational-trains/lib/env-names.mjs`)
where it runs, a developer's override included, and puts it on the job; a
variable the job lacks is the image's own system default, from the same
commit as its code, never a value written in the code. The image reads no
product's file and no developer's from disk. (Before #1444 the image held
`cloud-reviewer/` alone, and a missing variable stopped it naming
`deploy.sh`; `lib/reviewer-settings.mjs` still does so for a copy of that
folder alone.)
`entrypoint.sh`'s two fallbacks (`REVIEW_MODEL`, `REVIEW_TIMEOUT_SECONDS`) are
the image's own copies of the system's defaults, for a job whose variable was
removed by hand, and `test/settings-readers-1442.test.mjs` holds them equal.

The CI's and the release queue's, by the same loader: `RT_STATIC_LIMIT_MS`
(`ci/static/run.mjs`, 120000), `VITEST_WORKERS` (`ci/run-tests.sh`, 28),
`RT_SUPABASE_TOKEN_FILE` (`quality/migration-ledger.mjs`,
`supabase/supabase-token.env` beside the migrations it reads), and two files named as keys of the
project level, **calibration, not settings** (#990: measured from the
product's own runs, never chosen): `RT_HOT_FILES` (`.rational/hot-files.json`
since #1550, read by `release-queue.mjs`) and `RT_STATIC_BASELINES`
(`.rational/baseline/` since #1550, read by `ci/static/ratchet.mjs`). Under
`RT_PRODUCT_FACTS=off` both read their old copies under `rational-trains/`,
which stay until the pilot (#1429) is green.

### Gemini in one request: the toolless harness, in the CLI's shadow (#1023)

**Why.** A car's Gemini review cost **more than Codex's read of a whole
train**, even after Argon's launch discount. The spike on #1022 found the
cause in the harness, not the model (3.1 Pro had dear cars too): Gemini CLI's
agent loop re-sends the whole conversation on every tool call, so a run that
makes 134 reads of a one-file diff pays for the conversation 134 times, its
uncached input over a hundred times its output. On the same two commits, the same model and the same prompt, three
harnesses:

| | PR #1011 (1 file, nothing to find) | | | PR #1006 (8 files, a real defect) | | |
|---|---|---|---|---|---|---|
| | A: tools only | B: files + tools | **C: one request** | A: tools only | B: files + tools | **C: one request** |
| tool reads | 141 | 66 | — | 60 | 15 | — |
| wall clock | 344 s | 239 s | **56 s** | 345 s | 333 s | 213 s |
| cost, effective | highest | high | **lowest** | highest | half | **lowest** |
| findings kept | 0 | 0 | 0 | 1 | 1 | **1, the same defect** |

Two more reasons, neither of them money:
- **The CLI is being retired** in favour of Antigravity CLI (`agy`): Homebrew
  marks the formula deprecated with a disable date of 2026-12-18. Our Vertex
  service-account path still works, but the pin `VERIFIED_GEMINI = /^0\.62\./`
  in `review.mjs` is now a ceiling. One request needs no CLI at all. Moving to
  `agy` instead would mean re-verifying the tool allowlist and the read-only
  guarantee from scratch, the work #464 did once.
- **The CLI cannot be asked to run toolless**: with `"core": []` it still
  sends `tools[0]` with no `tool_type`, and Vertex answers 400. And
  `read_many_files`, which arm B wanted, is never registered on 0.62: the
  setting accepts the name and declares nothing.

**What it is.** `lib/direct.mjs`: one `generateContent` request to Vertex,
the changed files handed in whole, no tools, no agent loop, no CLI. It returns
the CLI review's result fields (`kind: gemini-review`, `gate`, `kept`,
`dropped`, `changedRead`, `tokens`, `costUsd`…) plus `harness: toolless`,
`handed` (the files sent, and the changed files not sent with why) and the
request's own facts (`finishReason`, `httpStatus`, `promptTokensEstimate`).
It is **selected per run**: `review.mjs --harness toolless` (the default stays
`agentic`, the CLI), and the cloud job is unchanged. What it keeps from the
CLI path, or the comparison is worthless:
- the shared prompt (`lib/prompt.mjs`) with the `<files>` block and the
  no-tools note DeepSeek's toolless review gets (#847), built by the same
  `collectFiles`: tracked, regular, text files inside the checkout, no skill
  files, scrubbed, and the whole prompt scrubbed again;
- the quote gate (`lib/check-quotes.mjs`), every file handed in counted as
  read; a `finishReason` other than `STOP` is never a pass (a cut-off answer
  may have lost a finding);
- **the request's `generationConfig` exactly as Gemini CLI 0.62 sends it**,
  read off the wire with a stand-in endpoint (`thinking-probe.mjs`'s way) on
  2026-10-15, for 3.1 Pro and Argon alike: `temperature: 1`, `topP: 0.95`,
  `topK: 64`, `thinkingConfig: { includeThoughts: true, thinkingLevel: HIGH }`.
  Thinking parts are billed as output and are not the answer;
- the prices (`lib/gemini-rates.mjs`), with the one request's prompt as
  `largestPrompt`, so a 3.1 Pro prompt over 200k is priced at the long rate it
  is billed at (`priceTier: long`), never assumed.

What it leaves out: the CLI's own system instruction (about 18k characters of
agent rules), and with it nothing of the review, whose task is the prompt's.

**What it does not do, written down rather than discovered:**
- **A file the change did not touch.** That is what the tools were for. The
  model is told it has opened only the `<files>` block and to put a suspicion
  that depends on anything else under "Needs a test". If the shadow shows it
  missing cross-file defects, the answer is a second request in which the
  model names the files it wants and gets them: one round, our loop, not the
  CLI's 134.
- **A PR too big for one request.** Over `MAX_PROMPT_TOKENS` (400,000,
  estimated as bytes ÷ 3) nothing is sent and no token is asked for: the run
  is a `FAIL` that says the estimate and the cap and **names the files left
  out**, largest first (`leftOut` in the result has them all). It is never
  trimmed to fit: a third of a PR must not read as a review of all of it
  (#987's rule for DeepSeek). The CLI review, which reads on demand, is the
  one that reviews such a PR.

**Retries and failures.** A 429 or a 5xx, or a network failure within 30
seconds, is tried once more after `Retry-After` (at most a minute), inside the
one budget (30 minutes by default); an answer with no text that finished
normally is tried once more too, as the CLI path does for the preview model,
and **both attempts are billed and counted**. A timeout is never tried again,
and **nor is a network failure after 30 seconds**: the request may have been
answered and billed on the other side. **A request that brought no answer read
nothing**: its `fileReads` and `changedRead` are 0, whatever was put in the
prompt, and with no usage reported its cost is unknown (`requestSent: true`,
which `gemini_runs` reads), never 0.

**Not Node's `fetch`.** The request goes through Node's own HTTP client
(`nodeFetch`): `fetch` (undici) gives up on a response whose headers take more
than 300 seconds, and `generateContent` sends its headers only when the whole
answer is thought and written. The shadow's first run on its own PR (a
333k-token prompt at thinking HIGH) died that way twice, `fetch failed` after
672 s; the only limit now is the review's own budget.

**Auth.** A token for the account that runs it: in a Cloud Run Job, the job's
service account from the metadata server; anywhere else, `gcloud auth
print-access-token` (on this machine, `claude-agent`, which reached Vertex in
the spike). The token goes into one `Authorization` header and nowhere else.

**How it runs: the shadow, on this machine.**

```bash
node rational-trains/cloud-reviewer/gemini-direct.mjs --pr <N> [--focus "..."] [--model gemini-3.1-pro-preview]
```

The PR's pushed head against its merge base, in a fresh worktree at that head
(`lib/pr-checkout.mjs`, as `claude-pr.mjs`). It runs locally, not in the
`gemini-reviewer` job, because the job's image would have to be redeployed to
carry it and the shadow needs nothing from the cloud but Vertex. Its model
defaults to the job's (`gemini-3.1-pro-preview`, `deploy.sh`): the shadow
compares harnesses and must not compare models too. One request takes 1–6
minutes; start it in the background and never wait for it. **On 3.1 Pro it
costs about what the CLI review does** (on PR #1031 and on PR #1032): the
spike's 4–18× was on Argon, whose CLI
runs wandered, while 3.1 Pro's CLI reads little and 85% of its input is cache
at $0.20, and a single prompt above 200k pays 3.1 Pro's long price on every
token. What one request does buy on 3.1 Pro is coverage (4 of 4 and 21 of 21
changed files read, against the CLI's 3 of 4 and 5 of 21) and no CLI.
The result is `~/.cache/rt-reviews/gemini_toolless-<N>/pr-<N>/result.json`,
with `prompt.txt`, `answer.md` and `response.json` beside it, a copy per
reviewed head (`gemini_toolless-<N>-<head>.json`) and a start marker
(`gemini_toolless-<N>.start.json`). A run that is no review ends with
`gemini-direct: no review ran (exit 1)`, its `FAIL` written for the report,
and is never run again. Its run is a `gemini_runs` row too (`source =
gemini-direct`, keyed `gemini-direct-<pr>-<head>-<start>`), so the day's
estimate against the bill counts it.

**In the car report and the ledger.** A column of its own, after Gemini's,
headed `Gemini, toolless (one request)`; its findings `T1`…, dropped
critical claims `TD1`…, "Known issues" lines `TK1`…, late ones `R1T1`…. It
reviews round 1 only and never gates; while it runs, its column reads
"running (not blocking)". In the journal it is **`reviewer =
'gemini_toolless'`, `harness = 'toolless'`**, beside `gemini` with `harness =
'agentic'`: a reviewer of its own and not `gemini` with a flag, for #1020's
reason the other way round. `(pr, head, reviewer)` is a review's key in
`review_runs_latest`, the findings' joins and the ride's landings, and the
shadow is both harnesses on the **same** commit, so one key would fold the two
reviews into one. A discount is on the model's price whichever harness ran
it: `review_runs_facts` matches it on the reviewer's provider, the key before
its harness ([Quality metrics](quality-metrics.md#cars-and-their-reviews-live-since-488)).
A car's `**Reviewers:**` line may name `gemini_toolless`
([Train lanes](train-lanes.md)).

**The shadow, and what decides it.** On this cart's last car (#1023, its own
PR) and on PR #1031 the direct path ran beside the CLI review of the same
commit; the side-by-side is on
the first product's issue 1022:
no real finding either way, one false one from the single request, the cost a
wash on 3.1 Pro.
Two cars are thin: #1020 found harnesses returning *disjoint* real defects,
so whether one request misses what the loop catches needs more real cars, run
by choice on the next carts until the numbers decide. The CLI review stays the
one a car starts and the one its column means.

**Into the job, later.** `review.mjs --harness toolless` works in the image
as it is: no CLI, and the token from the metadata server. Running it there is
a brief field and a `cloud-run.mjs` path away, and it needs the image
redeployed (`rational-trains/cloud-reviewer/deploy.sh gemini`), which is a step after
the cart's release, never a car's.

## Tests in the cloud

The app's test suite and linter run in Cloud Build as well (#468), for the
same reasons: the shared WSL box stays free for the sessions working on it,
and the credits pay. On the box the full suite ran several times slower
while another session's suite competed for it, with tests failing on the
timeout. In the cloud the build takes a few minutes end to end.

**What sets the speed**:
- Cloud Build starting the machine;
- pulling the runner image;
- the test step: Vitest, with lint and the node lanes beside it;
- the report goes up from inside that step.

Vitest runs files in parallel but a file's tests in order, so it cannot finish
before its slowest file. #474 split the slowest test files by describe
block into smaller files.

**That did not make Vitest itself much faster.** With the slowest file gone
the run is bound by the machine's CPU instead: tests, module import and jsdom
environments share the workers. Every test in a heavy file got slower once
more of them ran at the same time. Two consequences:
- A faster run needs less work per file (module import is the largest part:
  each file re-imports its UI libraries) or more CPU. That is #602.
- Starting the longest files first does not help. #474 tried Vitest's own
  duration cache, kept between cloud runs: it was slower with it than without,
  because the heavy files then all ran together. Vitest's default order, by
  file size when it knows no durations, mixes them, and it stays.

A split file says where its other parts are in its first lines, and each
keeps the imports, mocks, helpers and budgets of the file it came from.

`rational-trains/ci/cloud-test.sh [label]`, also `pnpm run test:cloud`, is the command.
It records its own run (the journal, the report, the inbox's result file):
nothing wraps it, and no gstack binary is needed (#110).

| file | job |
|---|---|
| `rational-trains/ci/cloud-test.sh` | uploads the worktree as git sees it, submits the build, streams its log, prints a summary and the report link, and exits non-zero on any failure |
| `rational-trains/ci/test-runner.Dockerfile`, `rational-trains/ci/cloudbuild-runner.yaml`, `rational-trains/ci/runner-tag.mjs` | the image the tests run in: Node 24, git and the product's installed `node_modules`, by its own manager, pnpm (installed at the product's pin) or npm ([below](#the-runner-image-installs-by-the-products-own-lockfile-1695), [#1936](#the-systems-runner-image-names-no-product-1936)). It is tagged by a hash of what that install depends on and rebuilt only when that changes (under 2 minutes, once) |
| `rational-trains/ci/cloudbuild-tests.yaml`, `rational-trains/ci/run-tests.sh`, `rational-trains/ci/upload-report.mjs` | one step: Vitest on 28 workers with lint and the node lanes beside it, then the report, uploaded through the storage API with the build's own token. Its exit code is the verdict, and the report is in the bucket either way |
| `rational-trains/ci/report.mjs` | the one-page `report.html` and `summary.json` |
| `rational-trains/ci/local-run.sh` | the same step on this machine (#211), which `cloud-test.sh` runs when Google Cloud is off (#213): below |

**The local runner is the cloud step on the machine** (#211):
`rational-trains/ci/local-run.sh --source <source.tgz> --reports <dir> --run <run> --checkout <worktree>`
unpacks what `pack_source` would have sent up and runs the same
`run-tests.sh` over it, with the run's names (`RUN_*`, `VITEST_COVERAGE`,
`RT_*`) from its caller's environment, as the build's `env:` gives them. Only
three things differ:
- **the dependencies:** the workspace (`run-tests.sh --workspace <dir>`, the
  image's `/app` by default) is a scratch folder where each `node_modules` of
  the checkout is linked at its place, never installed or copied; the app's
  `.env`, found as `cloud-test.sh` finds it, is copied in and removed with
  the folder, never printed. **A product with a prepare command**
  (`RT_PREPARE_COMMAND`, the prepare seam, #456: `uv sync`) has it run at the
  workspace's root before any lane, its output in the report's
  `prepare.txt`, and each folder `RT_PREPARE_OUTPUTS` names checked; a
  non-zero exit or a folder not made stops the run, `!! the preparation
  (<command>) failed: no test ran`. Its `node_modules` are linked only where
  the root has a `pnpm-lock.yaml` or `package-lock.json`. **An image
  profile's install** (a command in `RT_INSTALL_COMMAND`, #457) runs the same
  way before it, through `sh -c`, and no `node_modules` is linked;
- **the report:** `REPORTS_BUCKET=folder:<reports>`, so `upload-report.mjs`
  copies it into `<reports>/<run>/`, `summary.json` last, and prints a
  `file://` link; a run older than 30 days is removed there, `evidence/` kept,
  as the bucket's rule does;
- **the workers:** `VITEST_WORKERS` where the environment or a local file sets
  it; the system's 28 (the cloud machine's) becomes `max(2, cores / 2)`.

**The caller's `RT_PRODUCT_ROOT` stops at the runner** (#502), as the build
has none: `update.mjs` names its trial checkout with it for the product's
queue, and a test of the unpacked tree that inherited it would find its system
outside that root and fail on import. The tree is its own product,
`productRoot()` finds it without the name. Every other child of the update or
the queue that carries the name runs in the checkout it names.

One local run at a time on the machine: the slot is a `mkdir` of
`<state root>/test-slot` (atomic on Linux and macOS, no `flock`) holding the
pid and the run. Another lane's run waits, saying so once a minute; a slot
whose pid is gone is taken over; the slot is released on any exit. The run
is `nice -n 10`, in a process group of its own under `lib/timeout.mjs` with no
limit, so a HUP, INT or TERM to the runner stops all of it before the slot is
freed; its exit is `run-tests.sh`'s. `run-tests.sh` holds under
macOS's bash 3.2 (no `mapfile`, every possibly empty array expanded as
`${a[@]+"${a[@]}"}`) and takes `node lib/timeout.mjs` where no `timeout` is on
`PATH` and in every local run: GNU `timeout` leaves the process group, so a
stop would miss the static stage it runs (#295). The report's readers strip the
workspace (`RUN_WORKSPACE`, exported once the lanes have ended) from an app at
`.`'s paths, as they strip `/app/` in the cloud.

**The test executor** (#2221): `RT_TEST_EXECUTOR` chooses where the step
runs, and the journal's place never does: `cloud-build`, `local`, `image`,
`image,local`, or `kubernetes` (its adapter #2229; `--choose` refuses it
without `RT_KUBERNETES_CONTEXT` and `RT_KUBERNETES_NAMESPACE`, and
`cloud-test.sh` without the runner image's digest in `RT_KUBERNETES_REGISTRY`,
exit 64 and nothing recorded; launched in parts, #2236). Unset, Cloud Build
where `RT_GCP_PROJECT` names a project, else `RT_LOCAL_RUNNER`, its legacy
alias (`host` is `local`, `image,host` is `image,local`), said once when read;
a set `RT_TEST_EXECUTOR` wins over it. `cloud-test.sh` asks
`lib/test-executor/select.mjs --choose` before its static stage and
`tests_start`, and launches every run through the port
(`lib/test-executor/port.mjs`: a run spec in, the status, the log and the
report place out, or a refusal). The `local` and `image` adapters wrap
`ci/local-run.sh` and keep its slot. The Cloud Build adapter
(`lib/test-executor/cloud-build.mjs`, #2222) submits the build with the spec's
image as `_RUNNER`, waits, reads `summary.json` from the reports bucket and
the billed times (`ci/build-times.mjs`), with the same lines, cache and rows
as before. A build Cloud Build never took, or ended by its timeout, a cancel or
its own error with no summary, is the port's refusal: `!! the cloud-build
executor refused the run: <reason>`, gcloud's exit kept, recorded as before;
a build that ran and failed is a run. Such a run on a deployment with a project skips Cloud Build's
staging, secret check and runner build, costs nothing, records into the
BigQuery journal, and takes its report link, cache and reach map from the
adapter's report folder.

**In the runner image, by choice** (#746): with `RT_TEST_EXECUTOR=image`
the step runs in the cloud's image, by the first of `docker` and `podman`
whose `info` answers. With neither, the choice is made before anything runs
(#2168): `image` stops the run with the reason, exit 64, and records nothing
(no start event, no cache, no row, no result file); **`image,local`** runs it
on this machine's tools, says so once, and records the run as `local` with
`fell_back_from: image` and the reason, in its rows, its cache and the car
report's line. `local` requires no container runtime. Every run's record names where it ran
(`runner`, `runner_location`: the engine and its version, the host name, or
Cloud Build's machine), and its `node_version` is the image's, read inside
the run ([Quality metrics](quality-metrics.md)). The tag and build context are `ensure_runner`'s:
`runner-tag.mjs --stage <scratch>/runner/manifests --dockerfile <scratch>/runner/Dockerfile`;
a missing `rt-app-test-runner:<tag>` is built here for this machine's own
architecture (`build`, a failed build fails the run) and taken by its id (`image
inspect --format {{.Id}}`), never the tag a later build may move; a run spec's
immutable image (`<name>@sha256:<digest>`, `RUN_IMAGE`) runs as given, with
nothing built (#2221). Then the step runs as the nightly
coverage build runs it, `run --rm --init --user
<uid>:<gid> -w <the unpacked source> <image> bash <rt>/ci/run-tests.sh
--workspace <ws>`:
- **the workspace** is the caller's scratch folder, writable by its uid, with
  each `node_modules` of the image's `/app` at its place (made inside the
  container by `ci/link-modules.mjs`, before `run-tests.sh`), and the app's
  `.env` copied in as on the host. Under pnpm each is copied as its own links
  and only the `.pnpm` store is linked into `/app`, since pnpm's workspace
  links are relative and `/app` holds the manifests alone (rt#823); npm's is
  one link;
- **the mounts**, each at its own path: the scratch folder, the reports folder
  and the inbox's folder. `HOME` is a scratch folder, with the state root at
  its `.rational-trains` and the machine's settings folders
  (`~/.config/rt-train`, and the old `OLD_MACHINE_NAMES.dir`) at their places, all
  **read-only** (rt#823). The container writes no journal row
  (`RUN_JOURNAL=host` skips `run-tests.sh`'s `write-test-run.mjs`).
  `local-run.sh` runs that write on the host once the container exits, so the
  machine's SQLite journal is never opened through a mount, whose locks a
  macOS VM boundary does not keep coherent;
- **the names**: every `RT_*`, `RUN_*` and `VITEST_*` of the caller passed by
  name (`RT_PRODUCT_ROOT` already unset), and the four the host run sets by
  value;
- **the slot and the signals** as on the host: the engine's signal proxy and
  `--init` stop the whole run, and the container, named `rt-local-run-<run>`,
  is then removed by name.

It is **built for the machine's own architecture**, amd64 or arm64 (#2231):
on Apple silicon it runs natively. A product's own Dockerfile
(`RT_RUNNER_DOCKERFILE`) is built and run for `linux/amd64` alone, as the
cloud builds it.
Podman runs with `--userns=keep-id`, so the files are the caller's.

**A run elsewhere, by presigned URLs** (#2226): an executor that is not this
machine (Kubernetes, #2228 and #2229) shares no folder with the launcher and
never needs `kubectl exec` (`pods/exec`). `lib/test-executor/bundle.mjs` is
its seam:
- **the launcher stages** (`stageBundle`): it asks the deployment's own
  signer, `RT_TEST_BUNDLE_SIGNER=cmd:<command>` (run with `GET` or `PUT`, the
  object's name and its seconds, it prints one URL of the deployment's own
  bucket), for a PUT of `<run>/source.tgz`, which it uses itself, then a GET
  of it and a PUT and a GET of each part's `<run>/report-<part>.tgz`. The run
  gets `RUN_SOURCE_GET`, `RUN_REPORT_PUT` (one URL a part, by `--part i/n`)
  and nothing else of the store's: no key, no journal credential. Unset, the
  executor that needs it refuses the run, naming the setting. The launcher's
  reports place goes with them (`RUN_REPORTS_AT`), so the report's links name
  where it is kept, never the run's scratch;
- **the bootstrap** (`bootstrapCommand`, the Job's command) needs only the
  image's `bash`, `node` and `tar`: it fetches the bundle into a scratch
  folder of its own, unpacks it, then hands over to the unpacked source's
  `bundle.mjs --worker`, which links the image's installed `node_modules`
  from `/app` (`RUN_IMAGE_APP`) into a separate writable workspace with
  `ci/link-modules.mjs`, as an image run does, never writes `/app`, and runs
  `run-tests.sh --workspace` as the Pod's user with `RUN_JOURNAL=host` and
  `RUN_REPORT_BY=launcher`, so `run-tests.sh` puts the report nowhere itself.
  The two URLs are in no process's environment while the tests run: the
  bootstrap writes the PUTs to a file of its scratch, mode 600, and starts the
  worker without either name; the worker keeps its own part's URL and removes
  the file before the tests. Its one write is the report folder, packed and
  PUT (`putArchive` in `ci/upload-report.mjs`), with the workspace it ran in
  for the journal's paths;
- **the product's test environment** is a descriptor apart from the bundle,
  which never carries a `.env`: `RUN_TEST_ENV`, the app's `.env` path, the
  names its tests read there (never their values; the launcher reads them from
  the checkout's `.env`, `testEnvironment`) and `RT_APP_ENV_SECRET`'s secret.
  The executor delivers that secret's text as `APP_ENV`: Cloud Build from
  Secret Manager, as ever; Kubernetes (#2228) from a Secret of that name in
  its namespace, key `.env`, which the deployment makes (no Cloud Build secret
  is prepared for it). A run whose `APP_ENV` lacks a name the descriptor
  lists stops before its tests, exit 64, naming the names and the secret;
  `RUN_APP_ENV_SECRET=none` delivers nothing. A delivered `APP_ENV` is
  written into the workspace's `.env` whatever names the launcher's checkout
  gave, none included;
- **the launcher collects** (`collectReport`): it GETs the report, keeps it in
  its reports place, then runs `quality/write-test-run.mjs` on it, as
  `local-run.sh` does after an image run, so the journal and the inbox are
  written on the launcher alone.

**The source as an OCI artifact** (#2227): every cluster has a registry, not
every one object storage. With `RT_TEST_BUNDLE_REPOSITORY=<registry>/<path>`,
beside the runner image, the launcher pushes the same `source.tgz` there as
an artifact (`application/vnd.rational-trains.source.v1`, tagged `rt-<run>`
for the registry's own retention) by its own registry login, and hands the
run `RUN_SOURCE_OCI`, the artifact by digest, in place of `RUN_SOURCE_GET`.
The report still goes by the signer's PUT, so `RT_TEST_BUNDLE_SIGNER` stays
set.
- **The client is oras 1.4.0**, an existing one, never a home-made client: one
  static binary, about 6 MB to download and 15 MB on disk, no daemon. A
  launcher without it is refused before anything goes up, with the pinned
  install line for its platform (`orasInstall`). The runner image installs
  the same release, checked against its SHA-256 (`ORAS_VERSION` and
  `ORAS_SHA256_AMD64`, `ORAS_SHA256_ARM64` in `test-runner.Dockerfile`, one layer of about 15 MB);
  `ci/image-pins.mjs`'s `ORAS` holds the pin, its scan fails where the
  Dockerfile says another, and the bootstrap refuses an oras of another
  version before it pulls, exit 64.
- **The run's login is its own.** `imagePullSecrets` lets the kubelet pull
  the image and gives the container nothing. `RT_TEST_BUNDLE_PULL_SECRET`
  names a `kubernetes.io/dockerconfigjson` Secret whose login only reads the
  repository; `stageBundle` returns its volume and mount (`access`,
  `registryAccess`), which #2228 renders beside the pull secret, at
  `/var/run/rt-bundle-registry/config.json`, and `RUN_SOURCE_REGISTRY_CONFIG`
  names that file to `oras pull --registry-config`. A run with no login
  there, or one the registry refuses, stops before its tests, exit 64. The
  run's tests can read that file too: give the login nothing but reading the
  repository.

**The Kubernetes Job** (#2228): `lib/test-executor/kubernetes-job.mjs`
renders a run spec and its staged bundle as one Indexed Job, which the
driver (#2229) applies, watches and deletes. Its settings are four, the
machine's, and none names a distribution (`clusterOf`):
`RT_KUBERNETES_CONTEXT` (named on every call, never kubectl's current
context) and `RT_KUBERNETES_NAMESPACE`, both required;
`RT_KUBERNETES_REGISTRY`, the runner image's repository; and
`RT_KUBERNETES_PULL_SECRET`, the Job's `imagePullSecrets`. `renderJob`:
- **one completion a part**: `completionMode: Indexed`, `completions` and
  `parallelism` the spec's parts; a Pod's `JOB_COMPLETION_INDEX` (from 0)
  becomes the bootstrap's `--part <index + 1>/<parts>`. One part runs
  whole, with no `--part`;
- **a part runs once**: `backoffLimit: 0` and `restartPolicy: Never`, no
  per-index limit and no pod failure policy, so a part whose tests failed is
  the run's failure even where a second execution would pass; only a Pod's
  start is retried (#2230);
- **the image by digest**: a name and its `@sha256` digest as given, a
  digest alone from `RT_KUBERNETES_REGISTRY`; a tag, or no image, is
  refused;
- **as no one in particular**: the Pod runs as uid and gid 1000, non-root,
  with no privilege escalation, every capability dropped, the runtime's
  default seccomp profile and no service account token, which the
  restricted Pod Security Standard admits. Its process namespace is shared,
  so the pause container reaps the orphans a test leaves, as `--init` does
  for an image run: the worker, its container's first process, reaps none;
- **resources**: the spec's machine read as `cpu=<cores>,memory=<n>Mi|Gi`,
  `cpu=4,memory=8Gi` where it names none, requests and limits alike, so a
  ResourceQuota on either admits it;
- **the environment**: the spec's `RUN_*` and `VITEST_*` names and the
  `RT_*` names Cloud Build's step gets (`ci/cloudbuild-tests.yaml`: the
  deployment's project, dataset, repository, deployment and install), then
  the bundle's handles. No other `RT_*` name reaches the Job, which anyone
  who reads Jobs in the namespace can read: not `RT_GITHUB_ALERTS_TOKEN`
  (the deps collector reads no Dependabot alerts in the cluster), not the
  launcher's `RT_PRODUCT_ROOT`, not its signer; `APP_ENV` from the
  Secret `RT_APP_ENV_SECRET` names, key `.env`, never a value of the
  launcher's; #2227's registry login as its volume and mount. Every `$` is
  written `$$`, so Kubernetes' `$(NAME)` expansion leaves the command and
  the values as written.

**The kubectl driver** (#2229): `lib/test-executor/kubernetes.mjs` is the
port's `kubernetes` adapter (`select.mjs --launch kubernetes`), every call
`kubectl --context <RT_KUBERNETES_CONTEXT> -n <RT_KUBERNETES_NAMESPACE>`:
- **waiting for room is a state** (#2230): while a part has no Pod and the
  Job's `FailedCreate` events name an exceeded quota, the run is **waiting
  (quota)**, said once with the quota's reason and journaled
  (`tests_waiting`); every 30 seconds the Job is nudged (an annotation), as
  the Job controller's own backoff once left a refused part unstarted after
  room freed. Once every part has its Pod the run has **resumed**
  (`tests_resumed`), and its two-hour limit counts from then. Past
  `RT_TEST_WAIT_SECONDS` (an hour) it is **not run (waited too long)**
  (`tests_wait_expired`): the Job is deleted, the parts that never ended are
  expired and never fetched, and the launcher exits 75 (`NOT_RUN` in
  `port.mjs`). Its merge (`merge-parts.mjs --expired <part>`) and its rows
  read `NOT RUN`, with no test counts and no pass, never `FAILED`; a part
  that did run and failed, or left no report, still fails the run. The login
  reads the namespace's events and quotas besides its Jobs;
- **a Pod's first seconds are tried again**: its bootstrap's source fetch
  that gets no answer (a NetworkPolicy applied about a second after the Pod
  starts) for 15 seconds, its `oras pull` likewise; an HTTP status is final;
- **it renders the Job before anything goes up**, so a spec `renderJob`
  refuses (no image by digest, say) stages nothing; then it stages the
  bundle, applies the Job (`apply -f -`) and reads it and its Pods every few
  seconds until it is `Complete` or `Failed`. Each kubectl call is bounded
  (two minutes), so a stalled one still reaches the limit; three failed
  reads in a row end the run, a read that succeeds between them resets the
  count;
- **each part's log is streamed** once its Pod starts (`logs -f`), each line
  said as `[part i/n]`, its last 40 lines kept;
- **every part's report is fetched**, whatever the Job's end, by its own GET
  through `collectReport`: one part under the run's name, several each under
  `<run>-part-<i>`. A failed part is said with its exit and its log's end; a
  part that left no report, as the parts Kubernetes deletes once another
  fails under `backoffLimit: 0`, is named and fails the run, never read as
  passed. The verdict is the first failing part's status;
- **the Job is deleted** (`delete job --ignore-not-found --wait=false`) at
  the end, on a refused apply, past the driver's limit (two hours, a refusal,
  exit 64, nothing recorded) and on `SIGHUP`, `SIGINT` or `SIGTERM`, once an
  apply in flight has settled, before the launcher ends by that signal (#2436 SK1: the Job has no deadline of its
  own, so a launcher killed outright still leaves it). A delete that fails is
  said with the command to run.

Its tests drive a stand-in cluster, `ci/test/fixtures/bin/kubectl`
(`RT_FAKE_KUBE=<dir>`; without it, the stub every tool of that folder is).

**`cloud-test.sh` takes the local runner when Google Cloud is off** (#213):
the runner is the setting, never a script path. With the test executor
`cloud-build` (#2221), every line runs as before. With `local` or `image`
(`RT_GCP_PROJECT=none` and `RT_TEST_EXECUTOR` unset among them) there is no project, bucket, runner image,
`.env` secret compare or `gcloud`, and the check before the upload is skipped
(the run's own static stage is the same stage on the same machine). The
context files and `pack_source` run as before; then `local-run.sh` runs with
`--reports <config reportsDir>` (`<state folder>/reports`) and every name the
build step's `env:` gives, plus `RT_GCP_PROJECT=none`, `RUN_APP_ENV_SECRET=none`
and `RUN_INBOX=folder:<the inbox's resolved folder>` (a named deployment's
file lands in its own folder; an inbox that is not a folder gets none). Its
exit is the verdict. The rest is the cloud's:
- `summary.json` is read from `<reports>/<run>/`;
- the cache file `~/.cache/rt-cloud-test/<branch>.json` says
  `runner: "local"`, `buildSeconds` the local run's wall time,
  `provisionSeconds` 0, `costUsd` 0 and `report: file://<reports>/<run>/report.html`;
- `write-test-run.mjs --cache`, `report.mjs --print` and
  `ratchet.mjs --notify-drift` run as after a build;
- the report's links, and the journal's `report_url`, are `file://` links
  into the reports folder (`runFileUrl` in `quality/testRuns.mjs`);
- the run's own rows take the journal's token (`gcloudToken` from
  `quality/journal.mjs`, SQLite's with no gcloud): the metadata server's only
  inside a build (`BUILD_ID` set);
- `--coverage`, `--release` and `--survey` reach the run through the same
  context files and names.

The car report's tests line reads **Tests on this machine:** for such a run,
and its round-1 line names a cloud reviewer Google Cloud off turned off
(`Gemini: off, no Google Cloud`), so a missing column never reads as a skipped
review. A release's lowering of the static baselines (`ratchet.mjs` `findRun`
and `fetchRun`) reads the last clean run of the commit from the reports
folder, by the same name rule, and copies its `static/` folder, so the run
itself is never removed. `quality/gemini-runs.mjs` syncs nothing and asks
Cloud Logging nothing (`{ ok: true, runs: 0, off: true }`).

The main suite and any extra lanes are the product's to name (#1547):
[below](#the-products-suite-and-lanes-are-parameters-1547).

**The launcher finds the system from its own place** (#2207), as
`run-tests.sh` does: `$rt` is `rational-trains` in a product and `.` at the
system's own root. Every `node`, the sourced `lib.sh`, the files written into
the upload (`extra/$rt/ci/*.json`, read in the build at `$rt/ci/`) and the
build's step (`${_RT}/ci/run-tests.sh`, `rational-trains` when a submitter
passes none) follow it, so the same script runs in either layout.

**What is uploaded is what git sees**:
- tracked files as they stand, uncommitted changes included;
- untracked files git does not ignore;
- anything shaped like an env or token file is dropped besides;
- and any file whose content looks like a secret stops the upload, naming
  the file. The shapes are the reviewers' scrub's own list,
  `rational-trains/cloud-reviewer/lib/scrub.mjs` (`SECRET_SHAPES`, read by
  `rational-trains/ci/lib.sh`): one list, so a shape added for the scrub is
  scanned for too (#1258; the two hand-kept copies had drifted). A scrub that
  does not load stops the upload rather than letting it go unscanned. Since
  #1960 the list also knows a Supabase access token (`sbp_`), a PostHog
  personal key (`phx_`), and any setting the registry marks `secret: true`
  given a value of 20 or more token characters on its line (`SECRET_SETTINGS`,
  a copy of the registry that `brief-check.test.mjs` holds to it), so a test
  that writes such a line builds the name at run time.

A `.gcloudignore` was tried first. Its `**/dist/` dropped the committed email
templates `authEmailTemplates.test.js` reads, and 13 tests failed in the cloud
only. A second ignore list drifts from git's; git's own rules do not.

**Resources**, all in the project (`RT_GCP_PROJECT`), in its region:
- service account `ci-tester`: writes logs, reads the build-source bucket, pushes to the runner's repository (`RT_RUNNER_REPOSITORY`), reads the one secret, writes reports;
- secret `ci-app-env`: the dev `<app>/.env`, the first deployment's `.env` secret (`RT_APP_ENV_SECRET` unset, #1694). Without it 17 test files fail to collect;
- bucket `<project>-test-reports`: private, reports deleted after 30 days, a car's e2e evidence under `evidence/` kept (the rule, the first product's page `e2e-flows.md`, #1831);
- image `<RT_RUNNER_REPOSITORY>/app-test-runner:<dependency hash>`.

**Where to look:**
- The report: the link at the end of the command's output. It opens with a Google login, and nothing is public. Every run is a folder in Cloud Storage → Buckets → `<project>-test-reports`, named by time, branch and commit (`-dirty` when there were uncommitted changes).
- The build and its full log: Cloud Build → History (europe-central2), tagged `app-tests` and the branch.
- Every run's figures, past the bucket's 30 days: BigQuery, the journal's `test_runs_latest` and `test_files_latest` (#486; [Quality metrics](quality-metrics.md)). `ci-tester` also has Data Editor on that dataset alone.

**Cost**, from the Cloud Billing catalog (Cloud Build, europe-central2, E2):
$0.002064 per vCPU-minute and $0.0004515 per GiB-minute, billed by the second.
That is $0.0805 a minute on `E2_HIGHCPU_32`. The wrapper records each run's
billed seconds and cost, and the car report shows them.

**The machine follows the run's kind** (#1663). A full run on
`E2_HIGHCPU_32` kept only a fraction of its cores busy; the same commit on
`E2_HIGHCPU_8` gave the same verdict and the same failures, somewhat slower
and for about a third of the cost (Discussion #1660). So:
- a car's run, the release queue's into a train branch and a `--full` run by
  hand take `RT_CAR_TEST_MACHINE`, `E2_HIGHCPU_8` by default;
- `--release`, `--coverage` and `--survey` take `RT_TEST_MACHINE`,
  `E2_HIGHCPU_32` by default, and so do the nightly builds, which render
  `{{test_machine}}` themselves.

`cloud-test.sh` renders `cloudbuild-tests.yaml` with the run's machine, prices
the run at it (`build-times.mjs --per-minute`), and says it on its `== tests in
Cloud Build on <machine>` line, the `TESTS` line (`… on <machine>`) and the
report's head (`Machine`, from the build's `RUN_MACHINE`). A run on this
machine names none. `RT_CAR_TEST_MACHINE=E2_HIGHCPU_32` puts every run back on
the large machine. Vitest's workers follow the cores, as before.

**Every run records how busy its machine was** (#1666), so the next
right-sizing is a query, not a spike. `run-tests.sh` starts
`ci/cpu-sample.mjs` in the background as it begins: every 2 s it reads
`/proc/stat` and `/proc/loadavg` and appends a line to `report/cpu.tsv`
(`time`, `seconds` since the last line, `busy` cores over that interval,
`cores`, `load1`). `report/cpu-marks.tsv` holds the phases (`time`, phase,
`start` or `end`): the tests' start, each lane's end (the sampler marks a
lane when its `.status` file appears), the static stage's end, the suite's
end and the report's start. An `EXIT` trap stops the sampler on every way out
of the script, and the sampler stops by itself within an interval when the
script is gone (`--parent`). Where there is no `/proc/stat` (a Mac's local
run) it prints `== cpu: not sampled, …` once and writes nothing. `report.mjs`
sums the intervals of `cpu.tsv` that overlap the tests, from the `tests start`
mark to the `report start` one (the copy and install before them and the
upload after are left out), into `summary.json`'s `cpu` (`cores`, `busyAvg` weighted by
each interval's length, `busyP50`, `busyP90`, `idleShare`, `seconds`; absent
with no sample), the report's head shows `CPU: 7.9 of 32 cores busy on
average, 75% idle`, the wrapper's lines a `CPU` line, and the journal's
`test_runs` row takes `cpu_cores` and `cpu_busy_avg`
([Quality metrics](quality-metrics.md)). A local run (`RT_GCP_PROJECT=none`)
samples the same way, and its figure is the whole machine's, other lanes
included.

**Known limits:**
- the cloud runs as root, so the reviewer lane's unreadable-file test skips there and runs locally;
- the upload is about 50 MB, mostly images the tests never read.

**The report's heading names the deployment** (#1637): the first product's name and `tests` for the
first deployment, as before, and `<deployment> tests` for a second one on the
machine. `cloud-test.sh` asks `node rational-trains/lib/files.mjs --deployment`
and passes the name into the build as `RUN_DEPLOYMENT` (never `RT_DEPLOYMENT`,
which the tests there would read); `summary.json` carries a `deployment` key
only on a named deployment's run, so the first product's is the summary it always was. A
name the loader refuses stops the run before it goes up. The display name,
`RT_SYSTEM_NAME`, crosses the same way (#470): the source goes up without
`rational-trains.env`, so `cloud-test.sh` reads it and passes it as
`RUN_SYSTEM_NAME` (the local run's environment, or the build's
`_SYSTEM_NAME`); `summary.json` keeps it as `systemName`, and it names the
heading before the deployment's name. The nightly builds carry it too (#651):
`coverage-daily-build.json` and `nightly-train-build.json` pass
`-e RUN_SYSTEM_NAME={{system_name_word}}`, the name as one single-quoted shell
word that `coverage-daily.sh` fills in (`renderTemplate`), empty when unset.
A changed name reaches the jobs only on `coverage-daily.sh schedule`.

### The system's tests reach no real tool and no real HOME (#2159)

The system's two lanes run on a person's machine too, and the system's own
repository runs them on a contributor's laptop. On the rehearsal of
2026-10-31 they called the real `gcloud config get-value project`, `gcloud
auth list`, `gh auth status`, `gh pr view`, `claude plugin validate`,
`gemini --version` and `pnpm --version`, and wrote folders into `$HOME`: on
a laptop that is the person's own accounts.

- **The stubs come first on PATH.** `rational-trains/lib/test-names.mjs`,
  which both lanes `--import`, puts `rational-trains/ci/test/fixtures/bin/`
  first: `gh`, `gcloud`, `bq`, `claude`, `codex`, `gemini` and `pnpm`, and
  the five that reach this machine's services and schedule (below), each
  sourcing `fixtures/stub.sh`. A stub answers nothing and exits 1, saying it
  is a stub. `RT_STUB_LOG=<file>` records each call's argv, a line per call;
  `RT_STUB_ANSWERS=<folder>` answers from `<tool>.out`, with the exit status
  in `<tool>.status` (0 without one). A test that wants a richer answer still
  writes its own stand-in ahead of the stubs, as before.
- **No test reaches this machine's service manager or crontab** (#2808):
  `systemctl`, `systemd-run`, `loginctl`, `launchctl` and `crontab` are stubs
  too, since a scratch HOME stops none of them: the first four talk to the
  user's own service manager, and the crontab is the user's. Twice on train
  #2454 a test or a hand run reached the live one (#2757, #2765).
  - **A reach is said by name.** A call a stub has no answer for is also
    written to the test file's own `RT_STUB_REACHED`, and `test-names.mjs`
    prints those of the five on stderr when that file's process ends:
    `reached the stand-in of systemctl: systemctl --user daemon-reload`. It
    fails nothing: a test that needs the program gets its own stand-in in its
    own file, never `RT_TEST_REAL_TOOLS`. The one exception is a Mac's proof
    of the real platform, which names `launchctl`: `macos-smoke.yml`, and the
    tests stage of `ci/macos-check.mjs`.
  - **`dispatch.sh` keeps the PATH it was given in front** where
    `RT_TEST_REAL_HOME` is set, as it does on macOS, so the stubs come before
    `/usr/bin`. Outside a test nothing sets it, and its PATH is what it was.
  - **Not covered:** a test that builds an environment from nothing with
    `PATH=/usr/bin:/bin` and uses neither `stubbedPath()` nor `stubsInto()`;
    a program called by its absolute path; a hand run outside a test. A child
    whose environment lacks `RT_STUB_REACHED` meets the stub, and its call is
    not printed.
- **An environment built from nothing** (cron's `PATH=/usr/bin:/bin`, where
  `gcloud` lives on many machines) takes `stubbedPath('/usr/bin:/bin')` from
  `fixtures/stubs.mjs`; a script that puts its own folders first
  (`dispatch.sh`'s `$HOME/.local/bin`) gets a copy there with `stubsInto()`.
- **A test of a real tool runs only where it is opted in:**
  `RT_TEST_REAL_TOOLS=pnpm` (a comma list, or `all`) makes the named stubs
  run the next tool of that name on PATH, and the tests that check the tool
  itself (`pnpm ls`'s selection, `claude plugin test`, the pinned Gemini
  CLI's request) run only then, `unlessReal(tool)` skipping them otherwise.
  Even then the tool runs with the test's own HOME, so with no login. The
  cloud run's system lanes name `pnpm` (`run-tests.sh`): the image's pnpm has
  no login, and its selection test keeps running there.
- **Each test file's process has its own HOME**, a folder under
  `os.tmpdir()` that its children inherit and that goes when the process
  exits, and none of `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `XDG_DATA_HOME`,
  `XDG_STATE_HOME`, `CLOUDSDK_CONFIG`, `GH_CONFIG_DIR`, `CODEX_HOME` or
  `CLAUDE_CONFIG_DIR`, which would point a tool back into the person's. It is
  also `RT_TEST_REAL_HOME`, so the settings loader reads no
  `~/.config/rt-train/` in it, as before; a test's stand-in HOME reads its
  own.
- **No removal the system makes reaches the account's own home under a
  test** (#1348). On train #1285 a lane's bare `node --test` of a file that
  did not import `test-names.mjs` kept the real HOME, and the test removed
  the whole `~/.rational-trains`, a running train's conductors, locks and
  hand-backs with it. `refuseRealHome()` in `rational-trains/lib/files.mjs`
  throws for a path in the passwd home (`os.userInfo().homedir`, which no
  test's `HOME` moves), but under a temp folder inside it, while the process
  runs under a test: `node --test`'s `NODE_TEST_CONTEXT`, which each test
  file's process has and its children inherit, or `test-names.mjs`'s
  `RT_TEST_REAL_HOME`, which a `node <file>.test.mjs` run carries. A path
  is judged where it leads too, so a `--root` that is a link into that home
  is refused (#1832); a link the uninstall removes as a link is judged where
  it lies (`{ link: true }`). Outside a test it changes
  nothing. `train/uninstall.mjs` takes every removal through it (each file,
  folder, link, cache, inbox and worktree) and refuses a HOME or `--root`
  in that home before it writes anything (exit 2); so do `lib/files.mjs`'s
  own removers (`clearPendingNames`, `moveState`), and the skill pointers'
  prune in each Claude folder (`lib/skill-pointers.mjs`), whose
  `RT_CLAUDE_ACCOUNTS` `test-names.mjs` clears.
  `ci/test/real-home-guard-1348.test.mjs` holds it, with the passwd home a
  throwaway folder, and fails a removal added to any of the three files
  past the guard. A test's own `fs.rmSync` stays its own: it removes only a folder it
  made under `os.tmpdir()` (`ops-core.test.mjs` asserts it), and a child
  started with an environment built from nothing carries no mark, so its
  test checks that child's HOME itself (`smoke-machine.mjs`'s `own()`).
- **No test reads the checkout's `rational-trains.env`** (#650).
  `test-names.mjs` names the checkout under test in `RT_TEST_CHECKOUT`, and
  the loader, where the env it is given or its own process carries it, leaves
  out that checkout's file and its primary checkout's, for the deployment's
  name and every other value: a car worktree's local run reads what the cloud
  run reads (no settings file) even where the primary checkout names a
  deployment. A fixture's file is read as a run would, a fixture worktree
  falling back to its primary checkout's included, and so is a copied
  system's own. A test that starts a child with an environment built from
  nothing hands `RT_TEST_CHECKOUT` on itself. The update bridge's settings step writes
  the files under `productRoot(env)`, so its test points `RT_PRODUCT_ROOT` at
  a temporary folder.
- **`names-944` skips only where no deployment is named** (an export): with
  no `rational-trains.env` and no `RT_*` names there is no name to look for.
  It runs in the system's own repository (since #92): there the cloud
  project and dataset are checked over the whole tree, and the repository's
  name and owner are the system's own (`SYSTEM_OWN` in
  `ci/test/names-allowlist.mjs`).

`stubs-2159.test.mjs` holds the layer: the stubs first and failing, the
record and the answers, the opt-in with no loop between two copies, and a
HOME of its own that a run removes.

### The product's suite and lanes are parameters (#1547)

The main suite and any extra lanes are the product's, so three of its facts
(#1545, `rational-trains.product.conf`, read through
`node rational-trains/lib/product.mjs --fact`) name them. **With all three
unset, which is the first product today, the run is what it always was**: the app's
`pretest`, then Vitest with its JSON report, and the same report page and
`summary.json`, byte for byte. A value the loader refuses stops the run before
anything starts. `RT_PRODUCT_FACTS=off` sends the run back to today's path.

| key | what the run does |
|---|---|
| `RT_TEST_COMMAND` | runs this `package.json` script in `RT_APP_DIR` with `pnpm run`, which runs its `pre<script>` first, in place of `pretest` and Vitest. `none`: nothing runs, whatever `RT_TEST_REPORT` says (#1694), and the tests counted are the node --test lanes' sum (#405), or "no tests ran" with none to count |
| `RT_TEST_REPORT` | `vitest-json` (also what unset means once a command is named): the script gets today's Vitest arguments, and it must write the JSON report. **A missing report fails the run.** `none`: no report is read; a named command is judged by its exit status alone (a missing status fails), its tests counted from the node --test summary lines in its output (`ℹ tests N`, `ℹ pass N`, `ℹ fail N`; `tests.from: "suite"` in `summary.json`), and the car report says "test count unknown" where it printed none, never "0/0 tests" (#1635); with no command the report says **"no tests ran"** and the run is judged on the rest |
| `RT_TEST_LANES` | `name=script` pairs. Each script runs from the root with `pnpm run`, beside the system's lanes, its output in `lane-<name>.txt`. **Each is in the verdict**: only a reported 0 passes, and a missing status fails. Each lane gets a tile, a line in the wrapper's output, and a link |

`report.mjs` is told what the run did (`SUITE_COMMAND`, `SUITE_REPORT`,
`PRODUCT_LANES`, set on its own command line). It judges the suite by those,
never by what files the run left: under `none` a stale `vitest.json` is not
read. `summary.json` carries `suite` and `productLanes` only on a run that set
them. Under `none` the test counts are not counts (`vitest.wroteReport` is
false), so BigQuery's `test_runs` stores them as NULL. Tests:
`rational-trains/ci/test/test-command-1547.test.mjs`, which also runs the
script's suite block and its lanes loop in bash, with a stand-in `pnpm`.

**The three cross the Cloud Build boundary as this machine reads them**
(#1588). `cloud-test.sh` resolves them with `product.mjs --fact` (the
environment first, then the product's file), so a refused value stops the run
before anything goes up, and passes them as the substitutions `_TEST_COMMAND`,
`_TEST_REPORT` and `_TEST_LANES`, beside `_PRODUCT_FACTS`. The build's step
holds them as `RUN_TEST_*`, never `RT_TEST_*`, and `run-tests.sh` hands them to
`product.mjs` alone, so no lane's tests read them. Before, they were read only
inside the build, and an `RT_TEST_LANES` set in the caller's environment was
silently the committed file's value there. Empty means unset: the uploaded
product file decides, as before, and under `RT_PRODUCT_FACTS=off` nothing is
passed or read.

**So does the OSV check's `RT_IMPORT_ROOTS`** (#1633, Codex C1 on #1595, the
same class). `cloud-test.sh` resolves it the same way and passes it as
`_IMPORT_ROOTS`; the step holds it as `RUN_IMPORT_ROOTS`, and `run-tests.sh`
gives it to the static stage alone, as `RT_IMPORT_ROOTS`. `none` crosses as
`none` (no folder); empty is unset (the product's file).

**And the system's lanes, `RT_SYSTEM_LANES`** (#2192, Codex C5 on #2163, the
same class). `cloud-test.sh` resolves them with `product.mjs --system-lanes`
(`run` or `skip`) and passes the answer as `_SYSTEM_LANES`; the step holds it
as `RUN_SYSTEM_LANES`, and `run-tests.sh` gives it to that call alone, as
`RT_SYSTEM_LANES`. Before, an override in the caller's environment never
reached the build, so a named deployment's run could read PASSED with neither
lane run. Empty is unset: the build decides from the uploaded file and tree.

### Test Tiers: what a run tests (#1822, #1823, #1827)

Which tier each run is, and the rule a car follows, are `rational-trains/instructions/cloud-tests.md`'s ("Test Tiers"); how the selection is made and run is here.

**Test Tiers' settings (#1822)**, read as one answer by `testTiers()` in
`rational-trains/lib/product.mjs` (`node rational-trains/lib/product.mjs --tests`
prints it), and by the selector below.
`RT_TEST_SCOPE` is `affected` or `full`, the system's default `affected`
(`settings.defaults.conf`); a product or this developer may override it. **A product that cannot select runs full, silently,
whatever it says**: `RT_TEST_COMMAND` is `none`, `RT_TEST_REPORT` is `none`
beside a script's suite (a suite read by its exit alone), or
`RT_PRODUCT_FACTS=off` (the old path, from before the tiers). A `cmd:` suite is
handed the selection whatever its report (#458), so its `none` holds nothing back (#1291). `RT_TEST_ALWAYS` (the product's, unset by default) names the tests
every scope runs, and `RT_TEST_FULL_TRIGGERS` the files whose change makes a
run full: globs from the app's folder separated by spaces, one with no `/`
matching that name in any folder. The system's triggers (`package.json`, the
lockfiles, `.env*`; since #1823 also what the install reads beside them,
`pnpm-workspace.yaml`, `.npmrc` and `.pnpmfile.cjs`, on which `runner-tag.mjs`
rebuilds the image, a tool's `*.config.*` and `tsconfig*.json` /
`jsconfig*.json`: each read by a tool, never imported, so `vitest related`
cannot follow it; since #1827 the cloud run's own files and its selection's,
`cloud-test.sh`, `run-tests.sh`, `test-runner.Dockerfile`,
`cloudbuild-tests.yaml`, `select-tests.mjs` and `run-scope.mjs`, which every
test runs under; since #750 `covering-tests.mjs`, which holds the selector's
guards) stay whatever the product adds: its value adds to them,
never replaces them, and the environment's adds to both (#1823). The first product's
values (#1836) are #1824's replayed candidates, unchanged: always
`src/test/doctrine/**`; triggers `vite.config.mjs src/test/setup.js
src/test/utils/** **/__mocks__/** **/*.generated.*`, and since #2039 the
pretest's generators, `scripts/generate-*.mjs
scripts/metric-formulas-render.mjs`: they rewrite the `*.generated.*` files
in the cloud after the selection, so the tests that read those files are not
in the change's import graph. Tests:
`rational-trains/ci/test/test-scope-1822.test.mjs`.

**The selection (#1823)**: `rational-trains/ci/select-tests.mjs` picks a car's
tests from its diff, here, before the upload (the build has no `.git`), and
writes `rational-trains/ci/test-selection.json`
(`{ version, scope, reason, base, changed, always }`, paths from the repository's
root, gitignored; an affected one also counts the app's test files,
`testFiles`), printing one line, `tests: affected (N changed, M always)
against <base>` or `tests: full (<reason>)`; the reason names a settings file
from the repository's root. The cloud run uploads it and runs it (#1827,
below). **Any doubt is full**: the scope `full` or a product that cannot
select (`testTiers()`), a base that cannot be read, a flag context made at
another commit, a changed file a trigger matches, a deleted file (`vitest
related` cannot find what imported it), or nothing changed. The base is the
flag context's merge base (`--flag-context`, the file `changed-lines.mjs` reads
too), else HEAD's with `--base <ref>`; the working tree counts, uncommitted and
untracked files included. **Affected**: `changed` and `always` together go to
`vitest related`, where a test file runs itself and a module every test that
imports it. `always` is every module of the app `RT_TEST_ALWAYS` names, whatever
its name, and every module of the repository that reads what the import graph
does not show (fs, a child process, a glob, `import.meta.url`, a snapshot
file, an import with a query such as `?raw`, which Vitest drops from the
graph, an import or require of a computed name), found by reading them, not by
a list: the app's tests among them, and any helper outside the app a test may
import (a `*.config.*`, and a test file outside the app, left out). `--dry` prints the selection
(the line on stderr) and writes nothing; `--scope`, `--always` and `--triggers` stand in for the three
settings (#1824's replay passes its candidate facts so); `--full <reason>` writes a full selection for
that reason, reading neither. Tests:
`rational-trains/ci/test/select-tests-1823.test.mjs`.

**The run (#1827)**: `cloud-test.sh` runs the selector after the flag context
and uploads `rational-trains/ci/test-selection.json` beside the other
contexts. **`--release`, `--coverage` (a survey's too) and the new `--full`
force full**, each with its reason (`--full "a release into main runs every
test (--release)"`), whatever `RT_TEST_SCOPE` says: the release queue's run
into `main` passes `--release`, a car's into a train branch nothing. In the
build, `rational-trains/ci/run-scope.mjs` reads it and keeps the run's own
copy in the report folder (`report/test-selection.json`, which `report.mjs`
and `write-test-run.mjs` read there), and prints the paths an affected run
hands **one** `vitest related <changed and always, absolute> --run`, with
today's arguments and its `limit` prefix; a named `RT_TEST_COMMAND` runs its
`pre<script>` (`pnpm run --if-present`), then that same Vitest call. **Any
doubt is full again**, today's commands byte for byte, with the reason kept: no
selection uploaded (the nightly's), one that cannot be read or names no
changed file, a coverage build (`VITEST_COVERAGE=1`), a suite read by its exit
alone, or an `RT_TEST_COMMAND` whose script is not plain `vitest run` (its own
flags would be lost); a helper that fails keeps no copy, and the run is full.
**The scope is said wherever the run is read**: the report's head (`Tests:
affected, N of M files (reason)`, N the files Vitest ran, `?` when it wrote no
report, M the selection's `testFiles`, or `Tests: full (reason)`), a `TESTS`
line under the wrapper's verdict, the car report's "Tests in the cloud" line,
and `summary.json`'s `selection` (`{ scope, reason, testFiles }`, null when the
run kept none). The wrapper's own record of the run
(`~/.cache/rt-cloud-test/<branch>.json`) carries the selection it uploaded,
which the summary's overrides, so a crashed affected run with no summary is
still affected in `test_runs` (#2023). `copy-integrity.mjs` counts the uploaded
file as the launcher's, like the other contexts. Tests:
`rational-trains/ci/test/run-tests-scope-1827.test.mjs`, which runs the
wrapper's and the runner's blocks in bash with a stand-in `pnpm` and `node`.

**The replay (#1824)**: before any run trusts the selection, it is replayed on
history. `node rational-trains/quality/replay-selection.mjs [--runs 50]`
reads the last red car runs from the journal (`test_runs_cars`: clean, full
runs of car branches, not `main` or a train branch, with a failed file in
`test_files`; an affected run records only what it selected, so `scope` must
read full, #1826; a journal whose views predate the column holds no affected
run, and is read without it),
checks each commit out in one scratch worktree under `TMPDIR`
(never under a `node_modules` folder: Vitest excludes those, and nothing would
be listed), runs today's `select-tests.mjs --dry --scope affected` there
against the PR's base with the candidate facts (`--always`, `--triggers`;
the issue's by default), and asks Vitest's own `related` filter which test
files `changed` plus `always` would have run, running none. **A miss** is a
file the full run failed that the selection leaves out; beside it, the
journal's evidence that the change did not cause it: the same file passed on
the same commit (flaky), and the other branches whose runs failed it within
48 hours. It prints the report as Markdown and writes nothing to the journal;
the scratch worktree is removed at the end. Its result, and the facts #1836
hands in, are the comment on #1824. Tests:
`rational-trains/cloud-reviewer/test/replay-selection-1824.test.mjs`.

**A source file's covering tests (#750)**: `coveringTests()` in
`rational-trains/ci/covering-tests.mjs` names every test that can notice one
file change, the set mutator runs per file (#744: a narrower command than the
coverage behind it turned 36.8% into a false 10.5%, #551). It is a pure
function over the tree's files and a reader, and runs nothing. **The system's
suite** (narrowed by #1230: until then it named 439 of 440 test files for
any module, because every module that reads a file, `lib/test-names.mjs`
first, was a seed): the lane tests (`ci/test/*.test.mjs`,
`cloud-reviewer/test/*.test.mjs`) that reach the file, however many steps
away, by
- a relative import (comment lines left out, so a JSDoc type's `import()`
  is no edge);
- a file name: the files a test-side module, a shell script or code that
  reads files (`READS_FILES`) names, such as the CLI a test spawns through a
  helper, or a source a test reads as text;
- a computed import: the modules below its folder that it names by stem or
  by folder (the static stage's adapters).

Beside them, every **unbounded** test: one that imports a test-side module
which lists folders (`readdir`, a glob, `git ls-files`, `git grep`) or builds
a file's name at run time (`` `${name}.mjs` ``), and so can read any file;
on a car's run the reach map (#1511) leaves out the ones it measured and the
change does not reach (#1512, under "A car's system lanes" below), and with
no map, or for the mutator, every one stays.
**The lanes' shared setup**, `lib/test-names.mjs`, runs first in every lane
test (`node --test --import`) whether the test imports it or not: a file in
its import closure is full, and so is every file when that closure cannot be
resolved. **So the setup imports only Node's modules and two of the system's**
(#2609): `lib/env-names.mjs` (the variables' names, the env-file parser and its
`ConfigError`), which imports nothing, and `lib/system-root.mjs` (the
checkout's root), which reads the pin through `lib/pin.mjs`, and that a
release's name through `lib/release.mjs` (#2747): five files with the setup
itself. Never add an import of the core to any of them. `lib/settings.mjs` still exports what moved to the two, so no caller
changed. Until then the setup imported the settings, the config, the board and
gh, 26 modules in all, and every lane test loaded them before the setup had set
the made-up names and the test's HOME. What it needs of the core it holds
itself: the eight names' variables, a copy of `KEYS`' that a test holds equal,
and the stand-in board, left on `globalThis` under
`Symbol.for('rational-trains.test-board')`, where `boardId()` takes it for the
made-up owner and number with no deployment. A car that changes
`lib/settings.mjs` still runs the lanes whole, by the share below and no longer
by this rule: 864 of the 939 lane tests import it themselves (2026-12-22).
What the setup itself reads (the fixture product's file, the stand-in tools)
are its stand-ins, and what two core modules name (`NAMES_ONLY`: the settings
registry's reader lists, and the refresh `lib/stops.mjs` starts, never under a
test) is data, not every test's edges. Tests:
`rational-trains/ci/test/lane-setup-2609.test.mjs`.
**A car's note**, `changelog.d/<n>.md` in the system's folder, is no module and
still not full: it maps to the tests that name the `changelog.d` folder, the
tests that import or run a module that names it, and the unbounded ones. No
module naming the folder, or the setup naming it, is full; any other non-module
change stays full. What the rule does not follow, and the full runs of the
release queue and the nightly train job
catch: a library that lists folders (`lib/boundary.mjs`'s `treeFiles`) when a
test points it at the checkout, and a path a library builds from data.
**The product's Vitest app**:
the file and the selector's always list beside it (`guardedModules()`, the
same scan with the same boundaries) for one `vitest related`. **Any doubt is
the whole applicable suite**: a file not in the tree, not a module, a config,
outside the system's folder (for the system's suite), or one a passed trigger
matches.

**The proof on the checkout (#1230)**: `node rational-trains/ci/covering-proof.mjs
--fallback-share <share>` takes the share, strictly between 0 and 1, as a
required value, and for each declared representative module
(`REPRESENTATIVE`: one per folder, each outside the setup's closure;
`--module` names others) adds a car's note and prints the threshold and the
selected and total test files, the total the checkout's own lane tests; it
exits 1 when one reaches the share. The threshold is **0.55**, and #1229
adopts the same; on 2026-11-17 the six modules selected 222 to 225 of 442
(50 to 51%), most of it the 170-odd unbounded tests. A module the dense centre
of the system imports (`lib/front-matter.mjs`, `lib/issue-refs.mjs`) still
selects nearly every test: the import graph itself reaches them. Its test,
on the real checkout, is in `covering-tests.test.mjs`.
The guards (`READS_FILES`, the test, module and config patterns, the globs)
live in this module and `select-tests.mjs` imports them, so the selector and
mutator read one rule, and the module is a full-run trigger. Tests:
`rational-trains/ci/test/covering-tests.test.mjs`.

**A car's system lanes (#1229)**: a car's cloud run narrows the reviewer and
ci lanes too, whatever the product's own suite can take (the system's own
repository has `RT_TEST_COMMAND=none`, so its suite stays "full, cannot
select" while its lanes narrow). `select-tests.mjs` adds `lanes` to the
selection: `{ scope: 'affected', reason, total, reviewer: [...], ci: [...] }`,
the lane test files `laneSelection()` (in `covering-tests.mjs`) names as the
union of every changed file's `coveringTests()`, a changed lane test running
itself, or `{ scope: 'full', reason }`. It narrows only when `RT_TEST_SCOPE`
is `affected` (`testTiers().lanes`; `RT_PRODUCT_FACTS=off` holds it full) and
the run's label is a car's, `car-<n>` (`cloud-test.sh --label`, from the
branch by `report.mjs --label-of`): the release queue's run (`release-queue`),
`--release`, `--coverage`, a survey, `--full`, an update and the nightly
train job stay full. **Any doubt is full** for the lanes as for the suite: the
suite's own doubts (a trigger, a deleted file, no base, nothing changed), any
changed file `coveringTests()` reads as full (a shell script, a fixture, a
config, a file outside the system, `lib/test-names.mjs` or its closure, a
note no module names), a lane `*.test.ts` file it does not read, a helper that
throws, or more than **0.55** of the lane test files (`FALLBACK_SHARE`,
#1230's proof). In the build, `run-scope.mjs --lanes <dir>` writes each
affected lane's files, NUL-terminated, and `run-tests.sh`'s `system_lane`
runs `node --test` on them alone (both branches, side by side or in turn); a
lane none of the files is in writes `affected: no test file of this lane
covers the change` and passes with 0 tests. A coverage build, a run that skips
the system's lanes (`RT_SYSTEM_LANES=skip`, which drops `lanes` from the kept
copy), a `lanes` that cannot be read, or one naming a file that is not in the
lane's test folder under this run's system folder (`--rt`) runs them whole: a
test's scratch copy of the system, whose image-mode run works in the outer
run's `/app`, carries the uploaded selection of the run around it, and its own
`run-tests.sh` must not narrow on it. **Said wherever the run
is read**: `scopeText()` adds `; system lanes affected, N of M files:
reviewer R, ci C (reasons)` (or `; system lanes full (reason)` when it is not
the suite's), each lane in the head line reads `(affected, N files)`, and
`summary.json`'s and the wrapper's `selection.lanes` carry the counts, not the
lists. **The journal**: a row whose lanes ran affected is `scope = affected`,
so no view of the suite's health counts it; `files_selected` is the lanes'
files plus the suite's (none where no suite ran), null when a count is
unknown; a selection with no `lanes` reads as before. **The queue never
skips its own run after a narrowed one** (#1318): `passedBefore()` in
`train/queue-skip.mjs` does not take a car's last run whose lanes ran
affected (its record's `selection.lanes.scope`), nor a journal row with
`scope = affected` where the system's lanes run, since that one column cannot
tell the lanes from the suite; an affected suite alone, where they are
skipped, still lets a head that already passed through. **Nor after one with no
result of an enforced static tool** (#2341): the run's own record, of the same
run id, must be on this machine and show every enforced tool's result, a tool
only not installed aside, compared with the branch the car merges into
([Static analysis](static-analysis.md#so-does-a-merge-into-a-train-branch-2341)). Tests:
`rational-trains/ci/test/system-lanes-1229.test.mjs`,
`rational-trains/ci/test/queue-static-2341.test.mjs`.

**What the reach map lets a car's lanes skip (#1512)**: on a car's run,
`select-tests.mjs` reads `<state folder>/test-reach.json` (#1511's map, by
`readReach()` in `reach-map.mjs`) and hands it to `laneSelection()`. An
unbounded test is still selected unless **all** of these hold:
1. the map has an entry for it, `bounded: true` with exit 0;
2. the entry's identity is the test's own: its lane's `suite` (`ci`,
   `reviewer`), `component` and `target` null (#1197), so a target's entry
   never stands for another run;
3. no file that differs between the map's commit and the head
   (`git diff --name-status --no-renames -z <commit> HEAD`: a rename is its
   old path and its new) is the test itself, a module it or the setup imports,
   one of its `files`, or under one of its `dirs`; so a merged car that changed
   what a test reaches makes it run until a newer map is recorded;
4. none of the car's changed files is among its `files` or under its `dirs`.

A file added or removed (by the car or since the map) under a folder in
`files` reaches it too, as #1511's "how it reads" says. A test the import
graph reaches runs as before: the map takes away only the blanket "every
unbounded one". **No map** is a map that is missing, unreadable (a test entry
without its `path`, `files` or `dirs`), of another version, of a commit the
checkout does not hold (`git cat-file -e`), or whose diff fails: every
unbounded test runs, and the lanes' reason ends `reach: no map (<why>)`. The
0.55 share and every full-run doubt are unchanged. **Said**: the reason ends
`N unbounded tests skipped by the reach map of <commit8>`, the run's line reads
`system lanes: affected (k of M files, N unbounded skipped by reach)`,
`test-selection.json`'s `lanes.reach` is `{ commit, skipped, kept }`, which
`summary.json`, the wrapper's record and `scopeText()` carry (`…, N unbounded
skipped by reach`). The mutator passes no map and gets what it got before.
**The proof**: `covering-proof.mjs --fallback-share 0.55 --reach <map>` prints
each representative module with its note with and without the map, and exits
1 when one with the map reaches the share. Only the release traces, so until
a release has recorded the machine's map every car runs with "no map". Tests:
`covering-tests.test.mjs` (a stand-in tree and map) and
`system-lanes-1229.test.mjs` (temporary repositories: a fresh map, each "no
map", a renamed dependency, the release staying full).

### A run in parts (#2224)

One run uses one machine. **`run-tests.sh --part i/n`** runs part `i` of `n`
alone, and every part works out the same split from the same inputs, so no
part needs another (`ci/run-parts.mjs`):

- **The durations**: `cloud-test.sh` writes `ci/test-durations.json` into the
  upload (a launcher file, never in the tree): each file's median seconds of
  14 days (`v_slowest_files`, the lanes' files since #2223), and the last full
  run's seconds of the main suite and of each extra lane. With no journal it
  is empty, and every file weighs alike.
- **The split**: the longest item first, each to the least loaded part, a tie
  to the lower part. An item is a lane file, weighed by its recorded seconds
  (a file with none by the median of those recorded), or an indivisible unit:
  the static stage (its seconds from the cores, as #2220 works them out), a
  main suite or an extra lane with no partition adapter, each by its recorded
  seconds.
- **The share**: a part runs the reviewer and ci lanes' files it holds, and
  the static stage (and its pass after the tests), the suite and each extra
  lane only where it owns them. Another part records the owner in its
  `part.json`, reads `RT_TEST_LANES` narrowed to its own lanes, and counts
  nothing twice: its `static.txt` and `vitest.txt` name the part that runs
  them, and a lane it does not own is not one of its lanes. It judges no
  static tool either: its `RT_GATES` keeps the gates and leaves every tool
  out, so a release or `RT_STATIC_MISSING=fail` never fails it on a stage
  another part ran. A system lane with no folder still fails, in every part.
- **No part runs the pass after the tests** (#2225): crapper and mutator read
  the whole run's LCOV, which no part has, so each part defers them to the
  merge, a coverage build's parts included. The static stage's part names
  them in its `part.json` (`deferred`), and its own report reads them as
  deferred, never as tools that did not run, so `RT_STATIC_MISSING=fail`
  fails neither the part nor the merged run on them (#2475).
- **No gcloud from a run on this machine** (#2221): with a BigQuery journal
  such a run writes no durations file; Cloud Build runs and SQLite journals
  do.
- **Vitest is split by its files** when `run-tests.sh` runs it itself (no
  `RT_TEST_COMMAND`, a full run): `vitest list --filesOnly` lists them before
  anything writes into the tree, and each part runs `vitest run` with its
  own. Vitest runs every file whose path holds a filter it is given, so such
  files go to one part together. A script, a `cmd:` suite, an affected run
  or a list that failed runs whole, in one part.
- **Each part's report is its own**: `part.json` names the inputs' digest,
  the loads, the owners and each part's file counts, and `part-run.json` the
  whole run's settings before the part narrowed them (the suite, the lanes,
  `RT_GATES`) and how it ran Vitest, for the merge into one verdict.

**The merge** (#2225), once every part has arrived, from the workspace the
parts ran in: `node rational-trains/ci/merge-parts.mjs <part dirs> --out
<dir>` writes one report folder that `report.mjs` reads as one run's, then
its report and verdict (exit 0 passed, 1 failed):

- the lint, format and type checks, the system smoke and the copy's
  integrity, which every part runs whole, from the first part that failed
  one; the reviewer and ci lanes' outputs joined, their status failing where
  any part's did; an extra lane, the static stage's first pass and a main
  suite run whole, from the part that owns it;
- Vitest split by its files: each part writes a blob report beside its own
  (`vitest-blob/`), and the merge runs Vitest's own `--merge-reports` over
  them with the coverage arguments the parts ran with, so the merged
  `vitest.json` and the app's coverage are Vitest's, never summed by hand;
- each system lane's LCOV merged by `mergeLcov` (`ci/lcov.mjs`) into one
  file, so complementary lines and branches of the parts add up as one run's;
- then the pass after the tests, once, on that aggregate: a part's own
  coverage-dependent result never stands for it.

What the tests' end stopped in a part is said for the whole run with the part's
number (`STOPPED part 2/3's ci lane at …`, #2810), a part kept out of the merge
included.

A part missing, there twice, of another split or commit, or with no report
of its own (no `summary.json` or `part-run.json`) fails the merged verdict,
naming it (`PARTS part 2/3 is missing`, the gate `parts`, which no `RT_GATES`
turns off), and the pass after the tests does not run on a partial coverage.
`parts.json` in the merged folder lists the parts and these problems.

**One run in parts, orchestrated** (#2236): `cloud-test.sh` launches every
run through `lib/test-executor/coordinator.mjs` (by `select.mjs --launch`),
which a car's run, the nightly and the coverage build all take:

- **the parts follow the free capacity**, at most three (the lab's three
  machines halved a run, and each part repeats the checks every part runs
  whole). Kubernetes: the tightest cpu or memory `ResourceQuota` of the
  namespace, against the part's `cpu=4,memory=8Gi`. Cloud Build: the region's
  `concurrent_public_pool_build_cpus` quota (`gcloud quotas info list`, the
  Cloud Quotas API) less the CPUs of the builds running, against the run's
  machine. A quota that cannot be read, or none, is **one part, said on the
  run's first line** (`== the run in one part: the free capacity is unknown
  (…)`), as the run was before, and so is a checkout with no install for the
  merge. **A coverage build** (and a survey) **and a release into `main` run
  in one piece**, said: crapper and mutator score the whole LCOV in the
  runner image, and the release traces the test reach map (#1511), neither of
  which a merge on the launcher can do. This machine (`local`, `image`) runs
  one run at a time and is said nothing;
- **the launch**: Kubernetes one Indexed Job, a completion a part (#2228);
  Cloud Build one build a part, each config the rendered one with its step
  given `--part i/n` and `RUN_JOURNAL=host`, under `_RUN=<run>-part-<i>`, so no
  part writes its own rows. Each part's report folder comes back to
  `<reports dir>/<run>-part-<i>` on the launcher, by its presigned GET or by
  `gcloud storage cp`, never recorded on its own;
- **one verdict**: `merge-parts.mjs` runs from the run's own `source.tgz`
  unpacked, its context files the ones the parts had (the release mark, the
  typing and changed-lines contexts), the checkout's `node_modules` linked,
  into `<reports dir>/<run>`; Cloud Build's copy goes up to the bucket beside
  the parts, so its link and its price (the parts' billed seconds summed) are
  a cloud run's, its price kept even where that upload failed. A part's folder
  is never backfilled into the journal as a run of its own; a Kubernetes
  part's pod workspace reads as `/app`; the merged summary keeps the parts'
  Node version. Then `write-test-run.mjs` records that one report in the
  journal and the inbox, and the wrapper its row, as for any run;
- **a missing or failed part fails the verdict, named**: a part with no
  report is `PARTS part 3/3 is missing`, one whose run failed `PARTS part 2/3
  failed, exit 1` (`merge-parts.mjs --failed`), the gate `parts` failed.

**The walk end to end** (#2234, `ci/test/executor-parts-smoke.test.mjs`):
a stand-in product's two Node lanes, an opaque command suite and a JUnit
extra lane run through `cloud-test.sh` once on this machine and then on the
fake cluster (`ci/test/fixtures/bin/kubectl`), whose Pods run the Job's own
command, `JOB_COMPLETION_INDEX` set: the bootstrap fetches the source by its
presigned GET, or pulls it by its OCI digest, runs `run-tests.sh --part i/3`
and puts its report back. The merged verdict and counts are the single
run's, failing or passing, every test runs once, and the run has one row
pair and one result file, none for a part. A missing part fails the verdict;
a part the quota holds runs once its nudged Job has room; one past its wait
is not run; the nightly coverage build stays in one piece with the single
run's LCOV, which the mutation run reads on the launcher by its share
(#2233), never in parts. The fakes prove none of a real cluster's
scheduling, its registry's login, a NetworkPolicy's timing or another
architecture.

### The run stops itself before the build's limit (#2810)

A build Cloud Build ends by its timeout uploads nothing, so nobody could say what
held it. In a build of `cloudbuild-tests.yaml` the tests now end 240 s before
its limit, the seconds the report and its upload keep: 3000 - 240 = 2760 s from
the script's start, said on its first line, `== tests started, to end by 2760 s`.

- **What it stops.** `by_end` in `run-tests.sh` puts `timeout -k 10 <the seconds
  left>` in front of every command the report waits for: the lint, format and
  type checks, each system lane and its coverage's conversion, each extra lane,
  the system smoke and the copy's check, a part's listing of Vitest's files, the
  main suite and the pretest hook before it. They share what is left: a hook
  gives its suite no time of its own, and what comes after the end is not begun.
  A survey's suite keeps its own limit where that is shorter; the static stage
  has its own, cut only where it starts so late that it would pass the tests' end. The suite's `tee` ends 20 s after the tests' end, so a process
  the suite left behind cannot hold the report.
- **The verdict.** A stopped command's exit, 124 or 137, is its lane's status,
  and the run fails the gate `deadline` too, which no `RT_GATES` turns off.
- **What it says.** `ci/unfinished.mjs` writes `unfinished.json`, and the build's
  log, the summary, the page and `cloud-test.sh` carry its lines: `STOPPED the ci
  lane at 2760 s, 240 s before the build's limit: 2 test files had not ended (a,
  b); 41 had not started`, at most 20 names. The names are a system lane's, from
  `ci/lane-files.mjs`'s records. A product's own suite is said to be stopped,
  with its output so far in `vitest.txt`; its files are not named. A command that
  ended with a timeout's exit before the tests' end (its own limit, or memory
  that ran out) is said with its own second and exit, and fails what it failed
  before.
- **What a system lane was waiting on** (#2854). `run-tests.sh` starts each
  system lane under `ci/unfinished.mjs --watch`, in a process group of its own.
  At the stop's TERM it writes the lane's live processes into
  `<lane>-processes.json`, then ends them: TERM, and KILL after 7 s. The report
  shows, under each file that had not ended, its own process and what ran below
  it: the pid, its parent, its age in seconds, its state and its command, the
  first and last 150 characters of a long one, never its environment. A process
  whose parent had gone, which may still hold a child's output open, is listed
  apart. A list that cannot be read is said, and changes neither the stop nor
  its exit; reading it takes a second at most.
- **A test file whose children have limits** (#2854). `limitTools` and
  `runNode` in `ci/test/fixtures/product.mjs` put `git`, `tar`, `gzip` and a
  node program under `limitedSync`'s supervisor (`lib/supervise.mjs`): at the
  limit the whole group ends, and the failure names the step and its output.
  `copy-refresh-108` and `setup-bootstrap` use them, so a child that never ends
  is one red test after 5 minutes, not a lost run.
- **Where there is no end:** a run on this machine or in Kubernetes, and the two
  scheduled builds, whose earlier steps the script cannot see.

**The times and their limits**, a full run on `E2_HIGHCPU_8`, from the journal:

| day | full runs | median build | slowest build |
|---|---|---|---|
| 2026-12-20 | 23 | 1248 s | 1802 s |
| 2026-12-24 | 54 | 1479 s | 2183 s |
| 2026-12-25 | 56 | 1527 s | 2271 s |
| 2026-12-26 | 69 | 1579 s | 2275 s |
| 2026-12-27 | 23 | 1644 s | 1770 s, and two ended at 2400 s |

About one run in twelve lands on a slow machine, 1.44 to 1.49 times the day's
median: 2370 to 2450 s at 1644 s. What was changed: the build's limit from 2400
to 3000 s, and the step around it (`RT_STEP_CEILING_MIN`) from 45 to 55 minutes,
which holds the 3000 s and the 150 s spent around a build. A deployment that set
the ceiling itself keeps it; one below 53 minutes ends a slow run before the
build does. At 1.49 the tests' 2760 s hold until the median build is about
1850 s. Semgrep's times stand beside its limit on
[its page](static-analysis/semgrep.md#time).

### The test reach map (#1511)

The static rule above keeps every unbounded test in each car's run (182 of
497 lane test files on 2026-11-21): one that lists a folder or builds a file's
name cannot be followed by reading it, though most of those listings are of
the test's own temporary folder. A measurement can tell them apart, so **the
release into `main` traces what each system lane test reaches**, and writes it
down as one map that #1512 selects by. The safe answer, wherever the trace
cannot follow, is "this test stays unbounded".

**The tracer**, `rational-trains/ci/reach-trace.mjs`, does nothing unless
`RT_TEST_REACH` names the folder its records go to. `run-tests.sh`'s
`system_lane` sets it, with `NODE_OPTIONS=--import=<the tracer>`, on a lane
that is not narrowed (no `picks` file), in a run that is not a coverage build,
whose static context carries the release mark (`cloud-test.sh --release`,
`"release": true` in `ci/static-context.json`), where the tree holds the
tracer; through `NODE_OPTIONS` the tracer loads before the lanes' setup
(`lib/test-names.mjs`), so the setup's own imports count, and the `node --test`
line stays as it was. **Only the release traces** because the trace cost more
than a tenth of the lanes' time (the proof below), the issue's limit: the
release queue's run into `main`, once a train, is the map's source; a car's
run, the queue's run into a train branch, `--full`, the nightly train job and
`coverage-daily` never trace.
- **Its owner** is the lane test file, `process.argv[1]` in a `node --test`
  file process (one with `NODE_TEST_CONTEXT`), handed to every process it
  starts as `RT_TEST_REACH_OWNER`; the runner itself records nothing.
- **It records**, as paths from the system's root (`node_modules` and `.git`
  left out), each module resolved or loaded (`module.registerHooks`), each
  path read or tested (`readFile*`, `createReadStream`, `open*`, `exists*`,
  `stat*`, `lstat*`, `access*`, `realpath*`, `readlink*`, `copyFile*`'s source,
  a file `cp*` copies) as a **file**, and each `readdir*`, `opendir*`, `glob*`
  (from its cwd to its first wildcard) and recursive `cp*` as a **listed
  folder**; `fs` and `fs/promises` are patched before the test file loads and
  `module.syncBuiltinESMExports()` makes named imports see it. A test of the
  root itself (`stat`, `realpath` of `.`) is not recorded: the system is
  there.
- **Each new path is appended at once** to
  `<RT_TEST_REACH>/<owner>.<pid>.ndjson` (`appendFileSync`): a first line
  `{ owner, pid, root }`, then `{ f }`, `{ d }`, `{ o }` per path, and
  `{ exit }` at the process's exit. A process killed by `SIGKILL` keeps what it
  had seen; the test file's own process (`root: true`) leaving no exit is a
  failed test.
- **Its environment is the test's own**: the tracer takes its names
  (`RT_TEST_REACH`, `_OWNER`, `_ALIAS`, `_QUIET`) and its `--import` out of
  `process.env` as it starts, and hands them to each child it starts, so a
  test that reads its environment or `NODE_OPTIONS` sees what it saw untraced.

**Children** (`child_process`'s `spawn`, `spawnSync`, `execFile`,
`execFileSync`, `exec`, `execSync`, `fork`): each child is given the trace in
its environment, even where the test passed an `env` of its own, and is judged
before it starts:
- **a node child** (Node itself, or a file outside the machine's `bin`
  folders whose `#!` line runs node, as the rehearsals' stand-ins are) traces
  itself. A program in `/bin`, `/usr/bin` or `/usr/local/bin` is never read
  for its `#!` line: reading those binaries before each spawn hung about one
  traced node process in fourteen at its exit (Node 24 on WSL2, 0 in 120
  without);
- **a stub** (`ci/test/fixtures/bin/<tool>`, unless `RT_TEST_REAL_TOOLS`
  names the tool) reads its own file and `ci/test/fixtures/stub.sh`, both
  recorded;
- **git** over the system, a copy or a folder holding one (its `-C`,
  `--git-dir`, `--work-tree`, `GIT_DIR`, `GIT_WORK_TREE`, a path or an alias's
  URL among its words): its metadata (`rev-parse`, `config`, `init`, `tag`,
  `branch`, `remote`, …) records nothing; a listing records a folder,
  `ls-files`, `ls-tree` and `grep` their own (the root where a word of theirs
  can leave it: `..`, a `:` pathspec, an absolute path), `diff`, `status`,
  `show`, `archive`, `log`, `cat-file`, `blame` and their kin the root; any other
  command (`clone`, `worktree`, `checkout`, `push`, `fetch`, `add`, `commit`, …)
  is **opaque** unless what it makes (a clone's or a worktree's folder, a
  push's repository, else its own folder) lies in an alias and it names nothing
  of the checkout itself. git over a test's own folder records nothing;
- **any other program** is **opaque** when it lives in the system or a copy,
  when a word of its arguments names a path there (an option's value too),
  when its working folder is or holds one, or when its environment does
  (`PATH`, `RT_TEST_CHECKOUT` and `npm_*` apart); a short list of tools that
  read no file of their folder or their environment (`crontab`, `systemctl`,
  `tmux`, `ps`, `sleep` and their kin) is judged by its arguments alone. `env`
  runs its program, judged the same. A shell's line (`exec`,
  `shell: true`, `bash -c`) is judged command by command, and one with a
  substitution, an expansion in braces or a group is opaque wherever it can
  reach the system: its folder, its words or its environment;
- **a worker thread** is opaque: no `--import` runs in it;
- **a child given an `RT_TEST_REACH` of its own** (a test of the trace) is
  opaque, its records its own, and so is **a child measuring its coverage**
  (`NODE_V8_COVERAGE`, the coverage tests' own), which is started untraced:
  the tracer would show in its coverage. A child that inherits its parent's
  own coverage folder is traced as any other (#1919): the tracer is in that
  coverage already, and `test-reach.test.mjs` runs its stand-in lane measured
  that way, so a coverage build measures the tracer's own functions while the
  trace's records stay in their own folder.

**An opaque spawn ends the process's trace**: its test is unbounded from
there, so the process records nothing more and starts its children untraced.
An unbounded test's `files` and `dirs` are what was seen until then, never its
whole reach; the setup rehearsals and the smokes, thousands of stand-in
processes each, cost the trace almost nothing past their first opaque step.

**Aliases and quiet copies**: `copySystem(to)`
(`ci/test/fixtures/product.mjs`) makes `to` an **alias** of the root
(`alias()`, inherited as `RT_TEST_REACH_ALIAS`), so what the copy's code reads
counts as the system's own path, and copies inside `quiet()`, which records
nothing, its children's records neither. The rehearsals' world
(`rehearsal-world.mjs`) makes the candidate's clone an alias before it clones,
and the published repository an alias with the URLs the stand-ins reach it by
(`github.com/<owner>/<name>`, `github.com:<owner>/<name>`); the smoke machine
(`smoke-machine.mjs`) does the same for its system's repository, which its
`.gitconfig` serves as GitHub's. A copy of the root or of an alias outside
`quiet()` records the root as listed, a copy of a copy too: the test reaches
everything, as it does. Where a fixture's own steps cannot establish the
propagation, the test stays unbounded: the setup rehearsals and the smokes
build their releases with `git fetch` into scratch repositories and install
by clones the code under test names itself, so their git commands are opaque.

**The collector**: `node rational-trains/ci/reach-map.mjs --collect <reach dir>… --commit <sha> --out <map>`,
in `run-tests.sh` once the lanes have ended, writes `report/test-reach.json`,
prints its summary into `report/test-reach.txt` and the run's log
(`== reach: …`), and removes the records; `--summary <map>` prints the line
again. **The map** (version 1):

```json
{ "version": 1, "commit": "<the run's commit>", "recorded_at": "<ISO time>",
  "tests": [{ "path": "ci/test/x.test.mjs", "suite": "ci", "component": null, "target": null,
              "files": ["lib/a.mjs"], "dirs": ["quality/views"], "opaque": [], "exit": 0, "bounded": true }] }
```

- one entry per lane test file, the lane's folder listed by `run-tests.sh`'s
  two globs (`cloud-reviewer/test/*.test.mjs` and `*.test.ts` as `reviewer`,
  `ci/test/*.test.mjs` and `*.test.ts` as `ci`; a `.test.ts` with no record is
  unbounded, never missing, #1622) and every owner the records name, sorted by path; its identity the
  one `test_files` keeps (#1197), `component` and `target` null for the
  system's lanes, so Gauge III's targets (#479–#481) add theirs in the same
  format;
- `path`, `files` and `dirs` from the system's root, posix, sorted; `opaque`
  the first words of each spawn it could not follow (a temporary folder's path
  read `<tmp>`); `exit` the test file's own process's, null when it left none;
- **`bounded`** is `exit === 0` with no `opaque`: a test with an opaque spawn,
  a failed or missing exit, or no record at all is `false`;
- **how it reads**: a changed path reaches a bounded test when it is one of
  its `files`, or lies under one of its `dirs` (`.` is every path); a folder in
  `files` was tested, not listed, so only a file added or removed under it
  reaches the test (it can make or remove the folder). An unbounded test
  reaches every change;
- **the summary**: `reach: N lane tests traced, B bounded, U unbounded (K opaque, J failed)`,
  `K` the unbounded tests with an opaque spawn, `J` the rest.

**The machine keeps the newest map**: once the release queue's run into
`main` (labelled `release-queue`, with `--release`) has read its summary, `cloud-test.sh` hands its `test-reach.json` (from the
local reports folder, or `gs://<bucket>/<run>/`) to
`reach-map.mjs --keep`, which copies it to `<state folder>/test-reach.json`
only when its commit is newer than the one there (by the checkout's commit
times; a commit it does not know by `recorded_at`), and never a dirty tree's
map (`<sha>-dirty`: what it reached is code no commit holds, and a car's run
refuses it), which leaves the saved map as it was (#1622); one `== reach map …` line,
never a failed run.

**What it cannot see, and why that is safe**: a read through a file
descriptor handed in from outside, a path a non-node program finds by itself
without any word, folder or variable naming it, and a native addon's own
reads. The first two would need a program the rules above let through, and
the stubs, git's metadata and the listed tools are the only ones; the lanes
hold no native addon. What the module loader itself reads
(`package.json`'s `type`) is a full-run trigger already. The lockfile, the
packages under `node_modules` and the runner image are not system files: a
change there is full by the selection's triggers (#1823).

**The proof on the checkout** (2026-11-24, train 0.7.38's branch with this
change, both lanes with 2 workers on a laptop another lane's suite shared):
`reach: 541 lane tests traced, 365 bounded, 176 unbounded (176 opaque, 0 failed)`.
Of the 195 lane tests the static rule keeps for every change on that tree, the
map bounds 101 (87 of them without listing the root); 94 stay opaque, by their
first opaque step: `bash` on a script of the system (60 tests name it among
their steps), `flock` (20), git `clone`, `fetch` or `add` beside a copy
(37), `tar` over one (11), `sh -c` lines (16), a worker thread (7). The
lanes took 1328 s (reviewer) and 1981 s (ci) untraced, 2363 s and 2176 s
traced, the traced runs under a heavier load (6 to 9 against 3 to 6 on 8
cores): more than a tenth either way, hence the release alone.

Tests: `rational-trains/ci/test/test-reach.test.mjs`, stand-in lane tests
over a system of their own, traced: an import and a fixture, a temporary
folder listed, `quality/views/` listed, a node child given `env: { PATH }`,
`bash` on a script of the tree, git in a temporary folder and `ls-files` in
the root, a `SIGKILL` after a read, a quiet copy, a clone into an alias and
one into a plain folder, a copy of a copy, a failing and a missing test; the
tracer imported but unset changing no byte of a run's output; the machine's
copy; and `run-tests.sh`'s lane and collector blocks.

### The runner image installs the product's packages (#1546)

What the runner image installs is the product's too: `RT_INSTALL_FILTERS`,
pnpm `--filter` selectors separated by spaces, one of its facts (#1545).
`rational-trains/ci/runner-tag.mjs` reads it, and is the one place that does:

- **The Dockerfile names no product** (#1936): its install is a slot that
  `runner-tag.mjs` fills, with the key's selectors, or none (the whole
  workspace) where the key is `none` or unset. The first product's own
  (`@acme/app... @acme/mcp...`, in any order) are written as its image
  always had them, with their note, and they are the old path under
  `RT_PRODUCT_FACTS=off` (`OLD_INSTALL_FILTERS`, with #1581): the first product's
  Dockerfile and **tag are origin/main's, byte for byte**, no rebuild
  ([below](#the-systems-runner-image-names-no-product-1936)).
- **The selectors are written into the Dockerfile the build is given**
  (`runner-tag.mjs --dockerfile <file>`, which `ensure_runner` in
  `rational-trains/ci/lib.sh` and the daily coverage build stage in place of a
  copy), and the tag is a hash of *that* file, so a changed filter is a new
  image, never a stale one reused.
- **The workspace is `pnpm-workspace.yaml`'s**, not folders named `apps/` and
  `packages/`, and every manifest of it is hashed, whatever the filters
  (#1936: the first product's tag always hashed them all, and the frozen lockfile moves
  with any dependency they name). **The selection is pnpm's own** (#1588, checked against `pnpm ls
  --filter` on pnpm 10.33, and a test asks pnpm again wherever it runs): a
  `^` beside the `...` selects the neighbours only, the package itself left
  out, so `a^...` is a's dependencies, `...^a` its dependents, and `!a^...`
  keeps `a`. The root's `package.json` is a package too, selected by its name
  or `./`; its manifest is hashed always, once. A block or one flow list in
  `pnpm-workspace.yaml` is read, and a comment line ends no list, wherever it
  starts; any other form, or a list naming nothing, stops the tag. Every manifest
  is still staged: the frozen lockfile names them all. A selector that names
  no package stops the tag with one sentence, rather than build an image that
  installs nothing.

Not a Docker build argument, on purpose: declaring one changes the
Dockerfile, and so the tag of every run. A
product that sets other filters should also run
`rational-trains/ci/coverage-daily.sh schedule` once, since the schedule keeps
its own copy of the build. Tests: `rational-trains/ci/test/runner-tag-1546.test.mjs`.

### The runner image installs by the product's own lockfile (#1695)

The image installs **the product's own dependencies, by its own package
manager**, which `runner-tag.mjs` reads from the lockfile at the
repository's root:

| manager | the lockfile | the install line | the tag hashes |
|---|---|---|---|
| **pnpm** | `pnpm-lock.yaml` | pnpm at the version `packageManager` pins, then `RUN pnpm install --frozen-lockfile` with `RT_INSTALL_FILTERS` as above `&& pnpm store prune` | the lockfile, `pnpm-workspace.yaml`, the Dockerfile, a tracked `.npmrc` and `.pnpmfile.cjs`, every manifest of the workspace |
| **npm** | `package-lock.json` | `RUN npm ci && npm cache clean --force`, and no pnpm: the whole package | the lockfile, that Dockerfile, a tracked `.npmrc`, the root's `package.json` (its dependency fields and the scripts install runs) |
| **npm, installing nothing** (`RT_INSTALL_COMMAND=none`, #604) | none asked for | `# RT_INSTALL_COMMAND=none: the product installs nothing` in its place | that Dockerfile and the root's `package.json` (its dependency fields and the scripts install runs) |
| **the image profile** (a command, #457) | none asked for | `RUN <the command>`, over `RT_INSTALL_INPUTS`, in the system's image or the product's own (`RT_RUNNER_DOCKERFILE`) | that Dockerfile and the inputs' bytes ([Product seams](product-seams.md#the-runner-seams-image-profile-457)) |

- **The install is a command the product's agent sets** (#604), never
  guessed from the product's files: `RT_INSTALL_COMMAND`, in
  `rational-trains.product.conf`, which the wizard asks where the root has no
  lockfile (below). **Unset, the lockfile decides, as above, byte for byte.**
  `none` installs nothing and asks for no lockfile: npm, which ships with Node,
  runs the scripts, and the image has no install line. Any other command is
  the image's profile (#457), which installs by it over the files
  `RT_INSTALL_INPUTS` names and refuses it without them. With neither
  lockfile nor key, the refusal names the key.
  `cloud-test.sh` resolves the key before the upload and hands it to the build
  as `_INSTALL_COMMAND`, which `run-tests.sh` gives to `runner-tag.mjs
  --manager` alone, as `RT_INSTALL_COMMAND` (empty: unset, the product's file
  decides); a run on this machine gets it the same way. The lane brief's
  install line reads it too (`brief-check.mjs`): `none` is "no install", a
  command runs in the car's worktree
  (`rational-trains/ci/test/runner-npm-1695.test.mjs`).

- **The first product's tag, Dockerfile and install line are byte for byte as before**: it
  has `pnpm-lock.yaml` alone, and its render is origin/main's
  (`rational-trains/ci/test/runner-tag-1546.test.mjs` holds a first-product-shaped
  workspace against both values written there, #1936).
- **One repository, the tag apart.** Every product's image is
  `<RT_RUNNER_REPOSITORY>/app-test-runner:<tag>`, built by `ensure_runner` from what its
  tag hashed, or pulled when it exists; no repository, secret or account is
  added for a second product. Two products share an image only when every
  input is the same, the `name` of their `package.json` included.
- **For npm, `RT_INSTALL_FILTERS` is `none` or unset**: `npm ci` installs the
  whole package. pnpm selectors there stop the tag, as do npm workspaces (only
  the root's two files are staged), both lockfiles at the root, or neither:
  one sentence each, never a guess. Only a pnpm product's image installs pnpm
  (#1936, below).
- **The scripts run with the same manager** (#1787): `run-tests.sh` reads it
  once, by the same reader (`node rational-trains/ci/runner-tag.mjs
  --manager`, over the uploaded tree), and stops on the same two refusals;
  only where a lane runs a package script, so a product whose lanes run none
  is asked for no lockfile (#457).
  pnpm runs `pnpm run <script>` and `pnpm exec vitest`, the first product's commands byte
  for byte as before; npm runs `npm run <script>`, with `--` before the
  arguments it forwards to the suite, and `npx vitest`. pnpm 10 refuses a
  project whose `package.json` says `"packageManager": "npm@…"`, so without
  this an npm product's lint, type check, format and suite would never run
  (`rational-trains/ci/test/run-npm-1787.test.mjs`).

### The system's runner image names no product (#1936)

Gauge II's first cut: `rational-trains/ci/test-runner.Dockerfile` holds the
system's tools and two slots, and no product's package, selector or pnpm
version. `runner-tag.mjs` fills them from the product adapter
([Product seams](product-seams.md#the-product-adapter-1935)):

- **The manager's slot** installs every manager but npm, which Node brings,
  whatever the adapter names its scripts manager (#1994 C3):
  `RUN npm install -g <manager>@<version>`, the version read from the root
  `package.json`'s `packageManager` (`pnpm@10.33.0`, a `+sha512…` suffix
  left out), never typed in the system's file. npm's image has none. A declared
  command's image gets the manager the command runs, read past leading
  `NAME=value` words (`CI=1 pnpm install`), and the adapter's scripts manager
  where it is one the JS adapter knows (#2339); a command that runs neither
  gets none. A pin missing,
  of another manager or not an exact version stops the tag in one sentence.
- **The install slot** takes the adapter's install words for the lockfile it
  reads (`pnpm install --frozen-lockfile`, `npm ci`), the selectors, and the
  manager's clean-up; `none` and a declared command fill it as before (#604,
  #457). A root with no JS lockfile and no `RT_INSTALL_COMMAND` is refused
  naming the key.
- **The first product's render is origin/main's, byte for byte**: its selectors are
  written with the note its image was built with, and its tag holds
  (`runner-tag-1546.test.mjs` writes both values for a first-product-shaped
  workspace; the first product's real checkout rendered `90cd833d7abbd2ba` before and
  after). Every other product's image moves once: npm's loses pnpm, and a
  pnpm product with no key installs its whole workspace instead of the first product's
  selectors, which named nothing there.
- **`ci/link-modules.mjs` links nothing for a declared adapter whose install
  makes no `node_modules`**, and says so on stderr: one that is not JS, unless
  its installing lockfile at the root is npm's, pnpm's or yarn's (#2339). The
  declaration is read at the product's root, where the command starts
  (`local-run.sh`'s unpacked source), never in the workspace, which is still
  empty when it is linked (#1994 C1). Unset or `none`, it links what the
  image installed, as the image falls back to JS's install (#1994 S2). An
  image profile's own install (a `.venv`) is still linked by `local-run.sh`'s
  loop.
- **jscpd starts the app's own binary** (`ctx.appBin('jscpd')`, as eslint and
  knip do), never `pnpm exec`: an npm product's image has no pnpm now.

Tests: `rational-trains/ci/test/runner-tag-1546.test.mjs`,
`runner-npm-1695.test.mjs`, `runner-image-457.test.mjs` and
`local-run.test.mjs`.

### The runner image carries crapper and mutator (#742)

Both of Uncle Bob's tools (github.com/unclebob/crapper, github.com/unclebob/mutator)
read six languages, so they belong in the language-neutral image (#690,
decision 3). They are Python with no releases, so the image installs them
**by commit**, in one venv, `/opt/unclebob` (mutator imports crapper from its
own environment), linked as `crapper` and `mutator` in `/usr/local/bin`:

| pin | in `rational-trains/ci/test-runner.Dockerfile` |
|---|---|
| crapper | `ARG CRAPPER_COMMIT=6fd92c4c9bcc56efb64a2f8743d5a2993bcfd42d` |
| mutator | `ARG MUTATOR_COMMIT=a5a0cb803b66e0cdb8bf471b3b08af701d424a41` |
| their parser libraries | `tree-sitter==0.26.0`, `tree-sitter-language-pack==1.25.0`, the versions the trial ran (#551) |

**No run downloads a grammar.** The language pack fetches a grammar on its
first parse (about 25 MB, into the user's cache folder). The image sets the
pack's own setting, `TREE_SITTER_LANGUAGE_PACK_CACHE_DIR=/opt/unclebob/grammars`,
and fetches JavaScript, TypeScript, TSX and Python there at build time. The
build then scores a probe file with `TREE_SITTER_LANGUAGE_PACK_MANIFEST_URL`
pointed at a dead address, so an image whose parse would still reach the
network never builds. A language outside those four would still download:
add it to the build's `download([...])` list first. **A run is not root**
(`--user <uid>:<gid>`, or a Pod's non-root user; #2205): the pack writes its
folder owner-only, so the build opens it to every user (`chmod -R a+rX`), and
both probes, crapper's score and `mutator --scan`, run as `nobody`; an image
whose grammars only root could read never builds
(`rational-trains/ci/test/tree-files-2205.test.mjs` reads the step).

**A linked `node_modules` is not a file of the tree** (#2205): the image run
links the image's modules into the workspace, and a link is not a directory
to git, so `.gitignore` names `node_modules` without the slash, and
`treeFiles()` (`lib/boundary.mjs`), the walk every taboo scan and the covering
proof read, keeps only files and links to files.

**The built image is run as a test run meets it** (#2219): any user
(`--user 12345:12345`) with no network (`--network none`), which Cloud Build's
own root with network never is. `ensure_runner` stages
`rational-trains/ci/runner-hermetic.mjs --stage` beside the manifests, the
probe with what it imports (the tree's walk, `lib/boundary.mjs`, which the
taboo scans and the covering proof read) and the image profile, never in
the image's inputs or its tag, each folder 0755 and each file 0644 whatever
the umask, so the probe's user reads them (#2475); `ci/runner-build.sh`, after the build,
copies it into a container of the new image on each platform and runs
`--check`, so a failure tags no image. The check runs git and bash, then, for a
factory-rendered image only (the system's Dockerfile, no
`RT_RUNNER_DOCKERFILE`), crapper and `mutator --scan` over a probe file: a
custom image needs no crapper or mutator. Then it walks a writable copy of
the source with `node_modules` linked to a folder, without `.git` and with
it, and fails on any entry the walk lists that does not read as a file. The factory's own CI does the same on every pull
request that changes the image (`.github/workflows/runner-image.yml`), and
runs `rational-trains/ci/test/runner-hermetic.test.mjs` against that image:
the check fails with the grammars made root-only or with the old walk.

**The runner image is multi-arch, in any OCI registry** (#2231): one image
for `linux/amd64` and `linux/arm64`. Every tool the Dockerfile downloads
(OSV-Scanner, gitleaks, oras) is its own architecture's file
(`dpkg --print-architecture`), each checked against its own SHA-256,
`<TOOL>_SHA256_AMD64` and `<TOOL>_SHA256_ARM64`; `ci/image-pins.mjs`'s scan
fails where one is missing, where oras's differ from its `ORAS`, or where a
download names one architecture. The pip packages are wheels per
architecture, and the language pack checks its grammars against its own
manifest. The image carries `openssh-client`, so a clone inside it goes over
ssh as well as HTTPS.
- **One build, every platform**: `ci/runner-build.sh <image>:<tag>
  <context>` builds both platforms with `docker buildx` (`moby/buildkit`,
  pinned), pushes them by digest alone, runs the probe on each platform,
  and only then writes the tag. A product's own Dockerfile
  (`RT_RUNNER_DOCKERFILE`) is built for amd64 alone. Cloud Build runs it
  after registering QEMU on its own machine (`tonistiigi/binfmt`, pinned;
  `ci/cloudbuild-runner.yaml`, an hour's limit for the emulated half).
- **Any registry**: `RT_RUNNER_REGISTRY=<registry>/<path>` names the image's
  repository; `ensure_runner` reads its tag there with `oras resolve` and,
  where it is missing, runs the same script on this machine, by its own
  docker and registry login; that engine must already build arm64 (Docker
  Desktop does), since registering QEMU is a change to the machine the
  script never makes. A Cloud Build run pulls the image from there,
  so it must be one Cloud Build can read. `none`, the default, is Artifact
  Registry's, built by Cloud Build as before.
- **Local runs build natively** (`ci/local-run.sh`), and the nightly and
  coverage builds' fallback build takes the machine's platform: no
  `--platform linux/amd64` is forced anywhere.

**To move a pin:** change the commit (or a version) in the Dockerfile and its
ARG, read the tool's changes between the two commits, and let the PR's own
cloud run rebuild the image (its tag hashes the Dockerfile, and the Dockerfile
is a full-run trigger): the build fails on `crapper --help`, `mutator --help`
or the probe. Never `gcloud builds submit` by hand. A pack version moves
the grammars' folder too (`…/tree-sitter-language-pack/v<version>/libs`), and
the build fetches them again. Tests: `rational-trains/ci/test/static.test.mjs`
reads both ARGs.

### What a product must provide, and what it may leave out (#1694)

The run takes the product's stages as it has them. **The first product has every one, so
its run is what it was**: every stage, lane, status and verdict, and the
wrapper's line (`rational-trains/ci/test/product-stages-1694.test.mjs` runs
the script's stages over the first product's two `package.json` files and judges the
report). Another product, `rational-delivery`'s Astro site first, may lack
most of them:

| what | the product provides | without it |
|---|---|---|
| the app | `RT_APP_DIR` and its `package.json` (`.` for an app at the root, #1693) | the run stops, naming the file |
| lint, type check | the app's `lint` and `typecheck` scripts | **`absent`**: neither pass nor fail, a tile that says so, and no typing ratchet (it judges what the type check checks). Only a `package.json` that parses and names no such script is absent: one that cannot be read runs the stage, which fails |
| the main suite | `RT_TEST_COMMAND` and `RT_TEST_REPORT` (#1547) | `RT_TEST_COMMAND=none` is **no suite**, whatever `RT_TEST_REPORT` says, which fails nothing. Its tests are then **the present node --test lanes, summed** (#405: the reviewer, runner and services lanes and `RT_TEST_LANES`, counted as Vitest counts: `ℹ cancelled`, a timed-out test among them, with the failed, `ℹ todo` with the skipped; every summary of a lane's log, #506: a script may chain runs), in the summary line, the report's tiles and `test_runs`' `tests_*`; with no lane present, one crashed (a non-zero status, nothing counted), or one with no node --test summary (no `ℹ tests N` line: a Playwright or Vitest lane, #506), "no tests ran" and NULL counts, never 0. With a main suite the lanes stay out of the counts |
| the format lane, the services lane, extra lanes | the root's `format:check` and `test:services`, `RT_TEST_LANES` | `absent`, as before (#1543, #689); none named, none run |
| the app's `.env` | `RT_APP_ENV_SECRET`: a Secret Manager secret in the deployment's project, or `none` | The first product's file names `ci-app-env`. Unset (or `RT_PRODUCT_FACTS=off`) is `ci-app-env` for the first deployment, and **`none` for a named deployment** (`RT_DEPLOYMENT`): no run of a named deployment reads the first product's secret unless its product file names it. `none` sends a build with every line marked `# app-env` taken out (`cloudbuild-tests.yaml`, `-sweep`, `-e2e`), so nothing is fetched and no `.env` is written; the sweep's dev-Supabase check has no `.env` to read then |
| a static tool | the npm packages its adapter takes from the app (`FROM_APP`: ESLint, knip, dependency-cruiser, jscpd, and the `rt-` tools' ESLint and jscpd), and the files it cannot run without (`FROM_ROOT`, #1753: `.semgrep.yml`, `.gitleaks.toml`, a lockfile for osv (`pnpm-lock.yaml` or `package-lock.json`), and knip's, dependency-cruiser's and jscpd's configs in the app) | **`not applicable`**, with the reason, when one of the packages is neither declared in the app's `package.json` nor installed in its `node_modules`, or one of the files is not there: no figure (`count` NULL in `static_findings`), never a failure, at a release too, and never "did not run", which #1700 makes fail a release |

**The system's own lanes run from the system.** The reviewer and runner lanes
are `node --test --import ./rational-trains/lib/test-names.mjs
'<rational-trains/cloud-reviewer/test or rational-trains/ci/test>/*.test.mjs'`,
run by `run-tests.sh` itself, never through a product's script: a product needs
no `test:reviewer` or `test:ci` (the first product's root scripts stay, for its developers).
A lane whose test folder is gone fails. `RT_APP_ENV_SECRET` crosses the Cloud
Build boundary as `_APP_ENV_SECRET`, resolved by each launcher with
`node rational-trains/lib/product.mjs --app-env-secret`, and the step holds it
as `RUN_APP_ENV_SECRET`. The daily coverage build (`coverage-daily-build.json`)
is the first product's and still names `ci-app-env`.

## Not done, on purpose

- **No cross-run context cache.** Gemini CLI puts per-run content ahead of the
  prompt, so only the turns within one review hit the cache. That is still 88%
  of the input in replay 2. Raw Vertex calls with a stable prefix do hit the
  cache across runs (63% on a repeat), if that is ever worth a custom runner.
- **The reviewer's models live only on `global`** (and, for Gemini 4 Argon,
  the multi-regions `us` and `eu`): `gemini-3.1-pro-preview` is not on
  `europe-west4`, and `gemini-4-argon` answers 404 on `us-central1`. That is
  fine for our own code, and something to remember before sending anything
  that belongs to a client.
