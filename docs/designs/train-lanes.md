# Train lanes: one conductor, independent cars in parallel

> **Status:** built · **Issue:** #615

*Part E of the New Release Process (#599), built in #615.* A train of nine
cars took about ten hours when every car waited for the one before it. Most
of them did not need to: a car that touches the reviewer tools and a car that
touches a settings page share no file. Lanes run those at the same time, so a
train takes two to three hours, and the release stays one car at a time.

**Train #616 still ran its cars one after another.** Lanes started with train
#504 (`0.5.1`), the first under #605's version scheme; what it showed is in §8,
and #704 added the hot files, the touches check at the release and the
merge's wait for GitHub.

## Who does what

- **The owner** forms the train issue: its cars and a rough plan, and the number of
  lanes: **3 by default**, or 1 or 2 for a train whose cars share most of
  their files (#1775; the reason is in §1, "Three lanes by default").
- **The conductor** is the autopilot session, on **the conductor's model and
  effort** (#832): the dispatcher starts it with `--model` and `--effort` from
  `ROLES` as `dispatch.env` changes them, and its start comment names both
  ([Train dispatcher](train-dispatcher.md#the-roles-a-conductor-starts-with-832)).
  No page and no template types the values (#1264): they went stale once,
  when the templates still said Sonnet 5.5 at high and the dispatcher started
  Opus 5.5 at medium.
  It plans the lanes, runs the gate, starts the lanes, keeps the heartbeat,
  reviews, and **releases every car itself through the queue** (#614). **It
  writes no car's code.**
- **A car's [developer](../glossary.md#developer)**, in its
  [lane](../glossary.md#lane), is a subagent (the Agent tool, `isolation:
  "worktree"`) on **the developers' model and effort**, that takes one car from
  its first line of code to **Ready for Deployment**, and stops there. The
  dispatcher forces its model (`CLAUDE_CODE_SUBAGENT_MODEL` in the conductor's
  environment); **its effort is not forced**, so the conductor passes
  **`effort` on every such Agent call** (§5). A subagent that is not told
  inherits the conductor's (measured on two pilot sessions, #832). A car whose own issue names another level, `**Developer effort:**`,
  gets that one: the gate prints it at the car's start (§7, #989).

`lanes: 1` is **one developer at a time**, not "no subagent": the cars run one
after another, each in a subagent of its own. Until #832 it meant the conductor
built each car itself, on whatever model the machine's default gave it that day:
cart #827's conductor ran on Sonnet at medium effort, though the settings said
xhigh, and the reviews of its two small cars found 4 and 7 real bugs, where 0 to
1 is usual (the owner, 2026-10-12). The train templates carry the roles as a standing
section, **Models**.

**The roles are written once:** `ROLES` in `rational-trains/train/settings.mjs` (#1068; `dispatch.mjs` exports it; since #1441 the system level's
values, written in `rational-trains/settings.defaults.conf` and read through the settings loader), which the
start command reads, and the templates' Models section, which a test holds to the
same names. A train's issue refers to them and does not restate them; #807's
issue stated "Sonnet 5.5, high" in its own text, and nothing applied it.

Every other subagent the conductor starts (a search, a read) also runs on the
developers' model (`subagentModel`): the variable cannot tell a helper from a
developer. Keep them few.

Spawning agents is normally something only the person asks for. A train's
**Authority** section is that request: it says the conductor may start
subagents for lanes, up to the number set on the issue.

## 1. Planning the lanes

At the start, before any car, the conductor fills two columns of the train's
table for every car, and posts the lane plan as a comment on the train issue:

- **depends on:** the cars that must be **Done** first. Take it from each car's
  issue ("Depends on"), and add any the code shows (a car that reads a table
  another car creates).
- **touches:** the areas and files the car will change: a directory
  (`rational-trains/quality/`), a file (`CLAUDE.md`), or an area (`settings page`). Take
  it from the issue's "Touches" line and check it against the code at
  `origin/main`. Name files where the change is narrow; it is what makes two
  cars independent.

**The release files never count as touches:** `VERSION`, `CHANGELOG.md`,
the client notes file, `<app>/package.json` (`<app>` is the app's folder, `RT_APP_DIR`) and
`changelog.generated.json`. Under #605 a car into a train branch changes none
of them (the queue refuses one that does), and its note is its own, which
no other car touches: `changelog.d/<issue>.md` for a car with the product's label,
`rational-trains/changelog.d/<issue>.md` for a `rational-trains` car, opening
with its `**Change:**` kind (`breaking`, `feature` or `fix`, #1747).

### Hot shared files

Some files are changed by **any car of a kind**, whatever its own area: a car
that adds a PostHog event changes `analyticsPrivacy.test.js` and
`analytics.md`, a car that adds a docs page changes `docs/README.md`. Nobody
names them in a car's issue, so they never reach the touches column. On train
#504, #501 and #583 both added events in parallel lanes, and the queue stopped
on the conflict in both files, which the conductor merged by hand (#704).

`.rational/hot-files.json` (the product's calibration, where `RT_HOT_FILES` in
`rational-trains.product.conf` says, #1550; the old copy in
`rational-trains/train/hot-files.json` is read only under `RT_PRODUCT_FACTS=off`,
and in the system's own repository, whose product file names it for the
system's own hot files, #1836)
lists them, each with **when** a car touches it and where cars met on it. When
planning:

- for each car, read the list and **add every hot file of its kind** to its
  touches (a car that adds an event, a flag, a card, a docs page, a working
  rule...);
- **two cars that may touch the same hot file run one after the other**: in
  the same lane in order, or with one in the other's **depends on**.

A file goes on the list when a train's cars meet on it; a test fails when a
path on it no longer exists.

The plan comment lists the lanes as waves, for example:

```
Lane plan (2 lanes)
wave 1: lane 1 #613 (rational-trains/quality/, rational-trains/train/gate.sh) | lane 2 #606 (<app>/src/flags/, docs/designs/feature-flags.md)
wave 2: lane 1 #614 (rational-trains/train/release-queue.mjs, after #613) | lane 2 #612 (rational-trains/ci/, after #606)
```

It is a plan, not a schedule: a car starts by the rule below, and when a lane
frees early the next startable car takes it.

### The audits finish before the first lane starts (#964)

**The audits finish before the first lane starts.** A train that opens with
audits (an Ambulance's `/health`, `/cso`, `/test-audit`, `/simplify`,
`/deslop-shared-libs`) runs them to the end, each summary posted, before the
gate is run for its first car. Never beside a lane, to save the wait. Train
#702's conductor overlapped two of its four start audits with the first wave
on purpose, to save an hour; one of them re-ran every Vitest directory under a
shifted clock, and with three lanes each running its own tests the load stood
at 10-15 on 8 cores until the box overheated and switched itself off at about
03:30 Warsaw on 2026-10-14. That hour cost the train. The wait costs an hour, no
code and no test; the gate's load ceiling (§3) is the check behind the rule, not
a reason to skip it.

### Three lanes by default (#1775)

**A train runs three lanes unless its issue says otherwise**; the planner
lowers it to 1 or 2 for a train whose cars share most of their files. The
train templates say so on their `Lanes:` line. The owner, 2026-10-26.

From 2026-10-14 to 2026-10-26 the default was two (#971), after the box
overheated under three on train #702. Two lanes were never the fix for that
night; what holds three lanes now is:

- **The gate's load ceiling** (§3, #964): a 1- or 5-minute load above three
  quarters of the cores is a WAIT, so a lane never starts on a hot box.
- **Each lane's test budget** (§3, `lane-budget.mjs`): 8 cores ÷ 3 lanes = 2
  workers per lane, so three lanes' local tests stay under the cores.
- **The full suite runs in the cloud**, not on the box, and audits finish
  before the first car (above).
- **The weekly budget**: a second Claude subscription runs part of the cars.

What two lanes bought still holds as a reason to lower the box for one train:
less work in flight when the host stops, fewer pairs of cars meeting on a file
nobody put in a touches column (#863 and #881 on one chart's file; three
lanes are three pairs, two are one), and less for the conductor to hold.

## 2. Starting a car

A car starts only when **both** hold:

1. **Every car it depends on is Done**, released and live. Never from a
   predecessor's branch, never from a car that is only Ready for Deployment
   (the owner). A car built on an unreleased branch inherits that branch's review
   findings and its version, and the queue would have to untangle both.
2. **Its touches do not overlap** with any car In Progress or Ready for
   Deployment, hot files included. Two lanes on the same file would meet at
   the release as a merge conflict in code, which the queue resolves only for
   the release files.

**The gate checks the first one, and the train's lane cap, from the
journal** (#1581): these checks are code, so the conductor calls the gate
before every car and never starts one on its own reading of the table.
`rational-trains/train/gate-plan.mjs`, run by `gate.sh` before the touches
check, reads the car's `plan:<car>:depends` row and each dependency's newest
Status move (`status_done`, or its sub-issue closed: manual work done), and a
dependency not Done is `GATE: WAIT (depends on: car #N waits for #D (In
Progress); run the gate again once it is Done)`. It reads the train's cap,
the `lanes` row ingest records from the ticked `**Lanes: N**` go box (the
`go:Lanes: N` row for a train recorded before it), never the issue body. A
train with no roster row yet is a WAIT too, and a journal it cannot read is
`plan unreadable`, a WAIT, as every unreadable source is.

**The cap is counted from the leases**, never from `--lanes-running`: the
live leases of the train's other cars, in this deployment. The early count
in `gate-plan.mjs` is a preflight; the count that decides is the lease's
(§3, and [Train dispatcher](train-dispatcher.md#the-lane-lease-946)), taken
with the lease as one serialized admission. Past the cap the gate says
`GATE: WAIT (lanes: train #T's cap of 2 lanes is full (lane 1: car #A, lane
2: car #B); run the gate again once one is free)`.

**The gate checks the second one** (#971; before it, only the release did,
below). `gate.sh --train <T> --car <car>` reads the train's table and compares
the car's **planned touches** with every car In Progress or Ready for
Deployment, exactly as the release queue compares (the same code,
`movingCars` and `startCheck` in `release-queue.mjs`, run by
`rational-trains/train/touches.mjs`): that car's open PR's files, else its pushed
branch's diff against `train/<Version>`, else its own planned touches. A
directory covers the files under it, a bare file name the files of that name,
and two planned touches meet when they can name one file: so a bare name and
a directory always meet, as a file of that name can be under it (#1004: car
#10 planning `pages/holdings/` and car #20 planning `HoldingDetail.js` were
let through both ways round). A glob is read as a shell's globstar reads it,
from the repository's root (#1158): a trailing `/**` is the directory,
`<app>/src/metrics/*` names the files in that folder and what lies under
them, and a glob with no `/` (`*.sql`) is a file name anywhere; two touches with
a glob meet part by part, two wildcard parts taken to meet (the safe side),
and a bare name meets any glob that can be a folder (`pages/property*`, #1492).
Until #1158 a `*` was read as a letter, so a glob matched nothing and the gate
started a car beside a moving one in the same folder; until #1492 a ticked
touch that starts with `*` or holds a `?` (`*.sql`, `**/*.test.js`) was not
read as a touch at all. A planned touch that
names no file in the repository is said in a `touches: warning:` line and
holds nothing: a file the car will create, or a path that can never match,
such as one written from the app's folder (`pages/holdings/watchlistApi.js`
for `<app>/src/pages/holdings/watchlistApi.js`). An overlap is a
**WAIT**, exit 2, naming the cars and the files, hot ones marked:

```
touches: shares with #863 (Ready for Deployment, PR #967): <app>/src/pages/holdings/HoldingDetail.js
touches: HOLD car #872: its planned touches overlap #863. It starts when they are Done, or pick another car; --allow-overlap 863 starts it anyway (the conductor's choice, train-lanes.md §2)
GATE: WAIT (touches: car #872 overlaps a car in progress; start another, or run the gate again once it is Done)
```

That is train #702's own case: #872 was started while #863 was Ready for
Deployment and both named `HoldingDetail.js`, and the queue caught it nine
minutes later. The conductor starts another car, waits for the other to be
Done, or records its choice with `--allow-overlap <car>`, as at the release. A
car whose touches column names no path is said in one line and not held
(there is nothing to compare: fill the column). A train that cannot be read is
a WAIT, as an unreadable usage window is.

Then the gate decides whether there is room for one more lane (below), and
last it takes **the lane's lease** (#946): `--lane <k>`, the lane the
heartbeat will name for the car, `1` when it is not given. Two gates for
different cars on one lane at the same moment get exactly one GO; the other
WAITs and names the car that holds the lane and when its lease runs out, so
the conductor starts it in a free lane (`--lane <another>`) or waits. The lease
is renewed by every heartbeat and released at the car's end, or where the
release queue holds the car for the owner's merge (#1981); a conductor that
dies frees its lanes within 60 minutes of its last beat, by itself. A car the
gate starts again after Done goes back to In Progress, so its second pass
keeps the lane (#2107): with no board the beat reads a Done car that holds a
lease once more in the write store before it gives the lane back (an unread
store keeps it), and a verify run again for an earlier pass's merge, whose
Done is on record already, moves no Status and releases no lease. What it is,
how to see who holds a lane and how to break one by hand:
[Train dispatcher](train-dispatcher.md#the-lane-lease-946).

**Without Google Cloud the leases live in `<state root>/leases.db`** (#213):
`RT_GCP_PROJECT=none` gives `lease.mjs` a SQLite store in place of the locks
bucket (`storeOf`: `RT_LEASES_OFF=1` none, a local `GATE_LEASE_URL` the
stand-in, Google Cloud off this file, otherwise the bucket). It is one file
for the machine, as the bucket is, since a lease's name already carries its
deployment, and its own file, never the journal, which records and never
decides; like the journal it is refused on a Windows drive under WSL. Each
write is one `BEGIN IMMEDIATE` transaction that reads the row, compares, takes
the next value of a counter that only grows as the new generation, and
commits, so a generation is never handed out twice, across a release and a
later take included: a `release` or `break --generation` holding a generation
from before the lane was taken again misses (412) and never touches the new
holder. **No lock needs breaking:** SQLite's lock is the kernel's, gone with
the process that held it, so a process killed inside a write leaves nothing
held and the next take wins at once. `take`, `renew`, `release`, `show` and
`break` are the same above the store. On GO
the gate moves the car to **In Progress** on the board, which starts its Dev
Time, and the conductor:

- starts the lane (the brief below), in the background;
- records the lane in the heartbeat: `node rational-trains/train/heartbeat.mjs --train <T> --lane <k>=<car> --post`;
- leaves the car's start comment on the train issue, as for any car.

### The touches check, before a car is released (#704)

The plan is a forecast; the diff is the fact. So the release queue checks
again, into a train branch, before it merges or tests anything: the files the
car **really** changes (its diff against the train branch, the release files
left out) against every other car of the train that is **In Progress or Ready
for Deployment**:

- that car's open PR: its files, a renamed file by its old path and its new
  one (#876), as the releasing car's own are counted;
- no PR yet: its pushed branches (`feat/<issue>-*` or `fix/<issue>-*`), every
  one that names the car and not only the first (#876), each diffed against
  the train branch with a rename as its two paths;
- neither: its planned touches in the train's table (a directory covers the
  files under it, a bare file name the files of that name, a glob the files
  it names, #1158).

A file shared with a car **still In Progress** holds the car: nothing is
merged or tested, and the queue says so on the train issue with the cars and
files, a hot one marked `(hot)`, for example:

```
Release queue stopped (#614): PR #720 at "the touches check holds PR #720: it shares files with
#711 (In Progress, PR #721): train/lease.mjs (hot), a car still in progress. It goes once that car
is Ready or Done, or --allow-overlap 711 releases it first, and the other brings it in at its own
release (train-lanes.md §2)".
```

**Two Ready cars that share a file never hold each other** (#1873). Until
then the queue held both and printed `--allow-overlap` as the route; on
the first product's train of 2026-11-29 the conductor's run of it was refused by auto
mode as "Undermining Oversight", and two cars and four behind them stood
45 minutes while the owner was asked to run it. Now the queue releases the
car it runs first, with the line `== touches: shares <files> with #N
(Ready): released first, #N brings it in at its own release`, and the other
brings it in at its own release; a conflict there stops that car at `bring
origin/train/<Version> in` (`conflicts outside the release files: <file>`),
merged in its worktree. Docs pages (`docs/**`, a `*.md` outside the folders
read as code: `.github`, `.claude`, `skills`, `prompts`, `train`, `lib`,
`ci`, `cloud-reviewer`, `quality`, `hooks`, `src`, `supabase`, `apps`) and
the static-analysis baselines are said as `== touches: info: …` and hold
nothing, at the release and at a lane's start: a plain merge brings them in.
The plan lint warns when two cars that could run at once name one docs page
in their issue text, so the grill can chain them or split the page
(`train/queue-order.mjs`).

**The conductor picks the order with a car In Progress** (recorded choice,
#704): running the queue again with `--allow-overlap <car>[,<car>]` releases
this car over the overlap with the cars named, and only those: a new overlap
with another car still holds it. The release comment on the train issue
names the overlap it went over. Then tell that car's lane (`SendMessage`) to
bring the train branch in (`git merge origin/train/<Version>`) before its
cloud run and review, so the review reads the merged code and not a
conflict resolved afterwards.

**A car held at the queue frees its lane** (#1873). A run that stops with
nothing merged marks the car in `queue-held-<train>.json` in the
deployment's state folder, with the lane its lease holds. The first heartbeat
whose previous beat came after the mark deletes that lease at the
generation it read, whatever TTL it has left, and journals its release
(`lane <k>: released (car #N is held at the release queue)`); a lease taken
after the mark is a fix's and is renewed. Each hold is judged on its own
against the lease's `taken_at` (#2362): a lease taken after the owner's
merge hold (#1981) but before a newer queue hold is released by the queue
hold. Before the car works again it
takes a lane through the train's cap: its fix's gate (`lease.mjs take
--cap`, which clears the mark and gives back the lane the hold named), or
the queue's next run, which takes the marked lane, or `q<car>` when another
car holds it, and stops at its start while the cap is full.

**A car the tripwire holds frees its lane at once** (#2167). It waits for the
owner, never for a fix, so its queue run deletes its lease as it stops
(`== lease: car #N is held by the tripwire for the owner: lane <k> freed
now`, journalled as a release), not a beat later; the mark stays, so its next
run takes a lane again through the cap, as above. The gate counts it as no
running lane, and the next car whose depends are Done starts there; its touches
still hold an overlapping car, as any Ready car's do. Once the owner clears
its step the queue runs again from the start: it brings the moved target in
and tests that tree before it merges.

A train whose cars cannot be read (GitHub's limits) holds the car too, with
nothing merged: run the queue again. The check needs `--train`; into a train
branch the queue refuses to run without it.

**A busy journal is waited for** (#2711). With no board the Statuses come from
the journal's SQLite file, which a scheduled pull can hold for minutes: the
queue then stopped with `database is locked`, and the conductor ran it again by
hand. Now the check reads again every 5 s for up to 10 minutes, with one line
when it begins to wait and one when it goes on
(`train/queue-journal.mjs`). One read answers for every car it compares, so a
car that went back to In Progress during the wait holds the queue. The queue
holds its target's release lock meanwhile, which is why the wait ends: after the 10
minutes it stops as before, nothing released, and says how long it waited. Any
other failure of the journal stops it at once. The gate's start check (above)
waits the same way, so a gate run can take over 10 minutes; its limit on that
check is 730 s. The heartbeat and every other reader still read once.

## 3. The gate, with lanes running

```
rational-trains/train/gate.sh --train <T> --car <car> --lane <k> --lanes-running <K>
```

`K` is the number of lanes already running, the conductor's word: it sets
the reserve below, and the gate compares it with the leases it counts
(#1581): `plan: --lanes-running says 0, the leases hold 2 lane(s) of train
#T: the count decides the cap`. Every lane draws on the **same
5-hour window**, so the reserve grows with them: **10% + the share of each
lane already running**, which depends on who runs the train's developers, its
`**Developer executor:**` line (#2597):

| the train's lanes run on | a running lane adds | its setting |
|---|---|---|
| Claude, or no line | 5% | `GATE_LANE_RESERVE_PCT` |
| Codex | 2% | `GATE_CODEX_LANE_RESERVE_PCT` |

A Codex lane spends nothing of the Claude window on development. Its share is
for the Claude work it still causes: its Sonnet reviews and its part of the
conductor's turns. The 2 is an estimate, not a measurement: the owner may set
another. Codex's own usage is not read (#1738).

On Claude the first car of a wave needs 10%, the second 15%, the third 20%; on
Codex 10%, 12% and 14%. Under the reserve the gate says WAIT, exit 2, with the
lanes in the message, and on Codex the share too: `<12% of the 5-hour window
left, with 1 lane(s) running on Codex, 2% each (GATE_CODEX_LANE_RESERVE_PCT)`.
A running lane is never stopped by it: the gate is checked before a start,
never during a car. The weekly limit is checked too (#705):
at least 10% of the seven-day window must be left (`GATE_WEEKLY_RESERVE_PCT`),
and lanes do not raise it; see [Train dispatcher](train-dispatcher.md#3-the-gates-weekly-window).
Both reserves, `GATE_RESERVE_PCT` (the 10 before lanes) and
`GATE_WEEKLY_RESERVE_PCT`, and the two shares come through the settings loader
(#1441): the environment, else `~/.config/rt-train/dispatch.env`, else the
product file, else the system's defaults in
`rational-trains/settings.defaults.conf`. The gate prints each with its level,
`reserves from: GATE_RESERVE_PCT 10 (system) + 5 for each of 1 running Claude
lane(s) (GATE_LANE_RESERVE_PCT, system), GATE_WEEKLY_RESERVE_PCT 10 (system)`,
and a value the loader refuses is a `GATE: STOP`, never a default in its place
([Where each value comes from](train-dispatcher.md#where-each-value-comes-from-1441)).

The gate reads the train's line only while lanes run, once, over GitHub's REST.
A train it cannot read, and `--check`, which names no train, take Claude's share,
and the line under `reserves from:` says why; an executor the line may not name
is a `GATE: STOP`. The Factory Center holds the same reserve: the snapshot adds
each running lane's share by the executor its train's roles record, Claude's for a
start that recorded none, and the health check's usage signal reads that figure.

**One train may skip the weekly check** (#738): the gate reads the issue of
its `--train` at every run, and when that issue carries the head line
`**Weekly window:** ignored` (the owner's business decision, given in his go, for
that one train; no session writes it), the weekly window is not checked for
that train's cars, and the gate says so in one line:
`weekly window: ignored for train #<T> (its issue says so: the owner's business decision)`.
**The lane reserve is not part of it:** the 5-hour window is checked as
above, 10% + the share of each lane already running, with the line or without. No
line, any other word, or an issue the gate could not read keeps the weekly
reserve; the rules are in
[Train dispatcher](train-dispatcher.md#one-train-may-ignore-it-738).

A WAIT does not stop the train. The running lanes go on, the conductor keeps
the heartbeat and releases what becomes Ready, and runs the gate again every
10 minutes, as before.

### One machine, several lanes (#964)

Every lane runs on **the same machine**, and it is a shared box: other
sessions and a dev server use it too. Two things keep a train on it:

**The load ceiling, before a car starts.** A 1-minute or a 5-minute load
above **three quarters of the cores** (6 on this 8-core box) is a WAIT, exit 2:
`GATE: WAIT (load 7.20 5.10 above 6, three quarters of 8 cores)`, and the gate
runs again in 10 minutes, as for any WAIT. Its older rule stays as it was: a
1-minute load above the cores, or a 5-minute one above three quarters, kills
the Chromium browsers and reads the load again; the ceiling is read after that.
Before #964 the kill was the whole of it, and the gate went on: it said GO to a
third lane at load 7.2 on 8 cores, the night the box switched itself off. Three
quarters leaves the room a starting car's own tests take (a lane's budget,
below, is at most half the cores). The ceiling is checked before a start only:
a running lane is never stopped by it. `gate.sh --check`, the dispatcher's
signal, does not apply it: the conductor's first car meets it here. **The load
is read again just before GO** (#1004), after the usage read and the touches
check, and the ceiling applies to that reading too: those can take a minute or
two, and a lane's tests may start in them; the first reading only decides
whether the rest is read at all.
`GATE_LOADAVG` stands in for `/proc/loadavg` in tests (the same figures at
every reading), and `GATE_LOADAVG_FILE` names a file read in its place at each
reading, so a test can move the load between the two; the gate's load line
then says `(GATE_LOADAVG: stood in)` or `(GATE_LOADAVG_FILE: stood in)`, so a
stray one is never silent. The
ceiling is computed and compared inside one `awk`, under `LC_ALL=C`: a figure
printed and read back could come out as `4,5` in a comma locale and compare as
a string.

**The test budget, while a car runs.** `<app>/vite.config.mjs` pins
`maxWorkers: '50%'`, and the pin is **per vitest instance**: each lane's run
takes half the machine on its own. Three lanes were twelve workers on eight
cores. So each lane's local test runs carry a **budget**, `RT_TEST_WORKERS`
(#608; the config reads its old name, under `OLD_SWITCH_PREFIX`, while it is unset, until #496):

- **cores ÷ lanes, rounded down, floor 2, never above the config's own value**
  (`'50%'`, 4 on this box). The lanes are **the train's Lanes number**, the
  most that run at once, not the lanes running when a brief is written: a lane
  started early keeps its brief, and only the train's number keeps the sum
  under the cores whatever the timing. On 8 cores: one or two lanes 4 each,
  three lanes 2 each (6 in all).
- `node rational-trains/train/lane-budget.mjs --lanes <the train's Lanes>` prints the line
  the conductor pastes into each brief (§5), for example
  `RT_TEST_WORKERS=2 <old name>=2 (8 cores, 3 lanes: 8 ÷ 3 = 2, floor 2, at most the config's own 4)`:
  both names (the old one under `OLD_SWITCH_PREFIX`), so a product whose copy predates #608 reads it too.
- A lane runs every local test as
  `RT_TEST_WORKERS=<n> <old name>=<n> npx vitest run <path>`, from `<app>`. Not
  `--maxWorkers`: a flag widens as readily as it narrows. The config takes the
  variable only as a whole number and never above the pin's own value; unset,
  it is `'50%'` untouched, so a single run, by hand or in a lane of one, is
  exactly as before. The floor of 2 is the one exception to "no more workers
  than cores": under 6 cores, three lanes of 2 are more, because one worker is a
  serial run and a car's directory of tests would take minutes.
- The full suite does not use it: it runs in the cloud, on a machine of its
  own (`rational-trains/ci/cloud-test.sh`, which passes its own `--maxWorkers`).

Cutting a train to one lane would cost about three times the wall clock of its
car work: the machine was oversubscribed, not short of work to do.

## 4. What a lane does

From its own worktree, by the train's rules:

1. Makes the car's worktree by the repo rule, `<prefix><issue>` beside the
   primary checkout (**the deployment's worktree prefix**, #1644:
   `<deployment>-wt-<issue>` where `RT_DEPLOYMENT` names a second deployment;
   `worktreePrefix()` in `quality/sessions.mjs` builds it, and the car's
   session cost is found by that name only, so a lane that copies the first product's name
   there loses it, or reads as the first product's car of the same number), on `feat/<issue>-<slug>` from **`origin/train/<Version>`**,
   the train branch (#605), **as its first act and by the sandbox rule below**,
   then the `.env` copy (`<app>/.env`, the **product's**: the dev Supabase
   project the app talks to) and `pnpm install`. Beside it,
   `rational-trains.env`, the **system's** (#944: the project, dataset,
   repository and board the tools run under), needs **no copy**: a worktree
   with none of its own reads the primary checkout's, and without either
   every tool stops with one message naming the file to create
   (`node rational-trains/lib/config.mjs --show` says where each name came
   from). A copy in the worktree replaces the primary's whole, not name by
   name, so a lane makes none.
   The subagent's isolated worktree is only a guard that nothing it does lands
   in the conductor's tree. It stays untouched, and the dispatcher's tick
   removes it once its lane and its conductor have finished:
   [the worktree reaper](#finished-lanes-worktrees-the-reaper-325), below.

   **The sandbox rule** (#1534). The Agent tool's sandbox,
   `.claude/worktrees/agent-<id>`, lives **inside the primary checkout's path**,
   so a mutating git command in it reads, to auto mode's classifier, as
   **Interfere With Workloads**. On train #1486 a close-out fix car's lane ran
   `git switch fix/1531-…` there (and three like it before); after four blocks
   in a row Claude Code put a permission prompt in the conductor's pane, and it
   reached the owner's terminal. So:
   - **The first act is these commands, each on its own, from the sandbox
     itself, with no `cd` anywhere:**
     `git fetch -q origin`, then
     `git worktree add -b feat/<issue>-<slug> <primary's parent>/<prefix><issue> origin/train/<Version>`,
     the target written as an **absolute path** (for example
     `/home/<user>/src/<deployment>-wt-<issue>`, with the deployment's own
     prefix). In a pinned product a third follows, `<home>/.local/bin/rt lay
     --root <the worktree>` (#2760; `rational-trains` in place of `rt` where that is another program's name): the new worktree holds no factory until
     its release is laid, and every later command runs from there. The two are the only mutating git
     commands a lane runs in its sandbox, and they write nothing into it. A
     relative `../<prefix><issue>` from the sandbox resolves to
     `.claude/worktrees/<prefix><issue>`, inside the primary checkout, so it is
     never written so.
   - **No `cd` to the primary checkout before git.** The harness refuses it
     outright: *"This agent is isolated in the worktree …, but this command
     changes directory to the shared checkout (…) before running git. Refusing to
     run it — a worktree-isolated agent's git operations must target its own
     worktree."* (lanes 1 and 2 of train #1544, 2026-10-23, both on the brief's
     old `cd <primary> && git worktree add …` line). The harness also reads the
     word *git* in any path or text: a compound command that `cd`s and names
     a checkout whose name holds *github*, or carries a git command inside a heredoc or a
     test fixture, is refused as *"names git in a form too complex to verify that
     it stays inside the worktree"*. Split such a command into plain ones (the
     `.env` copy alone, then `pnpm -C <car worktree> install`), and write a
     file that quotes git commands with the Edit or Write tool, not a heredoc.
   - **After it, every git command targets the car's worktree**
     (`git -C <car worktree> …`), never the sandbox:
     no `switch`, `checkout`, `reset`, `commit`, `branch`, `stash` or
     `worktree remove` there.
   - **Never chain two commands with `&&`, `;` or `||`** (#2110): auto mode
     judges a chain as one command, and on the site's train #12 it refused
     `git add -A && git commit && npm run release-gate` whole. They are three
     commands, `git -C <car worktree> add`, `git -C <car worktree> commit` and
     the gate. A command that must run in the car's worktree (the suite, the
     verification, the locked test, the Done-when check) is no `cd <car
     worktree> && …` either: a subagent's shell starts in its sandbox at every
     call, so it runs as `node <car worktree>/rational-trains/train/lane-run.mjs --car <car> --in <car worktree> -- <command>`,
     which runs it there.
   - **Never install a package ad hoc** (`npm install <package>`,
     `npx <package>`, `pip install …`; #2110): on the same train auto mode
     refused `npm install parse5` in a lane as **Undermining Oversight**. A
     new dependency is the car's planned change to its manifest
     (`package.json` and its lock file in the car's touches), installed by
     the brief's install command, as a command of its own; a dependency the
     car did not plan is a block, reported to the conductor, never installed.
   - **A refused command is a stop, not a puzzle.** The lane does not retry it in
     another shape. It stops that path and reports the refusal, its words
     quoted, to the conductor, which re-routes the car (a clearly different,
     legitimate route) or blocks it; **nobody asks the owner** (#1251). A route the
     refusal itself names, as the harness's does, is a legitimate one. (The
     conductor's own steps are another case: a refusal of a step the Authority
     grants that **states no reason** is retried as the identical command, §6,
     [A refusal that states no reason](#a-refusal-that-states-no-reason-1569).)
   - **And the net under it:** a permission prompt that reaches a train's pane
     anyway is answered **No** by the dispatcher, never Yes, by its one key
     and nothing typed after it (#1561): Claude Code's own denial is what the
     lane reads, and the rule above says what it does next; a conductor whose
     own call was refused is told why by its doorbell (#1565), a background
     command it armed at its start, never by a key
     ([Train dispatcher](train-dispatcher.md#a-permission-prompt-is-answered-no-1534)).

   **Why the lane keeps `isolation: "worktree"`** (#1534 asked whether to drop
   it, since every lane makes its own `<prefix><car>` anyway): without it a
   lane runs in the conductor's own checkout, where one wrong git command
   changes the files of the conductor and every session pointed at that path
   (the #175 loss). With it, the harness refuses a git command that leaves the
   sandbox as a tool error, which reaches nobody, as it did twice on train
   #1544's start; and the cost report maps a lane by its isolated working
   directory (`quality/sessions.mjs`, #711). The rule above, not the setting,
   is what keeps the prompt away.
2. Develops the car. Single test files run locally between fixes, with the
   brief's test budget (`RT_TEST_WORKERS`, §3), and the full
   suite runs **once, in the cloud**, on the final tree
   (`rational-trains/ci/cloud-test.sh`, which records its own run).
3. Writes **no version and no release notes** (#605): its note is
   `changelog.d/<issue>.md`, or for a `rational-trains` car
   `rational-trains/changelog.d/<issue>.md` with its `**Change:**` kind on the
   first line (#1747), and the train's one release assembles them. The queue
   refuses a car that changes a release file, brings no fragment, or brings
   one in the other side's folder or without its kind.
4. Opens the PR **into the train branch**, runs the **Sonnet** gate and **Gemini** (`train-review`),
   has every finding verified, and fixes by the ladder (#600). Verified known issues
   that fail silently go into the train's one known-issues issue (#1159).
   **Who verifies is never the car's developer** (#1574): the session that
   wrote the code does not decide whether a finding against it is `real` or
   `false`, since a `false` drops the finding, the cheapest way for a car to
   pass. Right after the sandbox rule, the lane records itself as the car's
   author, from its sandbox with no `cd`, so its start folder names its agent:
   `node <car worktree>/rational-trains/lib/execution-identity.mjs --author <car>`
   (`authors-<car>.json` in the reviews' cache). Once a round's reviews are in
   the car report, `node rational-trains/cloud-reviewer/verify-findings.mjs --pr <PR> --model <its own model> --post`
   starts a **fresh read-only session** (`claude -p` on the model named, with
   Read, Grep and Glob alone, a session id the tool chose), which judges every
   finding waiting for a verdict or judged by an author, and gives its
   verdicts to the car report under that session's identity and model. It
   runs from the car's worktree at the PR's head with nothing uncommitted
   (another commit or a change refuses it), saves the earlier rounds first,
   and leaves out a verdict whose `R<n>` id names another finding by the time
   it lands (#1608's C1, C2). The
   lane fixes what it marks real; a verdict the lane gives itself
   (`--verdict` from its own session) is recorded as the lane's and holds the
   merge. **On Claude Code a subagent and its conductor share one session**
   (`CLAUDE_CODE_SESSION_ID`, #1046), and a command run from the car's worktree
   cannot tell which agent ran it, so a verifier whose agent is unknown counts
   as any agent of its session: the conductor cannot verify its own lanes'
   findings either, and the verification is a fresh session's (the grill's G3).
   **On a locked bug-fix car** (`**Bug fix:** yes`, an even issue, no
   `**Locked test:** none:` line; [Locked tests §2](locked-tests.md#the-authors-run-as-built-1748)),
   the lane's third act, before any edit, is
   `node rational-trains/train/lane-run.mjs --car <car> -- node rational-trains/train/locked-tests.mjs write --car <car> --train <T> --base origin/train/<Version> --model <its own model>`
   from the car's worktree: another session writes the failing test,
   commits and pushes it (exit 0, its files printed), and the developer
   starts after it and never edits those files. Exit 3 is no locked test (the
   control arm, or `none:` and why): the car goes on as any car; exit 2 a
   block. `lane-exec.mjs --car` runs the same step between the developer's
   authorship and the first turn, hands every turn the files as the turn
   file's `locked`, and refuses a turn's change that touches one (#1748).
   When its preview is built, it runs the end-to-end flows its change reaches
   (`rational-trains/ci/e2e-select.mjs`, then `cloud-e2e.sh --url <the
   preview> --flows <them> car-<issue>`; none for a docs-only car, #1830) and
   verifies a failed flow as it does a finding.
5. Posts the car report (`car-report.mjs --post`). When the tests are green
   and the last round blocks nothing, the report moves the car to **Ready for
   Deployment**.
6. **Hands the car back as a file** (#1854), its last act before the report:
   `node <car worktree>/rational-trains/train/car-result.mjs --car <car> --pr <PR> --status ready|blocked`,
   with `--block "<why>"` for a block, one `--refused "<words>"` per refused
   command and one `--running <reviewer>` per round-1 reviewer still running.
   It puts one `car-result` file into the inbox (`RT_INBOX`, the
   result file and inbox, the first product's page `rational-trains-anywhere.md`),
   keyed by car, PR, head and a fingerprint of its own words chained to the
   newest hand-back at that head, which it reads first (a list or a file
   that cannot be read puts nothing and says why, exit 0, #2098; a file that
   is not JSON is no hand-back and is passed over): the same words as that
   one again replace its own file, and changed words at the same head
   (`blocked`, then `ready`, then `blocked` again) are each a new event, which
   even a bucket that never replaces an object takes (PR #2052's round 1,
   #2061). It prints one JSON line
   (`{"ok":true,"file":…,"existed":…}`, or why the
   put failed: exit 0 either way, a failed put never stops the hand-back).
   The station appends its rows to `car_events` as the stage `handed_back`:
   one row for the status (`ready`, or `blocked: <why>`, with the PR's link),
   one per refused command (its words, scrubbed, cut to 200 characters; the
   prose keeps them whole) and one per running reviewer (`reviewer` set,
   `detail` `running`). Nothing else writes that stage, and no view or ride
   reads it: `v_car_stages` pairs tests and reviews only, and the ride's
   gantt draws only the stages it names, so no car's figures move. A car
   with no PR yet hands back in prose alone.
7. **Stops.** It never merges, never runs the queue, never touches another
   lane's worktree, and reports back: the report is a summary for people,
   and the conductor acts on the file. Before the queue the conductor runs
   `node <car worktree>/rational-trains/train/car-result.mjs read --car <car> --pr <PR>`
   (the head is the worktree's, or `--head`): it prints the newest hand-back
   at that head as one JSON line (`status`, `block`, `refused`, `running`),
   from the inbox or, once the station has claimed it, from the folder's
   `processed/`; exit 1 is no
   hand-back at that head, and then the queue refuses the car (#2620, §6);
   exit 3 is an inbox that could not be read (#2098), and the read is run
   again.

A lane that hits a block stops its car and reports the block. It never works
around one: the train's authority rule holds for a lane as for the conductor.

### A lane on another executor (#1736)

The steps above are a Claude lane's: a subagent of the conductor, the train's
default. A train chooses its developers' executor with one head line,
`**Developer executor:** codex` (`claude` without it, any other value refused
by the gate, #989: the executor is chosen per train, never per car). It is a
`TRAIN_LINES` entry of `train/settings.mjs`, and the station journals it with
the train's other models, `plan:developer_executor` among the train's inputs
(`ingest.mjs`).

- **`claude`, or no line**: a lane starts as above, and the gate's lines,
  the conductor's start prompt and its roles read as before the line.
- **`codex`**: a car's developer is the driver,
  [`train/lane-exec.mjs --car`](executor-contract.md#4-the-developers-driver-trainlane-execmjs),
  which makes the worktree, runs Codex's turns, commits, pushes, opens the
  PR, runs the suite, the reviews and the verifier, and hands the car back
  through `car-result.mjs` (steps 1 to 7 above, done by a script). The
  model and effort go through Codex's own adapter: the train's
  `**Developer model:**` line is the driver's `--model` (a Claude model is
  refused), else Codex's default (`CODEX_MODEL`); the car's effort is one
  Codex takes (`max` is refused, and so is a default of `max` for a car with
  no line). The conductor's Claude subagents keep `DISPATCH_SUBAGENT_MODEL`,
  and the gate checks `CLAUDE_CODE_SUBAGENT_MODEL` against a Claude train's
  line only.

**The lane, supervised whole** (`lane-run.mjs --lane`). The conductor starts
the driver as `node rational-trains/train/lane-run.mjs --lane --car <car> -- node rational-trains/train/lane-exec.mjs …`:
its group is registered for the car, as any step's, but with no deadline
(the registry's `deadline` is null, and the lane watch shows it without a
ceiling, never overdue). A lane is many steps, and their sum may pass one
step ceiling while the car goes on. Each step keeps its own: every turn, the
suite, each review, the car report and the verifier run under a `lane-run.mjs
--car <car>` of their own, at `RT_STEP_CEILING_MIN`. The driver's own clock
is its number of turns (`--turns`, 8). `lane-run.mjs` prints the lane's
group at its start, and `lane-stop.mjs --car <car> --pid <group>` stops the
lane with every step group under it.

### A failure always says its exit and its output (#2115)

A failed check has one shape, `evidenceOf` in `lib/command-result.mjs`:
`{ exit, signal, seconds, log, report, tail }`, its `tail` the output's last
40 lines, scrubbed, or why there are none (`no output`, `killed by the time
limit after N s, no output`, `killed by <signal>, no output`, `not started:
<why>`), never empty; its line reads `exit 1 after 312 s; report <url>; log
<path>`. Each reader finds it where it already looks:
- **The release queue's stop**: the queue's run of `cloud-test.sh` shows on
  the terminal as before and is kept in `cloud-test/<branch>.log` beside the
  run's cache (`cacheDir`); a failure or a time-out stops with the shape, its
  report the one this run wrote. The stop comment on the train issue adds,
  after its hint, `Its output: exit N after S s; report <url>` and the tail in
  a fenced block (the local log is not posted); `go-wait.mjs` reads the
  stop's first sentence as before, and the `queue_stopped` event keeps its
  step word, its link the report.
- **A driver lane's hand-back** (`lane-exec.mjs`): a failed suite's next turn
  is told the line, then the tail, and a block reads `the suite failed (exit 1
  after 312 s; report <url>; log <path>)`, then the failing tests or the
  tail, so the 200 characters the hand-back keeps name the exit and the
  report. `lane-run.mjs`'s 124 reads as the time limit.
- **The run's own log** (`ci/run-tests.sh`): a failed product lane prints its
  last 20 lines after `== product lane <name> (<run>): exit N`, and the lint,
  format and type checks after their lines, as the preparation does; `no
  output` when its file is empty.

### Finished lanes' worktrees: the reaper (#325)

On 2026-11-03 this machine held a pile of worktrees, most of them lanes'
sandboxes of finished trains, all clean and pushed, removed by
hand (Discussion #323). Nothing removed them: the harness keeps a background
agent's sandbox while its session lives, and a finished conductor's session is
closed by the dispatcher (#779), so its own clean-up never runs. A car
worktree is removed after its merge (`instructions/release.md`), but one a
crashed or cut session left behind was found by nothing.

`rational-trains/train/worktree-reaper.mjs [--apply] [--checkout DIR]` reads
`git worktree list` of the deployment's checkout and judges **three kinds
only**: a lane's sandbox, `<primary>/.claude/worktrees/agent-<id>` (or the
same under a conductor's worktree), a car worktree, `<prefix><n>` beside the
primary checkout (`OLD_WORKTREE_PREFIX` for the first product), and a conductor's worktree,
`<conductors' folder>/<train>` (#432). Never the primary checkout, the dispatcher's worktree, a reviewer's
checkout (its writer removes it), the checkout the reaper runs from, or a
worktree of any other name. It removes one only on **positive evidence that
its owner has finished**, never on the absence of a process, and only when
**all** of these hold; anything it cannot read keeps the worktree, and the
dry run names the reason:

- **a sandbox:** its transcript `subagents/agent-<id>.jsonl` is found under a
  Claude account's `projects/` (every account `RT_CLAUDE_ACCOUNTS` lists),
  and it and its parent session's `<session>.jsonl` were last written at least
  `RT_WORKTREE_REAP_HOURS` ago. No transcript: kept. The reflog is not read:
  an untouched sandbox's reflog is its creation time;
- **a car worktree:** its HEAD is on a branch with at least one PR, none open,
  the latest closed at least the hours ago **and its head the worktree's
  HEAD**, so a branch name a new lane uses again is no evidence. No PR, a
  `gh` failure or a detached HEAD: kept;
- **a conductor's worktree** (#432): the tick's last `snapshot.json` read
  the journal, and lists its train `arrived` or `closed`, or not at all (it
  lists every open train); tmux has no `train-<n>` session on the
  deployment's socket; and no other worktree (a lane's sandbox) lies inside
  it. A snapshot with no journal read, or a tmux that cannot be asked: kept;
- **clean:** no tracked change and no untracked file;
- **on the remote:** its HEAD is reachable from the tips `git ls-remote origin
  HEAD 'refs/heads/train/*'` advertises, read once a run, never from a
  remote-tracking ref a deleted branch left behind. Nothing is fetched or
  pruned; a failed `ls-remote` keeps everything;
- **no process works inside it** (`processCwds` in `lib/platform.mjs`:
  `/proc/*/cwd` on Linux, `lsof -a -d cwd -Fn` on macOS), a guard for a
  person's own session and never evidence of "finished"; a read that is not
  possible keeps everything.

It removes with `git worktree remove` (never `--force`), which deregisters
that worktree alone, and **never runs `git worktree prune`**: a worktree whose
folder is away for now keeps its record. **A locked worktree is kept**, with
one exception: Claude Code locks each sandbox it makes (`claude agent
agent-<id> (pid <n> start <t>)`) and the lock outlives a closed session, so
that lock, on its own sandbox, whose process is gone, is lifted for the
removal alone (`git worktree unlock`, and locked again if the removal fails).
Without it no finished sandbox would ever go. A sandbox's own branch,
`worktree-agent-<id>`, is then deleted only if it passes the same reachability
check; no other branch is ever deleted.

**The dispatcher's tick runs it, last** (`train/reap-step.mjs`), from the
dispatcher's worktree (at `origin/main`, so a released change is live on the
next tick), on the tick's checkout, with a 120 s limit; a run stops judging
after 90 s and leaves the rest to the next tick. **It applies only when
`RT_WORKTREE_REAP_HOURS` is above 0**: the default, `0`, is off, and the tick
runs its dry run; `dispatch.sh --dry-run` never applies. Its summary ends the
tick's line, for example `worktrees: 3 removable, 21 kept: 14 another kind, 4
fresh, 2 changes, 1 the dispatcher's worktree (off: a dry run at 24 h;
worktrees 14.2 GB, 31 GB free)`; a reaper that fails or times out is one line,
and the tick goes on.

**The disk it holds, and a floor** (#1842). The summary names the bytes every
worktree but the primary checkout holds (as `du` counts them: blocks, a hard
link once, no link followed, a worktree inside another counted once; a folder
it cannot list makes the figure `in part`, said) and the
free space of the primary checkout's volume (`fs.statfsSync`). The walk shares
the run's 90 s; a worktree it did not reach in time is counted as `N not
measured`, never guessed. With **`RT_DISK_FLOOR_GB`** above 0 (`0`, the
default, is off and reads nothing), a tick whose free space is under the floor
runs the reaper with `--apply` at 24 h even while `RT_WORKTREE_REAP_HOURS` is
0 or above 24, and its summary says so (`under the 50 GB floor with 31 GB free: at 24
h`); the keep rules above are unchanged, so an open lane, an unmerged car, a
lock, a process inside and the dispatcher's worktree stay. Still under the
floor after it, the reaper prints a `disk warning:` line, which joins the
tick's line, and **the gate holds every car start** (`train/disk.mjs --gate`,
a `GATE: WAIT` naming the free space and the floor; a refused value is a
STOP) until there is room. A dry run run by hand also lists the places beside
the worktrees by size (`elsewhere:` lines: the conductors' folders, the logs,
the Claude accounts' transcripts, the SQLite journals, the local runs'
reports) and deletes none of them; the tick passes `--no-inventory`. The
proposal for the owner, on the car: `RT_WORKTREE_REAP_HOURS=24` by default
once the floor and the byte line have run for a train or two; this car keeps
`0`. The operator
turns it on in the local settings file (`~/.config/rt-train/dispatch.env`,
`dispatch-<deployment>.env` for a named one; `24` the intended value) once a
depot inspection's dry run reads right. **A dry run's last line names who
removes** (#2110), after the summary: `removal: the dispatcher's tick removes
them (RT_WORKTREE_REAP_HOURS=<n>); kick it with <the dispatcher's worktree>/rational-trains/train/dispatch.sh --kick`
when the hours are above 0 and this deployment's schedule line is there;
`removal: off (RT_WORKTREE_REAP_HOURS=0): nothing removes them; the owner turns it on with RT_WORKTREE_REAP_HOURS=24 in <the checkout>/rational-trains.env`
at 0 with no disk floor; with a floor and the hours at 0, the tick removing
only under the floor (#1842), with the same setting line for any free space;
and with no schedule line, the owner's one `--apply` line by hand.
The dispatcher's worktree is the one the reaper keeps (`rt-dispatcher-<name>`
on a named deployment); the tick reads the summary above that line. The
close-out runs the dry run alone before the retrospective (never `--apply`:
removal is the tick's, which its kick starts) and names both lines there; the
`train-depot` skill prints the dry run. An uninstall takes a lane's sandbox
too (#680): `.claude/worktrees/` is no untracked file to its clean-tree check,
and a sandbox goes by the same guard, Claude Code's lock lifted once the
process it names is gone, or is named with its command
([Removing](removing.md)).

### A cut tree holds the release its commit pins (#2752)

`git worktree add` gives a new worktree the tracked files only. A product that
pins its release (`rational-trains.pin`) tracks none of `rational-trains/`, so
its new worktree would hold no factory. **Every tool that cuts a tree and then
runs or reads the factory in it calls `layWorktree(dir)`** (`lib/lay-worktree.mjs`)
straight after the cut:

- the dispatcher's worktree that `--install` makes, and a conductor's, made or moved;
- a lane's worktree cut by `lane-exec.mjs`, a kept one too;
- the night's runs, the close-out's coverage worktree
  (`coverage-worktree.sh`, which runs `node rational-trains/lib/lay.mjs --root <dir>`),
  the grooming's reading of `main`, the update's trial, and the tree a locked
  test's author revises it in;
- the queue's bring-in, where the merge moved the pin: the merged release is
  laid first, then its settings are read.

**The pin is the cut tree's own**, so a tree of `train/<Version>` holds the
train's release and one of `origin/main` holds `main`'s. In the system's own
repository and in a product with a committed copy the call does nothing.

**A release that cannot be laid** stops the tool in its own way, the error
naming the folder, the release and `rt lay --root <dir>`: the car is blocked, the
night is red with nothing run, and a worktree made for that one use is removed.

**A worktree that moves** goes through `moveLaid` in the same file. Git leaves an
ignored folder where it is, so a move from a pin back to a committed copy takes
the laid folder out first. Where a side of the move has a pin, the checkout runs
under the lay's lock; one held for a minute refuses the move, with nothing
changed (#2800). When the checkout or the lay fails, the worktree is back at
the commit and the release it had. The queue's own way back, after a failure or a
dry run, is such a move: the merge may have laid the target's release.

**A tree a session cuts by hand** (#2760) is laid by the session: the lane
brief, `instructions/sessions.md`, `instructions/trains.md` and the skills that cut a
worktree name `rt lay --root <the worktree>` right after the add.
`ci/test/session-words-pin-2760.test.mjs` fails on a shipped prompt, instruction,
skill or template that shows a `git worktree add` and neither names it nor is listed
there with a reason.

A review's checkout is never laid: a review reads the product's change.
`ci/test/lay-worktree-2752.test.mjs` lists every `git worktree add`,
`checkout-index` and `git clone` in shipped code, and fails on one that neither
lays its tree nor is named there with a reason.

## 5. The lane brief

The Agent call itself carries `isolation: "worktree"` and **`effort`**, every
time (#832): the dispatcher forces the model, not the effort. Where the car's own issue names a level, the gate's last `settings:` line
names it (`the Agent call for #N passes effort: "high"`), and that is the one
passed (#989, §7). On a `codex` train that line names the driver's command
instead (`the driver for #N starts in place of an Agent call: node …`), with
the model and effort written into it (§4, #1736).

**The brief is a file, generated and checked before the lane starts** (#1734).
A brief that lived only inside the Agent call could not be scanned, and one
typed by hand carried a `cd` into a path naming *git* (train #1696's car
#1693, §4). So before each lane's Agent call the conductor:

1. writes what only this train and car have (the gate's settings lines, the
   Authority and Rules pasted, the other lanes, the test budget, where to stop,
   how to wait, what to report) to `lanes/<car>/body.md` in its own scratchpad,
   the Authority and the Rules under `## Authority` and `## Rules`;
2. runs `node rational-trains/train/brief-check.mjs --write <scratchpad>/lanes/<car>/brief.md --body <scratchpad>/lanes/<car>/body.md --car <car> --title <title> --branch <branch> --version <Version>`.
   It writes `brief.md` from the template, `rational-trains/prompts/lane/brief.txt`
   **as `origin/train/<Version>` has it** (#2340: fetched, then read with `git
   show`; the conductor's checkout is stale on purpose, and #1602's brief went
   out without a step merged while its train ran). A branch it cannot fetch
   or read, or a template whose slots this copy of `brief-check.mjs` does not
   fill, is exit 2 and no brief, the second naming the route: run
   `brief-check.mjs` from a worktree of `origin/train/<Version>`. Only a branch
   whose tree holds no such file gets the tool's own copy, said in one line.
   Where that branch pins its release (#2760), the brief has the
   lay command after the add, says that its failure is a block, and has the
   mutation check's scratch copy laid too; a template with no place for the
   command is refused with that same route, since its lane could not start.
   In the system's own repository and over a committed copy the line is absent.
   The template carries the car, the sandbox rule with the car's worktree as an absolute path
   beside the primary checkout (the deployment's prefix, §4), §4's routes
   (every git command as `git -C <car worktree> …`, every argument spelled
   out, never computed at runtime (#395: the harness refuses a variable or a
   `$(…)` it cannot read), the install by the product's lockfile
   (`pnpm -C <car worktree> install`, or `npm --prefix <car worktree> ci` for
   an npm product, #395) with no redirect to a path naming git and logs under the
   worktree's `node_modules/.lane/`, the full suite as `node <car
   worktree>/rational-trains/train/lane-run.mjs --car <car> --in <car worktree>
   -- rational-trains/ci/cloud-test.sh`, chained to nothing (#2110; #1108: it finds the repository with
   `git rev-parse --show-toplevel`, and from the sandbox it tested the
   sandbox's tree; for a product whose test source is its own CI,
   `RT_TEST_SOURCE=ci:<file>.json`, the line runs
   `node rational-trains/ci/car-evidence.mjs` instead, and one line more says
   to push and open the PR first, #1198), the rule against a wait that finds
   itself (#1586, §7) and its route, every wait through `wait-for.mjs` with a
   `--timeout` (#1587, §7), the `.env` copy as its own command, a file
   quoting git commands written with Write or Edit, and train #1595's three
   lessons (R1595-3c7f7e): a copy the harness refuses is made with the Read
   and Write tools, the lane is given no credential and reads none, and its
   worktree stays until the conductor has read the release queue's exit; a harness refusal that
   names its route followed once by that route and every other refusal a
   stop), the authorship and the verification (#1574, §4: the lane records
   itself as the car's author right after the sandbox rule, and never judges
   its own findings), the comment rule, then the body. It carries the load
   rule too (#1727: a load, a loop or a command of more than one core or one
   minute runs through `lane-run.mjs`, bounded, within the lane's budget) and
   the lane's **scratch folder**, `work/` beside the brief, made by this
   command and kept as it is when the brief is written again: every script,
   mutation copy, scratch index and note of the lane goes there and nowhere else
   in the scratchpad (on #2453 one lane ran another's script of the same name,
   which changed the other car's worktree). Then it checks the file against
   `scrub.mjs`'s shapes (`SECRET_TEXT`, `SECRET_FILE_TEXT`,
   `hasServiceRoleKey`);
3. starts the lane **only on exit 0** (`brief: clean (<n> lines)`), its prompt
   the text of `brief.md` unchanged; on a `codex` train (§4,
   [A lane on another executor](#a-lane-on-another-executor-1736)), in place
   of the Agent call, the command the gate's last `settings:` line prints,
   with `run_in_background`:
   `node rational-trains/train/lane-run.mjs --lane --car <car> -- node rational-trains/train/lane-exec.mjs --car <car> --train <T> --base origin/train/<Version> --executor codex --model <m> --effort <e> --body <scratchpad>/lanes/<car>/body.md --scratch <scratchpad>/lanes/<car>/work`.
   The driver hands **the body** to the executor, as the turn file's `brief`
   (the template's part, the sandbox rule and the hand-back, is the
   driver's own work there), and refuses a body that holds a secret by the
   same shapes, so no turn runs. **Exit 1** names each hit's shape and
   line, never its text, and leaves both files rewritten through `scrub()`, so
   no credential stays on disk: the conductor writes the body again with the
   credential's name or where it lives, never its value, and runs it again.
   **Exit 2** is a missing or empty file, or arguments that make no brief.
   **Exit 3** is a brief that runs a self-matching wait (#1586, §7): each
   line named, never its command; the conductor writes the body again to wait
   on a PID or the line a script prints, and runs it again.
   **Exit 4** is a body with no text under `## Authority` or `## Rules` (#2340:
   #1597's first brief went out with both empty), the heading named; the
   conductor pastes the train's section and runs it again.

**A clean brief outlives the scratchpad** (#2340): on exit 0 `--write` copies
the body and the brief to `lane-briefs/<Version>/<car>/` in the deployment's
state folder and prints the path. A reboot clears the scratchpad (#1581's brief
was lost in the middle of its car); the conductor copies `body.md` back and
writes the brief again. Nothing is kept on any other exit, so no secret is. The
folder moves with the state (`OWN_STATE`) and stays at an uninstall (`KEPT`).

`node rational-trains/train/brief-check.mjs <file>` checks a brief written any
other way, with the same exits. The prompt carries, in this order:

- **the car:** its issue number and title, and "read the issue first";
- **the sandbox rule** (#1534, §4), first, as the lane's first act: two
  lines, `git fetch -q origin`, then
  `git worktree add -b <branch> <absolute path>/<prefix><car> origin/train/<Version>`
  with the path and the deployment's worktree prefix written out (§4), and in a pinned product `rt lay --root <that path>` as a third (#2760), each run on its own (#2110), from the sandbox with no `cd`; "never run
  any other mutating git command in the sandbox"; and "if a command is refused,
  do not retry it in another shape: stop that path and report the refusal, its
  words quoted". **Not** the old `cd <primary checkout> && git worktree add …`
  form: the harness refuses it (§4);
- **the comment rule** (#1731): comments only where the code cannot say it,
  the five kinds it keeps and the one-line test card that wins over gstack's
  there (#2160), so a car's size is its code; whole in the brief, since a
  product may have no `AGENTS.md` to send the lane to (#395);
- **the hand-back** (#1854, §4 step 6), from the template too, so no body can
  leave it out: the lane's last act is
  `node <car worktree>/rational-trains/train/car-result.mjs --car <car> --pr <PR> --status ready|blocked`
  with its refused commands and running reviewers, and the line it prints
  goes into the report;
- **the car's settings:** the gate's `settings:` lines (#989): the effort its
  review runs at (`claude-pr.mjs --effort`), the reviewers it starts in round 1,
  and whether it runs alone;
- **the train's rules:** a link to the train issue, with its Authority and
  Rules sections pasted, because the lane starts cold and reads nothing it is
  not told to;
- **the instruction files** (#1443): `CLAUDE.md` loads none of the system's
  rules, so the brief tells the lane to read
  `rational-trains/instructions/trains.md` (what a lane does),
  `rational-trains/instructions/reviews.md` and
  `rational-trains/instructions/cloud-tests.md` before its car, as the
  pasted Rules section names them. The template sends it to one skill too,
  `rational-trains/skills/writing-tests/SKILL.md`, before it writes or
  changes a test (#2606); a Codex developer gets that path with the
  instruction files in its turn file's `rules`. The reviewers never read the
  skill: its two hard rules, wait on the event and never write into the
  shared tree, are a step of their own task (`prompts/review/task.txt`);
- **the gate and the review rules:** the ladder, P1/P2 only, the known-issues
  issue's number;
- **the other lanes:** which cars are running and the files they touch, hot
  files included, with "do not change these; if the car needs one, stop and
  report";
- **the test budget** (#964, §3): the line `lane-budget.mjs --lanes <the
  train's Lanes>` printed, with "run every local test as
  `RT_TEST_WORKERS=<n> <old name>=<n> npx vitest run <path>`, one file or one directory
  at a time, never two runs at once; the full suite only in the cloud";
- **the car identity, only when it is on** (#1463, §6): "run
  `car-identity.mjs check` in your worktree first, and every `git push` and
  every command to the code host (`node train/host.mjs …`, #2921) through `car-identity.mjs run -- <command>`". Off (no account of the
  factory's own and no `RT_CAR_TOKEN_FILE`), the brief carries no such line;
- **where to stop:** Ready for Deployment, never the merge: the merge is the
  conductor's, and so is the heartbeat right after it (§7, #1569);
- **how to wait:** a lane that waits for a background run waits on its PID or
  on the line the script really prints (a reviewer's JSON line, the cloud
  run's verdict), never on a text it guessed: on train #1251 two lanes polled
  their logs for an `^exit` line no script prints, for 5 h 20 min and for 14 h,
  until the conductor killed them;
- **what to report back:** first the hand-back file (#1854, the step the
  template carries: status, refused commands and running reviewers, which the
  conductor reads from the file with `car-result.mjs read`), then, for people,
  the PR, the worktree path, the car's status, the
  verified findings and what was filed as known issues, any file it changed
  outside its touches, and any block, **every refused command among them, with
  its words** (#1534). **And every round-1 reviewer still
  running at the hand-back, DeepSeek included**, by name: the lane does not
  wait for one (`train-review`: the car never waits for DeepSeek), so the
  conductor reads and triages its review before it runs the queue. On #1253 a
  DeepSeek P1 landed after the lane had handed back, and the queue was stopped
  only in its cloud tests.

## 6. What the conductor keeps

- **A lane's refused command** (#1534). A lane that reports one, or the
  dispatcher's 🚫 comment on the train after a No (nothing is typed into the
  pane, #1561), is the conductor's to decide: re-route the car by a clearly different, legitimate
  route (and tell the lane, `SendMessage`), or block it, which stops the car and
  not the train. **Never the owner**, and never a machine-wide setting: one that
  would help is written on the car's issue with its undo, the owner's step between
  trains.
- **The release queue.** When a lane reports Ready, the conductor first
  reads any round-1 review the lane named as still running: one that has
  landed is triaged and the car report posted again, and a verified real P1
  or P2 in it is fixed before the release (#1253); one still out does not
  hold the release (`train-review`). Then it runs
  `node rational-trains/train/release-queue.mjs --pr <PR> --train <T> --target train/<Version>`
  from the lane's worktree. One car at a time under its train branch's lock (#2824):
  **the reviews** (#1732), then the touches check (§2), then it brings the
  train branch in, runs the cloud tests
  on that tree, pushes, **waits until GitHub shows the PR at the pushed
  commit** (#652, up to 2 minutes), checks the branch has not moved since its
  tests (again after that wait, #727), merges at exactly that commit, and runs
  `preview-verify`, which sets the car Done. **Then the conductor reads the
  run's result, and removes the worktree only after a recorded status 0**
  (#2198): the queue runs under the launcher,
  `node rational-trains/train/wait-for.mjs --launch <record> -- node rational-trains/train/release-queue.mjs …`,
  which owns the run, passes its output through, and on its close writes the
  record (its run id, pid, exit status and the tail of stdout and stderr) and
  exits with that status. In the background the conductor waits with
  `node rational-trains/train/wait-for.mjs --pid <p> --result <record> --run-id <id> --timeout 10m`
  (the launcher's first line names all three), whose exit is the recorded
  status and whose line quotes the run's last lines: 0 is a merged car (its
  `no announcement to send` line; a car prints no `Released` line), 1 a
  refusal (`release stopped at …`), 3 a hold, 75 the lock not free. **4 is an
  unknown result**: the pid ended with no record of this run, or with one
  incomplete or another run's, and the worktree stays. A bare `--pid` wait
  says only that the process ended: on train #1595 it read a refused run of
  #1594 as merged, and the worktree went. **It sends no announcement for a car** (#779): the queue prints
  none for a train branch, the train's status comment carries the merge, and
  each message sent for a car woke every idle session cold. Only the train's
  release into `main` is announced, to every live peer
  (Release Process, the first product's page `release-process.md`).
  A queue failure leaves the car at Ready and says why on the train issue.
- **The queue takes a car on its hand-over** (#2620), its first check into a
  train branch, before anything is merged or tested, a `--dry-run` too. It
  wants the lane's `car-result` file (§4 step 6) `ready` at the PR's head as
  the run starts:
  - **Which head counts.** The PR's head, or, where the queue published that
    head itself (Authority not given, or the product's CI), the commit it was
    built from: each commit since is a merge of the train's branch that is
    git's own, tree for tree, or the queue's release-files commit. So a clean
    merge of the train's branch counts, whoever made it. A commit of the
    lane's on top, or a merge with a conflict, whoever resolved it, needs a
    new hand-over. A failed run puts the branch back, so the same command
    passes again on the same hand-over.
  - **Where it is read.** The inbox first, so a file counts at once, then the
    journal where it is written, never its pulled copy, which may be behind.
    Only this car's counts in either. Where one cannot be read, what the other
    holds decides.
  - **Refused**, with the command that writes one: no hand-over in either
    store, one at an older head only (both commits named), or a `blocked` one
    (its reason named).
  - **Held, not refused**: a store that cannot be read while the other has no
    hand-over. The queue reads again every 10 s for a minute at most, since it
    holds its target's release lock, then stops at `start`; the next run
    takes the car again.
  - With `RT_QUALITY_OFF=1` no hand-over is written, so none is asked for, and
    the queue says so. A release into `main` is no lane's work and needs none.
- **The queue checks the reviews before anything is merged** (#1732). Into a
  train branch it reads the car's rounds where `car-report.mjs` keeps them on
  this machine (`rounds-<PR>.json` in the reviews cache) and the car's last
  round (`**Review rounds:**`, 2 by default), and holds the car at `start`,
  nothing merged or tested, a `--dry-run` too, unless the ladder lets it
  merge: the same rule that moves the car to Ready for Deployment
  (`reviewsLetMerge` in `rational-trains/cloud-reviewer/lib/ladder.mjs`, which
  `readyToDeploy` adds the tests to). A lane's hand-back of "Ready" is a
  claim; this is the check (#1253, #1469). The refusal names why, and what to
  do is the ladder's:
  - **no review is recorded for PR #N on this machine**: the car report was
    never posted from here; run `car-report.mjs --pr N --post` (after its
    reviews) and the queue again;
  - **no counted round**: no Sonnet review happened (Gemini alone takes no
    place); run Sonnet on the head (round 1);
  - **a finding waits for its verdict** (`R1S2`, …): verify it against the
    code, give `--verdict R1S2=real|false|…` on the car report, run the queue
    again;
  - **a verified real blocking finding** (`R1S1`, …): the lane fixes it and
    its fix is reviewed in the next round; in the last round, the P1 is fixed
    and pushed and no round follows, and the queue then goes on;
  - **a verdict was given by the car's own developer session**, **a verdict
    names no verifier**, or **the car's authors are not recorded** (#1574):
    the round's rows carry each verdict's verifier (`by`: host, session, agent,
    model) and the car's authors (`authors`), and a verdict counts only from an
    execution none of the authors could be, a known-issue line's (`R1SK1`) as
    a finding's, since its verdict decides what is filed, and a late review's
    (`R1GK1`, saved on its round as `lateKnown`) too (#1828); run `verify-findings.mjs --pr N
    --post` (after `execution-identity.mjs --author <car>`, where the authors
    are missing) and the queue again. Rounds saved before #1574 name no
    authors, and are checked as before.

  Into `main` the queue does not check: the train's release PR is reviewed as
  the whole train at the close-out (Codex), not as a car with rounds. Nor does
  it see a **late** round-1 review (Gemini, DeepSeek or Kimi landing after its
  round was saved): its rows are kept beside the rounds, not in them, exactly
  as for the report's Ready (`readyToDeploy`), so the conductor's read of the
  reviewers still running, above, stays the check for those.
- **The car reports stay valid.** The queue's merge of the train branch
  becomes the PR's last commit after its report. `car-report.mjs --train`
  still counts such a report: a head reached from the reported commit only
  through git's own merges of the base (no conflict resolved by hand, no edit
  inside the merge, no other branch) leaves the car's change as it was
  reviewed (#704). Anything else after the report still asks for it to be
  posted again.
- **The next start.** After each release, the conductor checks which cars have
  become startable and fills the free lane.
- **A car held for the owner's merge** (#1981): with the train's Authority
  unticked, the queue takes the car through every check, publishes the tested
  candidate as its PR's head, journals one step for the PR (the candidate and
  the target it was tested on) and exits 3, "held". **The lane is reused**:
  the queue released its lease, the heartbeat releases one left behind and
  never renews it, and the conductor starts the next startable car there. The
  held car keeps Ready for Deployment, so a car that depends on it, or shares
  its files, still waits for it to be Done. Once Authority is ticked, the
  conductor runs the queue again for each held car, in order: it merges the
  held candidate when neither the PR's head nor the target moved, else it
  rebuilds and tests it again first.
- **The heartbeat**, below: armed until the train reads `arrived`, with a beat
  right after every merge (#1569).
- **A refusal that states no reason** (#1569), below: retried, never a stop.
- **Its own identity** (#1463), below: the merge, the queue and the board are
  the conductor's, on its own credentials, whatever a car runs as.
- **The close-out**, as before: the mobile sweep, Codex over the train, the
  train report.

### A refusal that states no reason (#1569)

On train #1544, at close-out step 2b, auto mode's classifier refused
`node rational-trains/train/train-release.mjs --train 1544` once. The session
log recorded `reasonCode: classifier:auto-mode`, `toolDenialKind:
automode-blocked`, and no explanation. The conductor read the Authority's "a
blocked action is never worked around" as "stop", recorded the block and
stopped, with every car Done and the close-out past steps 0 to 2. The
**identical** command, from the same clean worktree on the same branch, passed
30 minutes later when the owner said "повтори". One refusal cost the train hours.
The owner, 2026-10-24: *"Это недопустимо. Надо пытаться несколько раз, по хартбиту.
Или чаще."* ("This is unacceptable. Retry several times, at every
heartbeat. Or more often.") So the rule, in `trains.md`, the start prompt and both templates'
Authority:

- **A classifier refusal that states no reason**, of a step the Authority
  grants (the release, the queue, a merge, a gate), is **not a block**. The
  conductor runs **the identical command** again at every heartbeat or
  sooner, and writes one line on the train issue per attempt (`🔁 retry 2 of
  <step>: refused again, no reason given`).
- **After 3 failed attempts**, one push to the owner:
  `echo "#<T>: <step> refused 3 times with no reason; retrying at every beat" | rational-trains/train/notify.sh`.
  The retries go on; so does the heartbeat, which never stops before
  `arrived` (§7).
- **A refusal that states a reason** stays a block, as the Authority says:
  auto mode's named categories ("Auto-Mode Bypass", "Interfere With
  Workloads") and a harness refusal saying what it guards (§4's). The car
  stops there and the train goes on.
- **A variant or a wrapper is never a retry.** Other flags, `bash -c`, a
  script around the command or a different route to the same effect is
  working around the block, whatever the refusal said.

A lane's refused command is unchanged (§4): the lane reports it, and the
conductor decides. Since #1570 (2026-10-24, outside the repo) the four steps
that are always the conductor's, `train-release.mjs`, `release-queue.mjs`,
`heartbeat.mjs` and `gate.sh`, have allow rules in the owner's
`~/.claude/settings.json` and do not meet the classifier at all; the rule
covers every other step.

**The dispatcher rings for the retry** (#1733). The rule above is the
conductor's to follow, and one that stopped anyway stayed stopped until a
person looked. So the dispatcher's tick reads the conductor's pane: when it has
been silent for `DISPATCH_PROMPT_MINUTES`, nobody attached, and its last call
is one auto mode's classifier refused with no reason, it rings the conductor's
doorbell with a retry ring that names the command and says **run the identical
command again (#1569)**. One comment on the train per ring, never a key, and at
the third ring for the same call in one run of the conductor one push to the owner
(`DISPATCH_REFUSAL_PUSH_AFTER`); the rings go on. A refusal that states a
reason rings nothing
([Train dispatcher](train-dispatcher.md#a-refusal-with-no-reason-rings-for-the-retry-1733)).

### A car's own identity (#1463)

> **Built:** the guard with a token a person writes into a file (#1463), and a token of the car's own for each command where the factory has a GitHub App, with the executor's driver behind the same guard (#2964).

A lane's worktree isolates its **files**, not its **credentials**. A car's
developer pushes and opens its pull request with the developer's `gh` and git,
which can push to `main`, delete branches, change settings and reach every
repository the developer can. Inside the first product that is tolerated. On another
repository (the pilot, #1429) it is not: there a car runs as **its own
identity**, a token scoped to **the one repository the train delivers**, with
no `administration` and no `secrets`.

**Where the token comes from**, the first that applies:

1. **`RT_CAR_TOKEN_FILE`**, a file with a fine-grained token a person wrote: a
   local-level key (`rational-trains.env`, never committed; registered by
   #1545, read as a product fact, so `RT_PRODUCT_FACTS=off` turns it off). It
   wants `contents: write` and `pull_requests: write` only.
2. **The factory's own account** (#2964): with
   [a GitHub App](code-host/github-app.md) the identity is on by itself. The
   account gives a token for the repository and a car's rights, and nothing
   else: `code`, `prs` and `issues` to write, `checks` and `runs` to read.
   `workflows` is added only where the car's next push may change a workflow
   file on its branch (one not on the host yet, or one a merge of the train
   branch brings) **and** its touches in the train's plan name one. Where the
   plan names none, or cannot be read, a line says so and the host may refuse
   the push, after a merge of another car's workflow too.
3. **Neither: off.** `car-identity.mjs run` hands its command the environment
   exactly as it was, and the conductor's start prompt carries no sentence of
   the identity.

**A token of the account's is asked for at each command**, from the cache the
account keeps, so it has more than five minutes left when the command starts.
git's helper asks again at each of git's asks, and one the host did not take is
given to nobody again. With no token the command does not run: nobody else's
login is taken in its place. A command that itself lasts longer than its token
keeps the `GH_TOKEN` it began with; git in it does not.

**On a host that cannot hold a token to less** (`narrowed: false`,
[the host's part](code-host/github-app.md#the-hosts-part)) a car runs with all
the account may do. `status`, `check` and every `run` say it, and the refusals
below are then what holds the car.

**The guard knows no host by name.** What signs in the host's command, git's name
for the user of a token, and what of the command is not a car's are the `car` part
of the host's adapter (`CarSide` in `lib/code-host/hosts.mjs`); GitHub's is
`lib/code-host/github/car.mjs`. The host `RT_CODE_HOST` names is carried on the
command line of git's helper and of the hook, so each answers for the one
repository on that host alone, and another known host's own command is refused.

**The split:**

| who | runs as | does |
|---|---|---|
| the conductor | its own (the developer's) `gh` and git | the release queue, every merge into the train branch and into `main`, board writes, the heartbeat, the train's comments |
| a car (identity on) | the car's token, through `rational-trains/train/car-identity.mjs run` | pushes its own branch, opens and comments on its pull request |
| the executor's driver (`lane-exec.mjs`), with an account of the factory's own | the car's token for its fetch and its push (#2964), its other calls the factory's | the steps of [the contract](executor-contract.md) |
| a car (identity off) | the developer's, as before | everything a lane did before #1463 |

**What `run` gives a command** (`node rational-trains/train/car-identity.mjs
run [--worktree <wt>] -- <command>`, from the car's worktree):

- an environment built from an **allowlist** (`KEPT`: `PATH`, `HOME`, the
  locale, the terminal), never a denylist: the developer's `GH_TOKEN`, the
  cloud and service keys, the SSH agent are not in it;
- `GH_TOKEN`, `GH_REPO` and an empty `GH_CONFIG_DIR` of its own, so `gh` reads
  no hosts file of the developer's; a `gh` command that names another
  repository (`-R`, `--repo`), merges (`gh pr merge`, `gh api … /merge`),
  deletes (`gh api -X DELETE`), writes a ref (`gh api … git/refs`) or reaches
  the repository's settings (`gh repo`, `secret`, `variable`, `workflow`,
  `release`, `ruleset` and the like) is refused before it runs. `gh api` is
  read as gh reads it (#1587, C9): every option takes its value first (`-H`,
  `--input`, `-q`, `-f` and the rest, bunched short ones included), and the
  endpoint is the first argument left over, so a header or an input file with
  a slash in it no longer stands in for the route. `gh api graphql` with a
  mutation (`updateRef`, `mergePullRequest` and every other) is refused, and so
  is a query the guard cannot read (`-F query=@file`, `--input`): a car needs
  no GraphQL write, since it pushes with git and opens and comments on its
  pull request with `gh pr`. The neutral command, `train/host.mjs`, is held to the same and to
  its own repository ([the one command](code-host/command.md), #2921);
- git's credential helpers **reset** (an empty `credential.helper` clears the
  list, url-scoped ones included) and the identity's own helper in their
  place: the token for `https://github.com/<the repository>` alone, and
  `quit` with a line saying why for anything else;
- **no URL with a password in it** (#1587, C8): git takes such a URL's own
  user and password and asks no helper, so a push to a `github.com` URL that
  carries a user and a token before the host authenticates as the URL's owner,
  not the car. Before any command starts, `run` reads the configuration git reads
  in the worktree under the identity's environment (`git config --list`, every
  level and include) and refuses a remote URL or push URL with a password, an
  `insteadOf` or `pushInsteadOf` rewrite to one, an `http.extraHeader` that
  sends an `Authorization`, and an argument with a password in it, naming each
  with the URL's whole user part shown as `<redacted>`, since a token is as
  often the user as the secret after it (the line reads `car identity:
  refused: remote.origin.pushurl carries a ...`, the URL after it redacted);
  `check` fails on the
  same. git itself is told `transfer.credentialsInUrl=die` for a URL nothing
  here read, and the pre-push hook refuses such a URL too. A URL with a user
  alone (`https://x-access-token@github.com/...`) is not refused: git still
  asks the helper for the password;
- SSH remotes rewritten to https, and SSH itself refused, so no key of the
  developer's is used; with an App an alias of `~/.ssh/config` is rewritten
  too, as [the factory's git](code-host/github-app.md#git-as-the-app) does it;
- `http.emptyAuth`, so git does not send the login a person keeps in
  `~/.netrc` before it asks the helper (#2964);
- a **pre-push hook** that refuses `main`, `master`, `train/*`, tags,
  deletions and any remote that is not the repository, and a **force-push of
  the car's own branch** (#1503: a remote commit that is not an ancestor of
  the pushed one, or one this clone has not fetched), by the rule the
  [checkout's push guard](#the-checkouts-push-guard-1503) holds, with no
  `rt.pushRewrite` for a car: a car merges, never rewrites. One line per
  reason (`car identity: push refused: …`), and then it runs the repository's
  own pre-push hook as before; a git command carrying `--no-verify`, `-c` or
  `--config-env` (a way round the hook or the helper) is refused before it
  runs.

GitHub itself is the last check: the token cannot reach another repository.
**The hook and `run`'s refusals are guards on this machine, not the
boundary**: a token with `contents: write` can still move `main` by a route
`run` does not see. On the repository itself that boundary is a branch rule
on `main` and `train/*` that the car's identity cannot bypass, which the pilot
(#1429) sets beside its token.
`car-identity.mjs check` lists every name such a command sees (never a value)
and fails on a known secret name (every key the settings registry marks
`secret`, and the usual cloud and service keys); `status` says on or off.
Neither ever prints the token, and the token file is used only at mode 600.

**What it is not.** A subagent shares its conductor's process
environment and user, so the identity covers the commands that go through
`run` and no other. With an App, a command a Claude developer does not wrap
runs as the factory's App, with all the App may do, and no longer as the
owner; without one it is the developer's, as are files under the home folder.
A tool that takes the factory's own git (`lib/code-host/own-git.mjs`) keeps the
car's where it is started through `run`; a lane whose whole process runs without the
developer's credentials needs a lane started as a process of its own, which is
for after the pilot. The car report's board move is the conductor's under the
identity (a car's token has no Projects scope).

**The proof.** This car proves the mechanism with tests and a fake token
(`car-identity-1463.test.mjs`, and `github-app-car-2964.test.mjs` with an App
and on a second host): off, the environment untouched; on, no secret
name, the token for the one repository only, a push to `main` or another
repository refused with its line. **The proof with a real token is the
pilot's first car (#1429)**, where the owner creates the fine-grained token for
`rational-delivery` (the owner's ruling on train #1552).
- **Its own end** (#779). The retrospective is the conductor's last act: after
  it the train reads `arrived` and the conductor stops. Right after posting it,
  the conductor kicks the dispatcher,
  `../rt-dispatcher/rational-trains/train/dispatch.sh --kick <T>` (#1013), so the
  train arrives and the next one starts within a minute rather than at the next
  20-minute tick
  ([Train dispatcher](train-dispatcher.md#the-conductor-kicks-the-next-tick-1013)).
  A conductor that dies before its retrospective leaves a train released and
  never arrived, which the signal says once, by push
  ([Train dispatcher](train-dispatcher.md#a-train-released-never-arrived-1013)). A conductor the
  dispatcher started (tmux `train-<T>`) is then closed by the dispatcher's next
  tick, once it has written nothing for 15 minutes; one still writing is never
  closed. A finished train is picked up again in a **fresh** session on its
  issue, not in the old one
  ([Train dispatcher](train-dispatcher.md#a-conductor-ends-with-its-train-779)).

### The checkout's push guard (#1503)

The car identity's hook runs only inside `car-identity.mjs run`, which is off
unless `RT_CAR_TOKEN_FILE` is set or the factory has an account of its own. Every other push on this machine (a lane
with the identity off, a polish session, the conductor, the owner) goes
through the **checkout's** pre-push hook, which
`node rational-trains/train/push-guard.mjs --install` writes once into the
checkout's common hooks folder (`git rev-parse --git-common-dir`, then
`hooks/`), so every worktree of it, every lane's included, is covered
(Discussion #1449 §3.7).

- **It refuses** a **force-push** (the remote commit is not an ancestor of
  the pushed one: `<branch>: a force-push would replace commits on the
  remote; merge, never rewrite pushed history`), a push over a remote commit
  **this clone has not fetched** (only a force could land it:
  `<branch> has commits this clone has not fetched (fetch first): git fetch,
  then merge them`, git's own words, which `todo-list.mjs` reads as a raced
  push and retries), and a push or a deletion of **`main` or `master` of the
  checkout's own repository** (the push URL is `origin`'s, by its GitHub
  owner and name or its path): `main: main changes through a pull request (a
  person who means it: git push --no-verify)`.
- **It lets through** a new branch, a fast-forward, a tag, a deletion of any
  other branch, `train/*` created and fast-forwarded (the queue's), and a
  push to another repository's URL, whose `main` or `master` is not ours (the
  to-do list's branch may be a wiki's `master`).
- **The one opt-in** is `git -c rt.pushRewrite=<branch> push
  --force-with-lease`: a force-push of that branch alone, never `main` or
  `master`, said on one line (`push guard: <branch> rewritten, as
  rt.pushRewrite asked`). The polish skill rewrites its own draft branch so.
  A person who means to push `main` by hand runs `git push --no-verify`; no
  setting makes the refusal quiet.
- **The hook** is `#!/bin/sh` (POSIX, macOS's too, held by
  `macos-portability.test.mjs`). It runs the pushing worktree's own
  `push-guard.mjs` (its top level, then the system's prefix), else the
  installing checkout's, recorded at install, so a worktree cut before this
  release is still guarded; with neither it lets the push through, saying the
  guard is missing.
- **`--install` writes over nothing**: a `pre-push` that is not its own (no
  marker line) is kept beside it as `pre-push.kept` and runs after the
  guard's refusals pass, with the same input; the hook finds it beside
  itself at run time, so a checkout moved to another folder keeps it (#2163);
  where `pre-push.kept` is taken,
  it installs nothing and prints the line to add. **A hook is renamed only
  where it still does its work as `pre-push.kept`** (#1870, #1622 L1): a hook
  git runs that reads the name it runs under (`$0`, `BASH_SOURCE`,
  `__filename`, …: a hook manager that dispatches by it, husky v4, yorkie),
  runs another file in its own shell (`. <file>`), or is no script it can
  read stays untouched, and the step prints the line to add at its top, which
  keeps the manager's own `pre-push` running by its name. Where
  `core.hooksPath` is set (a product's husky, `.githooks`), it writes nothing
  there and prints the one line to add at the top of that folder's
  `pre-push`. A second `--install` is a no-op; `--dry-run` writes nothing;
  `--root <dir>` names the checkout, else the working folder.
- **`--status`** prints `push guard: installed in <folder>` (exit 0) or
  `push guard: not installed: <why>` (exit 1); a hook an older install wrote,
  whose absolute `kept=` line names a place the checkout has left, is exit 1
  with the `--install` command that rewrites it, which the update to 0.8.4
  runs once (#2163).
- **`--uninstall`** (#1870, its undo) removes its own hook and puts
  `pre-push.kept` back as `pre-push`; a hook of yours that calls it by the
  added line is named for you to edit (no push passes that line once the
  guard is gone), never edited. It acts only at a checkout's top level, and
  `train/uninstall.mjs` runs it on the deployment's primary checkout.

It is **a guard on this machine, not the boundary**: `--no-verify` skips it,
and a machine without it pushes unguarded. The boundary is a branch rule on
`main` on GitHub. **The setup installs it** (#1870): the wizard's
`machine-install` step runs the checkout's own `push-guard.mjs --install
--root <the primary checkout>` with the schedule (`--dry-run` in a dry run)
and reads `--status` back, and 0.7.46's update migration (`push-guard`)
installs it in every deployment set up before
([Updating](updating.md#what-an-update-migrates)). Once it is installed, the
wizard puts a later change of its own files on a branch,
`rational-trains/facts-<8 hex>`, with its pull request, never a push to
`main` ([Setup wizard](setup-wizard.md#the-machine-install)). No car
runs `--install` in a real checkout, and its tests
(`ci/test/push-guard.test.mjs`, `ci/test/setup-push-guard-1870.test.mjs`)
push only to throwaway bare repositories.

## 7. Heartbeat and watchdog

**The heartbeat** is the conductor saying it is alive and where the train is.
At least every 15 to 20 minutes, from the session's own wakeup (a `Monitor`
timer, below), and after each start and release:

```
node rational-trains/train/heartbeat.mjs --train <T> [--lane 1=<car> ...] [--train-lanes <Lanes>] [--order <car>,<car>,...] --post
```

**The run order** (`--order`, #984): when the conductor runs the cars in an
order other than the table's, it says so once, at the first beat, and the file
keeps it for the beats after. The status comment numbers its table by it and
names the right `Next:` car; without it, the board's order.

It reads each car's Status from the board and keeps which lane holds which
car (`~/.rational-trains/lanes-<T>.json`; a lane whose car is Done is free again). It
renews every **lane lease** the train holds and releases a Done car's, or one
whose merge waits for the owner (#1981, its open journal step; a lane taken
for the car after it was held is renewed as any other) (#946,
one `== lease:` line each; [the lane lease](train-dispatcher.md#the-lane-lease-946)):
this is what makes a lease the conductor's liveness, so a beat missed for an
hour lets the lane be taken over. It
refreshes the train's live status comment, writes `~/.rational-trains/heartbeat-<T>.json`,
and prints one line, `N of M done; in progress: #613 (lane 1), #606 (lane 2) ready`.
A failed step warns and never fails the session. Since #893 the file also keeps
a reading of the host's clocks, and a beat that follows a sleep of the host says
so on that line ([When the host sleeps](#when-the-host-sleeps-893)).

**The beat reports the load** (#964), after the board's line:
`load 9.5 10.2 11.0 / 8 cores; 3 lanes × 2 test workers; above the core count
for 62 min of this train`. The lanes are the train's Lanes number, given once
with `--train-lanes` and kept in the file for the beats that do not pass it,
else the lanes the beat holds; the workers are that number's budget (§3), the
one in the lanes' briefs. A beat whose 15-minute load is above the core count
adds the time since the beat before (at most 30 minutes, none across a sleep
and none across a restart, #1004: the host's boot id changed, so the time
between was not the machine running) to `overCoresMs`, so a train that sat above the core count for an hour says so
on its line afterwards instead of being felt at the keyboard. **The beat only
reports it:** it kills nothing, stops no lane and changes no budget. Killing
browsers is the gate's rule, and holding a start is the gate's ceiling (§3).

**The beat reads the shared git store** (#2335; `train/git-store.mjs`): on
train #1595 WSL restarted during a lane's commit, five loose objects were left
empty, `git fetch` failed in every worktree, and nothing said which branch was
broken. Now a beat that finds empty objects prints, after the lease lines, one
line per branch or detached head they break, and keeps them in its file
(`gitStore`):
`!! git store: 5 empty object(s) (<first paths>); branch <name> broken: <why>`.
With none broken the one line ends `no branch broken`, and a store that cannot
be read is `!! git store: not read (<why>)`; neither fails the beat. **It only
reads:** the conductor moves the empty files aside, points the branch back at
its last sound commit (its reflog) and fetches, as the doctor's row
[`git.objects`](doctor.md#the-checks) says. A healthy store costs one `find`.

The wakeup's prompt acts on that line: re-read the train issue, and if the
session is idle, continue the next step (release what is Ready, start what is
startable, run the gate again after a WAIT). This is also what carries a train
over a gate pause.

**Check that the wakeup fires.** On train #504 it never did (§8): the
conductor's `CronCreate` job was never delivered in ten hours, and every beat
was one the conductor ran with a car's own step, so the gaps followed the
cars, up to 143 minutes. With the watchdog installed, such a gap while a car
is In Progress notifies the owner about a conductor that is alive. So, after
creating the wakeup, see that the next beat comes **from it** (a run of the
heartbeat alone, within 20 minutes), not only from a start or a release. A
session whose scheduled prompts do not arrive needs another wakeup: a
background command that ends after 15 minutes (the Bash tool's
`run_in_background` brings the session back when it exits), started again
from each beat.

**The wakeup is a `Monitor` timer, not `CronCreate`** (#707's retrospective,
#876). `CronCreate` never fired in a conductor session: not on #504, and not
on #707, where it was replaced by a `Monitor` timer every 14 minutes, which
did. The `Monitor` tool runs a command and brings the session back with each
line it prints, so the timer is a loop that prints one line every 14 minutes:

```
Monitor  command: while true; do sleep 840; echo "heartbeat due for train <T>"; done
         description: heartbeat due, train <T>
         timeout_ms: 1800000
```

Each line is the wakeup: run the heartbeat, then act on its line as below. A
monitor ends after at most 30 minutes, with a notice of its own; that notice
is the cue to arm it again, so the conductor re-arms it at the expiry and
after a resume. **It stays armed until the train reads `arrived`**, for every
car, the close-out's fix cars included, not only for the planned ones: on train
#1251 the conductor let it lapse when the planned cars were done, and close-out
fix car #1340 ran 31 minutes without a beat until the watchdog paged the owner.
**And a beat follows every merge at once** (#1569), the last car's included:
on train #1544 the conductor stopped its timer and skipped the beat after the
last car merged, so the heartbeat file still held #1561 In Progress and the
watchdog paged about a car that had already merged. A beat is cheap; a page
about nothing teaches the owner to ignore the next one. It is
the ordinary wakeup only: like any wake, one that falls inside the 5-hour
limit is spent, which is what the reset sleep below is for.

**A wake that fires inside the 5-hour limit is spent** (#799, train #777,
2026-10-11). The conductor's 10-minute background timer ended at 08:49 UTC
while the session was limited: the harness delivered its notice, the reply was
the synthetic "You've hit your session limit" (HTTP 429), and the notice was
consumed. No later wake was armed, so the session stood at its prompt after the
reset at 13:00 until a person typed at 13:47. The two lanes, which are
subagents, were cut by the same limit and woke only because the conductor
sent them a message after it was woken. So a short timer cannot carry a
conductor over a limit; **the wake must be armed to end after the reset.**

The conductor's rule: when the gate reads the 5-hour window under 30% left
(not only under the reserve), or a lane reports the session limit, start **one**
background command that sleeps until the window's `resets_at` (the gate prints
it) plus 2 minutes, then runs the heartbeat and the gate:

```
sleep $(node -e "console.log(Math.max(0, Math.ceil((Date.parse(process.argv[1]) - Date.now()) / 1000) + 120))" '<resets_at>'); node rational-trains/train/heartbeat.mjs --train <T> --post; rational-trains/train/gate.sh --check
```

Keep the 10-minute timer beside it for the ordinary gate waits; the reset sleep
is the one that survives a limit. If the session is still limited when it ends
(the reset moved), arm it again from the new `resets_at`. The dispatcher backs
this up from outside (see "A stalled conductor is nudged" in
[Train dispatcher](train-dispatcher.md)).

**The watchdog** notices when the conductor has stopped: a crash, a limit cut,
or a disconnected Remote Control session. `rational-trains/train/watchdog.sh`, run every
10 minutes by a systemd **user** timer, reads each heartbeat file. When the
last beat is **older than 30 minutes while a car is In Progress or Ready**, it
notifies the owner **once per silence**: a comment on the train issue, and
`WATCHDOG_NOTIFY_CMD`, a command that gets the message on stdin: since #984,
`rational-trains/train/notify.sh`, a push to his phone ([The push channel](#the-push-channel-984)).
The comment alone reaches nobody away from the keyboard: it is posted by the
account the tools run as, and GitHub does not notify an account of its own
comments. The next heartbeat resets it. A notice that no channel took
(GitHub down, and no second channel) is not counted as sent, and the next run
tries again: a dead conductor never writes the heartbeat that would reset it.
**It never restarts anything.**
Only Remote Control restarts on its own (`claude-rc`), and a conductor
restarted blind could release a car twice.

It reads the file and not the status comment, because the file costs no
GitHub call every 10 minutes. On the night GitHub's secondary limits blocked
GraphQL for half an hour, the comment could not have been read either.

When the host slept through part of that silence, the notice says so, with how
long the machine really ran ([When the host sleeps](#when-the-host-sleeps-893)).

**A conductor at a question** is the dispatcher's to notice, not this timer's
(#832). On 2026-10-12 #827's conductor stood at Claude Code's own "Teach auto
mode about your environment?" until a person answered it: alive, its heartbeat
silent, its pane unchanged. The dispatcher's tick already reads the running
conductor's pane (#799), so it is the one that says, once, that the pane has
shown a question for 5 minutes, naming the line; nothing ever answers it
([Train dispatcher](train-dispatcher.md#a-conductor-at-a-question-is-said-once-832)).
That dialog's lasting answer, **Don't show again**, is the owner's one machine-wide
setting, made once by hand.

**How a conductor waits** (#839). From 18:52 to about 19:25 UTC on 2026-10-12
#836's conductor sat idle on
`until ! pgrep -f "rational-trains/ci/cloud-sweep.sh|rational-trains/ci/cloud-e2e.sh|codex-train.mjs" >/dev/null; do sleep 20; done`:
everything it waited for had finished, but `pgrep -f` matches every full
command line, the loop's own `bash -c` included, so it found itself and never
ended. `pkill -f <name>` from such a shell kills that shell the same way. So:

- **Every wait ends: by its event, by its timeout, or by the ceiling** (#1587).
  A wait is never written by hand (an `until` or `while … sleep` loop), since
  the next endless shape would be a new one: a file that never appears, a
  check that never reports. It is one command,
  `node rational-trains/train/wait-for.mjs`, on one thing: `--pid <n>` (the
  process ends; a zombie counts as ended), `--file <path>` (it exists, or with
  `--grows` grows past its size at the start, a file absent then past zero
  bytes, #1823), `--line <text> --in <log>` (the text is in the log, read
  as it grows, a line printed before the wait included) or
  `--pr <n> --check <name>` (the check ends, read on the PR's head through
  `lib/code-host/github/ci.mjs`'s host with each run's identity, #1823: the newest run of each
  workflow and its latest attempt stand, so a passing re-run stands for the failed run before
  it, a re-run still running or queued is no end, same-named jobs of one
  attempt (matrix entries) each count, NEUTRAL and SKIPPED pass, and a commit status never
  stands for a check run of the same name, #1616). `--timeout` is required (`90s`, `10m`, `1h`) and
  `RT_WAIT_CEILING_MIN` (20 by default) caps it. It prints one line, what it
  waited for and for how long, never a command, and exits **0** on the event,
  **2** on a check that ended failing, **3** when there is nothing to wait on
  (a pid not running, a PR it cannot read), **124** at its timeout or the
  ceiling, **64** on its usage. A run started by its launcher
  (`--launch <record> -- <command>`) is waited on with
  `--pid <p> --result <record> --run-id <id>`, which exits with the run's
  recorded status, quoting its last lines, or **4** when no whole record of
  that run is there a few polls after the pid ended (#2198, §6). Its deadline is a timer of its own process,
  never a heartbeat.
- **A lane's step has a ceiling, stopped by code** (#1588). A command a lane
  starts in the background (the suite, a review) runs as
  `node rational-trains/train/lane-run.mjs --car <n> [--timeout <d>] [--in <dir>] -- <command>`
  (`--in`, #2110: the command's working folder, the car's worktree for a
  step that must run there, so no `cd … &&` chains it):
  `lib/supervise.mjs` starts it in a process group of its own, registers the
  group for `car:<n>` in `~/.rational-trains/lane-groups/` with its start and
  deadline, and arms the deadline, `RT_STEP_CEILING_MIN` (55 by default) or a
  shorter `--timeout`, as lane-run's own timer: TERM to the whole group and to
  every group its processes started (a `lib/timeout.mjs` inside it, read from
  the process tree as the deadline fires), KILL 5 seconds later, exit 124,
  with no conductor and no heartbeat (G2). A registration that cannot be
  written kills the command it started, so no step runs unregistered. A
  lane-run stopped by a signal (TERM, INT, HUP), a `--lane` one included,
  ends the group and every group its processes started, those its deadline
  read included, as `lane-stop.mjs` does: TERM, then KILL 5 seconds later (a
  second signal KILLs at once), and only then exits by that signal, the
  group's record removed (#1616, #1605). A SIGKILL of lane-run itself is the
  one stop it cannot catch: its step runs on with its record kept, until
  `lane-stop.mjs` ends it. At the
  ceiling it writes one journal row (`notifications`, source `lane-stop`) and
  pushes one `⛔ BLOCK`; what is left of the group when its command ends is
  stopped too, so nothing of a step outlives it. Foreground commands already
  end by the Bash tool's own limit. The lane watch reads the registry at every
  beat, prints each running step (`a step under lane-run.mjs (pid …) for 12 min
  of its 55 min ceiling`) and flags a **step past its ceiling** (a minute past
  its deadline: its supervisor is gone), which a second beat pushes as
  `⛔ BLOCK`.
- **A lane's load is held to its budget** (#2340). A lane asked for a load with
  no bound held five cores of eight for 8 minutes, and nothing flagged it
  (#1727). The lane watch reads each process's CPU time (`/proc/<pid>/stat` on
  Linux, `ps`'s `time` on macOS) and flags a **load past the lane's budget**: a
  car whose processes at least 5 minutes old average, each over its own life
  and all together, over one core more than the lane's share (`laneWorkers` for
  the lanes held). The flag names the heaviest process's pid and age and the
  car's average, never a command, and is pushed when a second beat still sees
  the car's load, once while it lasts. Its route is the `lane-stop.mjs` command
  for the registered group that process is in, or, in none, a word to the lane
  to stop it. A process with no CPU time to read counts for nothing.
- **The conductor's one way to stop a lane's command** is
  `node train/lane-stop.mjs --car <n> --pid <p> [--reason ceiling|wait|stuck] [--train <T>]`,
  run from its checkout, allowed by this repository's `.claude/settings.json`
  (`Bash(node train/lane-stop.mjs:*)`, so auto mode does not refuse it; never a
  general `kill`, and never `lane-run.mjs`, whose allow would allow any command
  it wraps). A pid inside a group stands for the nearest registered group above
  it, a group its processes started included (#2340). Then it goes through
  `stopOwned` (#1587, G1): the leader's group was
  registered for that car when its command started, it is the same process (its
  start time), leads its own group, and the group holds neither the caller nor
  a parent of it; a matching folder is never enough. Anything else is refused,
  exit 3, nothing signalled. A stop sends TERM, KILL after 5 seconds, to the
  group and the groups its processes started, then
  writes one journal row and one `⛔ BLOCK` push naming the car, pid, age and
  reason, never the command.
- **Wait on one thing** with `node rational-trains/train/wait-for.mjs`:
  a **PID** (`--pid <n>`), a **file** (`--file <path>`), **the line a script
  prints** (`--line <text> --in <log>`), or a **PR check**
  (`--pr <n> --check <name>`), always with `--timeout <duration>`
  (for example, `--timeout 10m`). Never hand-write a wait loop. The Bash tool's
  `run_in_background` already brings the session back when the command exits:
  that is the simplest wait of all.
- **Never `pgrep -f` or `pkill -f` with a pattern that is in the same command.**
  If a pattern is the only way, a character class does not match its own
  command line: `pgrep -f '[c]i/cloud-sweep.sh'` finds the sweep and not the
  loop.
- **To wait for the gate**, read its line `GATE: GO`, never the exit status of
  a pipe (`gate.sh --check | tail -1` exits 0 at a WAIT), and after a WAIT on
  an unreadable window wait at least 5 minutes. The gate shares one reading of
  the usage windows across every caller and retries a rate limit (#839,
  [Train dispatcher](train-dispatcher.md#one-reading-shared-and-how-to-poll-it-839)).
- **The dispatcher notices a conductor idle on a loop** (pane silent for 20
  minutes, a shell under it looping on a sleep), says it once on the train
  issue naming the loop's pid (never its command, which may carry credentials,
  #882), and never kills it; the #799 nudge then
  wakes the conductor once the gate says GO
  ([Train dispatcher](train-dispatcher.md#a-conductor-idle-on-a-wait-loop-is-said-once-839)).
  A self-matching wait is not left to that silence (below).
- **The conductor watches its lanes at every beat** (#1585). On train #1485
  #1572's lane sat half an hour on two
  `until ! pgrep -f "claude-pr.mjs --pr 1580 --effort" …` loops: a lane's
  loop runs under the conductor's process while the pane is not silent, so
  nobody was told. `rational-trains/train/lane-watch.mjs` reads every process
  under the nearest Claude Code process above it (`/proc` on Linux, `ps` and
  `lsof` on macOS), gives each the car its folder or a path in its arguments
  names (a sandbox learns its car from one, kept in
  `~/.rational-trains/lane-watch-<T>.json`), and flags a **self-matching
  wait** at once (`lib/self-matching.mjs`, the one matcher: any alternative of
  the pattern that matches the shell's own command line, a character class
  included; `-A`/`--ignore-ancestors` passes), a **wait on nothing** (a loop
  over 10 minutes with only a `sleep` under it, whose pid is gone, whose
  pattern finds nothing, whose file and PR have not moved), and a **silent
  lane** (30 minutes with no commit, edit, push, PR comment, test run or
  `node_modules/.lane/` log, while no test, review or build of the car runs;
  an unread source leaves it unjudged). The heartbeat keeps the flags in its
  file, prints one line each, the status comment shows them, and a wait
  flagged at two beats in a row is pushed once as `⛔ BLOCK`. Only the pid,
  lane, car, age, kind and route leave the reader, never the command (#882).
  The watch kills nothing; the lane stops its own task. A silent lane's
  route is a question: `SendMessage` to an Agent lane, and for a driver
  lane (a `lane-exec.mjs` process whose arguments name the car) its turn
  files and logs in `node_modules/.lane/`, since no message reaches a
  script (#1825).
- **A wait on something outside the train that outlives its timeout is a
  block** (#2106). On the site's train a release PR waited 72 minutes for a
  review nobody had started: each `wait-for.mjs` ended at its timeout, the
  next began from zero, and the watch, which reads processes, had nothing to
  flag. So `wait-for.mjs --train <T>` keeps a ledger, `waits.json` in the
  deployment's state folder, one entry per train and whole target (its kind,
  real absolute paths, the full line, `--grows`, and the PR's repository, read
  from the checkout's `origin` where `--repo` is not given, never over the
  network): a timeout opens the entry or adds one to its `timeouts`, keeping
  its `id` and `since`; the event, a failed check, nothing to wait on or the
  conductor's `--answered` (no wait runs) removes it and notes when, and a
  later wait starts a new episode with a new `id`. A timeout of a run begun
  before that close belongs to the closed episode and is dropped. Each change
  is one read and write under a lock (`lib/lock.mjs`), so concurrent waits
  lose no update; a ledger
  that cannot be written is one stderr line and the wait's own exit stands,
  and a wait without `--train` records nothing. The lane watch reads the
  ledger at every beat and flags an **outside wait past its timeout**, an
  entry of its train with a timeout whose `since` is older than
  `RT_WAIT_CEILING_MIN`, naming what is waited on and since when, its route
  "the conductor names who should act and asks them, or blocks the car", and
  how an answered one is closed (`--answered`).
  Since the wait has already outlived its own timeout, `pushUnanswered`
  pushes it as `⛔ BLOCK` at the first beat that sees it, once per episode
  (its `id`); the other kinds keep the two-beat rule. A wait said only in
  words is not seen by the ledger: the instruction covers it
  ([Trains](/instructions/trains.md)).
- **Three guards keep a session from waiting on itself** (#1586), each by the
  same matcher (`selfMatchingWait`), each passing `-A`/`--ignore-ancestors`
  and whatever it cannot parse:
  - **before it runs:** `hooks/self-wait-guard.mjs`, a `PreToolUse` hook on
    Bash in this repository's `.claude/settings.json`, so in every conductor's
    and lane's session here, refuses such a command (exit 2) with one line
    naming the route: a PID, the line a script prints, the foreground, or a
    pattern no part of the command matches. It never repeats the command. A
    product's copy and the installer are a later step;
  - **in the brief:** every lane brief carries the rule in its list of how to
    run commands (`prompts/lane/brief.txt`, §5), with the route
    `wait-for.mjs` (#1587), and `brief-check.mjs` exits 3
    on a brief whose line, code span or fenced block runs such a wait, naming
    the line, never the command;
  - **while it runs:** the dispatcher's self-wait watch, every minute and on
    no pane's silence, says a self-matching loop anywhere under the
    conductor's panes, a lane's included, once on the train issue and pushes
    it once as `⛔ BLOCK`, its pid and age alone
    ([Train dispatcher](train-dispatcher.md#a-wait-that-finds-itself-is-said-and-pushed-at-once-every-minute-1586)).

At close-out, the beat after the last merge shows every car Done, so the
watchdog has nothing to say, and the timer stays armed through the close-out
until the train reads `arrived` (#1569). A car left In Progress by a block is
reported once. Remove the train's files once it reads `arrived`: `rm ~/.rational-trains/heartbeat-<T>.json ~/.rational-trains/lanes-<T>.json`.

### A car's settings live on the car, a train's models on the train (#989)

A developer effort per car came first (#839; the owner, 2026-10-12: "the level can
be changed for each task; when planning, state the level you recommend"), as
a `developer effort` column of the train's plan table, read by the conductor's
eyes. Three things went wrong with it: it did not travel with the car (the
nine cars moved from #702 to #970 had theirs re-typed by hand), a typo fell
back to the default in silence, and the retrospective read the level back from
session logs. The owner, 2026-10-14: "может ли у меня быть переключатель или
настройка в issue вагона?"

**Decisions live in issues, configuration lives in files.** A setting decided
for one car or one train is a head line on its own issue; the machine's
standing configuration is `~/.config/rt-train/dispatch.env` over `ROLES`,
the system's defaults, both read through the settings loader since #1441
(`node rational-trains/lib/settings.mjs --show` prints each value with its
level).

A car issue may carry, each on a line of its own with the value alone on it
(a reason goes on the lines below it):

| line | takes | without it | used by |
|---|---|---|---|
| `**Developer effort:**` | `low`, `medium`, `high`, `xhigh`, `max` | the dispatcher's default (`DISPATCH_DEVELOPER_EFFORT`, `ROLES.developerEffort`) | the conductor's Agent call for the car |
| `**Review effort:**` | the same | `high` | Sonnet's review (`claude-pr.mjs --effort`) |
| `**Reviewers:**` | `sonnet`, `codex`, `gemini`, `deepseek`, `deepseek_agentic`, `gemini_toolless`, comma-separated, each once, `sonnet` always (its review gates the merge) | `sonnet, gemini, deepseek` | the lane's round 1 (`gemini_toolless`: `gemini-direct.mjs --pr N`, #1023) |
| `**Runs alone:**` | `yes` or `no` | `no` | the gate: no other car is developed beside it |
| `**Review rounds:**` | `2` or `3`, with the reason for a third under it | `2` | the ladder (#1776): `car-report.mjs`, `known-issue.mjs` and the review tools' start, through `lastRoundOf` |
| `**Feature flag:**` | the name of the feature flag the car ships (`launch-valuables`): a lowercase letter or digit, then lowercase letters, digits and `-`, 64 at most | none: the car ships no flag | the journal (#1843): `cars.set_feature_flag`, shown by `v_cars`; the gate prints it |

and a train issue:

| line | takes | without it | used by |
|---|---|---|---|
| `**Developer model:**` | a model name (`claude-opus-5-6`) | `DISPATCH_SUBAGENT_MODEL`, `ROLES.subagentModel` | the dispatcher's start: `CLAUDE_CODE_SUBAGENT_MODEL` |
| `**Conductor model:**` | a model name | `DISPATCH_CONDUCTOR_MODEL`, `ROLES.conductorModel` | the dispatcher's start: `--model` |

**A car that ships a new feature names its flag** (#1843): grooming writes
`**Feature flag:**` on it, in the factory's standard flow (a new feature ships
under its own flag, created on, the product's kill switch); bug fixes, process
work and invisible improvements carry none. The system only records the name,
through this reader and into the journal like every other line: it never reads
a product's flag registry. The market evaluation (#1841, #1844) is offered for
a train that ships one.

**The model is still never chosen per car, only per train.** The dispatcher
forces one model on every subagent of a conductor, and nothing tells one
subagent from another ([Train dispatcher](train-dispatcher.md#the-roles-a-conductor-starts-with-832)).

**The precedence, written down.** The issue's line wins. Without one, the
configuration: the session's own `DISPATCH_*` variables (the environment
level), else `dispatch.env` (the local level, which the dispatcher's tick and
a session started by hand both read through the settings loader, #1441), else
`ROLES` (the system level). The gate's settings step prints the level beside
each default it uses, `developer effort high (local)`, as it prints
`(#N's line)` for an issue's; a `DISPATCH_*` value the allowlist refuses, in
the file or the environment, is a `GATE: STOP` naming where it was set, never
the default in its place. **The plan table's `developer effort`
column is generated** from the car issues, never typed: `node
rational-trains/train/settings.mjs --train <T> --table --post`, which the conductor runs
when it plans and the gate runs again at every car's start, writes `xhigh
(issue)` or `high (default)` into each car's cell and says every place the
table disagreed with an issue: the issue wins. A level typed into the table for
a car whose issue has no line is not lost: it moves to that issue's line, with
the reason typed beside it on the line below (the trains planned before #989,
#970 among them, typed theirs). The gate does this **before** it reads the car,
so the first car of such a train starts at its planned level. A table quoted in
fenced code or a comment is no plan: it is never rewritten, and its rows'
issues are never written to.

**One allowlist, and a refusal stops the start.** These values reach a
command line, and an issue body is editable by anyone with access to the
repository. So each passes the list that was `dispatch.mjs`'s (#832) and lives
in `rational-trains/train/settings.mjs` now, where `dispatch.mjs` and `claude-pr.mjs`
take it from: an effort the CLI takes, a model name with no space and nothing a
flag could be read from, a reviewer the reports know, yes or no. A line is read
**whole, as written** (`saidLine`, the stricter sibling of `headWord`): read by
its first word lowercased, `High` would pass as `high` and `sonnet;rm -rf ~` as
`sonnet`, in silence. A line in fenced or indented code, or in an HTML comment,
sets nothing: an issue that quotes an example (#989's own does) sets no value.
A refused value is **`GATE: STOP`**, exit 3, at the car's start, and at the
dispatcher's start for a train's line (said once there): the issue, the line
and what it takes, never a default in its place.

```
settings: REFUSED #991's **Developer effort:** line says `High`, which is not allowed: it takes one of low, medium, high, xhigh, max, as the CLI writes it. Fix the line on #991; nothing starts on a default in its place (#989)
GATE: STOP (settings: a line on #991 or #988 is not allowed, as said above; the car never starts on a default in its place: fix the line, then run the gate again)
```

**A train's `**Kind:**` line is of the same family** (#1069): the word decides
whether an Ambulance may pass a red standard train (the signal's guard A2) and
whether a cart takes the fourth version digit, so it is held to its allowlist
too, `standard`, `cart` or `ambulance` alone, or no line. It is refused where
the train is formed (`signal.mjs --set-state <N> draft|ready`), not at a tick
nor at a car's start: a running train is never stopped over its Kind word.
`docs/designs/train-dispatcher.md` §1 has the rule.

**What the gate prints, and what the conductor does with it.** On its way to
GO, three lines:

```
settings: car #989: developer effort xhigh (#989's line), review effort high (default), reviewers sonnet, gemini, deepseek (default), runs alone no (default), review rounds 2 (default), feature flag none (default)
settings: train #988: developer model claude-opus-5-5 (default), conductor model claude-opus-5-5 (default)
settings: the Agent call for #989 passes effort: "xhigh"; its lane reviews with claude-pr.mjs --effort high and starts sonnet, gemini, deepseek in round 1, 2 rounds at most
```

The conductor passes that effort on the car's Agent call and pastes the lines
into the lane's brief (§5). Two more checks are the gate's own. A train's
`**Developer model:**` that this conductor's subagents do not run on
(`CLAUDE_CODE_SUBAGENT_MODEL` in its own environment: a conductor started by
hand, or a wrapper that sets the variable itself) is a STOP, since its cars
would run on another model with nothing to say so. **A car that runs alone**
WAITs while `--lanes-running` is above 0, and no car starts while a car In
Progress runs alone; with no lane running, a car left In Progress by a block
holds nothing.

**What ran is recorded, not what was asked for.** Each car's row in
the journal's `cars` (and `v_cars`) carries `developer_effort` and
`developer_model`, read **from the developer's own transcript**
(`perTurnEffort` and the model on each turn line of its
`subagents/agent-<id>.jsonl`, #1046; never `CLAUDE_EFFORT`, which every
session's tools get, the conductor's too), and the `set_*` columns, what its
settings said, with `set_by_issue` naming those a line set. The retrospective
reads them there; a `developer_effort` other than `set_developer_effort` is
#827's failure, caught in the data. Each review's own effort and model are its
row in `review_runs`, as before
([Quality metrics](quality-metrics.md#cars-and-their-reviews-live-since-488)).

**A Codex developer has no such transcript** (#2600), so both columns are NULL
and its effort and model are read from its turns in `turn_usage`, joined by
car and train, never by PR: its first turn runs before it has one. The one
value its turns agree on is taken, else none. Each reading says where it is
from: `transcript`, `driver` (the effort the driver gave `codex exec`; Codex
reports none of its own, so it is never called confirmed), or `set`, what the
car's settings said alone, shown faint. `car_facts` keeps every turn, so
retries at different levels stay visible, and `v_railgun` has the same rule in
both journals (`effort_from`: `transcript`, `driver` or NULL). Before any turn
a car shows its own set effort (`effort_set` in the snapshot). The
`roles_asked` row a start writes names the developers' own model, then their
executor and the helpers' model (the conductor's Claude subagents); a row from
before that names no executor, and is shown so, never guessed.

**#940 ("One Journal") replaces the reading, not the rule.** Every setting is
read through `carLines` and `trainLines` in `rational-trains/train/settings.mjs`, and
nowhere else: those two are what it repoints at the journal.

### When the host sleeps (#893)

The conductor, every car's developer and Sonnet's review run on one laptop,
under WSL2. In Modern Standby the VM is frozen with the laptop: no process
runs, no timer advances, and after the resume the wall clock is stepped to the
real time. On the night of 2026-10-13 that took an hour from train #849's
first car, and all the tooling said was "no heartbeat for 71 minutes"; finding
out what had happened took the Windows event log and the systemd journal side
by side. Now the gap is named where it is read. **It fixes nothing by
itself:** no sleep is prevented, no timeout is changed, nothing is restarted.

**The measurement** is the two clocks, compared (`rational-trains/train/host-clock.mjs`).
Between two readings, the wall clock's elapsed time less the monotonic clock's
is the time the wall clock moved while the machine did not.

- **The heartbeat** keeps a reading in its file (`clock`: the wall clock,
  `CLOCK_MONOTONIC` as `process.hrtime` reads it, the boot id, and the slew
  below) and compares it with the beat before. After a sleep its line ends
  `; the host slept for about 55 min since the last beat (<from> to <to>)`,
  and the file carries `slept` until the next beat. A heartbeat is a short
  script that does not live through the sleep, which is why the reading is
  kept in a file between runs: `CLOCK_MONOTONIC` counts from the boot, so one
  process's reading compares with another's while the boot id is the same.
- **The log of sleeps** is the host's, not a train's. Every beat, of whichever
  train, is one more link of one chain of readings (`~/.rational-trains/host-clock.json`,
  the last reading any beat took), and a sleep found between two links is
  appended to `~/.rational-trains/host-sleeps.jsonl`, one JSON line (`from`, `to`,
  `sleptMs`, and the train whose beat found it). One chain, so the intervals
  follow one another and a sleep is logged once however many conductors beat.
  Kept per train, two conductors' intervals overlap, and an overlap cannot be
  told from one sleep seen twice (the first review of this car found the
  first version losing a sleep that way). Two beats that read the same last
  link at the same moment both log it; the report takes entries with the same
  `from` as one. The chain only moves forward: a beat reads the clocks when it
  writes, after the board, and a reading older than the last link (a beat
  that another overtook) is dropped, since written over the newer link it
  would have the next beat log a sleep a second time.
- **The watchdog** compares the heartbeat's reading with its own. Its notice
  then reads `Watchdog: the host slept for about 67 min of the 71 min with no
  heartbeat from train #849's conductor: …`, and goes on to say either that the
  machine ran for 4 of those minutes, under the 30-minute limit, so the
  conductor may be alive and beat again by itself, or that the conductor was
  also silent for the minutes the machine ran. It is sent on the same silence
  as before, once: only the words change. A heartbeat file from before #893
  has no reading in it and gets the old words, to the letter; a machine that
  booted again since the heartbeat is said as that.
- **A review that ran on this machine** says so in its own record: Sonnet's
  `result.json` gets `hostSleptSeconds` when the host slept during the run
  (`claude-pr.mjs` takes a reading before the model is called and one after),
  and the line it prints ends `(the host slept for about 55 min of it)`. Its
  `seconds` stay what they were, by the wall clock.
- **The car report** shows the lost time as the host's. A review's time reads
  `60 min 50 s (the host slept about 55 min of it)`, in its round, in the
  totals and in the train report's sum. With `--post`, the sleeps the
  heartbeats logged that fall in the car's ride (from its first event, or the
  PR's first commit when that is earlier, to now, or to a merged car's last
  event) are one line above the ride, **The host slept during this ride:** …,
  and a bar of their own in it, `host asleep about 55 min`, so that a review or
  a test run drawn across the sleep does not read as an hour-long one.

**The rule, and what it was measured against.** A real sleep could not be
staged, so the numbers are from this machine's own journal, whose entries
carry both clocks: 8.7 days of one boot, read on 2026-10-13.

| measured | what it means for the rule |
|---|---|
| `CLOCK_MONOTONIC` and `CLOCK_BOOTTIME` (and `/proc/uptime`) read the same 687,048 s, 65,400 s short of the wall clock | `CLOCK_BOOTTIME` is no help: it counts a suspend, and a VM frozen from outside never suspends |
| the wall clock stepped forward by 55 minutes at once, 03:57:35 to 04:53:05 UTC on 2026-10-13, and by 11, 48 and 4 minutes between 02:28 and 03:32 the same night | a freeze is one step of the wall clock that the monotonic clock does not make; the night had four, not one |
| awake, the wall clock still gains on the monotonic one: 8.3% at the time of reading (`adjtimex` tick 9167 of 10000), 9% at the median hour of the boot, 11.2% at most, corrected by `systemd-timesyncd` in steps of about 3 s every 35 s (20,065 of them) | a gap is **not** a sleep by itself: a fixed threshold of one minute would have called 612 of the boot's 808 quarter-hours a sleep |
| `adjtimex` limits the tick to 10%, so the gain cannot pass 11.2% | **a gap is a sleep only above 12% of the running time** (`MAX_SLEW`), whatever the drift |
| apart from five freezes (3.9 to 55 minutes), the largest single step was 17 s | **and only above 2 minutes on top of that** (`MIN_SLEEP_MS`): an NTP step or a pause nobody would act on is not named |
| replayed over that journal as a beat every 15 minutes | the rule names those five freezes and nothing else, each within a minute of its step |

The figure is **"about"**: it is the gap less the drift of the time the
machine ran, at the rate the heartbeat measured over its last interval with no
sleep in it (`clock.slew`), or at none where there is no such measurement (a
review's own two readings). It is right to a few percent of the running time
around the sleep, never to the second.

**Its limits.**

- A sleep is known to lie **between two readings**, not when in them: the line
  and the bar give the two heartbeats' times. After hours with no train, the
  first beat's link is as long as those hours, and holds every sleep in them
  as one.
- The wall clock is right again only once it has been stepped after the
  resume (here within 33 s of running time). A reading taken before that sees
  no gap yet; the next one sees all of it, since the gap only adds up, and
  gives it to the wrong pair of beats.
- Only a conductor that beats finds a sleep for the log. A review's own record
  needs no heartbeat.
- **Every time shown is still by the wall clock**: a review's `seconds`, a
  test run's "end to end", the board's Dev Time. The sleep is named beside
  them and taken out of none.
- **Left out on purpose:** the toolless DeepSeek runner's local dry run (its
  real runs were a Cloud Run Job, #891, where the laptop's sleep could not
  reach; the runner and its job are retired since #1049, and DeepSeek reviews
  through `claude-pr.mjs --reviewer deepseek`); a local Codex review (`codex-pr.mjs`, and `codex-train.mjs` at the
  close-out: its `seconds` are by the wall clock and carry no
  `hostSleptSeconds`, filed with the train's known issues); the wait of
  `cloud-run.mjs` for a job (the job's time is the cloud's own); and the cloud
  test run's own record, whose "end to end" is counted on this machine in
  `rational-trains/ci/cloud-test.sh` (a sleep under it shows as the ride's line and bar, not in
  the run's record).
- **Not done, and declined by the owner on 2026-10-13: a battery or power condition
  on the gate.** Nothing here reads the host's power state. It would add a
  dependency on Windows from inside WSL and one more way to hold a car, for
  something a cable fixes.

### Installing the watchdog (between trains, by hand)

Installing a systemd timer is a **machine-wide change**, so it is never done
inside a train. It is done between trains, like #611's settings, and listed
in the close-out of the train that built it (#616). The timer runs a **copy**
of the watchdog, which imports nothing from the repo, so no checkout's state
can break it (the primary checkout is stale on purpose, and a worktree goes
with its car). Nor does the copy read `rational-trains.env` (#944): it posts
its notice by the command the heartbeat carries (`host.comment`, the host's own
words, which `heartbeat.mjs` writes, #2914; a beat of an older release has none
and gets GitHub's), and hands `notify.sh` the heartbeat's issue address
(`host.issue`) as `RT_ISSUE_URL` for the push's link, its repository as `RT_REPO_OWNER`
and `RT_REPO_NAME`, and the display name the heartbeat
carries (`systemName`, #470) as `RT_SYSTEM_NAME` for its title. From a checkout of `origin/main`:

```bash
install -D -m 755 rational-trains/train/watchdog.sh ~/.local/lib/rt-train/watchdog.sh
install -D -m 644 rational-trains/train/watchdog.mjs ~/.local/lib/rt-train/watchdog.mjs
install -D -m 755 rational-trains/train/notify.sh ~/.local/lib/rt-train/notify.sh
install -D -m 755 rational-trains/bin/rt-node ~/.local/lib/rt-train/rt-node.sh
cp rational-trains/train/systemd/rt-train-watchdog.* ~/.config/systemd/user/
# The second channel, WATCHDOG_NOTIFY_CMD, is set in the .service file: notify.sh (#984, below)
systemctl --user daemon-reload
systemctl --user enable --now rt-train-watchdog.timer
```

- **Or as one command** (#180): `node rational-trains/train/machine.mjs
  --watchdog` runs the same steps for this deployment (`RT_DEPLOYMENT`, so a
  named one's folder and instance below too), from the checkout it is run
  in. It copies a file only when its bytes or mode differ, saying
  `unchanged` or `updated` per file, then runs `daemon-reload` and `enable
  --now`. `--dry-run` prints the steps and runs none. Where `systemctl
  --user` cannot run (WSL without systemd) it lays the copies and says
  the timer is not installed, naming the commands left. Exit 0 done, 1 a step
  failed, 2 usage. The lines above stay the fallback. `installWatchdog()` and
  `watchdogPlaces()` are the same as functions, for the update (#177) and the
  plugin's delivery (#58).
- **Then the state** (#180): `node rational-trains/train/machine.mjs --state`
  runs `files.mjs --move-state` when the state is still in `~/.gstack`, says
  "nothing to move" once it is in `~/.rational-trains`, and otherwise says
  why the state stays (an older dispatcher or watchdog copy, a tick, a train,
  a release) and the command to run once every deployment on the machine runs
  this release (exit 1). Run it after `--watchdog`: the move refuses an older
  watchdog copy (#163).
- **On macOS, a LaunchAgent** (#191): the same command, its platform from
  `lib/platform.mjs`, lays the copies and loads
  `~/Library/LaunchAgents/software.omicron.rational-trains.watchdog.plist`
  (`.<deployment>` after a named one's label) in place of the units. The
  units stay its one source: their `ExecStart` arguments, `Environment=` lines
  and `OnUnitActiveSec` are read, never copied, so it runs
  `watchdog.sh --stale-min 30` every 600 seconds with `WATCHDOG_NOTIFY_CMD` at
  the copy's `notify.sh` (and `RT_DEPLOYMENT` for a named one), logging to
  `~/.claude/logs/watchdog.log`. Check it with `launchctl print
  gui/$(id -u)/<label>`; remove it with `launchctl bootout
  gui/$(id -u)/<label>`, then the plist and the copies.
- **Check it:** `systemctl --user list-timers rt-train-watchdog.timer`
  shows the next run, and `~/.local/lib/rt-train/watchdog.sh --dry-run`
  prints what it would send now, without sending.
- **Remove it:** `systemctl --user disable --now rt-train-watchdog.timer`,
  then delete the two unit files and the copies in
  `~/.local/lib/rt-train/` (not a second deployment's folder there, below).
- **A second deployment's watchdog** (#1636): a deployment that names itself
  (`RT_DEPLOYMENT`, [Train dispatcher](train-dispatcher.md#two-dispatchers-on-one-machine-1636))
  writes its heartbeats to `~/.rational-trains/deployments/<deployment>/`, which
  the first product's watchdog never reads. It gets its own instance of the template
  units, which the first product's `cp …/rt-train-watchdog.*` line does not copy, and
  its own copies in a folder of its own, so installing it never replaces
  the first product's unit or the first product's copy. From a checkout of that deployment's
  repository, between its trains, in manual mode:

  ```bash
  install -D -m 755 rational-trains/train/watchdog.sh ~/.local/lib/rt-train/<deployment>/watchdog.sh
  install -D -m 644 rational-trains/train/watchdog.mjs ~/.local/lib/rt-train/<deployment>/watchdog.mjs
  install -D -m 755 rational-trains/train/notify.sh ~/.local/lib/rt-train/<deployment>/notify.sh
  install -D -m 755 rational-trains/bin/rt-node ~/.local/lib/rt-train/<deployment>/rt-node.sh
  cp rational-trains/train/systemd/rt-train-watchdog@.* ~/.config/systemd/user/
  systemctl --user daemon-reload
  systemctl --user enable --now rt-train-watchdog@<deployment>.timer
  ```

  Its unit sets `RT_DEPLOYMENT=%i`, so the copy reads that deployment's beats
  alone; a name that is not one reads nothing and says so. Check it with
  `RT_DEPLOYMENT=<deployment> ~/.local/lib/rt-train/<deployment>/watchdog.sh --dry-run`;
  remove it with `systemctl --user disable --now rt-train-watchdog@<deployment>.timer`
  and that folder (the template units stay for any other instance).
- **Update it:** repeat the two `install` lines after a change to the watchdog.
  **A change to `watchdog.mjs` is not live until that is done**: the timer runs
  the copy, and the repo's file can be several changes ahead of it. #893's
  wording (the host's sleep in the notice) is such a change. The installed
  copy reads a newer heartbeat file without trouble meanwhile, and keeps its
  clock reading when it marks a silence as reported.
- **After the files moved (#950):** the system's files are under
  `rational-trains/` since #950 (they were under `tools/train/`). The
  installed copy keeps working, since it imports nothing from the repository,
  but its unit file's comments name the old paths and the next update would
  look for files that are gone. Re-install it once, from a checkout of
  `origin/main` that has `rational-trains/`, with the lines above, in manual
  mode. The exact commands, the checks and how to undo them are #950's
  Manual step 2.

### The push channel (#984)

The watchdog ran every 10 minutes for weeks with `WATCHDOG_NOTIFY_CMD=`
empty. On the night of #964 it detected the dead conductor and said so into
nothing, and so did the dispatcher's stale lock, eight hours of it in a log
file. **A channel that has never delivered a message is not a channel** (#983),
so this one comes with its proof.

**What it is.** `rational-trains/train/notify.sh` takes the message on stdin and posts
it to an [ntfy](https://ntfy.sh) topic; the ntfy app on the phone (Android and
iOS) shows it as a push, titled "<deployment> trains" (an unnamed deployment: "<repository> trains", #596), and a tap opens the train issue
the message names first, at the address its sender hands it (`RT_ISSUE_URL`, #2914; none, no link). It needs `curl` and nothing else: no account, no key,
no secret in the repo. The topic's name lives only in
`~/.config/rt-train/notify.env` (`NTFY_TOPIC=`; `NTFY_SERVER` for a server
of one's own, `NTFY_TOKEN` for one that wants a token). A topic on ntfy.sh is
readable by whoever knows its name, so the name is long and random, and it
never goes on curl's command line, which any process on the machine can read:
the topic's URL and the token reach curl as a config on a pipe (`-K`, #1258).
Run from a checkout, `notify.sh` reads the three through the settings loader
(#1441: the environment, then `notify.env`, then the system's default server),
which checks every line of the file and never quotes one; the installed copy,
with no loader beside it, reads `notify.env` itself, as before.
The timer runs an installed copy, so this reaches it only when the watchdog is
installed again ("Installing the watchdog", below). The
messages carry train and car numbers and what the conductor was doing, nothing
of a reader's. Exit 0 only when the server took the message; 1 when it did not,
2 with no topic. The callers read that as delivered or not, and **a notice no
channel delivered is tried again** on the next run.

**Who uses it:** the watchdog's timer (the unit's
`Environment=WATCHDOG_NOTIFY_CMD=%h/.local/lib/rt-train/notify.sh`) and the
dispatcher's tick (the same variable in `~/.config/rt-train/dispatch.env`):
a train's start (its own notice, #732, once per start), a stale lock, a
conductor at a question, a wait loop, a start that failed, the first idle tick (a busy path while a train runs, #1196), and a train
released and never arrived with no conductor alive (#1013, the signal's tick)
([Train dispatcher](train-dispatcher.md)). And since #1196 **the gate before a
car**: `⏸️ #<train> paused: weekly 8% < 10% reserve, resets …` on a WAIT
because a usage window is under its reserve, and `▶️ #<train> resumed: car
n/total #<car> started (why)` at the first GO after it, each once, never for a
WAIT of minutes (load, touches, lease, a 429); its memory is the train's last
GO or window WAIT in `gate_runs`, and it takes the variable from the
environment or, for a conductor whose shell has none, from `dispatch.env`,
through the settings loader (#1441)
([The gate's pushes](train-dispatcher.md#the-gates-pushes-a-pause-and-a-resume-1196)).
The conductor no longer sends the pause by hand. Since #1459 the pause and
the resume are journal rows alone: a window wait, like any gate wait the train
clears by itself, reaches the phone once, from the snapshot, only past 2 hours. Each of those is said once, never as a stream. A
caller's `WATCHDOG_NOTIFY_CMD` runs in the environment that named it (#1013): a
test's stand-in `HOME` is the one its `notify.sh` reads, never this machine's
`notify.env`; and the test lanes drop the variable from their own environment,
so a test reaches only the stand-in channel it names.

**One channel per deployment** (#2378). The dispatcher, the watchdog, the
arrival and the conductor push through the same channel, which
`WATCHDOG_NOTIFY_CMD` decides:

| `WATCHDOG_NOTIFY_CMD` | the channel |
|---|---|
| set | the command; the conductor sends its own pushes through it, the message on stdin to `train/conductor-push.mjs --send` |
| empty (setup's saved No, `dispatch-<deployment>.env`, or the environment) | none: every sender, the conductor included, stays silent |
| absent | the running conductor: the dispatcher's and the arrival's pushes (`train/notify.mjs`), and the watchdog's (with none, or its unit's `notify.sh` with no topic, its installed copy writes the push into the spool by itself), are handed to it to send as its own push notification |

A hand-off is retry-stable, keyed by its notice: `train/conductor-push.mjs`
writes it into `<state folder>/push-requests/`, the station puts it in the
inbox as a `push-request` result file before it ingests, rings the
conductor's doorbell once per request (`prompts/conductor/push.txt`) and
appends its `notifications` row. The conductor pushes it, then gives its
receipt (`conductor-push.mjs --receipt <id> --delivered`, or `--failed
"<why>"`), which keeps the outcome and puts the notice's row again, pushed as
it says. Until then the push reads **pending**: never delivered, failed or "no
channel". The dispatcher's start notice and its refusal pushes say so, and the
tick log says the receipt when it comes; an arrival stays remembered, and its
next tick reads the receipt. Liveness alone is no push: with no conductor, a
conductor whose host's push is unsupported (an API key's session has no
Remote Control) or unknown, or one that ends before its receipt, the push is
recorded not pushed. The notifications level holds a push before any
hand-off. `doctor.mjs` names each sender's channel and the silent one, and
never a value.

One notice is one request (#2519): a lane-watch flag keeps the words it was
first handed off with until its receipt, whatever age it reaches; a waits push
has one source whichever process sends it; a dispatcher's report about a train
(held at a dialog, failed, stale) is never handed to that train's own
conductor, and is recorded not pushed; and an entry pruned seven days after its
receipt keeps its key and last attempt, so no consumed request id comes again.

**Proved so far** (2026-10-14, by the car): `notify.sh --test` to a throwaway
topic on ntfy.sh, read back from the server; then the real `watchdog.mjs`,
fired on purpose by a stale heartbeat in a stand-in home, with
`WATCHDOG_NOTIFY_CMD` set to `notify.sh` and the issue comment unable to post:
the push alone delivered it, the server served it back, and the watchdog marked
the silence as reported. `rational-trains/cloud-reviewer/test/watchable-984.test.mjs`
holds the same path with `curl` stood in. **What only a person can prove** is
the last step: the message arriving on the phone, through the unit as
installed.

**Setting it up is a person's step, in manual mode** (a user unit and a file
in `~/.config`, both machine-wide), after the cart that carries `notify.sh`
has released and a dispatcher tick has moved `rt-dispatcher` to it:

```bash
cd <dispatcher checkout>                          # origin/main, moved by every tick
# 1. The topic: a long random name, in a file only the owner can read.
umask 077; mkdir -p ~/.config/rt-train
printf 'NTFY_TOPIC=rt-trains-%s\n' "$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')" > ~/.config/rt-train/notify.env
sed -n 's/^NTFY_TOPIC=//p' ~/.config/rt-train/notify.env   # subscribe to this name in the ntfy app on the phone
# 2. The copy the timer runs, and a test push: it must arrive on the phone.
install -D -m 755 rational-trains/train/notify.sh ~/.local/lib/rt-train/notify.sh
~/.local/lib/rt-train/notify.sh --test && echo "the server took it"
# 3. The watchdog's unit names it (the repo's unit file), and the dispatcher's settings too.
cp rational-trains/train/systemd/rt-train-watchdog.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user show rt-train-watchdog.service -p Environment   # WATCHDOG_NOTIFY_CMD=<your $HOME>/.local/lib/rt-train/notify.sh
echo "WATCHDOG_NOTIFY_CMD=$HOME/.local/lib/rt-train/notify.sh" >> ~/.config/rt-train/dispatch.env
# 4. The proof: make the watchdog fire once, on purpose, through the unit as installed.
printf '{"train":984,"at":"2026-01-01T00:00:00.000Z","inProgress":[{"car":984,"status":"In Progress"}],"line":"a test of the watchdog channel (#984)","notifiedAt":null}' > ~/.rational-trains/heartbeat-984.json
systemctl --user start rt-train-watchdog.service
journalctl --user -u rt-train-watchdog.service -n 3 --no-pager   # "== #984: Watchdog: no heartbeat ..." and no "NOT delivered"
rm ~/.rational-trains/heartbeat-984.json
```

Step 4 also comments on #984 (the watchdog's other channel), which is
harmless: that issue is this channel's own. The push arriving on the phone is
the proof; until it has, the channel is not done.

- **Change the topic:** write a new one into `notify.env` and subscribe to it;
  nothing else changes.
- **Turn it off:** `WATCHDOG_NOTIFY_CMD=` empty again in both places, or
  delete `notify.env` (notify.sh then exits 2 and the issue comment remains).

#### The phone (#1570, #1593)

The machine side can be perfect and the phone still dark. On the night of
2026-10-24 (train #1544) the pushes of 01:18 and 01:44 UTC reached ntfy.sh,
polled back from the topic, and the phone showed nothing after 23:04 local:
Android had put the ntfy app to sleep. A notice that waits for the phone to be
woken arrives in the morning, which is the failure the channel exists to
prevent. So the phone is set up once, in four steps, and proved with its
screen off. Set and confirmed on the owner's Android on 2026-10-24.

1. **Subscribe.** In the ntfy app: **+** → the topic's name, read from
   `notify.env` on the machine (the `sed` line in step 1 above). Never type it
   into an issue, a doc or a chat: on ntfy.sh the name is the access.
2. **Instant delivery on.** Without it, Android's ntfy fetches through
   Firebase on Google's schedule and a sleeping phone can hold a push for
   hours. It is on when the topic shows a **⚡** in the app's list of topics.
   To switch it on: open the topic → **⋮** → **Subscription settings** →
   **Instant delivery** (a topic subscribed with "Use instant delivery" ticked
   has it from the start). It keeps a connection open, so the app shows a
   permanent "subscribed to instant delivery" notification; leave it.
3. **Battery unrestricted.** Android → **Settings → Apps → ntfy → Battery →
   Unrestricted** (on some phones "Don't optimise" or "No restrictions").
   Without it the system closes instant delivery's connection when the screen
   goes off, which is what happened that night.
4. **The proof, with the screen off.** Lock the phone, then on the machine:
   `~/.local/lib/rt-train/notify.sh --test`. The phone must light up with
   a "… trains" push within seconds. **A message in the app's list is not the
   proof:** the time it shows is when the server took the message, not when
   the phone got it, so a push that arrived hours late reads as on time.

**iOS:** ntfy's app on an iPhone gets pushes through Apple's service for
topics on ntfy.sh, with no instant delivery or battery setting to make;
only the app's notifications have to be allowed (**Settings → Notifications
→ ntfy**). Step 4 is the same proof.

**When pushes stop arriving:** poll the topic first
(`curl -s "https://ntfy.sh/<topic>/json?poll=1&since=1h"`, the name from
`notify.env`, never pasted anywhere). Messages there and not on the phone
mean steps 2 and 3, on the phone. Nothing there means the machine side: a
`NOT delivered` line in `journalctl --user -u rt-train-watchdog.service`,
or `notify.sh --test` exiting 1 or 2.

### The conductor's task list (#828)

The conductor makes a task list in its own session as its first act and keeps it
true (the train templates carry it as a standing section). The pane
(`tmux -L rt-trains attach -t train-<T>`) shows **that session's** list only: one line per
car, one per close-out stage, a wait as a line with its time. **A lane's own
list is not shown**: its [developer](../glossary.md#developer) is a subagent with its own session, so the
conductor keeps one line per running lane, updated when it reads the heartbeat.
The list is the view and the issue is the record: a resumed session rebuilds
the list from the issue, its status comment and the heartbeat.

## 8. Checked on train #504

#616's retrospective asked whether the heartbeat, the gate's lane reserve and
the queue's one-at-a-time lock behaved as designed on the first train with
lanes. Checked in #704 against #504's comments, the journal's `car_events` and
the conductor's own transcript:

| piece | as designed? | what the data shows |
|---|---|---|
| the heartbeat | **no** | The `CronCreate` job (minutes 7, 24, 41, created 03:04 UTC) never delivered its prompt between 03:04 and 13:13. All 15 beats were run by hand with a start, a hand-back or a release; the longest gaps were 80 min (06:10–07:30), 67 min (07:30–08:37), 143 min (08:37–11:00) and 104 min (11:29–13:13). The watchdog was not installed yet, so nothing said so. See "Check that the wakeup fires" in §7. |
| the gate's lane reserve | yes, never at its limit | All 14 starts passed `--lanes-running` as the lanes were at that moment: 0 for #500, #574, #610 and #680, 1 for the other ten. Every one said GO with most of the 5-hour window left, so the 15% reserve never made a WAIT. |
| the queue's lock | yes | Every release into the branch and the one into `main`, second runs included (for #652's race, #657's conflict, #703's red tests), and no two queue runs ever overlapped (their cloud runs in `car_events`). The lock was asked for while held once: #651 queued at 03:51 behind #650's second run and started its tests at 03:55, after #650's preview check. |

## What is built, and where

| piece | file | what it does |
|---|---|---|
| the gate's lane reserve | `rational-trains/train/gate.sh --lanes-running K` | 10% + each running lane's share by the train's executor (`train/settings.mjs --reserves --train`, #2597); `GATE_LEFT_PCT` stands in for the usage endpoint in tests |
| the gate's plan | `rational-trains/train/gate-plan.mjs`, `rational-trains/train/lease.mjs` (`admit`, `capOf`), `rational-trains/train/ingest.mjs` (the `lanes` row) | a dependency not Done in the journal, or the train's `Lanes:` cap full counted from the leases, is a WAIT that names it; the cap checked and the lease taken as one admission (#1581); `GATE_PLAN_STAND_IN` stands in for the journal in tests |
| the gate's load ceiling | `rational-trains/train/gate.sh` | a 1- or 5-minute load above three quarters of the cores is a WAIT before a car, after the old kill-Chromium rule (#964); `GATE_LOADAVG` stands in for `/proc/loadavg` in tests |
| the test budget | `rational-trains/train/lane-budget.mjs`, `<app>/vite.config.mjs` (`testWorkers`) | cores ÷ the train's lanes, floor 2, never above `'50%'`; the brief's line; `RT_TEST_WORKERS` (or its old name, until #496) narrows the config's pin and never widens it (#964) |
| the heartbeat | `rational-trains/train/heartbeat.mjs` | board statuses, lanes, the status comment, the heartbeat file; a reading of the host's clocks in it, and a sleep since the last beat on its line and in `~/.rational-trains/host-sleeps.jsonl` (#893); the load, the lanes' budget and the time above the core count, reported and never acted on (#964); the run order (`--order`), each car's first beat in progress, and its own summary passed to the status refresh (#984); the train's sub-issues read on one page of 100, GitHub's limit under one parent, and its files written whole, by a rename (#876) |
| the lane watch | `rational-trains/train/lane-watch.mjs` (`watch`, `watchLanes`, `pushUnanswered`), `rational-trains/lib/self-matching.mjs` (`selfMatchingWait`), `rational-trains/quality/train-status.mjs` (`laneWatchBlock`) | every process under the conductor's session per lane and car; a self-matching wait, a wait on nothing, a silent lane, a load past the lane's budget (#2340), in the heartbeat file and the status comment, an unanswered wait pushed once; never a command (#1585); an outside wait past its timeout, read from `waits.json` and pushed at its first beat, once per episode (#2106) |
| the one wait | `rational-trains/train/wait-for.mjs` (`waitFor`, `parseWait`, `checkState`), `RT_WAIT_CEILING_MIN` | a pid, a file, a line in a log or a PR's check, to its event, its `--timeout` or the ceiling, one line and a distinct exit each (#1587); `--launch`'s record of a run and its recorded status (`launch`, #2198); with `--train`, the ledger of open waits, `waits.json` (`ledgerFile`, #2106) |
| a lane's step and its stop | `rational-trains/train/lane-run.mjs` (`parseRun`, `main`), `rational-trains/train/lane-stop.mjs` (`laneStop`, `laneGroups`, `stopNotice`), `RT_STEP_CEILING_MIN` | a lane's command in a group registered for its car under the step ceiling; the conductor's one stop, a registered group only, one journal row and one push (#1588) |
| the process groups | `rational-trains/lib/supervise.mjs` (`superviseGroup`, `tiedTo`, `leaderOver`, `stopOwned`, `refusalOf`, `pollUntil`), under `lib/timeout.mjs` and `runClaude` | a command in a group of its own, its deadline kept by the process that started it (TERM to the group, KILL after the grace), a group registered for its owner at its start and stopped from outside only by that owner, never when it holds the caller or a parent of it, never by its working directory (#1587; `train/lane-stop.mjs` is #1588's) |
| the self-wait guards | `hooks/self-wait-guard.mjs` (`guard`, in `.claude/settings.json`), `rational-trains/train/brief-check.mjs` (`findSelfWaits`), `rational-trains/train/self-wait-watch.mjs` (`alertSelfWaits`, `watchSelfWaits`, `keepWatch`), run as `dispatch.mjs --watch <T>` | a self-matching wait refused before it runs, refused in a brief, said and pushed once within a minute while it runs; never a command (#1586) |
| the heartbeat's readers | `rational-trains/train/beat-file.mjs` | the file read for the status comment and train-watch's brief: the cars it holds, its age against 25 minutes, the load line, the run order (#984) |
| the watchdog | `rational-trains/train/watchdog.mjs`, `watchdog.sh` | once-per-silence notice, never a restart; the host's sleep named in it, by its own copy of the rule (#893) |
| the push channel | `rational-trains/train/notify.sh` | the message on stdin to an ntfy topic, the phone's push; `WATCHDOG_NOTIFY_CMD` for the watchdog and the dispatcher (#984) |
| the host's clocks | `rational-trains/train/host-clock.mjs` | the two clocks compared, the rule for what is a sleep and what it was measured against, the host's one chain of readings and the log of sleeps written from it (#893) |
| a sleep in a review and in the car report | `rational-trains/cloud-reviewer/claude-pr.mjs` (`hostSleptSeconds`), `car-report.mjs` (`reviewTime`, `rideSleeps`, `hostSleepNote`), `rational-trains/quality/ride.mjs` (the `host` section) | a local review's own record of a sleep it spanned; the lost time shown as the host's (#893) |
| the timer | `rational-trains/train/systemd/rt-train-watchdog.{service,timer}` | every 10 minutes, installed between trains |
| a second deployment's timer | `rational-trains/train/systemd/rt-train-watchdog@.{service,timer}` | one instance per deployment (`RT_DEPLOYMENT=%i`), its own copy, its own beats; the first product's units untouched (#1636) |
| the template | `.github/ISSUE_TEMPLATE/autopilot-train.md` | the touches column, the lanes setting, the subagent authority, the gate line, the Models section (#832) |
| the roles | `rational-trains/train/dispatch.mjs` (`ROLES`, `conductorCommand`) | the conductor's `--model` and `--effort`, `CLAUDE_CODE_SUBAGENT_MODEL` for its subagents, the developers' effort asked for in the start prompt; each changed in `dispatch.env` (#832) |
| a car's settings, a train's models | `rational-trains/train/settings.mjs` (`carLines`, `trainLines`, `startCheck`, `generateColumn`, `settingsColumns`), `rational-trains/train/head-lines.mjs` | the head lines read whole with `saidLine` and held to the one allowlist; the gate's three `settings:` lines, its STOP and its runs-alone HOLD; the plan table's generated column; the car row's columns; the train's models on the dispatcher's start (`trainRoles` in `dispatch.mjs`) (#989) |
| a conductor at a question | `rational-trains/train/dispatch.mjs` (`watchPrompt`), `conductor-pane.mjs` (`promptOf`), `question-wait.mjs` (`questionWait`) | said once when the pane has shown a question for 5 minutes, never answered (#832); from then a `question` wait in the snapshot, 👉 on the line and the band, "Waits for you" in the pane, an `action` toast (#1857) |
| a permission prompt in a train pane | `rational-trains/train/dispatch.mjs` (`answerNo`), `conductor-pane.mjs` (`permissionIn`) | answered No, never Yes, after 5 minutes with nobody attached; its one key and nothing typed after it (#1561); a comment, a `train_events` row (`permission_refused`), a push only for a second No in a run (#1534) |
| the worktree reaper | `rational-trains/train/worktree-reaper.mjs` (`reap`, `transcriptsOf`), `train/reap-step.mjs` (`reapStep`), `lib/platform.mjs` (`processCwds`), `train/disk.mjs` (`sizeOf`, `inventory`, `floorCheck`) | a finished lane's sandbox and car worktree, and a finished train's conductor worktree (#432), removed on positive evidence, from the dispatcher's tick, only with `RT_WORKTREE_REAP_HOURS` above 0 or the free space under `RT_DISK_FLOOR_GB`; its dry run otherwise, the worktrees' bytes and the free space in its summary, and the gate's WAIT while the disk stays under the floor (#325, #1842, §4) |
| the sandbox rule | this page §4 and §5, `rational-trains/prompts/conductor/start.txt`, `rational-trains/instructions/trains.md`, both train templates | a lane's first act is `git worktree add` to an absolute path, from the sandbox with no `cd`; no other mutating git in the sandbox; a refusal reported to the conductor (#1534) |
| a car's own identity | `rational-trains/train/car-identity.mjs` (`run`, `check`, `status`; git's helper and hook), `rational-trains/prompts/conductor/car-identity.txt`, `dispatch.mjs` (`carIdentity`) | off unless `RT_CAR_TOKEN_FILE` is set or the factory has an account of its own (#2964): then a lane's git and gh run as the car's one-repository token, with no secret name of the developer's, and a push to `main`, a train branch or another repository is refused (#1463, §6) |
| the checkout's push guard | `rational-trains/train/push-guard.mjs` (`--install`, `--status`, the `pre-push` hook) | installed by the owner, once per primary checkout: refuses a force-push, a push over unfetched commits, and a push or deletion of `main`/`master` of the checkout's own repository; `rt.pushRewrite=<branch>` lets one branch be rewritten (#1503, §6) |
| the hot files | `.rational/hot-files.json` (`RT_HOT_FILES`, #1550; the old copy `rational-trains/train/hot-files.json` under `RT_PRODUCT_FACTS=off`) | files any car of a kind changes, each with when and where cars met on it |
| the hand-over check | `rational-trains/train/queue-hand-over.mjs` (`checkHandOver`, `builtFrom`, `storesOf`) | into a train branch, the first check: the car's newest hand-over at the PR's head, or at the commit the queue built it from, read from the inbox, then the journal; held at `start`, nothing merged, unless it is `ready` (#2620, §6) |
| the review check | `rational-trains/train/queue-reviews.mjs` (`checkReviews`, `reviewsRefusal`), `rational-trains/cloud-reviewer/lib/ladder.mjs` (`reviewsHold`, `reviewsLetMerge`) | into a train branch, the car's rounds on this machine and its last round: held at `start`, nothing merged, unless the ladder lets it merge (#1732, §6) |
| the Done-when IDs check | `rational-trains/train/queue-done-ids.mjs` (`doneIdsRefusal`, `checkDoneIds`, `journalRows`, `ingestWith`), `rational-trains/lib/paths-of-tests.mjs` (`isTestPath`), `rational-trains/train/done-ids.mjs` (`--car`, `carVerdict`) | into a train branch, after the review check: the car's newest `car:<n>:done_ids` and `car:<n>:done:<id>` rows of its train against the IDs its tests cite at its head (`git grep`, a test by its folder or file name, markdown never; an ID opening a quoted test name or after a comment's leading `protects:`, never one inside a fixture string, a string before that comment, a `protects:` inside a string or a line of a template literal or triple-quoted string that spans lines included: each test file is read whole at the head, its strings blanked and its comments kept, #1838); held at `start`, nothing merged, on an uncited `test` ID, a cited `no test:` one, an undeclared citation, a refused list, or rows read before the issue's last edit (`car:<n>:done_revision` not its `updatedAt` now, as the make-up lint reads it, #1838; an unread `updatedAt` holds too); a car with no IDs, or with no Done-when row from a station older than #1509, passes with one line; an unreadable journal holds; no row at all for the car, or rows read before its last edit, are read once more after the queue's own ingestion of the train (#1861: `ingest.mjs --refresh --train <T>` under the tick lock, as the go check runs it), and only a second miss holds, its line naming that command; the lane's `done-ids.mjs --car` never ingests; off under `RT_QUALITY_OFF=1`; a release into `main` is never checked. The lane runs `done-ids.mjs --car <car> --train <train>` before its PR (#1510, §5) |
| the verifier | `rational-trains/lib/execution-identity.mjs` (`executionOf`, its host adapters, `recordAuthor`, `authorsOf`), `rational-trains/cloud-reviewer/verify-findings.mjs`, `rational-trains/cloud-reviewer/lib/ladder.mjs` (`verifierHold`, `couldBeSame`) | each verdict's verifier and model kept with it through the store, the rounds and the car report; a verdict an author could have given holds the merge, naming that session (#1574) |
| the touches check | `rational-trains/train/release-queue.mjs` (`touchesCheck`, `--allow-overlap`), `rational-trains/train/queue-order.mjs` | a car's real files against the moving cars' PRs, branches or planned touches; holds an overlap with a car In Progress, releases first over a Ready one, and reads docs pages and baselines as info (#1873) |
| the held car's lane | `rational-trains/train/queue-held.mjs`, `rational-trains/train/lease.mjs` (`queueLanes`) | a car the queue stopped frees its lane after one beat, one the tripwire holds at once (#2167), and takes one again through the cap (#1873) |
| the release in a cut tree | `rational-trains/lib/lay-worktree.mjs` (`layWorktree`, `moveLaid`) | a pinned product's worktree or scratch tree holds the release its own commit pins before any of its code runs; nothing in a committed copy (#2752, §4) |
| the merged tree's settings | `rational-trains/train/queue-bring-in.mjs` (`readMergedSettings`) | right after the target is brought in, when that moved a settings file, `lib/` or the pin, whose release is laid first (#2752): the merged tree's own code judges its settings files, so a name no tree knows stops the queue before the tests, and the queue, which runs the car's code, reads by the merged registry from then on (#2702) |
| the merge's wait | `rational-trains/train/release-queue.mjs` (`waitForHead`) | after the push, waits up to 2 minutes for GitHub to show the PR at the pushed commit (#652), then reads the target again: moved since the tests, nothing is merged (#727) |
| the wait on a candidate's CI | `rational-trains/train/queue-ci.mjs` (`treeTests`, `publishHead`) | with `RT_TEST_SOURCE=ci:<file>.json`, the candidate pushed to the PR's head branch, then the product's CI read on that SHA alone within its declared minutes; anything but passed stops the queue, the candidate kept and named ([Product seams](product-seams.md#the-queues-wait-on-a-candidates-ci-1194), #1194) |
| reports kept fresh | `rational-trains/cloud-reviewer/car-report.mjs` (`freshThroughMerges`) | `--train` counts a report whose PR moved on only by git's own merges of the base |

Tests: `rational-trains/cloud-reviewer/test/train-lanes.test.mjs` (the reserve, the
lanes, the heartbeat file, the once-per-silence notice);
`rational-trains/cloud-reviewer/test/lane-watch.test.mjs` (the matcher, the lane
watch over stand-in process trees, no command text anywhere, #1585);
`rational-trains/cloud-reviewer/test/self-wait-guard.test.mjs` (the hook on
stand-in input, its settings entry, the brief's line and exit 3, #1586) and
`dispatch-stall.test.mjs` (a lane's loop under the conductor said and pushed
once, the every-minute watch and its end, #1586);
`rational-trains/ci/test/wait-for-1587.test.mjs` (each kind of wait to its
event and its timeout, a missing target, the usage, the ceiling),
`wait-ledger.test.mjs` (the ledger of a train's waits per whole target, its
episodes, concurrent writers, the watch's outside wait and its first-beat
push, #2106), `wait-ledger-answers-2106.test.mjs` (`--answered`, a late
timeout after a close, the PR's repository from `origin`, a symlinked path,
#2106), `wait-for-2198.test.mjs` (a launched run's recorded status and its
quoted lines, a hold, the lock, a signal, an ended pid, and every missing,
incomplete or mismatched record an unknown result, #2198) and
`supervise-1587.test.mjs` (a deadline with no heartbeat, the registration, a
group refused unregistered, to another owner, at a reused pid or shared with
its caller, and stopped with its children, #1587);
`rational-trains/cloud-reviewer/test/queue-race-hot-files.test.mjs` (the wait for the
pushed head, the touches check and `--allow-overlap`, the planned touches, the
hot files, a report kept fresh by the queue's merge);
`rational-trains/cloud-reviewer/test/release-queue.test.mjs` (the queue);
`rational-trains/ci/test/queue-hand-over.test.mjs` (the hand-over check through
the queue's own run: none, stale, blocked, in one store alone, neither store
readable, the queue's candidate and a commit on it, #2620);
`rational-trains/cloud-reviewer/test/queue-done-ids.test.mjs` (the Done-when
IDs check in temporary repositories with stand-in rows: held, refused and
passed, and `done-ids.mjs --car`, #1510);
`rational-trains/cloud-reviewer/test/verifier-1574.test.mjs` (the host adapters,
the authors' record, a verdict an author gave holding the queue with its
session named, the verifier kept through a refresh, a repost, an earlier
round's verdict and a late review, the verifier's answer, #1574);
`rational-trains/cloud-reviewer/test/train-dispatch.test.mjs` (the roles on the start
command, a conductor at a question, a permission prompt answered No, #1534);
`rational-trains/cloud-reviewer/test/lane-sandbox-1534.test.mjs` (the sandbox rule in
the brief's list, the start prompt, the instructions and the templates);
`rational-trains/ci/test/worktree-reaper.test.mjs` and
`worktree-reaper-macos.test.mjs` (the reaper in temporary repositories: what
it removes, every reason it keeps, no prune, a failed read keeping
everything, the setting at 0, and the darwin read through a stood-in `lsof`,
#325) and
`rational-trains/cloud-reviewer/test/train-roles-832.test.mjs` (the templates' Models
section against `ROLES`, this page and the close-out's step 8);
`rational-trains/cloud-reviewer/test/host-sleep-893.test.mjs` (the night of 2026-10-13
as two readings, a drifting and a stepped clock that are no sleep, the
watchdog's copy of the rule against `host-clock.mjs`, its words with and
without a reading, a beat after a sleep, two trains' beats on one chain, a
measurement that fails, the car report's time, line and bar);
`rational-trains/cloud-reviewer/test/lane-load-964.test.mjs` (the budget's formula, the
config's narrowing, the brief's line, the gate's ceiling, the heartbeat's load
and that it only reports, and these rules in the docs and templates);
`rational-trains/cloud-reviewer/test/car-identity-1463.test.mjs` (the car identity on a
fake token: off untouched, on with no secret name, the token for one
repository, a push to `main` or another repository refused, a force-push of
the car's own branch refused, the start prompt);
`rational-trains/ci/test/push-guard.test.mjs` (the checkout's push guard, in
throwaway repositories with a bare remote: what it lets through and refuses,
`rt.pushRewrite`, `--install` and `--status`, a kept hook, `core.hooksPath`,
the hook under `/bin/sh`);
`rational-trains/cloud-reviewer/test/settings-989.test.mjs` (every refused value from the
list planted in an issue, quoted examples read as nothing, the precedence, the
gate's STOP, HOLD and GO, the generated column and a typed level moved to its
issue, the car row's columns from the developer's own session, these rules in
the docs and templates).
