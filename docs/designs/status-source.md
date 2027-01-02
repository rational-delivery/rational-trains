# The status source: snapshot.json, schema 3

> **Status:** built · **Issue:** #833

One status source for every view (the owner, 2026-11-09, [Discussion #757](https://github.com/omicron-soft/rational-trains/discussions/757)):
the status line, `train-watch`, the depot, the weekly report's status parts and the MCP server all read one file,
`snapshot.json`, and none of them reads the tracker for its own. This page is its contract, its sources, who reads
it, and the rule that keeps it the only one (#833).

## The rule: a view adds no source of its own

A view that needs a fact the snapshot lacks adds it **here**, to the contract and to the builder, never a read of
its own beside it. The builder (`gather()` in `train/snapshot.mjs`) reads the journal, the inbox and the state
folder, **never the tracker** (no `gh`, no GitHub URL: `cloud-reviewer/test/status-snapshot.test.mjs` fails on
either). What only the tracker holds reaches it through the station's ingestion (below), as journal rows.

The contract names no host (the principle of #842): no Claude, no GitHub, no product in a field's name. A field
only one host fills is null where it has none. Decoupling further is not invested in now (the owner, 2026-11-09), but
no car ties the core to Claude Code or GitHub beyond a seam.

## Where it is, and when it is written

- `<state folder>/snapshot.json`, and with a GCS inbox its copy at `gs://<bucket>/snapshot/<deployment>/snapshot.json`.
- After every road event: the dispatcher's tick and the conductor's heartbeat, as schema 1 was.
- **On demand:** `node rational-trains/train/snapshot.mjs --now` writes it at once (`by: reader`), so a reader
  refreshes without waiting for a road event.
- **After a train's state move** (#1846), as that same reader's write: `signal.mjs --set-state` runs
  `snapshot.mjs --now --fresh` once the journal holds the move. `--fresh` reads the store the journal is written to,
  never a local copy pulled before the move. A refresh that fails is one warning line on stderr, never a failed
  move; with no journal (`RT_QUALITY_OFF`) none runs. The go boxes need no refresh of their own: the tick that
  ingests them writes the snapshot after it, and the queue's locked `ingest.mjs --refresh` writes none (its lock
  and its time limit are the queue's).
- **An older local copy never undoes it** (#1914): the snapshot's `journal` names where its trains were read,
  `store` and `synced_at` beside `read_at`, sampled before the trains' query (a pull during it cannot make old rows
  look new) and kept with the trains whatever the status read did, a retained read's included. A later write whose
  trains come from a pulled copy weighs them as of that copy's `synced_at`; when the snapshot on disk is newer (a
  `--fresh` read after the move, say), `settle()` keeps its trains and status, even when no other writer touched the
  file, until a pull after it lands. The kept trains' lanes, beats and machine facts are read again for the trains they
  say are running, so a train the move started keeps its lanes and heartbeat (PR #1918 S1, C1).
- `build()` is pure: no clock, no store, no network; the same rows and state give the same snapshot.
- It is written whole (a rename over the old file), and checked against the schema before it is: a breach is
  said on stderr, never a reason not to write.

### A newer writer wins (#1414)

Three writers of different releases share one file: the conductor's heartbeat, the dispatcher's tick and a reader's
`--now`, each from its own checkout. On 2026-11-19 a 0.7.32 heartbeat, a 0.7.31 dispatcher and a 0.7.29 reader
rewrote each other's snapshot whole, and the Factory Center flipped its name, usage and progress at every write.

- **Every snapshot names its writer's release**: `writer: { version, sha }` beside `by` (`train/status/writer.mjs`
  `ownWriter()`: the copy's `VERSION` and its commit), and `schema: 3`.
- **Only under the lock genuinely held**: `takeWriteLock()` returns a lock or null, never a stand-in. On a timeout or
  a folder it cannot write, neither the local file nor the bucket's copy is written, the skipped write is said on
  stderr, and the next write publishes.
- **Under that lock, the guard** (`heldBy()`, after the current file is read and before `settle()`): a writer leaves
  the snapshot as it is when it was written under 15 minutes ago (`HELD_MS`) by a newer release, or carries a
  higher `schema`. It says so on stderr and `--now` exits 0. A newer writer silent past the window holds nothing (a
  rollback writes again), and a snapshot that names no writer (a release before 0.7.35) never holds.
- **A reader behind its deployment writes nothing**: a `by: reader` write (`--now`, or `train-watch`'s own) from a
  copy older than the release the state folder's `activation.json` names is refused, with the two `git` commands
  that bring the copy to it (`behindActivated()`); `--now` exits 1.
- **The readers say who wrote it**: the MCP server's `snapshot.writer` (`writerOf()`: `by`, `version`, `sha`,
  `older` and the server's own `reader` release), the Factory Center's "snapshot of … by dispatcher v0.7.31", and
  `tw`'s "snapshot written … by heartbeat 0.7.35". A snapshot an older release than the reader's wrote, or one that
  names no writer, reads **written by an older version**: new code cannot stop a writer already installed, so the
  label is the reader's side of the guard.
- An older writer's tick is skipped while a newer one holds the file: its signal and its pushes wait for the newer
  writer's next write, at most the window.

## The contract

`train/status/snapshot.schema.json` (JSON Schema) is the contract; `lib/status-schema.mjs` is its one validator,
`validateSnapshot(snapshot)`, an empty list when it holds. Each field's `description` names its source.

- `schema: 3` since `writer` (#1414), 2 before it. A reader that knows 2 reads any higher version's fields it knows.
- **Schema 1's fields stay where they were** during the transition (`at`, `by`, `repo`, `deployment`, `journal`,
  `trains`, `queue`, `signal`, `last_tick`, `lanes`, `beats`, `account`, `versions`, `closeout_reviewers`): the
  status line (`trains-line.mjs`) read them until #1644 (`train-watch` reads `status` since #835). A reader of schema 2 reads `status`
  alone; once no reader is left on schema 1, its fields go.
- `status.deployment`: `repo`, `deployment`, `product_label`, `versions`, and `system_name` (#1262), the system's
  display name by the factory's own rule (`displayName()` in `lib/settings.mjs`: `RT_SYSTEM_NAME`, else the
  deployment's name, else the repository's), which the Factory Center's header reads.
- `status.deployment.urls` (#2924): the `issue`, `pr` and `commit` addresses of the repository as its host writes them,
  each a template with `{n}` or `{sha}` to fill, so a reader builds none from the repository's name. Null where the host
  could not be read; a snapshot written before it has none, and the Factory Center then reads GitHub's.
- `status.deployment.activation` (#2210): the deployment's stop when its last activation failed, `activation.json`'s
  `failed` read at each write and never carried (`activationStop()`, `train/ops/core/components.mjs`): `version`, `sha`,
  `step`, `at`, the reason `why` whole, its `lines` (each ❌ item) and `commands` (each one it names, once), `key` (the
  incident: the same failure tick after tick is one), and `train`, the one it holds back (the running one, else the next
  ready one) or null, never a number made up. Absent once an activation succeeds or a tick finds nothing to activate,
  or when the dispatcher already runs that commit or is not behind main; no train is no reason to drop it. One whose way
  back failed too has `unfinished: true`, a line that says so and the way back in `commands`, and stays at main's own
  commit as well, until an activation ends (#2800). The version
  finding, the Factory Center's strip, the status line, the band and the pane say it, and the tick's notice tells it
  once per incident (`train/copy-offer.mjs`), under the health check's hold too.
- `status.deployment.upgrade` (#2213): what a release waiting on main means for the trains (`upgradeWindowOf()`,
  `train/status/health-view.mjs`), absent when the dispatcher is not behind main or its versions were not read:
  `kind` `held` while a train runs (it keeps the release it runs on until it ends, and the first tick after it ends
  tries the new one before it dispatches), `failed` with the stop above, `next_tick` otherwise; `from` the dispatcher's
  release, `to` main's, `running` and `ready` (the first ready train), read from the states the snapshot shows (the
  State line's where it is newer, #1990), and `text`. A pending train's release is fixed only when it starts, after
  that tick's activation, so no text promises it, and none promises an activation succeeds because no train runs. A
  draft or ready train's `go` wait carries the same words for it as `upgrade`, a train behind the next dispatch told
  it starts only after that one, and an Ambulance, which may pass a red first train, told behind none (`ready` is then
  null while one waits ready behind the first); the signal's comment on a train this tick starts says it starts on the release the
  dispatcher runs then (`starting`). An owner's pause (`dispatch-paused.json`, read at each write) is said first: no
  tick tries the release or starts a train until `dispatch.sh --resume`; the health check's hold still activates and
  starts no train; health reads the pause itself, now. The go
  card (`train/ops/core/triage.mjs`, its "how") and the go's push (`train/notify-decisions.mjs`, a line of its own,
  never cut) say before the owner ticks; the signal's comment says them under "The upgrade" (`train/signal.mjs`).
- Each train's `cost` (#1262): its own entry of `status.costs.trains`, inline.
- A `manual` wait of a journal step (#1262) carries `step_id`, `step_kind`, `title` and `blocks` beside its `kind`
  and `what`, which stay byte-equal: the notify memory keys a wait on them, so the fields send no push and clear none.
- `status.trains`: the road (open trains and the last finished), then every arrived train, and a closed one whose
  manual tail is still owed or unread. Each with its state, version, kind, short name, go boxes, `lanes`,
  `critical_path` (the longest chain of unmerged cars by their dependencies), `critical_path_ran` (below), `cars`,
  `manual`, `closeout`, its newest `gate` run and `roles` (below).
- A train's `state` and `state_check` (#1990, `train/status/state-line.mjs`): the state shown is the journal's move
  (`trains_latest`), unless the station first saw the train's State line say another state after that move
  (`train_inputs` `state_line`, its `said_at`; a value only the station's own file holds takes the last whole read,
  `train-inputs.read`), when it is the line's: a move whose row the journal does not have yet. Where the two
  disagree, `state_check` names both (`line` with `seen_at`, `journal` with `at`), the one `shown` and `why`; null
  when they agree or the line was never seen, so a missing sight never moves a state. The builder reads no tracker:
  both are journal facts. Every reader of `status.trains` (the Factory Center, `tw`, the MCP server) sees the state
  shown; the Factory Center says `State line ahead · journal: <state>` beside a state the line moved, and the why on
  hover and in the train's detail. The lag has one known cause, a start whose row failed, and the dispatcher no
  longer launches a conductor on one: `signal.mjs --set-state` exits 1 when the journal did not record the move, a
  board or not, and the start keeps its lock `launched: false` until a later tick writes the row, then launches
  (`docs/designs/train-dispatcher.md` has the start). With `RT_QUALITY_OFF=1` the start goes on and says the journal
  is off.
- `critical_path_ran` (#1264, `train/status/ran-path.mjs`): once every car is merged or closed, the chain that set
  the train's end, by the Factory Center's rule: each merged car's chain back through the dependency that merged last,
  the one spanning longest from its first car's GO (`carMoments` in `train/watch/train-railgun.mjs`: the last board GO
  at or before its first PR opened) to its last car's merge. Null while a car is open, or none merged; `critical_path`
  stays the open cars'. Each car carries `first_opened_at` and `merged_at` for it.
- `progress` (#1323, `train/status/progress.mjs`): the train's progress, counted once by `tw`'s stage rules
  (`stages()` in `train/watch/train-bar.mjs`) from this snapshot's own facts: the cars in the ride's order with this
  write's heartbeat laid over them (a hand-closed car closed), the head and the go, the close-out's steps (`stepsOf`:
  to come while none is filed, `?` once filed and unread, or unread with no car left), main's version
  (`deployment.versions.main.version`) and whether a close-out review was posted. Each stage's `name` and `dots` (●
  done, ◐ under way, ○ to come, ? not read), the cars' `count`, the manual stage's `icons`; `done` and `of` as
  `fillLine` counts them (● 1, ◐ ½), `pct` floored, and `current`, the stage under way. Counted on both paths, a
  carried train's too, after the heartbeat and lanes. `tw` and the Factory Center's Dispatcher draw it and count
  nothing; a snapshot written before it has no key, and both say the progress is not read, never 0%.
- `go_boxes` (#1263): each go box by its name, `{ name, ticked }`, in name order, from the station's `go:<name>` rows;
  `go` keeps the issue's order as one character per box.
- `roles` (#1106): the models and efforts the dispatcher's newest start of the train **asked for**, `conductor` and
  `developers`, each `{ model, effort }`, with the start's moment `at`, the developers' `executor` (`claude` or
  `codex`) and the `helpers`' model, the conductor's Claude subagents' (#2600; both null for a start recorded before
  it, read as not recorded); null for a train no dispatcher started (a
  start by hand, `dispatch.sh --start`, records none). It is what was asked, never what a session ran on: that is
  the transcripts', which only the host's adapter reads (`train/watch/train-cost.mjs`). The header names each role
  `asked for` from here until its own transcript exists, then as read; a Codex train's developers leave none, so they
  stay `asked for` with their executor, and its subagents' transcripts read as `helpers` (#2600). A snapshot written
  before the field has no key; the contract does not require it.
- `ride` (#1111): what only the tracker holds of the ride, for the `ride_check` tool: `sub_issues`, `closeout_open`,
  `retrospective` and `release` (`main`, the default branch's version file's version, and `heading`, its changelog's
  heading for the train's version), each as the station last wrote it, and null until it was read. Since #1266 also
  `closed_sub_issues` (those sub-issues that are closed, a car closed by hand among them) and `closeout_reviews`: the
  close-out whose comments the station read (`issue`) and every close-out reviewer in the system's order, each
  `posted` (with `kept`, `critical`, `briefs`, `cost` as its heading line says it, and its per-PR rows `{ pr, kept,
  unread }`), `none` or `unreadable`, parsed by `train/status/closeout-reviews.mjs` (`codexOf`, which `tw` reads with
  too; `postedOf()` gives `codexOf`'s shape back); null until read.
- A car's state is `closed` (#1266) when its issue is among `closed_sub_issues` and it is neither merged nor has an
  open PR, whatever a lane still says: `status` shows a car closed by hand as closed.
- Each car's `effort_set` (#2600): the developer effort set for it, `train_inputs`' `effective:<car>:developer_effort`
  (`refused` or `unread` where the station read none); never what it ran at.
- Each car's `diff` (#1266): its newest PR's diff as `diffOf()` in `train/watch/train-railgun.mjs` reads it, the same
  keys (`pr`, `state`, `createdAt`, `mergedAt`, `byClass`, `partial`, `format`), so `tw`'s railgun cells read the same
  from it (`train/status/diff-inputs.mjs` writes and reads it byte for byte); null for a PR the station has not read,
  and `format` null when the reformat commits cannot be told.
- `status.telemetry` (#1111): this machine's telemetry, read now (`telemetryStatus()`, `quality/telemetry.mjs`):
  consent, envelopes waiting and rejected, the newest export and send as `outcomes.json` records them (null, with
  `unrecorded`'s reason, before the record began; `interrupted` for one left `running` by a process that is gone,
  #1126), the receipts taken and the newest receipt's day, the scheduling
  stamp named as such, whether the salt is there (never the salt), and each merged car's answer (`taken`, `rejected`,
  `waiting`). An unread journal keeps the previous snapshot's, since the cars' answers need the journal's cars.
- **A train's cars** (#2309), one rule for the snapshot and the board (`board-view.mjs` `membersOf`): the roster, then
  each car a setting line or a PR row names, less a car the station read as no sub-issue (`subs`): a detached car
  leaves the count, the cards and its waits (its hand-back, gate and parked merge) whatever its rows say, a plan row
  left behind included once the train rides. Sub-issues not read leave every car in; a draft or ready train keeps its
  roster's cars, `subs: none` included, so its planned cars stay before they are attached. A move to ready whose go
  was not read into the journal observes nothing, and removes an older observation.
- Each car: its place in the planned roster, title, `depends`, `state` (planned, working, review, ready, blocked,
  merged, closed), lane, PR, review rounds and verdicts, newest test run, size (its Size line and the cap its car
  report measured it against) and newest hand-back.
- Each car's `workflow` (#1112): its issue's newest Status move, read from `car_events`' `status_in_progress`,
  `status_ready` and `status_done` as `journalStatuses()` reads them (the newest move, the further stage breaking a
  tie), whatever its PR's state, a car with no PR among them. It is the journal's stage, named for no host; a board
  adapter maps it to its own option. A `stage` of null is **no move recorded**, read; a snapshot written before the
  field has no `workflow` key, which is **not read**, and a reader then reads the journal's moves itself.
- Each close-out's `boxes` and `holds` (#1113): every numbered box as `close-out-close.mjs` reads it (`count` and the
  `open` ids, the strip's groups or not, from `train_inputs` `closeout_boxes`), and what keeps it open by the closer's own
  rule (`closeOutHolds()` in `train/holds.mjs`, which `holdsOf()` calls too): the train's state, an open box (2b counted
  done once the train has arrived), an open journal step and a step of a kind outside the allowed ones. A fact not read
  is a hold, never a pass; both null when no close-out is filed or it is unread. The closer ingests step 7 before it
  decides, so a box 7 every step of which is done reads open here until its next run. A filed close-out's
  `hold_items` (#1262) are the same holds as data (`closeOutHoldItems()`): each its `hold`, its `box` or journal
  step (`step_id`, `title`, `kind`), and its `text`, byte-equal to the closer's line.
- One car state (#1262): `carPrs()` in `train/status/car-state.mjs` selects a train's car PRs for the snapshot and
  the board alike, the release PR (a `train/` branch, or the train's own issue) left out, and the board reads a car's
  state by `carState()` with the snapshot's lane and hand-back.
- A tail's `step` entries (#1113) carry `manual_steps_latest`'s `step_id`, `kind` and `blocks`. That `blocks` is a
  declaration: the signal never reads it, so it holds nothing by itself.
- `status.ledger` (#1113): the migration ledger on dev and production as the station last read it with the signal's
  own reader (`readLedger()`, `migration-ledger.mjs --json`), from the state folder's `migration-ledger.json`, read now:
  `read`, `off` (`RT_LEDGER_OFF=1`) or `unread`, with `read_at` and each environment's files or error.
- `status.dispatch` (#1113), the signal's condition 5 from that evidence: one entry per forming train, ready first,
  then by version, or one for the next train to be formed when none is. Each names its `previous` train by the signal's
  own rule (`previousTrain()`, `train/holds.mjs`, over every train `trains_latest` has, a closed one included) and its `previous_state`
  (#1767: once that train has arrived or closed, the queue reads `next`, not `waits for` it), its `holds` (an open sub-issue of that train marked **Blocks:** next train, `train_inputs` `blocks:<issue>`, and each
  environment's files with no ledger row, declared or not) with when each was read, and what was `unread`. An unread
  journal keeps the previous snapshot's.
- `status.signal` (#1645): the signal as the dispatcher's last tick read it, so that no reader runs it or asks the tracker.
  The tick hands the builder the signal's light and reason (`dispatch.mjs` `parseSignal`, schema 1's `signal`); the
  builder keeps `at` (the tick that read it), `outcome` (`green`, `red`, `ambulance`, `idle`, or `unread` for a `?` or
  none), the candidate `train`, and for a red its `first` unmet condition in the signal's own order (`firstUnmet()`):
  its `id`, a `kind` (`go`, `after`, `blocks_trains`, `depends`, `tail`, `migrations`, `window`, `gate`, `other`, or
  `unread` where the condition's evidence could not be read), the `issue` it names (the train ahead, the
  `blocks-trains` issue, the dependency, the train whose tail holds it), a window's reset `until` from
  `status.machine.windows`, and its words. Beside it `last_tick` (schema 1's `last_tick.at`), `next_tick`, the first
  scheduled tick after it by `deployment.versions.dispatcher.minutes`, and `silent_after`, the second plus five minutes:
  a reading later than that is a silent dispatcher. A heartbeat's or a reader's write carries the last tick's; an `at`
  before `last_tick` is a tick that read no signal (a pause). Null before any tick; absent in a snapshot written before it.
  **A move to ready's observation** (#2309): `signal.mjs --set-state <train> ready`, once the move and its go are in
  the journal, runs the signal as a tick without `--post` (nothing posted, saved, set on the board or dispatched) and
  writes its light and reason to the state folder's `signal-observed.json` (`plan-digest.mjs` `OBSERVED_FILE`) before
  the snapshot's rewrite. A write with no tick of its own takes it in place of the last signal when it is newer, and
  marks it `observed: true`, kept while it is newer than `last_tick`; `last_tick`, `next_tick` and `silent_after` stay
  the dispatcher's, `last_tick` null before its first tick. The status line, the band and the pane read an observed
  reading as fresh as a tick's, so a stale go reads red at once, never `signal unread` until the next tick.
- Each train's `arrived_at` (#1645): its first arrival (`trains`), for the status line's "a train arrived less than a day
  ago"; absent in a snapshot written before it.
- `status.waiting`, what waits for a person: a draft or ready train's go box unticked, an open step of a manual
  tail, a car whose newest hand-back stopped it (not `ready`, the car not merged: one wait per car, `refused` with
  its first refused command or `blocked` with the block's words), a running train's gate WAIT with its reason. A
  refusal on a `ready` hand-back was worked around by the lane: it stays on the car (`hand_back.refused`) and never
  waits (#994, the owner: "it is getting noisy"). A `question` (#1857): the running train's conductor stands at a
  question the dispatcher found on its pane and said (`prompt` in `dispatch-state.json`, the lock's run alone), read
  at every write from the dispatcher's own folder (`DISPATCH_STATE_DIR` where it moves it), whatever the journal; it
  goes once a tick reads the pane without it, or finds the lock stale. Its toast is an `action` one; the decision push
  leaves it out, as the dispatcher pushes its own question once (#832), and counts it among what still waits. A
  `release_go` (#1875): a running train whose release queue's newest stop (the train's `queue_stop`, below) is at its
  go, while the go's verdict now (`go_check`) still asks the owner for a fresh one (the plan moved, the go withdrawn
  or unestablished); its `what` names the plan's digest now, never the stop's, `link` the stop comment and `action`
  what to tick. A fresh grant the station records clears it at the next write, with no queue run; a later stop or
  release comment supersedes the stop. A verdict the next tick clears by itself (no grant row yet) is no wait.
  A go `RT_OWNERS` refuses (#1979) waits for a draft or ready train too, with no stop (`since` and `link` null): its
  `what` names who ticked it (`@<login> ticked it, not one of RT_OWNERS`, or `its author was not read (unknown)`),
  its `action` the owners to give a fresh go; a listed owner's grant clears it the same way.
  A `merge` (#1981): a running train's car or release the release queue held for the owner's merge, its Authority
  not given; one per PR from its open journal step (`step_id`, `step_kind`, `title`), its `what` "PR #<pr> of
  #<car> waits for the owner's merge" whatever the times it was held, its `action` how to clear it. A valid
  Authority grant the station records, or the PR merged (its `diff:<pr>` or `MERGED` row; the release once
  `main` carries its version), clears it at the next write, with no queue run. A draft or ready train's `go` wait
  counts no Authority box: that one holds the merges, never the start.
  **A stop recorded by its producer** (#2307), read at every write from the state folder's `stops/`, one file a
  stop, and never carried: a `limit`, GitHub's rate limit holding a tool that sleeps through it (`lib/code-host/github/gh/run.mjs`
  records it before its first sleep, with the tool, its `RT_TRAIN` where the caller gives it, and its process, and
  removes it on the call's answer or failure; a stop whose process died is removed at the read; its words name the
  limit, "GitHub's secondary limit holds signal.mjs" or "the hourly GraphQL budget holds signal.mjs until 16:44 UTC",
  #2288), on its train, else
  the running one, else the next ready one; and a `blocked` or `refused` that a lane or the conductor records before
  any PR or hand-back (`train/lane-block.mjs --train <T> [--car <C>] --block "<why>"` or `--refused "<words>"`,
  ended by `--clear`, each rewriting the snapshot at once), its `car` null for the conductor's own, on a running
  train until it is cleared, a newer hand-back says the car, or the car merges. Each carries `since`, `action` (what
  to do) and `stop`, its file's name (`lib/stops.mjs`, the host-neutral contract: deployment, train,
  optional car, tool, words, since, action, process). One a hand-back already says is said once; one recorded again
  is a new stop, its `since` now. A limit asks for the station's snapshot as it is recorded, in a process of its
  own, never by the sleeping tool, and once more as it clears where a snapshot was written while it stood.
  **The views mark every stop that waits for the owner, pushes on or off** (#2307): a running train with any wait
  but a gate's WAIT (a car's stop reads `❌ car #<C>`, the rest `👉 your call`), and a GitHub limit on a train in any
  state (an arrived or closed one the line would read idle included; the pane's and band's badge keep ARRIVED), read as `👉 your call` on the status line, `WAITS FOR YOU` on the band (its mark's tip the wait's words and
  action) and the pane's badge, and listed under the pane's "Waits for you". Nothing reads a push to decide it.
- Each train's `queue_stop` (#1875): the release queue's newest `**Release queue stopped (#614):**` comment on its
  issue (its PR, time, link and words, cut to 120 characters), `null` once a later stop or release comment
  supersedes it; the station reads it from the train's comments it already reads each tick for the retrospective
  (`train_inputs` `queue_stop`, `queue_stop_url`, `queue_stop_why`). And `go_check`: `train/plan-digest.mjs`'s
  `goVerdict` over the train's inputs now, the queue's own check, with the plan's digest now; `null` with no go
  recorded. Both are absent in a snapshot written before them. Its `retick` (#2303) is `false` where the train's
  edits since the go cannot show a box ticked again (`train_inputs` `go_folded`): the wait's `action` then names
  the `Plan digest:` line alone.
- `status.costs`: per car (its PRs' `car_costs_latest` rows) and per train (its priced cars, the unpriced named).
- `status.generated_at`, and `status.sources`: the journal, the inputs, the inbox and the state folder, each with
  when it was read, its age and its error. The inputs' `read_at` is the station's read stamp (`train-inputs.read`,
  written after every whole read, a change or none) and their `changed_at` the inputs file's last write (#1264): the
  station rewrites that file only on a change, so its moment is no read's, and a station that changes nothing for
  hours is still fresh. The stamp is never a key of the inputs map, which `ingest.mjs` compares whole.
  The journal's source also names its `store` and `synced_at` (#1336): where the read took the pulled local copy,
  `synced_at` is the copy's oldest per-table `synced_at` (`journal.mjs` `syncedAt()`: a successful pull of a table
  advances it, a failed one never does), its `age_s` is the journal's own age from that moment, never from the read
  of an old copy, and `stale` is true past the freshness limit, `staleMs()`: `RT_JOURNAL_PULL_MIN` (15) and 10 minutes for a pull's run
  and the schedule's lateness (#2261), or wherever `freshness()` called
  the read stale, though a long tick's start makes the age short (#1444). A read of BigQuery, or of a
  journal written here, has no `synced_at` and is never stale. An unread journal keeps the last copy's `synced_at`,
  its age growing. A stale journal decides no push (`notify-decisions.mjs`): its new and cleared waits wait for a
  fresh read.
- `status.deployment.versions` is typed (#1264): `rt`, `main` (`version`, `sha`), `dispatcher` (`installed`,
  `version`, `behind`, the lag in commits or null when it cannot be counted, never 0, `sha`, its HEAD's short sha
  (#1377), and `movedAt`, `endedAt`, `minutes`), the running `train`, and `line`; and `components` (#1865), each
  component's `name`, `label`, `version` (its own system folder's `VERSION`), `applies` and `why`, whose mark `line`
  carries ([The Components line](operations-center.md)); no field names a host.
- `status.machine` (#1265): what only the writer's machine knows, read now on both paths (the journal read, or the
  previous status carried), by `train/status/local-facts.mjs`, whose readers are imported lazily and softly: a fact
  not read is null beside its `*_why`. `windows` are the gate's own cache (`train/usage.mjs`, no network): the
  account, the reading's `read_at`, and each window's `left`, `resets_at` and `none`. `reserves` are the gate's
  (`reservesOf()`), the 5-hour one plus the share of each running lane of the state folder, by the executor its train's
  `roles` record (#2597), as `gate.sh` counts. One entry per
  running train in `conductors`: the pane's last output as a moment, `active_at` (`silenceOf()`,
  `train/conductor-pane.mjs`), never seconds, since the snapshot is read minutes after; and the conductor's `spend`
  with its lanes' subagents (`requests`, `tokens`, `usd`, `unpriced`), as the watch's cost line counts it
  (`readTrain()`, `train/watch/train-cost.mjs`): each request once, by its id, the usage with the greatest output
  kept (`keepGreatest()`, `quality/sessions.mjs`, which the cars' session costs use too), read on from the offsets
  the last read saved (`conductor-spend.json` in the quality cache), so a tick never reads a transcript again; and its
  `remote` access (#2256), host-neutral, as the host adapter that started it wrote it into the dispatcher's lock
  (`dispatch-lock.json` in the dispatcher's state folder): `host`, `applicable`, `state` (`on`, `missing`, `unknown`,
  or `unsupported` where not applicable), `label`, `account`, `remedy` and `since`. Claude's adapter
  (`remoteAccess()`, `train/conductor-start.mjs`) writes Remote Control's name and the account the session lives on, the
  `oauthAccount.emailAddress` of the profile Claude Code reads for it, and the same line goes into the start comment;
  an API key's start is `missing`, its remedy `/remote-control`. A train no dispatcher's lock names (a start by hand, a
  lock older than #2256) is null with its `remote_why`. The Factory Center's running train carries it as `remote`
  (`remoteLineOf()`, `train/ops/core/base.mjs`), drawn from the label, account and remedy alone. On a machine with no
  conductor, each is null with its reason.

**What the views draw from (#835).** Each car also carries `opened_at` (its newest PR's), `events` (every one of its PRs' ride,
the newest row of each, each with its `pr`, #1731), `moments` (the board's GO by its issue) and `test_runs` (its PR's runs and its branch's
before the PR, newest first); each review verdict carries `kept`, `false` and `failed` beside `real`; each train
carries `heartbeat` (the conductor's last beat: its line, account, load, run order and cars in progress). The
schema's descriptions and [The views' sources](train-dispatcher.md#the-views-sources-835) name their sources.

**Test counts and the price of the work (#1657).** Each run of `test_runs` carries `total` and `passed`,
`test_runs_latest`'s `tests_total` and `tests_passed`: tests, never runs. A car's `tests` is the newest of its
`test_runs` (coverage and dirty runs left out), and that one run gives its verdict and its counts together: a run
with a verdict and no counts leaves them null, never filled from an older run. A snapshot written before them has
neither field, and the views read it as unavailable. The core's car row (`carTable()`, `train/ops/core/cars.mjs`)
carries them as `tests_total` and `tests_passed`, and beside the board's `api` (development, review and tests at
API prices) its `dev_review_usd`, from `costs.cars`: `session_usd` plus `review_usd`, test compute left out, null
when either is. `merged_price` sums it over the merged cars, null with the unpriced cars named when any is null.

**Unknown is never 0, and unread is never empty.** A cost or token count with any part missing is null (a table
before `setup.sh --tables` lacks the late token columns: it is read with `SELECT *`, and a missing token is
null). A manual tail never acquired reads `unread`, a part the station could not read (the ledger, the functions)
is listed in `unread`, and the tail is `done` only when every part was read. A close-out reads `unread` when it
was never read and `none` when none is filed. A journal read that fails keeps the previous snapshot's status, and
`sources.journal` says so. `train-watch`'s bar draws a close-out never read as still to come (`○`) while a car is
left to merge, since the close-out is filed after the last one, and as `?` only after that; a filed one it could not
read is `?` (#1106).

**The versions line's lag (#1106).** `versions.line` (`train/watch/rt-version.mjs` `formatLine`, written with the
snapshot's `last_tick`) reads a dispatcher behind `main` as the normal lag, `dispatcher <v>: <n> behind, catches up
at <HH:MM>`, until a tick that should have moved its worktree has run: the first tick after `main`'s commit, or the
second after the newest finished train's arrival (the first releases that train's lock after its activation was
skipped), or until the scheduled tick after that one has come with no tick recorded since: ticks that stopped are a
stuck dispatcher (#1142). Only then is it red `✗ <n> behind`. While a train runs it reads `catches up once #<train> ends`: a train
keeps the versions it started on. With no tick on record, or no `main` commit time, it is red as before.

## The sources

- **The journal, through its adapter** (BigQuery or SQLite, `quality/journal.mjs`): `trains_latest`,
  `cars_latest`, `car_events_latest` (each PR's ride and each car issue's Status moves), `review_runs_latest` (rounds only, train-level reviews left out), `test_runs_latest`,
  `car_costs_latest`, `manual_steps_latest`, `gate_runs_latest`, `car_events` (the `handed_back` rows of
  `car-result.mjs`), `train_events_latest` (the `roles_asked` row `train/dispatch.mjs` writes at each start it
  makes, its detail `conductor <model> <effort> developers <model> <effort>`) and `train_inputs`. `benchmark_runs` is not delivery: never read here.
- **The station's inputs**: `train_inputs` rows, and the station's own `train-inputs.json` over them where this
  machine has it.
- **The inbox**: a lane's unclaimed hand-back file, before the station appends it to `car_events`.
- **The state folder**: heartbeats, lanes files, the versions, the station's ledger reading (`migration-ledger.json`),
  and the standing stops (`stops/`, #2307).
- **The machine** (#1265): the gate's usage cache, the settings' reserves, tmux's windows of each running train's
  session, and the transcripts of its conductor and lanes, read on from the quality cache's offsets.
- **The telemetry outbox and settings** (#1111): `outcomes.json`, `receipts.jsonl`, the `stamp`, the envelopes and
  `rejected/`, `RT_TELEMETRY`, and the salt's presence (read to make the cars' keys, never written out).

## What the station ingests for it

`train/ingest.mjs`, on the dispatcher's tick, reads the tracker for the facts only it holds and writes each one
as a `train_inputs` row when its value changed (`quality/schema/train_inputs.json` names every input):

- **The planned roster**, before any PR exists: `roster` (the plan table's cars in order, then any other
  sub-issue), `plan:<car>:title` and `plan:<car>:depends`. A changed dependency is a new row; a cell that names
  none is written `none`.
- **The close-out**: `closeout` (its issue, or `none` filed) and `closeout:<step>` for every step the close-out
  strip shows (done, open, skipped, missing), so a view draws the strip from the snapshot; and `closeout_boxes`
  (#1113), every numbered box as the closer reads it, `<n> boxes` then `, open <id> <id>…` (`too long` past 120
  characters, read as not read).
- **The migration ledger** (#1113): each tick, the signal's own `readLedger()` once, kept whole in the state folder's
  `migration-ledger.json` with its moment, a failed read as its error (`ledgerLine()`).
- **The manual tail**, for every arrived train, the road's or not, and a closed one whose tail was owed at the
  last tick: `manual` and one `manual:<rule>:<what>` per legacy Manual line, manual car, migration with no
  production ledger row and changed function awaiting its deploy, as `readManual()` reads them; what it could
  not read is `manual:unread:<what>`. The journal is asked once per tick for every such train (#1332,
  `readTailJournal()`: their state, their steps and their cars' PRs in one query); a failed query is an unread
  journal and unread migrations for each of them, never an empty tail. The tail's steps are the journal's own (`manual_steps`), which the builder
  reads itself: the reading is `readManual()`'s, which the test holds it to before #837 moves the depot onto it.

- **The State line** (#1990), for every train on the road and every tail it reads: `state_line`, the word the signal
  reads on its `**State:**` line (`none` for no line, or a state only the board gives), so its `said_at` is when the
  station first saw it. Every row's `said_at` is the start of the read that made it, never a moment after the read.
  The builder sets it against the journal's move (the contract, above).
- **The ride's tracker facts** (#1111), for every running or finished train: `subs` (its sub-issues, every page;
  the roster alone names plan cells that may be no sub-issue), `closeout_state` (`open` or `closed`), `retrospective`
  (`yes` once a comment opens with `## Retrospective`, then never read again) and `release` (`<version> heading` or
  `<version> none`, the default branch's version file and changelog as `releaseFacts()` in `train/ride-rungs.mjs`
  reads them, each file read at most once a tick and only while a train's release is not there yet). A read that
  fails writes nothing, so the value stays the last one read.
- **What `tw` read for itself** (#1266), for every running or finished train: `subs_closed` (from the same read of
  its sub-issues), `diff:<pr>` and `diff:<pr>:lines` for each car PR the last snapshot names (one GraphQL request
  per 25 PRs whose diff is not yet read merged: a merged diff no longer moves and is said again from the kept value),
  and `closeout_reviews` (`#<close-out>`) with `closeout_review:<name>` and `closeout_review:<name>:<pr>` from the
  filed close-out's comments (one read per open close-out a tick, a closed one once more after it closed, its mark `#<close-out> closed`). The family's rows gone from a
  read are written `none` only in a tick that read the close-out's comments. A test counts the tick's reads.
- **Each car's Done-when list** (#1509), from the same read of the sub-issues as its settings lines, with no second
  GitHub call: `car:<car>:done_ids` (the number of IDs, `none` for a list with no IDs, `no section`, or
  `refused: <the first problem>`), one `car:<car>:done:<id>` per ID (`test`, or `no test: <reason>`) and
  `car:<car>:done_revision`, the revision of that body as [the tracker](code-host/tracker.md#a-bodys-revision) gives it
  (`bodyRevision`, on GitHub its `updatedAt`; `unread` where it gives none, which holds the car, #2913). The revision is its own input, so a
  reworded item that keeps its IDs still writes a row, and it goes into the journal in the same write as the IDs it
  vouches for. `train/done-ids.mjs` reads the list; ingest parses nothing. The make-up lint reads these rows back
  (`journalDoneIds` in `train/plan-lint.mjs`), never the body.

A family's row that is gone from its train's reading is written `none`, and only in a tick that read that family
(`go`, `roster`, `manual`, `closeout`), so a train read for its tail alone never clears its car lines. A long
value is cut at 120 characters, and an id past BigQuery's 128 is hashed (`ID_OF.train_inputs`).

## Who reads it

- `train-watch` and `tw` (`train-status-brief.mjs`, `train-closeout.mjs`, #835): `status`; the windows, the reserves, the spend and the pane activity from `status.machine` (#1279).
- The status line (`train/watch/trains-line.mjs`): `status.trains` (each train's `progress`, `cars`, `manual`, `gate`,
  `kind`, `version`, `go`), `status.dispatch`'s holds and `status.deployment.system_name`, a line per deployment (#1644);
  when no train rides, `status.signal` and each finished train's `arrived_at` (#1645).
- The decision push (`train/notify-decisions.mjs`, #836): `status.waiting`, at each write.
- The MCP server (`train/status/mcp-server.mjs`, #834, below): `status`, the `board` tool each car's `workflow`
  (#1112), and the `depot` tool the tails, close-outs, `dispatch` and `ledger` (#1113).
- The depot inspection (the `train-depot` skill, #837), through `manual_tail`, `waiting` and `status`, or `depot`.
- `cloud-reviewer/test/status-source-smoke.test.mjs` (#840) carries one waiting item from journal and inbox
  fixtures through all of them, with stand-ins only.

## The MCP server (#834)

Claude, Cursor, Orca, T3 Code or any other MCP client can show the trains, and the owner can ask "what is the train
doing?" in a chat. The server is **read-only but for one tool**, `say_to_conductor` (below): every other tool reads
`snapshot.json` and the journal and nothing else, but for
`health`, which also reads the machine's own records (below), and `todo`, which reads the to-do list where
`RT_TODO_LIST` names it (#1298). They never
write, never refresh the snapshot (that is `node rational-trains/train/snapshot.mjs --now`, a reader's write, which
an answer names) and never reads the tracker but for a to-do list kept in a Discussion. `cloud-reviewer/test/status-mcp.test.mjs` holds it to all three;
`cloud-reviewer/test/status-mcp-todo.test.mjs` holds `todo` to the CLI's reading.

**The one tool that writes** (#1941). The owner asked for it on 2026-12-02: a message to a conductor from the chat,
through the same path as the CLI, with a person's confirmation. Discussion #1203's decision 4 had left two ways open,
"through the inbox, with a person's confirmation on each, or kept outside the MCP as CLI commands"; this is the first.
`say_to_conductor` (`train`, `text`, `code`?) sends through `train/say.mjs`'s `say()`, the one writer of the
[owner's message](train-dispatcher.md#the-owners-message-is-the-doorbells-third-ring-1939), with its own `source`,
`status-mcp` (the CLI's is `say`, the Factory Center's `factory-center`), and its refusals are say's own, word for word.
Its annotations say it writes (`readOnlyHint`, `destructiveHint` and `idempotentHint` all false); every other tool keeps
`readOnlyHint: true`, and the test over the whole `tools/list` holds both.
- **A first call sends nothing.** It refuses as say refuses (a train the journal does not hold `running`, an empty
  text, one over 2000 characters), or returns the preview (the train, the text as say takes it, and the sender, the
  operator's id and login) and a one-time code that binds that preview for 10 minutes. The code proves no person's
  approval: a model holds it.
- **A second call with the code asks the person.** With the same train and text (another one is refused, the code
  kept), the client shows the preview in an [MCP form
  elicitation](https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation) with one box, `send`.
  Only `accept` with `send` ticked sends, once: the code is used then and never again. A decline, a cancel, or an
  accept with the box unticked sends nothing and ends the code; so does a code wrong, used or past its 10 minutes.
- **Per revision.** On 2025-06-18 and 2025-11-25 the server asks with its own `elicitation/create` request on the
  session, when the client's `initialize` declared `elicitation` (empty, or with `form`); 2025-06-18's has no `mode`.
  An answer that has not come when the code runs out sends nothing. On 2026-07-28, which has no server-to-client
  request, the tool's result is `input_required` with the form as `inputRequests.confirm` and a `requestState` of its
  own; only a retry that carries both that `requestState` and the `confirm` answer is read. The request's
  `io.modelcontextprotocol/clientCapabilities` must declare the form.
- **A client that cannot ask its person** (no form elicitation declared, or `--call`) gets one refusal and nothing is
  sent: `say.mjs` and the Factory Center's Send are the other ways.
- `cloud-reviewer/test/status-mcp-say-1941.test.mjs` drives both revisions with the official client, and each way of
  not sending over the server's own transport.

**The tools.** Every answer names its sources: a snapshot tool gives the snapshot's file, `at`, `by`, `writer` (#1414, above) and `age_s`, and
`status.sources`; a journal tool gives `journal { store, read, read_at, synced_at, stale, why }`: the store, the
view it read, when it read it, and how old the copy it read is (#1336, as `status.sources.journal` above). With no
complete local copy yet the read takes BigQuery and says so (`store: bigquery` and its `why`).

| tool | arguments | what it answers, from where |
|---|---|---|
| `status` | none | the whole `status`, from the snapshot |
| `train` | `train` | one train, its waiting items and its costs, from the snapshot |
| `car` | `car`, `train`? | the car in each train the snapshot shows it in, with its cost and waiting items |
| `waiting` | `train`? | `status.waiting` |
| `manual_tail` | `train`? | each finished train's `manual` |
| `cost_per_car` | `train` | the journal: `cars_latest` and `car_costs_latest`, folded per car (any train, not only the snapshot's); an unknown part is null |
| `review_yield` | `train`? or `last`? | the journal: `v_reviewer_stats`; with no train, every row of the newest `last` trains (10 by default) of `trains_latest` and `v_trains` together, and `window: { trains, older_trains_left_out }` (#1327). `last` is a count, unlike `railgun`'s `trains` list |
| `size_effect` | none | the journal: `v_car_size_effect` (#802) |
| `railgun` | `train`? or `trains`?, `weeks`? | the journal (#1111): `v_railgun_trains` (the newest 20, or the ones named), the named trains' cars from `v_railgun` with their `train_issue` (#1267: up to 50 trains in one read), and main's newest weeks from `v_railgun_weeks` (8 when no train is named); an unknown part is null |
| `ride_check` | `train` | the ride's rungs as `ride-check.mjs` prints them (#1111), from one evaluator (`train/ride-rungs.mjs`): states, cars, tests and reviews from the journal (`trains`, `cars_latest`, `car_events_latest`, `test_runs_cars`, `review_runs_latest`), the rest from the snapshot's train `ride` and `telemetry`; a fact not read is ❔ with its reason, and the `verdict` is `arrived`, `waiting`, `failed` or `unknown`. It never runs the CLI's check, reads the tracker, fetches a ref or waits |
| `car_events` | `car`, `train`? | one car's `timeline`, oldest first (#1111): its gate decisions (`gate_runs_latest`, verdict, reason and wait), its GO and ready by its issue even before a PR (`status_in_progress`, `status_ready`, as `eventsSql()` finds them; with `train`, only those of the ride of the car that train was the last active in by their moment, as they name no train, #1126), and its PRs' ride (`car_events_latest`); its `prs` (`cars_latest`) and minutes per stage (`v_car_stages`) |
| `telemetry` | none | the snapshot's `status.telemetry` (#1111); it never runs a telemetry mode, makes a salt or sends anything |
| `board` | `train`? | Train Guard as data (#1112), below |
| `depot` | `train`? | the `train-depot` skill's list (#1113), below, from the snapshot alone |
| `train_figures` | `train` | one train's figures in one answer (#1267): `board`, `ride_check`, `cost_per_car`, `review_yield` and `railgun` as those tools give them, and `car_facts` (`train/status/car-facts.mjs`): per car its measured size (`v_pr_size`: `bare_code_lines`, `bare_partial`, `large`), its developer's model and effort as set (`cars_latest`) and as got, from its transcript or its driver's turns (`effort_from`: `transcript`, `driver`, `set` or null; `executor`; `turns`, each recorded turn of `turn_usage_latest`, by car and train, so a car with a turn and no PR is listed, #2600; `effort_turns`, the transcript's count), and per reviewer its runs' `review_runs_facts` (`seconds`, `changed_read` of `changed_files`, `kept`, `unique_real`, `unique_real_critical`), with the reviews of no car (the close-out's) by their scope. A part that fails is `{ why }`, and the others still answer; an unknown fact is null |
| `scorecard` | `train`? | the journal (#1268, `train/status/quality-view.mjs`): chosen columns of `v_train_scorecard`, each figure with its `<figure>_worse` mark, the newest 20 trains when none is named; null is not measured |
| `findings` | `train` | the journal (#1268): `findings_latest`, less a finding older than its review's newest run (#1767, as `review_runs_facts` drops it; a close-out finding from before #986 meets the run written with it, #1731), with a car's finding joined to its train through `cars_latest` (the close-out's by its own `train_issue`, `car_issue` null): reviewer, round, kind, severity, verdict, place, title, `overlap_ids` as a plain list, and `finding_key`, one defect across reviewers, heads and rounds (#1584), null where the journal's table predates the column (#1648) |
| `compute_costs` | `train`?, `grain`? | the journal (#1268): `v_compute_costs` at its `train` and `car` grains, the newest 60 rows when no train is named; an unknown cost is null |
| `tests_trend` | `days`? | the journal (#1269): `v_tests_trend` by day (its `day` already a DATE in both stores), the newest 30 days first |
| `coverage` | `dir`?, `runs`? | the journal (#1269): `v_coverage_trend` for one directory, the whole app as `(all)` when none is named, the newest 30 builds first |
| `flaky_files` | `top`? | the journal (#1269): `v_flaky_files` per file identity, the most flaky commits first, 50 rows |
| `slowest_files` | `top`? | the journal (#1269): `v_slowest_files` over the last 14 days, the slowest median first, 30 rows |
| `static_analysers` | `branch`? | the journal (#1269): `static_findings_latest` of the newest run on the branch (`main` when none is named): each tool's own row, its rules and its metrics; a `dir` or `branch` that is not a plain name is refused |
| `health` | `train`? | what is broken now on this machine (#1270), `train/status/health-view.mjs`, below |
| `todo` | none | the deployment's to-do list (#1298), read now by `train/todo-list.mjs`'s one place reader (`readPlace`), the one `--show` uses: a `git` place is fetched into the checkout's own `refs/rt-todo/` ref (no work tree, no branch touched), a Discussion read through `gh`. `state` is `listed`, `empty`, `missing` (the place holds no list yet), `malformed` (text with no `##` section and no item), `unavailable` (not read: `why` says why) or `none` (no list set); with a list, its `sections` and items (each with its `rev`), the archive's apart (`archived`), its text (`body`), `head`, `url` and `updated_at`. An unread place is never an empty list |
| `notifications` | `train`?, `since`? | the journal (#1273): `notifications_latest`, each notice's newest row (the one writer `notify()`, `train/notify.mjs`, #1272): `source`, `kind`, `severity`, `train_issue`, `car_issue`, `text`, `link`, `pushed` (true delivered, false not, null no channel) and `push_error`, the newest first, 100 at most; `since` an ISO 8601 moment, a value that is none refused |
| `say_to_conductor` | `train`, `text`, `code`? | the one write (#1941), above: the preview and its code, then, with the code and the person's yes in the client's form, the owner's message through `say.mjs`'s `say()` |

**The health tool: what is broken now** (#1270). Each signal the machine keeps, read when it is asked, so a breakage is
seen here and not first in the weekly report. Its answer is `findings` (`id`, `signal`, `severity` red, amber or info,
`what`, `since`, `link`, `source`), red, then amber, then info, each the oldest first, and `checked`, one line per signal with `ok` true, false, or
null and its reason when the source could not be read: a signal not read is never a pass. An `id` names the incident
(the signal and the moment or commit it began), so the same breakage keeps its id from one call to the next.
- `deployment_health`: the health check's verdict in `<state folder>/health.json` (`train/update-health.mjs`, the
  `deployment_health` row's): `health_failed` red, `health_unknown` amber; no file is null.
- `version`: the dispatcher behind `origin/main` (the snapshot's `status.deployment.versions`): while
  `catchUp()` (`train/watch/rt-version.mjs`) says a tick can still catch it up, amber with its words; once a tick could
  have and did not, red, since main moved; one incident per dispatcher HEAD, so main moving on while a train holds the
  dispatcher is no new one (#1377). A failed activation adds its reason word for word, each item and each command on a
  line of its own (`status.deployment.activation`, #2210). An unfinished one is red whatever the lag, since main's own
  commit is no proof that its machine step ended (#2800).
- `upgrade_window` (#2213): info while a train runs or waits ready behind a release on main, its words
  `status.deployment.upgrade`'s (worked out from the versions for a snapshot written before it): the running train's
  release, the target and the gap it needs; no train running or ready is a pass, versions not read are null, never a
  clearance, and a failed activation stays the `version` finding's. The Factory Center's upgrade screen (#2209) is
  not linked yet: the finding's `link` is null until a screen has an address to name.
- `github_limit` (#2288): each GitHub limit standing on a host's resource (GraphQL, REST, search), amber, with its kind,
  its `since`, the GitHub App where it is the App's and not the person's (#2960), and the tool that met it, from the state folder's `gh-limit/`, which `lib/code-host/github/gh/run.mjs` writes at a refusal,
  a call answered over REST included. A GraphQL limit leaves once a GraphQL call begun after it is answered, or a spent
  hourly budget's reset passes; a REST answer or a read of `rate_limit` never clears it, so a secondary limit nobody
  asked again about still stands. It is the limit itself: a tool waiting on one is the `limit` stop's.
- `conductor`: each `heartbeat-N.json` by the watchdog's own rule (`silence()`, `train/watchdog.mjs`: 30 minutes with
  cars in progress), whether or not its push went; amber where the host slept through most of it. `train` narrows this
  one signal to that train's conductor. Beside it, amber, each conductor whose remote access the snapshot's
  `status.machine.conductors` reads as applicable and confirmed `missing` (#2256), its words the adapter's label,
  account and remedy; `unknown` is never a finding and `unsupported` never broken. It is the start's record, said as
  "was started without": nothing observes the access afterwards, so it stays until the next start, after the fix too.
  `train` narrows it to that train's conductor (`machineReads()` carries the train).
- `activation_lock`: the newest ticks of the dispatcher's log (its last 128 KB, read further back, doubling up to 8 MiB,
  while every tick read lost the lock, so the streak is counted whole whatever a tick line's length, #1829), then the
  snapshot's last tick when it is newer: `DISPATCH_BUSY_PUSH_AFTER` (3 by default, any of 1 to 999) or more in a row
  whose activation lost `activation.lock` are red, since the first of them (#1163). A read cut at 8 MiB whose every tick
  lost the lock, fewer than the setting, is not read ("too few to judge"), never quiet; one at or past it is red as
  "N or more … since before" its first read tick, under one id while the streak lasts. Its evaluator revision is 2, so
  an older copy that read 128 KB never clears what this one told.
- `paused`: `<state folder>/dispatch-paused.json`: the health check's hold red, an owner's pause amber.
- `journal`: one read of `trains_latest` now; a failure is red, since the snapshot's last good read. The journal's reads
  together, the ride checks and gcloud's token among them (one token a minute, a failure kept as well), get 40 s, under
  health-told's 60: past it every journal signal is null with "the journal gave no answer", and the machine's own
  signals still answer (#1487).
- `journal_pull` (#1487): this deployment's journal pull, from its files alone, so it reads when the journal is what
  broke: its record `<state folder>/journal-pull.json` (`train/journal-pull-schedule.mjs`), its log
  `~/.claude/logs/journal-pull-<project>.<dataset>.log`, read back to its last `OK` run however far that is
  (`tailOf(file, bytes, until)`), and the copy's `syncedAt()`. A run closes with one `OK` or `FAIL` line carrying its
  time; `HEAL`, `SKIP` and a run's own `FAIL  journal …` / `FAIL  table …` lines are no run. 3 failed runs in a row
  are **amber**, its words the last `FAIL  journal|table …` line; so is a copy no pull advanced within the readers'
  one freshness limit, `staleMs()` (#2261), or never synced within it after the record was written, even with one or two
  failures, since a stopped schedule fails no run. The incident is named by what began it and keeps that name until an
  `OK` run advances the copy: `journal_pull:<the first failure's time>` when a failure came before the copy went stale,
  `journal_pull:stale:<synced_at>` when the copy went stale first, `journal_pull:legacy:<the last OK's time>` for a
  streak begun by a failure line older than its time stamp (its `since` null). No record is a pass, and so is a local
  journal (`RT_GCP_PROJECT=none`); a record or log that cannot be read, is not JSON or is not a record is null.

These are the machine's own records, which the snapshot does not carry yet; the tool reads them as the watchdog and
`dispatch.sh --status` do, and writes nothing.

**Its journal signals** (#1271), each read scoped to this repository, the date arithmetic a `{ bigquery, sqlite }` pair
(`journalSql()`); a read that fails is that signal's null with its reason, and so is a read of a stale local copy
(#1444): its old rows prove nothing now, so they raise no finding and clear none. The answer's `journal` says how old
the copy read is (`store`, `synced_at`, `stale`, `why`), a snapshot or none:
- `reviewers`: `review_runs_facts.failed` of the car reviews of the last 30 days, a car its PR's newest run: a reviewer
  that failed on more than half of its last 5 cars (2 at least) is amber (#1478: a quota or a balance, no breakage), since its streak's first failure over the 30
  days (#1377), linked to its newest failed PR (W46: DeepSeek's balance, Kimi's quota).
- `test_cost`: `test_runs_latest`'s cost by day (the deployment's time zone): a day of the last 7 that cost 2× or more
  the median of the 7 days with runs before it is amber (#1478), since the first such day.
  A day with a cloud run the price repair would price but has not (a `build_id`, neither coverage nor dirty) sums less
  than it cost, so it is neither judged nor in a median (#1330).
- `nightly_coverage`: the newest `test_runs` labelled `coverage-daily`: FAILED is red since the red streak's first; none
  for 26 hours is red too (a build that dies before its tests writes no row), a day more for each day
  `RT_NIGHTLY_CRON` skips (`30 2 * * 1-5`: 74 hours, so a weekend is no missing build); no such build ever is null.
- `nightly_vulnerability` (#2608): the newest `coverage-daily` run's rows in `static_findings_latest`, of the tools whose
  declaration serves the `vulnerabilities` [analysis class](static-analysis.md#analysis-by-class-2589) (`classTools()`,
  never a tool's name): a held rule above its baseline is red, a drift the build let pass (#1781) included, named by severity, count and tool, under
  `nightly_vulnerability:<the streak's first run>`, linked to the run's report. A rule is a vulnerability where the
  declaration's `metric` names it, or, under `*`, where its severity is an advisory's (`critical`, `high`, `moderate`,
  `medium`, `low`, `unrated`): a tool whose vulnerabilities carry another severity (SARIF's `error`) or that serves
  other classes too names its rules. Another rule that failed (an invalid suppression) is said in the reason and is no
  vulnerability; a tool that did not run, or a night with none of their rows, is null, and ends no streak;
  where the owner's policy gates the class ([#2603](static-analysis.md#the-owners-policy-per-class-2603)), whose rules the
  journal keeps as not held, its vulnerabilities together are held at the gate's `limit`, diagnostics never among them; no tool due, or a class the record puts at `off` or `inapplicable`, is null with `applies: false`. Both
  stay `nightly_coverage`'s red.
  A figure the gate holds by name is read as the gate reads it (#2658): the tool's metric row, else its rule's count, past its
  limit in the declared direction (`lower`: above it; `higher`: below it). A metric is `unrated` and said by its name, value and
  unit, never as a count. A figure the run did not give is null, never a pass: no row, or a rule's with no count, which is how the
  journal keeps a gated rule the tool left out and its baseline names.
  The streak is each tool's own (#2658): a night the tool ran with nothing past a limit ends it, whatever the others did,
  and one it did not run does not. Streaks that began the same night share one finding, which ends with the last of them.
  `entities` names each open streak by its first run: false over now, null where its tools did not read it now; one not
  named has ended, so a told finding clears while another tool never runs.
- `usage`: per account the newest `usage_reads_latest` reading with a figure: a window under its gate reserve
  (`GATE_RESERVE_PCT` plus 5 for each lane the snapshot counts running, as the gate holds it, for the 5-hour one, amber, #1330;
  `GATE_WEEKLY_RESERVE_PCT` for the weekly one, red; 0 is off) until it
  resets. An account whose newest reading is `unreadable` (`usage_from`) is null with its reason, never a pass (#1377).
- `journal_rows`: while a train is `running` in `trains_latest`, no `car_events`, `gate_runs` or `train_events` row for
  3 hours (counted from its start at the earliest) is red.
- `probe`: per target the newest `probe_runs_latest` row of the last day: not ok is red, since the outage's first failure,
  or the start its `down` push named, read beyond the day (365 days), so an outage longer than a day is one (#1377).
- `ride_check`: the `ride_check` tool's rungs for the newest 3 trains `arrived` and not closed: any ❌ is red, since it
  arrived; with no ❌, its ⏳ rungs (a close-out, a retrospective; a ⚪ rung never) are one info,
  `ride_check:<train>:arrived`, "train #N arrived, not closed" (#1478), which fails no check: with no red the signal
  reads `ok: true`, so a told red of another train clears beside it.

**Its findings told** (#1273): the inbox, which the Factory Center and the panes show, learns of a new red without the
server writing. `train/health-told.mjs` runs on each tick's snapshot write (the dispatcher's and the heartbeat's, never a
reader's, which a person waits for) into the deployment's own state folder, under the writer's lock
(`snapshot.write.lock`), after the waits' pushes: it reads `health` as the tool answers it (60 s at most),
and a finding whose `id` it has not told is one `notify()` call (`source` `health-told`, `kind` `health`, severity
`action` for red, `warn` for amber and `info` for info, the conductor's and the ride check's train named). Its memory is
`<state folder>/health-memory.json`: each told finding with the evaluator revision that last read it and its passing
reads in a row, each cleared one's revision and time (kept 30 days), and the moment the read was made.
- **Pushed as the machine's level lets it through** (#1651, over #1545's "never pushed"). Every notice is its journal
  row whatever the level; its push goes through the configured command (`commandPush`, notify.sh's no topic read as no
  channel) with its severity, red `action`, amber `warn`, an info finding and every clearing `info`. Under `important`,
  the default, a red alone reaches the phone; under `all` every one; under `off` none. A held push is its row with
  `pushed` NULL and `push_error` `held: notifications are <level>`, never a failure, so nothing retries it.
  `train/notify.sh` no longer drops a health line by its words: it holds what the level holds, from the
  `RT_NOTICE_SEVERITY` its caller gives (action where none is given).
- **Many writers, one view: the evaluator's revision decides, not the release** (#1545). Each signal's check carries
  `revision`, an ordered number of its evaluator (`ride_check` takes `REVISION` of `train/ride-rungs.mjs`, 2 since
  #1419's ⚪; `nightly_vulnerability` is at 2 since #2658's metrics; a signal the code names no revision for is at 1), raised whenever its verdict on the same facts changes. A read by a revision older
  than a told finding's, or of none, neither changes it nor clears it, and one older than a cleared finding's never
  tells it again; a newer one takes it over. So two copies on one machine that disagree (the night of 2026-11-21/22:
  0.7.34's ride check saw `telemetry` ❌, 0.7.35's ⚪) settle on the newer one's view, once.
- **Cleared on its own evidence, twice** (`RT_HEALTH_CLEAR_READS`, 2): a told finding absent from the answer is cleared,
  with one `recovered` notice (`info`), after that many reads in a row that prove it passed: its signal's check `ok:
  true`, or, for a signal that names its `entities` (`nightly_vulnerability`: each open streak, above; `ride_check`: each `running` or `arrived` train by number, true
  with no ❌, null not read, the trains outside the newest 3 among them), its own entity true or no longer named (the
  train closed). A check not read (`null`), one still failing on another incident, or another train's pass is no
  proof and leaves the count as it is.
- **Back soon, told once** (`RT_HEALTH_RETELL_HOURS`, 6): a finding seen again within that many hours of its clearing
  is told again once; seen again once more inside the hours after that retelling, it is taken back quietly.
- **A level that moved** (#1478): a told finding still present under another severity takes its new level once, as a
  row at that level and no recovery. A tick with nothing new tells nothing.
- **A vulnerability becomes an issue** (#2608): a `nightly_vulnerability` streak told for the first time, neither told
  nor cleared in this memory, files one issue (`train/vulnerability-issue.mjs`), after the notices are sent and the
  memory is written, so a tracker that is down changes neither. It looks first for an open issue with the streak's
  marker, `<!-- nightly-vulnerability:<first run> -->`, and files nothing over one, nor when the search fails (two
  machines that tell it in the same moment could both file: the search's index lags a new issue). The outcome is one line on the tick's log, `== health: … filed as <url>`, or `!! health: … no issue filed (why)`,
  never tried again for that streak. It speaks to the tracker's port
  ([Code-host port](code-host-port.md#the-issue-tracker-2608)); [OSV](static-analysis/osv.md#what-a-red-night-files-2608)
  says what the issue holds. `RT_QUALITY_OFF=1` files nothing.
- **The memory before it** (`health-told.json`, 0.7.33 to 0.7.35): read once, to seed `health-memory.json` with its
  told findings and their delivery fields, and never written. A writer of those releases keeps writing it alone, so
  neither undoes the other's memory while the activation freeze keeps the old copies running (#1546 moves them after
  the release); the uninstall removes both.
- **An older read decides nothing:** a read made before the memory's own (a writer that outlived a stale lock) leaves it
  as it is, so it never undoes a newer writer's decision.

**The depot tool: the depot inspection's list** (#1113). Every arrived train of this deployment, and each closed one
whose manual tail is still owed or unread, oldest version first (the skill's order); `train` names one, and a train not
in the depot is refused. Each carries its whole `manual` tail as `manual_tail` gives it (legacy lines, manual cars,
migrations, functions and journal steps, open, done and unread), `depot` (its tail's state: a train with every part
done reads `done`), its `closeout` with `holds` and whether it is still `open`, and `holds_next`, the `dispatch` entries
whose previous train it is. Then `on_the_way` (the draft, ready and running trains with their waiting items), the
whole `dispatch` and the `ledger`. A snapshot from before them says so in `why`. Its `tracker` is the station's last
read of the tracker (`sources.inputs`' `read_at`, with its `age_s` now): the snapshot's `at` is only its refresh, and a
step done or a sheet closed after that read is not in the tails yet (#893). It closes nothing: closing a finished
close-out stays `close-out-close.mjs --all`, the skill's one write, on the owner's word.

**The board tool: GitHub's board is one view of these rows** (#1112). Train Guard, the Projects board, shows each
train's label and its cars with their figures; `board` gives the same rows from the journal and the snapshot, and never
reads the board. The board is then one view of them among others, and a product with no board has the same rows.
- **The trains:** every train `trains_latest` records for this deployment, then a legacy train only `v_trains` derives
  from its cars (`from` names which), newest first; `train` names one. Each carries `arrived_at` (#1864), its first
  `arrived` row in `trains`, as `SNAPSHOT_SQL` reads it, so a closed train off the snapshot's road keeps it; a train
  that never recorded one (from before the journal) reads null, never its closing.
- **Each train's label:** its kind's mark, the day of its first PR (local time, as the writer dates it), its short name
  and version (`trains_latest`, else its cars' versions), as `trainLabel()` writes the `Train` option. The flags and the
  manual mark are left out (the flag registry and the manual tail are the tracker's and the files'), and `label_why`
  says so; a label the journal cannot make is null, `label_why` saying why.
- **Its cars:** its roster and `car:` lines from `train_inputs`, the newest value of each (a `none` is a line no longer
  there), then every car with a PR row in `cars_latest`. The release PR (from `train/<Version>`, or closing the train) is
  no car, and a car with no PR is kept. No roster recorded is said in `roster_why`.
- **Each car's values**, under the board's own field names, in the one list's order: `Car #`, `Status`, and the metric
  writer's figures (Rounds, Test runs, Passed (%), Findings real and false, Cost, To Pay, API price, Human equivalent,
  Dev Time, Release Time, Version, PR to live, Tests passed (%), Flaky runs, Live). They are worked out by the writer's
  own aggregation (`quality/board-values.mjs`) over every PR of the car, from the rows the writer reads:
  `review_runs_latest`, `test_runs_cars` (by `car_pr`, coverage and dirty runs left out), `car_events_latest` (its PRs'
  ride and its issue's moves) and `car_costs_latest`. A car with no PR reads as the writer's manual car. An unknown value
  is null, never 0, and `why` gives its reason.
- **The live state:** a train on the snapshot's road takes each car's `state` and `Status` from the snapshot (`live:
  snapshot`); any other train, from its PR rows (`train/status/car-state.mjs`, the snapshot's own rule) and the journal's
  moves (`live: journal`, with `live_why`).

**One list of the board's fields** (#1112): `BOARD_FIELDS` in `quality/board-fields.mjs` names every field, its type,
whose writer fills it and why it can be unknown. The metric writer's `FIELDS` (`quality/project-fields.mjs`), the
deployment check's `FIELD_TYPES` (`train/deployment.mjs`, and through it the board's setup) and the `board` tool all
derive from it, and its Status options and stages are `statuses.mjs`'s.

A journal tool reads through `readOnlyQuery()` (`quality/journal.mjs`): a SQLite file is opened read-only, never made,
upgraded or given views. With no file the answer says there is no journal here yet (`JournalMissing`). Where SQLite is
the write store, a file that predates a table, view or column the query reads says which one (`JournalIncompatible`);
the next tool that writes to the journal brings it up to date. A pulled copy (BigQuery the write store) that lacks
one is made ready, then read (#1341). BigQuery is read as any reader reads it.

**Adding a tool.** A tool is two entries in `mcp-server.mjs`: its line in `TOOLS` (name, description, the arguments'
schema) and its function in `statusTools()`'s `run`.
- A fact of the status: read it from `snapshot()`. If the snapshot lacks it, add it to the contract and the builder
  first (the rule above).
- A journal query: `ask(view, sql)`, its tables as `{{project}}.{{dataset}}.<name>` and its rows this deployment's
  (`ofRepo(…, { raw: true })`).
- A number that comes from outside is checked by `issueOf()` (an issue) or `countOf()` (a count, with its cap) before
  it is written into the SQL.
- Several reads: `askAll([[view, sql], …])`, each read in turn and named in the answer's `journal.read`.
- Then add the tool to the test's list.

**The protocol.** The server speaks MCP **2025-11-25** (and 2025-06-18) through `initialize`, and **2026-07-28**
through `server/discover` and each request's own `_meta` (`io.modelcontextprotocol/protocolVersion`): a request that
names 2026-07-28 is answered in that revision's shape (`resultType`, `ttlMs` and `cacheScope` on a list, the server's
`_meta`). A request naming a revision the server does not know is refused with `-32022` and the supported list. The
transport is the server's own, about a hundred lines, so a product runs it on plain Node with nothing installed. The
test drives it with the official client (`@modelcontextprotocol/client`, pinned at 2.4.0, Apache-2.0, a devDependency
of this repository alone: the plugin and a product's copy never load it), in its legacy, pinned and auto
negotiation. A new revision is a new pin of the client, and the server's `MODERN` or `LEGACY` list.

**The transport is a seam.** `handlerOf(tools)` takes one JSON-RPC message and returns its reply, and it knows no
transport. `serveStdio()` is the one adapter today. A session without the server registered runs the same file once:
`node rational-trains/train/status/mcp-server.mjs --call depot,waiting,status` settles the product as below and prints
one JSON object keyed by tool, a refusal as that tool's `error` and exit 1 (#1346). The skills' fallback is this
command, and the test runs it as their `SKILL.md` writes it: a prose importer is an importer. An HTTP adapter (D: remote, reading the cloud journal) is laid,
not deployed: `--http` says so and exits 2. Auth and hosting come with the first pilot.

**The launch contract.** The plugin's `.mcp.json` runs
`sh ${CLAUDE_PLUGIN_ROOT}/bin/rt-node ${CLAUDE_PLUGIN_ROOT}/train/status/mcp-server.mjs --product ${CLAUDE_PROJECT_DIR}`, with
no `:-` default; `bin/rt-node` finds the Node ([the installed Node's link](machine-state.md#the-installed-nodes-link-2671)). A plugin's
server gets both by Claude Code's literal substitution of `${CLAUDE_PLUGIN_ROOT}` and `${CLAUDE_PROJECT_DIR}`; a
`${CLAUDE_PLUGIN_ROOT:-.}` is not that name, so it falls to the session's environment, which holds no plugin root, and
its `.` is the product's folder, where no `train/status/mcp-server.mjs` is (#1102).
The host's names stay in that file, the seam. Before it loads any setting or journal module, the server:
1. settles the product: `--product`, else `RT_PRODUCT_ROOT`, else the working folder, up to the checkout holding it
   (its `.git`);
2. settles the deployment: `--deployment`, else what the product's own settings say (`RT_DEPLOYMENT`, its
   `rational-trains.env`);
3. finds the product's own copy of the server, `rational-trains/train/status/mcp-server.mjs`, or
   `train/status/mcp-server.mjs` in the system's own repository. When that copy is not the file the plugin ran, the
   plugin's copy hands over to it, so the settings, the state folder and the journal are the product's own and never
   the plugin cache's. Which checkout's copy that is, `train/status/copy-place.mjs` says.

**A pinned checkout is served from its own laid release alone** (#2755): where `rational-trains.pin` is, the copy is the
one in its `rational-trains/`, and only while the `manifest.json` there has the digest the pin names, the one file
hashed at each call. With nothing laid, with another release there, or with a pin that is not read, each tool's refusal
names the checkout and says to run `rt lay` there; the next call after it is served, and one after the pin and the
folder moved to another release is answered by that release's own tools. It never serves a primary checkout's release in
that one's place, and it lays nothing itself.

A product with no copy, or one from before #834, still connects; each tool says what is missing. **A copy laid after
the launch serves at the next call** (#1853): rt-setup's bootstrap lays the copy in a session whose server is already
running, and `/reload-plugins` does not restart it, so while the product has no copy the server looks for one again on
each call and hands that call, and every later one, to the copy's `statusTools` once it is there, built again when
the product's `rational-trains.env` changes, where the wizard names the deployment after bootstrap. Until then its
refusal says no copy is there yet, never "install or update". **A journal tool answers under the settings as they are now** (#1951, #2212): Node keeps a module's
settings for the process (the journal's store, the config, `ownSettings()`), so the copy's `statusTools` runs in a worker
thread of its own, a generation (`train/status/mcp-generation.mjs`, loaded from beside the copy). On every launch, the
copy serving itself, the plugin's handing over to it, or the copy laid late, each call reads the fingerprint of the
`rational-trains.env` the loader reads (the checkout's own, else its primary checkout's) and of the product file; once it
moves, the next call starts a new generation, whose modules load afresh, and answers there: the deployment, the
repository, the dataset, the store and what `overridesOf` reports, read whole. A call runs whole in one generation, so
two calls on either side of a change each read one consistent set; the old generation ends once its last call has
answered. Before #2212 such a call refused with "the settings changed after this session read them: open a new session
here" (`SETTINGS_MOVED`, which the Factory Center's client still restarts on for an older copy). **A change is new
bytes, never a new time** (#2093): the server notes the file by its path and a SHA-256 of its content (`settingsHash`,
`lib/settings.mjs`, the hub's fingerprint too), so a rewrite of the same bytes (`dispatch.sh --install`) starts no
generation. **A server whose code is behind its copy says so in every answer** (#2212): its protocol code is what the
client started, so while the copy's `VERSION` is another, each answer carries `behind`, and each refusal a last line,
naming both versions and the client's one action: `/mcp`, then `plugin:rational-trains:trains`, Reconnect, which keeps
the conversation (Claude Code does not start a stdio server that exited). Under the Factory Center, whose client starts
its server again, the server exits once no call has been open for a second, and the line says so. The session hook
says it once per session and pair of versions on the session's next prompt (`lib/session-hook.mjs --prompt`, its
`UserPromptSubmit` entry beside `SessionStart`; the update's tick writes it on a machine that has the hook): it finds
the session's server among the recorded ones (`mcp-sessions.mjs`) as a child of the client its own process descends
from, and only reads. **A linked
worktree with no copy serves from its primary checkout's** (#2103): where the product's own folder holds no copy and it
is a linked worktree whose primary checkout holds one, that copy serves, with `--product` the primary, so the snapshot,
journal, to-do and inbox are the deployment's, as `say.mjs` run there would use, and every answer names it once,
`served_from: "<primary> (this worktree, <worktree>, holds no copy)"`, `say_to_conductor`'s preview included. With no
copy in either, and no pin, the refusal names both folders and `node rational-trains/train/say.mjs --train <N> "<text>"`; a folder
that is no linked worktree refuses as #1853 says. Two products on one
machine, with distinct deployments and overlapping issue numbers, each read their own snapshot and journal. The test
launches both from a separate plugin-cache folder.

**In this repository** the plugin's root is the project's root, so `.mcp.json` is also the project's own. Claude Code
asks once per project folder to approve a project server, and a conductor's pane would wait at that question. So
`.claude/settings.json` turns the project copy off (`disabledMcpjsonServers`, which names a project's `.mcp.json`
servers). The project copy could not start anyway: outside a plugin no one fills `${CLAUDE_PLUGIN_ROOT}`. A session
here reaches the server through the installed plugin, whose copy hands over to this repository's own (step 3). The file
stays in this repository: `.claude/` is never copied into a product.
