# Reviews: how a diff is reviewed, and the ladder of rounds

Read before reviewing a diff or triaging a review (#1443: `CLAUDE.md` names
this file and loads none of it). Each rule is a line or two; its reasons are on
the page it links.

## Reviewing a diff: dispatch in parallel, analyse afterwards

Review earns its keep (2026-09-25: nine critical defects reading had missed,
one a money dialog that wrote `0.00` because `Number('') === 0`): the rule is
"review at the right size", not "review less"
([Cloud reviewer](/docs/designs/cloud-reviewer.md)).

**Dispatch every specialist in ONE message, then analyse:** read all the
reports, deduplicate by fingerprint, only then fix.

**Size the pass to the risk, not to the line count.**

| what the diff touches | the pass it gets |
|---|---|
| money, schema, auth, anything a migration follows | the full set, then a verification pass over the fixes, by the ladder below (two rounds, three by the car's `**Review rounds:** 3` line); **the reviewers the car's round 1 starts** (Sonnet, and whoever `RT_CAR_REVIEWERS` adds) |
| logic: rules, data, algorithms | the specialists the diff calls for, then a verification pass; **the reviewers the car's round 1 starts** (Sonnet, and whoever `RT_CAR_REVIEWERS` adds) |
| UI, copy, presentation | testing + design, in parallel; **the reviewers the car's round 1 starts** (Sonnet, and whoever `RT_CAR_REVIEWERS` adds) |
| docs, config | tests and the linter; **the reviewers the car's round 1 starts** (Sonnet, and whoever `RT_CAR_REVIEWERS` adds) (little to read, and cheap) |

**Sonnet reviews every car; Codex and Gemini its round 1 where `RT_CAR_REVIEWERS` names them; Codex the train too** (#479, #1567), by the
`train-review` skill once the PR is open.
- **Sonnet 5.6 at high effort** (`rational-trains/cloud-reviewer/claude-pr.mjs`, local):
  **its triaged verdict gates the release queue.**
- **Gemini** (cloud) reviews **round 1 only** (#774) and **does not gate**
  (#475): a real P1/P2 it lands after the merge is fixed before the train
  closes. Its model is the job's `REVIEW_MODEL`: **Gemini 3.1 Pro since
  2026-10-15**, after Gemini 4 Argon's two-car trial (#974, #1022); the next
  decision on it is the reviewer spike (#1697 D2). Switching and rolling back
  are in [Cloud reviewer](/docs/designs/cloud-reviewer.md#the-model-comes-from-the-job-gemini-31-pro-after-the-argon-trial-974).
- **The system's defaults (#185): Sonnet alone per car** (`RT_CAR_REVIEWERS=sonnet`,
  at `RT_SONNET_EFFORT=high` unless the car's `**Review effort:**` line says
  otherwise) **and Claude alone per train** (`RT_CLOSEOUT_REVIEWERS=claude`,
  Opus 5.6 at xhigh). Gemini, DeepSeek, Kimi and Codex each review only where
  the product's own line names them, once their keys are there.
- **Who else reviews round 1 is `RT_CAR_REVIEWERS`** (#1707; the car's own
  `**Reviewers:**` line wins): a product may add **Kimi K3.1 Pro in Gemini's
  shadow**, round 1 only, never gating, never waited for; the swap is the
  owner's decision on #1707
  ([Cloud reviewer](/docs/designs/cloud-reviewer.md#the-per-car-reviewers-and-kimi-in-geminis-shadow-1707)).
- **Codex reviews every car in round 1, on the ChatGPT plan alone** (#1567,
  where `RT_CAR_REVIEWERS` names it; #479 turned it off for money, which the
  plan no longer costs): `codex-pr.mjs`, beside Sonnet, in the background,
  waited for up to its `--timeout`. It starts only on a confirmed ChatGPT
  login and never retries on the Platform key: another login, or the plan's
  limit, is its column's word in the car report ("Codex: plan limit reached,
  not run"). Its run never holds the car and never stands in for Sonnet's
  review; its verified real P1 and P2 are fixed as Sonnet's are. Rounds 2 and
  3 are Sonnet's alone. A person's gstack keeps its own off
  (`codex_reviews: disabled`). A Codex run that read no file's content is a
  FAIL that names the cure (#2100): `FAIL (read no file …)`, and a refused
  sandbox (`bwrap: …`) adds its cure; a car's Codex skips a host whose
  sandbox is known refused, and the car goes on Sonnet's round (`doctor.mjs`
  prints the cure).
- **Codex reviews the whole train once, at the close-out** (#467), with DeepSeek beside it (`deepseek-train.mjs`, with
  tools, never gating, #987) and Claude (`claude-train.mjs`, Opus 5.6 at
  xhigh on the operator's own login, #184), each only if
  `RT_CLOSEOUT_REVIEWERS` lists it (#1705; one left out exits 0 and says it is
  off). Codex also reads the release PR at 2b, its commits after the train's
  last merge (`codex-train.mjs --release`), and the queue holds the PR on it (#2117).
- **Every reviewer reviews under a focus, `general` for all of them for now** (#1576):
  `RT_REVIEW_FOCUS`, which chooses its prompt (`general` is today's) and is
  shown in each round and car report. A focus is a prompt file and a value,
  never a ladder change ([Cloud reviewer](/docs/designs/cloud-reviewer.md#each-reviewers-focus-general-alone-for-now-1576)).
- **Every kept finding is verified against the code before it counts.** A
  model's `FAIL` does not block a car by itself; a verified real defect does.
- **The verifier is never the car's developer** (#1574): the lane records
  itself as the car's author (`rational-trains/lib/execution-identity.mjs --author <car>`)
  and fixes findings; a fresh read-only session judges them
  (`rational-trains/cloud-reviewer/verify-findings.mjs --pr <PR> --model <model> --post`).
  Each verdict keeps its verifier and model in the rounds and the car report,
  and the queue holds a verdict any of the car's authors could have given, naming
  that session; on Claude Code the conductor shares its lanes' session, so it
  verifies none of their findings either
  ([Train lanes](/docs/designs/train-lanes.md#4-what-a-lane-does)).
- **A finding on a locked test goes back to the test's author** (#1741): on a
  bug-fix car whose failing test another session wrote first
  ([Locked tests](/docs/designs/locked-tests.md#4-the-way-back)), the car
  report's **Locked test:** line and Sonnet's prompt name the files and their
  author. The developer never edits, moves or deletes them: a verified `real`
  finding on one is fixed by a flag that names it
  (`rational-trains/train/locked-tests.mjs flag --finding <id>`), the author
  revises or keeps the test, and the finding's note (`real: fixed in <sha>`)
  names the author's revision commit. A finding on them by a reviewer of the
  author's own model is marked `(own model's test)` and verified as any other.
  The release queue holds a car whose locked file at its head is not the
  journal's record; `locked-tests.mjs check --car <car> --train <train>` prints
  that verdict before the PR.
- **A last round's real P1 is released only when verified fixed at the PR's head** (#1575):
  a later commit alone releases nothing. Once its fix is pushed,
  `verify-findings.mjs` hands a fresh session that one finding again (its
  place, its quote, the fix) at the new head, a cheap re-read, never a new
  round. Its `fixed` (`R2S1=fixed`) is recorded beside the finding's `real`,
  which stays: the fixed head, the verifier and the time. The queue lets the
  car merge only where that head is the PR's head now and the verifier did not
  write the car; a commit after it wants the re-read again, and so does a later
  verdict on the finding, `real` again included (#1605).
- **A last round's real P2 that is the car's own regression, or in its subject, is fixed by the car at its head, with no new round** (#2164):
  the exception, for the car's own work, to the Authority's line that a
  review's verified P1 or P2 becomes a fix car (#2203). The verifier gives
  each real P2 its kind with the evidence (`R2S1=real@regression:<note>`):
  `regression` (a line of the car's diff brought it in), `in-subject` (the
  files and the behaviour its issue names) or `other`; `verify-findings.mjs`
  hands it the car's issue and its diff. In the car's last round (2, or 3 by
  its line) a `regression` or `in-subject` P2 holds the release as a last
  round's P1 does, until a session that did not write the car verifies its fix
  at the PR's head (#1575). An `other` P2 holds nothing and goes to the
  known-issues issue, the only P2 `known-issue.mjs` files. A real P2 with no
  kind recorded (one judged before #2164) is never read as `other`: it holds
  the release, and is not filed, until a fresh `verify-findings.mjs` run,
  which offers it again, gives it one.
- **A gating review that read too little of a large car gets one cross-check,
  then counts** (#1136, #1544): on a car of `RT_REVIEW_READ_GATE_FILES` (8)
  changed files or more, a Sonnet review that opened under
  `RT_REVIEW_MIN_READ_PERCENT` (30) of them is run once more by
  `claude-pr.mjs` itself, its focus naming the unread files. After that one
  cross-check session the round counts, whatever it read; the share is the
  union of both tries. Never a third run. Only a thin round with no
  cross-check (one recorded before this rule) takes no place, and the queue
  holds the car. Every reviewer's share is in the car report; the others' is
  report-only ([Cloud reviewer](/docs/designs/cloud-reviewer.md)).
- **The queue merges on the journal's evidence, never on the PR's text** (#1508):
  a real finding's outcome is its note (`real: fixed in <sha>`), and a real
  finding with none, a pending one, or one the report counted whose row the
  journal lacks holds the car; post the car report again once it is given. A
  car that changes the product's `ui` paths records its proof before its last
  report (`rational-trains/ci/car-proof.mjs`, or a passing flow run) on its
  head or on an earlier one with no UI change since
  ([Cloud reviewer](/docs/designs/cloud-reviewer.md#the-queue-merges-on-the-journals-evidence-1508)).
- **The car report** (`rational-trains/cloud-reviewer/car-report.mjs --post`) goes on
  the PR. A car ends with `node rational-trains/quality/prod-verify.mjs --version
  <version as read> --pr N` after the merge: **remove the worktree only after
  it** ([Quality metrics](/docs/designs/quality-metrics.md)).

**Repeat rounds only where they earn it: the ladder** (#600; a
[round](/docs/glossary.md#round) is one review of one commit of the PR). The `train-review` skill and the train
template carry the same table (`ladder.test.mjs`):

| round | who reviews | when it runs | what blocks the merge | everything else |
|---|---|---|---|---|
| **1** | Sonnet, and whoever `RT_CAR_REVIEWERS` adds (Codex and Gemini among them) | always | verified real **P1 and P2**: fix them | P3 and "Known issues" lines: verify against the code, then into the train's ONE known-issues issue if they fail silently (#1159) |
| **2, the last by default** | Sonnet alone | only after round 1's fixes | verified real **new P1**: fix it; a car with `**Review rounds:** 3` fixes a new P2 too, a two-round car one that is its own regression or in its subject, at its head with no new round (#2164). None found: **green light** | another P2 of a two-round car: verify, then append to the known-issues issue; P3 as round 1 |
| **3**, only with `**Review rounds:** 3` | Sonnet alone | only if round 2 found and fixed a P1 or P2, and the car's issue says `**Review rounds:** 3` with its reason (#1776) | verified real **P1**, and a **P2 that is the car's own regression or in its subject**, fixed at its head with no new round (#2164) | **another P2: verify, then append to the known-issues issue; P3 as round 1** |
| 4 | — | **never** | — | — |

- "New" means not reported in an earlier round: something missed earlier, or a regression the fixes caused.
- The ladder computes "new" from the findings' keys (#1594): a finding is new when no earlier round reported its key, and of unknown novelty when it or an earlier report has no key (a round saved before #1584). A repeat earns no further round, yet it still blocks until a session that did not write the car verifies its fix at the head (verify-findings.mjs, #1575). The car report shows each finding once, with its status and the reviewers and rounds that saw it.
- A stale review is not a reason for a round on its own. Only the ladder starts a round.
- Gemini (#774) and Codex (#1567) review round 1 only. Rounds 2 and 3 start neither, and the car report reads "not run (round 1 only)" there: never a missing review, and never a reason to run a model again.
- Two rounds by default (#1776). A car takes a third only with a `**Review rounds:** 3` line on its issue and the reason under it, as money code may; without it the review tools refuse round 3.

A fix needs no step before its push: a review of an earlier commit is kept as
that commit's round (#621).

**No gate beside the ladder** (#2157): a reviewer that the owner, a product's
brief or a session adds is a round-1 reviewer. It goes into `RT_CAR_REVIEWERS`
or the car's `**Reviewers:**` line, and the ladder holds it as it holds
Sonnet's partners: its P1 and P2 verified, then fixed; its P3 to the
known-issues issue; no round of its own after round 1. A brief that asks for
another gate is turned into that setting, and the conductor says so on the
train issue once. No session runs a review loop of its own beside the ladder.

**A car's fix loop is counted and stopped** (#2157): `RT_CAR_FIX_PUSHES_MAX`
(3) is the most pushes a car's branch takes after its last counted round,
counted from the forge's own record of each successful push, whoever pushed
(one push of four commits is one; a failed push is none). A count the records
cannot give is unknown and stops nothing. Past it, the heartbeat's car line
reads `⛔ loop: N pushes after the last round`, and the car's fixes stop: the
lane driver checks before every developer turn, a resume's first included, and
hands the car back blocked with no further turn or push (a car with no PR: one
open step through `rational-trains/train/manual-step.mjs`, found again on a
resume). The station pushes that stop to the owner once; no round starts for it.

**Reviewers report P1 and P2 only, and a car fixes only those** (#529).
Anything smaller that fails silently is a "Known issues" line (#1159): verified, then filed by
`rational-trains/cloud-reviewer/known-issue.mjs` into the train's ONE known-issues issue
(P3), never into another round or car. A train stops once no P1 or P2 is open.
