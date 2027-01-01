---
name: Train close-out
about: The last task of every autopilot train — Codex over the whole train, migrations by hand, the retrospective
title: "Close-out: train #<train issue> (v0.5.<x>.0)"
labels: <side-label>
---

<!--
The last task of every autopilot train (#467). File it when the train's last
car is Done on the train branch, in the train's milestone, with a priority
label and the side label `<side-label>` (#1641: a close-out is a train's record, and
a train's record is the product's, as the train issue is), and, where the
deployment has a board (`RT_BOARD_NUMBER` is a number; `none` or unset is no
board), add it to the
Roadmap board with a Status, as for any issue
(rational-trains/instructions/roadmap.md); with no board the journal holds the
state and nothing is added. `node rational-trains/train/host.mjs issue create` reads no
template: give both labels there (`--label <P1|P2|P3> --label <side-label>`). Since #605 it runs ON THE TRAIN BRANCH, BEFORE
PRODUCTION: steps 0 to 2 are a gate, and step 2b releases the train. Step 8,
the retrospective on the train issue, is the train's last word (#662): without
it the train is not `arrived`, and the next one waits.

Order matters. Codex reads the whole train BEFORE any migration runs: a
migration is the one thing in a train that cannot be undone by a revert. The
mobile sweep (step 0, the owner, 2026-10-06) comes before Codex: a P1 or P2 it finds
is fixed in its own PR, and Codex should read that PR too.

The conductor's task list (#828, "The conductor's task list" in the train
template) takes this issue's stages once, in this order: 0 mobile sweep, 1
Codex and DeepSeek, 1b end-to-end flows, 2 triage, 2b the one release, 2c the rehearsal, 3 migrations, 4 Edge
Functions, 6 the train report, 8 the retrospective (0b wherever crapper is
enforced; 0c, 1c, 5 and 7 only when the train needs them). Copy them as lines when the close-out starts.
-->

**Train:** #<train issue> · **PRs:** #… · **Version:** 0.5.<x>.0 ·
**Branch:** `train/0.5.<x>` · **Range:** `origin/main..train/0.5.<x>` (a train
released per car, before the train branch: `<last main commit before the train>..<last merge>`)

