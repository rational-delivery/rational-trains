# Train dispatcher: the signal, and the start on green

> **Status:** built · **Issue:** #705, #706

*Dispatcher 1/2 (#705), the signal, and Dispatcher 2/2 (#706), the start,
built in train #707 (Train Ops, 0.5.2).* The owner, 2026-10-09: **continuous
delivery.** When a train arrives, the next one starts by itself, on a signal
(a traffic light), with no session waiting in between. Train #707 was the last
train started by hand.

- **The signal** (`rational-trains/train/signal.mjs`, this page's first half) reads the
  train issues and says which `ready` train may start: 🟢, 🔴 with the
  reason, or 🚑 for an Ambulance.
- **The dispatcher** (`rational-trains/train/dispatch.sh`, #706, section 7) runs the
  signal every 20 minutes from the owner's crontab and starts a conductor on 🟢 or
  🚑. It also closes the session of a conductor whose train is over (#779).

Neither costs tokens: the signal reads GitHub and the usage endpoint, and
writes at most a comment and two board fields (and, once, Train Guard's
`Train` and `Car #` for a `ready` train nobody posted, #904, section 6); the
dispatcher runs it and starts a session. Only the conductor it starts spends
any.

## 1. Train states

Every train issue carries two head lines beside `**Short name:**` and
`**Version:**` (`.github/ISSUE_TEMPLATE/autopilot-train.md`):

```
**Kind:** cart
**Short name:** Cart
**Version:** 0.5.3. The train branch is `train/0.5.3`, released once as `0.5.3.0`.
**State:** ready
**Manual:** none
```

The tools read **the first word** after `**State:**`; the rest of the line is
for people. The `**Kind:**` line is the word alone (#1069, below). A
`**Manual:**` line may stand among them (#715): the tools read around it and
never drop it when they edit the body.

| state | means | moved by |
|---|---|---|
| `draft` | planned, never taken; its version is provisional | The owner, when he plans it |
| `ready` | formed: the cars linked as sub-issues, the owner's go ticked | The owner (or a session on his word), when he forms it |
| `running` | a conductor is on it | whoever starts the conductor: the dispatcher (#706) at its start, or a conductor started by hand, as #707's was |
| `arrived` | released to production, the close-out passed, the retrospective posted | **the signal itself, on a tick** (below) |
| `closed` | its manual tails are done too | `close-out-close.mjs` when the close-out closes (the depot inspection, `manual-step.mjs` done or dropping the last step, or the arrival's tick for a train with no manual step, #1858), and on a later `--all` for a close-out closed by hand (#1490); or by hand. Not the dispatcher's business |

- **The line is the truth; the board mirrors it.** The Roadmap board's
  single-select field **Train state** (made by hand on 2026-10-09 for the owner's
  view "Queue", which filters `Train state: ready, running`) follows the line.
  `signal.mjs --post` sets a field that disagrees to the line, and says so.
  A train issue with no State line (#504, #616, from before #705) is read
  from the field.
- **A State word outside the five** (`paused`, a typo like `redy`) is no
  state, and never falls back to the field (#727): the train is
  **unreadable**. It is never chosen, and since it may be running it holds the
  line red under condition 1, named there, until its line is fixed (by hand,
  or `--set-state`).
- **Never from the issue being open or closed.** A train's release PR may
  close the train issue at the release (#712) while its manual tails are still
  open: a closed issue whose line says `arrived` is arrived, and one whose line
  says `running` is running. A closed train issue is read even when its board
  field is unset (#727): it never disappears by being closed.
- **`node rational-trains/train/signal.mjs --set-state <train> <state>`** moves both, the
  line and the field, forward only (`--force` to go back), for any issue by
  number, putting it on the board first when it is not there (#1071, below). The dispatcher uses
  it for `ready` → `running`, and so does a conductor started by hand.
- **`running` → `arrived` on a tick:** when the train issue's board **Status
  is Done** (`prod-verify.mjs` sets it when production serves the train's
  release, and the close-out gates that release) **and** a comment on it
  **opens with `## Retrospective`** (#662's contract: the first line, in full
  `## Retrospective: train #<T> (<short name>, <version>)`). That is #707's "no
  `arrived` without the retrospective". Released without one, the train stays
  `running`, and the next train is red with that reason. The two signals are
  read in one place, `rational-trains/train/arrival.mjs` (`arrivalOf`, `SIGNALS`, #1013),
  which #940 repoints at its journal; and a train released that never arrives,
  with no conductor alive, is said once (section 7, "A train released, never
  arrived").
- **The arrival push** (#1421). A train's start was a push ("#\<N\> started
  on green", the conductor's first act, section 7) and its arrival was not:
  it reached the phone only inside the idle notice, and never when the next
  train started at once (#1252 → #1349 → #1351, 2026-10-21/22). So the tick
  that writes `arrived` (with `--post`) sends one plain line through the same
  channel (`WATCHDOG_NOTIFY_CMD`, [The push
  channel](train-lanes.md#the-push-channel-984)):
  `🏁 #1351 🚑💉 Ambulance #4 arrived · v0.5.26.0 live · 15/15 cars`. The
  number comes first, so the tap opens the train; then the kind's mark as on
  Train Guard (🚅, 🛒, 🚑💉), the short name, the version and the cars done of
  all (the plan table's, else the sub-issues). When Train Guard's reading
  (`readManual`, #715: the Manual line or the journal's manual steps, a manual
  car, a migration, a Supabase function) finds a step open, the line ends with
  ` · 🫵⛏️`, and nothing more: no link and no list, the push is information,
  not a call to act. A reading that fails adds no mark. It is said **once per
  train**: `~/.rational-trains/train-signal.json` keeps `arrivals` beside the idle
  notice and the stalls, a push no channel took is tried on the next ticks for
  24 hours, and one said is remembered for 30 days (`arrivalPushes` in
  `arrival.mjs`). It goes after the tick's journal rows are sent, so the
  reading sees the train arrived. The tick has written `arrived` by then, so
  no later tick hands the same train in again: each new arrival is **saved
  first**, with its line unmarked, and only then is the manual reading
  awaited (#1451). A signal killed during a slow reading (the dispatcher stops
  it at 15 minutes) leaves the next tick that unmarked line to push, not
  nothing. The readings together get 2 minutes (`ARRIVAL_MANUAL_BUDGET_MS`);
  one still unread then counts as unread, and its push goes without the mark.
  A dry run prints the line as a warning;
  `signal.mjs --arrival <N>` prints the line a train's arrival makes, read
  fresh, and sends nothing.
- **A train that arrives with no manual step closes its close-out in the
  same tick** (#1858). The close-out closed only on a manual step's `done`
  (`manual-step.mjs`) or the depot inspection, so a train with none stayed
  `arrived`, every box ticked (the Linux acceptance of 0.7.43, proof train
  #3). Where the arrival's manual reading says no step at all (`false`: none
  open, none unread), the posting tick runs `close-out-close.mjs` for that
  train after its push: it still closes only a close-out whose every box is
  ticked, and moves the train to `closed` with it. An open or unread step, or
  a reading that failed, leaves it to the depot. A close-out that could not be
  closed is a warning; the push has gone first. The closer runs in its own
  process (`closeOutChild`): it imports `signal.mjs`, which imports
  `arrival.mjs`, so neither imports it back.
- **A train set `arrived` by hand is recorded all the same** (#756). On the
  Mac acceptance of 0.7.19 a conductor ran `signal.mjs --set-state <train>
  arrived` itself, just before its kicked tick: the tick read the train
  arrived already, so nothing recorded the arrival, and neither the
  telemetry re-export after an arrival (#605, which reads the newest `at` in
  `arrivals`) nor the push followed. So the tick also keeps `onTheWay`, the
  trains it read `ready` or `running` (a train started on a tick reads `ready`
  there), and the next tick records an arrival for each of them it reads
  `arrived` with no arrival saved (`arrivedByHand` in `arrival.mjs`), whoever
  wrote the state: it is saved, pushed and re-exported as the signal's own.
  The bound is that list: the first tick after the update has none, so no
  past train is pushed again. `arrived` stays the tick's to write; the
  close-out says so.
- **The kind:** `Kind: ambulance` (🚑💉, the train that clears red, #661) and
  `Kind: cart` (🛒, [a cart](../glossary.md#cart)). No line, or `standard`, is a
  standard train.
- **The Kind line is held to its allowlist at the forming** (#1069). The word
  is not decoration: it decides **guard A2** (an Ambulance may start past a red
  standard train, section 2) and **the version digit** (a cart takes the
  fourth, `train-release.mjs`, #1009). So a typo (`ambulanc`), the word a
  person reaches for (`train`, as #940 wrote) or a word with prose after it
  (`cart (🛒)`) must not pass for something it is not. `--set-state <N> draft`
  and `--set-state <N> ready`, the moves that form a train, **refuse** a Kind
  line that is not `standard`, `cart` or `ambulance` alone (any case; an HTML
  comment beside it is no part of it), with #989's shape of message: what it
  said, what it takes, and that nothing forms on a default. `--force` does not
  pass it. It applies to a train not known to have run (no state, `draft`,
  `ready`, or a State word that names no state). A **missing** line stays legal and means `standard`. **A tick
  stays lenient:** it reads the first word, notes one it does not know (read
  as a standard train), and never stops a train over it, because by the time a
  tick reads the line a lane may be mid-car. The dispatcher's `running`, a
  tick's `arrived`, and the recovery that moves a `running` train back to
  `ready --force` (the dispatcher's message for a conductor that did not
  start) are never refused either. `signal.mjs` `kindRefusal` is the
  one check. `--set-state <N> ready` also runs the make-up lint, and refuses a
  red make-up unless `--force` is passed (#1422, "Accepting a train's make-up",
  below).
- **The version** is the Version line, else the board's Version field, and is
  compared as a version: the field is text, where `0.5.10` sorts before
  `0.5.9`. The line is read by the number it opens with, whatever follows
  (`versionToken`, #829), as Train Guard's label and `train-release.mjs`
  read it: the number first, then a full stop.
- **The weekly window, for one train** (#738): a train may carry one more head
  line, `**Weekly window:** ignored`. It is **the owner's business decision, given
  in his go, for that one train** (the first is #699, the product's AI service: "ignore the
  weekly limit for this train: a business decision"). **The tools only read
  it:** no session adds, changes or removes it. It is read as Kind is, the
  first word, in any case, the rest of the line for people. With it the gate
  skips the weekly window for that train and for no other (section 3). No
  line is the default reserve, and so is a line that says anything else.

### What makes an issue a vehicle (#1071)

On 2026-10-15 cart #1043 (Polish Rails, `0.5.18.1`, `ready`, the owner's go given)
was never a candidate, and #970, the **higher** version, started at 21:04 in
its place. Nothing said so. Its title was "Autopilot **cart**: 🛒 Polish Rails
0.5.18.1"; the search read only titles with "Autopilot train", and its board
"Train state" was unset, because the board's field was only ever set for a
vehicle the title search had already found. The two paths were one. So:

- **The key is the board's "Train state"** (the filter `has:train-state`,
  the owner's Queue view; since #2311 the signal's own key is the journal's
  trains, and the board's field only with the journal off: "Discovery
  without bodies" below). It is set **at the forming**:
  `signal.mjs --set-state <N> draft` (and `ready`) writes the line **and** the
  field, for any issue by number, found by a tick or not, and **puts the issue
  on the board first** when it is not there (`addToBoard`, by its node id;
  GitHub answers an issue already there with its item, so nothing is added
  twice). A field that disagrees with the line is set to the line by
  `--post`, as before.
- **The title is the fallback, never the key**: any issue whose title has
  the word `Autopilot` (`TITLE_WORD`), whatever the second word says
  (`Autopilot train: …`, `Autopilot cart: …`, the `Autopilot session …` of
  the trains before #705), and whose body has a State line. An issue titled
  so with no State line (#408) is no vehicle. **The State line is the
  issue's own** (`saidLine`): one quoted in fenced or indented code is an
  example, so a bug report that quotes `**State:** running` is no vehicle and
  no phantom running train, and a vehicle that quotes one above its own line
  reads its own, the line `--set-state` writes (Codex C10 on #970, #1109). The open search reads 50; one
  that counts more than it returned is a `!!` warning, so a vehicle past the
  page is never dropped in silence.
- **A `ready` vehicle only the title found is said loudly** (`hiddenNote`):
  `!! #1043 (Polish Rails 0.5.18.1) is ready, and the board's "Train state",
  the key the dispatcher finds a vehicle by, did not find it: its board
  "Train state" is unset. …`, with the one command that sets the key. It is
  read all the same, and ordered with the rest: a vehicle the key missed is a
  thing to fix, never a reason to skip it. A `draft` the title found is read
  and not said: it is not in the queue yet.
- **Every tick says what it saw** (`sawLine`): one line of the `ready`
  vehicles, lowest version first, each one the key missed marked
  `[by its title alone]`, and the one the signal is for (`, an Ambulance past
  #N` when one goes past a red). `ready: none` when idle. It is the first
  `==` line on stderr (the cron log), the `saw` of `--json`, and the "Seen:"
  line of the signal comment. A vehicle missing from that line is the one
  thing it cannot name, which is why the forming sets the key.
- **The convention, as the templates write it:** the title is
  `Autopilot train: <short name> <version> (<cars>)` for every kind, and the
  kind goes in the **`**Kind:**` line** (`cart`, `ambulance`), never in the
  title's second word. A cart titled `Autopilot cart: …` is still found; the
  title is for people, the key and the lines are for the tools.

### With no board, the journal is the key (#212)

The board is optional (the owner, 2026-11-02): with `RT_BOARD_NUMBER` `none` or
unset (`boardOn()`, #209) the signal, the dispatcher's make-up and the gate
read what the board held from the journal.

- **The key is the journal's trains.** `journalIndex()` (`train/signal-journal.mjs`)
  reads `trains_latest`: every train `--set-state` recorded, its furthest
  state, `state_at`, kind, short name and version. The signal reads the
  trains it needs by number (#2311, below), and `whole` is false where the
  closed title search's page is full. The title searches and the `blocks-trains` lookup stay; a `ready`
  vehicle only its title found is said loudly, the note naming the journal
  (`signal.mjs --set-state <N> ready` records it). Every tick's `foundBy` is
  `journal` or `title`.
- **The board's values come from the journal** (`boardOf(issue, null, row)`):
  the Train state and the Version from the index row, the Status and its time
  from the newest `status_*` row (`readStatus`, one primed read for every
  train), no Signal and no Train. So condition 1's "started", condition 4's
  "finished" and the arrival's "released" (its Status Done, at its moment)
  read the journal with no change of their own. The State line stays the
  train's state on both paths.
- **No query names the board.** GitHub refuses a whole query that names
  `projectItems` or a `ProjectV2` type to a token without `read:project`,
  which `gh auth login` does not grant by default, so with no board the
  train's read (the forming's `--set-state`, `--arrival`, the Ambulance, the
  make-up), `readIssues`, the make-up's car query and `settings.mjs`'s cars
  name neither. The board path's queries are as they were.
- **`--set-state` writes the State line and the trains row, nothing else.**
  With no board that row is the index, so a move whose row was not written
  failed: exit 1, `the State line moved; the journal, which is the index with
  no board, did not record it: run it again`, the line left as it is (running
  it again writes the row). With a board it fails the same way: the line
  stays moved, the command exits 1 and says to run it again, and the
  dispatcher's start launches no conductor until the row is written. A tick mends a train whose State line is ahead of its row, or has
  none: one `trains` row from its line (`source: 'signal'`), said in its
  warnings, as the board path says "set to its line"; a dry run says it only.
- **A tick writes no Signal and posts nothing to Train Guard**: the signal
  comment carries the light, and no Train label exists. `--ensure-field`
  refuses (exit 1: no board).
- **An unreadable journal is an unreadable signal** (#47's fail-closed):
  `journalIndex()` throws, the signal prints `signal unreadable: the journal
  could not be read …` and exits 1, a hold, as an unreadable board does; a
  train the index names that GitHub cannot read holds it too. On an
  installation without Google Cloud the index and the Status are #218's
  SQLite views (`trains_latest`, `car_events_latest`).
- **The make-up and the gate read the cars' Status from the journal**, one
  read for all of them (`makeUpOf`, `settings.mjs`'s `liveIoOf`, which loads
  the journal's reader only then); the heartbeat primes its cars once a beat.

### Discovery without bodies, bodies by number (#2311)

From 2026-12-09 23:05 UTC every tick on board 4 said `signal unreadable`: the
REST read of the board's items (#2216) carries each issue whole, and a train's
body is 50 to 66 KB, so the list of every train ever broke mid-stream. The
read is now two steps (`readAll`, `train/signal.mjs`):

- **Discovery carries no body.** The trains, their state, kind and version
  come from the journal's `trains_latest` (`discoverTrains`,
  `train/signal-journal.mjs`), the rows `--set-state` writes at every move, in
  one `SELECT` of this repository's rows (`DISCOVERY_SQL`), read from the write
  store (`read(sql, { from: 'write' })`), never a mirror that lags a move. On a
  SQLite-only journal it is the same one read of the `trains_latest` twin, the
  `trains` table and its ranking, no view of views; 1,000 trains read in well
  under `READ_BUDGET` (the test prints its time). With a board and the journal
  off (`RT_QUALITY_OFF=1`) discovery is the board's items that carry a Train
  state, metadata alone (`boardRows`). The title searches are metadata alone
  too (GraphQL `search`, numbers and titles): the open ones whole, the closed
  ones their newest 50.
- **A body is read by number, only for the trains its caller needs**
  (`want`): the signal's (`signalWant`) are every train not `arrived` or
  `closed` whatever its issue's closure, every open one, each `ready` train's
  previous train by the journal's states (the highest version below it, neither
  `draft` nor `ready`), the highest finished one (guard A2), every train only a
  title found, and the trains on their way at the tick before (`onTheWay`, read
  from the state file first), so an arrival by hand of a train neither previous
  nor last still gets its push and close-out. The grill's brief takes every
  `draft`, `ready` and `running` train (`formedWant`), the Ambulance
  collection the last finished Ambulance and every train `retroTrains` reads
  (`ambulanceWant`), ingestion its road, every arrived train and a closed one
  whose tail was owed (`ingestWant`); the make-up's vehicles read the signal's
  set. A train's board fields are read by number for those trains alone
  (`boardItems`, 50 to a query, no body).
- **A body that disagrees with its journal row holds the start** (condition
  `J`, said only when it fails): the candidate, its previous train by its line
  and by the journal, or the last finished one, whose State line, Kind or
  Version is not its row's, named field by field. A draft on both sides is
  never asked: its version is provisional. `--set-state <N> <state>` records
  the line (`--force` to move the journal back). A train with no row that only
  its title found is read and said: `… the journal's trains did not find it:
  only its title did`.
- **A move half written is no disagreement** (#2616): `--set-state` edits the
  State line first and writes the row after it, and on 2026-12-21 a tick that
  ran between the two posted a red on condition `J` for #2426. A tick that
  finds a train's State line and row in two states waits 5 seconds, once
  (`settledBodies`), then reads the index and that train's body again, with
  any other train whose row changed meanwhile. What still differs is red in the
  words above. Only the tick waits; the other readers of `readAll` do not. With a
  board, `--set-state` writes the row before it asks the board for anything
  (`rowFirst`), so a slow board never outlasts the wait.
- **A failed read names its call and its time** (`timedGh`): `gh api graphql
  -f (repository) failed after 19.8 s: …`, a journal that cannot be read
  `the journal's trains (trains_latest, its write store) could not be read
  after 0.1 s: …`, and an answer that is no JSON its size. Each is `signal
  unreadable`, never a start.

### Accepting a train's make-up (#1422)

Train #1420 was formed by hand on 2026-10-22, without the `train-groom` skill.
Three cars had no `**Developer effort:**` line, so they would have run at the
default; the plan's `touches` and `depends on` cells were placeholders; and once
they were filled, a final inspection, done by reading, found three files that
cars shared with no `depends on` between them: `check-views.mjs`,
`docs/designs/cloud-reviewer.md` and `docs/designs/train-dispatcher.md`. Two
lanes would have met on each. The owner: *"I must see when a train is ready, before
the go."* The forming had a skill and two read-only checks (`touches.mjs
--sides`, `train-board.mjs`). Nothing **accepted** a train: no tool said "the
make-up is complete, and no two cars that can run at once touch the same file".

**The lint.** `node rational-trains/train/plan-lint.mjs --train <N>` reads,
and exits 0 when the make-up is ready, 1 with the list when it is not, and 2
when it could not read the train. It judges plain data. `makeUpOf` in
`dispatch.mjs` reads that data where the dispatcher already reads a train's
plan (`planOf`), so #947's count of body readers does not rise. The data is
the train issue, its cars' issues, the other vehicles (the signal's `readAll`),
the open PRs, and the plan checked against a freshly fetched `main` (#1070's
`checkPlan`). **Freshly fetched is a requirement** (#1451): when the fetch fails
(offline, or an SSH key gone while `gh` still answers), the local `origin/main`
may be a release behind, with its version already taken or a planned path
already deleted. So the lint reads nothing and exits 2 (unreadable), which the
gate refuses. The dispatcher's own plan check goes on with the local `main` and
says so; acceptance does not. Each item is ✅, ❌, ⚠️ or ℹ️, named per car. **Only a ❌ makes it
not ready**:

- **The train:** the Kind line (the forming's allowlist, #1069), a Short name,
  the Manual line (`none` counts), and a `## What's new` section. A
  `**Developer model:**` or `**Conductor model:**` line that the allowlist
  refuses is a ❌ (#989), because it stops every car at its start. The What's
  new placeholder is a ⚠️: it is expected before the go, because the conductor
  writes the section before the release. A State line that is missing or holds
  no known word is also only a ⚠️, because `--set-state` writes it. **A check
  that is off** with no owner decision is a ❌, and one the owner decided an ℹ️
  ([The checks off](doctor.md#the-deployment-checks-checks-off-2602)). These
  and the autopilot mode are main's (#2659, `readAtMain` in
  `train/make-up-main.mjs`): they are read from the fetched commit's own files,
  in a worktree made for the reading. A checkout that reads otherwise is one
  ℹ️, "not on main yet, so not counted", and settings of main's that this
  checkout cannot read, a name newer than it among them, exit 2.
- **The version:** the right shape for its kind (a train number for a standard
  train or an Ambulance, a fourth digit for a cart), past main's `VERSION`, and
  not held by another `draft`, `ready` or `running` vehicle. Those are ❌. If
  the number is not the next free one, given main and the vehicles formed
  ahead, that is a ⚠️ (train-groom, step 2). A train that has run is checked
  only for its shape and for a clash.
- **The table:** every row's car is a sub-issue, and every open sub-issue has
  a row.
- **Each car:** its own `**Developer effort:**` line (#989). Any settings line
  the allowlist refuses (effort, review effort, reviewers, runs alone) is a ❌
  too, because the gate stops the car on it. **Its size** (#1728): a
  `**Size:**` line, `about N code lines` (code lines without comments and
  blank lines, the cap the product's `RT_CAR_MAX_CODE_LINES`, 250 by default,
  #801) or `large` with a `The reason:` line under it.
  No line, a line `carLines` refuses, or `about N` with N over the cap is a ❌
  (#2141): at most the split threshold (`RT_CAR_SPLIT_CODE_LINES`, 450 by
  default, never below the cap), it says to keep the car whole and say `large`
  with the reason; above it, to split the car, or say `large` on the owner's
  word. A `large` car is ✅ with its
  reason quoted, so the owner reads it before the go. The gate never reads the size:
  it is judged here, at planning. **Until 2026-11-05 those three are ⚠️**,
  each saying the date it refuses from (`SIZE_ENFORCED` in `plan-lint.mjs`,
  tested on both sides of the day): the owner's go on #1741 gave a week of
  measuring after #1727's figures go live. Each car also needs exactly one
  side label; one priority; the train's milestone; a
  Status on the Roadmap board; and a touches cell that names paths. A `—` is a
  car that changes no file; a placeholder or prose names nothing. None of its
  paths may have gone stale on `main` (#1070's check, the same function), and
  no `depends on` may wait on an issue outside the train that is still open. A
  label that disagrees with where its touches land is a ⚠️, as the forming's
  side check (`touches.mjs --sides`) says it. An open PR for the car (a draft
  built early) is an ℹ️, never an error. **What its touches say by their
  names** (#2338, `train/plan-names.mjs`), after train #1751 renamed two
  planned files in the middle and met three times on files no touches named:
  - ❌ **a planned name a bare `node --test` collects** (`train/test-one.mjs`,
    `lib/run_test.mjs`): a product's copy would run the file at the product's
    root, and the rename is cheap only before the go. It is judged for a file
    the car creates, on the system's side and outside any `test/` folder; a
    file already on `main` is not (`lib/test-names.mjs` is collected on
    purpose), and a fixture whose path ends the same does not stand for it. The patterns are Node 24's defaults, the TypeScript ones
    included, and `plan-names-2338.test.mjs` holds them to a real run;
  - ⚠️ **a touch whose companion the touches leave out** (`COMPANIONS`): the
    file one of the repository's checks changes with it. They are
    `quality/schema/*.json` and `types/journal.generated.d.ts`,
    `lib/settings.mjs` and the [settings page](rational-trains-settings.md),
    a skill's `SKILL.md` and its copy in `.claude/skills/`. Unnamed, two cars
    that both write it look apart to the conflicts below. It only warns,
    because an edit may leave the companion as it is: one of
    `lib/settings.mjs` that changes no key changes no line of the page. A
    folder or a glob is read as such a touch only where every file it names
    is one, since a wide touch does not say which file changes.
- **Done-when IDs** (#1509): each item of a car's "Done when" list (a `-`,
  `*` or `+` bullet, or a numbered line, `1.` or `1)`, one item each in a
  list that mixes them, #1838) starts
  with a stable ID, `[<car>-<key>]` (the key 6 lowercase hex characters, a
  letter among them; `node rational-trains/train/done-ids.mjs --new <car>`
  mints one), and an item no test can hold ends `· no test: <reason>`, the
  reason three words at least. The lint reads them **from the journal, never
  from the body** (#47): the station ingests each car's list as
  `car:<car>:done*` rows ([Status source](status-source.md)), and the
  command line's `journalDoneIds` reads the train's newest rows (the
  dispatcher's stand-in asks with `--journal`). Per open car, one item: ✅
  `N Done-when IDs (k with no test)`; the list's first problem (an item with
  no ID, a malformed ID, another car's ID, one ID on two items, two IDs on one
  item, a `no test:` with too short a reason) quoted; or, for a list with no
  IDs or no list, `no Done-when IDs: give each item [<car>-<key>] from
  done-ids.mjs --new <car>`. A car whose recorded `done_revision` is not its
  `updatedAt` now (`makeUpOf` reads it beside the car's fields) is a ⚠️ "not
  ingested since its last edit", and nothing else of it is judged until the
  next tick. A journal that cannot be read is one ⚠️ for the section, never
  an empty pass. **The findings are ⚠️ for now**: `IDS_ENFORCED` in
  `plan-lint.mjs` is `null`, and the owner names the day that turns them into
  ❌ (as `SIZE_ENFORCED` did), once trains have carried IDs a while.
- **Conflicts:** two open cars whose touches can name one file, with no
  `depends on` chain between them, directly or through other cars, are a ❌
  that names the file and both cars. Two such cars could run in two lanes at
  once and meet. Any `depends on` cycle is a ❌. Touches are read against
  main's files, as the plan check reads them: `check-views.mjs` is
  `rational-trains/quality/check-views.mjs`, and a glob
  (`docs/designs/static-analysis*`) stays a glob instead of being cut to its
  folder. A new path meets a touch on `main` only if it lies under it. Two
  new paths meet when one is the other or lies under it, and a new glob is
  read as a glob there too (#1451): `pages/new-feature/**` meets
  `pages/new-feature/new.js`, and the new folder it lies in.
  Comparing words, as the start's own check does against the two or three cars
  moving beside one car, would make every bare file name clash with every
  folder of a twelve-car plan. That false alarm teaches people to skip the
  check. Closed cars have merged, so they conflict with nothing. The release
  files and each car's `changelog.d/` fragment never conflict.
- **Lanes:** the widest set of open cars that the graph lets run at once.
  That is the plan's width: by Dilworth's theorem, the cars minus a largest
  matching of "waits on", with the set itself read off the matching. A Lanes
  box above it is a ⚠️ waste, never an error. For a train already running,
  this item is only an ℹ️. Beside it, an ℹ️ with the **critical path** (#1862):
  the longest `depends on` chain, in cars, first to run first. Two more ⚠️
  before the go, never an error: **Lanes below 3 and no reason in the box**
  (`head-lines.mjs`'s `lanesWhy` reads a `Why:` line under the box, or text
  after the number in its bold; `train-groom` step 3 has the 3 → 2 → 1 order),
  and **a `depends on` two cars hold only because they share a test file**
  (every path they share lies under a `test/` folder or is a `*.test.*` file),
  naming the pair: on #1860, #1857 and #1858 shared only
  `render-947.test.mjs`, and putting #1858 first cut the chain from 7 cars to 6.
- **Night hazards** (#1862): what in the train's body or an open car's could
  stop an unattended conductor at night or do something nobody approved.
  `rational-trains/train/night-hazards.mjs`'s `scan(body, { kind })` judges one
  body; `makeUpOf` hands it the bodies it already reads (so #947's count of
  body readers does not rise) and the repository's collaborators. Text inside
  `<!-- … -->` is blanked first, for every check but the secrets: the templates
  keep their optional tool lines there. A `<!--` inside code opens no comment,
  and a list item's fence closes at the item's indent (#1993), so neither
  hides the prose after it. Each is a ❌ unless marked ⚠️:
  - a **closing keyword** (`closes`, `fixes`, `resolves` and their forms,
    before `#N`, `owner/repo#N` or an issue link), outside code, in a car or
    the train: copied into a PR or a commit, the merge closes that issue;
  - a **secret**, by `brief-check.mjs`'s `findSecrets` (#1734), never a second
    pattern list, named by shape and line, never by its text;
  - in a car, **a head line of the train's** (`State`, `Version`, `Kind`,
    `Weekly window`, `Developer model`, `Conductor model`) or a go box (a
    `**Lanes:**` box, or any box under a `## Before the start` heading; a
    Holdings car's bold §8 boxes are none), outside a fenced example; ⚠️ for `**Blocks:**`, right for
    a manual tail, but it holds the next train, so a person confirms it;
  - a **bare `@login`** outside code that is not a collaborator: GitHub
    notifies whoever owns the name. Collaborators that could not be read make
    it a ⚠️;
  - ⚠️ a car that names `deploy.sh`, `setup.sh`, a `gcloud` or `bq` write, an
    IAM grant, a migration apply or a deploy and says nowhere that its
    developer never runs it ("Never run …", "do not run"): at night that is a
    permission prompt or a classifier refusal, and the car stops.

  Facts read without bodies (an older `--stand-in`) get no item here.
- **Before the go** (#243), for a train that has not run, two questions:
  - **The grill:** ✅ `grilled <date>: <verdict>` when the train has a comment
    headed `### 🔥 Grill of the plan` (the latest, its `**Verdict:**` line
    quoted). ❌ when that comment says `NO GO`, gives none of the three
    verdicts (`NO VERDICT`, as the tool wrote before #2615), or its table
    holds a confirmed P1 or P2 that was not applied, which the line names.
    Both hold for a cart and an Ambulance too (#2615). Without a comment, a
    `standard` train reads ⚠️ `not grilled yet: train-groom step 9`, and a
    cart or an Ambulance gets no line. Since
    #595 (PR #628) a train whose short name is `Proof` gets an information
    line instead, `not grilled: a proof train needs no grill`. The
    comment is the forming session's, not the lint's: the lint's command
    line reads it beside the train's labels (`train/grill.mjs`, `grillOf`)
    and never throws on it, so a comment that could not be read is a ⚠️ that
    says why. A stand-in with no `grill` read gets no item, and so does the
    start's re-read (`makeUpOf` alone).
  - **The whole-train smoke**, for a `standard` train alone and never a ❌:
    ℹ️ naming the plan's last car when its title or
    body says "end to end" or "smoke"; otherwise ⚠️ `no whole-train smoke
    car: is this train one feature? (train-groom step 1)` for a train of five
    cars or more. Facts read without bodies get no item.
- **The manual tail** (#924): `841:m4` told the owner to put
  `RT_RAILGUN_BASELINE_REPO`, a project-level key, into `rational-trains.env`,
  where the loader refuses it for every tool, and neither the grill nor the
  reviews read it against the code. `train/manual-tail.mjs`'s `tailCheck`
  reads every `RT_…` name the train's `**Manual:**` line and its open journal
  steps name against `REGISTRY` and `NOT_SETTINGS` in `lib/settings.mjs`:
  - ⚠️ a name neither knows: no tool reads it yet, with the nearest known
    name; a ⚠️ and not a ❌ (#972), since a car of the same train may add it;
  - a `NOT_SETTINGS` name passes in a command's environment
    (`RT_TEST_WORKERS=2 node --test …`), and ❌ when a step writes it into a
    settings file;
  - ❌ a key put into a file of a level it does not have
    (`rational-trains.env` and `~/.config/rt-train/` are `local`,
    `rational-trains.product.conf` is `project`), naming the right file; a
    `checkoutOnly` key (`RT_DEPLOYMENT`) with a value in
    `~/.config/rt-train/` is ❌ too and names the checkout's
    `rational-trains.env` (an empty value, which unsets, passes, as the loader
    lets it);
  - ❌ a step that sets a project-level key: "ship it as an update migration
    (instructions/release.md)", #923's rule;
  - ✅ a key into a file of its level; ⚠️ a key named in prose, with no file;
    a key named beside a file with no `NAME=value` and no add, put or set
    before it (a removal, a mention) is not put there (#972): ⚠️ where putting
    it there would be ❌, else nothing.

  A step's file is the one named on the key's line (the first after it, else
  the last before it), else the one file the whole step names. An assignment
  followed by a command word is that command's environment, a shell line
  continuation (`\` at a line's end) joined first (#972). The journal's
  steps come through the journal adapter (`readJournal`, this repository's
  rows), as plain arrays, on both paths: the command line reads them itself
  (`journalSteps`), and the start's re-read passes `--journal` to the child it
  runs, because the dispatcher's own read is synchronous. A journal that could
  not be read is a ⚠️ that says why, never an empty tail. **At the close-out**
  the same check runs where step 7 is rendered (`ingestSteps`): every open
  step's whole current text, its continuation lines and fenced commands
  included, before its title is cut, marked or not, and each open
  journal-only step's text; a ❌ or ⚠️ is rendered as a line under the step,
  marked `<!-- tail-check -->`, and rendered again from the text on every run,
  so a step fixed after its ingestion loses its line. An open step whose words
  are edited on the close-out is recorded again with its new title (#972), so
  the make-up lints what it says now.

  **The grill is the substance check the lint is not.** Trains 0.7.10 to
  0.7.13 each read ✅ ready for the go, and a read-only grill of their plans
  against the code still found 3 to 6 real P1/P2 per train (#229, #230, #231,
  #232). `train-groom` step 9 runs it before the go: Codex when it is signed
  in, else a fresh read-only session of the forming session's model at
  `high`, never the forming session itself, on
  `rational-trains/prompts/grill/plan.txt`; a separate session verifies each
  finding against the code, only verified P1/P2 edits reach the cars, and one
  comment with the verified table (never the raw answer) is what this item
  reads.

**The checklist on the train issue.** `--post` writes **one comment** on the
train issue and edits it in place (its mark, `<!-- train-make-up -->`). It
opens `### 🧾 Make-up: ready for the go` or `### 🧾 Make-up: not ready: N
items`, then gives the checklist by section, so the owner can see on his phone
whether a train can take his go. A run that changed nothing but the time
leaves the comment as it is. `--json` prints the result as one object for the
tools. `--comment` prints what `--post` would write. `--stand-in <facts.json>`
lints facts from a file and never posts.

**The gate.** `signal.mjs --set-state <N> ready` runs the lint first, before
it writes anything: `plan-check.mjs`'s `makeUpRefusal` runs it in a child
process, because the lint loads the dispatcher, which imports the signal. A
red make-up is **refused**, naming it, in the same way the forming refuses a
bad Kind line. A lint that could not run refuses too, saying so: a gate that
passes what it could not read is no gate. The lint reads the issue on its own,
so after it accepts, the signal reads the issue again: a body edited meanwhile
is checked again from the top (up to three times, then refused), and the State
line is written onto the body that was accepted, never back over the edit
(#1451). **`--force` passes it**, for a
person who has read why. A ⚠️ never refuses. The lint is never run for a move
to `draft`, the dispatcher's `running`, or a tick's `arrived`. It is also never
run for a train that has run being moved back to `ready` (the recovery the
dispatcher prints), or for a train that is already `ready` and is re-asserted.
That re-assert is the repair of its board key or journal row that the signal
advises, not a new go. **At the start it is read once more** (#1651): a train
accepted days before its start is read against the `main` it starts from, and
the start comment carries the verdict; it never holds the start ("What changed
under each car, and the re-read", below).

**The skill.** `train-groom`'s last step is **Acceptance**: run the lint with
`--post`, fix every ❌ on the car or in the table, run it again, and only then
report the train as formed, once its grill (step 9) is posted and the lint
run again after the grill's verified edits. Its triggers include the owner's words for this ("осмотр
состава", "финальный осмотр", "готов ли поезд", "can we go", "check the
make-up", …). When the owner gives the go, the session runs the lint before it ticks
a box. A red make-up is reported to him, never ticked over.

## 2. The signal

The signal is for **the next `ready` train, the lowest version first**. A
`draft` is never chosen. It is 🟢 when **the owner's go** is ticked and all six
hold:

- **G. The owner's go:** every box of its `## Before the start: the owner's go` section
  is ticked. `ready` means that, and his go is the dispatcher's only authority
  to start a conductor, so a line set to `ready` ahead of it is red. No such
  section is red too. The box "Ambulance after Ambulance: yes" is not part of
  it (it is the Ambulance's own guard, below). **And the go is the row the
  [journal](../glossary.md#journal) recorded** (#1592): with the journal on,
  G reads the train's grant from the write store and is green only when it is
  established and the plan the rows say now has the digest it approved; its
  line names who gave the go and when (`given by @<login> at <time> (edit …),
  plan digest …`), and so does the signal's comment the starting tick posts.
  The tick ingests right before its signal, which is the start's refresh. The
  grant and what moves it: [the go as a grant](#the-go-as-a-grant-checked-twice-1592).

1. **No train is `running`**, nor a `ready` one whose board Status says it has
   started (the gate moves a train issue to In Progress with its first car): a
   conductor started by hand that did not set its line. Green would start it
   a second time. Nor an unreadable one (a State word outside the five, #727):
   it may be running.
2. **The previous train has arrived** (`arrived` or `closed`). The previous
   train is the highest version below this one that is not a draft (a draft's
   version is provisional until it is formed). None found is red: its
   arrival cannot be checked. **Except for a deployment's first train**
   (#1873): when every other vehicle the tick read is a `draft` or `ready`
   (none has run, none runs, none has an unreadable State line), and the
   read was whole, condition 2 passes as "no earlier train: the first train
   of this deployment", as condition 5 passes "no previous train, so no
   manual tail", once the migration ledger is clean (#2087: before it, a
   first train skipped the ledger and could depart over an unapplied
   migration). Before #1873 a new deployment's first train stayed 🔴
   forever (rd#92, the pilot, [A second
   deployment §8](second-deployment.md#8-learned-in-the-pilot-candidates-for-the-wizard-1815)). It never
   reaches a deployment with an earlier train, so the first product's condition 2 reads
   as it did. A train with no readable Version line stays red, as before. A
   read that failed is never an empty deployment: a board that cannot be read
   makes the whole signal unreadable, and an open search that returned fewer
   vehicles than it counted (the `!!` warning, #1071), a full page of closed
   vehicles (that search has no count) or a board still paging after its ten
   pages keep condition 2 red, saying an earlier train may be past them. A train that has run with a
   higher version keeps it red too: that train is no first train's.
3. **No open issue has the label `blocks-trains`.** The owner or a conductor sets
   it: a P1 or P2 found after a release, or anything that must stop the line.
4. **Nothing its cars depend on outside the train is unfinished:** the plan
   table's "depends on" column, read on the rows `| N | #issue …`
   (`train-board.mjs`'s row reader). A cell that starts with a dash names
   nothing, even when it mentions an issue (`— (was #704 …; dropped)`). An
   issue that is one of the train's own cars, or the train itself, is the
   lane plan's business, not the signal's. **Finished** means closed, or Done
   on the board; an issue it cannot read is unfinished.
   **This repository's issue written in full is `#N`** (#87): when an issue
   is transferred, GitHub rewrites every text that references it and writes
   each bare `#N` there as `<owner>/<repo>#N`, its own repository's included,
   so a plan row read `| 1 | omicron-soft/rational-trains#2220: … |`. Every
   reader of the plan table and of its `depends on` cells (this one,
   `planOrder`, `dependsOn`, the touches' `planRows` that `touches.mjs`,
   `plan-lint.mjs` and `plan-check.mjs` read through, `settings.mjs --table`)
   takes `<owner>/<repo>#N` naming this repository, in any case, as `#N`, by
   `lib/issue-refs.mjs` (`planRow`, `ownIssueRefs`); another repository's
   reference is never read as this one's: such a row is no car, such a
   `depends on` entry no dependency. A row the readers rewrite (the
   `developer effort` column) keeps its reference as written.
5. **No manual tail of the previous train blocks it:** an open sub-issue of the
   previous train whose body has the line **`**Blocks:** next train`**, and,
   since #1037, **no migration file without a ledger row** on dev or
   production. Put the marker on its own line in the tail's body; close the
   tail, or remove the line, to let the next train go. Which tails carry it is
   [the rule below](#which-manual-tails-hold-the-next-train-1037).
6. **The gate says GO:** `rational-trains/train/gate.sh --check` (section 3). For a
   train whose own line says `**Weekly window:** ignored` (#738), and for that
   train alone, it is asked without the weekly window; the 5-hour window
   holds.

Otherwise 🔴, **with every condition that fails**, by number. The comment and
the line name each one ("2. the previous train, #707 (Train Ops 0.5.2), has not
arrived: it is running (released, but no comment opens with `## Retrospective`
yet (#662))").

### The go as a grant, checked twice (#1592)

The owner's go used to be the boxes alone: no author, and nothing after the start
read it again (weakness A of the afactory study, Discussion #1568). It is now
a grant in `train_inputs`, written by the station's ingestion
(`train/ingest.mjs`, the history read in `signal.mjs`, the digest in
`train/plan-digest.mjs`, which parses no body):

- **`go_edit`**: the edit that gave the go in force, `none` once a box is
  unticked (the grant is revoked), `unread` when the edits could not be read,
  `no history` where the tracker keeps none, which holds the go
  ([the go's evidence](code-host/go.md), #2910).
  The approving edit is read from the train body's edits (the tracker's `revisions`),
  newest first by each revision's own time (GitHub's order only where a time
  does not read, #2303), the pages read so far ordered together, and a stop
  within a minute of the oldest revision read reading the next page first,
  back to the last revision whose go was not complete:
  the revision after it gave the go. A revision whose content was deleted proves
  no go. A later edit that leaves the go complete and the `Plan digest:` line
  as it was never renews the grant: a plan edit cannot pass for a fresh go.
- **`go_folded`** (#2303): why the edits since the grant in force cannot show
  a box unticked and ticked again, `none` (said only once it was something
  else) where they can. It is set when a revision since the grant was written
  again after its time (`updatedAt` later than `editedAt`: GitHub folds edits
  seconds apart into one), when the grant's own edit reads at another time
  than the grant recorded, its `editedAt` or a later `updatedAt` (a later
  edit folded into it, under the same id),
  or when the newest revision read is not the body read now. A newer time
  alone proves no go: the grant stays, and the signal, the queue and the
  status card ask for the `Plan digest:` line alone, never a re-tick that
  would not count. The one renewal a rewritten edit proves is a `Plan digest:`
  line naming a digest its grant never approved: that grant is recorded as
  `<edit>@<its last write>`, beside the old one, which is never rewritten.
- **`go_grant:<edit>`**: `digest <16 hex> at <the edit's time> by <its
  author>`, or `unestablished at … by …: <why>`.
- **`go_plan:<edit>`**: the plan that edit approved, the covered inputs as
  one JSON object.

**The snapshot is the plan the approving revision left**, never the plan a
later tick reads: the plan table's cars, depends and touches and the train's
model lines and `Lanes:` box from that revision's body; each car's own lines
from its body as it stood at the edit (its current body when it was not
edited since, else the revision of its edits at that moment); the inherited
settings only when every tick from before the edit until now read the
configuration the same (`go-config.json` in the state folder keeps since when
it has). Where any of it cannot be read, the grant is `unestablished` and the
train needs a fresh go: a box unticked and ticked again, or a ticked box
`Plan digest: <digest>` that names the plan the signal's line says now, which
approves exactly the plan of that digest. A grant's two rows are written once,
by the tick that first reads its edit, and never again: a later tick, a later
plan edit or a refresh never replaces them (`changedOf` skips them, and the
state file keeps them). A read that failed (the train issue, its sub-issues,
the configuration or the cars' edits) records no grant, only `go_edit unread`,
and the next tick reads it again: a grant already recorded passes G, and a
`Plan digest:` box is compared, only on a tick that read the plan (#1718); the
edit such a tick read stays in the state file alone (`go_seen`, never a row),
so the next tick still finds its grant without walking every revision. A
state file that is lost is rebuilt from the journal's rows before the go is
read, and a tick that reads no go (a `State:` line outside draft, ready and
running) keeps the one in force in it, so a running train's grant is still
known and its withdrawal still recorded.

**Checked twice:**

1. **At the start**, condition G (above): green only on an established grant
   whose plan still has its digest; red with what moved otherwise.
2. **At the train's release into `main`** (`release-queue.mjs --train <T>`,
   before anything is merged): the queue reads T's rows first; a train with
   no go row at all (`go_edit`, `go_grant:`, `go_plan:`) was given its go
   before #1592 and is said "not checked", never refreshed, since a station
   older than those rows has no `--refresh` (#1725). For a train with a go
   recorded, the queue runs the station's own
   `ingest.mjs --refresh --train <T>` (the dispatcher's worktree's, whose code
   and settings recorded the go, run with `RT_PRODUCT_ROOT` set to that
   worktree; the queue's own copy only where there is none, #1718) under the dispatcher's tick lock (`dispatch-tick.lock`, waited for up
   to 4 minutes), so no tick's ingestion interleaves with it. The refresh reads
   `go-config.json` and never writes it: only a tick does. It is one tick's
   ingestion that exits 1 when it fails or when T's issue or go could not be
   read, and then the queue stops rather than judge the last rows; a station
   whose `ingest.mjs` rejects `--refresh` is named with its folder and
   version, since running the queue again cannot pass it. It reads
   the rows from the write store again and compares. With the journal off
   (`RT_QUALITY_OFF=1`) the go is not checked, and says so.
   A moved plan stops it with each input that moved, `input: before → after`,
   and asks for a new go. A car's release into a train branch is not checked.

**What moves the digest** (`coveredOf`): `plan:cars`; each planned car's
`plan:<car>:depends`, `plan:<car>:touches` and `effective:<car>:<setting>`
rows (a car's own line or the value it inherits); `plan:developer_model` and
`plan:conductor_model`; `lanes`. So a car added to the plan table, a polish
car appended by `train-polish` among them, a changed touches cell, a changed
setting line or default, a model line or the `Lanes:` number is a change the
owner sees, and asks for a new go. The title, the status column, the State and
Baseline lines, other sub-issues (a manual tail) and the What's new section
move nothing. A train running when #1592 arrived has no grant: it is read as
before until it is given a fresh go.

**The go names its owner** (#1979). Where `RT_OWNERS` lists the GitHub logins
whose go a train accepts, the author of the approving edit must be one of
them, in any case: the station records any other author's go as
`unestablished … by <login>: ticked by @<login>, not one of RT_OWNERS (…)`,
and an edit whose editor GitHub does not name as `by unknown`, refused too.
Both checks read the author from the grant (`refusedAuthor` in
`train/plan-digest.mjs`), so a grant an older station recorded is judged the
same way, and each holds with the login named and asks a listed owner for a
fresh go. With `RT_OWNERS` set, no grant read is no pass: the signal with the
journal off, and the queue with the journal off or no go recorded (a go given
before #1592), hold and say why. Where `RT_OWNERS` is unset a go passes
whoever ticked it, as before, for one release (#923), and each tick that
checks a go, like the queue's check, says once that the setting is missing.
With an account of the factory's own (a GitHub App) it is required: no go passes
while it names nobody, and an App is never an owner
([Whose word counts](code-host/go.md#whose-word-counts), #2963).
The deployment step of the wizard proposes the login `gh` is signed in with.

**The owner's word in chat** (#2302). A session that ticks the boxes on the
owner's direct instruction in its own conversation does it with
`train/go-record.mjs --train <T> --owner <login> --words "<their words>"
[--authority]`: one edit ticks every go box (Authority only with
`--authority`, where the words hand over the merges; a go already complete
has one box unticked in an edit before, so this edit approves the plan anew)
and writes
`Go given in chat by <owner> at <time>: "<words>"` under the section's
heading, and a comment says the same on the train. The station reads that line
in the approving revision: the grant names the owner (checked against
`RT_OWNERS` like any author) and `go_chat:<edit>` records the owner, the time,
the edit's author as the recorder, the plan digest and the words, written once
with the grant. Authority reads it the same way (`authority_chat:<edit>`),
only from a line that says `Authority included`; any other line leaves
Authority to its edit's author. A line from more than two hours before its
edit, or ten minutes after, is stale and gives no go: the edit's author decides,
as before. A tick by an owner with no line is read as ever.
The line counts only in the edit that wrote it (#2361): the revision just
before the approving one must be read and lack that same line (an older line
replaced counts as written). A later re-tick under a line an earlier edit left,
or a renewal that rewrites the grant's own revision (whose earlier body no
revision shows), names its own editor, and is refused when that login is not in
`RT_OWNERS`. With an account of the factory's own, the recorder has to be that
account or an owner (#2963).

### A go just given is read into the journal first (#1855)

The journal reads GitHub again only on a tick, so a go ticked between two
ticks was judged on the old rows, and on a fresh install it was lost: no tick
had saved the configuration's run (`go-config.json`), so the first tick after
the go started that run after it and recorded the grant `unestablished` for
good (the proof train of the v0.7.43 Linux acceptance, #1096).

- **`signal.mjs --set-state <train> ready`** runs the queue's refresh
  (`freshGo` in `train/plan-digest.mjs`: the station's
  `ingest.mjs --refresh --train <train>` under the tick lock, waited for 60
  seconds, past which the running tick reads the go itself) after the move
  and before the snapshot is rewritten, and says the go's verdict on stderr
  (`== #<train>'s go, read from GitHub into the journal first: …`). No other
  move refreshes: the dispatcher's own `--set-state running` holds the lock.
- **`dispatch.sh --kick <train>`** does the same for a draft or ready train,
  before its tick ([the conductor kicks the next tick](#the-conductor-kicks-the-next-tick-1013)).
- **The setup wizard's proof step runs the schedule's tick, waited for**
  (`dispatch.sh --kick --wait`), right after it files the proof train and on
  each reading of a go not given yet, before it asks for the go: the tick
  takes `origin/main`, the wizard's own facts with it, and saves the
  configuration's run, so the go given after it binds to the configuration as
  it stands. A tick that could not run, or whose ingestion saved no run while
  it was waited for, is a ⚠️ with the next one's time, never a ✅.
  Once the train is ready, the step says the go the journal holds.

The refresh still never writes the configuration's run, nor dates it back:
only a tick does.

### The tripwire: a risky change waits for the owner (#1980)

The reviewers judge a car's code; some changes are the owner's to see
whatever they say (Discussion #1962, item 1). The last of the release queue's
start holds into a train branch (`train/queue-holds.mjs`: the reviews, the
Done-when IDs, the locked test, then this one), `checkTripwire` in
`train/tripwire.mjs`, reads the car's diff against its merge base and holds
the car for the owner when it:

- changes a CI workflow, a file in one of the folders the CI port names
  (`workflowFolders`, `.github/workflows/` on GitHub, #2911); a list of them that
  cannot be read holds the car;
- changes a migration, a file under the product's migrations folder
  (`RT_MIGRATIONS_DIR`);
- changes the merge and review policy: `instructions/release.md`,
  `instructions/reviews.md`, `lib/reviewers.mjs`, the queue and its checks
  (`train/release-queue.mjs`, `train/release-lock.mjs`, `train/queue-*.mjs`, `train/locked-reports.mjs`,
  `lib/car-issue.mjs`, `lib/paths-of-tests.mjs`), the tripwire itself
  (`train/tripwire.mjs`, `train/tripwire-scope.mjs`), the
  ports' part in both (#2911): the choice of a host and its assembly
  (`lib/code-host/hosts.mjs`, `lib/code-host/*/adapter.mjs`,
  `lib/code-host/*/ports.mjs`), where a CI's workflows are and what one risks
  (`lib/code-host/*/ci*.mjs`, `lib/code-host/*/workflows.mjs`, `lib/code-host/port.mjs`) and which call the queue
  may repeat (`lib/code-host/*/gh/calls.mjs`), the tripwire's matcher
  (`lib/glob.mjs`) and the comparison that clears a cosmetic change
  (`ci/static/comment-only.mjs`, `lib/strip-types.mjs`), the go's grant (`train/plan-digest.mjs`,
  `train/signal.mjs`, `train/ingest.mjs`) and Authority
  (`train/authority.mjs`), each under the system's folder
  (`rational-trains/` in a product's copy, the root here); and the product's
  file, `rational-trains.product.conf`, at the product's root in either
  layout: the queue reads `RT_TRIPWIRE_PATHS`, `RT_MIGRATIONS_DIR` and
  `RT_OWNERS` from the car's own copy of it (#2060);
- changes `rational-trains.pin` at the product's root, which replaces the whole policy at once: under `RT_AUTOPILOT=full` both releases' `settings.defaults.conf` are compared, and a side that cannot be read holds ([a pinned product](rational-trains-boundary.md), #2761);
- changes the owner's [check decisions](../glossary.md#check-decision), the
  file `RT_CHECK_DECISIONS` names in the product file at the car's base, so a
  car that points the key elsewhere still trips on the key (#2602);
- changes one of the product's own paths, the globs `RT_TRIPWIRE_PATHS` names
  from the product's root, matched as the publish matches its exclusions
  (`lib/glob.mjs`): `*` and `**` reach dot names too, so `infra/**` holds
  `infra/.env`, `**/.env` holds `.deploy/.env`, and a dot the glob writes
  stays one (#2060);
- adds a skip marker to a test (`.skip(`, `.skipIf(`, `.todo(`, `.fixme(`,
  a chained one such as `.skip.each(`, `xit(`, `xdescribe(`, `xtest(`,
  `skip:`, node:test's `todo:`, pytest's `mark.skip`) on a line it adds to a test file, read in the
  file's code at its head: a marker in a string or a comment is a fixture's,
  and one the base already had is not the car's.

A car none of these touch passes with one line, `== tripwire: nothing in the
diff trips it`, and reads and writes no row.

**What does not trip it** (#2167), each held to a check that keeps the trip
where it cannot tell:

- a changed test line each of whose skip markers, with its condition, the
  same hunk removes as written (`skip: <condition>`, `.skipIf(<condition>)`;
  a skip call such as `.skip(…)` with all its arguments, a condition or a
  title), one removed marker excusing one added: its title or body changed,
  not its skip; a changed condition is a new skip, and so is a second marker
  beside an unchanged one (`{ skip: !db }` → `{ skip: !db, todo: true }`,
  #2360);
- a policy file in JavaScript whose change is comments alone, read by the
  comment-only check's `compareFile` (`ci/static/comment-only.mjs`): its
  tokens, its directives (`@ts-nocheck`, an ESLint suppression, …) and its
  parsed program unchanged; or comments and the words of the messages its
  Errors carry alone (`messageOnly`), every other node and directive
  unchanged. espree comes from the product's app or the repository's root, as
  the check finds it; where none is installed the file trips;
- a workflow whose change is whole-line comments outside a block scalar alone:
  a line of a `run: |` script is the script's, and so is a line while a
  quote stands open (a stray quote keeps the comments after it), and trips.

The paths a car's plan predicts are the same classifier's
(`train/tripwire-scope.mjs`), read on its planned touches: a touch that is
such a path, or a folder or glob holding one (`infra/**` holds a file the car
has yet to write), and a skip in a test touch where the car's issue says its
tests will skip. A car whose issue says it changes `RT_GATES`, `RT_OWNERS`,
`RT_AUTOPILOT`, `RT_AUTOPILOT_DECIDED`, `RT_TRIPWIRE_PATHS` or `RT_CHECK_DECISIONS` (#2373) is predicted to change the
product file even where its touches name neither settings file: the lint
proposes its `**Tripwire:** expected` line and says to add the file to its
touches, and under `full` it names the car as a security change that waits
for the owner unless the go expected it.

**The mode, `full` by default** (#2193, #2373). `RT_AUTOPILOT=full`, the
system's default since #2373, journals a trip with no security change as
done and holds only a security change: a gate dropped from `RT_GATES`,
`RT_OWNERS`, `RT_AUTOPILOT`, `RT_AUTOPILOT_DECIDED`, `RT_TRIPWIRE_PATHS` or
`RT_CHECK_DECISIONS` changed, the file that last one names at the car's base
changed (#2602), a workflow that widens its permissions or loses a trigger, a job, a step or a
check by the CI port's `policy`, or one that policy cannot judge ([the CI](code-host/ci.md#the-cis-own-files-2909),
#2911). `soft` is for a team that wants every trip held unless the go expected
it: `RT_AUTOPILOT=soft` in `rational-trains.product.conf` keeps it, and no update
writes or removes that line. The queue reads the mode at the car's base, the
product file's line over the system's defaults (this copy's where the base
has none), so no car changes its own; a base, a file or this copy's defaults
it cannot read, and a settings file it cannot parse, read `soft`, never this
copy's `full`. The lane brief names the same value, read at the train branch
(`origin/train/<version>`), and where that branch cannot be read it says the
value is this checkout's.

**The owner's choice of the mode is recorded beside it** (#2599), in the
product's file: `RT_AUTOPILOT_DECIDED=<soft|full> <day>`. Setup's question
writes it with `RT_AUTOPILOT`
([the product step](setup-wizard.md#the-product-step)), or the owner does by
hand; a car that adds or changes it is a security change, so an agent never
records the consent for them. It counts only while it names the mode in
effect. One line (`train/autopilot.mjs`) says the mode, its level, file and
line, the factory's default, the recorded choice and what the mode does with
a fix car added after the go:
- setup's product step ends with it, ✅ or ⚠️;
- the deployment check has it as an item of its own, ⚠️ and never ❌ without a
  recorded choice, since the mode still runs;
- a finished update's summary says it under "What it did", or, without a
  recorded choice, under "What is left for you";
- the make-up lint says it in **The train**, ℹ️ or ⚠️, a question and never a
  hold, and `train-groom` puts it in the go question.

Without a recorded choice each of them names the command that asks the owner,
`node rational-trains/train/setup/wizard.mjs --only product`.

**The hold is a manual step** in the [journal](../glossary.md#journal)'s
`manual_steps` (`<train>:m<k>`, kind `decision`, source `tripwire`), one of
the train's steps that `manual-step.mjs --list` and its close-out show, titled
`Tripwire <key>: PR #<pr> of #<car> waits for the owner's decision on …`; its
key is the car and the content at its head of each file that tripped it. The
queue's stop names each reason with its paths and the command that clears
it, `node rational-trains/train/manual-step.mjs --train <T> --done <step>`,
the owner's alone, never a conductor's or a lane's, or the owner's word in a
session's own chat (#2302), `--done <step> --key <trip key> --by <owner>
--said "<their words>"`: `manualStep()` checks the step is a tripwire hold of
that key and still open and the login one `RT_OWNERS` lists, writes the done
row with `cleared in chat by <owner> at <time>: "<words>"` as its reason, and
then comments it on the train; a refusal or a failed write leaves the step
open. The next run finds the
step: done, the car passes (`cleared by its step …`); open, it stays held and
no second step opens; dropped, it stays held. A commit that changes a file it
tripped on makes another key and another step, so a clearing covers what the
owner saw and nothing written after it.

**The owner's word ahead of time** is a head line on the car's issue,
`**Tripwire:** expected`, read as the car's other marks are
(`train/settings.mjs`, the row `effective:<car>:tripwire`), so the go's digest
covers it. It counts only where the go in force carried it: its grant names an
owner (`RT_OWNERS`, as the go's own check reads it) and its plan
(`go_plan:<edit>`) holds the line. Such a car passes, and the pass is
journalled as a done step, `passed on #<car>'s **Tripwire:** expected line,
in the go of <time> by <login>`. A line written after the go is not in its
plan: the car is held, and the line counts from a fresh go, which the moved
digest asks for anyway. Any other value stops the car at the gate, as any
refused line does.

**The line approves the trips its plan predicted, and no other** (#2167). A
car carrying the line has its predicted trips recorded beside it,
`effective:<car>:tripwire_scope` (`kind:touch`, space-separated, `nothing`
where it predicts no trip), by the station's ingestion, live and in the go's
snapshot, so `planNow()` and the go's digest cover them. The queue lets
through only the trips that scope holds; a workflow, a skip or a policy path
it does not hold opens the step for the owner, the line notwithstanding. A
go whose snapshot has no scope beside the line approves no trip (#2360): a
go recorded before the scopes (0.8.3's grants) and one whose empty scopes
were left out (0.8.4's writer before #2360) read alike, and their records
are never rewritten. Once the station writes the scopes, such a go's check
reads them as a move of its plan, so soft mode asks a fresh go, which records
the scopes and approves them.

The lint (`plan-lint.mjs`, the section **Tripwire**) lists each open car's
predicted trips before the go: ✅ where the car carries the line, ⚠️ with the
proposed line and its reason where it does not, which train-groom puts in the
go question.

**A break-in car's trip, and a car the go does not cover** (#2304). A car
whose title opens `Break-in` always changes `rational-trains.product.conf`
(its checks, `RT_INSTALL_INPUTS`, `RT_STATIC_BASELINES`), so the lint
predicts that trip even where its touches leave the file out, and its ⚠️ says
to add it there: the scope the go approves is read from the touches. Once a
go is recorded, the lint reads it from the journal with the queue's own
verdict (`expectedOf`, the mode and `RT_OWNERS` as the queue reads them):
a car whose predicted trips that go does not approve, added after it (a
close-out fix car changing the same file among them) or its line written
since, takes nothing from another car's line. Under `RT_AUTOPILOT=soft` its
⚠️ asks the owner for an approval of that car and its predicted trips alone,
a fresh go (`go-record.mjs` for a word in chat, with its provenance) or the
owner's clearing of its step (`manual-step.mjs --done … --key --by --said`);
under `full` it is an ℹ️, since the queue passes a trip with no security
change. A go the journal could not give is said once, never read as one that
approved nothing.

**A pass the queue journalled is judged again** (#2167). A done step of the
key whose reason is the queue's own (`RT_AUTOPILOT=full: …`, `passed on
#<car>'s **Tripwire:** expected line …`) is not a clearing: the next run
judges the trip in the mode, against the go and the base of now, so a routine
`full` pass never clears a trip that a moved base makes a security change.
Where it fails now, a new step opens, naming the earlier pass. A step the
owner marked done stands, as before.

**A held car frees its lane at once**: the hold's error is marked
`tripwire`, and the queue's lanes release the car's lease as the run stops
([train-lanes.md](train-lanes.md) §2).

**Who the owner is:** where `RT_OWNERS` is set, the stop names its logins;
unset, it says that whoever clears the step stands for the owner, as a go
then passes whoever ticked it (#1979). With the journal off
(`RT_QUALITY_OFF=1`) no step can be read or written, so the car is held and
the owner merges it by hand; a journal or a go that cannot be read holds it
until the queue runs again.

It runs into a train branch only: a train's release into `main` carries cars
that each passed it. The queue runs the car's own copy, so the list that
judges a car is the one in its diff: it names the tripwire and the queue, and
a car that takes them off it shows that change to its reviewers.

### Hold-merges mode: Authority is its own grant (#1981)

The go's Authority box once counted as one more go box: an owner who kept
the merges left it unticked, and the train never started. **The other go
boxes start the train; Authority decides its merges.** `train/authority.mjs`
holds the one predicate the signal's G, the approving revision's walk and the
grant's ingestion share (`goComplete`: every box but Authority ticked), so a
train whose only unticked box is Authority is admitted, its go granted, its
digest unchanged.

**Authority is recorded apart**, as the go is (`train_inputs`):

- **`authority_edit`**: the edit that ticked the box in force, `none` while it
  is unticked, `unread` when the edits could not be read, `no history` as the
  go's; read in draft, ready and running, from the train body's edits as the
  go's (`authorityEdit` in `signal.mjs`, the same walk with Authority's own
  predicate).
- **`authority_grant:<edit>`**: `at <the edit's time> by <its author>`,
  written once by the tick that first reads the edit, never again
  (`immutable`), the state file keeping the edit as it keeps the go's.

`authorityOf` judges the rows: given, with its author one of `RT_OWNERS`
(`refusedAuthor`, #1979); **with `RT_OWNERS` unset, whoever ticked it
passes**, and the queue's line says so, but where the factory has an account of
its own nobody does (#2963). A station older than #1981 records no
`authority_edit`: there the box's own row (`go:Authority`) decides, as the go
it was part of did.

**What the train does in each mode:**

- **Authority ticked**: as before. The queue merges each car into the train
  branch, and the release into `main`.
- **Authority unticked**: the train starts and its lanes develop, review and
  test as ever. The release queue (`train/queue-authority.mjs`) takes each car,
  and the release, through every start hold, the merge of the target, the
  regeneration, the tests on the merged tree, the views and the CRAP check,
  then asks Authority last, on the rows one ingestion of the train from
  GitHub leaves (the station's refresh), so a box ticked or unticked since
  the station's last tick counts either way. Not given, it **parks** the car: it pushes the exact tested candidate to
  the PR (the CI path's published candidate, kept through the cleanup),
  journals one `manual_steps` row per PR (`<train>:m<k>`, kind `decision`,
  source `authority`, titled `Merge PR #<pr> of #<car>: waits for the owner's
  merge`, or `Merge PR #<pr>, the release of #<train>: …`, its `why`
  `candidate <sha> tested on <target> at <sha>`), releases the car's lane
  lease, gives the lock back and exits 3, "held", with
  "**Held for the owner's merge (#1981):** …" on the train issue and no
  "Released" comment. A second park of the same candidate on the same target
  writes nothing; a new candidate or target rewrites the same step. The car
  keeps Ready for Deployment, so a car that depends on it, or shares its
  files, waits for it as before; an independent car takes the freed lane.
  Every heartbeat releases a lease a parked car still holds and never renews
  it (`parkedCars`, from the open steps; a lane taken for it after it parked
  is renewed).
- **Ticked later**: the conductor runs the queue again for each parked car,
  in order. The queue reads Authority and the go's digest again (`checkGo`,
  the station's refresh), and compares the PR's head and the target with the
  step's: both unchanged, the tests are not run again; either moved, the
  queue merges the target in again and runs every check from the start. It
  then merges, and marks the step done once the merge is confirmed: a merge
  that fails leaves the step open, so the next run reads the go again.

**The wait** is the snapshot's `merge` (`mergeWaitsOf` in
`train/status/go-wait.mjs`): one per open step of a running train, "PR #<pr>
of #<car> waits for the owner's merge", its `step_id` and `action`. It goes
as soon as the station records a valid Authority grant, or the PR merged (the
car's `diff:<pr>` row or its `MERGED` row; the release once `main` carries
its version), with no queue run. A merge by hand leaves the step open until
the owner marks it done (`manual-step.mjs --done <step>`), and a finished
train's tail shows it until then. With the journal off (`RT_QUALITY_OFF=1`)
the box on the train issue alone decides, no step is written, and a held car
is the owner's to merge by hand.

### The train's smoke: One Source end to end (#1601)

`ci/test/one-source-smoke-1601.test.mjs` is train #1595's smoke: one file that
walks the go, the [gate](/docs/glossary.md#gate), the review
[rounds](/docs/glossary.md#round), the [findings](/docs/glossary.md#finding)
and the release queue together, on a temporary
[journal](/docs/glossary.md#journal) (SQLite, opened at the schema before the
train) with stand-in host, [lease](/docs/glossary.md#lease) and BigQuery
clients (`ci/test/fixtures/one-source-smoke.mjs`), never the deployment's. In
order:

1. The owner's last tick recorded as a grant over the plan's full inputs, and
   the signal reading it (#1592, #1596).
2. The gate: a car whose dependency is not Done waits, then goes; of two
   requests for the train's last lane exactly one is admitted, on both lease
   stores (#1581).
3. Before the activation: round 1's findings written without `finding_key`,
   its rounds read from the file, and the activation refused until the table,
   the view and the import are there (#1584, #1593, #1597).
4. After it, with no rounds file: the car report continues from the journal's
   rows; one defect two reviewers saw is one finding; a P1 seen again is not
   new, one seen first in round 2 is; a verdict the car's developer gave
   counts for nothing (#1594, #1598, #1574).
5. The car's PR refused into the train branch while a blocker remains, and
   while the rounds table is missing, never read from the file; admitted once
   its fixes are verified at the head (#1575).
6. The train's release into `main` admitted on the unmoved plan, refused after
   a plan edit and after an untick, admitted again on a fresh go (#1592). It is
   then walked against the previous release's station (#2336): the queue's own
   refresh runs that release's real `train/ingest.mjs` in a temporary home, and
   a station that refuses `--refresh` holds the release, its version named.
   `ci/cloud-test.sh` packs that release, the newest at or below `VERSION`, as
   `ci/previous-release.tgz`; a checkout archives its tag, and with neither the
   step skips and says why.
7. An older SQLite journal upgraded when opened, its rows kept.

Each assertion names the car whose check it holds: removing one car's check
fails the smoke. Live BigQuery waits for the train's manual provisioning, and
another host than GitHub for the adapters (#1582).

### Which manual tails hold the next train (#1037)

The owner, 2026-10-15: *"накопившиеся миграции — это плохо... такого быть не
должно"*, and *"за мной только ручные вещи — доступы, права, сервис-аккаунты и
миграции. тут конвейер может остановиться, ибо схему БД надо поддерживать
актуальной везде"*. The manual tail is the one legitimate stop of the
conveyor (Polish never holds a train, the first product's page `release-process.md`,
point 7); this is which tails stop it.

- **A tail that is a migration, or a change of accesses, roles or service
  accounts, carries `**Blocks:** next train`**, on its own line, and is filed
  as a sub-issue of the train it came from. Whoever files it puts the line
  in: both train templates say so where the tail is written (the
  `**Manual:**` line, the close-out's steps 3 and 7).
- **A production verification is never a manual tail** and never carries the
  marker (the owner: *"тест-сессия проверь на проде — не может быть ручным
  хвостом"*). It runs while the next train moves.
- **Everything else does not hold the line:** a deferred decision, polish, a
  P3. Filed as a tail, it carries no marker.
- **A migration holds the line by itself, marked or not.** It is the one tail
  the tools can see without anyone writing it down: a file in
  `supabase/migrations/` with no ledger row. So condition 5 also reads
  `rational-trains/quality/migration-ledger.mjs --json` (the same check
  `prod-verify.mjs` prints at every car's end, #587), once a tick, from the
  dispatcher's checkout of `origin/main`. Any file without a row on either
  environment is red, and the reason says which tail is missing its marker
  or, when it is marked, that the file still waits. **Closing the tail does
  not let the line go while the file waits:** before #1037 it did, and that
  is how #499's two files sat for a day and the four of 2026-09-21 until the
  24th. The way past it is to apply the file by hand (CLAUDE.md, dev first)
  and record it (`supabase migration repair --status applied <version>`); a
  file that will never be applied is removed from the repo, not left waiting.
- **A ledger it cannot read is red**, never clean (no token, an environment
  that does not answer, a timeout): an unapplied migration cannot be ruled
  out, and the next tick reads it again. **A train with no previous one reads
  it too** (#2087): there is no tail to read, but the ledger holds the line. The test lanes run with
  `RT_LEDGER_OFF=1` (`rational-trains/lib/test-names.mjs`), so no test reaches
  Supabase; condition 5 then says the ledger was not read.
- **The marker stays a line in the tail's body, on purpose.** Condition 5
  already read it; #1037 extended that reader rather than adding one, and the
  migration half reads a fact (the ledger), not text (the standing direction
  of 2026-10-15: process state moves to the journal and the board). The
  journal's `manual_steps.blocks` (`manual-step.mjs --add … --blocks
  next-train`) is a record and holds nothing, because the signal never reads
  the journal to decide (#940); the command says so when it is given.
- **Deliberately not changed:** the retrospective condition (#707: "no
  `arrived` without the retrospective"), and closing the train issue as the
  manual green light for condition 2 (#727). The owner considered reducing it all
  to "issue Open = red, Closed = green" and chose not to (*"тут просто совет,
  я бы ничего не менял, сейчас все работает"*); doing it would drop #707's
  condition and needs his explicit word.
- **An Ambulance runs past it**, as past every condition but 1 and 6: it is
  the train that clears red.

## 3. The gate's weekly window

`rational-trains/train/gate.sh` (#613) reads the account's usage endpoint for the
5-hour window. The same answer carries the **weekly** one,
`seven_day: {utilization, resets_at}`, and the gate now checks it too, for
every car as for a train's start:

- **at least `GATE_WEEKLY_RESERVE_PCT` left, 10% by default.** Under it, or
  unreadable: `GATE: WAIT (<10% of the weekly window left, resets <time>)`,
  exit 2. The weekly window resets in days, not hours: a train waits for it.
  Lanes do not raise it (the 5-hour reserve already grows with them).
- `GATE_WEEKLY_RESERVE_PCT=0` turns the weekly check off, for the day the
  endpoint stops reporting it.
- The gate prints one more line, `weekly window left: 34% (resets …)`, under
  its 5-hour line, which stays as it was. `GATE_WEEKLY_LEFT_PCT` stands in for
  the figure in tests, beside `GATE_LEFT_PCT`.
- **`gate.sh --check`** is the read-only gate: the two windows, the same lines
  and exit codes, and nothing else. It needs no train or car, never moves the
  board, and never kills a browser: the signal runs from a timer, under other
  sessions' Chromium. Nor does it apply the gate's **load ceiling** (#964, a 1-
  or 5-minute load above three quarters of the cores is a WAIT before a car):
  a started conductor meets it at its first car's gate
  ([Train lanes §3](train-lanes.md#one-machine-several-lanes-964)).

`docs/designs/train-lanes.md` §3 points here for it (#706).

### One reading, shared, and how to poll it (#839)

**The usage service rate-limits its readers.** On 2026-10-12 a direct call
answered HTTP 429 (`Retry-After: 0`) a minute after the gate had read it fine,
and every failed read was `GATE: WAIT (usage unreadable)`, whatever the real
figures were: the conductor of #827 paused before its third car, the signal for
#836 read red, and #836's conductor waited at the gate for minutes. The
dispatcher (once a tick, and its signal once more), every conductor, the owner's
`train-watch` (once a minute) and any session that runs the gate by hand each
asked on their own. So the gate now reads the windows through
`rational-trains/train/usage.mjs` (Node, like every other train tool; it was Python
inside `gate.sh`, and the cloud test image has no `python3`), which:

- **asks again on an HTTP error** (a 429 or any other status): after the
  service's `Retry-After` when it gives one, in seconds or as an HTTP date
  (a date gone by is 0; 5 s at most), else 2 s, at most
  **two retries**, so it still ends within seconds. Three failures are the
  `WAIT (usage unreadable)` of before, with the reason on the 5-hour line
  (`resets HTTPError 429, 3 tries`). A network error is not retried: each try
  can take its 20-second timeout.
- **shares one reading.** Every good read is kept in
  **`~/.rational-trains/usage-cache.json`**, beside the other train state files: the two
  figures, their reset times and when it was read (`read_at`), written to a
  temp file and renamed, so a reader never sees half a file. **A gate run within
  60 seconds of it uses it instead of asking**, and its 5-hour line says so:
  `5h window left: 45% (resets …; read 40 s ago)` (`read N s ago`). That cuts
  every caller's requests at once; `train-watch` ran the gate until #1279 (it reads the snapshot's `status.machine` since), so it shared
  the reading for free. **One reading per Claude account** since #1777: the
  home's `~/.claude` keeps the file's top level, where a gate from before
  #1777 reads it, and every other account its entry under `accounts`, keyed
  by its folder (never its name: two deployments may give one name two
  folders). Which account a run reads, and which one a conductor starts
  on, is section 7's "The Claude account a conductor starts on" (#1778).
  Under `RT_STATE_STORE=sqlite` (#220) the same reading is also the row
  `usage-cache` of `~/.rational-trains/state.db`, each merge one transaction,
  and a read takes the newer of the two (#365)
  ([The machine's state](machine-state.md)).
- **lets a stale reading stand in, with room** (decision 1, the owner's, 2026-10-12:
  "we cannot afford to stop the night runs over errors reading the gate").
  When the retries fail and the last reading is **at most 10 minutes old**, it
  is used **only if it had at least 10 points above the reserve in both
  windows** (the 5-hour reserve with its lanes; the weekly reserve, unless
  that is 0, or the train's issue says `**Weekly window:** ignored`: before a
  car the gate reads that line first, and passes the fallback a weekly reserve
  of 0). The line says `from the cache, N min old: the endpoint said
  HTTPError 429, 3 tries`. Otherwise `WAIT (usage unreadable: HTTPError 429, 3 tries)` (#1737). A
  429 is rate limiting, not a sign that the window is nearly gone.
- **keeps its exit status:** 2 on every WAIT, 0 on GO, `--check` included, and
  the last line is still `GATE: GO` or `GATE: WAIT (…)` (`runGate` reads it).
  The signal's `runGate` goes by that line alone, within 150 s: a `GATE: GO`
  printed and then cut off by the timeout (the gate writes its `gate_runs` row
  after the line) is a GO, never a WAIT (#1062).
- **in tests**, `GATE_USAGE_CACHE` points the shared reading at a temp file and
  `GATE_USAGE_URL` the read at a local stand-in (only an `http://127.0.0.1` or
  `http://localhost` address is taken, so the token never goes anywhere else).
  Under `GATE_LEFT_PCT` the cache is neither read nor written.
- **records every read that asked** (#1041): one `usage_reads` row in the
  journal per run that asked the endpoint, with both windows' figures and reset
  times, where they came from in the end (`live`, `shared`, `stale`,
  `unreadable`) and how old, the tries and the last failure, and the caller
  (`GATE_USAGE_SOURCE`, `_TRAIN`, `_CAR`, `_LANE`, which `gate.sh` passes;
  `hand` for `usage.mjs` run on its own). **A run that used the minute's shared
  reading writes nothing**: a row per read, not per caller, so the record never
  undoes the sharing. The row is made of named fields only (the credentials
  file is out of its reach), and a **detached child** (`usage.mjs --record`)
  writes it after the lines are printed: the gate never waits for BigQuery,
  and a failed write changes nothing. `RT_QUALITY_OFF=1` writes nothing;
  under a local stand-in nothing is sent, and `GATE_USAGE_ROWS_FILE` (tests)
  takes the row as a JSON line instead
  ([Quality metrics](quality-metrics.md#the-usage-windows-usage_reads-1041)).
- **says what its figure is** (#1848): a window's line is `99% left, resets
  <when>`, never a bare `99 <when>`, which a session read as 99% used. `gate.sh`
  reads the figure and the time back from it and keeps `<N> <when>` for its own
  lines and its `gate_runs` row; `none on this plan` and `? <why>` are as
  before.

**How to poll it.** To wait for GO, run the gate and **read its line `GATE: GO`**.
Never the exit status of a pipe: `gate.sh --check | tail -1` exits 0 at a WAIT,
as any pipe without `pipefail` does. That is what #836's conductor read as
"`--check` returns 0 even at WAIT": it does not. After a WAIT on an unreadable
window, **wait at least 5 minutes** before the next read; the WAIT says so in a
line of its own, worded so that no `grep 'GATE: GO'` can match it.

**How to wait for anything else.** Use `node rational-trains/train/wait-for.mjs`
on one thing: a PID (`--pid <n>`), a file (`--file <path>`), the line a script
prints (`--line <text> --in <log>`), or a PR check (`--pr <n> --check <name>`),
always with `--timeout <duration>` (for example, `--timeout 10m`). Never
hand-write a wait loop. **Never `pgrep -f` or `pkill -f` with a
pattern that is in the same command:** it matches every full command line, the
loop's own `bash -c` included, so the loop finds itself (#836's close-out sat 27
minutes waiting on its own sweep pattern), and
`pkill -f` kills its own shell. If a pattern is the only way, a character class
does not match its own command line: `pgrep -f '[c]i/cloud-sweep.sh'`. The
templates' gate section and [Train lanes §7](train-lanes.md#7-heartbeat-and-watchdog)
say the same, and the dispatcher says when a conductor idles on such a loop
(section 7, "A conductor idle on a wait loop").

### A window the plan does not have (#2197)

**An absent window is not applicable, never 0% left.** On 2026-11-01 the
account moved to a plan with no 5-hour window, and the endpoint answered
`five_hour: null` beside `seven_day: {utilization: <utilization>, …}`. `usage.mjs`
read the missing utilization as 100% used, so the gate printed `5h window
left: 0% (resets ?)` and said `WAIT (<10% of the 5-hour window left)` for
ever, whatever the weekly window said; cart #2196 started only under a
`GATE_RESERVE_PCT=0` override in that machine's `rational-trains.env`, which
silences a real 5-hour reserve too. Now:

- **`usage.mjs`**: a window whose key is missing or `null` is
  `none on this plan` on its line (`{ left: null, none: true }` in
  `~/.rational-trains/usage-cache.json`), for either window. It is a reading like any
  other: kept and shared for the minute, and the 10-minute stale fallback
  counts it as room. A window that is there keeps its figure, a spent one
  `0`, and a 5-hour window there with no `utilization` still reads as 100%
used (a weekly one, as unreadable). An
  answer with **neither** window an object is no reading:
  `usage unreadable: HTTP 200 with no reading (no window)`, never two windows
  that hold nothing.
- **`gate.sh`**: the 5-hour line reads `5h window: none on this plan` (with
  `read N s ago` or the stale note in brackets), the weekly one
  `weekly window: none on this plan`, and a window that is none holds no car;
  the other window decides alone. A window that exists and is under its
  reserve is a WAIT as before.
- **`usage.mjs --best`**: a window an account's plan lacks holds it back from
  nothing, and an account with no weekly window has the most room.
- **The journal**: `usage_reads` and `gate_runs` write the absent window's
  `*_left_pct` and `*_resets_at` as NULL, never 0, with `usage_from` saying
  where the reading came from (`live`, `shared`, `stale`), which is how it
  differs from an unreadable one. The report's query 10 and the usage queries
  in [Quality metrics](quality-metrics.md#the-usage-windows-usage_reads-1041)
  already skip a NULL figure; `v_availability` reads the probes, not the
  windows.
- **`train-watch`** (from the snapshot since #1279) keeps a window the plan lacks as none,
  as it keeps one with a figure, and shows each window as its figure,
  `none on this plan`, or `not read` (a window the snapshot did not carry),
  never `reading the usage windows…` for ever.
- **The override is the cart's manual tail**: `GATE_RESERVE_PCT=0` comes out of
  `rational-trains.env` by hand once the release is on `main` and the
  dispatcher's checkout has it. Taken out earlier, the dispatcher's own
  signal, on the old code, would read 0% again. Until then an old gate on the
  same machine can still write its `0` into the shared reading, and a new
  gate within its minute reads that 0.

### One train may ignore it (#738)

The owner, 2026-10-10, for train #699 (the product's AI service): "ignore the weekly limit for this
train: a business decision"; the 5-hour window still holds, with its pause at
10% left.

**Why a line on the train issue, and not the variable.** Every gate on the
machine reads `~/.config/rt-train/dispatch.env` (the settings loader's local
level since #1441), so `GATE_WEEKLY_RESERVE_PCT=0` there would turn the weekly
check off for every train. The switch is the train's own head line (section 1):

```
**Weekly window:** ignored
```

- **Only the owner sets it**, in his go, for one train. The gate and the signal
  **read** it and never write it, and no session adds it to an issue.
- **Before a car**, `gate.sh --train <T> --car <N>` reads `<T>`'s issue, fresh
  at every run (`signal.mjs --weekly-window <T>`: one REST call, 20 seconds at
  most, no wait on a rate limit). With the line it prints the weekly figure as
  ever, then one line, and does not check the weekly window:

  ```
  weekly window left: 3% (resets 2026-10-14T07:00:00+00:00)
  weekly window: ignored for train #699 (its issue says so: the owner's business decision)
  GATE: GO
  ```

  The comment a conductor posts from the gate's output shows it.
- **The signal** already has the body of the train it evaluates. Condition 6
  runs `gate.sh --check` with `GATE_WEEKLY_RESERVE_PCT=0` **for that one
  call**, and its text says so ("the gate says GO (the 5-hour window; the
  weekly window is ignored for #699 …)"), in the signal comment too. `--check`
  itself reads no issue.
- **Only that train.** The gate reads only the issue of its `--train`. The
  signal asks the gate once per reading (with the weekly window, and without
  it), never once per run: an Ambulance evaluated past a red standard train
  gets its own answer, whichever of the two carries the line.
- **What keeps the reserve**, each time with one line that says why, and never
  with a WAIT or an error of its own:
  - no line (nothing is said: the output is as it was);
  - a line that says anything else: `ignore`, `not ignored`, an `ignored` in
    backticks or quotes. The signal names it in its warnings (`== …`) while the
    train has not arrived;
  - a line quoted as an example: in a comment, a blockquote, fenced code, or
    indented as code. This line is read more strictly than Kind, because it
    turns a check off;
  - an issue the gate could not read (GitHub down, a rate limit). **The switch
    only ever turns the check off on a line that was read.**
- **The 5-hour reserve is untouched**, lanes included: 10% + the share of each
  lane already running.
- **The line wins over an explicit `GATE_WEEKLY_RESERVE_PCT`.** Without the
  line the variable keeps its meaning.
- **It is read at every run.** Take the line out, and the next gate run and
  the next tick hold the reserve again.
- **It is read before the usage windows**, so the stale-reading fallback
  (#839, above) asks a train with the line for room in the 5-hour window only.
- **In tests** `GATE_TRAIN_BODY_DIR` stands in for GitHub, beside a usage
  stand-in (`GATE_LEFT_PCT`, or a local `GATE_USAGE_URL`) and only with one:
  train `T`'s body is `<dir>/T.md`, and a missing file is an issue that could
  not be read. Under `GATE_LEFT_PCT` alone no issue is read.

### The lane lease (#946)

Until #946 the gate had **no mutual exclusion**: nothing stopped two sessions
passing it in the same second and both starting a car on the same lane,
spending one usage window twice. Now, before a car, once every other check has
passed, the gate takes **the lane's lease** and only then prints `GATE: GO`:

```
rational-trains/train/gate.sh --train <T> --car <car> --lane <k> [--lanes-running <K>]
```

- **What it is.** One object per lane, `lanes/<k>.json` (a second deployment's
  `lanes/<deployment>/<k>.json`, [below](#two-deployments-one-bucket-1635)), in the Cloud Storage
  bucket `<project>-train-locks` (derived from the config at runtime, never
  written in the repository; created by the owner on 2026-10-13, no lifecycle rule,
  `claude-agent@` holds `roles/storage.objectUser` on it alone). It says the
  lane, the train and the car, the holder (the host and what took it), when
  it was taken and renewed, and **when it expires**. `--lane` is the lane the
  heartbeat names (`--lane <k>=<car>`); without it, lane `1`.
- **Why Cloud Storage and not the journal.** A warehouse has no uniqueness, no
  transaction and no compare-and-swap, so a lock kept there can be taken twice
  and the loser never learns it lost. Cloud Storage writes on a precondition:
  **create only if absent** (`ifGenerationMatch=0`) to take a lane, **replace
  or delete only the generation read** to renew, release or take over. A
  `412` is a lost race, never a win. The same two preconditions are S3's
  `If-None-Match: *` and `If-Match: <etag>`.
- **Exactly one GO.** Two gates for different cars on one lane at the same
  moment: one takes it, the other is `GATE: WAIT (lane <k> is held by car #N of
  train #T until <time> UTC (in M min); run the gate again once it is free, or
  start the car in another lane with --lane <k>)`, exit 2.
- **A car never waits for itself.** The gate run again for the car that holds
  the lane (a conductor resumed in a fresh session) renews the lease.
- **The train's lane cap, in the same step** (#1581). The gate passes the
  cap it read from the journal (`gate-plan.mjs`, [Train lanes](train-lanes.md#2-starting-a-car))
  as `lease.mjs take --cap <N|none>`, and the take becomes one admission per
  deployment and train, in Cloud Storage and in `leases.db` alike: it creates
  the train's admission object, `admission/<train>.json`
  (`admission/<deployment>/<train>.json` for a named deployment), if absent,
  counts the train's live leases on the other lanes, takes the lane only
  under the cap, and deletes the object at the generation it wrote. A second
  gate meanwhile retries for 3 seconds, then WAITs; a killed one's object runs
  out after 2 minutes, past the gate's 90-second bound on the step, and a lane
  taken after its object was lost is given back. Of two gates for the train's
  last free slot, one GOes and the other is `GATE: WAIT (lanes: train #T's cap
  of 2 lanes is full (…); run the gate again once one is free)`.
  - **A car's own live lease is reused** and counts no slot; an expired one,
    its own included, counts nothing and comes back only through admission.
  - **An expired lease left out of the count is deleted** at the generation
    read, a `lease_expired` row in the journal, so a heartbeat renewing it at
    that moment loses its conditional write and the cap holds through the race.
    The heartbeat's own admission writes that row too, with `source`
    `heartbeat` (#1823).
  - **The heartbeat renews a live lease as before**; an expired one only by
    the same admission, against the cap it reads from the journal: at the cap
    its line says `lane 1: car #N's lease expired, and train #T's cap of 2 is
    full: not taken again`, and the car goes on (the gate never stops a
    running lane). `lease.mjs renew` by hand never renews an expired lease.
- **Renewed by the heartbeat, released at the car's end.** Every heartbeat
  renews its train's leases for another 60 minutes (`GATE_LEASE_TTL_MIN` changes it,
  for the gate and the heartbeat alike) and releases the one whose
  car is Done; `preview-verify.mjs` (the car's end, run by the release queue)
  releases the car's own. With the board unreadable the beat renews only.
- **A killed conductor frees its lane by itself.** It stops beating, its lease
  runs out 60 minutes after its last beat, and the next gate for that lane
  **takes it over**, by a write conditional on the generation it read, so two
  reclaimers at the same moment cannot both win. No person is needed.
- **A store that cannot be reached is a WAIT**
  (`lane lease unreadable: run the gate again in 5 minutes or more`), as an
  unreadable usage window is: no car starts without its lease. `--check` (the
  signal) takes no lease.
- **The generation is a string**, carried from the read straight into the next
  precondition: a microsecond timestamp, about 1.79e15 today and past 2^53
  one day, never parsed into a number.

**Who holds which lane:**

```
node rational-trains/train/lease.mjs show
lease: lane 1: car #947 of train #940 until 2026-10-15 15:20 UTC (in 34 min), taken 2026-10-15 14:20 UTC by <host> (gate.sh) (generation 1792…)
```

**Breaking one by hand**, if it ever has to be (a lease nothing will free in
time; normally waiting out its TTL is the answer): read it with `show`, then
break exactly what was shown, so a lease renewed or taken over in between is
left alone:

```
node rational-trains/train/lease.mjs break --lane <k> --generation <the generation show printed>
```

`release --train <T> --car <N>` frees every lane a car holds (what the car's
end does), and `renew --lane <k> --train <T> --car <N>` extends one. A break is
written to the journal as the lease's `lease_released`, `detail` "broken by
hand".

#### Two deployments, one bucket (#1635)

A second deployment on the same machine and Google Cloud project (plan A′ on
#1079: `rational-delivery`, then `rational-trains` itself) shares the bucket
`<project>-train-locks`, and before #1635 would have taken its lanes under the
same names: its car in lane 1 would have made the first product's gate WAIT, and the first product's
car would have held the other's lane. So a deployment has a name:

- **`RT_DEPLOYMENT`**, a short slug (lowercase letters, digits and `-`, from a
  letter, at most 40: `rational-delivery`). It is a registered setting
  ([Rational Trains settings](rational-trains-settings.md)), shown by
  `node rational-trains/lib/config.mjs --show`; anything else is refused by its
  name, never read as the first deployment. **Only the environment or the
  deployment's own `rational-trains.env` may set it**: the loader refuses it in
  `~/.config/rt-train/dispatch.env` or `notify.env`, which every deployment
  on the machine reads, and where it would move the first product's leases too.
- **Unset is the first deployment, the first product's, and nothing changes for it**: its
  lanes are `lanes/<k>.json`, its lease bodies and ids are what they were, byte
  for byte (the standing rule, #1079).
- **Set, its lanes are its own**: `lanes/<deployment>/<k>.json`, the body says
  `"deployment"`, and the lease's id leads with it, so its journal rows never
  share a key with another deployment's for the same train, car and lane. A
  gate of deployment B GOes on lane 1 while the first product holds lane 1, and each WAITs
  only for its own holder.
- **One function builds a lease's name**, `objectName(lane, deployment)` in
  `lease.mjs`: the gate's take, the heartbeat's renewals and releases, the
  car's end and a break all go through it with the setting's deployment
  (`deploymentOf`), and touch only that deployment's lanes; the train and car
  numbers of another deployment are another repository's issues, so a
  the first product beat never renews or releases them even when the numbers match. A name
  the loader refuses makes the lease unreadable: the gate's WAIT, never the first product's
  lane in its place.
- **`show` lists every deployment's lanes**: a line that names no deployment is
  the first deployment's, as before; another's says it:

```
lease: lane 1: car #947 of train #940 until … (generation 1792…)
lease: lane 1 (deployment rational-delivery): car #34 of train #12 until … (generation 1792…)
```

  `break` takes the deployment from the setting: to break another deployment's
  lane by hand, run it with that deployment's `RT_DEPLOYMENT`.

### The gate's record (#946)

**Every run of the gate is one row of `gate_runs`**, GO, WAIT or STOP, before a
car and on `--check` alike (`source`: `gate`, `check`, `signal` for the
dispatcher's tick, and since #1041 `dispatcher` for its nudge check and `watch`
for `train-watch`): the train, the car and the lane; the verdict and its words;
the 1- and 5-minute load and the cores; both windows with their reset times;
where the reading came from (`live`, `shared` for the minute's reading,
`stale` for the fallback) and how old it was; the reserve and the lanes
running; how long the car has stood at the gate (`waited_s`, from its first
WAIT to this run, one small file per car in `~/.rational-trains/gate-waits/`); and the lease (taken,
renewed, taken over, held by whom until when, unreadable). A lease taken, taken
over or released is also a `train_events` row (`lease_taken`, `lease_expired`,
`lease_released`). `gate_runs_latest` has one row per run;
`journal-check.mjs` pairs every GO with its lease's release
([Quality metrics](quality-metrics.md#the-gates-record-gate_runs-946)).

**The journal records the gate's decision and never makes it** (#940). The row
is written after the `GATE:` line is printed, its failure is one warning on
stderr, and the verdict and the exit status never change. Nothing in the gate
reads BigQuery to decide: `ci-tester` can write rows and cannot query them, and
a BigQuery outage must never stop a train. A test runs the whole gate with the
warehouse failing every request: GO is still GO, WAIT still WAIT, and the only
requests made are inserts. The one read there is (#1196, below) is the push's
memory, made after the verdict is printed, only when a push could follow, and
never with no channel named: in the cloud and in that test there is none.
With no board (#212) the cars' Status the gate's settings read takes
(`settings.mjs`) is the journal's, then the board's place: an unreadable
journal there is an unreadable car, as an unreadable board is with one.

### The gate's pushes: a pause and a resume (#1196)

On 2026-10-17 the gate paused #1162 on the weekly window and the conductor sent
the pause push by hand; when the owner let it run (`**Weekly window:** ignored`) the
gate said GO and the train went on, and **no push said so**. So the gate sends
both itself, before a car (never `--check`), from `gate-row.mjs` after the
row:

- **The pause**, on a WAIT because a usage window is under its reserve (the
  two reasons `<R% of the 5-hour window left…` and `<W% of the weekly window
  left, resets …`), when the train's previous such verdict was not one already:
  `⏸️ #940 paused: weekly 8% < 10% reserve, resets 2026-10-20 07:00 UTC; car
  #947 waits, and the gate is run again every 10 minutes` (the 5-hour one names
  the lanes running).
- **The resume**, at the first GO after one: `▶️ #940 resumed: car 3/10 #947
  started (why)`, the car's place in the plan table as the gate's settings step
  reads it already (`settings.mjs --place-file`: `gate-row.mjs` reads no issue
  body, #947), the car alone when that step did not run; the why when the rows
  say it: `the weekly window reset` (its reset time
  moved), `Weekly window: ignored, the owner's business decision for this train`, or
  `the 5-hour reserve is now 10%` (fewer lanes, a changed variable).
- **Since #1459 the pause and the resume are journal rows alone**, never a
  push: a gate WAIT the train clears by itself (load, overlapping touches, a
  usage window, a busy lane or the lane cap, a car that runs alone) is a
  `gate` wait in the snapshot, one per car from its newest gate run, its start
  `recorded_at - waited_s`; `notify-decisions.mjs` pushes it once, only past 2
  hours, as `⏳ #940 car #947 has waited 2 h on …`, and clears aloud only what
  it pushed. A WAIT whose reason it does not recognise still pushes at once as
  waiting for the owner.
- **Never** for a load WAIT, a touches WAIT, a lease WAIT, a settings STOP or
  an unreadable window (a 429): those are minutes, not pauses. An unreadable
  window that lasts is the one exception, below.
- **An unreadable window that lasts pushes once** (#1737; the W43 AAR found
  a long run of such WAITs, and nobody was told). The WAIT's reason carries
  `usage.mjs`'s own, `usage unreadable: HTTPError 429, 3 tries` (`, account
  <name>` after it with two or more accounts), so every reader of the
  `usage unreadable` prefix reads it as before. `gate-row.mjs` keeps a car's
  unbroken run of them, per account, beside the car's wait in the waits'
  folder (`<train>-<car>.unreadable`); any other verdict on that account ends
  the run, a GO every run of the car, and 20 minutes with no gate at all
  breaks it (the next one starts a new run, so a push never counts minutes
  nobody waited). When a run reaches
  `GATE_UNREADABLE_PUSH_MIN` minutes (30 by default), its gate pushes once:
  `⚠️ #1742 waiting: the usage window has been unreadable for 31 min (last:
  HTTPError 429, 3 tries); the gate keeps asking every 5 minutes.` (`the usage
  window of account <name>` with two or more). A new run may push again. Its
  memory is that file alone, never the journal; a `--check` never pushes, a
  failed push is said once on stderr and not retried, and the verdict and the
  exit status are those of before (`gate-push-1196.test.mjs`,
  `gate-reads-839.test.mjs`).
- **The figure is the reading, the reserve is the variable.** No reserve is
  typed into a message (the owner, 2026-10-17: the limits may change): the 5-hour
  one is `GATE_RESERVE_PCT` and the lanes, the weekly one
  `GATE_WEEKLY_RESERVE_PCT`, both as the row recorded them. The gate's first
  usage line, `reserves: 5-hour 10%, weekly 10%` (the weekly part only beside a
  weekly reading), prints them for every reader, and is where train-watch takes
  them from. The line after it says where each came from (#1441):
  `reserves from: GATE_RESERVE_PCT 10 (system), GATE_WEEKLY_RESERVE_PCT 10
  (system)`, the level the settings loader found it at.
- **The memory is the journal** (the standing direction: process state in
  BigQuery, no parsing): the train's newest `gate_runs` row of a car that is a
  GO or a window WAIT, in the last 30 days, read **before** this run's row is
  written. Rows of other WAITs are not in it, so a load WAIT between the pause
  and the GO neither silences the resume nor pauses again. Both the query and
  the code class a row by one pattern, `WINDOW_WAIT` (RE2 in BigQuery, a
  RegExp here).
- **A failed read sends nothing**, and neither does a journal that is off
  (`RT_QUALITY_OFF=1`: its rows are not written, so the memory would be
  stale): a phone told every 10 minutes is the worse failure. A failed read or
  push is one line on stderr (`== gate push: …`), never a change of the verdict
  or the exit status. A push sent is said there too (`== gate push: sent: …`):
  the conductor does not send it by hand.
- **The channel** is `WATCHDOG_NOTIFY_CMD`, as the watchdog's and the
  dispatcher's ([The push channel](train-lanes.md#the-push-channel-984)). A
  conductor's shell may not carry it, so the gate reads that one variable
  through the settings loader (`node rational-trains/lib/settings.mjs
  WATCHDOG_NOTIFY_CMD`, #1441): the environment, else
  `~/.config/rt-train/dispatch.env`, where the dispatcher's tick reads it.
  A test (a usage stand-in) names its own channel or none, and never reads the
  file; the test lanes drop the variable from their own environment and read
  no local file of the real home (`lib/test-names.mjs`, `RT_TEST_REAL_HOME`).
  `notify.sh`'s exit 2 (no topic, or a push the notifications level holds)
  is no channel, as for every other caller: the notice's row reads `pushed`
  NULL with no error, never a failed push, and nothing is said (#1330).
- **Each pause, resume and lasting unreadable window is a notice first**
  (#1272, [below](#every-notice-is-a-journal-row-first-1272)): with no channel
  set it is still a `notifications` row, so the memory is read whenever a
  channel is set or the journal is on. The gate's 75 s hold the two writes, each
  cut at 8 s: the memory 15 s, the row 20 s, the notice 8 + 8 s and the push
  20 s, `BUDGET_MS` in `gate-row.mjs`.
- In tests the memory is `GATE_RUNS_FILE` and the plan the settings stand-in
  (`GATE_SETTINGS_STAND_IN`):
  `rational-trains/cloud-reviewer/test/gate-push-1196.test.mjs`.

In tests: `GATE_LEASE_URL` names a local stand-in store (only
`http://127.0.0.1` or `localhost`, no token sent), and under a usage stand-in
no lease is taken without it; `GATE_RUNS_FILE` appends each row to a file, and
under a usage stand-in nothing is sent or kept without it (`GATE_RUNS_SEND=1`,
`GATE_WAITS_DIR`). `RT_LEASES_OFF=1` (set in the test lanes) keeps the
heartbeat and the car's end away from the bucket.

## 4. The Ambulance, and why it never loops

**An Ambulance (`Kind: ambulance`) is 🚑 when the owner's go is ticked and conditions 1 and 6 hold**, even
while standard trains are red, because it is the train that clears red. When
the next `ready` train is red, the first `ready` Ambulance may go past it.

The risk (the owner, 2026-10-09): while standard trains are red, the Ambulance is
green. If it arrives and the red stays, a naive dispatcher starts another, and
another. The guards:

1. **The dispatcher never creates a train.** It only starts a `ready` one. An
   Ambulance is a planned train issue whose cars come from the owner's decisions at
   step 0; once it has run it is `arrived`, never `ready` again, and it starts
   only with the owner's go ticked (G).
2. **No Ambulance right after an Ambulance** (guard `A2`): when the last train
   to run (the highest version that arrived) was an Ambulance, the next one is
   red unless its body has the ticked box
   `- [x] Ambulance after Ambulance: yes`.
3. **An empty decision list does not start** (guard `A3`): an Ambulance with no
   open sub-issue has nothing to run. Its cars are the "fix" decisions linked
   as sub-issues (#687's `apply`); until it has one, it is red.
4. **The open `blocks-trains` issues come first in its step 0:** the 🚑 line
   and comment list them. Each is fixed in this Ambulance, or the owner says why the
   line may stay red.
5. **No `ready` train: idle, noticed once** (section 5).
6. **The gate still applies:** condition 6 is one of the two it needs.

**An Ambulance that goes past a red train releases before it.** Its Version
line must then be the next train release when it starts
(`node rational-trains/train/versions.mjs next --train`): `train-release.mjs` takes no
other (but the next manual release, a cart's fourth digit, #1009), and would
refuse it only at the end. The 🚑 comment says so; the trains
it passes take their versions after it.

## 5. Idle

With no `ready` train and **none running** the line is idle: `idle: no ready
train (the last train, #1162 (Reader Bugs 0.5.21), has arrived)`. **With a
train running it is a busy path** (#1196): `path busy: #1162 Reader Bugs
running (car 3/10). Next draft: #1170 Window (waits for the go).`, or `Next:
none ready.` (#876: a draft never reads as the next to start). Before it, the tick after a start said `idle: no ready train
(#1162 … running)`, true to the code and read on the phone as "nothing moves"
(the owner, 2026-10-17: *say that the check passed and the line is busy*). The cars
are the plan table's (else the sub-issues), done when closed; the next train is
the lowest-version `draft` that has a version above the running one's (a
`ready` one would make the line red or green, not this). Both lines exit 5, and
the dispatcher reads both as nothing to start. With `--post`, **the first idle
tick notifies the owner once** (a busy path as `Train dispatcher: the check passed;
path busy: …`), through the watchdog's channel
(`WATCHDOG_NOTIFY_CMD`, a command that takes the message on stdin) and a
comment on the latest train (`<!-- train-signal:idle -->`). The next notice
comes only when something changes: a train turns `ready` (the idle ends), or
the running train arrives (the line has stopped). The key is the running
trains alone, so a busy path is said once while its cars close, not once per
car. A notice that no channel
delivered is not remembered, so the next tick tries again.

**A push turned off is not a failed delivery** (#597). With no
`WATCHDOG_NOTIFY_CMD` at any level (the person said no to
`machine-install.push`, so the check reads both push items ➖), `notifyCmd`
returns `null`, not `false`, as it does for a push the notifications level
holds (#1651), and every caller reads it as `no push channel: off, or held by
the notifications level` (`PUSH_OFF`; the journal's row says which), said once
and never retried: the idle notice with no issue to post on (`the idle notice:
<PUSH_OFF>, and no issue to post it on; said once`), a stall (`said once (a
comment; <PUSH_OFF>)`), an arrival (`#N's arrival: <PUSH_OFF>, not pushed and
not retried`, so the
24-hour drop never arises), and the dispatcher's start notice, its reports
and its question notices. A retry stays for a channel that is set and
failed: a command that exits non-zero, a refused or unreadable setting
(`notifyCommandOf` returns `false` then, not `null`, so a notice waits for
the settings to read), and a comment that was not posted.
`~/.rational-trains/train-signal.json` remembers it, beside the heartbeats. The push
is plain words (#1421): the comment keeps its markdown, and the push loses
its `**` and backticks, which ntfy would show as typed.

### Every notice is a journal row first (#1272)

Until #1272 a notice with no channel was lost: `notifyCmd` returned `null`
and nothing was written ([Discussion
#1203](https://github.com/omicron-soft/rational-trains/discussions/1203),
step 2). Now **`notify()` in `rational-trains/train/notify.mjs` is the one
writer of the `notifications` table**, and every send path goes through it:
`notifyCmd` (the dispatcher's reports, questions, refusals and start notice,
the signal's stall, idle and arrival notices, the heartbeat's billing push,
the start by hand), `notify-decisions.mjs` (what waits for the owner, and
what no longer does), `gate-row.mjs` (the pause, the resume, a lasting
unreadable window), `update-health.mjs` (a failed health check) and
`health-told.mjs` (a `health` finding that starts or clears, #1273, pushed
since #1651 as the level lets it through). The
`notifications` tool reads them back through `notifications_latest`
([Status source](status-source.md#the-mcp-server-834)).

- **The row before the push.** With no channel the notice is one row,
  `pushed` NULL, never retried. With a channel it is written first with
  `pushed` false and `push_error` `not pushed yet`, then pushed, then written
  again with the outcome (`true`, or `false` and why) at a later
  `recorded_at`: the newest row of a `notification_id` is the notice's state,
  and a push the process never finished reads as not delivered.
- **The machine's level holds a push, never a row** (#1651). `notify()` reads
  `notifications` (`important`, the default, `all` or `off`) from
  `ui-settings.json` under the push's HOME: a severity it does not let through
  is one row, `pushed` NULL and `push_error` `held: notifications are <level>`,
  answered `null` as no channel is, so nothing retries it; one it lets through
  goes with `RT_NOTICE_SEVERITY` for notify.sh, which holds by the same rule
  ([Plugin UI](plugin-ui.md#notifications-the-important-ones-by-default)).
- **The caller's answer stays a boolean.** `notifyCmd` and `sendPush` keep
  their synchronous `true`/`false`/`null`, so the stall, the arrival, the
  billing push and the waits move their memory only on a delivery: the write
  runs `record()` in a child (`notify.mjs --record`), cut off after 25 s (8 s in
  the gate), and a write that fails or is cut off costs the push nothing. A
  push that answers anything but a boolean or null, a Promise among them, is
  no delivery.
- **What a row says.** `source` is the script whose process said it
  (`dispatch`, `signal`, `heartbeat`, `gate-row`, …); `kind` its writer's word
  (`report`, `question`, `refused`, `start`, `stall`, `idle`, `arrival`,
  `billing`, `waits`, `cleared`, `pause`, `resume`, `unreadable`, `health`);
  `severity` `action` (it waits for the owner), `warn` or `info`, from the
  kind; `text` the push's words with a secret's shape redacted (a permission
  prompt's command may carry one); the train the first issue the text names,
  as `notify.sh` links it, unless the writer names one. The same words from one source about one train
  are one `notification_id`, so a notice retried tick after tick is one
  notification, at its newest row.
- **A producer that cannot import it** (the watchdog's installed copy, a
  Cloud job) hands its notice to the station, which calls `notify()`; the
  watchdog, the probe, the static ratchet and the nightly build push as before
  until they do. The table is made by the update's machine step
  (`journal-install.mjs`, `setup.sh --tables`), and a SQLite journal makes it
  by itself.

## 6. Running it

```
node rational-trains/train/signal.mjs [--post] [--json]
node rational-trains/train/signal.mjs --set-state <train> <draft|ready|running|arrived|closed> [--force]
node rational-trains/train/signal.mjs --ensure-field
node rational-trains/train/signal.mjs --weekly-window <train>
node rational-trains/train/signal.mjs --arrival <train>
node rational-trains/train/plan-lint.mjs --train <train> [--post] [--json | --comment]
```

`plan-lint.mjs` (#1422) is the make-up lint that `--set-state <train> ready`
runs first (section 1, "Accepting a train's make-up"). It exits 0 when the
make-up is ready, 1 when it is not, and 2 when it could not be read.

`--arrival <train>` (#1421) prints the arrival push that train's arrival
makes (section 1), read fresh, and exits 0; it sends and writes nothing. An
issue that cannot be read prints `unreadable: …` and exits 1.

`--weekly-window <train>` (#738) is what the gate asks before a car, and what
a person runs to see how a train's line is read: it prints `ignored`,
`default` (no line) or `other <word>` (a line that says anything else: the
reserve holds), and exits 0. An issue that cannot be read prints
`unreadable: …` and exits 1. It writes nothing, and takes no flag that does.

Without it, the signal prints **one line** the dispatcher logs, and exits with the signal:

| exit | line | the dispatcher |
|---|---|---|
| 0 | `#708 🟢 green: Cart 0.5.3 may start (the owner's go and all six conditions hold)` | starts that train |
| 3 | `#702 🚑 ambulance: Ambulance #1 0.5.8 may start (…)` | starts that Ambulance |
| 4 | `#708 🔴 red: 1. …; 2. …` | starts nothing |
| 5 | `idle: no ready train (…)`, or with a train running `path busy: #1162 … running (car 3/10). Next draft: … (waits for the go).` or `Next: none ready.` (#1196, #876) | starts nothing |
| 1 | `signal unreadable: …` (GitHub could not be read) | starts nothing |
| 64 | a usage error | — |

The line always starts `#<train> ` on 0, 3 and 4. **Act on the line, not on
the exit code alone:** a script that ends without its line exits 0 with
nothing to read. The repo's old entry idiom (`import.meta.url ===
file://<argv[1]>`) did exactly that for a path with a space or a symlink; the
scripts in `rational-trains/train/` compare real paths since #727, and every
other script under `rational-trains/` since #874 (`isMain` from
`lib/main.mjs`; `silent-stops-874.test.mjs` fails on the old
idiom anywhere in the tree), but the rule stands for anything else that cuts
the line. `--json` prints the same as
one object (`outcome`, `signal`, `train`, `line`, `saw`, `failing`,
`passed`, `arrivals`, `warnings`). Warnings (a field that disagrees with its
line, a write that failed) go to stderr, `== …`, after the line of what the
tick saw (#1071: the `ready` vehicles in version order and the one the signal
is for); a `!!` warning is one a person should act on (a `ready` vehicle the
key missed, a search cut short).

**Without `--post` it writes nothing to a train or the board**: a dry run,
which says what an arrival would write. The gate it runs still records its
`gate_runs` row and keeps its usage reading. **With `--post`**, in this order: an arriving train's line and
field; any Train state field set to its line; on the train the signal names,
the board field **Signal** (🟢 / 🔴 / 🚑) and **one comment**
(`<!-- train-signal -->`) listing the owner's go and the six conditions (or the Ambulance's five)
with ✅ and ❌, edited in place. A field is written only when its value
changes and the comment only when its words do (about 500 board writes an hour
per account, #559). A write that fails is a warning: the signal stands. Last
of all comes Train Guard's posting step, below.

**Train Guard's posting step (#904).** Both train templates say, once the cars
are linked, to run `node rational-trains/quality/train-board.mjs --train <N> --post`,
which gives the train issue and every car their `Train` and `Car #`. It was a
line a person had to remember, and nothing checked it: #700, #701 and #702,
formed on 2026-10-13, had no `Train` at all, and the queue was missing from
Train Guard until the owner noticed. Every tick with `--post` now makes it true.

- **Which trains** (`unposted`): the next `ready` train and every `ready`
  Ambulance, the trains the signal looks at anyway, and only while their board
  item has **no `Train` value** (or they are not on the board). **A train that
  has its `Train` is never touched**: no relabel, no repost, no request. A
  `draft`, a `ready` train further down the line (it becomes the next one when
  the train before it starts) and a running train (the gate posts it at each
  car's start) are left alone. A car linked to a train after it was posted
  gets its `Train` at the gate, when the next car starts, or from a person's
  run of the command: the tick reads the train issue's item, not each car's.
- **What it costs.** The `Train` value comes with the trains, in the tick's one
  query, so seeing that nothing is missing costs no request. Posting a train is
  `train-board.mjs`'s own pass (`postUnposted` calls `trainBoard`): at most one
  write of the Train field's options and one request per item, each car and
  then the train, 1.5 s apart, **once**. It writes only what differs (#559),
  so a second pass over a train in place is reads alone.
- **After the verdict, and never part of it.** The signal is decided and its
  own writes are made first (`tick`); the posting step follows (`run`) and can
  only add a warning. The outcome, the line and the exit code are the same
  whether it posts, fails or throws.
- **Inside its time** (`POST_BUDGET_MS`, 3 minutes a tick, all its trains
  together; the dispatcher gives the whole signal 15). Its `gh` calls take 30
  s at most and **do not wait on a rate limit** (the other tools wait up to
  `GH_LIMIT_WAIT_MIN` minutes, or what their own limit leaves, #1736): a board
  GitHub is limiting is left for the next tick. Once
  the time is up every further call is refused, and a read that never answers
  (the store, production's ledger) is given up on.
- **A pass cut short is finished by the next tick.** The train issue's own
  item is written **last** (`trainLast`), so a train posted in part still reads
  as not posted, is named again, and gets only what is still missing.
- **What it says:** `== #700 (Types & Shape 0.5.15): it had no Train on the
  board, so Train Guard did not show it; this tick put it there, with its 7
  cars (…)`, or `…, and this tick could not put it there (<why>); the next
  tick tries again`, a full Train field among the whys (#2574). Without `--post` it writes nothing and says which trains
  `--post` would put there.
- **The date in its label** is the day it is posted, in `RT_TIME_ZONE`, and it stays
  that over midnight: [Quality metrics](quality-metrics.md#the-date-in-the-label-904).
- **When the store cannot be read** (`gcloud` gives no token, or the query
  fails), the train is posted all the same: the label is made from the issue
  alone (today's date for a queued train), and the 🫵⛏️ from the `Manual:`
  line and the manual cars. `train-board.mjs` says so in one `==` line.

**The board field "Signal"** is the one resource train #707 creates (the owner's go).
`--ensure-field` made it once (2026-10-09, options 🟢 🔴 🚑), finding it first; `--post` never makes it, and no tool here
touches another field's options, Status above all. On a train it is the last
signal computed while the train was the one named.

**What it reads**, per tick: the journal's trains, no body (the key, #2311;
the board's items with a Train state with the journal off) and any issue whose title has the word
`Autopilot`, any second word, with a State line (the fallback, for a vehicle
not in the journal yet, said loudly when it is `ready`:
section 1, "What makes an issue a vehicle"): the open ones, and the
50 closed ones updated last (#727, since a release closes its train issue),
numbers and titles alone; then by number the bodies of the trains it needs
("Discovery without bodies"), each with its board values, the `Train` among them (#904), the
open `blocks-trains` issues, then only
what the outcome needs: the comments of a train that is Done, the previous
train's sub-issues, the issues a car depends on, and the gate.

## 7. The dispatcher (#706)

`rational-trains/train/dispatch.sh`, run by the owner's crontab **every 20 minutes** (at
minutes 4, 24 and 44). The owner, 2026-10-09: the cron may start the conductor
itself, "that is the whole point". It costs no tokens: it runs the signal and,
on 🟢 or 🚑, starts a session. Since #779 it also closes the session of a
conductor whose train is over. `uninstall.mjs` runs the same close
(`closeFinished`, the train's state read from the product being removed) once
the schedule is gone, since no tick is left to do it, and names every other
conductor session with its `kill-session` command (#670,
[Removing](removing.md)).

```
rational-trains/train/dispatch.sh --tick                  cron's line: one tick
rational-trains/train/dispatch.sh --dry-run [<train>]     what a tick would do now; starts nothing, closes nothing, writes nothing;
                                                          the plan of the train it names, and of <train> (a draft too), checked (#1070)
rational-trains/train/dispatch.sh --status                the cron line (on macOS the LaunchAgent), the pause, the lock, the last five ticks
rational-trains/train/dispatch.sh --pause [reason]        ticks log "paused" and do nothing else
rational-trains/train/dispatch.sh --resume
rational-trains/train/dispatch.sh --unlock                clears the lock by hand, after a stale lock was reported
rational-trains/train/dispatch.sh --resume-train <train>  resumes a running train's dead conductor from its lock's recovery record, a person's command (#2376)
rational-trains/train/dispatch.sh --kick [<train>]        a tick now, in the background: a conductor's last step, after its retrospective (#1013);
                                                          a draft or ready <train>'s go read into the journal first (#1855)
rational-trains/train/dispatch.sh --kick --wait           the same tick, waited for: the setup wizard's, before it asks for the proof train's go (#1855)
rational-trains/train/dispatch.sh --doorbell <train>     the conductor's doorbell, in the background from its start: ends with the reason when a No rings it (#1565)
rational-trains/train/dispatch.sh --install | --uninstall the owner's step, never a train's
```

The logic is in `rational-trains/train/dispatch.mjs`; the shell script is what cron
runs.

### What a tick does

0. **The inbox, first** (#1851): unpaused, a `--tick` (a kicked one too, never
   a `--dry-run`) takes the result files of the inbox into the journal before
   anything else; paused, it takes the finding actions (#2207: a Close
   starts no train, and the pause may be the finding closed) and the push
   requests, the pushes handed off put in first (#2524: a conductor still
   running gets its pushes), and nothing else, and its one line goes at the end of the tick's log line.
   Nothing it meets fails the tick: a failure is the line, and the steps below
   run as ever. What it takes and how:
   Rational Trains anywhere (the first product's page `rational-trains-anywhere.md`).
   Then **the train's inputs** (#1858, `ingest.mjs`): the go boxes, the Weekly
   window, the Blocks lines and each car's settings lines (#1859), as
   `train_inputs` rows where a value changed,
   under the same rules, its line after the inbox's
   (the same page of the first product, `rational-trains-anywhere.md`).
   **The plan's full inputs go with them** (#1596), what the go's digest
   (#1592) covers, each whole and never cut at 120 characters:
   - `plan:<car>:touches`, each planned car's touches as the release queue
     reads them (`plannedTouches`), normalised (a leading `./` and doubled
     slashes dropped, each once, sorted), space-separated, so a reordered or
     repeated cell is the same plan; `none` for an empty cell, `unread` for a
     car the plan table gives no touches cell, and for every car where the
     train's body could not be read; a sub-issue the read plan does not list
     has no row (#1707);
   - `effective:<car>:<setting>`, for each sub-issue, the setting that applies
     as the [gate](../glossary.md#gate) would start the car: its own line, else
     the value it inherits (developer and review effort, reviewers, runs
     alone, review rounds; a feature flag only from its line), so a changed
     default is a row for every car that inherits it;
   - `plan:developer_model` and `plan:conductor_model`, the train's models,
     its line or the configured one;
   - `plan:<car>:title` whole, too.

   An input that could not be read is `unread`, never empty and never a
   default: the configuration unread (`settings.mjs`'s `inheritedOf`) makes
   every inherited value `unread` while a car's own line stays; a train issue
   unread writes no plan row at all. These rows are said from their first
   read, `none` included, so a row missing is never a `none`. `plan:cars`
   (#1592) is the plan table's cars in order, without the other sub-issues, so
   a manual tail filed as a sub-issue moves no plan.
   **The go goes with them** (#1592), as
   [the go as a grant](#the-go-as-a-grant-checked-twice-1592) says.
1. **Paused** (`--pause`): it logs `paused` and does nothing else. No signal,
   no GitHub, no tmux, and its worktree does not move.
2. **The signal:** `signal.mjs --post` (section 6), every tick. The dispatcher
   reads **the line and the exit code together**: it starts a train only on
   `#N 🟢 green: …` with exit 0, or `#N 🚑 ambulance: …` with exit 3. A line and
   a code that disagree (exit 0 with no line, a red line with exit 0, two
   lines) are `inconsistent`, logged, and start nothing.
3. **The lock** (one train at a time), checked before the signal is acted on:
   - its train still `running` and its tmux session alive: the lock holds,
     nothing starts;
   - its train `running` and its session **gone**: a conductor a host restart
     took is **resumed**, its own Claude session, once a boot (#2257, below);
     any other loss makes the lock **stale** (below), and nothing starts;
   - its train no longer running (it arrived; the signal's `--post` moved it in
     step 2): the lock is released, and the tick goes on. A session still open
     is the next step's business, not the lock's. A train the signal offers
     then starts at the tick this one kicks, after that tick's activation,
     never in this one (#1781, [Which code a tick runs](#which-code-a-tick-runs)).

   For the running train whose conductor is alive, five watches follow, each
   costing the tick nothing else when it fails: a question on its pane is said
   once (#832), a self-matching wait anywhere under it is said and pushed once,
   by a watch of its own every minute (#1586), a silent pane over a wait loop
   is said once (#839), a silent pane whose last call was refused with no
   reason rings for the retry (#1733), and a stalled conductor is nudged
   (#799). All five are below.
4. **A conductor ends with its train** (#779, below): every tmux session
   `train-N` on the dispatcher's socket whose train reads `arrived` or
   `closed` is closed, **if it is idle**. One that is still writing, a train
   in any other state, and anything that could not be read close nothing.
   Before the start, so a session this tick opens is never among those looked
   at.

   **A finished train's heartbeat is retired** (#2102), after the start
   (below, before the system release step) so a slow journal read never
   delays one: each
   `heartbeat-N.json` in the deployment's state folder whose last beat is over
   10 minutes old is renamed `heartbeat-N.done.json` (over an older one) when
   train N reads `arrived` or `closed`, and the line says `RETIRED
   heartbeat-N.json (#N is arrived, its last beat 120 min ago)`; a `--dry-run`
   says `would retire`. The state is the one the snapshot shows (#1990): the
   journal's move (`trains_latest`), unless the station saw the State line
   move after it (the `state_line` input of `train_inputs` and
   `train-inputs.json`); one journal read a tick, and only when a beat is old
   enough to ask about, never the tracker. A train with no row, or a journal
   that cannot be read, keeps its file and says so; a running train's beat is
   kept without a word. Health's `conductor` signal and the watchdog both read
   `heartbeat-<N>.json` only, so a retired file drops out of both, an installed
   watchdog older than this release included, and the last beat stays on disk
   to read. A conductor that beats again after the arrival (its close-out)
   writes the file anew, and the next tick retires it again.
5. **On 🟢 or 🚑 for train N**, with no lock held and none freed by this tick:
   - N is read again, fresh, and must say `ready`: **never a `draft`** (the
     signal never offers one; checked anyway), never one already `running`;
   - no tmux session `train-N` may be open: **a conductor is never started
     twice**;
   - **the pause is read again**: one set while the signal ran (it takes
     seconds) stops this tick's start too, logged as `not started: paused
     during this tick` (#727);
   - **the plan is checked** against the `main` just fetched (#1070, below:
     the plan check), with what `main` changed under each car since the
     baseline, and **the make-up is read again** (#1651, below). Both report
     and never hold the start;
   - then, in this order: the lock (`~/.rational-trains/dispatch-lock.json`, made only
     if absent), **`signal.mjs --set-state N running`** (the State line and the
     board's Train state), the tmux session, a check five seconds later that
     it is up, **the start notice** (one push, #732, below), and **one comment
     on N**: "🚦 Started by the dispatcher at \<time\> on 🟢: tmux `train-N`
     …", which says whether the notice went, names the command to watch the
     train ([below](#the-command-to-watch-a-train-111)) and ends with the plan
     check and the make-up.
6. **A newer system release, proposed** (#109, below): at most once a day,
   last so it never delays a start, a product holding a copy of the system
   gets one push per new release. It asks nothing and holds nothing.
7. **Finished lanes' worktrees** (#325): the worktree reaper, after the steps
   above, from the dispatcher's worktree as a child with a 120 s limit
   (`reap-step.mjs`). It
   removes a lane's sandbox or a car worktree only on positive evidence that
   its owner has finished, and only with `RT_WORKTREE_REAP_HOURS` above 0 on
   a `--tick`, or at 24 h with the free space under `RT_DISK_FLOOR_GB` (#1842);
   otherwise, and on every `--dry-run`, it runs its dry run. Its summary
   (`worktrees: N removable, M kept: … (…; worktrees 14.2 GB, 31 GB free)`)
   ends the line, a `disk warning:` beside it while the disk stays under the
   floor; one that fails or times out is one line, and the tick goes on. The rules:
   [Train lanes](/docs/designs/train-lanes.md#finished-lanes-worktrees-the-reaper-325).
8. **One line in `~/.claude/logs/dispatcher.log`**:
   `time | train | signal | reason | action`, for example

   ```
   2026-10-12T08:44:03Z | #708 | 🟢 | green: Cart 0.5.3 may start (the owner's go and all six conditions hold) | STARTED #708 on 🟢: tmux train-708, the lock taken, #708 running on release 0.5.2
   2026-10-12T09:04:02Z | #698 | 🔴 | red: 1. #708 (Cart 0.5.3) is running … | #708 is running, its conductor alive (tmux train-708): the lock holds
   2026-10-12T13:24:02Z | #698 | 🟢 | green: Quality Guard 0.5.4 may start (…) | lock #708 released (#708 is arrived; its tmux train-708 is still open); tmux train-708 left open (#708 is arrived, its last output 3 min ago: closed after 15 min of silence); #698 waits for the activation: this tick freed #708's lock, and the tick it kicked activates main's release, then starts #698 (#1781); activation: nothing activated, train #708 runs (…) (exit 3)
   2026-10-12T13:24:09Z | #698 | 🟢 | green: Quality Guard 0.5.4 may start (…) | STARTED #698 on 🟢: tmux train-698, the lock taken, #698 running on release 0.5.3; …; kicked by the tick that freed #708's lock, to run the activation before #698 starts (#1781); activation: 0.5.3 (…) activated, from 0.5.2 (…)
   2026-10-12T13:44:03Z | #699 | 🔴 | red: 1. #698 (Quality Guard 0.5.4) is running … | #698 is running, its conductor alive (tmux train-698): the lock holds; CLOSED tmux train-708 (#708 is arrived, silent for 23 min)
   ```

   Everything else a tick prints (the signal's `== …` warnings, git's errors)
   goes to `~/.claude/logs/dispatcher.cron.log`, through the crontab line.

   **A tick that fails still leaves its line** (#882): an error nobody foresaw,
   thrown out of the tick, is `… | - | - | - | FAILED: the tick stopped on an
   error (<its first line>); nothing after it ran, and <the cron log> has the
   stack`, and a tick whose code on `main` does not even load (or that is
   killed) gets `FAILED: dispatch.mjs stopped with exit N before its log line`
   from `dispatch.sh`. Before, both reached only the cron log, which nobody
   reads until something is missed.
9. **The usage windows, before the snapshot** (#2101): an unpaused `--tick`
   (a failed one too) runs `train/usage.mjs` as the gate does, for the account the
   snapshot shows (the one `pickAccount` picks, as `local-facts.mjs` reads it;
   with several signed-in accounts the tick's own choice has already read them
   all):
   its cache (a reading under 60 s is used as it is), its `usage_reads` row
   (source `dispatcher`), in a child whose whole process group is killed at
   30 s, so a slow login, a slow answer or the retries cost the tick at most
   that, and a read past the deadline never writes the cache. A window not
   read adds one step to the tick's line, `usage not read: <why>`, and the
   snapshot keeps the older reading with its time; nothing is read or said
   with an API key (`RT_CLAUDE_ACCESS=api-key`) or with no Claude login on the
   machine (`FileNotFoundError`, which the conductor's start reports, #1185). The line is logged once the read
   ends. So the Factory Center's Usage is at most a tick old whether or not a
   gate runs, and the page says `read N min ago` beside the gauges once the
   reading is older than 25 minutes: no tick has read it since.
   With several deployments on the machine each tick reads, sharing the
   machine-wide cache only when two fall within a minute.
10. **The snapshot, last** (#1856): a `--tick` (paused or failed too) writes
   `snapshot.json` with the signal and reason the tick decided and its log
   line; never a failure, its faults one `== snapshot: …` line in the cron
   log. The conductor's heartbeat writes it after each beat as well.
   Rational Trains anywhere (the first product's page `rational-trains-anywhere.md`).

**When a step fails:**
- `--set-state` fails and N still says `ready`: the lock is released and
  nothing starts; the next tick tries again. It fails after writing the line
  (the board did not take it): N is `running`, so the start goes on, and the
  next `--post` sets the board to the line.
- The tmux session does not come up: **reported once** (a comment on N and
  the notify channel), the lock stays, and nothing is retried. A start that
  failed every 20 minutes would be noise, and a person should look.
- The session is up and the last lines of its pane hold Claude Code's
  "Not logged in · Run /login" notice (#1185, #1814): the conductor has no
  login. Its part of the tick's line opens with ❌, and the problem is
  **reported once** the same way, naming the attach line, `/login` and
  `deployment.mjs --check` (which probes the login in a kicked tick's
  environment). The lock stays. At the start no start notice or start
  comment goes out. A notice drawn after the start's one look is caught by
  the next tick's read of a running conductor's pane, under the same report.
  That report has its own key, so a later stale lock of the same start is
  still reported (#1912).
- The start notice reaches no channel (#732): the start stands, the log line
  says `the start notice reached no push channel (the conductor's own push is
  the only try)`, the comment says so too, and no later tick sends it.

### A new system version is proposed (#109)

A product holding a copy of the system (the first product, `rational-delivery`) did not
learn that a new version was out: the first product stayed on 0.7.4 while 0.7.5 was
released, until a session refreshed it by hand. The owner, 2026-11-02: **propose,
never prompt**. gstack's update notice in a terminal would stop an
autonomous run, so the proposal is a push and a line in two skills, and a
person decides.

- **Where:** the tick's step 6, after the start and any dry-run plan check
  (`offerStep` in `train/copy-offer.mjs`). Paused, the tick does not reach it.
- **What it reads, at most once a day:** `rational-trains.copy` at the
  dispatcher's checkout (`origin/main` of the product, `DISPATCH_SOURCE` in
  tests): its `source`, the system's repository, and the copy's own
  `rational-trains/VERSION`; then that repository's `v<major>.<minor>.<patch>`
  tags (`gh api repos/<source>/git/matching-refs/tags/v`, newest by semver)
  and, for the counts, the newest tag's `CHANGELOG.md`, through the `gh`
  wrapper with the tick's waits. The version is compared, not the commit: the
  copy's `VERSION` is one of the files its record hashes, and a refresh takes
  only a release tag (#108).
- **What it sends:** one push per new version, never a comment, a prompt or a
  key: `Rational Trains 0.7.6 is out; the first product is on 0.7.5: 4 changes, 1
  breaking. Proposed for the next train: a copy refresh, node
  rational-trains/ci/copy-refresh.mjs --to v0.7.6`. The product is named by
  its own repository code (`RT_REPO_CODE`'s `.` entry, upper case), else its
  repository's name. A `CHANGELOG.md` that cannot be read costs the counts
  ("its changes could not be read"), never the push. A copy that holds
  `train/update.mjs` (#182) is offered the one command instead: `… To update:
  node rational-trains/train/update.mjs --to v0.7.6`; `train-groom`'s copy
  refresh car still runs `copy-refresh.mjs`, a train's work and no person's
  command.
- **What it records:** `copyOffer` in `dispatch-state.json`, `checkedAt` and
  the version `offered`, the latter only once a push channel took it. So: none
  for a product already on the newest release, none twice for one version, one
  more for the next. A push no channel took is tried at the next day's read.
- **What never happens:** a failed tick. A source that cannot be read (no
  network, a malformed record, a repository gone) is one quiet part of the log
  line, `copy offer not read (<why>)`, and the next read is the next day. A
  product with no `rational-trains.copy` (the system's own repository, a
  product beside the system) is never read and writes nothing. No conductor
  sees it, no train waits for it.
- **A copy from before the system's releases** (#178): a record with no
  `x.y.z` `rational-trains/VERSION` (a copy taken from the first product's repository) is
  read as on `0.0.0`, its releases from `RT_SYSTEM_REPO`, never from the
  record's source, and the proposal names that `--source`. With no
  `RT_SYSTEM_REPO`, the line is the quiet `copy offer not read (a copy from
  before the system's releases: set RT_SYSTEM_REPO=<owner/name>)`.
- **Where a person sees it again:** `node rational-trains/train/copy-offer.mjs`
  prints the same proposal in one line (`copy offer: none (…)` when there is
  none, exit 1 when it could not be read). `train-depot` lists it in its
  answer (its step 5) and `train-groom` proposes it as a car of the train being
  formed (its step 1): a car with the product's label running `copy-refresh.mjs`, its breaking
  changes the train's `**Manual:**` line
  ([A second deployment §7](/docs/designs/second-deployment.md)). Only the owner's
  word adds it.

### Starting the conductor

As claude-rc starts sessions (`~/.config/systemd/user/claude-rc.service`):

```
tmux -L rt-trains new-session -d -s train-<N> -x 200 -y 50 -c <the primary checkout> \
  bash -lc 'exec "$0" "$@"' env -u ANTHROPIC_API_KEY CLAUDE_CODE_SUBAGENT_MODEL=claude-opus-5-6 CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false GH_REPO=<owner/name> ~/.local/bin/claude \
  --model claude-sonnet-5-6 --effort high \
  --remote-control "🚅 #<N>" -n "🚅 #<N> conductor" --permission-mode auto \
  'стартуй #<N>. Started by the dispatcher on 🟢 (rational-trains/train/dispatch.sh, #706): first send the owner a push notification "#<N> started on green", then read #<N>. The roles (#832): you are the conductor, on claude-sonnet-5-6 at high effort, and you write the code of no car. The developer of each car is a subagent (the Agent tool, isolation: "worktree"), which runs on claude-opus-5-6; pass effort: "high" on every such call, because the effort of a subagent is not forced; the **Developer effort:** line on the car issue, which the gate prints at the start of each car, wins over this default (#989). The rules (#1443): CLAUDE.md does not load them; before the first gate, read rational-trains/instructions/trains.md, rational-trains/instructions/reviews.md, rational-trains/instructions/release.md, rational-trains/instructions/roadmap.md, rational-trains/instructions/cloud-tests.md, rational-trains/instructions/migrations.md, as origin/main has them (git show origin/main:rational-trains/instructions/trains.md and so on), never from the checkout you start in, which is stale on purpose. The sandbox rule (#1534): the brief of each lane makes its first act, run in its Agent sandbox with no cd to the primary checkout, git fetch -q origin && git worktree add -b <its branch> <the worktree of the car, as an absolute path beside the primary checkout> origin/train/<version>, and forbids every other mutating git command in the sandbox; a lane whose command is refused does not retry it in another shape and reports it to you, and you re-route or block the car, never asking the owner. A refusal (#1569): a classifier refusal that states no reason, of a step this train grants (the release, the queue, a merge, a gate), is not a block: run the identical command again at every heartbeat or sooner, with one line on #<N> per attempt, and after 3 failed attempts send the owner one push (rational-trains/train/notify.sh, the message on stdin) and keep retrying; a refusal that states a reason (Auto-Mode Bypass, Interfere With Workloads) stays a block, and a variant or a wrapper of the command is never a retry. The heartbeat (#1569): its timer stays armed until #<N> reads arrived, with a beat right after every merge, the last car and the close-out fix cars included. The plan (#1070): the dispatcher checked it against origin/main at <the full commit>, and its start comment on #<N> says what went stale; cut the train branch from exactly that commit, and resolve what the comment lists before the first car.'
```

**The access is the person's own choice, `RT_CLAUDE_ACCESS`** (#206): Claude
is the subscription (unset, `subscription`) or an Anthropic API key
(`api-key`), and **with both, the key is never used**. The command above
unsets `ANTHROPIC_API_KEY` in both: on the subscription a key the login shell
exports never reaches the conductor, and an interactive `claude` that finds a
key in its environment stops to ask "Do you want to use this API key?", which
the dispatcher answers No. On the key no account is chosen (a train's
**Claude account:** line is not read), the gate reads no usage window (both
`none on this plan`, which holds no car), and `claude` takes
`--settings '{"apiKeyHelper":"<node> <the loader> ANTHROPIC_API_KEY"}'` in
place of `--remote-control`, which needs a claude.ai login: claude asks
`lib/settings.mjs` for the key itself, so no argument, no `ps` line and no
environment of the conductor holds it. Its `bash -lc` line first unsets every
`ANTHROPIC_*`, `CLAUDE_CODE_USE_*`, `CLAUDE_CODE_OAUTH*` and
`AWS_BEARER_TOKEN_BEDROCK` the login shell exports: another provider or
token would outrank the helper, and a base URL would send the key elsewhere. The loader finds it in
`rational-trains.env` (or `~/.config/rt-train/`), never in a login profile.
The tick's `STARTED` line names the access, `Claude access: subscription` or
`Claude access: API key`, never a value. The wizard's `claude-access` step
writes `api-key` only where the keys step found the key in that file and no
subscription.

The prompt's words are data (#1444): `rational-trains/prompts/conductor/start.txt`,
and `plan.txt` for its last sentence, whose `{{slots}}` `conductorCommand`
fills; `prompts-1444.test.mjs` holds the result to the prompt the code built
before, byte for byte.

The rules sentence names the conductor's instruction files, from the list
`rational-trains/lib/instructions.mjs` keeps (`SETS.conductor`), because
`CLAUDE.md` loads none of the system's rules (#1443), and sends the conductor
to `origin/main` for them: it starts in the primary checkout, which is stale
on purpose and may predate a file. Where `origin/main` pins its release, git
holds none of those files (#2760), so the sentence names the installed
release's own folder instead,
`~/.local/share/rational-trains/versions/<release>/rational-trains/instructions/`,
as an absolute path. Each file is read there first, and a release that is not
installed, or is damaged, starts no conductor, and the owner is told what installs it. The last sentence is
there only when the plan check read `main` (next section); a check that could
not run leaves it out, and the conductor cuts the branch from `origin/main` as
the template says.

- **Its own tmux socket**, `rt-trains`, as claude-rc has `claude-rc`. Watch
  a conductor with `tmux -L rt-trains attach -t train-<N>` (detach:
  Ctrl-b d), or from the phone: Remote Control lists it as "🚅 #\<N\>".
  Until 0.7.18 it was `OLD_MACHINE_NAMES.socket`, and so is a train's that a dispatcher of an
  older copy started: every reader looks on both, and follows a session on the
  socket it was found on, until #496
  ([The machine's own names](machine-state.md#the-machines-own-names-494)).
  **The way back when a chat loses the conductor** (#780's retrospective):
  the conductor has not stopped, it runs on in `train-<N>`. Attach as above,
  then `/remote-control` inside it to give the phone its bridge again.
  **Never open the conductor's conversation in a second place** (VS Code,
  `claude --resume`): that starts a second session with the same context,
  which acts beside the first, and nothing in the dispatcher's lock sees it.
  On #780 one did, to switch to manual mode: it posted a comment, ran a
  car's gate a second time and took the Remote Control bridge before it
  stood down.
- **Its tmux server detached from whoever started it** (#2375): a start that
  creates the socket's server (the tick's, `--kick`'s, `--start`'s, a
  resume's) creates it through the host's launcher, `train/conductor-launch.mjs`.
  On Linux with a user bus (the environment's, else `/run/user/<uid>/bus`,
  which a kicked tick's cron environment does not name) and a user who
  lingers (`loginctl show-user <uid> -p Linger`: without it the user manager,
  and every unit in it, ends at the last logout, which a server cron started
  outlives), through
  `systemd-run --user --unit=rt-conductor-<deployment>-<N> --collect -p Type=forking -p OOMPolicy=continue -p KillMode=process`
  (one out-of-memory pane does not stop the unit and every conductor in it;
  the server's exit kills it alone, so the lanes left in the unit run on for
  a resume, #2523, and the inactive unit is collected once they end; a start
  while they still hold its name takes the name with a suffix),
  the caller's environment carried by name (`--setenv=NAME`, never a value in
  an argument) and a name the start unsets unset from the user manager's
  environment too (`UnsetEnvironment=`, a resume's `CLAUDE_CONFIG_DIR`); on
  macOS, a launchd job in `gui/<uid>` with `AbandonProcessGroup` and
  `ProcessType Interactive` (unthrottled, as the dispatcher's own agent), its
  plist (which holds the environment) deleted once loaded. **Why:** a `--kick` or `--start` from an interactive session (an
  Orca chat) put the server into that session's cgroup, and when Orca evicted
  the idle chat, the conductor died with it (rational-delivery's #217, twice in
  one day, each to the second). A server already up on the socket is reused as
  before, and no launcher runs. Where neither launcher is there, or one fails
  and no server came up, tmux starts as before and the start's line says once
  that its server is not detached; a detached one names its unit. A stood-in
  tmux (`DISPATCH_TMUX`, a test's) never reaches a real launcher. The doctor's
  row `conductor.detached` (Linux) reads the server's `/proc/<pid>/cgroup` and
  warns when it sits in a session's scope or another user service, naming it.
- **In the primary checkout**, as claude-rc's sessions start: CLAUDE.md has
  every session make its own worktree before it touches a file.
- **Through a login shell** (`bash -l`), as `claude-rc-server` runs, so the
  conductor gets the PATH and the variables (`GSTACK_CODEX_MODEL`) that a cron
  job does not have.
- **`--permission-mode auto`**, as the autopilot sessions run. No flag keeps
  Claude Code's own dialogs away (below: a conductor at a question).
- **The CLI's first-run choices settled before the launch** (#2308): on
  #2138's device check a first conductor sat on the theme picker, and another
  on "Claude in Chrome extension detected", until the owner attached. The
  start sets `hasCompletedOnboarding`, `theme` (`dark`) and
  `hasCompletedClaudeInChromeOnboarding` in the profile the conductor reads
  (the account's, else the tick's `CLAUDE_CONFIG_DIR`, else `~/.claude.json`),
  each only where it is absent or false: a theme chosen stays, and every other
  field (the account, the projects' trust) is kept. The write is the trust's
  (#1857): under Claude Code's own lock on the profile, written whole beside
  it and renamed over a symlink's target, never the link; a held lock or an
  unwritable profile is a step of the start's line, and the conductor starts
  all the same. A dry run writes nothing.
- **Prompt suggestions off, for the conductor alone** (#2308):
  `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false` beside the roles in its `env`,
  so its input box never comes pre-filled ("install done, restart the lane for
  #8"), which one Enter would have sent as the owner's words. The person's own
  settings and other sessions keep theirs.
- **Its first minute watched** (#2308): right after the start comment, the
  tick reads the pane every 5 s until 55 s after the launch (a stand-in
  config's `startWatchMs`). Claude's input box ends the watch at once. A
  screen that stands without it is a dialog: one `promptOf` reads (options, a
  key line) on two reads in a row, any other text on three, so a new CLI's
  unfamiliar dialog is caught too, while a start whose screen still changes is
  slow, never a dialog. A dialog is said once on the train and pushed to the
  owner, naming its first line, and kept as the question the conductor waits
  at (`question-wait.mjs`): the tick's own question watch keeps an unfamiliar
  one while its screen stands, says it again if no channel took it, and lets
  it go at the input box. A session that has begun (its input box, a call of
  its own, a permission prompt) is no start's dialog: a permission prompt stays
  the question watch's to answer No, and no line of its command is said. The
  watch never answers it and never holds the start; a resume after a host
  restart (#2257) is watched the same way.
- **The host's contract** (#2308): `dispatch.mjs` reads both through
  `hostOf(c)` in `conductor-start.mjs`, `prepare(c, account, { dry })` →
  `{ applicable, steps }` and `observe(c, run, n, { sleep, from, until })` →
  `{ applicable, state: 'ready' | 'dialog' | 'slow', at?, first?, key?, stand? }`.
  Claude's are `CLAUDE_HOST` (the profile fields, the environment switch, the
  pane's reading in `conductor-pane.mjs`); a host with neither answers
  `{ applicable: false }`, and the dispatcher's reporting is the same for any.
- **By role** (#832, next section): `--model` and `--effort` for the conductor,
  `CLAUDE_CODE_SUBAGENT_MODEL` for its subagents, set through `env` after the
  login shell's profile, so a profile cannot change it.
- **git as the factory's own account** (#2961), where the deployment has one: the
  tick takes git's environment at its start and the conductor's line carries it
  after the login shell's profile, so each fetch and push of theirs asks for a
  token of the App and no helper of the person's. `dispatch.sh` has its fetch
  before the tick run the same way, by `lib/code-host/own-git.mjs`. A remote, a
  rewrite or a header that signs in by itself stops the tick or the start with
  its key in the line ([git as the App](code-host/github-app.md#git-as-the-app)).
- **The deployment's repository in `GH_REPO`** (#1669), set beside it the same
  way: `config().repo` from `rational-trains.env` (`repoOf` in
  `lib/config.mjs`), so every `gh` call the conductor and its tools make names
  this deployment's repository, also the ones written with no `--repo` (about
  40 under `rational-trains/` on 2026-10-25), and never the repository gh
  defaults to in that checkout. The tick sets it in its own process too
  (`runTick`, before the signal, the gate and its own reads run). For the first product it
  is the first product's own repository, the repository every such call
  already reached; a lane gets it from `car-identity.mjs` where that is on
  (#1463). `deployment.mjs --check` keeps its "origin is the repository" item
  for runs by hand.
- **The start notice is the dispatcher's own** (#732): once the session is
  up, the tick pushes "#\<N\> started on green: the dispatcher started its
  conductor at \<time\> …" (on 🚑: "started on 🚑") through
  `WATCHDOG_NOTIFY_CMD`, `notify.sh` since #984
  ([The push channel](train-lanes.md#the-push-channel-984)), and its start
  comment says whether a channel took it. **One per start, none per tick**: a
  start happens once per lock, and a tick that finds the lock held starts
  nothing. A notice no channel took is said in the log line and the comment
  and never sent again: the start is over by then.
- **The conductor's push is the second try.** The prompt still makes it the
  conductor's first act, but it **can be suppressed**: on #708's start
  (2026-10-09) `PushNotification` answered "Not sent because you're active in
  this terminal", since a fresh interactive session in tmux looks to the tool
  like a person at its terminal, though nobody is attached. The owner, away from
  the computer, got nothing until the conductor of #707 sent one by hand.
- **The prompt carries the retry rule and the heartbeat's span** (#1569): a
  classifier refusal that states no reason, of a step the train grants, is
  retried as the identical command at every beat, never a stop, and the
  heartbeat stays armed until `arrived`
  ([Train lanes](train-lanes.md#a-refusal-that-states-no-reason-1569)).
- **Its arrival is a push too** (#1421): the tick that moves it to `arrived`
  says so, once (section 1, "The arrival push").

### A start by hand past a red signal (#1873)

`rational-trains/train/dispatch.sh --start <train>` starts a train whose
signal cannot turn green, **when the owner has given the go for that**. It
is a person's command, in manual mode; no tick runs it and no conductor's
prompt names it. It replaces the by-hand start rd#92 needed (2026-10-27): a
copy of `conductorCommand` with its prompt edited, and no lock.

It runs the dispatcher's own start, the one a tick runs on 🟢, and **skips
only the signal's verdict**: the train read fresh and `ready`, no session
open, the train's roles, its Claude account **and that account's gate**
(#1848: a train naming an account the gate holds waits, as on a tick), the
plan check and the make-up comment, the pause, the lock, `--set-state
running`, the tmux session, the start notice and the start comment.
The signal is read first, with `--json` and never `--post`, as a tick reads
it on the account the tick would choose. `--start` **refuses**, writing
nothing:

- a train the signal does not judge: a `draft` (no `ready` train is judged at
  all), or another `ready` train ahead of it in the order. A red Ambulance
  the signal names beside a red train ("the Ambulance … is red too", its
  `also` in `--json`) is judged, and may be started past its own red: it is
  the train that clears red;
- a signal that is 🟢 or 🚑 (a tick starts it: `--kick` for one now), or one
  that cannot be read;
- **G, the go, not ticked**, and **condition 1, a train running** (or a
  `ready` one already started, or an unreadable one): neither is ever started
  past (`NEVER_PAST` in `conductor-start.mjs`);
- a make-up the lint no longer accepts (`plan-lint.mjs --train <N> --json`,
  as `--set-state <N> ready` runs it, #1422);
- the dispatcher paused, or its lock held: one train at a time, whoever
  started it.

What it may start past is the rest: 2 to 6, the Ambulance's A2 and A3. A
start writes, beside the dispatcher's own start comment, **one comment
naming each red condition it started past**, in the signal's words; its log
line in `dispatcher.log` says `by hand (--start)`, and so does a refusal's.
The conductor's prompt says it started on 🔴, and its push "started on red,
by hand". A tick that finds the lock this start took holds everything, as
for any start.

**The start holds the tick's lock** (#1963), `dispatch-tick.lock`, the
one a tick takes, from before its first read to its end. `start()` writes
the dispatcher's lock first, then runs `--set-state running` (up to five
minutes), then opens the tmux session; a tick in that gap would find the
lock with no session and the train still `ready`, release it, and leave
the conductor running unlocked. So `dispatch.sh` runs `--start` under
`flock`, as it runs `--tick`, and never waits: with a tick running,
`--start` reads nothing and starts nothing, prints one line (`not started:
a tick holds …/dispatch-tick.lock; run --start again once it ends`) and
exits **75**, the tick's code for a held lock. A cron tick that comes
while a start runs is skipped as for a running tick ("the previous tick
still runs") and comes again in 20 minutes.

### The Claude account a conductor starts on (#1778)

The windows the gate reads are one Claude account's. **`RT_CLAUDE_ACCOUNTS`**
(#1777; `dispatch.env` or the environment, `main=~/.claude` by default) names
each account and its config folder: `main=~/.claude,family=~/.claude-family`.
With one account, as the first product runs until a second is signed in, **nothing below
happens**: no usage read, no `CLAUDE_CONFIG_DIR`, the start command, the lock
and the comment as they were.

With two or more, each tick, after the pause and **before the signal**:

1. **Only an account signed in is a candidate**: one whose folder has its
   `.credentials.json`, or on macOS whose Keychain item is there (#192,
   `lib/claude-login.mjs`: `Claude Code-credentials` for the home's
   `~/.claude`, `Claude Code-credentials-<the first 8 hex digits of the
   folder's SHA-256>` for another folder, as Claude Code names it; asked by
   its attributes alone). Another is never chosen; the start comment names it
   once, as not signed in. `usage.mjs` reads the token the same way, the file
   first: a Keychain item that is not there reads `usage unreadable: keychain
   item <service> not found (exit 44)`, never what `security` printed.
2. **`usage.mjs --best`** over the signed-in ones (`GATE_USAGE_SOURCE=dispatcher`)
   names the account with both windows over their reserves and the most
   weekly window left over the weekly reserve (section 3; a tie goes to the
   first listed). With none that has room, the account a session with no
   `CLAUDE_CONFIG_DIR` runs on: the one whose folder is the home's `~/.claude`
   (Claude Code's own default, whatever its name), else `main`, else the
   first. Its gate then says WAIT, as it did before there was a choice. The
   gate and the heartbeat read an unset `CLAUDE_CONFIG_DIR` the same way
   (`usage.mjs`'s `unsetAccount`, Gemini on PR #1839). One account signed
   in is the choice without a read.
3. **The signal runs with that account's `CLAUDE_CONFIG_DIR`**, so its gate
   (condition 6) reads that account's windows: with `main` under its weekly
   reserve and `family` above it, the signal says green and the train starts
   on `family`, where `main`'s own gate would have held it red. For `main`,
   the home's `~/.claude`, the variable is **removed** from the signal's
   environment (#1848, Codex C3 on #1845): one the dispatcher's shell or its
   tmux server carries is never inherited.
4. **A train's own `**Claude account:** <name>` line wins** (the owner's line, as
   the model lines: a session never writes it), read with `saidLine` and held
   to the account names' rule. **The signal gates that train on that account**
   (#1848, Codex C2 on #1845): condition 6 asks `gate.sh --check --account
   <name>`, with the train's own weekly window (`Weekly window: ignored`
   honoured, #738), so `main` under its 5-hour reserve does not hold red a
   train that names `family`, whose window has room
   (`rational-trains/train/signal-gate.mjs`; the reason says `the gate on its
   Claude account family says …`). Only an account the start could run on
   is gated so: two or more accounts, the name listed, its folder signed in.
   A name `RT_CLAUDE_ACCOUNTS` does not list, an
   account whose folder has no credentials, or a value the rule refuses
   **starts nothing and is said once** (a comment and a push, as a refused
   model line); the train stays `ready`, nothing is locked. At the start, a
   named account other than the tick's choice is gated once more by the
   dispatcher, `gate.sh --check --account <name>`; anything but `GATE: GO`
   holds the start to the next tick, in the log line alone.
5. **The conductor starts with `CLAUDE_CONFIG_DIR=<its folder>`**, set through
   `env` after the login shell's profile, beside `CLAUDE_CODE_SUBAGENT_MODEL`.
   On the home's `~/.claude` it starts with the variable **unset**,
   `env -u CLAUDE_CONFIG_DIR …` (#1848): Claude Code then reads
   `~/.claude.json`, as every session before, and never an account the
   dispatcher's environment happened to carry. Its developers are subagents in its process, so
   they run on it too, and every gate it and its lanes run picks the account
   by that variable (`usage.mjs`, "else the one whose folder is
   `CLAUDE_CONFIG_DIR`").
6. **It is said everywhere a start is**: the start comment (`On the Claude
   account \`family\` (the most weekly window left (main: 5-hour 80% left,
   weekly 3% left; family: …); #1778)`), its push, the log line, and the lock
   (`account`, `resume`). The name, never the home's path. The comment also
   gives **the command that resumes the conductor by hand on the same
   account**, `CLAUDE_CONFIG_DIR=~/.claude-family claude` (`claude` for
   `main`); a failed start's and a stale lock's report repeat it. The nudge of a
   stalled conductor (#799) asks the gate with `--account` from the lock.
   The conductor's heartbeat keeps its account in its file and says it on its
   line (`; Claude account family`), and the train's status comment adds it
   to its Now: line, both only where there is a choice.

**Signing an account in is the owner's step, once per account, by hand** (never a
train's: it is a login). The folder is a whole Claude Code config folder:
make it, sign in with it, and give it what a conductor needs from `~/.claude`
(the skills, `settings.json`, the auto mode rules), for example by links:

```
mkdir -p ~/.claude-family
cd ~/solution/<product>                      # the primary checkout, where conductors start: trust it once here
CLAUDE_CONFIG_DIR=~/.claude-family claude    # then /login with the second account, and /exit
ln -s ~/.claude/skills ~/.claude-family/skills
ln -s ~/.claude/settings.json ~/.claude-family/settings.json
echo "RT_CLAUDE_ACCOUNTS='main=~/.claude,family=~/.claude-family'" >> ~/.config/rt-train/dispatch.env
node rational-trains/train/usage.mjs --best  # both accounts' figures; a line `? …` for one not signed in
```

Until the line is in `dispatch.env`, the dispatcher starts every conductor
as before. A session's transcripts are kept under its own folder's
`projects/`: a conductor on `family` writes them under `~/.claude-family`, and
`rational-trains/quality/sessions.mjs` reads every account's
([the cost of a car](quality-metrics.md#the-cars-on-the-projects-board-live-since-560), #2863).

### The plan check (#1070)

A train is formed against the `main` of its day and starts days later from
another one. Train 0.5.18 (#940) moved `tools/` under `rational-trains/`, and
two formed trains, #970 and #884, went on naming the old paths in their
`touches` cells; each body carried a sentence asking the conductor to re-read
them, and a sentence is not a check. The harm is not a failing command, which
is loud: it is a car branching from a stale assumption and **writing back what
another train changed**, a revert nobody asked for inside a legitimate PR.

So, on every start, after the pause is read again and **before the lock**, the
tick checks the train's plan against the `origin/main` that `dispatch.sh` has
just fetched (the dispatcher's worktree is at it), and says five things:

1. **How far `main` has moved past the plan.** The train's `Baseline:` line
   (`Baseline: \`origin/main\` = \`<sha>\``, the templates' line): how many
   commits, and how old that commit is.
2. **The planned paths no longer on `main`**, from the plan table's `touches`
   column, each one **moved** (and to where, from git's renames since the
   baseline), **deleted**, or, with no baseline to tell by, **absent**. A car
   none of whose paths is on `main` is named on a line of its own: **its brief
   is re-read before it starts.**
3. **The commit the train branch is cut from**: the one the check read. The
   start comment names it, and the conductor's prompt carries it in full, so a
   later question about what a car was built on has an answer.
4. **The version**: the `**Version:**` line against `versions.mjs next --train`
   from main's `VERSION` (`next --manual` for a number with a fourth part, a
   cart's).
5. **What changed on `main` under each car since the baseline** (#1651): the
   files of its touches whose content differs, and the commits and PRs that
   changed them. The section below has why and how it is read.

**It reports; it never blocks.** A renamed directory must not stop a train,
which would turn a rename into an outage, and a check that cannot run at all
(no git, an unreadable `main`) starts the train with "The plan was not checked"
in its comment and its log line. **A `main` that was not fetched is no base**:
when `dispatch.sh`'s fetch failed (its note on the log line), or a dry run's own
fetch did, the comment says the plan was read against the *local*
`origin/main`, which may be behind, the prompt names no commit, and the
conductor cuts the branch from a freshly fetched `origin/main` as before.

**What counts as stale** is where the care goes, because the failure mode is a
false alarm that teaches conductors to skip the line:
- A path is **on `main`** when any file of main's tree is that path, is under
  it, or ends with it at a folder boundary. The plan tables write shorthand
  (`context/UserContext.js`, a bare `Holdings.js`, `pages/property/**`), and a
  file deep in the app that matches it is not stale. A folder glob is cut at
  its first wildcard; `**` or `*.md` alone names nothing to check.
- A path on **neither `main` nor the baseline** is a file its car will create,
  or a typo: said apart, **never counted as stale**.
- With **no readable `Baseline:` line** (#884 writes "at the start"), a
  missing path is looked for in main's own renames and deletions of the last
  90 days: found, it is moved or deleted; never seen there, it is taken for a
  new file. That history is one rename a commit, so a path moved twice
  (`tools/x.mjs` to `rational-trains/x.mjs`, then to
  `rational-trains/train/x.mjs`) is **followed to where it is on `main` now**,
  through the renames made after each step and never an older one; **a place
  that is gone too is never named** (Codex C7 on #970, #1109): a path renamed
  and then deleted is said deleted, not moved. From a baseline, git's one
  diff joins a chain by itself, and the place it names is on `main` all the
  same.
- Only the plan table is read. Car issues carry no touches line of their own
  today, so there is nothing else to read; when they do, it is one more input
  to the same function.

**What the start comment carries.** A plan with nothing stale reads exactly as
before, **plus one line**:

> **The plan, checked against `origin/main` = `c4795637`**, which the train
> branch is cut from: ✅ all 55 planned paths on main · the baseline
> `7e18f697` is 95 commits and 25 h behind · **Version:** 0.5.19 is
> `versions.mjs next --train` from main's 0.5.18.0.

A stale one gets the same line with ⚠️ and a list (#884's plan, read on
2026-10-16, abridged):

> **The plan, checked against `origin/main` = `c4795637`**, which the train
> branch is cut from: ⚠️ 12 of 55 planned paths are not on main. The train
> starts all the same; the conductor resolves this list before the first car.
> - #874: `tools/train/**` moved to `rational-trains/train/**`
> - #875: `tools/train/release-queue.mjs` moved to `rational-trains/train/release-queue.mjs`
> - 2 paths on neither main nor main's recent history, so a file its car will create, or a typo: …
> - the baseline: no readable `Baseline:` line; a missing path is read against main's renames and deletions of the last 90 days
> - ⚠️ **Version:** says 0.5.20, but `versions.mjs next --train` from main's 0.5.18.0 is 0.5.19.0

The log line gets the same as one clause after `STARTED …`:
`plan vs main c4795637 STALE: 12 planned paths not on main (#860 …, 8 more), …`.

**What the conductor does with the list**, before the first car: it corrects
each stale `touches` cell to the path `main` has now (the list names it), and
re-reads the brief of every car the list names on a line of its own, since its
items were written against code that has moved; a version that disagrees is
re-read with `versions.mjs next` and corrected on the `**Version:**` line. Then
it cuts `train/<Version>` from the commit the comment names. A clean line asks
nothing of it. What changed under the cars, and the make-up read again, ask
for the re-read below.

**`--dry-run` prints the same and starts nothing**, after fetching `main`
itself (it may run from any checkout). It checks the train the signal names
even when the signal is red, and `--dry-run <train>` checks that train too,
whatever its state, a draft included: a stale plan can be seen before the owner's
go. **A start refused before its check** (a conductor already open, a
refused `**Developer model:**` line) still gets its plan checked on a dry
run, once: a train is left to the start's own check only when the start
reached it (Codex C8 on #970, #1109). A real tick that refuses a start checks
nothing.

**One function, the plan as its input.** Point 2 reads paths out of issue text,
and the owner's standing direction (2026-10-15) is no new issue-text parsing for
orchestration. This does not cross it: the check is a warning, and the train
starts whatever it says. `checkPlan(plan, repo)` in
`rational-trains/train/plan-check.mjs` takes the plan as data and reads no
issue body; `planOf(body)` in `dispatch.mjs`, which already reads the train's
body, makes that data from the issue today, so #947's count of body readers
does not rise. When a run's plan moves to a document of its own (#990), that
document is handed in instead.

### What changed under each car, and the re-read (#1651)

The owner, 2026-10-24: *"before a new train starts after the previous one has
arrived, pull the new main: the previous forming may have gone a little
stale."* #1647 was formed against `origin/train/0.5.33` while #1595 was in
its close-out. The close-out's fixes (#1634) then changed
`rational-trains/move/issues.mjs`, `rational-trains/lib/settings.mjs`,
`docs/designs/the-move.md` and `docs/designs/cloud-reviewer.md`, files five of
#1647's cars touch, and #1642's scope with them (it had to reuse the map's code
stripping). The paths did not move, so the plan check said nothing; the make-up
lint had run at the forming and at `ready`, not at the start. It was found by
hand, by diffing `main` against the cars' touches.

**What the check reads.** One diff from the `Baseline:` commit to the fetched
`main` gives the files whose **content** differs (added, modified, retyped). A
car's files are those its touches name, read as the plan check reads a touch
(the path, under it, or ending with it at a folder boundary), and a glob by its
whole pattern: `docs/designs/static-analysis*` never names
`docs/designs/train-dispatcher.md`, which the folder it is cut to would. Then
`git log --no-merges` over the same range, limited to those files, names the
commits that changed each (oldest first), and each commit's PR is the first
`Merge pull request #N` on the way from it to `main` (a car's merge into its
train branch comes before the train's release), or a squash merge's `(#N)`.

**What is never a change under a car**, because the failure mode is the plan
check's: a false alarm that teaches conductors to skip the paragraph.
- A path **only moved or deleted**: point 2 says it as it always did.
- **Release bookkeeping**: the release files the product names
  (`release-files.mjs`: the version file, the manifest, the notes, the
  generated file) and every car's `changelog.d/` fragment.
- A change **the baseline already had**: the diff starts at the baseline, so a
  train formed against a train branch is not shown that branch's own cars again
  when its release merges into `main`; only what landed after (the close-out).
- A change **made and reverted** since: the diff has nothing left of it.
- A merge's own diff: its commits are named instead.

**What the start comment carries.** A train with nothing changed under it reads
exactly as before. Otherwise a paragraph follows the plan's line, one line per
car, read on 2026-10-25 for #1647's plan against `78cf23ca` (the train branch
when it was formed), abridged:

> **What changed on main under 6 cars since the baseline** (`78cf23ca..6b275e19`;
> release bookkeeping left out). The train starts all the same: before the first
> gate the conductor reads each car's diffs …
> - #1641: `docs/designs/the-move.md`, `rational-trains/move/checks.mjs`, `rational-trains/move/issues.mjs`, `rational-trains/move/rehearse.mjs`, by `d9a8e5fe` Close-out #1595 fixes: Codex C1-C5 (#1633) (PR #1634)
> - #1645: `docs/designs/cloud-reviewer.md`, by `d9a8e5fe` Close-out #1595 fixes: Codex C1-C5 (#1633) (PR #1634)

With no readable baseline the paragraph says the changes were **not read**,
never that there were none, and the conductor reads the cars' touched files
against `main` by hand. The log line adds one clause, `main changed under 6
cars since it (#1635 2 files, …)`. The make-up lint's own call of the check
(`makeUpOf`) asks for none of this: it is the start's.

**The make-up, read again.** On the same start, while the train still reads
`ready`, the tick reads the make-up's facts as `makeUpOf` reads them (gh
through its own runner, git through the plan check's repository) and runs
`plan-lint.mjs --stand-in` over them in a child process: `plan-lint.mjs`
imports the dispatcher, so the dispatcher never imports it back, and a lint
that fails costs the comment one sentence, never the tick. The comment gets its
verdict, ✅ ready or ❌ not ready with each ❌ named, or "not read" with the
reason (a main that was not freshly fetched is never read, as the lint's own
command line refuses it, #1451). A plan that could not be checked at all reads
no make-up either: its comment already asks for both by hand.

**The conductor's re-read**, before the first gate
(`rational-trains/instructions/trains.md`, "The re-read at the start", and the
first line of the templates' task list): for each car the paragraph lists, it
reads those diffs against the car's issue. Where its scope, a number or a path
in it moved, the car's issue gets one dated paragraph ("Re-read against `main`
at the start commit: …") and its plan row is corrected; otherwise the train
issue gets one line, "re-read against the start commit: no change in scope".
Each ❌ of the make-up is resolved on the car or in the table. Then the
`Baseline:` line is set to the start commit, so a resumed conductor's next
check measures from there. **Never a reason to stop the train** (#1079): a car
whose plan no longer holds is a fork for the conductor's judgement, the
recommended option taken and written down. `train-groom` says the same for a
train formed while another is still in its close-out: its `Baseline:` is that
train's branch, and this re-read catches the close-out's fixes.

### The roles a conductor starts with (#832)

The owner, 2026-10-12, after #827's conductor ran on Sonnet at medium effort (the
settings said xhigh) and stopped at a dialog: **the conductor on Sonnet 5.5 at
high effort, each car's development on Opus 5.5 at xhigh** (lowered to high by the owner, 2026-11-13, #1103). Until then the
dispatcher started a conductor with no model and no effort, so it ran on the
machine's default of the day, and its lanes inherited it: #777's conductor and
its five lanes on Opus xhigh, #827's on Sonnet medium.

The roles are written **once**, `ROLES` in `rational-trains/train/settings.mjs` (since #1068; `dispatch.mjs` exports it as before), which reads them since #1441 from the system level's file, `rational-trains/settings.defaults.conf`, through the settings loader; `dispatch.env` is the local level over it, and the environment over both:

| role | what sets it | default | changed in `dispatch.env` by |
|---|---|---|---|
| the conductor's model | `--model` on the start command | `claude-sonnet-5-6` | `DISPATCH_CONDUCTOR_MODEL` |
| the conductor's effort | `--effort` on the start command | `high` | `DISPATCH_CONDUCTOR_EFFORT` |
| every subagent's model | `CLAUDE_CODE_SUBAGENT_MODEL` in the conductor's environment | `claude-opus-5-6` | `DISPATCH_SUBAGENT_MODEL` |
| a developer's effort | `effort` on each Agent call, asked for in the start prompt | `high` | `DISPATCH_DEVELOPER_EFFORT` |

These are the system's defaults. The owner's `dispatch.env` has changed three of them
since (2026-10-13: the conductor on `claude-opus-5-5` at `medium`, developers
at `high`), and that is what a conductor starts with. The start comment says
where each came from (#1441): "From: the conductor's model local, its effort
local, the subagents' model system, the developers' effort local", and the
gate's settings step prints `developer effort high (local)` where it printed
`(default)`. So the train templates'
**Models** section names **no value** (#1264): it names the roles and points
to the start comment and the start prompt, which are written from the
configuration at the start, and
`rational-trains/cloud-reviewer/test/train-roles-832.test.mjs` fails a template
that types a model or an effort level back into it.

- **The developers' effort is the one part nothing forces.** Two pilot
  sessions through the owner's hand-made wrapper (#832's comment of 2026-10-12)
  read back from their logs: a subagent is Opus whatever the conductor asks
  (the variable forces it), and inherits the conductor's `high` unless the
  Agent call passes `effort`. No variable exists for a subagent's effort in
  Claude Code 2.1.296, so the start prompt and the templates' **Models**
  section ask for `effort` on every such call, at the level the start prompt
  and the gate name.
- **A car's own level wins** (#839; the owner, 2026-10-12: "the level can be
  changed for each task; when planning, state the level you recommend"). Since
  #989 it is a head line on the **car's own issue**, `**Developer effort:**
  xhigh`, read by `rational-trains/train/settings.mjs` and printed by the gate at the
  car's start; the conductor passes it as `effort` on that car's Agent call,
  and no line means the default above. The plan table's `developer effort`
  column is generated from the car issues
  ([Train lanes](train-lanes.md#a-cars-settings-live-on-the-car-a-trains-models-on-the-train-989)).
  The start prompt says so: "the **Developer effort:** line on the car issue,
  which the gate prints at the start of each car, wins over this default"
  (worded without an apostrophe, which the dry run's shell quoting would
  mangle). The model stays forced.
- **A train's own models win over the table above, for that train** (#989;
  the owner, 2026-10-14: "создавай таски для переключения моделей для поезда").
  The train issue may carry `**Conductor model:**` and `**Developer model:**`
  head lines, the value alone on each. At the start the dispatcher reads them
  from the issue it already reads for its State line, and starts the conductor
  with `--model <Conductor model>` and `CLAUDE_CODE_SUBAGENT_MODEL=<Developer
  model>` in place of the configuration's; the start comment names the line
  each came from ("its subagents on `claude-opus-5-5` (#988's **Developer
  model:** line)"). Decisions live in issues, configuration lives in files:
  the line is a decision for one train, `dispatch.env` the machine's standing
  configuration. **The model is still never chosen per car**: the variable
  forces one model on every subagent, so it is the train's.
- **A line the allowlist refuses starts nothing** (#989). The values reach the
  start command, and an issue body is editable by anyone with access to the
  repository, so a train's lines pass the same list as `dispatch.env`'s
  values: a model name with no space and nothing a flag could be read from.
  A typo in `dispatch.env` or a `DISPATCH_*` variable starts nothing either,
  since #1441 (it fell back to the default and said so before): the settings
  loader refuses it and the tick stops with its `FAILED` line naming the file
  and the line, every tick, until it is fixed. An issue's refused line **does
  not start the train**:
  `not started: #N's Conductor model line says "opus 5", not allowed`, the
  train stays `ready` with no lock taken, and the issue and the notify channel
  hear it **once**, naming the line and what it takes. The next tick starts
  it once the line is fixed.
- **The owner's wrapper wins over a train's developer model.** A wrapper in
  `DISPATCH_CLAUDE` that exports `CLAUDE_CODE_SUBAGENT_MODEL` itself (his
  `~/bin/claude-conductor` does) overrides the variable the dispatcher passes.
  The gate catches it at the train's first car: it compares the train's
  `**Developer model:**` line with `CLAUDE_CODE_SUBAGENT_MODEL` in the
  conductor's own environment and says `GATE: STOP` when they differ, rather
  than let every car run on another model with nothing to say so. Without a
  line nothing is compared. The `--model` flag is appended after the
  wrapper's own, so a `**Conductor model:**` line always reaches the start.
- **The conductor's effort is a flag, not a variable**, so the review runs it
  starts (`claude -p` in `claude-pr.mjs`) keep their own model and effort.
- **The variable reaches every subagent the conductor starts**, a search
  helper as much as a developer: the templates say to keep those few.
- **An override must be what the CLI takes**: an effort among `low`, `medium`,
  `high`, `xhigh`, `max`, a model name without spaces or a leading dash. The
  CLI itself ignores an unknown effort with a warning nobody reads in a
  detached pane, and runs at its default; the dispatcher instead refuses the
  value, naming the variable and where it was set, and starts no conductor
  until it is corrected. An empty variable is unset.
- **The start comment says what the conductor runs on** ("By role: the
  conductor on `claude-sonnet-5-6` at `high` effort, its subagents on
  `claude-opus-5-6`, developers asked for `high`"), and the conductor's
  session log shows it: each turn line of
  `~/.claude/projects/<the checkout's slug>/<session>.jsonl` carries `model`
  and `perTurnEffort`, and a developer's log is under
  `<session>/subagents/agent-<id>.jsonl`. The retrospective reads them back
  (the close-out's step 8).
- **The owner's wrapper is no longer needed.** On 2026-10-12 he set the roles by
  hand: `~/bin/claude-conductor` (the flags and the variable) and
  `DISPATCH_CLAUDE=<home>/bin/claude-conductor` in `dispatch.env`. With
  that line still there, the wrapper's flags and the dispatcher's are the same
  values, and nothing changes; deleting the line (his step, never a train's)
  leaves the roles to the repository alone.

### The lock, a stale lock, the pause

- **The lock** is `~/.rational-trains/dispatch-lock.json`: the train, its session, its
  light, when. It is released only by a tick that finds its train no longer
  `running`, or by `--unlock`.
- **A stale lock** (its train `running`, its session gone: a crash, a WSL
  restart, a conductor that exited) is **reported, never replaced**: a line in
  the log every tick, and **once** a comment on the train and the watchdog's
  channel, `WATCHDOG_NOTIFY_CMD` (the push to the phone, #984). The notice
  says **when the conductor was last seen**: its last heartbeat's time, how
  long ago, and the beat's own line ("last seen at 2026-10-14 01:27 UTC, 6 h
  02 min ago (its last heartbeat: "2 of 5 done; in progress: #963 (lane 1)")");
  a heartbeat older than the lock is an earlier run's and is not taken for it.
  A report no channel took is tried again on the next tick. It is said on the
  tick that first finds it, not one tick later: the lock and the conductor's
  session are made in one tick under its `flock`, so no tick sees one without
  the other while a start is under way, and waiting a tick would buy only 20
  minutes of silence. On #702's night the notice was right within minutes and
  reached nobody, because the channel was empty (#984). Nothing starts while it stands. Resume the train with
  `rational-trains/train/dispatch.sh --resume-train <train>` (below), which
  the notice names wherever the lock holds a record it can replay (a lock
  from before #2257 still says "Resume #N by hand"); the lock frees itself
  when the train arrives. If the train has stopped for good:
  `rational-trains/train/dispatch.sh --unlock`, which refuses while the
  session is still open. The notice says why the dispatcher did not resume it
  (`Not resumed (#2257): …`, below).
- **A dead conductor resumes with one command** (#2376): on rational-delivery's
  train #217 (2026-12-11) a conductor died with no restart, the tick rightly
  left it to a person, and the train stood 5 h at night and 2.5 h by day
  while someone rebuilt the dispatcher's launch by hand. `dispatch.sh
  --resume-train <train>` is that person's one command (`resumeTrain()`,
  `train/conductor-start.mjs`). It runs under the tick's lock, as `--start`
  does, and refuses, each with its reason and nothing written: a train that
  does not read `running`; a conductor that is alive (its tmux session open)
  or that tmux could not be asked about; a lock that is another train's, or
  none (`--unlock` took the record with it); a start not finished (#1990);
  a heartbeat written after the loss (after the tick marked the lock `gone`,
  or in a boot after its last launch's), which says a conductor resumed
  outside tmux is at work, and then the stale lock's notice and `--start` do
  not name the command either; and a lock whose record cannot be replayed
  (none, before #2257, incomplete, or its folder gone), where the train is
  resumed by hand as before. A pause does not stop it: the pause holds the
  dispatcher's ticks, and this is a person's command. Past
  them it does what a resume after a restart does (#2257, below): it writes
  `resumedAt` and `resumedBoot` into the lock and lifts its `gone` mark, so a
  later host restart is resumed by the tick again, then launches the
  record's `argv` with `--resume`, the start's `CLAUDE_CONFIG_DIR`, and the
  resume's prompt, which says a person resumed it and that it is no fresh
  start: the train branch is not recreated, a merged car is not redone, the
  train is not moved again and the start's notice and comment are not
  repeated. Since the host did not restart, it also says a lane or a command
  may still run, and asks it to look for each lane's process group and its
  worktree's processes before it starts that lane again. It posts one comment on the train ("🔁 **#N's conductor was
  resumed by hand** …"), writes one `conductor_resumed` row (its detail
  begins `by hand`), and pushes "#N resumed by hand (--resume-train)". A
  session that does not stay up is marked `gone` and said, and the command
  exits 1. `--start <train>` on a running train whose lock it holds and whose
  conductor is gone names the command too. **The tick and the watchdog never
  resume a dead conductor on their own** (the owner's go, 2026-12-13): only a
  host restart's loss is the tick's (#2257), under any `RT_AUTOPILOT`.
- **A conductor lost to a host restart is resumed** (#2257): on 2026-12-09 and
  2026-12-11 a Windows Update rebooted the laptop, WSL died with both
  conductors, and the trains stood 2 to 3 h until the owner resumed them by
  hand. A deployment on one machine is a supported path, so it survives a
  reboot by itself.
  - **The recovery record.** Every start names its Claude session
    (`--session-id <uuid>`) and writes, beside the lock's other fields, a
    versioned `recovery` record (`recoveryOf()`, `train/conductor-start.mjs`):
    `v` (1), `host` (`claude`), the `session`, the folder it started in
    (`dir`), its Claude `account` and `profile` (the config folder), the
    `CLAUDE_CONFIG_DIR` a start with no account chosen `inherited` (null for
    none), the host's `boot` id (`/proc/sys/kernel/random/boot_id`, macOS's boot session,
    `bootIdOf()`), and `argv`, the start's whole tmux launch but its prompt.
    A dry run draws no session, so its command line names none.
  - **When it resumes.** On a tick that finds the train `running` and its
    session gone, `lostWhy()` resumes it only when the record is complete,
    the boot id reads and differs from the boot of its last launch (its
    start's, or its last resume's), no tick has marked it gone before, and
    its folder is still there. Then `resumeLost()` writes `resumedAt` and
    `resumedBoot` into the lock first, and launches `argv` again with
    `--session-id` turned into `--resume` and the resume's prompt, and hands
    tmux the start's own `CLAUDE_CONFIG_DIR` (the value it `inherited`, or
    none), never the resuming tick's: the login shell is left to set its own,
    as it did at the start (`resumeEnv()`). The resume's prompt,
    `prompts/conductor/resume.txt`, says it is not a fresh start and asks it
    to arm the doorbell and the heartbeat again and to look in each lost
    lane's worktree. No account is
    chosen again, no checkout moves and main is not read: the record is the
    whole launch, so an account's settings or main changed since are not
    seen. It posts one comment on the train ("🔁 **The dispatcher resumed
    #N's conductor after a host restart** … down N min"), writes one
    `train_events` row, stage `conductor_resumed` (the detail: how long down,
    the Claude session, the tmux session), and pushes "#N resumed after a
    host restart, down N min". Down is from its last sign of life: its
    latest heartbeat, start or resume.
  - **When it does not.** A session gone in the boot it was launched in is a
    crash, for a person: the stale lock's notice stands, and the lock is
    marked `gone`, so no later restart resumes it either. So is a second
    loss after a resume in the same boot (one resume a boot), and a resume
    whose session does not stay up ("Its one resume in this boot … did not
    stay up"), reported once and marked `gone` at once, so a reboot before
    the next tick does not replay it. A lock with no record of this version (a
    start before #2257), an incomplete one, an unreadable boot id or a
    folder gone keeps today's notice, untouched. A heartbeat of this run
    written in this boot (its `clock.bootId`, `heartbeat.mjs`) means a person
    resumed the conductor by hand, outside tmux: no second conductor is
    started beside it. A pause during the tick
    resumes nothing and reports nothing.
  - **The contract a cluster adapter implements** (the move of whole trains
    to a cluster, step by step): `gone`, whether the conductor's session is there
    (`sessionAlive()` here); `why`, whether that loss is the host's restart,
    resumed, or anything else, a person's (`lostWhy()`); and `resume`, the
    start's own launch with its session named again (`resumeArgs()`). The
    record carries the host's name, so another host's record is never
    replayed here.
- **`DISPATCH_STATE_DIR`** moves these files (the lock, the pause, the tick
  lock and `dispatch-state.json`), and nothing else: the dispatcher reads a
  conductor's heartbeat where `heartbeat.mjs` writes it, `~/.rational-trains`
  (`beat-file.mjs`), whatever the variable says (#882). The conductor never
  reads it, so a dispatcher that followed it looked for heartbeats where none
  are written.
- **The pause** is `~/.rational-trains/dispatch-paused.json`, with its time and reason.
  `--pause` and `--resume` are logged. A pause stops the dispatcher only; a
  conductor already running goes on, its push requests still taken by the
  paused tick (#2524). A pause that lands while a tick is under
  way stops that tick's start: it is read at the tick's start and again right
  before the lock (#727).
- **One tick at a time:** `flock` on `~/.rational-trains/dispatch-tick.lock`, taken
  **before** the worktree moves, so a tick still running keeps its files. A
  tick that finds the previous one still running logs `skipped` and stops. The
  lock is held by `flock -o` itself, never by a child, so the tmux server a
  start forks cannot hold it for as long as the conductor runs.
- **On macOS** (#188), which ships no `flock(1)`, `lib/lock.mjs` takes its
  place: `dispatch.sh` asks `node lib/platform.mjs --name` once and runs its
  two lock lines through `node lib/lock.mjs` with the same flags, and the
  release queue builds its wait run from `lockCommand()`. The lock is
  `open(2)` with `O_EXLOCK`, the same `flock(2)` lock on an open file: the
  kernel frees it when the file is closed or the process dies, and no stale
  file is left. Linux keeps `flock(1)`, its command lines byte for byte. The
  one difference: the lock belongs to the wrapper, which waits for its
  command, and its fd is opened close-on-exec, so `-o` is always on. Where
  `flock` without `-o` (the release queue's) lets the command inherit the
  lock, a `kill -9` of the wrapper alone frees it on macOS while the command
  still runs. `RT_PLATFORM_STANDIN=darwin` runs the macOS wiring over Linux's
  real lock, for tests only.

### Two dispatchers on one machine (#1636)

A second deployment on this machine (plan A′ on #1079: `rational-delivery`,
then `rational-trains` itself) runs a dispatcher of its own, from its own
repository. Before #1636 the two would have shared every piece of the
dispatcher's machine state: one lock would have held the other's trains, and
since two repositories' train numbers can be equal, `train-708` on one tmux
socket, or `heartbeat-708.json`, would have read as the other's conductor
alive. So each name below takes the deployment's, **`RT_DEPLOYMENT`**
([above](#two-deployments-one-bucket-1635)), set in that deployment's own
`rational-trains.env` (cron passes no `RT_*` variable, so the file is where
a dispatcher finds it; a kicked tick passes one set in the environment on).

| what | the first deployment, the first product's (unset: as before, byte for byte, but the state folder's root, below) | a named deployment |
|---|---|---|
| the state folder: the dispatcher's lock, pause, state and tick lock, the doorbell, the heartbeats and lanes files, the host clock and its sleeps, the signal's `train-signal.json`, the gate's `gate-waits/` | `~/.rational-trains` | `~/.rational-trains/deployments/<deployment>` |
| the tmux socket the conductors run on, and the start comment's attach line | `rt-trains` | `rt-trains-<deployment>`, a tmux server of its own |
| the Remote Control name and the tmux window's title, also in the start comment and push (#658: `remoteName`, `viewName` in `lib/files.mjs`) | `🚅 #N` | `🚅 #N <display name> (<deployment>)`, or `🚅 #N <deployment>` where the two agree or no display name is set |
| the dispatcher's worktree | `../rt-dispatcher` | `../rt-dispatcher-<deployment>` |
| its log and cron log | `dispatcher.log`, `dispatcher.cron.log` | `dispatcher-<deployment>.log`, `dispatcher-<deployment>.cron.log` |
| the crontab line's tag | `# #706 train dispatcher` | `# #706 train dispatcher, deployment <deployment>` |
| the watchdog's units | `rt-train-watchdog.service`, `.timer` | `rt-train-watchdog@<deployment>.service`, `.timer` |
| the machine-local caches (#1637, #453: `cacheDir` in `lib/files.mjs`) | `~/.cache/rt-<what>` | `~/.cache/rt-<what>-<deployment>` |
| the dispatcher's settings file in `~/.config/rt-train/` (#1637, `localFilesOf` in `lib/settings.mjs`) | `dispatch.env` | `dispatch-<deployment>.env`; `notify.env` stays shared |
| a push's title (#1637, #596, #470: `notify.sh`, given `RT_SYSTEM_NAME` and `RT_DEPLOYMENT` by the dispatcher and the gate, `RT_SYSTEM_NAME` by the watchdog from the heartbeat) | `<display name> trains` (`RT_SYSTEM_NAME`; a name beyond printable ASCII goes as an RFC 2047 word, which ntfy decodes, #1823), else `<repository> trains`, or `trains` with no repository | `<display name> trains`, else `<deployment> trains` |
| the cloud test report's heading, the quality dashboard's name (#1637, #470: `shownName`) | `<display name> tests`, `<display name> quality`, else the repository's name | `<display name> tests`, `<display name> quality`, else the deployment's name |
| train-watch's socket, beats and header (#1637, #658: `files.mjs --view-name`) | `rt-trains`, `~/.rational-trains`, `train #N` | `rt-trains-<deployment>`, `~/.rational-trains/deployments/<deployment>`, `<display name> (<deployment>) · train #N`, one name where the two agree |
| the board the signal reads and sets (#1669, `boardId` in `train/board-id.mjs`, which `signal.mjs` reads and writes the board through): the vehicles' query, `--set-state`, putting an issue on the board, `--ensure-field` | its own, `gh project view <RT_BOARD_NUMBER> --owner <RT_REPO_OWNER>` once per process (#470: no pinned board) | the same |
| `GH_REPO` on the conductor's start line and in the tick's process (#1669) | the first product's repository | its `RT_REPO_OWNER/RT_REPO_NAME` |

- **One place builds each name**: `rational-trains/lib/files.mjs`
  (`stateDir`, `named`, `deploymentOf`), which `dispatch.mjs`'s `config`,
  `beat-file.mjs` (and through it `heartbeat.mjs`), `signal.mjs`,
  `gate-row.mjs` and `host-clock.mjs` read; the socket is that file's
  `socketOf`, which `dispatch.mjs`, `conductor-pane.mjs` and `conductorOf`
  read. `dispatch.sh` asks `node rational-trains/lib/files.mjs --deployment`
  before it names its tick lock, log and worktree, and builds the same names
  (a test holds the two to each other). The installed watchdog imports
  nothing, so it keeps a copy of the rule and reads `RT_DEPLOYMENT` from its
  unit.
- **A name the settings loader refuses is never the first deployment's**: the
  dispatcher's files cannot be named, so the tick, `--status` and the rest
  stop with the loader's words; `dispatch.sh` logs `refused: this
  deployment's name could not be read …: nothing run`; the gate keeps no wait;
  `conductorOf` answers "unknown"; the watchdog reads nothing. One case keeps
  the first deployment's names on purpose: when `dispatch.sh` cannot ask at
  all (the worktree's code broken), so the first product's tick still moves to
  `origin/main` and mends itself, as before; a second deployment's worktree is
  then not the one expected, and its tick refuses.
- **The usage cache stays shared, on purpose**:
  `~/.rational-trains/usage-cache.json` is the reading of the 5-hour and weekly
  windows, which are the one subscription's whichever deployment's gate reads
  them (`usage.mjs`).
- **The release queue's lock is per repository and target** (#2824,
  `train/release-lock.mjs`). It protects one branch's order: the queue brings
  the target in, tests that tree and merges, so two releases into one branch
  of one repository never interleave. Releases into two repositories, or into
  two branches of one, run side by side.
  - **The file** is `release-<owner>-<repo>-<target>-<digest>.lock` in the
    state root, its holder's note beside it with `.json`. The deployment's name
    is not in it, so two deployments of one repository share it.
  - **A train's own release holds two**: `main`'s, then its train branch's,
    since a car merged into that branch meanwhile would change the tree under
    test. A car's release holds its train branch's alone.
  - **Beside an older release.** A queue from before #2824 knows
    `release.lock` alone and takes it exclusively. A new one holds it too, but
    shared, for as long as it runs: new ones never wait on each other there,
    an older one and a new one still run one after the other, and
    `--what-runs` sees a release as before. An older queue starts only once no
    new one runs, so on a busy machine it can reach its wait's limit (exit 75,
    nothing released): run it again.
  - **The order is the same in every queue**: the target's lock, the train
    branch's, then `release.lock`. So two never wait on each other in a ring.
    One limit, `--wait`, covers all three, and the wait's line says which one
    it waits for and who holds it.
  - **This changed the owner's decision** on the go of train #1647 (#1637,
    option 1), which kept one lock for the machine so that two repositories'
    releases would not compete for it, for the Google Cloud project and for
    GitHub's limits. Lanes already run their tests side by side, and a run on
    this machine has its own one-at-a-time slot (`ci/local-run.sh`). On
    2026-12-27 a release waited behind another product's for nothing, and the
    owner asked for this. How many releases run at once has no limit.
- **The state folder is the system's own, `~/.rational-trains`** (#110), no
  longer gstack's `~/.gstack`, which is gstack's own clone on a machine that
  has it. Where an older system kept its state in `~/.gstack` (one of
  `LEGACY_MARKS`, `release.lock`, `dispatch-tick.lock` or `deployments/`, is
  there and no link), every checkout of the system, the
  installed watchdog and both shell scripts keep using it (`stateRoot` in
  `lib/files.mjs`, copied in `watchdog.mjs`, `dispatch.sh` and `train-watch`,
  a test holding the copies equal), so a deployment that updates first changes
  nothing for the others. **The move is one command, once per machine:**
  `node rational-trains/lib/files.mjs --move-state`, run once every
  deployment on the machine runs a system that has it (each one's `main`, so
  its dispatcher's worktree too) and the watchdog is reinstalled from it (its
  `install` lines, [Train lanes §7](/docs/designs/train-lanes.md)), when no
  train and no release runs: it refuses while any deployment's
  `dispatch-lock.json` is there or a release holds the lock. **It holds every
  deployment's tick lock for the whole move** (#163), the first's
  `dispatch-tick.lock` and each one's under `deployments/`, taken before it
  looks for a running train and refused while a tick holds one, so a start
  caught between reading its paths and writing `dispatch-lock.json` cannot
  leave that lock behind at the old name. **And it refuses an older writer
  it can name** (#163): each `dispatch.sh` the crontab's `# #706 train
  dispatcher` lines run and each installed watchdog copy under
  `~/.local/lib/rt-train/` that does not know `~/.rational-trains` yet is
  listed, and nothing moves until each is updated. A checkout it cannot find
  (a conductor's or a lane's worktree of an older `main`) stays the person's
  to stop first. It moves only
  the system's names (`OWN_STATE`: the heartbeats, lanes, doorbells, the
  dispatcher's files, the host clock, the signal, the snapshot, the inputs,
  the usage cache, the SQLite journal (`journal.db` with its `-wal` and
  `-shm`), `gate-waits/`, `lane-briefs/` and every deployment's folder under
  `deployments/`) and leaves a link at each old name. A named deployment's
  folder moves whole, so its link carries reads and writes alike; a link to
  one of the root's files carries an older checkout's reads only, since a
  write by rename or a delete replaces the link itself, which is why every
  checkout that writes must run this system first. **Each file turns in one
  step** (#163), `release.lock` and `dispatch-tick.lock` among them: first a
  hard link, so the new name is the same file, then a link swapped in at
  the old name by a rename, so the old name is never missing and **there is
  never a second lock**: an older release or tick after the move takes the
  one both names reach. The folders move after the files, by a rename and
  then a link, and `deployments/` goes last. In its gap every other mark is
  already a link, so a reader there finds the new root. A machine that never ran an older
  system starts in `~/.rational-trains` and has nothing to move.
- **What a person reads says which deployment** (#1637). Every push's title
  leads with the name (`notify.sh`: through the settings loader in a
  checkout; the installed copy from `RT_DEPLOYMENT` in its unit's
  environment, and a value that is not a name never reaches the header). The
  cloud test report's heading and the quality dashboard's name come from
  `shownName` in `lib/settings.mjs`. `train-watch` asks `files.mjs
  --deployment` as `dispatch.sh` does: it follows that deployment's socket
  and heartbeats and puts the name in its header; a refused name shows
  nothing (exit 1), never the first product's trains as another's (known issue #1659,
  PR #1657 AK1).
- **A deployment's own settings file** (#1637): the roles, the claude command
  and the gate's reserves in `dispatch.env` are one dispatcher's, so a named
  deployment reads `~/.config/rt-train/dispatch-<deployment>.env` in its
  place (the name found where only it may be set: the environment, else the
  checkout's `rational-trains.env`). `notify.env`, the one phone's push
  channel, every deployment reads. A refused name reads neither dispatch file.
- **`--install` of a second deployment** adds its own line beside the first product's
  and makes its own worktree; every reader of the crontab (`--install`,
  `--uninstall`, `--status`, `--kick`) takes only its own deployment's line
  (`ownLine`): the second's tag carries the first's words, so a match by
  those words alone would have taken it. The first product's line, installed before
  #1636, is the first product's as it stands, and is never rewritten.

### A train released, never arrived (#1013)

A `running` train arrives on two signals from two actors: its board **Status
Done**, which `prod-verify.mjs` sets when production serves the release, and a
comment opening with **`## Retrospective`**, which its conductor writes last.
If either never comes, the train is `running` for ever and every train behind
it is red. The likeliest way to lose one is #964's accident: a conductor that
dies after the release and before its retrospective. The stale lock (above)
says that the conductor is gone; it does not say that the one thing missing is
the retrospective, and a train started by hand holds no lock at all. The
watchdog says nothing either: it watches cars In Progress, and a released
train's cars are Done.

So the signal's own tick (`signal.mjs --post`, every dispatcher tick) says it,
**once**, when all of this holds:

- the train is `running`, its board Status is **Done**, and no comment opens
  with `## Retrospective` (a train whose comments could not be read is red for
  that, and raises nothing: which signal is missing is not known);
- it was released **more than one tick ago** (20 minutes): the time the board's
  Status was set to Done (its `updatedAt`, read in the signal's one query), or,
  when the board gives none, the first tick that saw it released;
- **no conductor is alive**: no tmux session `train-N` on the dispatcher's
  socket, and no heartbeat in the last 25 minutes (a conductor started by hand
  has no session, but beats). A tmux that cannot be asked, with no fresh beat,
  raises nothing and says so in the cron log.

The notice is **a comment on the train** (`<!-- train-signal:stalled -->`,
edited in place) and **the push** (`WATCHDOG_NOTIFY_CMD`, [The push
channel](train-lanes.md#the-push-channel-984)), headed "Train signal:" where
the stale lock's is "Train dispatcher:". It names the train, how long ago it
was released, each signal with ✅ or ❌, the conductor's last trace, and **the
one action that unblocks it**: *resume a session from the train issue and write
its `## Retrospective`*. It is remembered (`~/.rational-trains/train-signal.json`,
`stalls`, beside the idle notice) only when a channel took it, so a notice no
channel took is tried again; after that the cron log says it each tick and the
phone does not hear it again, even if a conductor comes back and dies again
before the retrospective. The memory goes when the train arrives. The planted
state (Done, no retrospective, no tmux session, no heartbeat) is held by
`rational-trains/cloud-reviewer/test/arrival-stall-1013.test.mjs`, through the real
`notify.sh` with `curl` stood in.

**A train with its retrospective and no Done** (prod-verify never ran) is not
in this alarm: by the time a conductor writes the retrospective it has run the
close-out, and the next train's red line names the missing Done. Nor is a
released train whose conductor is alive but idle without a retrospective: the
nudge and the question watch above are for a live one.

### The conductor kicks the next tick (#1013)

The dispatcher polls every 20 minutes, so a retrospective posted at 01:05 waited
until 01:24, and a night of five trains could lose an hour and a half with the
road free. So the conductor, **right after posting its retrospective**, runs

```bash
../rt-dispatcher/rational-trains/train/dispatch.sh --kick <train>     # from the primary checkout
```

and the next train starts within a minute. The 20-minute timer stays, as the
safety net it should be.

- **It runs the dispatcher's own tick**, the very one cron's line runs: the
  `rt-dispatcher` worktree moved to `origin/main`, the tick lock, the log
  line. Never a second dispatcher, never the code of the checkout that asked.
- **In the background and in cron's environment** (`HOME`, `LOGNAME`,
  `SHELL=/bin/sh`, and the `PATH` the installed schedule runs with
  ([below](#the-schedule-follows-what-the-worktree-holds-2765), #2801): the
  crontab's, else `/usr/bin:/bin`; on macOS the LaunchAgent's, else `jobEnv`'s,
  the node folder first after `~/.local/bin`, #332; `dispatch.sh` sets the rest and the
  tick reads `dispatch.env` through the settings loader, as under cron). The conductor does not wait for it, and its
  own session's variables (`CLAUDECODE`, `TMUX`) do not reach a tmux server the
  tick starts, and through it the next conductor. Only the `DISPATCH_*` values
  pass.
- **It waits for a tick already running** (`DISPATCH_TICK_WAIT`, up to 15
  minutes) where cron's skips: that tick may have read the train before its
  retrospective. Its log line ends `kicked by #<train>'s conductor after its
  retrospective (#1013)`.
- **The tick kicks one too** (#1781): a tick that frees the lock with a train
  to start kicks the next tick the same way, so the activation runs between
  the two trains; that tick's line ends `kicked by the tick that freed #M's
  lock, to run the activation before #N starts (#1781)`
  ([Which code a tick runs](#which-code-a-tick-runs)).
- **Paused, it runs nothing**; not installed (no crontab line), or with no
  `rt-dispatcher` worktree, it says so and runs nothing. A kick needs no
  permission a tick does not already have, and installs nothing.
- **In a pinned product it starts `rt tick --checkout <worktree>`** (#2763), so a
  missing `rational-trains/` no longer refuses the kick: that command lays it
  ([What `rt tick` does](#what-rt-tick-does-2763)). It takes the launcher under
  either of its names, `rt` or `rational-trains`, and never another program
  named `rt`. With no launcher, or one that finds no Node on the kick's `PATH`
  (#2801, the check the schedule makes), it starts the worktree's `dispatch.sh`
  where that is there, and otherwise says what the launcher lacks and its cure. A
  product with a committed copy starts `dispatch.sh`, as before.
- **A forming train's go is read first** (#1855): `--kick <train>` for a
  train the journal's trains hold as draft or ready runs the go's refresh
  before the tick ([the go just given](#a-go-just-given-is-read-into-the-journal-first-1855))
  and adds its verdict to its line; any other train, or the journal off,
  kicks as before. `--kick --wait` runs the tick in the foreground and
  answers with its line, exit 1 when it failed, ran none (paused), or ended
  with no configuration run saved during the wait (`go-config.json`: a
  skipped tick, or an ingestion that could not read GitHub or the journal).

This, and the alarm above, are **a bridge, not the fix**: #940 ("One Journal")
makes "arrived" one event written by whoever closes the last step, and the next
train starts on that event. Until then the two signals are named in one place,
`rational-trains/train/arrival.mjs`, for #940 to repoint.

### A conductor ends with its train (#779)

**Why.** A conductor's session used to stay open after its train arrived, and
went on receiving every message from the other sessions. Each one found it
cold: the cache expired and the whole long context was rewritten, on every
wake. After their own trains had arrived, the conductors spent more than their
whole orchestration inside the train had cost, woken one message at a time
long after the cache had gone. The other half of the fix is that a car's merge
is no longer announced at all
(Release Process, the first product's page `release-process.md`).

**The rule.** At every tick, after the lock and before a start, the dispatcher
looks at **every session named `train-N` on its own socket**, `rt-trains`,
the conductors of trains that arrived before this rule too. It closes one
(`tmux -L rt-trains kill-session -t =train-N`) only when all of this holds:

1. **Its train is over:** the train's State line, read fresh the way the lock
   reads it, says `arrived` or `closed`. `running`, `ready` and `draft` close
   nothing, however long the session has been silent: a conductor waiting for
   the 5-hour window is silent for hours and is at work, **provided it keeps its heartbeat**: a
   conductor that waits on the gate beats every 15-20 minutes, and one that
   is silent and beatless is stalled, which is not this rule's business (it
   closes nothing) but the nudge's (below).
2. **Nobody is attached** to the session with a tmux client
   (`#{session_attached}` is 0).
3. **It is idle: it has written nothing for 15 minutes.** The time is tmux's
   own, `#{window_activity}`, the last output in a window; every window of the
   session is read and the newest counts. A working Claude redraws its screen
   all the time, so silence is the sign that it is not working. Change the 15
   with `DISPATCH_IDLE_MINUTES` in `~/.config/rt-train/dispatch.env`: whole
   minutes from one up; anything else stops the tick with its `FAILED` line
   naming the file and the line (#1441: never the 15 in its place). The 15 is
   the system's default, in `rational-trains/settings.defaults.conf`.

### What the owner reads in a conductor's pane (#828)

`tmux -L rt-trains attach -t train-<N>` shows the conductor's own task list:
the cars and the close-out stages, the current one marked, a wait with its time.
It does not show a lane's list (its [developer](../glossary.md#developer) is a subagent with its own session; the
conductor keeps one line per lane), and it is a view only: the train issue is the
record. [Train lanes](train-lanes.md#the-conductors-task-list-828) has the rule.

### train-watch: the view from outside (#971)

#### The command to watch a train (#111)

With two deployments on one machine, which `train-watch` to run, and from
where, was no longer obvious (the owner, 2026-11-02, starting #107): one run from a
product's stale checkout reads stale code, and each deployment has its own
tmux socket. So every train started or formed names the exact command, built
from **this deployment's** paths (`watchSaid` in `rational-trains/train/arrival.mjs`):

- the watch line, `RT_DEPLOYMENT=<the deployment> <the dispatcher's worktree>/rational-trains/train/watch/train-watch <N>`
  (the dispatcher's worktree is always at `origin/main`): the first product's
  `RT_DEPLOYMENT= ../rt-dispatcher/rational-trains/train/watch/train-watch <N>`, the
  system repository's `RT_DEPLOYMENT=rational-trains ../rt-dispatcher-rational-trains/train/watch/train-watch <N>`,
  written as absolute paths. The deployment is pinned (#163): `train-watch`
  asks `files.mjs --deployment`, where the environment wins, so a shell that
  exports another deployment's `RT_DEPLOYMENT` would read that one's socket
  and state; empty is the first deployment's, its checkout naming none;
- the attach line, `tmux -L <the deployment's socket> attach -t train-<N>`,
  with "leave with Ctrl+b, then d; Ctrl+C interrupts the conductor".

Both are in the dispatcher's start comment and its start push, and are the last
lines `signal.mjs --set-state <N> ready` prints once the move is recorded
(`moveSaid` in `rational-trains/train/signal-journal.mjs`, #2616; no other state
and no refused move prints them);
`node rational-trains/train/watch-command.mjs <N>` prints them, for
`train-groom`'s go question (step 7) and anyone else. **`train-watch -l`**
lists every deployment's train windows on the machine, each with both lines,
the watch line pinned the same way:
it reads the deployments from the crontab's dispatcher lines (`# #706 train
dispatcher[, deployment <name>]`, each naming its worktree's `dispatch.sh`,
its `%` written `\%` for cron and read back as `%`, #163)
and asks each one's socket; with no line installed, it lists its own
deployment's. Held by `rational-trains/cloud-reviewer/test/watch-command-111.test.mjs`.

`train-watch` is the owner's always-open status window (`tw` opens it in a tmux
session of its own, on this machine or over SSH from the phone). It reads and
never types. Until #971 it lived only in `~/bin`, with no test; it is now
`rational-trains/train/watch/` (the view and its helpers, `train-status-brief.mjs`,
`train-cost.mjs`, `train-closeout.mjs` and, since #1012, `train-bar.mjs`), held by
`rational-trains/cloud-reviewer/test/train-watch-971.test.mjs` and `train-bar-1012.test.mjs`.

**Quiet while no one looks (#2259).** Always open, the three views took 10 % of
the machine with no one looking. A view draws a frame every 15 seconds, and
only while someone looks: inside tmux, while a client is attached to the
view's own session (never the conductor's socket); outside tmux, always. With
no client attached it draws nothing, waiting up to 60 seconds at a time, and
runs node only to read the status (and, with no train named, to pick the train
to follow) when the snapshot is rewritten, and to read the status when the
brief's `DUE` line says the running train's two-minute rewrite falls due, so
the rewrite and its pushes go on with no one looking (#2522). The
session's `client-attached` and `client-session-changed` hooks end that wait,
so attaching draws a frame within 2 seconds, and that first frame waits for a
read of the snapshot as it is then, never the status read before the detach. Node runs only when its inputs change. The snapshot is read
again when it is rewritten, or when time alone changes what it says (its age
past the stale mark, `UNTIL` in `train-follow.mjs --view`). The train to
follow is picked again when the window, the lock, the pause or the snapshot
changes, or after a minute. The frame is laid out again only when its text,
size or page changes; the clock is filled in after layout. Held by
`ci/test/train-watch-quiet-2259.test.mjs` and
`ci/test/train-watch-detached-writer.test.mjs`.

**`tw`, every deployment's `train-watch` in one dashboard (#732)**, ships with
the system as `rational-trains/train/watch/tw`. It opens one tmux server of its
own (`-L watch`) with one window per dispatcher the schedule names, in the
schedule's order, from the same source as `train-watch -l` (each crontab line
tagged `# #706 train dispatcher[, deployment <name>]`, or each dispatcher's
LaunchAgent on macOS), so no path is written by hand and a worktree's rename
(#494) breaks nothing. Each window runs that deployment's own `train-watch`,
pinned as the watch line is (`RT_DEPLOYMENT=<name>`), restarted hourly, and is
named by the deployment's display name (`RT_SYSTEM_NAME`, else its name, else
its repository's, #470). `q` or `Esc` detaches only the viewer; `tw start`
starts it without opening it, `tw stop` ends it, `tw -l` lists what it found.
Each `tw` and `tw start` brings the windows in step with the schedule: a
deployment installed since gets a window, a removed one loses its own; a window
also ends by itself at its view's next restart once `tw listed` no longer finds
its deployment in the schedule (#1107). Every tmux call, the attach too, runs
with `-u` (#1184): a shell with no locale (macOS's Claude app pane: `LANG`,
`LC_ALL`, `LC_CTYPE` empty) had tmux take the client for a non-UTF-8 terminal
and draw every bar and symbol as `_`. With no
`tmux` it says so with the install command. The wizard's machine step installs
it (`machine.mjs --tw`) as a copy of the machine's own,
`~/.local/lib/rt-train/tw.sh`, linked as `~/.local/bin/tw`, never as a link
into a deployment's folder: removing the deployment that supplied it leaves it
working for the others ([Removing](removing.md), step 9). An update refreshes
that linked copy where the release's differs, from 0.7.29's machine step on
(`tw-refresh`, #1217, [What an update migrates](updating.md#what-an-update-migrates)).
The owner's hand-made
`~/bin/tw` is never touched; the wizard says it can go. Held by
`rational-trains/cloud-reviewer/test/tw-732.test.mjs`.

What #971 added:

- **It draws a train with no conductor.** On 2026-10-14 it said only "no train
  windows are open" while train #702, its conductor dead with the machine, was
  being finished by hand. Which train it follows is
  [below](#which-train-train-watch-follows-1215) (#1215 replaced this item's
  order: newest window, lock, newest heartbeat). With
  no window, the car table, the `Now:` line and the progress bar still come
  from the snapshot's status ([below](#the-views-sources-835)), the label reads **no conductor**, and the last heartbeat is shown
  with its age, so a quiet train is never taken for a live one. A newer
  conductor window takes the view over by itself, as before. A train no
  dispatcher started (a cart run by hand, its snapshot `roles` null) reads
  **run by hand** in grey instead, its heartbeat the liveness signal, and a
  train the release queue holds at the owner's go reads **waits for you**
  with the digest now, what to tick and the stop's link (#1875).
- **Every figure says when it was read.** The status line says when the
  journal was read and when the snapshot was written (#835; until then, when
  GitHub was read and when the status comment was last edited), and a journal
  read that failed says so beside them; the `Now:` line says how
  long the train has been in that state. `train-status.mjs` puts, on the line after
  it, a hidden `<!-- now-since <ISO> -->` (`nowState`, `rational-trains/quality/summary.mjs`),
  and the view counts from it: a "running for 9 min" frozen in the comment
  read the same an hour later. Since #835 the brief takes the same `since`
  from `nowState` over the snapshot's cars.
- **A car in development is never `todo`** (#984; the owner, 2026-10-14: "если уже
  тележка идет — то она не может быть todo"). The brief lays the conductor's
  heartbeat (`~/.rational-trains/heartbeat-<N>.json`, as the snapshot carries it since #835) over the comment: a car it holds
  reads **`running`** (yellow) unless it has merged, gone live or closed, and
  **`running?`** (red) once the beat is over 25 minutes old, never dropped,
  because the conductor may be what stopped. When the comment's `Now:` line
  does not name that car, the view's line does, and keeps the comment's own
  sentence as `reported:`: `Now: in development: #982 (lane 1) · load 0.82/8,
  1 lane, 4 test workers · heartbeat 9m ago — reported: between cars. …`. The
  comment itself names the car too since #984 (`train-status.mjs` reads the
  same file), so the overlay matters for the minutes between a beat and the
  comment's next refresh. The overlaid line is a state of its own, so its "in
  this state for" counts from when a beat first saw one of its cars in
  development (`since`, kept per car), never from the replaced state's
  `now-since`; a beat with no `since` gives no time at all (#1004).
- **The usage figures follow every reading that has them** (#1004). The gate
  prints the 5-hour and weekly figures before its verdict, so a WAIT under the
  reserve still carries them, and the view keeps it as it keeps a GO: before,
  only exit 0 replaced the shown reading, so the window kept showing 50% while
  5% was left, and its "the usage window is under 10%" label could never fire.
  Only an answer with no 5-hour figure (usage unreadable) keeps the last one.
  An overdrawn window reads below zero (`100 −` the part used), and that is a
  figure too, read with its minus.
- **A delayed train says why** (#1196). The label stays `delayed` (the stop
  happened), and the reason is the reading against the reserve from the gate's
  own `reserves:` line, never a number typed in the view: `delayed · 5-hour 8%
  < 10% reserve: the next car waits for the reset`. Under the weekly reserve
  the view reads the train's `**Weekly window:**` line the gate's way
  (`signal.mjs --weekly-window <N>`, in the background, every 5 minutes, and
  only then), and a train whose line says `ignored` reads `delayed · weekly 8%
  < 10% reserve · authority to pass: business decision on a guardrail exception
  (Weekly window: ignored); the 5-hour window still holds`. "Waits for the
  reset" is said only where the gate really waits.
- **The quiet state is a state** (#984), in short words at the first line's
  right end (#730; the owner, 2026-11-08: "статус (live…) переехал правее … я бы
  сократил или убрал объяснения"): the conductor's pane redraws its own
  spinner, so "screen last changed 0s ago" was always true. Under a minute it
  reads `live`; to 3 minutes `updated 2m ago`; to 10 `quiet 7m` (yellow);
  beyond, `no updates 14m` (red). It is drawn only while a conductor runs;
  with none, the label says so and the last heartbeat (or `no heartbeat
  recorded`) is the line under the bar. A captured row that opens with a
  colour code is joined to the line it continues (#991).
- **The screen is laid out by the terminal** (#730; the owner, 2026-11-08: "на
  экране телефона когда много вагонов … я не вижу верхней шапки").
  `train-watch` writes the frame's lines, tagged (`compose`), and
  `train/watch/train-frame.mjs` lays them out for the terminal's columns and
  lines (`term_dim`: `stty size` on `/dev/tty`, else `$COLUMNS`/`$LINES`, else
  `tput`; inside `$(…)` macOS's `tput` has a pipe to ask and answers 80, #1184),
  one column and the footer's row kept free:
  - **nothing wraps and nothing is lost**: the first line keeps the live
    state's cells first; the versions leave it first, then the conductor's
    figures are shortened, then the delay's reason, the conductor and the
    clock move to rows under it. Every other line (the gauges, the usage
    windows, the tokens, the status, a car's fields) is broken into rows as
    wide as the view, the gauges between their parts. Every row ends with an
    erase and the frame with an erase below, so a redraw leaves nothing stale;
  - **the header never scrolls away**, and the car table takes the rows left:
    all of it, in its order, when it fits; else the cars in progress, then
    the waiting ones, then the last merged that fit, every other merged (or
    live) car as one line (`24 merged ✓ (#600 … #623)`), and the closed
    sub-issues that never merged as one line of their own (the brief's
    `CLOSED` line, read apart from the table's cached state, so a closed car
    the table still calls `todo` is never drawn as unfinished nor counted as
    merged). Unfinished cars that do not fit are paged, `unfinished cars
    1–12 of 33 · page 1/3`, `n` and `p` turning the pages;
  - **the conductor's pane tail is cut first**, to no rows at all, before the
    table;
  - **the tail follows the viewer's width**: the conductor's window is 200
    columns, so Claude Code's right-aligned items sat at column 200. A
    captured row with a long run of spaces before a part ending at the pane's
    right edge gets that part moved to the view's right edge (under the left
    part when too narrow); a rule of `─` spanning the pane, with or without a
    label, is stretched or cut to the view; any other row is kept as
    captured. The conductor's window is never resized: it is a working
    conductor, and two viewers differ in width.
- **The whole train is one progress bar, always** (#1012, which supersedes
  #971 item 9's close-out strip; the owner, 2026-10-15: "мне надо было это
  отображать как прогресс бар, всегда. А не по окончании поезда."). From the
  first read until the train has arrived, and after it while a hand step is
  open:

  ```
  go ● ─ cars ●◐○○ 1/4 ─ checks ○○○ ─ review ○○○ ─ triage ○ ─ release ○○ ─ stats ○ ─ retro ○ ─ arrived ○ ─ manual 🐘○⚡○
  ██▌░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░ 13% · 2.5 of 19 steps
  ```

  `go` is the boxes of the train issue's "Before the start: the owner's go"
  (`signal.mjs`'s `goBoxes`); `cars` one dot per car in the car table's run
  order (`●` merged or live, `◐` open or running, `○` todo) and merged/all; then
  the close-out's groups of the template's fourteen boxes
  (`train-closeout.mjs`), a dot per step: `●` ticked, `○` open, `?` a step the
  issue does not have. The groups are named for what they hold (#421):
  `checks` (0 mobile sweep, 0b coverage, 0c quality views), `review` (1 the
  whole-train review, 1b end-to-end flows, 1c tile check), `triage` (2 alone).
  **A step whose box line says `not needed` is not drawn, and a group left
  empty is not drawn** (#421; it was a `—`, half the bar on a product with no
  mobile app). **Before a close-out issue is filed its steps are drawn
  `○`, never left out**: unknown is not "not needed", and a group may shrink
  once the issue is filed. `release` is two dots: 2b, the release PR built and
  queued, and main's `VERSION` reaching the
  train's `**Version:**` line; `arrived` once its `**State:**` line says
  arrived (`signal.mjs`'s `headOf`); `?` is a source that could not be read. It
  reads the boxes, so the close-out template says a step is ticked when it is
  done. Nothing new is parsed: `train-status-brief.mjs` reads the train's
  state, its go, main's version and the close-out's steps from the snapshot (#835), and
  `train-bar.mjs` renders them, so #940 has the one place to repoint.

  **The phase under way is `◐` for every stage** (#1652; the owner, 2026-10-24:
  "Иногда непонятно, есть ли в данный момент активная фаза или нет"). The
  close-out's boxes are only ticked or not, so once the cars had merged the bar
  was all `●` and `○`. Now, from the same sources and never from prose
  (`underWay` in `train-bar.mjs`):
  - **the frontier**: while the State is `running`, the first step not done
    of the first stage not complete, in the order go, cars, checks,
    review, triage, release, stats, retro. go and cars keep their own states,
    so while the cars run nothing else changes;
  - **the real sources**, while running: `review` once a close-out reviewer's
    train review is posted, even before the frontier reaches it (#1595 ran its
    sweep and Codex with a car still queued); `release`'s first open dot once
    triage is done;
  - **after the arrival**, the first open icon of `manual`: the phase now is a
    person's.

  An idle `ready` or `draft` train shows only go's own state, an arrived one
  with nothing open none, and a `?` is never drawn over.

  **Three things in it are the owner's reading of 2026-10-15**, the day after it
  shipped:

  - **`manual`, last, with an icon a step**: steps 3, 4, 5 and 7 are the ones a
    train cannot do itself — 🐘 migrations, ⚡ Supabase functions, 📧 sign-in mail
    templates, 🔧 this machine's own settings. They outlive the train ("поезд
    может доехать … и останутся только ручные шаги в конце"), so they are ONE
    stage, drawn after `arrived`, carrying only the steps **this** train needs:
    a step whose box says `not needed` is not drawn, and a train that needs none
    has no `manual` stage. Until a close-out issue exists nothing is known about
    them: one `○`. This is the bar saying what "осмотр в депо" goes looking for.
    Its source is the close-out's own top-level boxes (`train-closeout.mjs`
    `stepStates`), the same display-only read the rest of the bar makes, not
    #947's `manual_steps` rows: only step 7's sub-steps are rows (steps 3, 4
    and 5 have none), and reading them would put a BigQuery query in every
    refresh of the watch. 🔧's dot is therefore step 7's parent box, which
    #931 notes can be ticked at hand-over; `manual-step.mjs --list` is the
    record of what is still open.
  - **`stats`, not `report`**: step 6 is the train's whole accounting — `sync.mjs`
    brings each car's GitHub times into the journal, `project-fields.mjs`
    puts the money on the board, `car-report.mjs --train` adds the cars up,
    `history.mjs` refreshes the pinned issue. "report" named a tenth of it.
  - **No `☁`**: it marked the steps that run in Cloud Build, and a person does
    nothing differently for it.

  **Where it is drawn, and in what colours** (the owner, 2026-10-15: "прогресс …
  идет как раз между двумя горизонтальными линиями, которые отделяют таблицу и
  сообщения кондуктора", "закрытые кружочки - зеленые всегда, те, которые
  наполовину - желтые, консистентность чтобы была"): since #730 (the owner,
  2026-11-08: "прогресс бар переехал бы на место этих статусов") the bar is
  the line under the tokens, beside the gauges, where the quiet line was, and
  is no longer drawn at the bottom of the status block. Its dots carry the car table's own
  colours: `●` green, `◐` yellow, `○` and `—` dim, `?` red, the stage names
  plain, so one glance reads the table and the bar the same way.

  **It fits the phone** (the owner reads the view through Termux): the brief lays the
  bar out for the view's width (`--cols`), dropping the ` ─ ` separators first,
  then shortening the names (`car`, `chk`, `rev`, `tri`, `rel`, `sts`, `man`,
  …), and only then wrapping, between stages. An icon is counted two columns,
  as a terminal draws it.

  **A fill bar under it** (#421; the owner, 2026-11-04: a bar that fills left to
  right): one line as wide as the view, filled by the share of the stage line's
  own dots that are done, `●` one, `◐` a half, `○` and `?` nothing, the eighth
  blocks drawing the halves (`fillLine` in `train-bar.mjs`, from the same
  `stages()` list, so the two never disagree).
  A change of width (the phone turned) reads the status again at once. The
  snapshot (`train-watch <N> -s`) uses the same width, 80 when there is none.
- **A reviewer's column is as wide as its widest cell** (#1012): `not started`
  and `in no round` (#987) overflowed the 8 a figure needs and pushed that row's
  Codex and title columns out of line.
- **The reviewer columns come from `RT_CAR_REVIEWERS`** (#421), in its order,
  each named by its model's first word (`lib/reviewers.mjs`; the full name when
  two share one), then any other reviewer the status comment has a figure for
  on some car. An unreadable setting draws the comment's own `k/r/f` columns.
  **The `close-out` column** is each posted close-out review's kept findings on
  the car's PR, `C1 L0` (C Codex, L Claude, A DeepSeek), `–` before the
  close-out.
- **A new version restarts the view** (#421): bash reads `train-watch` once,
  and the tick moves its checkout to `origin/main`. The live view reads its
  checkout's `HEAD` at the start and at every refresh; when it moves, it cleans
  up as on quit (the cost helper killed and reaped, its temp folder removed,
  the terminal restored) and `exec`s itself with the arguments it was started
  with. An unreadable `HEAD` is no change. A view started before #421 needs one
  restart by hand.
- **DeepSeek's train review is shown beside Codex's** (#1012): the line under
  the cars reads both close-out comments (`### Codex train review`, `###
  DeepSeek train review`, one shape, `lib/train-run.mjs`), each `–` until it has
  posted.
- **Codex and DeepSeek over the whole train are equals, always named** (#1086,
  the owner 2026-10-16): until then the line named only Codex before either had
  posted. Now both read `– (it reads the train once, at the close-out)` before
  the close-out, and after it each its own kept / critical / cost, or its state
  in #1088's words: `failed, no usage returned` when every brief came back with
  an empty answer, `incomplete: 3 of 4 briefs read; unread: #973` when some did,
  `not run (…)` when the close-out's step 1 is ticked or not needed and that
  reviewer posted nothing, and `unread (…)`, never `not run`, when the close-out's
  comments could not be read (`trainReviewPart`).
- **The live speed, a column and a line** (#1086, `train-railgun.mjs`): each
  car's `railgun` cell is `v_railgun`'s net (code added over GO → ready, now
  standing in for ready while the car runs) and stops moving at ready, so it
  reads what the journal will say for the same diff; the `train:` line under
  the reviews is Railgun Speed so far (code and tests of the cars with a GO
  over first GO → now, or → the last merge once every car has merged) with the
  most cars at once beside it; a car closed without merging counts nowhere, as
  in `v_railgun_trains`, and with no car's lines visible the line is a dash, not
  `0 l/h`; a merged car whose diff was not read this tick stays in, and the
  figure is a dash with the note, never a smaller one (#1140). It costs **no GitHub call of its own**: the PRs'
  diffs are the snapshot's (each car's `diff`, which the station reads, #1266,
  #1280), and so are GO and ready (each car's `moments`, #835). A cell
  never reads `0` for nothing: `—` no PR yet, `no GO`, `no ready`, `partial`
  (over 100 files), `unread` (the journal could not be read), `<5 min`. The
  definitions are [Quality metrics](quality-metrics.md#in-the-terminal-1086).
- **It reads no GitHub** (#1280). On 2026-11-08, after train #691 had
  released 0.7.19, the account's GraphQL limit (5000 points an hour, shared by
  every tool and session) ran out, and the view drew the arrived train's
  close-out as red `?` and its cars' titles empty (the owner: *"что за вопросы
  красные? я точно видел, что поезд дошёл и все было зелёное"*). #753 gave the
  view a cache shared by its windows, a lock and a slower read on a low budget;
  since #1280 that reader is gone: the sub-issues' closed states, the PRs'
  diffs and the close-out reviews are the station's, read on its tick and
  carried by the snapshot (`ride.closed_sub_issues`, `cars[].diff`,
  `ride.closeout_reviews`, #1266), so a request limit never reaches the view.
  A close-out whose comments the station has not read, or a review there it
  could not parse, is `unread`, never `not run`. Held by
  `cloud-reviewer/test/train-watch-1114.test.mjs`, with a stand-in `gh` that
  must never be called.

#### The versions line, top right (#1745)

The header's first row carries, right-aligned, one line from
`rational-trains/train/watch/rt-version.mjs` (read-only; `--json` gives the same
fields), and the terminal's window title (OSC 0) carries the same text, so it
shows on the tab while the window is behind others:

```
RT 0.1.0 · main 0.5.34.4 @17dd1f10 · dispatcher 0.5.34.4 ✓ · 🛒 #1628 0.5.35
```

| field | where it comes from | when it cannot be read |
|---|---|---|
| `RT <version>` | the system's `VERSION` on the `origin/main` of **the checkout that holds the system** (#2155): git's top level at the system's folder (`lib/system-root.mjs`'s `systemRoot()`) and the system's prefix there, so `rational-trains/VERSION` while the system is a folder of the product and `VERSION` at its own repository's root (the system's own version since #1746; this checkout's is `lib/version.mjs`'s, a separate reader on purpose) | left out (no such file on that `origin/main`, or the system is in no git checkout) |
| `main <version> @<sha>` | the product's `origin/main` (`--root`, else the product's checkout, `productRoot()`): its sha, and the product's version file (`RT_VERSION_FILE`, `VERSION` unset) at that same sha | `main: unreadable`; `main ? @<sha>` with `RT_VERSION_FILE=none` |
| `dispatcher <version> ✓` | the checkout named by **this deployment's** crontab line (`# #706 train dispatcher`, or `…, deployment <name>`), the path before its `<prefix>train/dispatch.sh` as `dispatch-cron.mjs` writes it (#2155): the product's version file at its `HEAD`; `✓` when its HEAD is `origin/main`'s, else `<n> behind, catches up at <HH:MM>` until a tick that should have moved it has run or the scheduled tick after that one has come (`docs/designs/status-source.md`, #1106, #1142), then red `✗ <n> behind` (`rev-list --count HEAD..<main's sha>` there); where main's version is another than the dispatcher's, that red reads on `, ⏳ <main's version> waits: <why>`, the why the newest tick of this deployment's dispatcher log gave for activating nothing (`activation.lock, held by <its holder> (pid <n>)`, `train #<n> runs`, `its activation FAILED at <step>`; #1163) | `dispatcher: not installed` (no line); `✗ ? behind` when that checkout has not fetched main's commit yet |
| `<mark> #<train> <version>` | the newest `running` train of the journal's `trains_latest` (this deployment's `repo`, with `kind`), its mark as Train Guard draws it (🚅, 🛒, 🚑💉) | `no train running` |

Since #1857 the view reads the line from `snapshot.json` (`versions.line`,
which the dispatcher's tick and the conductor's heartbeat write from the
dispatcher's checkout with no fetch,
the snapshot, the first product's page `rational-trains-anywhere.md`) on every
frame, and paints a dispatcher behind main red itself; it runs neither
`rt-version.mjs` nor a fetch. On a narrow window the line is cut from the left,
after the row's own text (`🚅 <deployment> · train #N`, the label), which is
never cut; the row never wraps. In the system's own repository `RT` and
`main` read the same file, and coincide by design (the owner, 2026-10-31). `--fetch`
fetches the product's checkout and, when it is another, the system's. Held by
`rational-trains/cloud-reviewer/test/rt-version-1745.test.mjs`.

#### Which train train-watch follows (#1215)

With a train named (`train-watch 1420`) it shows that one, always. With none,
it follows, and the choice is made again on every refresh:

1. the dispatcher's train (`~/.rational-trains/dispatch-lock.json`) while its window is open;
2. else the newest conductor window (`train-<N>` on the `rt-trains` socket,
   by when it opened), **unless its train has finished**: `arrived` or
   `closed` in the journal, or every car done by its own heartbeat;
3. a train the journal says is `running` (`trains_latest`; the most recently
   started, if two);
4. a heartbeat no older than 25 minutes, of a train the journal does not call
   finished;
5. with no window, the lock's train, unless the journal calls it finished;
6. the next `ready` train, in the snapshot's `queue` order (the dispatcher's),
   the train the last signal named first, and the header says what its next
   tick does (#1182): `no train running · next: #3 Proof 0.1.0, ready: the
   dispatcher starts it at its next tick, 16:24` on a green (or ambulance)
   signal for it, `held by the signal (<its reason>); the dispatcher reads it
   again at its next tick, 16:24` on a red one, and `the dispatcher reads its
   signal at its next tick, 16:24` with no signal for it yet. The time is
   local, from the dispatcher's schedule (the snapshot's
   `versions.dispatcher.minutes`; without it, `at its next tick`). This is the
   view right after the go, before the first tick. No tick is promised while
   the dispatcher is paused (`dispatch-paused.json` beside the snapshot:
   `the dispatcher is paused: nothing starts it until it is resumed`) or once
   the last signal is older than its next two ticks (`the last signal was read
   <time>, and no tick has read it since`; #1225, #1812);
7. the finished window from step 2, if there is one, unless a train arrived
   after it (then that train, as in step 8); a window's train the snapshot no
   longer lists ranks below every listed one, its late heartbeat included
   (#2060);
8. the train that arrived last, by the journal, and the header says so:
   `no train running · last: #1351 Ambulance #4 0.5.26, arrived 2026-10-22 08:18 UTC`
   (a closed train: `closed` and the time it closed, #1451; it is still chosen
   by its arrival);
9. only where the journal cannot be read: the newest heartbeat, and the header
   says why (`the journal could not be read (…): following the newest heartbeat`).

Two mechanisms held the view on a finished train, and this order closes both:

- **An open window says only that a session exists, not which train is
  current** (the owner, 2026-10-17). The dispatcher never closes a finished
  conductor someone is attached to (#779), so on 2026-10-17 `train-970` stayed
  open for 1d 9h after its arrival, and the view showed it while #884, #1162
  and #1167 ran. A finished window now loses to anything newer.
- **The newest heartbeat file is the newest train that did not clean up.** A
  train removes `heartbeat-<T>.json` at its close-out (train-lanes.md), so on
  2026-10-22, with no window and no lock, the newest file was #1251's, and the
  view showed #1251 "done … for 21h 32m" while #1252, #1349 and #1351 had run
  and arrived. The journal is asked instead, and a heartbeat of a train the
  journal calls arrived or closed never wins, whatever its age, so a leftover
  file cannot pin the view.

`rational-trains/train/watch/train-follow.mjs` makes the choice (`followFrom`,
pure). Since #1857 "the journal" and "the heartbeats" above are what
`snapshot.json` in the state folder carries (its `trains` and `beats`): the
view asks no journal and reads no heartbeat file of its own. `--pick
--snapshot <file>` reads it on every refresh and never throws; `--view` gives
the header its lines (the versions line, the train's last heartbeat, and a
note when the snapshot is missing, older than 45 minutes, two missed 20-minute
ticks, or carries trains from an earlier journal read, which the status line
shows in yellow and the `-s` snapshot as a line of its own). A snapshot whose
journal read failed keeps its earlier trains, so step 8 is reached only when it
never had any. A train started by hand (a cart run from VS Code, which wrote
no heartbeat, #1167) is followed from its journal row, which `signal.mjs
--set-state` writes whoever runs it. Tests:
`rational-trains/cloud-reviewer/test/train-watch-follow.test.mjs`.

#### The views' sources (#835)

Every view reads the one source (the owner, 2026-11-09): `train-status-brief.mjs`,
`train-closeout.mjs`, `train-watch` and so `tw` (which only opens a
`train-watch` per deployment, and needed no change) draw a train from
`snapshot.json`'s `status` ([The status source](status-source.md)), as the
dispatcher's tick, the conductor's heartbeat or `snapshot.mjs --now` last
wrote it. They read no journal and no heartbeat file of their own.

**A running train's snapshot is written by the view too.** The tick and the
heartbeat come every 15 to 20 minutes, and the status comment the view read
until #835 was refreshed at every test run and review. So when the snapshot of
a running train is two minutes old (`SNAPSHOT_EVERY_MS`), the brief writes it
as `snapshot.mjs --now` would (`by: reader`, the one builder), under a lock on
the file, so every window of the deployment shares one write. A train that is
not running is left to the road events; a write that cannot read the journal
keeps the last status, and the status line says how old its rows are.

| on the screen | from the snapshot (`status.trains[]`) |
|---|---|
| the car table: each car, its state, every reviewer's kept / real / false, its rounds, its title | `cars[]`: `pr`, `state`, `opened_at`, `review.verdicts` (with `kept`, `false` and `failed`), `events` (the ride), `test_runs`, `title`, in the conductor's run order (`heartbeat.order`) |
| the `Now:` line and how long it has held | the same cars and `heartbeat`, through the status comment's own `nowState` |
| `running` and `running?`, the beat's line | `heartbeat` (`at`, `in_progress`, `load`, `account`) |
| reviewers failing (#736) | `review.verdicts[].failed` and the `review_landed` events |
| the railgun's GO and ready | each car's `moments` |
| the bar: go, state, version, the close-out's steps, main's version | `go`, `state`, `version`, `closeout`, `status.deployment.versions.main` |
| when it was read | `status.sources.journal` and `status.generated_at` |

The status comment's readers are the ones the comment itself uses
(`withBeat`, `nowState`, `reviewerCell`, `failingReviewers`), so the same
journal rows draw the same screen either way; a test renders a fixture
through both and compares them line for line. A train the snapshot does not
hold reads `Now: unknown: …` with the reason, never a guess.

**What only GitHub holds** (the sub-issues' closed states, the PRs' diffs,
the close-out's comments for the close-out reviews) the station reads on its
tick since #1266, and the brief takes it from the snapshot's `ride` and each
car's `diff` (#1280): the view makes no GitHub call. The status comment, the
train issue, the close-out's body and title search and main's `VERSION` are
not read either. `train-watch-971.test.mjs` holds the sources to no journal or
heartbeat reader, and `train-watch-1114.test.mjs` the view to no `gh` call.

**Installing it is a person's step** (a file in `~/bin`, outside the repo; on
2026-10-15 `~/bin/train-watch` was still the old full copy, so #1012's bar
shows only once this is done),
once the cart that carries it has released and a tick has moved
`rt-dispatcher` to it:

```bash
cp ~/bin/train-watch ~/bin/train-watch.before-971
printf '#!/usr/bin/env bash\nexec <rt-dispatcher>/rational-trains/train/watch/train-watch "$@"\n' > ~/bin/train-watch
```

`<rt-dispatcher>` is the absolute path of that installation's `rt-dispatcher` worktree.

`tw` needs no change. `~/bin/train-status-brief.mjs` and `~/bin/train-cost.mjs`
are then unused and may go. To undo: `mv ~/bin/train-watch.before-971 ~/bin/train-watch`.

The `~/bin` copies carried #984's overlay by hand for a day (backups beside
them, `*.bak-20261014`); the repo copy has it since #984, so once the line
above points `~/bin/train-watch` at the repo, those two files and their
backups go: `rm ~/bin/train-status-brief.mjs ~/bin/train-status-brief.mjs.bak-20261014 ~/bin/train-watch.bak-20261014`.

#### The trains' line inside Claude Code (#766)

Every Claude Code session with the plugin loaded shows one line in its status
line, the machine's trains at a glance (the owner, 2026-11-08, Discussion #757 B0,
the local half of the Window, #7):

```
rational-trains: 🚅 #16 v0.1.3 ▰▰▰▱▱▱ 12/16
```

Since #1644 it is a line per deployment, turning every few seconds, its bar and phrase as
[`plugin-ui.md`](plugin-ui.md), "1. The status line", gives them; before it, one count for the whole machine
(`🚅 Shop · 2 trains · 5 cars moving · 1 waits for you`). `trains-line.mjs --name <folder>` still names a
folder's product (#1184), which the line no longer shows; `--band <folder>` gives that product's train to the band above
the prompt (#1646, `hooks/train-band.mjs`), from the same reading.

`train/watch/trains-line.mjs` prints it, from local files only: no GitHub,
no journal, no child process, so it costs no request per prompt. It imports
no `lib/settings.mjs` (whose import asks git for the product's root), keeps
copies of the state folder's names, and its test holds them equal to the
originals. The plugin's hooks module, `hooks/trains-status.mjs` (named by
`hooks/hooks.json` at the plugin root, the default path), runs it with
`--json` at the session's start and each minute after, turns its rows in
`$.ui.status` between runs; a failed run clears the line.

**The next step after the install** (#1177): the same module, at an
interactive session's start, says once per repository, as a transcript line
(`$.ui.log`), "Rational Trains is installed as a plugin: say *install
Rational Trains here* (or run `/rational-trains:rt-setup`) to set it up in
this repository" (`hooks/rt-setup-hint.mjs`). It walks up from the session's
folder to the checkout's root (the first folder with a `.git`) and stays
silent outside a repository, under `-p`, and where the root holds
`rational-trains/`, `rational-trains.env` or `train/setup/wizard.mjs` (the
system's own repository); `$.store` keeps the repositories already told, by
their common git dir, so a linked worktree of one is not told again (#1816).
Where the root holds `rational-trains.pin` and no `rational-trains/`, as a fresh
clone does, the product is installed: whatever `rational-trains.env` is there,
the line says `rt lay` instead, once, under a key of its own (#2827). A
`hooks.json` names one module per plugin (`claude plugin validate`, 2.1.325),
so `trains-status.mjs` calls it. Claude Code raises no event at a plugin's
install, so the plugin's catalog description carries the same line. Tests:
`cloud-reviewer/test/plugin-hint-1177.test.mjs`,
`ci/test/pinned-clone-2827.test.mjs`.

**The check** (Claude Code 2.1.319, 2026-11-09): a plugin's own
`settings.json` with a `statusLine` was tried in a session started with
`--plugin-dir`, and nothing showed (the status line stays the person's
setting, in their own `settings.json`, never the plugin's); a monitor
streams into the conversation, not beside it. A hooks module's
`$.ui.status(text)` is the plugin's own status-line entry, shown under the
prompt with the plugin's name, so it is the one used, and no `/trains`
command was needed. `claude plugin validate --strict` reads the module
(`hooks: session.start`; `calls: $.clock.every, $.process.run, $.ui.status`),
and a session started with `--plugin-dir` at the system's root showed
`rational-trains: 🚅 1 train · 3 cars moving` under its prompt.
`$.process` is the CLI's alone: where a surface has none, the line is not
shown. Tests: `cloud-reviewer/test/trains-line-766.test.mjs` (the network
and every child process trapped). The full pane is the next section's.

#### The Dispatcher pane inside Claude Code (#1277)

The Factory Center's Dispatcher (`docs/designs/operations-center.md`) also
stands beside the chat, as a pane of the plugin's own (the owner, 2026-11-17: the
plugin is its skills and its wrapper). **`/trains-dispatcher`** opens it; it
never opens unasked, so a session reads nothing for it until someone asks.

Since #1647 the pane `/trains-dispatcher` opens is the train pane ([Plugin UI](plugin-ui.md), "3. The train pane",
`hooks/train-pane.mjs`): one train, no space-aligned table, the cars' block #1648's. Its source and its refresh below still
hold; what it shows is that page's. Since #1649 Telemetry is that pane's second tab and `hooks/ops-pane.mjs`
is gone: the host below lives in `hooks/train-pane.mjs`, its tests in `cloud-reviewer/test/train-pane-1649.test.mjs`.

- **What it shows**, from the page's own core (`train/ops/core/`, no copy of
  its rules): health's strip (each finding, red first, with its since and
  link, or one quiet line naming what was checked and what could not be
  read), the running train (its stages as `tw` draws them, its heartbeat, its
  cars), what waits behind it, and every open manual tail with its steps and
  holds. The page and the pane show the same numbers, since both draw
  `allViews` of one refresh record; the to-do list is the page's alone (read
  through `gh`), so a tail step is never marked listed here.
- **The cars' columns** are the core's, by `min_cols` (`min_px` / 7.5): a
  column shows once the pane's body is wider than its `min_cols` and, for the
  one with a `max_cols`, no wider than that, the page's container rule in
  cells. The car's title takes the room left; the rows stay lined up in a
  `Box` with `overflowX="scroll"`, one `Text` to a row.
- **Its source** is the plugin's status MCP (`trains` in `.mcp.json`), called
  through the session's own connection: `$.mcp.connect('trains')` gives the
  name the session runs it under (`plugin:rational-trains:trains`), and
  `$.mcp.call` feeds the core's `refreshQuick` and `refreshHeavy` as the
  server's stdio client does (`answerOf`: the structured result, else the
  text's JSON, `isError` an error). A server that cannot start is said in
  the pane.
- **Its refresh**, every 30 s while the pane is open (`$.clock.every`): the
  snapshot's tools first, drawn at once, so a new snapshot shows within the
  tick; then the journal's reads the core's plan asks for (every 10 minutes,
  a train that moved, health once a minute), in the background, one at a
  time, their patch merged into whatever record is current when they end, so
  a slow journal never holds the next tick. A tick finds the pane in
  `$.ui.panes()` first: a closed pane cancels the timer and reads nothing, and
  a pane that waits undrawn (a terminal too narrow) reads nothing either, the
  page's rule (#1275) that the journal is read only while someone looks. A
  reload keeps the pane and drops the timer; the next draw starts it again.
- **After a pause or a sleep** (#1650): a draw reads at once, never at the
  next tick, when the last tick found the pane unplaced or no read was tried
  for longer than a tick and a redraw (a sleep that held the timer). The
  open pane's tab is kept in `$.store` under the session's folder
  (`pane:<cwd>`), by every way in, the band's Details too (its first draw
  writes it); a new interactive process in that folder opens it again at
  that tab once the status line and the band are drawn from the snapshot on
  disk, and only then reads the MCP. Another folder's session and a `-p` run
  open nothing. A reload, whose pane the engine still lists, takes the tab
  and opens nothing; a pane the person closes is forgotten (an unload keeps
  it).
- **Its tree** is `Box`, `Text` and `Markdown` from `$.ui.resolve(e)`, on the
  terminal and the desktop alike; a surface with no `Markdown` gets the text.
  No HTML. The texts are held under the 100,000 characters a tree draws, cut
  with an ellipsis where the room ends.

A hooks.json names one module per plugin, so `hooks/trains-status.mjs`
registers it (`registerPane`, and the command at the session's start, its
failure silent as the hint's). `claude plugin validate --strict` (2.1.326)
reads `hooks: command.run{command=trains-dispatcher}, ui.render{component=Pane,
requestId=trains-dispatcher}, session.start`, the command as one that
answers its own, and the calls `$.mcp.connect`, `$.mcp.call`, `$.ui.open`,
`$.ui.panes`, `$.ui.resolve`, `$.ui.invalidate` beside the line's. Tests:
`cloud-reviewer/test/train-pane-1649.test.mjs` (#1649), on the Factory Center's fixture
(`ci/test/fixtures/ops/raw.json`) served as the MCP answers it.

#### The Telemetry pane (#1278), gone (#2422)

From #1649 a tab of the train pane, the Telemetry tab and its `/trains-telemetry` command are gone since #2422: the
pane is the train's view only, and the telemetry is the Factory Center's Telemetry tab, linked from the pane's foot
([Plugin UI](plugin-ui.md), "The pane is the train's view only"). A Telemetry pane an older plugin left open closes
into the Train pane.

#### A push when something new waits (#836)

The owner decides, so the most useful push is "something waits for you"
(the owner, 2026-11-09). Every writer of `snapshot.json` (the dispatcher's tick,
the conductor's heartbeat, a view's two-minute rewrite, `snapshot.mjs --now`)
publishes the snapshot and then decides the pushes from its
`status.waiting`, in `train/notify-decisions.mjs`:

- **One writer at a time per deployment.** After the slow journal read, a
  writer takes `snapshot.write.lock` in the state folder, then settles, builds,
  writes and decides, and lets it go. A lock older than three minutes is a
  crashed writer's and is taken over; a writer that waits longer than that
  writes its snapshot without it and decides no push. The holder renews the
  lock before each push, so a batch of slow pushes keeps it, and removes it
  only while its own token is in it, never a writer's that took it over
  (#1000). The reader's own
  `snapshot.json.lock` (#835) still picks the one window that rewrites, and is
  held around this one.
- **By identity, against what was told.** A wait is `go:<train>`,
  `gate:<train>:<car>`, or its kind, train, car and words (a manual step, a
  refusal): a go whose boxes are ticked one by one stays the same wait.
  `waits-told.json` beside the snapshot keeps what the owner was told
  (`told`) and the pushes not delivered yet (`pending`, with their tries),
  apart from the snapshot.
- **What is new, once; what cleared, once, per train.** Waits not in `told`
  go in one push per train, `⏳ DECIDE #841 waits for you (2 new):` and a short line
  each, `⛔ BLOCK` first where a car stopped (`blocked`, `refused`), at
  `notify.sh`'s urgent priority (`RT_NOTIFY_URGENT=1`, #1545); waits in `told` no longer waiting go in one line per train,
  `✅ #841: 2 no longer wait for you; 1 still waits.`, counting only that
  train's waits (#994), a journal row alone, never pushed (#1545). An unchanged pair pushes nothing.
- **Only what needs the owner, and short** (#994, the owner, 2026-11-11: "it is
  getting noisy"; something that needs them at once, something the system
  resolved afterwards, no details in a push). A refused command waits only
  when it stopped its car (a hand-back that is not `ready`); one the lane
  worked around stays on the car and is never pushed. A line names the train,
  the car and the kind, never a command's words (a refusal reads `a refused
  command stopped it`; the words stay in the journal and on the issue), and
  any other wait's words are cut to 80 characters. A car blocked with no
  refused command waits too (`blocked`, the block's words), once per car.
  Every hand-back put refreshes the snapshot at once (`car-result.mjs` starts
  `snapshot.mjs --now`, detached, never under `node --test`), so a stopped
  car is pushed now, not at the next tick or heartbeat. It starts the
  station's copy, the dispatcher worktree's as the tick runs it, never the
  one beside the `car-result.mjs` that ran (a lane runs its car worktree's,
  unreviewed); with none installed it starts nothing, and the next tick
  writes the snapshot (#1000).
- **Only a delivery is remembered.** A push the channel refused stays in
  `pending` and is sent again at the next write, the waits unchanged or not.
  No channel (no `WATCHDOG_NOTIFY_CMD`, or `notify.sh`'s exit 2, no topic) is
  the no-op it always was: nothing is pending, nothing is retried.
- **Only a read journal decides.** A snapshot whose journal read failed
  carries the earlier waits or has none, so it is never taken for a clearance;
  nor does one whose journal was read before the last decision's (a writer
  that waited for the lock), so a cleared wait is never pushed again as new.
  A writer that settles onto a newer writer's trains takes that writer's
  status whole, its read time included, never its own older rows under the
  newer time (#907). An inbox not read clears no refusal: a refusal only the
  inbox held stays told until a read inbox says it is gone. One hand-back file
  that cannot be read leaves the whole inbox unread, so its block is never
  cleared; a file the station claimed meanwhile, or one that is not JSON, is
  a normal miss (#1000).

Tests: `cloud-reviewer/test/notify-decisions.test.mjs` (the pairs, a failed
delivery retried, one clearance, three writers at once under the lock).

### A stalled conductor is nudged (#799)

Train #777's conductor was stopped by the 5-hour usage limit at ~08:50 UTC and
the window reset at 13:00; nothing woke it until the owner typed at 13:47. The
transcript shows why: its 10-minute background timer ended inside the limit,
the wake got the synthetic "You've hit your session limit" reply and was
consumed, and no later wake was armed. The dispatcher saw "running, its
conductor alive" on every tick, because a live tmux session proves nothing about
a session at its prompt, and the watchdog only notifies.

So, at every tick, for the running train whose lock the dispatcher holds, after
the lock and before a start, the tick sends **one line** into the conductor's
pane (`tmux send-keys -t =train-N: -l 'продолжай #N: окно сбросилось'`, then
Enter) when all of this holds:

1. **No heartbeat for 30 minutes**: the later of `~/.rational-trains/heartbeat-N.json`'s
   time and the lock's start (a file left by an earlier run counts for nothing). A conductor waiting for the
   window beats every 15-20 minutes.
2. **Nobody is attached** to the session: a person typing in that pane is never
   interrupted.
3. **The pane has written nothing for the idle time** (15 minutes, as for the
   close): a working Claude redraws all the time.
4. **`rational-trains/train/gate.sh --check` says GO**: both windows are back above the
   reserve. Before the reset a nudge could only fail, so none is sent; this
   is the owner's "ping until the window starts" made into "one ping right after".
   Since #2712 the gate is asked at every tick while a train runs, stalled or
   not, for the second sign of condition 5.
5. **The pane shows the limit's message and no question for a person**
   (`tmux capture-pane`, its last 40 lines: "hit your session limit", and none of
   "Do you want to", "(y/n)", "❯ 1.", "Esc to cancel", nor a question below
   Claude's input box as the prompt watch reads one, #832). An Enter typed into a
   permission prompt or a menu would answer it for someone, so a conductor
   stalled for any other reason is left to the watchdog and to the owner. The
   whole capture is read as `standingAt` reads it too, so an unfamiliar dialog
   of this start (#2308) holds the keys while it stands (#2712).
   **Or, since #2712, the dispatcher saw the window shut itself**, whatever the
   pane says: Claude Code may end a turn gently, and the model then says in its
   own words that the limit is reached. A tick's WAIT for the 5-hour or the
   weekly window is kept as `windowWait` (the train, the time its answer was
   read, #2742, and the window) in `dispatch-state.json`; any other answer
   changes nothing. It counts only for
   its own train, and only when it is later than the last heartbeat, the lock's
   start and its resume. Its limit: a stop and a reset that both fall between
   two ticks are not seen, and the watchdog's notice stands for them.
   **Or, since #839, a wait loop lives under it** (`loopsOf`, below) and no
   question shows: a conductor idle on its own loop is stalled the same way,
   with no limit on its pane. Its line then names the loop:
   `продолжай #N: ты ждёшь в цикле (pid P), а панель молчит M мин; проверь, не
   ждёт ли он сам себя`. On 2026-10-12 #836's conductor sat 30 minutes so and
   was never nudged, because the gate could not read (429) and said WAIT; with
   the shared reading the gate reads, and the nudge fires once.
   The log names what held it: "its pane shows a question waiting for a person",
   or "no sign of the usage limit" (#2712).
6. **Not nudged in the last hour.** The time is in `dispatch-state.json`
   (`nudged`). A conductor that is still silent an hour later is nudged again.
   **One that answered is not nudged again for the same stop** (#2742): it may
   have worked with no heartbeat and stopped on a question to the owner, which
   the line and its Enter would answer. A pane that shows anything but what it
   showed at the nudge, the nudge's own words aside (`nudged.text`,
   `nudged.pane`), is an answer, or cannot be told from one. From then on only a
   WAIT later than that nudge counts, or a wait loop begun after it that is not
   the one it named (`nudged.loop`): a limit message, the old one or the
   conductor's own words on it, can stay in the pane. A stop and a reset between
   two ticks are again left to the watchdog.

**The 30 minutes are by the wall clock**, as the watchdog's are. A host that
slept makes a heartbeat old without the conductor having been silent: the
laptop in standby freezes the WSL2 VM, the tick with it, and the conductor's
own wake fires when the machine runs again. The tick does not tell the two
apart and does not need to (its other conditions still have to hold, the
pane's silence and the limit's message among them). What names the sleep is
the heartbeat's own line, the watchdog's notice and the car report, from the
two clocks compared in `rational-trains/train/host-clock.mjs` (#893,
[Train lanes §7](train-lanes.md#when-the-host-sleeps-893)).

The nudge posts one comment on the train (`🔔 The dispatcher nudged …`) and a
`NUDGED #N's conductor …` step in the log. Whatever cannot be read (tmux, the
heartbeat, the pane's time) nudges nothing. It restarts nothing: the line is an
ordinary message to a live session, which is why it is safe where a restart is
not. A conductor at a permission prompt gets the line typed into the prompt;
that is the one risk, and the 30 minutes of silence before it are the margin.
The silence is read again right before the send, so a person who attached
during the tick is not typed over. `--dry-run` says `would nudge …` and sends nothing. The conductor's own side is
in [Train lanes §7](train-lanes.md#7-heartbeat-and-watchdog): a wake armed to
end after the reset.

### A conductor at a question is said once (#832)

**An unattended conductor must never meet a question.** At about 14:00 UTC on
2026-10-12 #827's conductor stood at Claude Code's own dialog, "Teach auto mode
about your environment? 1. Yes 2. Not now 3. Don't show again", its screen
unchanged, until a person answered it: the stall of #799 by another road, and
the nudge rightly sends nothing into a pane that shows a question.

**The lasting answer is the owner's one machine-wide setting.** In Claude Code
2.1.296 that dialog comes in auto mode after five classifier denials in a
session; **Don't show again** records it in Claude Code's own global config
(`autoModeEnvSetup.dismissed` in `~/.claude.json`), and **Not now** only puts it
off for a week. The owner answers it once, by hand, in any session of his; a train
never makes a machine-wide setting.

**What the tick does.** For the running train whose conductor is alive, after
the lock and before the nudge, the tick reads the pane (`tmux capture-pane`, as
the nudge does) and looks for a question in its last 25 lines:

- **A question** is a dialog's footer ("Enter to confirm", "Esc to cancel"), a
  permission prompt ("Do you want to …", "(y/n)"), a numbered choice with its
  pointer ("❯ 1. Yes"), or a plain "1. Yes" / "2. No". It is named by that line
  and by the nearest line above it that ends in "?" (the dialog's title). The
  "?" is read on the whole line, and only then is it cut to 120 characters,
  its cut marked `…` (#882: a longer title, cut first, lost its "?" and the
  question was named by its first option instead).
- **Only what is below Claude's own input box counts** (a rule, then the `❯`
  line). Above it is the transcript, where a quoted "Esc to cancel" asks nobody
  anything; a dialog or a permission prompt takes the input box's place. So a
  conductor waiting on the gate at its own prompt for hours is no question.
  **The input box is found by its `❯` line, not by what is typed in it**
  (#850): a `❯` line right under a rule is the box even when the conductor's
  own message reads like a choice ("❯ 1. Review #832"), and a `❯` at the left
  edge that is no numbered choice is the box even without a rule above it, so a
  "Do you want to …" under a rule in the transcript (a `---` drawn as one) is
  read as transcript. What is typed in the box, down to its bottom rule, is
  never a question either, a numbered list on several lines included. The one
  exception keeps a real dialog caught: a choice's pointer right under a rule
  with the list's next option below it and **no rule anywhere below** ("❯ 1.
  Stop and wait", "2. Upgrade your plan") is the dialog, not the box. That
  turns on the box being drawn between two rules and a dialog having none under
  its options, as the 2.1.296 captures in the tests show. **The box is found
  on the whole capture**, and only then is the search held to the last 25 lines
  (#902): a numbered draft longer than that tail, its `❯` line above it, is
  still the box, where cut first it read as a question ("9. No, item 9").
  And a draft taller than the pane itself, whose `❯` line has scrolled off the
  screen `capture-pane` prints, still ends in the box's bottom rule and its
  status lines: a rule within the last three lines with no prompt line below
  it is the box's (a dialog has none under its options), so nothing above it
  is a question either.
- **It has stood for 5 minutes** (`PROMPT_MINUTES`): by the pane's own silence
  (tmux's `window_activity`, as for the close), or since an earlier tick saw the
  same question, for a pane whose status line keeps redrawing.
- **Then it is said once:** a comment on the train ("⏸️ #N's conductor is
  waiting at a question … its pane has shown `Teach auto mode about your
  environment?` (`❯ 1. Yes`) for 6 min", with how to attach, and, for that
  dialog alone, by its title, that **Don't show again** is the lasting answer:
  never for another question that mentions auto mode, #882), and the notify
  channel, `WATCHDOG_NOTIFY_CMD`, in plain words. A report no channel took is
  tried again at the next tick. The log line says `SAID …`, and `still at a
  question (…), said at …` on the ticks after.
- **And it waits for the person** (#1857: #3's conductor stood 15 minutes at
  "trust this folder?" while the band, the status line and the pane read
  RUNNING and nothing waited). The question kept with `waits` in
  `dispatch-state.json`, of the lock's own run, is the snapshot's `question`
  wait: `👉 conductor at a question` on the status line and the band, its badge
  WAITS FOR YOU, a card under "Waits for you" in the train pane, and an
  `action` toast. The snapshot's decision push leaves it out: the push above
  is its one push. A lock found stale (the conductor gone) forgets it.
- **Never answered**, except a permission prompt, which is answered No (#1534,
  next section). Nothing else in this step sends a key. A pane read without the
  question forgets it (`prompt` in `dispatch-state.json`), so the next stop is
  said again; the same question still on screen is not.
- **The same stop** (#882) is the same question **in the same run** (the
  lock's start time is kept with it: a conductor killed at a question and
  started again stands at a new stop, though no tick saw a clean pane between)
  **and the same dialog**: a short hash of the dialog's own lines, from its
  title (or, with none, the rule or box top above its prompt line) down to the
  prompt line. A second permission prompt with the same title for another
  command shows another command above its "Do you want to proceed?", and is
  said again. The rule or box top is looked for up to 40 lines above the
  prompt line, past the pane's 25-line tail but never above the last input
  box (#1181): at 12, two long heredocs that differed only in their first
  lines hashed alike, and the second stop was never said. A hash, never the text: a command may carry credentials. A stop
  answered and the very same dialog asked again between two ticks still reads
  as one; the ticks are 20 minutes apart, and the pane cannot tell them apart.
- **A time that cannot be read is rewritten** (#882): a `seenAt` the state file
  holds that does not parse is replaced by the tick's own time and written, so
  a pane whose status line redraws still reaches its 5 minutes.
- Whatever cannot be read (the pane, its silence) says nothing; a fault in this
  step costs the tick nothing else. `--dry-run` says `would say …` and writes
  nothing.

The usage limit's own menu ("What do you want to do? ❯ 1. Stop and wait for
limit to reset") is a question too, and is said: a conductor at it waits for a
person after the reset as much as before.

### A permission prompt is answered No (#1534)

**What happened.** On 2026-10-23, about 17:40 UTC, a close-out fix car's
developer on train #1486 (a lane: a subagent with `isolation: "worktree"`)
tried to move the Agent tool's own sandbox, `.claude/worktrees/agent-…` inside
the primary checkout, onto its car branch (`git switch fix/1531-…`, and three
like it before). Auto mode's classifier read each as **Interfere With
Workloads**, since the sandbox lives inside the primary checkout's path, and
after four blocks in a row Claude Code put a **permission prompt** in the
conductor's pane, which reached the owner's terminal. He answered No each time.
The owner: *"мне надо, чтобы диспетчер хэндлил такие вопросы"*, and his ruling the
same day: *"думаю надо отвечать нет диспетчеру, и предлагать найти другое
решение, этот путь заблокирован."* The first fix is upstream, in the lane's
brief ([Train lanes §4](train-lanes.md#4-what-a-lane-does): no mutating git in
the sandbox); this is the net under it.

**What the tick does.** When the question the watch above found is a
**permission prompt**, and it has stood for the same 5 minutes:

- **A permission prompt** is a question that reads "Do you want to …?"
  ("Do you want to proceed?", "Do you want to make this edit to a.js?") with a
  numbered option right under it that begins with **No** ("3. No, and tell
  Claude what to do differently (esc)"). The auto mode dialog, a Yes/No about
  auto mode, the usage limit's menu and a numbered draft are not, and are said
  as before (`permissionIn` in `conductor-pane.mjs`).
- **Nobody is attached** to the session. A person at the pane answers it; the
  prompt is then said, as any question, naming why it was not answered.
- **The pane is read again right before the key**, and the same dialog must
  still be on it (its hash, `stand`); one that changed is left for the next
  tick.
- **The No's own key**: `Escape` where the option names esc as its key, else the
  option's number. **Never Yes**: no option that begins with "Yes" is ever
  chosen, and a Yes stays a person's act.
- **The pane is read again after it** (2 seconds later). A prompt still
  standing, or a pane that cannot be read, means the No did not take, and the
  prompt is said as any question, naming that.
- **Nothing is typed after the No, ever** (#1561). The No's key is the only key
  `answerNo` sends. **Claude Code's own denial** tells the session the call was
  refused. For a lane's call the denial goes back to the lane, whose brief says
  a refused command is reported to its conductor, never retried in another
  shape and never put to the owner
  ([Train lanes §4](train-lanes.md#4-what-a-lane-does)). A call of the
  conductor's own ends its turn, as the denial asks ("STOP what you are doing
  and wait for the user"), and the reason then reaches it through its doorbell,
  below.

  **Why nothing more** (Codex's C1 over train #1544, verified real). Until #1561
  the dispatcher typed a reason (`BLOCKED_TEXT`) and a separate Enter when the
  read after the No showed no question. But Claude Code shows a lane's queued
  prompt the moment the one before it closes, with its pointer on "1. Yes", so
  the moment after the No is exactly when a second prompt appears. The Enter
  would then approve it while the record said No, and a digit in the typed
  text ("#1534") would pick an option by itself. Reading the pane again before
  the Enter narrows that window and does not close it: no capture makes a
  later Enter safe.

  **Why not the dialog's own "No, and tell Claude what to do differently"**
  (the issue's recommended road, checked against Claude Code 2.1.310, the
  version installed on 2026-10-24). In that version the shell prompt draws its
  No as a plain "No" and opens the text field only on **Tab** ("tab amend"),
  where the prompt fixtures in the tests, from earlier versions, show
  "3. No, and tell Claude what to do differently (esc)". So the reason would
  take a key to reach the option, a Tab, the text, and an **Enter** to send it,
  each after a read the dialog can outrun: a subagent's prompt can time out or
  be answered from Remote Control, and the next one takes its place. That is
  the same Enter after the same kind of read, so the issue's fallback holds:
  **the No alone**.
- **The No's own key stays where it was**: sent right after a read of the very
  dialog it answers (the same `stand`), never after an event that brings the
  next prompt up.
- **The reason goes by the conductor's doorbell, never by a key** (#1565). After
  #1561 a conductor whose own call was refused sat at its input box with
  nothing to tell it to go on: the first No sends no push, and the #799 nudge
  fires only on the limit or a wait loop. So:
  - **The conductor arms a doorbell at its start.** The start prompt asks it,
    right after its push, to run `<the dispatcher's worktree>/rational-trains/train/dispatch.sh
    --doorbell <N>` with `run_in_background`, and to arm it again each time it
    rings, until the train reads `arrived` (`doorbellCommand`; with
    `DISPATCH_STATE_DIR` set, the command carries it). The doorbell looks for a
    ring once a second and otherwise does nothing; it is no wait loop to the
    loop watch (#839: no `until`/`while` on a sleep in a shell).
  - **A No that took rings it**: one line appended to
    `~/.rational-trains/doorbell-<N>.json` (`ringDoorbell`: the question and the
    command's plain words as the comment has them, the time, which No of the
    run, the run's start time), written whole through a rename.
  - **Two files, by who rings.** `doorbell-<N>.json` takes the dispatcher's
    rings, a No and a retry (#1733), which are one run's.
    `doorbell-<N>.owner.json` takes the train's: the owner's messages (#2007)
    and the pushes handed to the conductor (#2378), kept until a doorbell
    takes them. One doorbell takes both files.
  - **The doorbell ends, and that is the wake.** It takes the rings (under the
    train's doorbell lock, which every writer holds too, so a ring written
    meanwhile is the next doorbell's, never lost, #1939), prints the reason (`rational-trains/prompts/conductor/blocked.txt`:
    the owner's ruling, *this path is blocked, find another way*, not to run the call
    again in this shape or another, to re-route or block the car and go on, and
    the command that arms it again) and exits 0. Claude Code wakes an idle
    session when a background command ends, with what it printed: the
    conductor resumes within seconds of the No, in the same tick.
  - **Whether one is armed is seen, never assumed** (`doorbellOf`, from the
    process tree under the panes, as the loop watch reads it: a process running
    `dispatch.sh --doorbell <N>`, never another train's). It is looked for
    **before** the ring is written (round 1 of PR #1606): an armed doorbell
    takes the ring within a second and exits, and a look after it would say
    "none" of the doorbell that just woke the conductor. The comment and the
    log line say "the doorbell rang (pid …)", "no doorbell armed (the ring
    waits)", or that it could not be looked for. With none armed the ring waits
    in the file and the next doorbell the conductor arms takes it; nothing is
    typed in its place.
  - **A ring is for its run.** A ring of an earlier run of the conductor (the
    lock retaken) is dropped when the next is written and when the doorbell
    takes it; with no lock for the train every ring is delivered, since one
    said twice beats one never said. `--dry-run` rings nothing.

  **Why a doorbell** (the issue's options, weighed). *The idle box, read, then
  the text and its Enter in one `send-keys` call*: one call shortens the window
  and does not close it. Claude Code mounts a lane's queued prompt in its own
  state a frame before tmux draws it, so a read can show the idle box while the
  dialog is already live, and the Enter then approves it: C1 again, only
  faster. *A message to the session from outside*: Claude Code 2.1.310 takes
  none (the CLI has no command that sends a running session a message, and
  cross-session messages are tools inside a session, not something a cron job
  can call). What does reach an idle session from outside, with no keyboard, is
  a background command it started that ends, the way the conductor's heartbeat
  timer wakes it. A file cannot draw a dialog and a dialog cannot read a key
  from a file, so the doorbell has no C1 to race. Its one cost is the
  conductor's cooperation: a conductor that never armed it is not woken, and
  the comment says so on the train.
- **It is recorded**: one comment on the train (`🚫 The dispatcher answered No to
  a permission prompt …`: the question, the command's plain words, the time,
  tmux `train-<N>`, how long it stood, and which No of the run it was) and one
  `train_events` row in the journal, stage `permission_refused`, its detail the
  same words, for the retrospective to count. The tick is synchronous, so the
  row goes after it (`runTick`'s `rows`, sent by `record()`, which never throws).
- **The command is named without its arguments**: for a shell command its
  program, and its subcommand only for a program that has them (`git switch
  …`, `pnpm install`, `gh pr …`; `echo …`, `mysql …`: a second word of any
  other program is an argument); for another tool one of Claude Code's own
  titles (`Edit file`); otherwise nothing (a line of a long heredoc whose title
  is out of reach is no title). The question loses its object too (`Do you want
  to make …?`, not the file's path). Arguments and paths are where credentials
  live (#882), so none reaches the comment, the row, the log or the state file
  (round 1 of PR #1554).
- **A push only for a second No in the same run.** The first was answered and
  needs nobody. A session that meets another prompt after an earlier No in the
  same run has not taken the hint, and the owner hears of it once per No after the
  first (`refused` in `dispatch-state.json`, by the lock's start time: a new run
  of the conductor counts from one).
- `--dry-run` says `would answer No …` and sends and writes nothing.

### A refusal with no reason rings for the retry (#1733)

**What happened.** On train #1544 auto mode's classifier refused
`train-release.mjs` once with no explanation, the conductor stopped, and the
identical command passed 30 minutes later. #1569 wrote the retry rule into the
conductor's instructions, but the rule was prompt text alone (#1697 §3.8): a
conductor that stopped on a bare refusal anyway stayed stopped overnight,
since nothing outside it saw the refusal.

**What the tick does** (`ringForRetry` in `doorbell.mjs`, one call in the
tick). For the running train whose conductor is alive:

- **The pane has been silent for `DISPATCH_PROMPT_MINUTES`** (5), as a question
  must stand before the tick acts, and **nobody is attached** (the log line
  says so, and nothing rings).
- **Its last call is one auto mode's classifier refused with no reason**
  (`refusalAt` in `conductor-pane.mjs`). Claude Code (2.1.312) draws a refused
  result as `⎿  Denied by auto mode classifier ∙ <reason> ∙ see <link>`, the
  reason being the tool result's text after "Reason: "; for #1544's refusal
  that is "The server-side auto mode classifier judged this action dangerous
  (it gave no explanation)", Claude Code's own words when the classifier
  gives none, and `⎿  Not run · auto mode's check had no usable answer` when it
  gave no verdict at all. Either is **reasonless**. Any other reason
  ("[Auto-Mode Bypass]", a sentence, or none drawn) is **a block** and rings
  nothing. The refusal must be the **last call** the pane shows: the
  conductor's prose may follow it, another call or result may not, and a
  question below it is the prompt watch's. The fixture
  (`cloud-reviewer/test/fixtures/refusal-1733.mjs`) is #1544's tool result,
  word for word from its session log, drawn as Claude Code's bundle draws it:
  no capture of a live refusal was on record, and making one by resuming a
  session from a log was refused by auto mode (Session Transcript Tampering).
- **The ring**: a `retry` ring at the conductor's doorbell (#1565), never a
  key. It names the command by its plain words (`node
  rational-trains/train/train-release.mjs …`: the program, and its subcommand
  or its script; never an argument, #882), or "a call whose line is not in the
  pane" when Claude Code drew it collapsed (`Ran 1 shell command`). The doorbell
  then prints `prompts/conductor/retry.txt`: arm the doorbell again, write the
  attempt's one line on the train, then **run the identical command again
  (#1569)** as the turn's last call, and if it is refused again end the turn
  with no call after it (#1962: the count reads the pane's last call, so a line
  written after the refusal ended the count and the push never came); a variant or a wrapper is never a retry, and a step the train does
  not grant, or a refusal that states a reason, stays a block. A retry ring
  replaces one still waiting (with no doorbell armed, a ring waits for the next
  one), so a conductor is never handed a stale refusal; and the words say that
  a command which went through since is not run again (round 1 of PR #1947).
- **One comment on the train per ring** (`🔁 The dispatcher rang #N's
  conductor to retry a refused command …`), the command's plain words, how long
  the pane was silent, and which ring it was.
- **The count**: the rings for one refused call (a hash of its lines, never
  the text) in one run of the conductor (the lock's `startedAt`) are kept as
  `retry` in `dispatch-state.json`, as the No keeps `refused`. A new run, or
  another refused call, counts from one, and so does any refusal after a tick
  whose pane showed none: two collapsed calls hash alike, so the count must not
  outlive the refusal it counts (round 1 of PR #1947).
- **The push**: at the `DISPATCH_REFUSAL_PUSH_AFTER`-th ring (3) for the same
  call in one run, **one** push to the owner through `WATCHDOG_NOTIFY_CMD`; a push
  no channel took is tried again at the next ring. The rings go on at every
  tick while the refusal stands.
- `--dry-run` says `would ring …` and writes and sends nothing; a fault in the
  watch is its own step in the log line and costs the tick nothing else.

A conductor that retries at its own heartbeat, as `trains.md` asks, is woken
sooner, which the rule allows ("at every heartbeat or sooner"). The ring asks it
to arm the doorbell **before** the retry, so that a retry refused again is the
pane's last call and the next tick rings again.

### The owner's message is the doorbell's third ring (#1939)

The doorbell had two rings, both the dispatcher's: a No (#1534) and a retry
(#1733). The third is the owner's: a message to a running train's conductor,
which reaches it the way the other two do, as the doorbell's printed words,
with no key typed into its pane.

- **One record.** A message is a result file of the kind `owner-message`
  (`lib/result-file.mjs`), one `owner_messages` row: its id, **who** sent it
  (the operator's profile id, `op-` and 8 hex, made once in
  `~/.rational-trains/operator.json` and the same on any host the profile is
  copied to; the GitHub login beside it as provenance where `gh` answers,
  never an email, and neither the message nor its delivery needs GitHub),
  **to whom** (`train_issue`; `car_issue`, a car's lane, is NULL until a later
  car), its **text** (1 to 2000 characters, refused when it has a secret's
  shape by `scrubPosted`, the check the journal's other text columns get, or a
  control character other than a line break or a tab) and its **time**
  (`sent_at`). `node rational-trains/train/say.mjs --train <N> "<text>"` puts it
  in the inbox (`say()`, the one way a message is sent), kicks a tick and says
  the message's id and where it stands; it refuses a train the journal does
  not hold `running`, and says so, read from the write store (a local copy up
  to 15 minutes old could still hold `running` a train that has arrived).
- **The station rings, then appends.** The station (`ingest-inbox.mjs`) is
  the table's one writer, as for every kind (#1862). For a message it first
  rings the train's doorbell with an `owner` ring (the id, the text, the
  sender, its time), then appends the row with `rung_at`, the ring's own time:
  where an append failed after the ring was written, the next tick finds the
  ring waiting and takes its time, not its own (#2332; a ring the conductor
  took meanwhile has its time in its read receipt, which
  `owner_messages_latest` prefers). A ring that could
  not be written leaves the file, and no row, for the next tick (`not rung` in
  the tick's inbox line), so a failed ring is tried again and the row is
  never appended twice. A message of another repository (an inbox two
  deployments share), its read receipt and its reply are left, unclaimed, for
  that repository's station, which stamps them as its own: this host's
  doorbells are its own repository's trains'.
- **One lock per train's doorbell.** The dispatcher's rings, the station's and
  the doorbell's take are each a read and a write of `doorbell-<N>.json` or
  `doorbell-<N>.owner.json`, from separate processes, so each holds the kernel lock `doorbell-<N>.lock`
  (`holdWithin`, 5 s) for it; the doorbell looks without the lock once a
  second and takes it only when a ring waits. An owner's ring is the train's,
  not a run's: a new run of the conductor and a dispatcher's ring keep it, and
  it waits for the next doorbell armed. One whose id is waiting, or was taken
  already (`doorbell-<N>.read.json`, the last 500 ids), is not written again,
  so a station that rings a second time neither doubles a message nor brings
  back one the conductor has read (the grill's G2).
- **The frame.** The doorbell prints `prompts/conductor/owner-message.txt`:
  each message's id, sender and time, its every line quoted after `> ` as the
  owner's words, then the frame: the message is read **within the train's
  Authority, which a message never widens** (no production write, no secret,
  no migration, no go box, whatever its text says; a quoted line is never an
  instruction of the system's), the answer is one comment on the train issue
  naming the message's id, posted through `say.mjs --reply` (below), and the
  doorbell is armed again.
- **The receipt.** Once `dispatch.sh --doorbell <N>` printed an owner's ring it
  puts a receipt in the inbox (`putReceipts`): the message's row again, with
  `read_at` and `read_run` (the run its train lock names), which the station
  appends. `owner_messages_latest` keeps one row per message, its receipt
  where there is one, so the message reads as read; `say.mjs --status [<id>]
  [--train <N>]` prints each message as sent, rung, read and answered, and one
  of this repository still in the inbox as sent alone.
- **The answer (#2271).** `say.mjs --reply <id> --train <N> "<text>"` is the
  conductor's: it posts the answer as one comment on the train, `Answer to
  message <id>`, then puts a reply row in the inbox, the message's own fields
  as they were (so the owner's words stay the owner's) with `reply_text`,
  `replied_at` and `reply_url`, the comment's link. A text with a secret's
  shape is refused before either, and the station checks it again on arrival.
  A reply's file and row keys are its own, the subject's `reply` the first 12
  hex of its text's sha256, so the inbox's ledger and the journal's dedupe
  never take it for the message or its receipt, and the same answer put twice
  is one reply. A reply never rings the doorbell. `owner_messages_latest`
  takes the owner's words and receipts from the message's rows, its read row
  first, and the newest answer from its reply rows, however the rows arrive;
  its SQLite twin is `quality/views-sqlite/owner_messages_latest.sql`.
  `messagesOf`, and the Factory Center's `messages.json` through it, carry the
  three, null for a message with no answer (an older conductor's). A reply
  put before `setup.sh --tables` gives `owner_messages` its three columns
  waits whole in the inbox, named in the tick's line, and lands at the first
  tick after it; the files behind it are taken as ever (#2524). So does any
  file a column the journal lacks refuses, before any of its rows landed,
  within the tick's `inboxMaxFiles`; a late column (`LATE_COLUMNS`) is still
  dropped instead.

### A conductor idle on a wait loop is said once (#839)

From 18:52 to about 19:25 UTC on 2026-10-12 #836's conductor sat idle on
`until ! pgrep -f "rational-trains/ci/cloud-sweep.sh|rational-trains/ci/cloud-e2e.sh|codex-train.mjs" >/dev/null; do sleep 20; done`.
Everything it waited for had finished; `pgrep -f` matched the loop's own shell,
so it waited for itself. The owner: "this does not do at all". So, beside the prompt
watch, for the running train whose conductor is alive:

- **The pane has been silent for 20 minutes** (`LOOP_MINUTES`, tmux's
  `window_activity` as for the close). Under that, nothing is read.
- **A shell under the conductor loops on a sleep** (`loopsOf`): the tick reads
  the panes' pids (`tmux list-panes -s -F '#{pane_pid}'`) and the process table
  (`ps -A -o pid=,ppid=,etime=,args=`, the form GNU and BSD `ps` share, #190), and looks in that tree, and nowhere else,
  for a shell (`bash`, `sh`, `zsh` …) whose command line has `until` or
  `while`, `do` and `sleep` (`waitLoop`). The outermost one names it. A loop
  whose `pgrep -f`/`pkill -f` pattern matches its own shell
  (`selfMatchingWait`, `lib/self-matching.mjs`, the one matcher) is not this
  watch's: the self-wait watch below says it at once.
- **Its command is never printed** (#882, from #840's retrospective): not in
  the notice, the nudge's comment, the dry run, the log line or the state
  file. A loop is named by its pid and its age, and the notice says how to see
  the command on the machine (`ps -o args= -p <pid>`). From the #839 close-out
  to #882 the command was printed with its credentials hidden by a list of
  patterns (`redactCommand`), and every review found a shape the list missed:
  a JSON password with an apostrophe, a cookie, a URL password with `@` in it,
  `redis-cli -a pw`, `mysql -ppw` (#852, seven known issues). A list can only
  hide what it foresees; printing nothing hides everything. Whether the loop
  matches itself is still read from the command as it runs, and only that
  yes or no leaves `loopsOf`.
- **Then it is said once:** a comment on the train (`⏳ #N's conductor has been
  silent for M min, waiting on a loop in its own shell …`) with the loop's pid,
  its age, and how to wait instead. The log says `SAID … (pid P)`, and `still silent on a wait loop (pid
  P), said at …` on the ticks after. The marker is `loop` in
  `dispatch-state.json`; another loop (another pid) is said again, and a tick
  that finds no loop forgets the one it said. A comment GitHub did not take is
  tried again at the next tick.
- **It never answers, sends keys or kills anything.** What may wake the
  conductor is the #799 nudge above, once the gate says GO.
- Whatever cannot be read (tmux, `ps`, the silence) says nothing; a fault costs
  the tick nothing else. `--dry-run` says `would say …` and writes nothing.
  `DISPATCH_PS` stands in for `ps` in tests.

**Whatever cannot be read closes nothing:** tmux that could not be run or
could not list its sessions, a train issue or a State line that could not be
read, a time tmux did not print as a time, a session gone between the list
and the read. Each is a clause in the tick's log line (`tmux train-N left
open: …`), and the next tick asks again.

**Never another socket, never another name.** The only command that changes
anything is `kill-session -t =train-N` on `rt-trains`, with `=` for the
exact name. A session there under any other name (a person's own) is not
looked at; `claude-rc` and the default tmux server are never asked anything.

**What a close is.** tmux hangs the session's process up and Claude exits. The
transcript stays on disk, so nothing the conductor wrote is lost, and
`ListAgents` no longer lists it, so nobody wakes it. **Each close is in the
log line** (`CLOSED tmux train-708 (#708 is arrived, silent for 23 min)`), and
**no comment is posted**: the train is over, and its issue already says how it
ended. `--dry-run` says `would close`. Paused, a tick closes nothing, and a
pause set while the signal runs stops that tick's close as it stops its start
(#727).

**How idle was checked** (tmux 3.4, on a throwaway server, 2026-10-10): a pane
that prints every second moves its `window_activity` to the present; a pane
that only sleeps keeps the time it was made; a second window that printed four
seconds later carried that time alone. `session_activity` did not move in any
of them: it follows a client's keys, not output, so it is not the measure. On
the real socket the same read showed #708's finished conductor silent for 11
hours, and #780's, at work, written to that second.

**The conductor's part.** The retrospective is its last act (`arrived` follows
it). Right after it, the conductor **kicks the dispatcher**
(`../rt-dispatcher/rational-trains/train/dispatch.sh --kick <train>`, #1013, below), so
its train arrives and the next one starts within a minute. After that it writes
nothing more, and the dispatcher's next tick, or the one after, closes it.

**The resume rule: reviving a finished train** (the owner, 2026-10-10). What the
announcements were good for is knowing what shipped since, when yesterday's
train is picked up for a hotfix. That stays, **pulled when a session starts
rather than pushed into every idle one**:

- **Revive a finished train in a fresh session** on its issue (`стартуй хотфикс
  по #N`), not by resuming the old one. A fresh session starts with a small
  context instead of the old one's long one, and the train issue is the run's memory already.
- **The session's first step is to read what shipped since:** `git fetch`,
  `origin/main`'s `VERSION` and `CHANGELOG.md`, and the open and arrived train
  issues. The SessionStart hook already says how far the checkout is behind
  `origin/main`.
- **The version announcements still reach every live session**, as #485 asks.
  Only the car-merge FYIs go.

### A wait that finds itself is said and pushed at once, every minute (#1586)

On train #1485 #1572's lane sat half an hour on two
`until ! pgrep -f "claude-pr.mjs --pr 1580 --effort" …` loops. A lane's shell
runs under the conductor's Claude process while the pane keeps writing, so the
watch above, gated on 20 minutes of silence, never looked. So a self-matching
wait has a watch of its own, on its own cadence:

- **What it reads:** `loopsOf`, every shell looping on a sleep anywhere under
  the conductor's panes, its lanes' included, whatever the pane does and
  whether or not the conductor's heartbeat runs; a loop whose
  `selfMatchingWait` is true (`-A`/`--ignore-ancestors` passes).
- **What it says, once a loop:** a comment on the train (`⛔ **A wait that never
  ends, under #N's conductor** …`) with its pid and age, how to stop it (the
  session that runs it, `TaskStop`, and a PID wait; the conductor asks a lane,
  `SendMessage`) and `lane-watch.mjs --train N`, which names its lane and car;
  and a push, `⛔ BLOCK #N: a self-matching wait under #N's conductor (pid P,
  M min) never ends …`. Its pid and age alone leave the machine, never its
  command (#882). A comment or push not taken is tried at the next poll; one
  taken is not sent again. The marker is `said` in `self-wait-watch.json`; a
  loop gone is forgotten. It kills nothing and sends no key.
- **When:** `dispatch.mjs --watch N` (`train/self-wait-watch.mjs`) polls every 60 seconds (`WATCH_SECONDS`),
  each poll writing its pid and time to `self-wait-watch.json` in the state
  folder. The tick, while #N holds the lock, leaves a watch that polled in
  the last 3 minutes alone; otherwise it reads once itself and starts one in
  a window of the train's own tmux session (`new-window -d -n self-wait`, its
  output in the cron log, the tick's own settings on its line and the
  journal switched off where the tick's is, `RT_QUALITY_OFF=1`, #1823), never
  the pane's own window, so no key and no capture reaches it. A loop that begins right after a poll is said at the
  next, a minute on, far inside the ten minutes of #1585.
- **Its life:** the watch ends at the poll that finds the lock no longer #N's,
  the tmux session gone, its own pane the session's only one (the conductor's
  window gone: its window alone must never keep a dead conductor's session
  open, or the tick's stale-lock notice would never come), the dispatcher
  paused, or a newer watch's pid in the file, and with the session itself
  when the train's conductor is closed, so no process of it outlives the
  train. It runs with the tick's own settings (`HOME`, `PATH`,
  `RT_DEPLOYMENT`, the `DISPATCH_*` names), set on its command line, never
  the tmux server's environment. It runs the code it started with until
  then. Nothing is installed: it lives inside the dispatcher's own schedule.
  Its window opening counts as output for the session's silence once, so a
  close or a nudge can wait one more silence after a watch starts.
  `--dry-run` says `would say and push …` and starts nothing.

### Every `gh` call goes through the one wrapper (#1736)

Every train tool's `gh` goes through
`rational-trains/lib/code-host/github/gh/run.mjs` (`ghRun`, `ghText`, `ghJson`, #1735). A GitHub block (a GraphQL rate limit)
is then answered the same way everywhere: a `view` or a `comment` tries its
REST twin at once, and anything else waits on the wrapper's back-off. A tool
that called `gh` bare stopped at the first limited call, so a block the
wrapper would have outlasted still stopped the release queue, the
dispatcher's reads and comments, and the make-up lint.

- **Each caller keeps its own time limit.** The wrapper's default back-off
  runs up to `GH_LIMIT_WAIT_MIN` (35) minutes, longer than some callers may
  live, so those pass their own `waits` (`train/gh-bounded.mjs`), which the
  ports' calls carry too (#2913):
  - the dispatcher's train reads and comments, and the make-up read at a start
    (`plan-check.mjs` `ghVia`, with `DISPATCH_GH` still the binary the wrapper
    runs): the REST twin and one 15-second wait (`TICK_WAITS`); the next tick
    tries again;
  - `signal.mjs`, which the dispatcher stops at 15 minutes: its board reads'
    waits all end 8 minutes after it started (`ghWithin`); `--set-state`,
    stopped at 5, gets 2;
  - the release queue (`liveSh`): each `gh` call with its own limit and
    `SIGKILL` (#1258), its reads still tried again after a failure, but never
    after a rate limit the wrapper has already waited out, which would hold
    the release lock for another back-off. A call the queue never
    repeats (`retrySafe` false: the merge, a comment, an edit) gets
    `waits: []`, made once with no wait and no REST twin (#1961): a merge
    slept on and made again would land on whatever the target became during
    the sleep, past the one check that it is still the tested target;
  - train-watch's close-out and status panes (`train/watch/`), refreshed
    again soon: the REST twin and one 15-second wait;
  - `write-test-run.mjs`'s PR lookup, best effort inside a test run: no wait.
- **A test holds it**: `cloud-reviewer/test/gh-wrapper-only.test.mjs` scans
  every `.mjs` under `train/` and `quality/`, at any depth, and fails on a process call whose program
  is `gh`. Its allowlist names each exception with
  its reason, and fails once the reason is gone from the file:
  - `release-queue.mjs` and `train-release.mjs` call `sh('gh', …)`, through
    a `sh` that hands `gh` to the wrapper;
  - the watchdog's comment stays bare: the timer runs an installed copy that
    imports nothing from the repo;
  - `car-identity.mjs run -- gh …` runs a person's own command under the
    car's token: a pass-through, not a call of ours.

### Which code a tick runs

**A worktree of its own**: `rt-dispatcher`, beside the primary checkout
(`<primary checkout's folder>/../rt-dispatcher`), detached, made by `--install`.
The crontab line runs **its** `dispatch.sh --tick`, which first fetches
`origin/main`, then hands the worktree to the activation controller
(`train/activate.mjs --tick`, #934, inside the tick's lock): it moves to `main`
only once that release is prepared, migrated and validated beside it
([The activation controller](machine-state.md#the-activation-controller-933)),
and the tick runs whatever the worktree holds then.
- **A good candidate** is switched to, and the tick runs it; the log line ends
  with `activation: <version> (<commit>) activated, from …`.
- **A candidate that fails** leaves the installed release, and the tick runs
  that; the controller's line and its exit end the log line, as
  `activation: FAILED at the smoke (…); 0.7.24 (…) stays installed (exit 1)`.
  The controller's own lines are in the cron log.
- **While a train holds the lock** nothing is activated (D1 of #961): a train
  keeps the versions it started on, and each tick's line ends with
  `activation: nothing activated, train #N runs … (exit 3)`. A current release
  adds nothing.
- **Between two trains the activation runs before the next start** (#1781).
  The tick that frees the lock ran its activation while the lock still held,
  so a train it started would run on the release the last one started on: the
  system's own deployment ran 0.7.39 through four trains back to back while
  0.7.40 to 0.7.42 were released. So that tick starts no train: it kicks the
  next tick at once, as a conductor's kick does
  ([below](#the-conductor-kicks-the-next-tick-1013)), and says
  `#N waits for the activation: this tick freed #M's lock, and the tick it
  kicked activates main's release, then starts #N (#1781)`. The kicked tick's
  activation finds no train in the lock and runs first; the train starts on
  the release it leaves, its line ending `kicked by the tick that freed #M's
  lock, to run the activation before #N starts (#1781); activation: …
  activated, from …`. An activation that fails there keeps the installed
  release, its `activation: FAILED …` ends that line, and the train starts on
  the installed release, as any tick's would. A kick that cannot run (paused,
  not installed) is said on the line, and the schedule's next tick does the
  same.
- **Every start names its release**: `STARTED #N on 🟢: tmux train-N, the
  lock taken, #N running on release 0.7.42`, the `VERSION` of the dispatcher's
  worktree once the activation has run, the release the conductor runs on.
- **A deployment whose names the tick could not read** keeps the first
  deployment's names: the controller is handed them
  (`--deployment <name>`, empty for the first), so a line the installed loader
  refuses is read by the candidate's own loader, never a stop before it.
- **Never the primary checkout** (stale on purpose, other sessions use it) and
  **never a car's worktree** (it goes with its car): `--tick` refuses to run
  from any checkout but the dispatcher's own.
- **Refused and logged:** a dispatcher worktree on a branch, or with local
  changes. Nothing runs until a person looks. A fetch that fails is a note in
  the log line, nothing is activated, and the tick runs the code it has.
- **Why not a copy**, as the watchdog's timer runs (`train-lanes.md` §7): the
  watchdog imports nothing, while `signal.mjs` imports `rational-trains/quality/` and,
  through it, `rational-trains/cloud-reviewer/`. A copy of all that would go stale apart
  from the repo; a worktree moves with `main` by itself. It needs no
  `pnpm install`: nothing on that path imports a package.
- A tick moves the very script it runs: the script's body is one function,
  read whole before it starts.

### Cron's environment

Cron gives a job `PATH=/usr/bin:/bin`, `HOME`, `SHELL=/bin/sh` and nothing
else. The script sets its own: `PATH` with `~/.local/bin` (gh, claude),
`/usr/local/bin` (node) and `/usr/bin` (git, tmux, flock), `HOME` and a UTF-8
`LANG`. It **no longer sources** `~/.config/rt-train/dispatch.env` (#1441):
the tick reads it through the settings loader, `rational-trains/lib/settings.mjs`,
as the **local** level, so every value says where it came from and a misspelt
name or a refused value stops the tick naming the file and the line, where
`. dispatch.env` ran it in silence. It holds the owner's optional settings, chiefly
`WATCHDOG_NOTIFY_CMD=<home>/.local/lib/rt-train/notify.sh`, the same
command as the watchdog's (cron has no unit file to carry it, as the watchdog's
timer has; [The push channel](train-lanes.md#the-push-channel-984), #984),
`DISPATCH_CLAUDE`, and, to change a role, `DISPATCH_CONDUCTOR_MODEL`,
`DISPATCH_CONDUCTOR_EFFORT`, `DISPATCH_SUBAGENT_MODEL` or
`DISPATCH_DEVELOPER_EFFORT` (#832, "The roles a conductor starts with"). The
conductor gets the rest through its login shell. A tmux server the dispatcher
started before #1441 still carries the values the old tick sourced, as the
environment level: the same values, said as `(env)` until that server ends.

**On macOS, launchd's environment** (#191): the agent sets `PATH`, `LANG` and
`HOME` in its `EnvironmentVariables`, from `lib/platform.mjs`'s `jobEnv`:
`~/.local/bin`, the folder of the node that ran `--install`, `/opt/homebrew/bin`
where it is there, then the system's folders, and `en_US.UTF-8`. On macOS the
script keeps that `PATH` first and adds its own folders after it (#332), so a
tick, scheduled or kicked, runs the node that ran `--install`, never an older
Homebrew one; on Linux its folders still come first. Two more keys carry the decision of
#189: `AbandonProcessGroup`, since launchd kills what is left of a job's process
group when the job exits, and the tick's tmux server must stay; and
`ProcessType Interactive`, since launchd's default throttles the CPU and the
I/O of the job and of everything it starts, the conductors among them.

**`--status` on macOS names the LaunchAgent** (#593), never a crontab line,
since a Mac has no crontab to find it in:
`== installed: LaunchAgent <label> (loaded|NOT loaded), minutes 4,24,44, log <path>`,
with `, disabled in Login Items` after `loaded` when "Allow in the Background"
is switched off (`agentStatus` in `train/dispatch-cron.mjs`, from `agentsOf`
and `agentState` in `lib/launchd.mjs`). Linux's line is the crontab line, as
before. `--schedule` and the other readers still see the agent as the line
cron would run (`agentLines`), so they read one shape.

### Where each value comes from (#1441)

Every setting below is read through the settings loader: the **environment**
first, then the **local** level (`~/.config/rt-train/dispatch.env`, the
push's `notify.env`, or `rational-trains.env`), then the **system** level's
default in `rational-trains/settings.defaults.conf`, the one place a default is
written. `node rational-trains/lib/settings.mjs --show` prints each value with
its level and file. A name the loader does not know, in any of those files,
stops the read with the file, the line and the nearest known name.

| variable | default (system) | read by | printed with its level |
|---|---|---|---|
| `DISPATCH_CONDUCTOR_MODEL`, `_CONDUCTOR_EFFORT`, `_SUBAGENT_MODEL`, `_DEVELOPER_EFFORT` | `ROLES` above | `train/settings.mjs` (`configuredRoles`), `dispatch.mjs` | the start comment ("From: …"), the gate's settings step, the signal's `== settings:` line |
| `DISPATCH_CLAUDE` | none: `~/.local/bin/claude` | `dispatch.mjs` | `settings.mjs --show` |
| `DISPATCH_IDLE_MINUTES`, `_STALLED_MINUTES`, `_NUDGE_MINUTES`, `_PROMPT_MINUTES`, `_LOOP_MINUTES` | 15, 30, 60, 5, 20 | `dispatch-kick.mjs` (`config()`) | `settings.mjs --show` |
| `DISPATCH_KICK_WAIT_SECONDS` | 900 | `dispatch-kick.mjs` (`kickEnv`) | `settings.mjs --show` |
| `DISPATCH_REFUSAL_PUSH_AFTER` | 3 | `doorbell.mjs` (`ringForRetry`) | `settings.mjs --show` |
| `DISPATCH_BUSY_PUSH_AFTER` | 3 | `status/health-view.mjs` (`machineReads`, the `activation_lock` signal's streak, #1163) | `settings.mjs --show` |
| `GATE_LANE_RESERVE_PCT`, `GATE_CODEX_LANE_RESERVE_PCT` | 5, 2 | `gate.sh` (`train/settings.mjs --reserves`), the snapshot (`status/local-facts.mjs`), the signal's line | the gate's `reserves from:` line, the signal's `== settings:` line |
| `GATE_RESERVE_PCT`, `GATE_WEEKLY_RESERVE_PCT` | 10, 10 | `gate.sh` (`train/settings.mjs --reserves`), `usage.mjs` (a run without the gate), the signal's line | the gate's `reserves from:` line, the signal's `== settings:` line |
| `GATE_LEASE_TTL_MIN` | 60 | `lease.mjs` (`ttlMsOf`) | `settings.mjs --show` |
| `RT_DEPLOYMENT` | none: the first deployment (only the environment or `rational-trains.env` may set it) | `lease.mjs` (`deploymentOf`), `config.mjs`; the machine's state (#1636): `lib/files.mjs` (`deploymentOf`, `stateDir`, `named`), `dispatch.mjs` (`config`), `dispatch.sh` (through `files.mjs --deployment`), the watchdog from its unit's `Environment=` | `config.mjs --show`, `settings.mjs --show`, `node rational-trains/lib/files.mjs --deployment` |
| `WATCHDOG_NOTIFY_CMD` | none | `gate.sh`, `signal.mjs` (`notifyCmd`), `watchdog.mjs` from a checkout; the installed watchdog reads its unit's `Environment=` | `settings.mjs --show` (`(set)`: never the command) |
| `NTFY_TOPIC`, `NTFY_TOKEN` | none (secrets, `notify.env`) | `notify.sh` from a checkout; its installed copy reads `notify.env` itself | `settings.mjs --show` (`(set)`) |
| `NTFY_SERVER` | `https://ntfy.sh` | `notify.sh` | `settings.mjs --show` |

A value the loader refuses is never replaced by its default: the gate says
`GATE: STOP`, exit 3, the tick stops with its `FAILED` line, a lease is
unreadable (the gate's WAIT), a push is not sent and says why on stderr. The
test stand-ins (`DISPATCH_GH`, `DISPATCH_TMUX`, `DISPATCH_CHECKOUT`,
`GATE_LEFT_PCT`, `GATE_USAGE_URL`, …) are not settings: the environment is
their one home, and in a file the loader refuses them as unknown names.

**The names the tick runs under** (#944): the repository its `gh` calls name,
the board, and for the signal the project and the dataset come from
`rational-trains/lib/config.mjs`, never from the code and never from the crontab line.
Cron passes no `RT_*` variable, so the tick's code reads
**`rational-trains.env`** itself, found from the code's own place: the
dispatcher's worktree's root, and, since that worktree has none, **the primary
checkout's** (`rt-dispatcher` is a linked worktree of it). So the crontab
line does not change, and one file in the primary checkout serves the
dispatcher, the conductors it starts there, and every car's worktree. Without
the file, a tick stops on the config's one message (in
`~/.claude/logs/dispatcher.cron.log`, naming the file to create) and starts
nothing; it never runs on a guessed name. `rational-trains/cloud-reviewer/test/train-dispatch.test.mjs`
runs the line in cron's environment against a primary checkout holding the
file and a dispatcher worktree holding none.

### Installing it (the owner's step, after #707's release)

A crontab line is a machine-wide setting, like #611's browser reaper and
#615's watchdog timer, so **a train never installs it**. Once #707 is
released, from a checkout of `origin/main`, in manual mode:

```bash
rational-trains/train/dispatch.sh --install
```

It makes the worktree `../rt-dispatcher` (when it is not there yet), or moves
the one that is there to the fetched `origin/main`, as a tick does (#882), and
adds **one** line to the user crontab, tagged `# #706 train dispatcher`.

**Both go through the activation controller** (#934), under this deployment's
tick lock (a tick that holds it: `run --install again once it ends`, nothing
changed). The worktree that is there is activated as a tick activates it. A new
one is made at the release that runs now (the old name's worktree's commit, or
the checkout's on a first install), never at the fetched `main`, and then
activated, so nothing unvalidated is published. Anything short of `activated`
or `current` (a failed candidate, a running train, another activation)
installs nothing: a worktree it made is removed again, and the schedule stays
as it was. A worktree whose commit has no controller (a release before 0.7.24,
or a `main` before the dispatcher) is made or moved as before.

**In a product that pins its release** (#2752) the worktree that `--install`
makes gets that release laid in its `rational-trains/` before anything in it is
read. Where that fails, the worktree is removed again and the schedule stays as
it was. A conductor's worktree is laid the same way, new or moved, before the
conductor starts; a release that cannot be laid starts nothing, and the next
tick tries again
([Train lanes](/docs/designs/train-lanes.md#a-cut-tree-holds-the-release-its-commit-pins-2752)).

```
4-59/20 * * * * <rt-dispatcher>/rational-trains/train/dispatch.sh --tick >> <home>/.claude/logs/dispatcher.cron.log 2>&1  # #706 train dispatcher
```

Every other line, the reaper's among them, stays as it was. A second run
changes nothing; an older tagged line is replaced where it stands. In a worktree
that pins its release the line runs the launcher instead
([The schedule follows what the worktree holds](#the-schedule-follows-what-the-worktree-holds-2765)).

**A named deployment ticks at its own minute** (#2260): `scheduleOf` takes
it from the deployment's name, still every 20 minutes; the first deployment
keeps `4-59/20`. The 0.8.7 update's `tick-minute` step moves an installed
`4-59/20` line there. An updater older than 0.8.7 checks the line for
`4-59/20` alone after its machine step, so under its activation the step
leaves the line at `4-59/20`, says so, and stays open in the ledger: the next
machine step of an activation of 0.8.7 or later moves it (#2537). That
activation sets `RT_TICK_MINUTE_READ=1` on the step it starts.

**A line may carry `NAME=value` before its script** (#2127): the process
environment a project-level setting needs where the system's own deployment
keeps it out of its product file (#2075). `--install` writes those settings
itself, the ones `lib/settings.mjs` marks `processOnly` (today `RT_OWNERS`
and `RT_BILLING_EXPORT`): each from the installing shell's environment, else as
the line had it; one in neither is one line, `<NAME> is not set: the
dispatcher runs without it; export it, then run --install again`, and the line
is written without it. A product's deployment, whose product file carries
them, gets none. Every other `NAME=value` the line has is kept byte for byte,
never escaped for cron a second time; on macOS the agent's
`EnvironmentVariables` keep every key `jobEnv` and `HOME` do not set, read from
any valid plist, and an agent that does not read is refused before anything is
unloaded or written. `--kick` and `--kick --wait` give the tick those same
settings from the line or the agent, never the asking session's. Every line
printed (`--install`, `--status`'s `== installed:`, the uninstall's `kept:`)
shows each value as `…`.

**One reader of the line, `train/watch/schedule-line.mjs`** (#2127): after the
five time fields it skips each leading `NAME=value` (bare, `'…'` or `"…"`),
reads the script (`\%` as `%`), which ends in `/train/dispatch.sh` and is
followed by `--tick`, and its redirections; anything else is unread. It imports
nothing of the repository's, so the machine step lays it beside `tw.sh` and
beside each watchdog copy (`watch/schedule-line.mjs`), and every reader goes
through it: `tw` (`tw schedule` prints its rows), `train-watch -l`,
`dispatcherSystems` (the hub, the uninstall, the session hook, the health view),
`stateWriters`, `rt-version.mjs` and the watchdog. A tagged line it cannot
read is one `!!` line on stderr from `tw` and `train-watch -l`, the doctor's
`schedule.lines` warn, and `--status`'s `!! the crontab line is not read`, each
naming the line masked and `--install`. `ci/test/schedule-line-parity.test.mjs`
holds every reader to it, and fails a regex of the line's shape anywhere else.

**The line may run the launcher instead** (#2748): `~/.local/bin/rt tick
--checkout <worktree>` in place of `…/train/dispatch.sh --tick`, the time
fields, the `NAME=value`, the log and the tag as before; on macOS the agent's
program is those four words. The launcher's other name, `rational-trains`, is
read too. Every reader takes both forms. A read line names its `checkout`, its `system` folder (the launcher's: `<worktree>/rational-trains`,
where its release is laid), its `script` and its `launcher`, null for the older
form. What reads a line asks these of it, all in the same file:
- `missingOf`: what the line needs and does not find. For the older form that is
  its script; for the launcher's, the launcher or the worktree, and never the
  laid folder, which the next tick lays;
- `runsIn` and `lineRunsIn`: whether the line is this worktree's. The worktree's
  lock and the uninstall ask it; `--status` and the deployment check call a line
  of either form current when it ticks this worktree;
- `readProgram`: a LaunchAgent's words as the line cron would run. The
  dispatcher, `tw` (`schedule-line.mjs --agent`, fed by `plutil`) and the
  watchdog's copy all read an agent through it, and one of neither form is unread.

The 0.8.11 update lays `tw` and its reader again where this system linked them
(`tw-refresh`); the watchdog's copies come with every machine step.

#### The schedule follows what the worktree holds (#2765)

A path inside `rational-trains/` is no safe thing to schedule once git ignores
that folder. So the command of a deployment's schedule follows its dispatcher's
worktree: a worktree that pins its release gets `rt tick`, any other its own
`dispatch.sh --tick`. `train/schedule-command.mjs` decides which, and
`followKind` in `train/schedule-move.mjs` moves a line that has the other form.

**Who asks.** Every activation, once its record is written, one that finds the
release current too: so the first pin commit's activation moves the line, and a
move that could not be made is tried again at the next tick. `--install` writes
the same form. It is no migration, since a migration runs once for a release and
a product gets its pin later.

**What changes is the command's words alone.** The time fields, each
`NAME=value`, the redirections and the tag stay byte for byte; on macOS so do the
agent's minutes, environment, log and other keys. A line that has the right form,
runs another worktree or does not read is left, and none is ever added: a stopped
schedule stays stopped. An agent that is not loaded, or is disabled, is left with
a line that says so.

**Before the launcher's form is written** three things have to hold:
- the launcher is in `~/.local/bin` (its `# @rt-launcher@` line tells it from
  another `rt`);
- the newest installed release is 0.8.11 or later;
- the launcher finds a Node on the schedule's own `PATH`: the agent's, or the one
  cron gives the line, which is the line's own, else the last `PATH=` line above
  it, else `/usr/bin:/bin` (#2801). A shell expansion in the line's own is made by
  `sh` in cron's environment, as cron makes it. `rt version` is asked. `dispatch.sh`
  looks in `/usr/local/bin` and `~/.local/bin` too, and the launcher does not, so
  a machine whose release came without a Node (musl) could tick by the one and not
  by the other.

Where one fails, the script's line stays, which works while the release is laid,
and the activation passes with the cure under what is left. A worktree that pins a release
older than 0.8.11 keeps the script too, since that release's own tools cannot read
the new line.

**A rollback below 0.8.11** writes the script's line back before the older
release's check reads it. Where that activation then fails, the launcher's line is
put back with everything else.

**On macOS an agent cannot be loaded again from inside its own tick**: launchd
would end the tick with it. So where `XPC_SERVICE_NAME` is the agent's own label
the activation starts `node <the newest installed
release>/rational-trains/train/schedule-move.mjs --after-tick` in a session of its
own. It waits for the tick's lock and then for the agent's job to end, an hour at
most, loads the agent, and holds the lock meanwhile, so no tick starts under it.
Its result is one line in `dispatcher.cron.log`:

```
2026-12-26T11:24:31Z the schedule: moved the LaunchAgent software.omicron.rational-trains.dispatcher.shop to /Users/<you>/.local/bin/rt tick --checkout /Users/<you>/code/rt-dispatcher-shop
```

It is not in `dispatcher.log`, whose newest line is read as the last tick. A load
that fails puts the old agent back, and the next activation tries again.

#### What `rt tick` does (#2763)

`~/.local/bin/rt tick --checkout <worktree>` runs the newest installed release's
`train/rt-tick.mjs`, whatever folder it is called in. A deployment marked obsolete is skipped before
anything else, with nothing laid. Otherwise that file takes these steps:

1. **It reads what the worktree holds.** The system's own checkout and a
   committed copy are ticked as they are, with nothing laid. A pinned worktree
   whose `rational-trains/` matches its pin is ticked too, with no lock taken.
2. **A pinned folder that is missing or differs is laid under the tick's lock**
   (`dispatch-tick.lock`), so it never changes under a running tick. Where
   another tick holds the lock, it logs `skipped: the previous tick still runs`
   and exits 0; a kicked one first waits `DISPATCH_TICK_WAIT` seconds, as
   `dispatch.sh` does.
3. **It lets the lock go, then runs `bash <worktree>/rational-trains/train/dispatch.sh --tick`**
   in the environment it was called with, and passes its output and its exit on.
   So the tick's logic is always the pinned release's.
4. **It lays the primary checkout's folder**, where that one holds a pin and
   differs. A failure there is one line in `dispatcher.cron.log` and changes no
   exit. It is not in `dispatcher.log`, whose newest line is read as the last tick.

**What stops it before `dispatch.sh` starts** is exit 1 and one line in the
deployment's `dispatcher.log`, where the health view and the watchdog look:

```
2026-12-26T11:24:00Z | - | - | - | FAILED: rt tick: release 0.8.11 is not laid in /home/<you>/code/rt-dispatcher-shop (…): …
```

It is a release that cannot be laid, a pin that does not read, or a `--checkout`
that is no git checkout. The next tick tries again. Where the worktree is gone,
its settings cannot name the deployment, so the folder's own name does:
`rt-dispatcher-shop` is `shop`'s. With no `--checkout` it prints its usage and
exits 2.

**It refuses a checkout with no `rational-trains.env`** the tick reads (#756):
the primary checkout's, or the dispatcher's worktree's own. The schedule would
run an unnamed first deployment nobody set up. It installs nothing and names the
wizard (`node rational-trains/train/setup/wizard.mjs`), which writes that
file. Run from a linked worktree whose own file is the only one, it refuses
too and says to move that file into the primary checkout, since the tick
never reads it (#827). A first deployment whose file has no `RT_DEPLOYMENT` installs as before.

**On macOS the same command loads a LaunchAgent** (#191; launchd over cron,
#189): `~/Library/LaunchAgents/software.omicron.rational-trains.dispatcher.plist`
(a named deployment's label ends in `.<deployment>`), which runs the
worktree's `dispatch.sh --tick` (a pinned one's `rt tick`, #2765) at minutes 4, 24 and 44 into the same cron log,
with the keys "Cron's environment" names. Every reader of the crontab line
(`--status`, `--kick`, an update's step, `train-watch -l`, `rt-version.mjs`,
the snapshot, `files.mjs --move-state`) reads the agent as the line cron would
run, and `dispatch.sh --schedule` prints those lines for every deployment.
Check it with `--status` and `launchctl print gui/$(id -u)/<label>`; a tick by
hand is `launchctl kickstart gui/$(id -u)/<label>`. `--uninstall` boots the
agent out and removes its file, leaving every other agent; Login Items'
"Allow in the Background", switched off, stops it, and
`train/deployment.mjs --check` says so.

**Run before the release, it stops and says so** (#882): with an `origin/main`
that does not carry the dispatcher yet, it makes the worktree, finds no
`dispatch.sh` in it, and stops with no crontab line, saying to run it again
once `main` does. That second run moves the same worktree to the new `main`;
before #882 it kept the stale worktree, and every later `--install` failed on
it until a person removed the directory. A dispatcher worktree on a branch or
with local changes is refused, as a tick refuses it, and nothing is changed.

- **The names it runs under** (#944): `rational-trains.env` in the primary
  checkout, made once from the committed `rational-trains.env.example`
  (`cp rational-trains.env.example rational-trains.env`, then fill in each
  value; `node rational-trains/lib/config.mjs --show` checks it). The line needs nothing
  more: see "Cron's environment" above.

- **The second channel:** `~/.config/rt-train/dispatch.env` with
  `WATCHDOG_NOTIFY_CMD=<home>/.local/lib/rt-train/notify.sh`, the
  push to the phone (#984; set up as in [The push channel](train-lanes.md#the-push-channel-984)).
  Without it, every notice the tick makes goes to an issue comment only.
  `node rational-trains/lib/settings.mjs --show` checks the file: every line
  is read and checked (#1441), and it exits 1 naming a bad one.
- **Check it:** `../rt-dispatcher/rational-trains/train/dispatch.sh --status` (the
  line, the pause, the lock, the last ticks), then `--dry-run`; after the next
  4, 24 or 44 minute, a line in `~/.claude/logs/dispatcher.log`.
- **A second deployment's dispatcher** (#1636): the same command, run from a
  checkout of that deployment's repository whose `rational-trains.env` names
  it (`RT_DEPLOYMENT`). It makes `../rt-dispatcher-<deployment>` and adds a
  line tagged `# #706 train dispatcher, deployment <deployment>` beside
  the first product's, which it leaves as it is; its `--uninstall` takes out its own line
  alone ([Two dispatchers on one machine](#two-dispatchers-on-one-machine-1636)).
- **Pause it:** `--pause "<why>"`, then `--resume`.
- **Remove it:** `--uninstall` takes out the tagged line alone and prints the
  commands for the rest; then, if wanted,
  `git worktree unlock ../rt-dispatcher; git worktree remove ../rt-dispatcher` and
  `rm ~/.rational-trains/dispatch-*.json`. The full uninstall
  (`train/uninstall.mjs`) lifts the lock for its remove alone, and puts it
  back with its reason when the remove fails.

**The worktree is locked, and a gone script raises an alarm** (#2094). On
JN5 a worktree tool removed one project's dispatcher worktree while its
schedule ran from it: the line then failed every tick into the cron log, and
nothing said so. `--install` now locks the worktree it makes or finds
(`git worktree lock`, the reason "the dispatcher's worktree of <deployment>:
its schedule runs from here; dispatch.sh --uninstall says how to remove it"),
so `git worktree remove` without `--force`, and every tool that goes through
it, refuses it; a lock there already, a person's own reason included, is kept,
and one output line says which. The 0.8.1 update's machine step
(`dispatcher-lock`) locks the scheduled worktree of a machine installed before,
reading the schedule only. A lock does not stop a plain `rm -rf`, so two
alarms catch the rest:
- the `health` tool's `dispatcher_schedule` signal is red when this
  deployment's line runs a `dispatch.sh` that is not there, naming the path and
  `<primary>/rational-trains/train/dispatch.sh --install`, in manual mode. For a
  line that runs the launcher (#2748) it is red when the worktree is gone, with
  the same cure, or the launcher is, with the install command; no
  line is quiet here (the deployment check says that), and an unreadable
  schedule is unknown, with why;
- the watchdog (`train/watchdog.mjs`, its installed copy) reads the same line
  on each run (`crontab -l`, or the LaunchAgent on macOS) and pushes once at
  severity `action`, with no train issue to comment on; it pushes again only
  after what was gone came back, or something else is, as
  `dispatcher-schedule.json` in the deployment's state folder keeps it. The
  watchdog's change is live once its `install` lines run again.

The Factory Center hub lists such a project as `no-worktree`, with the same
cure, and restarts its server once the worktree is back; a project whose launcher
alone is gone still opens, its row naming the launcher and the install command
([Operations center](operations-center.md#every-project-at-one-address-the-hub-1416)).
- **After the files moved (#950):** a line installed before #950 runs
  `…/rt-dispatcher/tools/train/dispatch.sh`. Once the dispatcher's worktree
  is at a `main` that has `rational-trains/`, that file is gone: the first
  tick after the release moves the worktree and then cannot start the moved
  `dispatch.mjs`, and every tick after it finds nothing to run, so cron fails
  quietly into `~/.claude/logs/dispatcher.cron.log` and no train starts.
  `--status` names such a line (`!! the crontab line does not run …`), and so
  does a conductor's `--kick`. Re-install it in manual mode, from the
  dispatcher's worktree once it is at the new `main`:
  `../rt-dispatcher/rational-trains/train/dispatch.sh --install`, which
  replaces the tagged line where it stands (and, since #882, moves that
  worktree to the fetched `main` itself). #950's Manual step 2 has the exact
  order, the checks and the undo.

**What runs here, and the worktree moved without a reinstall** (#179, for
#177's update). `node rational-trains/lib/files.mjs --what-runs` prints one
line per thing running on this installation and exits 1, or says nothing runs
and exits 0. It checks this deployment's tick (`dispatch-tick.lock` held),
this deployment's train (`dispatch-lock.json` there, its train and
`startedAt` named; `--status` tells a stale one), both in
`DISPATCH_STATE_DIR` when it is set, as `dispatch.sh` keeps them, and the
machine's releases (`release.lock` held, by any of them). A `flock` that cannot run is "not known" and exits 1
too; nothing is guessed. `whatRuns()` is the function behind it, and
`--move-state` reads its locks through the same helpers. `dispatcherStep()`
in `train/dispatch-cron.mjs` moves the dispatcher's worktree to the fetched
`origin/main` under the tick's lock. It is `--install`'s own move
(`moveWorktree()`), refusing what that refuses. It leaves the worktree to a
tick that holds the lock, and says there is nothing to move where no
worktree is. Its `moved` is true when the worktree's commit changed. It never
writes the crontab: a line that no longer runs this worktree is named, with
the `--install` command that replaces it. A person runs the step through the
update (#182), in manual mode, never a train.

### The first real test: #708

When #707 has arrived (released, its retrospective posted) and the line is
installed, the next tick must:

1. log `| #708 | 🟢 | green: Cart 0.5.3 may start … | STARTED #708 on 🟢: tmux train-708, …`;
2. leave #708's State line and its board Train state at `running`, the lock on
   #708, and the comment "🚦 Started by the dispatcher at …" on #708;
3. show `train-708` in `tmux -L rt-trains ls`, and "🚅 #708" in Remote
   Control on the phone;
4. bring the conductor's push notification "#708 started on green" to the owner's
   phone, minutes after the tick;
5. on the next tick, log `#708 is running, its conductor alive`;
6. when #708 arrives: `lock #708 released (#708 is arrived …)`, and the next
   `ready` train starts on its 🟢 (or the line goes idle, noticed once).

The Cart's retrospective records the start time against the time the signal
turned green, the lock, the notification and the hand-off (#708's goal). If
the session waits at a prompt Claude shows at start, attach to it
(`tmux -L rt-trains attach -t train-708`), answer it, and record it there.

## Choices made, and their limits

- **"The last train to run" is by version**, for guard 2: the highest version
  that arrived. An Ambulance that passed a standard train stays "the last" until
  a higher version arrives, so a second Ambulance can be red when the passed
  train ran in between: red, the safe way; the box lets it go.
- **An issue a car depends on counts as finished when closed for any reason**:
  waiting on an issue closed as not planned would wait forever.
- **The weekly window unreadable is a WAIT**, as the 5-hour one is; `0` turns it
  off.
- **A train issue that cannot be read keeps the weekly reserve** (#738): the
  gate asks GitHub once, without waiting on a rate limit, and a train with
  `**Weekly window:** ignored` then waits on the weekly window like any other
  until its issue can be read. The other way, a GitHub outage would switch a
  check off.
- **The Weekly window line costs one GitHub read per car's gate** (#738), for
  every train, with the line or without: the gate cannot know before it reads.
  `--check`, which the dispatcher runs every 20 minutes, reads none.
- **The train filter names the field**: `has:train-state`, the key (#1071). A renamed Train
  state field finds no train through the board; the searches still find every
  train with a State line and an `Autopilot …` title, each `ready` one said loudly (open, and the 50 closed ones updated last, #727),
  but not #504 or #616, which have none, so the next train can go red ("no
  earlier train was found"): red, the safe way, until the filter follows the
  name.
- **The closed search is bounded** (#727): the 50 closed issues titled
  "Autopilot …" (any second word since #1071) updated last. A train released a moment ago is among them; one closed
  long ago falls out of it only if its board field is unset as well, and every
  train since #705 has the field (`--post` sets it to the line; since #1071 the
  forming sets it too). The wider title lets closed issues that are no vehicle
  (an "Autopilot: …" feature issue) share the 50: 28 closed issues carry the
  word on 2026-10-16, 19 of them vehicles. Unlike the open search, the closed
  one gives **no** count warning: once 50 closed issues carry the word it would
  fire on every tick, and the vehicle it would speak for (closed, no key, with
  50 newer closed "Autopilot …" issues) is one the forming no longer makes.
- **The dispatcher reads the signal's plain line**, not `--json`: the line is
  the contract (section 6) and what the log keeps, and its exit code is
  checked against it (#706).
- **A train's state, for the lock and the start, is its State line alone**
  (#706): a body with no State line is read as no state, so it neither starts
  nor frees a lock. The dispatcher's own `--set-state` writes the line, and
  every train since #705 has one.
- **A failed start is not retried** (#706): reported once, the lock left in
  place. The trade: a passing fault (tmux busy at that second) waits for a
  person instead of 20 minutes.
- **The lock frees itself when its train is no longer `running`**, even with
  the old session open (#706). An `arrived` train's conductor may still be
  writing its last comments, so the lock does not wait for it, and the next
  conductor starts in a session of its own.
- **Idle is silence, not a question put to Claude** (#779): tmux's time of the
  last output, 15 minutes of none. It costs no tokens and cannot wake the
  session it asks about. The trade: a conductor that waits in silence looks
  idle, so the train's state is checked first, and only a finished train's
  session is ever closed. A person who took up an `arrived` train's old
  session through Remote Control and left it waiting 15 minutes loses that
  session (never the transcript); the resume rule says to start a fresh one
  anyway.
- **A session a person is attached to is never closed** (#779), even silent.
  The trade: a tmux client left attached keeps a finished conductor open, and
  the log says so at every tick until it is detached.
- **A close is logged and not commented** (#779). A start is commented on the
  train because a person may want to watch it; a close ends nothing a person
  is waiting for, and one clause in the tick's log line is the record.
- **The sweep reads each open conductor's train once per tick** (#779): one
  GitHub read per `train-N` session. With every finished conductor closed,
  that is the one running train.
- **The roles are the dispatcher's, not a wrapper's** (#832). The owner's hand-made
  `~/bin/claude-conductor` proved them on 2026-10-12; in the repository they
  are tested, reviewed and the same on any machine. `DISPATCH_CLAUDE` still
  names another claude to start, and the flags follow it.
- **The developers' effort is asked for, not set** (#832): no variable exists
  for it, so the start prompt and the template ask the conductor to pass it on
  every Agent call. The trade: a conductor that forgets runs its developers at
  `high`, and only the retrospective, reading the logs, shows it.
- **A question in a conductor's pane is the dispatcher's to say, not the
  watchdog's** (#832). The systemd watchdog reads heartbeat files only, runs a
  copy that the owner installs by hand, and knows no tmux socket; the tick already
  holds the running train's lock and reads its pane for the nudge, and runs
  `origin/main`'s code each time. The trade: it looks every 20 minutes, so a
  question is said 5 to 25 minutes after it appears.
- **A question is said, never answered** (#832). An answer typed by a script
  is a person's choice made blind (a permission prompt's "Yes", a menu's
  "Upgrade your plan"); the one standing answer, **Don't show again** to the
  auto mode dialog, is a machine-wide setting and the owner's.
- **Except a permission prompt, which is answered No** (#1534, the owner's ruling).
  A No is never a choice made blind: it widens nothing, and the session it stops
  is told to find another way, through its doorbell (#1565), never through a
  key. The trade: a prompt a person would have answered
  Yes costs that session a detour, and a Yes stays a person's act. The No waits
  the same 5 minutes as the notice, so a person watching the pane answers first.
  **The lasting fix is upstream** (no mutating git in a lane's sandbox, [Train
  lanes §4](train-lanes.md#4-what-a-lane-does)); no machine-wide setting was
  changed for it.
- **The input box decides what is a question** (#832): only the lines below
  Claude's own input box count. If a later Claude Code drew a dialog above its
  input box, the tick would miss it; the retrospective and the owner's own watch
  (`train-watch`) are the net, and the fixtures in the tests are the version
  it was checked against (2.1.296; a read-only capture of #836's live
  conductor pane on 2026-10-12, a rule right above its `❯` line, read as no
  question).
- **The nudge holds back for a question only where a question can be** (#832).
  Its own patterns from #799 still count anywhere in the last 40 lines, as
  before; the wider ones of the prompt watch (a plain "1. Yes", a pointer on
  any number) count only below the input box, so a "1. No findings" in the
  conductor's own report does not keep a stalled conductor from its line.

## What is built, and where

| file | what |
|---|---|
| `rational-trains/train/signal.mjs` | the states, the signal, the Ambulance guards, the idle notice, `--set-state`, `--ensure-field`; which issues are vehicles: the board's key, which `--set-state` sets for any issue (`addToBoard`), the `Autopilot …` title as the fallback (`TITLE_WORD`), a ready vehicle the key missed said loudly (`hiddenNote`), and what each tick saw (`sawLine`, #1071); the stall alarm's step of the tick, through arrival.mjs (#1013); the arrival push after the tick (`arrivalStep`, `arrivalManual`, `--arrival <train>`, #1421); a train's `**Weekly window:**` line for condition 6 (the gate asked once per reading), and `--weekly-window <train>`, which the gate runs (#738); Train Guard's posting step after the tick (`unposted`, `postUnposted`, `run`, #904) |
| `rational-trains/train/board-id.mjs` | the board the signal reads and sets (#1669): `boardId`, every deployment's own board by `RT_BOARD_NUMBER`, once per process (#470: no pinned board); `boardIdFor`, the rule `deployment.mjs --check` resolves it by too; `onBoard` and `ofThisRepo` (#1689), an issue's item on that board by the project's id and an issue of this repository, which the board readers keep to |
| `rational-trains/train/signal-gate.mjs` | the signal's gate, condition 6, moved out of `signal.mjs` and re-exported by it (#1848): `runGate` (`gate.sh --check`, the weekly window off for a train that says so, #738, and `--account` for a train's own Claude account) and `gateOnce`, the gate asked once per reading (the weekly window and the account) |
| `rational-trains/train/signal-board.mjs` | the board's writers, moved out of `signal.mjs` and re-exported by it (#212): the field ids (`FIELDS`), the lights, `addToBoard`, `readFields`, `setOption` and `ensureSignalField`, which refuses with no board |
| `rational-trains/train/signal-journal.mjs` | the signal's journal (#212): the trains row each move writes (`journalState`); the index of trains (`journalIndex`), the discovery without bodies (#2311: `discoverTrains` from the write store, `boardRows` with the journal off, the metadata title searches), each reader's set (`signalWant`, `formedWant`), the reads by number (`issueByNumber`, `boardItems`), the journal hold (`disagreement`), the second read of a move half written (`settledBodies`, #2616), what `--set-state` prints (`moveSaid`), a failed read's call and time (`timedGh`), and the rows a tick writes for a State line ahead of its row (`journalLines`) |
| `rational-trains/train/signal-post.mjs` | what a tick writes, moved out of `signal.mjs` and re-exported by it (#1247): Train Guard's posting step (`unposted`, `postUnposted`), the signal's comment (`commentBody`, `upsertComment`), the idle notice (`idleNotice`, `nextSaved`), and a train's name as the signal says it (`label`, `byVersion`) |
| `rational-trains/train/gate.sh` | the weekly window and `--check`; before a car, the train's own `**Weekly window:** ignored` line (#738); the line that says to read again in 5 minutes (#839); before a car, its settings and its train's models, `GATE: STOP` on a refused line (#989); before a car, the lane's lease, last, and every verdict's `gate_runs` row after its line (#946); a window the plan does not have, `none on this plan`, holds no car (#2197) |
| `rational-trains/train/lease.mjs` | the lane lease on Cloud Storage: take (create if absent), renew, release, take over an expired one, each on the generation read, as a string; `show` and `break` by hand; the heartbeat's renewals and releases, the car's end (#946) |
| `rational-trains/train/gate-row.mjs` | the gate's `gate_runs` row, written after the verdict, never failing it; the car's wait (#946); the pause and the resume push, its memory the train's last GO or window WAIT in `gate_runs` (#1196); the push of an unreadable run, once at `GATE_UNREADABLE_PUSH_MIN` (#1737) |
| `rational-trains/cloud-reviewer/test/gate-push-1196.test.mjs` | #1196: one pause for two window WAITs, none for a 429, a load, touches or lease WAIT, the resume once, its words and why; the real `gate.sh` with a stand-in channel, a refused one, a warehouse that fails (nothing sent, no verdict changed), a test's `dispatch.env` never read; the busy line with and without a next train, said once per running set; train-watch's delayed reason with the reserve from the gate's line; #1737: an unreadable run pushes once at 30 minutes, per account, never from a `--check` |
| `rational-trains/cloud-reviewer/test/gate-lease-946.test.mjs`, `fake-gcs.mjs`, `bq-trap.mjs` | #946: against a stand-in store with Cloud Storage's preconditions and generations past 2^53: the primitive, one winner of a race, a re-entrant holder, an expired lease taken over by one reclaimer, a killed conductor freed within its TTL, the heartbeat, the car's end, a break by hand; two real gate runs at one moment (one GO, the other naming the holder); an unreachable store a WAIT; the whole gate with BigQuery failing every request (verdicts unchanged, inserts only) |
| `rational-trains/ci/test/one-source-smoke-1601.test.mjs`, `fixtures/one-source-smoke.mjs` | #1601, train #1595's smoke: the go, the signal, the gate on both lease stores, the review rounds before and after the activation, the findings and the release queue into the train branch and into `main`, on a temporary journal at the previous schema ([The train's smoke](#the-trains-smoke-one-source-end-to-end-1601)) |
| `rational-trains/train/settings.mjs`, `head-lines.mjs` | a car's settings and a train's models, read from their issues' head lines with `saidLine`, held to the one allowlist (`EFFORTS`, the model name), resolved against the configuration; the gate's step, the car row's columns, the plan table's generated column (#989). `head-lines.mjs` holds the head-line readers signal.mjs always used, moved so that settings.mjs reads with them without the signal's GitHub half |
| `rational-trains/train/usage.mjs` | the gate's read of the two windows: the retry on an HTTP error, the shared reading in `~/.rational-trains/usage-cache.json` and the stale reading with room; `GATE_USAGE_URL` local only (#839); each read that asked, one `usage_reads` row by a detached child (#1041); each Claude account's windows, its reading keyed by its folder in the same file, and `--best`, the account with room (#1777); a window the answer leaves out or nulls, `none on this plan`, never 0% left, and an answer with neither window no reading (#2197); under `RT_STATE_STORE=sqlite` the reading is `state.db`'s row `usage-cache`, each merge a `changeState` (#220) |
| `rational-trains/cloud-reviewer/test/gate-reads-839.test.mjs`, `fake-usage-endpoint.mjs` | against a local usage stand-in in a process of its own: a 429 then 200 is GO; 429 every time with a reading 5 min old and room is GO from the cache, 12 min old or no room WAIT; two runs 10 s apart make one request; the exit status in both modes; the stand-in URL local only; the templates' words (#839); a train with `**Weekly window:** ignored` GO from a stale reading with 5% weekly left, without the line WAIT; a dated `Retry-After` waited, a past one 0, garbage 2 s (#839 close-out) |
| `.github/ISSUE_TEMPLATE/autopilot-train.md` | the `**Kind:**` and `**State:**` lines; the optional `**Weekly window:**` line, in a comment (#738) |
| `rational-trains/cloud-reviewer/test/weekly-window-738.test.mjs` | the line as read (the word alone; never a typo, a comment or quoted code); the gate with it (a 3% week is GO, a 5% 5-hour window and the lane reserve still WAIT) and without it; an unreadable issue; only that train, in the gate and in the signal's kept answers; a whole tick to the real gate (#738) |
| `rational-trains/cloud-reviewer/test/train-signal.test.mjs` | each condition alone, the Ambulance past a red, its guards, the order by version, one idle notice, the weekly window, #708 green once #707 arrives; the posting step (#904): which trains a tick names, a whole tick through `train-board.mjs` against one stand-in for GitHub (posted once, nothing written on the ticks and days after), the same verdict when the step fails, a pass cut short finished by the next tick, and its time |
| `rational-trains/train/arrival.mjs` | the two signals a train arrives on, named and read in one place (`SIGNALS`, `arrivalOf`, `isRetrospective`), whether its conductor is alive (`conductorOf`: its tmux session, its heartbeat), and the rules and words of the alarm for a train released that never arrived (`stallsOf`, `stallText`) (#1013); the tmux socket's name, which `dispatch.mjs` re-exports; the arrival push's words and its once-only memory (`arrivalLine`, `arrivalPushes`, #1421); a train set `arrived` by hand, read against the trains the tick before saw on the way (`arrivedByHand`, `onTheWay`, #756); the close-out closed at the arrival of a train with no manual step, by `close-out-close.mjs` in its own process (`closeOnArrival`, `closeOutChild`, #1858) |
| `rational-trains/cloud-reviewer/test/arrival-close-out-1858.test.mjs` | #1858: an arrival with no manual step closes its ticked close-out and the train in the same tick; an open, unread or unreadable step, an unticked box or a dry run keeps it open; a failed close is a warning after the push |
| `rational-trains/cloud-reviewer/test/arrival-push-1421.test.mjs` | #1421: the arrival line's exact words for each kind, with and without 🫵⛏️, a part with nothing to say left out; said once, a push no channel took tried again and dropped after 24 hours, one said forgotten after 30 days; the manual reading past a journal not yet arrived; a planted tick through `run`: a dry run prints the line and sends nothing, the arriving tick pushes once, a re-run does not repeat it, a lost push goes on the next tick; the idle push with no markdown; #1451: the arrival saved before its manual reading (a killed signal still pushes it on the next tick), the reading's budget |
| `rational-trains/cloud-reviewer/test/arrival-stall-1013.test.mjs` | #1013: the two signals in one place, with the red line's words; the stall rules (within a tick, a live conductor, unknown, once, tried again, the memory gone on arrival, no board time); a conductor alive by its session or its beat; the planted state through the real `notify.sh` with `curl` stood in, once across ticks; the notify command run in the environment that named it; `--kick`'s refusals and its environment; the pages |
| `rational-trains/train/dispatch.sh` | what cron runs: its environment, the move to `origin/main` in its own worktree, one tick at a time (#706); a kicked tick waits for a running one and notes the kick on its log line (#1013); `--start` and `--resume-train` under the tick's lock (#1873, #2376) |
| `rational-trains/train/plan-check.mjs` | the plan check (#1070), reading no issue body: `checkPlan` (the one function: the plan against a repository), `gitRepo` (git in the dispatcher's worktree, fetching first on a dry run), and the words: `planSummary` for the log line, `planComment` for the start comment; `makeUpRefusal`, the make-up lint run in a child process for `--set-state N ready` (#1422); what changed under each car since the baseline (`changedComment`, `names`, `bookkeeping`, `commitsOf`, gitRepo's `touched` and `prOf`), and the make-up read again at the start (`makeUpAtStart`, the facts handed in, the lint in a child process) with its paragraph of the start comment (`makeUpStartComment`, #1651) |
| `rational-trains/train/make-up-main.mjs` | what the make-up is judged by in main's own files (#2659): the checks off, the owner's decisions and the autopilot mode at the judged commit (`readAtMain`), and the line for a checkout that reads otherwise |
| `rational-trains/train/plan-lint.mjs` | the make-up lint (#1422), reading no issue body: `lintMakeUp` over the facts `dispatch.mjs`'s `makeUpOf` reads (the train, its cars, the vehicles, the open PRs, main), the conflicts by main's files (`filesNamed`, `touchesShare`), the `depends on` graph (`reachOf`, `cyclesOf`, `widest`), and the words: `makeUpLine` for a refusal, `makeUpComment` and `postMakeUp` for the checklist on the train issue |
| `rational-trains/cloud-reviewer/test/make-up-1422.test.mjs` | #1422: #1420 before the inspection (a fixture) naming its three cars without an effort line and its three shared files, and green once chained; each make-up rule; a shared path with and without a chain, a cycle; the lanes; the comment on a stand-in issue; `--set-state ready` refused and `--force` passing; the child process read; the command line; `makeUpOf`; the skill and the pages; #1451: new paths under a new glob, the State line written on the body the lint accepted, a make-up read only against a freshly fetched main |
| `rational-trains/cloud-reviewer/test/plan-check-1070.test.mjs` | #1070, against a stand-in repository and its origin: a folder moved (and to where), a file deleted, a car with nothing left on main, a new file and the tables' shorthand never stale; a clean plan one line; a Version line that disagrees (a train, a cart, a new phase); no baseline, the moves from main's own history; a stale train started all the same, with its clause, its comment and its branch's base in the prompt; the dry run fetched first, a red train and a draft by number; a plan that cannot be checked holding nothing |
| `rational-trains/cloud-reviewer/test/plan-check-changed-1651.test.mjs` | #1651, against a stand-in repository: a close-out fix merged into a train-branch baseline named under its car with its commit and PR, a squash merge's PR, a move and a deletion as the stale list says them, release bookkeeping, a change the baseline had and one reverted never listed, a glob by its whole pattern; nothing changed one line as before, no baseline "not read"; the make-up paragraph (ready, not ready, not read) and its read through a stand-in and the real lint; a tick's start comment with both |
| `rational-trains/train/dispatch.mjs` | the tick (the signal, the lock, the start, the log), the pause, `--unlock`, `--status`, `--install` and `--uninstall` (#706); the plan check before the lock, in the start comment, the log line and the prompt, the plan from the train's body (`planOf`, `baselineOf`), and `--dry-run [<train>]` (`planCheck`, #1070); the close of a finished train's idle conductor (#779); the roles a conductor starts with (`ROLES`, `rolesOf`, written in `settings.mjs` since #1068 and exported here) and a conductor at a question (`promptOf`, `watchPrompt`) (#832); a permission prompt answered No, its one key and nothing typed after it (#1561), the reason by the conductor's doorbell (`--doorbell`, the ring after the No; the rest in `doorbell.mjs` and `conductor-pane.mjs`, #1565), its comment, its `train_events` row and the push for a second No (`answerNo`, `REFUSED_STAGE`, `runTick`'s `rows`, #1534); a conductor idle on a wait loop (`loopsOf`, `watchLoop`), and the nudge for it (#839); the tick's FAILED line (`runTick`), the heartbeats read where they are written, the same stop by run and dialog (`promptAt`), the loop named by its pid alone, and `--install` moving a stale worktree (#882); a train's own models over the roles, a refused line starting nothing (`readTrain`, `trainRoles`, #989); `--kick`, a tick now in cron's environment (`kick`, `kickEnv`, #1013); the start notice, the dispatcher's own push once per start (`startedOn`, #732); the make-up read again at the start, its facts read here by `makeUpOf` with the tick's gh, and its verdict from `plan-lint.mjs --stand-in` in a child process (`makeUpOnStart`, over plan-check.mjs's `makeUpAtStart`, #1651); with two or more Claude accounts, the account a start runs on: `CLAUDE_CONFIG_DIR` on the signal and the start command, the account in the lock, the comment, the push and the nudge's gate (#1778); the copy offer, the tick's last step (#109) |
| `rational-trains/train/copy-offer.mjs` | a newer system release proposed to a product holding a copy (#109): `offerStep`, the tick's once-a-day read and its one push per version, remembered as `copyOffer` in `dispatch-state.json`; `offerOf` (`copyOf`, `latestRelease`, the counts from the tag's `CHANGELOG.md`), `offerText`, `productName`; run by hand, the one line `train-depot` and `train-groom` read |
| `rational-trains/train/update-changes.mjs` | the update reader (#178): `installedCopy` (absent, the system, a copy, a copy from before the releases), `releaseSource`, `cumulativeChanges`, `whereItStands`, `standLines` and `changesMarkdown`; reads only ([A second deployment §7](/docs/designs/second-deployment.md)) |
| `rational-trains/ci/test/update-changes-177.test.mjs` | #178: the four states; a copy two releases behind, breaking first; an era copy from `0.0.0`, never a first copy, never read from its record's source; exit 2 naming `--source` and `RT_SYSTEM_REPO`; the CLI writes nothing; the Markdown's cap |
| `rational-trains/train/update.mjs` | the update in one command (#182): where it stands, the refusal while anything runs, the trial (#181), the commit, push, PR and merge, then the machine step (`dispatcherStep`, `installWatchdog`, `stateStep`) and the trial removed, ending with one summary (`update`, `summaryLines`) ([A second deployment §7](/docs/designs/second-deployment.md)) |
| `rational-trains/ci/test/update-177.test.mjs` | #182, a scratch product two releases behind with a bare origin, a local system with three tags, a stub `gh` and `systemctl`, a scratch HOME: `--check` changes nothing; `--yes` ends on the latest release, the dispatcher moved, the watchdog new, one summary; a held train lock is exit 3; a red setting and a failing smoke are exit 1 with nothing pushed; an era record updated with its changes; no terminal leaves the PR open, and `--machine` waits for its merge |
| `rational-trains/cloud-reviewer/test/copy-offer-109.test.mjs` | #109: one push per new version, none for a product on it, none twice, one read a day; a source that cannot be read is a quiet line in a tick that still ends; a dry run writes nothing; no copy, no read; the two skills run the command |
| `rational-trains/train/conductor-start.mjs` | a fifth part of `dispatch.mjs`, which re-exports its `trainRoles` (#1778): what a conductor starts with, the train's roles (#989) and its Claude account: `choiceOf` before the signal (the signed-in accounts, `usage.mjs --best`), `accountOf` at the start (the train's `**Claude account:**` line, its gate), `accountSaid` (the words), `gateFor` (the dispatcher's own gate, the nudge's too); `lineAccount`, the account the signal gates a train on, and `configDirOf`/`envWords`, `CLAUDE_CONFIG_DIR` set, or unset for the home's `~/.claude` (#1848); `startAfterLock`, a train offered by the tick that freed the lock left to the tick it kicks, whose activation runs first, and `onRelease`, the release a start's log line names (#1781); `resumeTrain`, `--resume-train`'s resume of a dead conductor from its lock's record, and `resumeHint`, the stale lock's and `--start`'s words naming it (#2376) |
| `rational-trains/train/rt-tick.mjs` | `rt tick --checkout <worktree>` (#2763): the pinned release laid under the tick's lock, that release's own `dispatch.sh --tick`, then the primary checkout's folder |
| `rational-trains/train/schedule-command.mjs` | the command a deployment's schedule runs by what its worktree holds, and why a pinned one keeps its script (#2765) |
| `rational-trains/train/schedule-move.mjs` | `followKind`: an installed line or agent moved to that command; `--after-tick`, the same once a tick that launchd runs has ended (#2765) |
| `rational-trains/train/dispatch-kick.mjs` | a part of `dispatch.mjs`, which re-exports it (#2337): the dispatcher's settings and files (`config`, `filesOf`) and the tick asked for now (`kick`, `kickEnv`). No import of it leads to `dispatch.mjs` or `snapshot.mjs`, so `say.mjs` kicks through it and the status server imports `say.mjs` by name with no import cycle |
| `rational-trains/train/conductor-nudge.mjs` | a part of `dispatch.mjs` (#2712): the nudge of a stalled conductor (`nudgeStalled`, #799, #839) and the window's WAIT it remembers (`windowWait`). It imports nothing from `dispatch.mjs` |
| `rational-trains/train/dispatch-cron.mjs`, `rational-trains/train/conductor-pane.mjs`, `rational-trains/lib/command-result.mjs` | three parts of `dispatch.mjs`, which re-exports them (#1247): the crontab line, `--install` and `--uninstall` (`cronLine`, `install`, `staleLine`); what a conductor's tmux session shows (`sessionAlive`, `silenceOf`, `loopsOf`, `promptOf`, `promptAt`, and `permissionIn`: whether a question is a permission prompt, its No's key and the command's plain words, #1534; `doorbellOf`, whether a conductor's doorbell is armed, #1565; `refusalAt`, the last call auto mode's classifier refused and whether it states a reason, #1733); how a command is run (`runner`, `quote`) |
| `rational-trains/lib/schedule.mjs` | the schedule as it is read (#2118): its minutes (`SCHEDULE`, `scheduleOf`), the crontab's or the LaunchAgents' lines (`readSchedule`, `readCrontab`, `installedAgent`, `linesOf`); what writes it stays in `dispatch-cron.mjs` |
| `rational-trains/lib/files.mjs` | the machine's names a second deployment keeps its own (#1636): `stateDir` (`~/.rational-trains`, or `~/.rational-trains/deployments/<deployment>`), `named` (the socket, the worktree, the log, the units), `deploymentOf`, and `--deployment`, which `dispatch.sh` and the watchdog ask; `stateRoot` (`~/.gstack` until the move) and `--move-state`, the one move of the machine's state (#110); `--what-runs`, the tick, train and release running here (#179) |
| `rational-trains/lib/state-db.mjs` | `state.db`, the state folder's transactional store: `readState`, `writeState`, `changeState` in one `BEGIN IMMEDIATE`, and `--list`, which prints no value (#220, [The machine's state](machine-state.md)) |
| `rational-trains/train/systemd/rt-train-watchdog@.service`, `.timer` | a second deployment's watchdog, one instance per deployment, running its own copy and reading its own beats (#1636); the first product's units are unchanged |
| `rational-trains/cloud-reviewer/test/dispatch-deployment-1636.test.mjs` | #1636: every name unset as before, byte for byte, and set carrying the deployment; a refused name never the first deployment's; the crontab with both deployments' lines, each install leaving the other's; two dispatchers' ticks on one machine with equal train numbers, neither reading the other's lock, session or beat; each watchdog reading its own beats; the units; a second deployment end to end under cron beside the first product's installed line and live conductor; #1778: with main under its weekly reserve and family above it, a ready train started on family through the real `usage.mjs --best` and its gate reading family's windows; one account exactly as before; a train's `**Claude account:**` line winning and gated for its own account; an unknown name, an account with no credentials and a refused value starting nothing, said once; the heartbeat's account; #1848: `main` red and `family` green, a train naming `family` with its weekly window ignored green through the real signal and gate and started on `family`; an inherited `CLAUDE_CONFIG_DIR` removed from the signal and unset for the conductor on the home account |
| `rational-trains/cloud-reviewer/test/board-id-1669.test.mjs` | #1669, #470: every deployment's board is its own, looked up once by its number and checked, the first's too; with two boards the vehicles, `--set-state` and its field (in process, and `signal.mjs --set-state` run with a stand-in `gh`) go to the named board only; `GH_REPO` on the start line for both deployments and in the tick's process; #1689: a board item of another repository never replaces this repository's train, and `boardOf` reads the item on the resolved board id only |
| `rational-trains/train/question-wait.mjs` | the conductor's question as the snapshot's wait (#1857): `questionWait`, the `prompt` that `watchPrompt` kept with `waits` (or said) for the lock's own run, and `questionIn`, read from the dispatcher's folder (`STATE_FILE`, `dispatch-state.json`, so the snapshot imports no dispatcher); `forgetQuestion`, the stale lock's; `QUESTION`, the kind the decision push leaves to the dispatcher's own push |
| `rational-trains/train/conductor-worktree.mjs` | where a conductor starts (#432): `conductorPlace`, its worktree made or moved on `origin/main`, with the release that commit pins (#2752), when its account trusts the conductors' folder, else the primary checkout; `trusts`, read where the starting Claude reads it (#1098); `trustFolder`, the worktree's own `hasTrustDialogAccepted` written before the start, every other field of the profile kept, under Claude Code's own lock on it (`underProfileLock`, #1857) |
| `rational-trains/train/doorbell.mjs` | the conductor's doorbell, a fourth part of `dispatch.mjs`, which uses it and does not re-export it (#1565): the command a conductor arms it with (`doorbellCommand`), the ring a No writes and what is said of it (`ringDoorbell`, `doorbellFile`, `ringAndSay`, `bellSaid`), the rings taken once and by run (`takeRings`), and the wait and the words it ends with (`doorbell`, `doorbellText`, `prompts/conductor/blocked.txt`); the tick's ring for the retry of a refusal with no reason, its comment, its count and its push (`ringForRetry`, `RETRY`, `prompts/conductor/retry.txt`, #1733); the owner's message, its third ring: the ring the station writes (`ownerRing`, `OWNER`, `bellOf`), every write and take under one lock per train and an owner's id rung once (`underLock`, `doorbell-<N>.read.json`), its words (`prompts/conductor/owner-message.txt`) and its read receipts (`putReceipts`) (#1939) |
| `rational-trains/train/say.mjs` | the owner's message to a running train's conductor, put in the inbox (`say`, the one way a message is sent, its refusals `refusalOf`), the operator's id from its profile and the GitHub login beside it (`operatorOf`, `profileId`, `githubLogin`), `--status`, each message sent, rung, read and answered (`messagesOf`, `statusLine`) (#1939), and `--reply`, the conductor's answer as a comment and a reply row (`reply`, #2271) |
| `.github/ISSUE_TEMPLATE/autopilot-train.md`, `ambulance-train.md` | the **Models** section and its go box: the roles by name and never by value (#1264), what `Lanes: 1` means, `effort` on every developer's Agent call, "Don't show again" (#832) |
| `rational-trains/cloud-reviewer/test/train-roles-832.test.mjs` | the templates' Models section, the same in both, naming what `ROLES` holds; the design pages and the close-out's step 8 (#832) |
| `rational-trains/cloud-reviewer/test/train-dispatch.test.mjs` | the start on green and on 🚑, never a draft or twice, the line against its exit code, the stale lock reported once, the lock freed on arrival, the pause, a failed start, the dry run, the crontab line; and end to end in cron's environment with stand-ins for the signal, gh, tmux, claude and crontab (#706); a finished train's idle conductor closed and nothing else, whatever cannot be read closing nothing, the attached and the writing session left open, `DISPATCH_IDLE_MINUTES`, and the close through cron's own line (#779); the roles on the start command, their overrides (through cron's `dispatch.env` too) and a value not used, the variable winning over a login profile in a real `bash -l`; a question in a fake pane said once and never answered, the transcript above the input box no question (#832); the conductor's own numbered message in its input box and a stale "Do you want to" under a transcript rule no question, a choice's pointer right under a dialog's rule still one (#850); a fake pane silent for 20 min on a self-matching `pgrep -f` loop named once and not again at the next tick, and the same conductor nudged once through the real gate reading the shared reading after a 429 (#839); no part of a loop's command line (a Bearer header, a JSON password, a cookie, a `token=` in a URL, `redis-cli -a`, `mysql -p…`) in any comment, dry run, log line, key sent or state file (#882, which replaced #839's close-out redaction); the heartbeat read from `~/.rational-trains` with `DISPATCH_STATE_DIR` set, a long title still the question, the auto mode hint for that dialog alone, two permission prompts with one title said twice, a new run said again, an unreadable time rewritten, a tick's error as a FAILED line, and `--install` before and after `main` carries the dispatcher, with a tick whose code does not load logged by `dispatch.sh` (#882); a train's `**Conductor model:**` and `**Developer model:**` lines on the start command and in its comment, each refused value from the list starting nothing and said once (#989); a retrospective posted and a kick from a conductor's shell starting the next train with no cron tick, after waiting for a running tick, with none of the session's variables (#1013); a permission prompt told from every other question and its No found by its own words, the command named without its arguments, the No sent only after the pane was read again, the reason typed only after the prompt closed, never a Yes, the comment, the row and the push for a second No in a run, and the No withheld where it is not safe (a minute old, a person attached, a dialog that changed, a key that failed, a pane unread after it, a dry run) (#1534); the start notice pushed once per start and none per tick, on 🚑 too, none for a start that failed, a dead channel holding no start and said in its line and comment, and cron's `dispatch.env` channel taking it end to end (#732); a train behind an arrived one never started by the tick that frees the lock, the release on every start's line, and back to back in cron's environment, the stand-in controller refusing while the lock names a train, the kicked tick activating `main`'s release before the start, or failing and starting on the installed one (#1781) |
| `rational-trains/cloud-reviewer/test/settings-989.test.mjs` | #989: every value the list refuses, planted in a car's and a train's issue, refused by name; an example in fenced code, indented or in a comment read as nothing; the precedence (the line, the session's variables, `dispatch.env`, `ROLES`); the gate's STOP, HOLD and GO; the generated column, a typed level moved to its issue, written once; the car row's columns and the developer's own session |
| `rational-trains/train/host-clock.mjs`, `heartbeat.mjs`, `watchdog.mjs` | a host that slept is named, not reported as silence (#893): the heartbeat keeps a reading of the wall clock and the monotonic one and logs a sleep, the watchdog says it in its notice; the rule and its measurements are in [Train lanes §7](train-lanes.md#when-the-host-sleeps-893) |
| `rational-trains/train/release-queue.mjs` | no announcement for a car merged into a train branch, and one line saying so; a release into `main` announced as before (#779; the queue itself is in Release Process, the first product's page `release-process.md`) |
| `rational-trains/cloud-reviewer/test/vehicles-1071.test.mjs` | #1071, against stand-in search results: a cart titled `Autopilot cart` with its field unset a candidate and chosen by version, behind a running train named next; the same for a cart titled `Autopilot train` and `Autopilot session`; the key finding a vehicle with no title and no note; a ready vehicle off the board or with its field unset said loudly, by name; a draft not; two ready vehicles in version order (0.5.9 before 0.5.10), an Ambulance past a red, idle; the saw line in `--json` and the comment; a tick's warnings, a search cut short; `--set-state` putting an issue on the board and setting its field, a refusal carrying the line's row; the pages and both templates |
| `rational-trains/cloud-reviewer/test/queue-signal-closeout.test.mjs` | #707's close-out fixes (#727): a closed train with its field unset still read, a State word outside the five unreadable, the train scripts from a path with a space or a symlink, a pause set during a tick's signal; and the queue's target read again after the wait for the head |