**The rules these steps carry out** are instruction files `CLAUDE.md` does
not load: read `rational-trains/instructions/trains.md` (the
close-out, in order), `rational-trains/instructions/reviews.md` (Codex,
DeepSeek and the triage), `rational-trains/instructions/release.md` (the one
release), `rational-trains/instructions/migrations.md` (steps 3 to 5) and
`rational-trains/instructions/todo.md` (step 8's to-do list)
before step 0, in a worktree of the train branch the close-out runs on, never
in the primary checkout, which is stale on purpose.

**Tick a step's box when the step is done**, in the same move as its comment:
a step described in a comment and left unticked reads as open.
`train-watch` draws this close-out in its progress bar, read from these boxes
(`rational-trains/train/watch/train-closeout.mjs`), and three done steps once sat
unticked. **A step this train does not need is ticked with `not needed` and
why on its own box line**, e.g. `- [x] **3. Migrations, by hand, never in auto
mode:** not needed: no migration in this train`; the bar shows it as `—`, not
as open. Keep each step's `**<number>. ` opening as written: the bar finds the
steps by it, and a test holds it to this template.

- [ ] **0. Mobile sweep, a condition for closing the session** (the train
  issue's "The mobile sweep before close-out"): the product's sweep, its
  profiles, pages and accounts its QA folder's (`RT_QA_DIR`),
  `rational-trains/ci/cloud-sweep.sh --pages <the touched pages> close-out`
  in Google Cloud, dev only; under `RT_QA_DIR=none` the factory's own
  layout check, `rational-trains/ci/cloud-sweep.sh --factory close-out`.
  By hand on this machine only as the fallback. **Without Google Cloud**
  (`RT_GCP_PROJECT=none`, `node rational-trains/lib/config.mjs cloud` says
  which) `cloud-sweep.sh` cannot run: the product's sweep runs by hand on
  this machine, and the factory's own layout check, from the system's own
  repository, is `node rational-trains/ci/ops-layout.mjs --out <dir>
  --playwright <the folder playwright is installed in>`.
  - **P1 and P2:** offer to fix them straight away, each in its own PR, then
    run the sweep again over the fix.
  - **P3:** one separate issue for the batch, linked here, never fixed inline.
  - Paste the result here: profiles, pages, findings by severity, what was
    offered or filed.

- [ ] **0b. Coverage build**, on the train's end state:
  `rational-trains/ci/coverage-worktree.sh train/<version>`, the Branch line's
  train branch (the close-out runs before the release, so `main` is still the
  previous one; `origin/main` once released). It makes a fresh detached
  worktree at that commit, runs the coverage suite there and removes it: no
  worktree is prepared by hand, and no branch is moved. Paste the four
  figures and the report link here. The suite's verdict is not the train's: instrumented, it
  runs about twice as slow, and a timeout there is the instrumentation's.
  **Where crapper is enforced, 0b is crapper's reading, as the release will
  read it** (omicron-soft/rational-trains#1430): the same count, baseline and enforcement, its
  exit the step's. A function over CRAP 30 above the baseline fails it, named
  with its file, line and score against the baseline's list: it is a fix car
  of step 2, filed beside the triage's, its car named from `git blame` on the
  train's range, so the release's own check passes the first time. The
  reading holds for that commit only. Tick it `not needed` only where crapper
  is not enforced (the run prints so, exit 3).

- [ ] **0c. The quality views**, three commands that only read, each command
  on its own, never chained with `&&` or `;`, and never with a `cd` before it:
  `node rational-trains/quality/journal-install.mjs --tables --diff`, then
  `node rational-trains/quality/journal-install.mjs --views --diff`, then
  `node rational-trains/quality/check-views.mjs`. Every view passes a dry run and has
  data, and the flaky-file rule holds on its fixture. Paste the two plans'
  counts and the check's summary line on the box line. A plan with changes is
  not this session's to apply: the activation's machine step applies the
  journal's tables, then its views, on the tick after the release
  (omicron-soft/rational-trains#1745), so the box line says
  `N changes: the activation after the release applies them`, and a view the
  check reads as WAIT waits for that step.
  A fresh installation's journal reads ➖ no history, never FAIL, for what was
  before it began collecting (the day its install record names; the summary
  line counts them); the first deployment, and an installation with no record,
  are held to their history as before, and a fixture or a query still fails.
  On a dataset two deployments share, the views are the first
  deployment's (the checkout with `RT_DEPLOYMENT` unset): a train of another
  deployment names that deployment and the copy version it needs here (its
  copy of the system at this train's version or later, after its copy
  refresh), and leaves the box to that checkout
  (`docs/designs/second-deployment.md`, "What only the first deployment does").
  A SQLite journal (`RT_GCP_PROJECT=none`) has no shared dataset to plan for:
  the check says so and reads its views offline. The deployment's Looker Studio report reads
  the BigQuery views. If its pages are not built yet, that is the owner's
  one-time step: `node
  rational-trains/quality/dashboard-link.mjs` opens it, and the layout spec is in
  `docs/designs/quality-metrics.md`.

- [ ] **1. The close-out reviewers `RT_CLOSEOUT_REVIEWERS` names review the
  whole train**, side by side: one brief per PR, migration SQL included, at the
  train's end state, **before any migration**. Each runs locally, read-only, in
  a fresh worktree of its own, over the same range; start them together and
  wait on each one's PID. Each runs only if `RT_CLOSEOUT_REVIEWERS` lists it (`node
  rational-trains/lib/settings.mjs RT_CLOSEOUT_REVIEWERS` prints the list): one
  it leaves out exits 0 at once with `== <reviewer> at the close-out: off by
  RT_CLOSEOUT_REVIEWERS (…)`, and posts and records nothing, so every line
  stays:
  ```bash
  node rational-trains/cloud-reviewer/codex-train.mjs --train <train issue> --from <last main commit before the train> --to <the train's last merge> --post <this issue>
  node rational-trains/cloud-reviewer/deepseek-train.mjs --train <train issue> --from <last main commit before the train> --to <the train's last merge> --post <this issue>
  node rational-trains/cloud-reviewer/claude-train.mjs --train <train issue> --from <last main commit before the train> --to <the train's last merge> --post <this issue>
  ```
  Claude (omicron-soft/rational-trains#184; the system's default list, `claude` alone, since omicron-soft/rational-trains#185) reads as
  DeepSeek does, with Read, Grep and Glob, at Opus 5.6 and xhigh
  (`RT_CLAUDE_TRAIN_MODEL`, `RT_CLAUDE_TRAIN_EFFORT`), on the operator's own
  Claude login, two briefs at once; its ids are `L1`…
  Codex reads with a shell on the OpenAI Platform key; DeepSeek (on
  trial) reads with Read, Grep and Glob through its Anthropic-format endpoint,
  on the operator's own key, priced peak or off-peak (peak is 01:00-04:00 and
  06:00-10:00 UTC on weekdays, twice the price). Each posts a summary table of
  every PR here, then one comment per PR that kept findings or failed. Each
  lists the id (`C1`… Codex's, `A1`… DeepSeek's), severity, title and place of
  each finding, never the model's full text: that stays in the local report
  for the triage, so nothing a prompt injection put in an answer is posted
  before someone has read it. Both runs are recorded against the train,
  and a finding at the other's place is matched, so the train report shows
  what each found **alone**. **DeepSeek never holds the release:** a run that
  fails (a refusal, a timeout) is said here and not run again; one still out
  when step 2 is done is triaged when it lands, and a real P1 or P2 it finds
  then is a follow-up fixed before the train closes. Nothing is switched off
  by it: whether Codex stays is decided after two trains of both.
- [ ] **1b. The end-to-end flows**, the product's, where its QA
  folder has them (`RT_QA_DIR`; `none`: ticked `not needed`), beside Codex, on
  the train branch's preview, before the release PR:
  ```bash
  rational-trains/ci/cloud-e2e.sh --url <the train branch's preview> close-out
  ```
  The product's reader flows, dev only: a writing test account writes only
  the rows it names as its own and removes them, a read-only one only reads.
  It prints each flow, the P1 and P2 findings and the report link, and exits 1
  when a flow failed or a row was left behind.
  - **A failed flow blocks the release:** it is fixed in its own PR, or shown
    to be the flow's own fault and fixed there, and the flows run again before
    step 2b.
  - P2 and P3 findings (a console error, a small tap target) never block:
    they go into the train's known-issues issue.
  - Paste the result as **one comment on the train issue**: the verdict, the
    flows that passed and failed, the findings by severity, the report link,
    and that nothing was left on dev (the run's own last line says so, or
    names what it removed).
- [ ] **1c. The tile check** (the product's
  `docs/designs/analytics.md`, "The tile check"), where the product has a
  PostHog project (`RT_POSTHOG_PROJECT_ID`; `none`: ticked `not needed`):
  every event the app sends has a tile in PostHog, and every tile counts an
  event somebody sends. From a
  worktree of the train branch with the product's install done:
  1. Export the tiles through the PostHog MCP: `execute-sql`, with
     `truncate: false` and the query that section gives **word for word**.
     There is no PostHog key for scripts, so the tiles come as this export.
  2. Save the answer **as printed** into a file in the scratchpad: the
     `tile|md5` line and every row. Each row ends with its own MD5 and holds
     the number of rows, so a copy that lost or changed one is refused.
  3. Run it:
     ```bash
     node rational-trains/quality/tile-check.mjs --tiles <the saved export>
     ```
  - **Exit 1, an event with no tile:** a car added an event and no tile. Make
    the insight and its tile on a production dashboard, and its copy on the
    team view, then export and run again. Name it in the retrospective's
    Surprises.
  - **Exit 1, a tile on an event nobody sends:** a typo, or an event a car
    renamed or removed. Fix the insight. A tile whose event was removed on
    purpose is listed here, and a session deletes it on the owner's word:
    the hands are a session's, the decision to delete what another change
    made is the owner's.
  - **Exit 1, a name it cannot read:** a call such as `track(name)`. It is a
    bug of the car that wrote it: fix it in its own PR, like a finding of
    step 1.
  - **Exit 2:** the file is not a whole export. Run the query and save it
    again. Never edit a row to make it pass.
  - An empty tile is not a failure: most are empty by design while there is
    no real reader.
  - Paste the run's table and its last line here.
- [ ] **2. Triage:**
  - **every kept finding is verified against the code** before anything is
    fixed (the quote gate proves the quote, not the claim);
  - real ones are fixed in their own PRs, or filed as issues and linked here;
  - a real one that no single car's PR owns, and so becomes **its own issue**
    (a fix car), is a car of the train: link it as
    a sub-issue of the **train** issue
    (`node rational-trains/train/host.mjs api -X POST repos/{owner}/{repo}/issues/<train issue>/sub_issues -F sub_issue_id=<id>`,
    the numeric `id` from `node rational-trains/train/host.mjs api repos/{owner}/{repo}/issues/<its number> --jq .id`,
    not its number), then run
    `node rational-trains/quality/train-board.mjs --train <train issue> --post`, so it
    gets its `Train` and `Car #` where the deployment has a board
    (`RT_BOARD_NUMBER` is a number; `none` or unset is no board): left unlinked
    it shows there with a
    Status and no train. With no board the command only checks the links, the
    journal holds the car's state and nothing is added;
  - false ones are answered here with the evidence, in your own words.
  - **every verdict is recorded**, by the finding's id, so the train's row in
    the journal carries it (prose on this issue alone is what left
    Codex "not measured" on every train before):
    ```bash
    node rational-trains/quality/train-reviews.mjs --train <train issue> --verdict C1=real:<fixed in #N> --verdict C2=false:<why> --verdict A1=real:<the same as C1> ...
    ```
    It prints the train-level section with every verdict; one still `pending`
    is a finding nobody judged.
  - A squash- or rebase-merged PR is refused by the runner: review it by hand.
- [ ] **2b. The train's one release**, once 0 to 2 have passed on the
  branch: from a worktree of `train/0.5.<x>`, with the train issue's
  `## What's new` written for the client. Where crapper is enforced, first
  the 0b reading of the branch's head as it is now, after every fix car and
  merge from `main`; a refusal (the head moved since 0b) is 0b again
  (omicron-soft/rational-trains#1430):
  ```bash
  node rational-trains/train/queue-crap.mjs --check --branch train/0.5.<x>    # exit 0 or 3 before the release
  ```
  ```bash
  node rational-trains/train/train-release.mjs --train <train issue>      # --dry-run first
  node rational-trains/cloud-reviewer/codex-train.mjs --train <train issue> --release <the release PR> --post <this issue>
  node rational-trains/train/release-queue.mjs --pr <the release PR> --train <train issue>
  ```
  The middle line is Codex over the release PR's own commits, the release
  commit and anything after the train's last merge, which step 1 never read:
  one round per release head, its P1 and P2 judged as step 1's
  (`train-reviews.mjs --verdict`), its P3s into the known-issues issue. The
  queue holds the release PR until that review of its exact head happened and
  each P0 to P2 finding is judged `false`, `design` or `test`; a real one is
  fixed on the branch and the release made again. Where
  `RT_CLOSEOUT_REVIEWERS` leaves Codex out, the review and the hold are off
  (omicron-soft/rational-trains#2117).
  One version, one CHANGELOG entry from the fragments, one What's new entry;
  the train issue goes Ready for Deployment, then Done when production serves
  it. Send the announcement to every live peer session. The release also
  lowers every enforced static baseline to the counts of the cloud run at the
  branch's head: it refuses when there is none, so run
  `rational-trains/ci/cloud-test.sh` from the worktree, clean, at that commit
  first, and the release PR lists what it lowered.
<!-- rt:system-release-check: the system's own close-out only; a product's copy renders this step as not needed (omicron-soft/rational-trains#1100) -->
- [ ] **2c. The update and rollback rehearsal**, between 2b's first and last lines: once
  `train-release.mjs` has opened the release PR and before the queue merges
  it, from a worktree at the release PR's head (omicron-soft/rational-trains#959):
  ```bash
  node rational-trains/train/setup/rehearsal.mjs --release-check --train <train issue>     # exit 3: do what it printed, then the same command again
  ```
  Exit 4 passes the step: every functional and removal rung ✅, and only
  the rehearsal's repositories it could not delete (a token without the
  `delete_repo` scope, or a session that may not delete) are left, listed
  with their `gh repo delete` lines. Those lines are the owner's, a manual step
  of this train, which `--train` records (the check prints the command where it
  could not), never a ❌; once they ran, `--release-check` again
  reads the repositories gone and exits 0 (omicron-soft/rational-trains#1095,
  omicron-soft/rational-trains#2334).
  Any ❌ before them still stops the release.
  It updates the previous release N to this candidate on both channels, the
  checkout's and the plugin's, checks the health, rolls back to N, and walks
  the bridge (its update, health, rollback and walk rungs). Every rung ✅, or
  the queue does not run: a ❌ is fixed in its own PR before 2b's queue line.
  Two readings are known: the rehearsal's deployment
  answers `RT_PRIMARY_FOLLOWS_MAIN=yes`, so the update leaves no pull line,
  and the pull and plugin lines an N from before omicron-soft/rational-trains#1032 still leaves are
  listed by the update rung, never ❌ (omicron-soft/rational-trains#1052);
  and while N is 0.7.25 the plugin channel's rollback rung reads ❌ by design
  (omicron-soft/rational-trains#953 leaves each teammate's plugin refresh as a line for a person for a
  target older than 0.7.26): name it on this issue and go on; any other ❌
  stops the release.
<!-- /rt:system-release-check -->
- [ ] **3. Migrations, by hand, never in auto mode:**
  - dev first, then verify by reading the schema, not the ledger;
  - production only after dev is verified;
  - `supabase migration repair --status applied <version>` after each.

  None in this train? Say so here. **Not applied yet when the retrospective
  is due?** File the migration tail as a sub-issue of the train issue, with
  the line `**Blocks:** next train` on its own: the next train waits
  for it. The dispatcher's signal holds it anyway while any file has no
  ledger row (`node rational-trains/quality/migration-ledger.mjs` says which),
  and closing the tail does not let it go before the files are applied and
  recorded. The production verification that follows is **not** a manual
  tail and never carries the line: it runs while the next train moves.
- [ ] **4. Supabase functions**, where the product has them (`RT_FUNCTIONS_DIR`),
  deployed per environment, after that environment's migrations. Done means each name shows in `GET /v1/projects/<ref>/functions`.
- [ ] **5. Auth email templates** pushed, if the train changed them, after the
  app is live, by the product's own push command (its doctrine names it), dry
  run first.
- [ ] **6. The train report on the train issue:**
  ```bash
  node rational-trains/quality/sync.mjs --prs <the cars>
  node rational-trains/quality/project-fields.mjs --post --pr <each car's PR> ...
  node rational-trains/cloud-reviewer/car-report.mjs --train --prs <the cars> --issue <train issue>
  node rational-trains/quality/coupling.mjs --train <train issue>
  node rational-trains/quality/history.mjs --post
  ```
  The first line brings each car's GitHub timestamps into the journal
  (merged and live included), so the train's rides are complete. It
  prints one line per PR and fails loudly: `== PR #N: car row and K
  events written` for a synced car, `!! PR #N: not synced (<why>)` for one it
  could not write, then `sync.mjs: K of N PRs not synced (exit 1)`. Any `!!`
  line, or exit 1, means this step has not passed: fix the cause and run it
  again for those PRs (it is idempotent). The
  second puts each car's share of step 1's Codex run into its board fields
  (`To Pay (USD)` is the real money) where the deployment has a board
  (`RT_BOARD_NUMBER` is a number; `none` or unset is no board); with no board
  run it all the same: the
  figures stay in the journal and no field is filled.
  It adds up each car's report: the cloud test runs, then the reviewers
  side by side, and beside them, never added in, the train-level reviews of
  step 1. That means what each found, what was verified real, precision,
  time and cost. Add what shipped, the close-out review's outcome, and dev
  time. Paste the coupling report under it: the pairs of product
  files the train's cars changed together, the hot paths, the cross-domain
  share and the pairs for the Ambulance's decision list. Telemetry, never a
  gate; "Not read" (exit 1) is said in the report, and the step goes on.
  Before the last line, read production reliability into the journal (`docs/designs/quality-metrics.md`, "Reliability in production"), so the
  scorecard's reliability figures are current. The product's PostHog
  project is checked first: `RT_POSTHOG_PROJECT_ID` must be set
  (`node rational-trains/lib/settings.mjs RT_POSTHOG_PROJECT_ID`); `none`, a
  product with no PostHog project, makes `reliability.mjs` exit 0 with
  "nothing to do", and the reading is ticked as not needed (omicron-soft/rational-trains#395). Else the
  MCP's active project must be that one (`project-get` with no id;
  `switch-project` if not). Then `node
  rational-trains/quality/reliability.mjs --query` prints the HogQL; run it
  through the PostHog MCP's `execute-sql` with `truncate: false`, word for
  word, save the answer as printed (the `reading|md5` line and every row),
  then `node rational-trains/quality/reliability.mjs --from <that file>`.
  Exit 2 with "no train is due a reading" is nothing to do. **A refused
  reading leaves this step unticked**, with the refusal's words on this
  issue: the setting unset, an answer from another project, an answer with
  no row, or any other exit 2 that running the query again and saving it
  as printed does not clear. It is never "noted in the retrospective" and
  ticked: a reading that was not recorded is a step that did not pass.
  With `RT_QUALITY_HISTORY=off` the last line leaves the Quality history
  issue untouched and prints `not rendered`, while the Gemini sync and the
  railgun comment still run (omicron-soft/rational-trains#1281); that is
  this line passing.
- [ ] **7. The owner's steps between trains**: every machine-wide change the train
  built and could not make itself (a train never changes machine-wide
  settings), **one nested box each**, right under this line, with the exact
  commands and how to undo them. The watchdog timer is the model
  (`docs/designs/train-lanes.md`, "Installing the watchdog"). A PostHog step
  is never here: the conductor does it at the close-out and reads it back.
  **The answer is always a box**: replace the `none` box below
  with the steps, or tick it when there are none. Then record them:
  `node rational-trains/train/manual-step.mjs --train <train issue> --sync` turns each
  box into a row of the journal's `manual_steps` and puts the step's id at the
  end of its line. From then on the rows are the truth: the owner ticks a
  box from their phone and the next `--sync` or `train-marks.mjs` run takes the
  tick in once, as an event; a session closes a step with `--done <step>` or
  `--drop <step> --why "…"`, and the box follows. Steps already recorded
  during the train (`--add`) are rendered here by the same `--sync`. The
  parent box is the conductor's: tick it when the list is handed over. A
  step 7 left unticked with no box under it is a `!!` line on every
  `train-marks.mjs` run. **A step that changes accesses, roles or service
  accounts holds the next train**: it is also filed as a sub-issue of
  the train issue with `**Blocks:** next train` on its own line, because the
  signal reads that line and never the journal. Nothing else here carries it.
  **Only six kinds of step belong here** (omicron-soft/rational-trains#959): a Supabase migration, a
  destructive journal change with `**Blocks:** next train`, accesses, roles or
  service accounts, money, the owner's decision, a device check. `--sync`
  records each step's kind from its words (`train/step-kind.mjs`); any other
  (a cloud deploy, a journal update, a setting by hand, anything else) ships
  as an update's machine step instead: while it is open its box gets a ❌
  line, it is a `!!` line on every `train-marks.mjs` run, and it holds step 7
  and this issue open until it is done or dropped (`--drop <step> --why "…"`);
  a done step holds nothing, whatever its kind (omicron-soft/rational-trains#1135).
  **A journal update is never a box here** (omicron-soft/rational-trains#1745):
  the journal's tables and views, the test costs' repair and the review rounds'
  import and activation are the activation's machine step
  (`update-migrate.mjs --machine`, on every deployment), and
  `manual-step.mjs --add` refuses one, naming that step.
  - [ ] none, nothing machine-wide
- [ ] **8. The retrospective, last** (the owner, 2026-10-09: "every train ends
  with a retrospective"): **one comment on the train issue**, not on this one,
  written by the conductor once steps 0 to 7 are done (the owner's manual tail may
  still be open: it goes under Carry over). Link the comment here; this issue
  closes after it.
  - **Run each command on its own** (omicron-soft/rational-trains#2110), here
    as in step 0c: each command on its own, never chained with `&&` or `;`,
    and never with a `cd` before it, from the checkout this session works in.
    A command auto mode or the harness refuses goes into the retrospective
    with its words quoted, and is never retried in another shape.
  - **First, finished lanes' worktrees** (omicron-soft/rational-trains#325), before the comment:
    `node rational-trains/train/worktree-reaper.mjs`, a dry run that only
    reads. Removal is the dispatcher's tick's, with `RT_WORKTREE_REAP_HOURS`
    above 0, and the kick below starts that tick at once. Its summary,
    `worktrees: N removable, M kept: …`, and its last line, `removal: …`
    (who removes them: the tick, the tick under the disk floor alone, nobody
    while the hours and the floor are 0, or the owner by hand where this
    machine has no dispatcher's schedule), go into the
    retrospective as printed; an owner's step that line names goes under
    **Carry over**.
  - **Then kick the dispatcher**, right after the comment is posted:
    `rational-trains/train/dispatch.sh --kick <train issue>`, from the same
    checkout. It finds the dispatcher's worktree itself
    (`rt-dispatcher-<deployment>/` on a named deployment) and runs the
    dispatcher's own tick now, in the background, so the train arrives,
    finished worktrees go as the setting allows, and the next one starts
    within a minute rather than at the next 20-minute mark. It prints
    `kicked: …` (or why not: paused, not installed, or the script it did not
    find); the tick's line lands in
    `~/.claude/logs/dispatcher.log`. **`arrived` is the tick's to write,
    never yours**: no `signal.mjs --set-state <train issue> arrived`. The tick
    that writes it records the arrival, and the telemetry export and the
    arrival push follow it (omicron-soft/rational-trains#756); a train set
    `arrived` by hand is recorded by the next tick only if a tick saw it
    `ready` or `running` before.
  - **Then the to-do list** (omicron-soft/rational-trains#1294), after the
    kick: the train's open items (the owner's manual tail, step 7's boxes,
    the Carry over) reconciled against the deployment's to-do list and only
    what is left written there, by `rational-trains/instructions/todo.md`
    (read the list first; already solved, overlap, contradiction; every
    write through `rational-trains/train/todo-list.mjs`). With
    `RT_TODO_LIST=none` there is no list, and the Carry over is the record.
  - **The heading is a contract: keep it as written.** The comment's first
    line starts with `## Retrospective`, in full
    `## Retrospective: train #<train issue> (<short name>, 0.5.<x>.0)`, and
    nothing goes above it. Two tools match `^## Retrospective`: the
    dispatcher's signal (`rational-trains/train/signal.mjs`) does not count the
    train `arrived` without it, so the next train waits, and the Ambulance's
    `rational-trains/train/ambulance.mjs collect` finds every retrospective by
    it. Renamed, translated or moved down, it is a train that never arrived.
  - **Four sections, as `###` headings, with these names and in this order**
    (the Ambulance reads them): **Went well**, **Went badly**, **Surprises**,
    **Carry over**. A few bullets each: facts, each with its link (PR, issue,
    run, commit), what happened and what it cost, **no blame**. An empty
    section says `None.` rather than going missing.
  - **Surprises** are what nobody planned for, one line each:
    - something **another train made that this one removed or changed**,
      naming both (a flag one train made, removed by a later one: planned in
      the flag's own removal note, and still a surprise to the owner);
    - a **resource used outside the train's list** (a lane created a
      PostHog insight and its tile; it was recorded, which is right, and it
      belongs here);
    - a **tool that broke** or misled, a car that touched more than it
      planned.
  - **Carry over** is what the next Ambulance train picks up, each item with
    the issue it lives in: process changes, code debt (the train's
    known-issues issue, P2 follow-ups), the owner's manual tail.
  - **The congratulations close it** (omicron-soft/rational-trains#2310): a
    last `##` heading, `## 🎉 Congratulations: #<train issue> <short name>
    v<version> arrived`, and one line on what the train shipped. It ends
    Carry over, so the Ambulance reads nothing of it.
  - **The models, read back**: in the opening lines, the model and the
    effort the conductor and each car's developer actually ran on, from their
    session logs (`~/.claude/projects/<the checkout's slug>/<session>.jsonl`,
    a developer's under `<session>/subagents/agent-<id>.jsonl`: `model` and
    `perTurnEffort` on each turn line), and what each car's session cost at
    API prices. A role on anything but what the dispatcher's start comment on
    the train issue names ("By role: …") goes under **Went badly**. Each developer's effort
    and model come first from `v_cars`: `developer_effort` and
    `developer_model`, what its own session ran at, beside
    `set_developer_effort`, what the car's settings said (its issue's
    `**Developer effort:**` line, else the default); a car whose two differ
    goes under **Went badly**, and the logs answer only where the row has none.
    The column is read from the developer's own transcript and is
    right for every car since that change: before it the conductor's sync after
    each merge recorded its own effort there, and `cars_latest` now serves
    only what was written while the PR was open
    (`node rational-trains/quality/effort-check.mjs` compares the journal's
    effort with the session logs; reads only).
    **A car with no effort reads `no effort data`** and is reported by its
    model alone, never folded into a `medium` bucket; a train's
    release PR has none.
  - **The reviewers that failed, read back** (omicron-soft/rational-trains#736): the train report's
    `**Reviewed no car:**` line and its `cars reviewed` row (each car reviewer
    that failed, `✗ balance`, `✗ quota` or `✗ error`, on how many cars), and
    the train-level section's `**Close-out briefs that failed:**` line, as
    printed, under **Went badly**, with what they cost; a reviewer that
    reviewed no car is named there with its reason, never left out, and what
    to do about it (top its account up, or take it out of `RT_CAR_REVIEWERS`
    or `RT_CLOSEOUT_REVIEWERS`) goes under **Carry over**. None failed: say so.

  ```markdown
  ## Retrospective: train #<train issue> (<short name>, 0.5.<x>.0)

  <Two or three lines: what the train was, when it ran and went live, the release PR; the train report and this close-out, linked.>

  ### Went well
  - <a fact, with its link>

  ### Went badly
  - <what happened and what it cost, with its link>

  ### Surprises
  - <what another train made that this one removed or changed; a resource outside the list; a tool that broke. Or: None.>

  ### Carry over
  - <what the Ambulance train picks up, with the issue it lives in>

  ## 🎉 Congratulations: #<train issue> <short name> v<version> arrived
  <One line: what the train shipped.>
  ```
