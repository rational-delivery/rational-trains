# The machine's state: state.db, the state folder's files and the machine's names

> **Status:** built · **Issue:** #220

The runs keep their local state in the state folder, `~/.rational-trains` (`stateRoot()` of `lib/files.mjs`;
`~/.gstack` until `--move-state` on a machine an older system ran). Until #220 all of it was JSON files, most of
them read, changed and renamed back: a second writer between the read and the rename loses its change. This
page says what `state.db` is, which state it holds, what each name in the folder is, and why the rest stay files
for now.

The owner's decision 5 of [#17](https://github.com/omicron-soft/rational-trains/issues/17) (2026-11-02): SQLite is
always there and holds the local parameters and state the runs need; the journal is the other store, SQLite or
BigQuery ([The SQLite journal](sqlite-journal.md)). E3 of
Rational Trains anywhere (the first product's page `rational-trains-anywhere.md`)
asks for the road's state read and changed in one transaction.

## state.db

- **Where:** `<stateRoot()>/state.db` (`stateDbFile()` of `lib/state-db.mjs`), the machine's, shared by its
  deployments as `usage-cache.json` is. A deployment's own state goes in under a name that carries its deployment;
  no tenant does yet. It opens through `lib/sqlite.mjs` (#214): WAL, a 10-second busy timeout, Node 24, never a
  Windows drive under WSL.
- **One table:** `state(name TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at REAL NOT NULL, writer TEXT NOT NULL)`.
  The value is JSON; `updated_at` is epoch seconds; `writer` names the module that wrote it (`train/usage.mjs`).
- **Three calls:** `readState(name)` (undefined for no row), `writeState(name, value, { writer })`, and
  `changeState(name, (now) => next, { writer })`: the read and the write in one `BEGIN IMMEDIATE`, so a second
  writer waits on SQLite's lock and neither loses its change. `next` undefined writes nothing; a `change` that
  throws is rolled back.
- **`node lib/state-db.mjs --list`:** each name, its `updated_at`, writer and size in bytes, never a value. With
  no `state.db` it says so and makes none.
- **Not the journal and never a secret.** No journal table is written here; a token, a key or a password is never
  a value.
- **`--move-state` carries it:** `OWN_STATE` names `state.db`, `state.db-wal` and `state.db-shm`, moved with
  their database as the journal's are.

## RT_STATE_STORE: files or sqlite

`RT_STATE_STORE` (key `stateStore`, levels local and system) chooses the store of the state that has a SQLite
home. It is its own key, not tied to Google Cloud: SQLite holds the runs' state on every installation, the cloud
one included.

- **`files`**, the system's default (`settings.defaults.conf`): nothing changes, and no `state.db` is made for it.
- **`sqlite`**: each tenant below reads and changes its row in `state.db`.
- **A new installation is set to `sqlite`** by the wizard's deployment step (`train/setup/steps/30-deployment.mjs`),
  one more line it writes into `rational-trains.env`; a value the file has already is kept, so a second run never
  switches a store.
- **A rename keeps the store** (#365): the step resolves it against the files the new name reads. A value in the
  environment, or in the new name's `dispatch-<name>.env` or `notify.env`, is kept and nothing is written; a value
  only the old name's `dispatch-<old>.env` gave is written into `rational-trains.env`. The read back names the store
  the loader reads under the new name, so a store that would switch is a ❌.
- **The choice is each checkout's, and the reading stays the machine's** (#365): the setting has no machine-wide
  home (`rational-trains.env` is the checkout's, `dispatch-<name>.env` the deployment's, `settings.defaults.conf`
  each copy's), and a deployment of a system from before #220 reads and writes `usage-cache.json` alone. So a tenant
  under `sqlite` keeps its file written too, and every deployment of the machine reads the same state whichever
  store it chose.

## The first tenant: the gate's usage cache

Every gate of every lane reads the shared usage reading and merges its account into it (`train/usage.mjs`;
[Train dispatcher](train-dispatcher.md), "shares one reading"). Under `sqlite`:

- the row `usage-cache` holds what the file held: the home's `~/.claude` reading at the top level, every other
  account folder's under `accounts`. Each write is a `changeState`, so two gates merging two accounts at once
  keep both;
- **each write goes to the row and to `usage-cache.json`, and each read takes the newer of the two** by the
  account's `read_at` (#365): a deployment under `files`, or on a system from before #220, reads what this one
  wrote, and this one reads what it wrote. A reading the file lost to a second writer's rename is still the row's;
- **the first write with no row starts from `usage-cache.json`'s content** (an empty object when there is no
  file), so the row carries the other accounts' readings too;
- **an unreadable `state.db` leaves the file**, as `files` reads it: with no file either, the gate asks the
  endpoint;
- `GATE_USAGE_CACHE`, a test's file, keeps the file whatever the setting.

`readCache` gives the same `{ c, age }` for the same writes from either store (`usage-state-db-220.test.mjs`).

## The tenant `upgrade` (#2675)

What `rt upgrade` did and does, for the hub, the screen and a repair session. It is a row under either `RT_STATE_STORE`, so the
first `rt upgrade` makes `state.db` where there is none. Its schema and transitions:
[Updating, The record](updating.md#the-record).

## The tenant `plugin-accounts` (#2869)

What the setup wrote into the person's own Claude accounts, and what was there before, so that an uninstall can undo it
(`lib/plugin-accounts.mjs`). It is a row under either `RT_STATE_STORE`, made at the first write. Its shape:
[Setup wizard, the plugin for one person](setup-wizard.md#the-plugin-for-one-person-2869).

## leases.db stays apart

`train/lease.mjs` keeps its leases in `<stateRoot()>/leases.db` under `RT_GCP_PROJECT=none` (#213), the stand-in
for the Cloud Storage bucket: one object per lane with a generation from a counter that only grows, every write
conditional on it, as the bucket's are. It stays its own file: its tables mirror the bucket's objects and
generations, not names and values, and it exists only where Google Cloud is off, while `state.db` is on every
installation. **`OWN_STATE` takes `leases.db` and its `-wal` and `-shm` too** (#220): before it, `--move-state`
left the live leases behind in `~/.gstack`.

## Every name in the state folder

`OWN_STATE` (`lib/files.mjs`) is the list `--move-state` moves.

| name | writer | readers | store | why it stays a file |
|---|---|---|---|---|
| `heartbeat-N.json` | the conductor's heartbeat (`train/heartbeat.mjs`); the watchdog adds `notifiedAt` | the watchdog, `train/snapshot.mjs`, `train/dispatch.mjs` | file | the watchdog's installed copy must import nothing (`train/watchdog.mjs`) |
| `host-clock.json` | `train/host-clock.mjs`, from the heartbeat | the heartbeat, the watchdog's copy | file | as the heartbeat |
| `host-sleeps.jsonl` | `train/host-clock.mjs` | `train/host-clock.mjs` | file | a log, one appended line per sleep: an append loses no other append |
| `lanes-N.json` | `train/heartbeat.mjs`, beside the heartbeat | the heartbeat, `train/snapshot.mjs` | file | one writer, the train's heartbeat; a next tenant |
| `doorbell-N.json` | `train/doorbell.mjs` | the dispatcher | file | the station's memory, which this week's process cars change; a next tenant |
| `dispatch-state.json` | `train/dispatch.mjs` | `train/dispatch.mjs` | file | the dispatcher's memory, changed by this week's process cars; a next tenant |
| `train-signal.json` | `train/signal.mjs` | `train/signal.mjs` | file | the signal's memory, the same; a next tenant |
| `train-inputs.json` | `train/ingest.mjs` | `train/snapshot.mjs` | file | the station's, the same; a next tenant |
| `train-inputs.read` | `train/ingest.mjs`, after each whole read of the inputs (#1264) | `train/snapshot.mjs` (`sources.inputs.read_at`) | file | one ISO time, apart from `train-inputs.json`, which is rewritten only on a change and compared whole |
| `dispatch-paused.json` | `dispatch.sh --pause` / `--resume`; the health check's own hold (#948) | `train/dispatch.sh` in bash, `train/dispatch.mjs`, `train/conductor-start.mjs` | file | its being there is the fact, and bash reads it with `[ -e ]`; a hold of the health check's starts `{"owner":"health"`, which bash reads with one `grep` |
| `dispatch-pause.lock` | `dispatch.sh --pause` / `--resume` and the health check, through `lib/lock.mjs` | the same | file | a kernel lock around each change of the pause, so an owner's pause and the health check's hold never overwrite each other (#948) |
| `health.json` | `train/update-health.mjs` | the same | file | the last check's verdict, its hold's token, and the version that had its one push (#948) |
| `dispatch-lock.json` | `train/dispatch.mjs`: made with `wx` when the tick starts a train, removed at its end or by `--unlock` | the dispatcher, `files.mjs --what-runs` and `--move-state` | file | never read, changed and written back: an exclusive create, so two starts cannot both take it, then a removal; its being there is the fact the move reads |
| `dispatch-tick.lock` | `train/dispatch.sh` and `train/dispatch-cron.mjs`, through `lib/lock.mjs`; `train/activate.mjs` outside a tick | the same, `files.mjs` | file | a kernel lock held for a whole tick and freed when its holder dies, on Linux and, through `lib/lock.mjs` (#188), on macOS; a `state.db` transaction held that long would stop every other writer of `state.db`, the usage cache's among them |
| `activation.lock`, the root's only | `train/activate.mjs`, and every installer of the shared units, hook and pointers (below) | the same; a caller refused it reads its holder's note | file | a kernel lock as the tick's, the machine's one activation at a time (#933); its holder's note is its content, written once held and emptied before it is let go (#1163) |
| `activation.json` | `train/activate.mjs`, by rename, under its lock; the bootstrap's baseline, by `update-migrate.mjs --machine` outside any activation (#935) | `readActivation` (#934); the session hook's copy, with `fs` alone (#935) | file | the controller writes it, the machine step only where it names no release; a reader never sees half of it |
| `candidate/` | `train/activate.mjs` | the controller's own checks | a git worktree | made and removed by one activation, whatever it ends with |
| `release-<owner>-<repo>-<target>-<digest>.lock`, the root's only | `train/release-lock.mjs`, for the release queue (#2824) | the same | file | a kernel lock as the tick's, one release at a time into one branch of one repository; an empty file stays for each branch once released into, since removing a lock file would let two holders in |
| `release-….lock.json` | the same, under that lock | the same: the wait's line | file | the note of who holds the lock (PR, folder, since, pid), written and removed by the holder alone, so no write is lost; a killed run's is read as ended |
| `release.lock`, the root's only | each release queue, shared; one older than #2824 exclusively | the same; `files.mjs --what-runs` and `--move-state` | file | the machine's kernel lock that a release runs; `--move-state` moves it last, as one inode |
| `release.lock.json` | the queue of a release older than #2824 alone | `train/release-lock.mjs`, while that queue holds the lock | file | that queue's note; one left behind is ignored |
| `snapshot.json` | `train/snapshot.mjs` | the pollers (`train/watch/train-follow.mjs`, `train-status-brief.mjs`) | file | a rendering for the pollers, a file by design |
| `usage-cache.json` | `train/usage.mjs`, under `sqlite` beside the row `usage-cache` | `train/usage.mjs` | file, and under `sqlite` the row too | every deployment of the machine reads it, whichever store it chose and from whichever system (#365) |
| `gh-limit/` | `lib/code-host/github/gh/limit.mjs`, one file per host, resource and account, the App's apart from the person's (#2960), by rename (#2288); beside them `rest-turns-<UTC day>.jsonl`, a line a call REST answered once GraphQL had not, appended, kept 30 days (#2289) | the health tool (`train/status/health-view.mjs`) | files | one file per limit, so two tools refused at once never rewrite one file; the turns appended, so two tools never lose one |
| `gate-waits/` | `train/gate-row.mjs`, one file per car's wait | `train/gate-row.mjs` | files | one file per car, made with `wx` and removed by that car's gate |
| `lane-briefs/` | `train/brief-check.mjs --write`, on a clean check (#2340) | the conductor, after a reboot cleared its scratchpad | files | `<version>/<car>/body.md` and `brief.md`, the last clean ones; the uninstall keeps them |
| `journal.db`, `-wal`, `-shm` | `quality/journal.mjs` | the journal's readers | SQLite | the journal, in the deployment's state folder ([The SQLite journal](sqlite-journal.md)) |
| `upgrade.lock`, the root's only | `train/upgrade.mjs`, and each step it starts, which inherits it | the same; `uninstall.mjs` | file | a kernel lock, the machine's one `rt upgrade` at a time (#2675); its holder's note is its content, as `activation.lock`'s |
| `upgrade.log` | the steps of `train/upgrade.mjs`, each for its deployment | `readUpgrade()`'s readers, by the path in the record | file | a log, started again with each update and appended when one goes on (#2675) |
| `upgrade-run.log`, the root's only | a run a server started (`train/upgrade-start.mjs`) | a person | file | the last such run's own lines (#2675) |
| `state.db`, `-wal`, `-shm` | `lib/state-db.mjs` | its tenants | SQLite | this page |
| `leases.db`, `-wal`, `-shm` | `train/lease.mjs` | `train/lease.mjs` | SQLite | above |
| `deployments/` | every named deployment | | folders | each named deployment's own state folder |
| `ui-settings.json`, the root's only | `train/watch/ui-settings.mjs`: its command and the train pane's switch (#1645, #1651) | the status line (`train/watch/trains-line.mjs`), `train/notify.mjs`, `train/notify.sh` in bash with one `grep`, the watchdog's installed copy | file | the plugin's machine-wide settings, `status_line` and `notifications`, read by bash and by a copy that imports nothing; not in `OWN_STATE`, as it is no deployment's |

A next tenant moves when the cars that change it this week have landed: its writer takes `changeState`, the first
read imports its file once, and its row in this table says `sqlite`.

## The activation controller (#933)

A machine runs a new release only once the release has been prepared, migrated and validated beside the installed one,
then switched to whole, or not at all (Discussion #921, row 9(b)). `train/activate.mjs` does it for one deployment's
dispatcher worktree; the tick and `update.mjs` call it (#934), and SessionStart moves the primary checkout only to the
release it recorded (#935).

**Its entry points:**

- `activate({ caller, inTick, run, home, deployment, env, now })` returns `{ code, state, caller, version, sha, from,
  step, why, health, did, left, lines }`, `health` the check's `{ verdict, line, paused }` after an activation (below). `caller` is `tick`, `update` or `check`; `inTick` says the caller holds the tick's
  lock already, as `dispatch.sh --tick` does. `state` is `activated`, `current`, `failed`, `busy` or `none` (no
  dispatcher worktree here); `left` is what the machine step left for a person.
- `readActivation(home, deployment)` returns the record below, or null.
- `node train/activate.mjs --tick | --check` (`rational-trains/train/activate.mjs` in a product's copy): `--tick` from
  inside `dispatch.sh`'s lock, `--check` anywhere else. Its lines, then one JSON line; exit 0 activated or current, 1 a
  step failed (the installed release kept), 2 usage, 3 something runs. **`--check` activates**: it is a tick's
  activation run by hand, never a look (on 2026-11-15 a conductor ran it to look, and it activated 0.7.28, #1163);
  to look, `rt-version.mjs` or `tw` reads the versions and `health` the last tick.

**Who runs beside it:** nothing that changes the same things.

- Outside a tick it takes the deployment's `dispatch-tick.lock` itself, without waiting (held: exit 3, "a dispatcher's
  tick runs"), so a tick skips and `dispatch.sh --start` refuses while it runs. A tick's call uses the tick's own lock.
- A train in `dispatch-lock.json` activates nothing (exit 3): a train keeps the versions it started on, and the tick runs
  the installed release until it ends (D1 of #961). It is read before the machine's lock, so a deployment whose train
  runs never holds that lock from the others (#1101). The tick that frees the lock kicks the next tick, whose
  activation runs before the next train starts (#1781,
  [Which code a tick runs](train-dispatcher.md#which-code-a-tick-runs)).
- Then the machine's `activation.lock` in the state root, held through the snapshot, the install, the record, the
  plugin's refresh and any rollback; the release's health check (minutes, longer while the usage endpoint answers 429)
  runs once it is let go, under the tick's lock alone (#1163). A tick waits up to 5 minutes for it (`TICK_WAIT_MS`),
  since every deployment's cron line starts in the same second and one that activates nothing holds it for seconds
  (#1101); every other caller takes it without waiting. Still held after the wait, or at once: exit 3, "an activation
  runs" (a tick's line adds how long it waited), then its holder: `held by <caller> of <deployment> (pid <n>) since
  <time>`, from the note below, or that it is unnamed.
- **The holder's note** (#1163): each holder writes `{ caller, deployment, pid, since }` into `activation.lock` itself
  once it holds it (`markHeld` in `lib/lock.mjs`), and empties it before it lets go, so no other file is made, moved or
  left by an uninstall. `caller` is `the activation (<caller>)` for this controller, the script and its first flag for
  an installer (`update-migrate.mjs --machine`). A note whose pid has ended (a holder killed) names nobody, and so does
  an empty one (a release before #1163, or a holder taking the lock that instant).
- After `DISPATCH_BUSY_PUSH_AFTER` ticks in a row lost the lock (3), the health tool's `activation_lock` finding turns
  red and is told once, a row, and a push where the machine's notifications level lets `action` through (`train/health-told.mjs`, #1545, #1651), keyed on the first tick, so holders named otherwise tick by
  tick are one incident; `tw` marks the release that waits (`⏳ <version> waits: …`,
  [the versions line](train-dispatcher.md)).
- No step under the lock runs a Cloud Build: the shared Gemini job's deploy is `update.mjs`'s, after `activate()` has
  let go (`update-177.test.mjs` pins it).
- Every installer of the machine's shared units, hook and pointers holds `activation.lock` too, or says an activation
  runs: `train/machine.mjs --watchdog` and `--tw`, `train/update-migrate.mjs --machine`, `lib/skills.mjs --pointers`,
  `lib/session-hook-install.mjs --install`, and the tick's pointer and hook steps. A child of a holder is passed
  `--held` and takes nothing again. Where `flock` cannot run, no activation can either, and an installer goes on as before.

**Its steps**, each the name a failure records:

1. `fetch`: the worktree detached and clean (as a tick requires), `origin/main` fetched, and the system's version at it:
   the release `rational-trains.pin` names, `rational-trains/VERSION` in a product's copy, `VERSION` at the factory's root. The installed commit is `current`. A
   new commit with the same version (a product's settings change) goes through every step, with an empty range, so no
   migration runs twice. The range starts where an update left it open, else at the ledger's last migrated release, else
   at the installed one; never at the target.
2. `candidate`: `git worktree add --detach <state folder>/candidate <commit>`, an earlier one of its own removed first.
3. `lay`: where that commit pins its release, the release laid in the candidate and checked, fetched first where it is not
   installed ([below](#a-pinned-product-2762)). Nothing live has changed yet: a rollback's settings are put back after it.
4. `names`: the candidate's `lib/settings.mjs --names` recorded as pending, as `update.mjs` records them (#560); a
   pending file an open update wrote for a newer release stays as it is (#998).
5. `runtime`: the candidate's Node floor and SQLite check.
6. `prepare`: the candidate's `update-migrate.mjs --prepare --stage <dir>` applies the due settings migrations to copies
   (the env file's in the candidate, whose loader reads it there; the machine files' in `<dir>/local`, its
   `RT_LOCAL_SETTINGS_DIR`) and records them in a private copy of the ledger. It writes no live file, unit, hook or
   pointer, and refuses a machine step its copy does not have. Each staged file it names carries `was`, the sha256 of
   the live bytes its one read copied (null for a ledger not there), #998.
7. `check`: the candidate's deployment check on that view against the installed one's on the live files; an item red now
   and not before blocks (`settingsStep`).
8. `smoke`: the candidate's `ci/system-smoke.mjs` on that view.
9. `switch`: every staged file's live one held to its `was`, a file changed since the staging read it stopping the
   switch (its staged copy would undo the change, #998); then a snapshot of every live file the install may change
   (the staged files as the staging read them, the ledger, the pending names, the watchdog's copies and units, the
   session hook's copy and each Claude folder's `settings.json`), then the worktree moved to the commit, with the release
   it pins.
10. `install`: the staged files and ledger made live, then the release's own `update-migrate.mjs --machine --held`: its
   machine steps (the staged settings are already in the ledger), the journal's tables and views, the watchdog, the
   state, the skill pointers and the hook, then **the review rounds' import and activation** (#1745,
   `cloud-reviewer/car-report.mjs --machine-rounds`): this host's rounds files imported while no import of them is
   recorded, then each file's rounds the journal lacks written to it (#1794: a round saved before the activation, or
   by an older release after a rollback, is never replaced by a journal that never had it; a write that fails leaves
   the activation for the next step), then the journal made their authority while no activation is, each a no-op once
   done, within what is left of the 300 seconds the activation gives this step, less 15 (#1775: a slow first import is
   stopped, or with under 25 seconds left not started, and is a `left` line, never a rollback; the rows it wrote
   stay). It runs only into
   a release of 0.7.41 or later, whose reports read the rounds from the journal, and only once the rest of the step
   passed, so an install that fails never leaves the journal their authority under a release that writes them to
   files alone (a later step's failure, the record's write, is the window left). A journal step it could not apply is a `left` line, never a failure (D2), and the next activation
   tries it again.
   Then the ledger's migrated release, and the pending names cleared, unless they name a newer release; an updater's
   activation leaves them to the updater, which clears them once its own reads of the settings are done (#1041).
11. `record`: `<state folder>/activation.json`, `{ version, sha, at, caller }`, by rename.

**The schedule moves with it** (#2765): the activation that brings a [pin](../glossary.md#pin) moves the schedule's line to `rt tick`, and a
rollback below 0.8.11 writes the script's line back. Where `~/.local/bin` holds no launcher, or another program of its name, or the
launcher finds no Node on the schedule's own `PATH`, the script's line stays and the activation names the step
([The schedule follows what the worktree holds](train-dispatcher.md#the-schedule-follows-what-the-worktree-holds-2765)).

**A failure at any step** keeps the installed release: the worktree back at its commit, every snapshot file as it was (one
the new release added removed), and, once the install began, the installed release's own `machine.mjs --watchdog`,
`skills.mjs --pointers` and `session-hook-install.mjs --install` run again. The hook's copy is put back from the
snapshot first, since that installer never replaces a newer copy; a `settings.json` only while the hook's entry is all
that changed in it, else `NOT put back` names it and it stays as it is (#998). The record keeps its last good fields and
gains `failed: { version, sha, step, why, at }`. With no good record yet, the installed release is adopted as one only
where the ledger says its machine step passed, never the fetched target. The journal's additive changes stay (D2), and
so does what a migration's own machine step moved (a folder renamed). The candidate is removed either way.

**An unfinished activation** (#2800) is one whose way back failed too: the worktree stands at the new commit, with the old release's files.
That commit being `main`'s proves nothing, so the record keeps `unfinished: { version, sha, step, why, at, from, migrated, commands }` beside
`failed`: `from` is the release the way back led to, `migrated` the ledger's release at that moment, `commands` the way back by hand.

- **The next activation runs it again**, from `from` to what `main` holds then, whoever calls it, and never answers `current`. If it fails and the
  way back is free now, the worktree is back at `from` and its installers run.
- **A worktree already back at `from`** (the release there could not be laid, or a person ran the first command alone) has that way back tried again first,
  its installers too. Where it still does not end, the mark stays, and `main` being at that commit is no `current` either.
- **An attempt that fails before the switch keeps the mark**, and prints the commands again. One that could not read its target (a failed
  fetch) keeps `failed` as well.
- **The mark goes** with an activation that ends, with a way back that ends, or once the ledger says that a machine step run by hand passed for that
  release. A record from an earlier release has no mark; there, `failed` naming the worktree's commit is read as one, `from` being the last good
  release, or with none on record the commit the worktree's reflog has before this one.

### A pinned product (#2762)

In a product on a [pin](../glossary.md#pin) the release is [laid](../glossary.md#lay) in each checkout, and git ignores the folder. So git alone
cannot move the dispatcher's worktree. It deletes the folder on
the way from a copy to a pin, changes nothing in it between two pins, and leaves the laid files behind on the way back to a copy.

**Each move takes the folder with the commit** (`moveLaid()` in `lib/lay-worktree.mjs`; the activation's side is `train/activate-lay.mjs`):

| From → to | What happens |
|---|---|
| a copy → a pin | the checkout, which takes the copy out, then the release is laid |
| a pin → another pin | the checkout, then the files that differ are laid |
| a pin → a copy | the laid folder is set aside, then the checkout, which brings the copy; the folder set aside is removed |
| a copy → a copy | the checkout alone, as ever |

- **A move that fails**, at the checkout or at the lay, puts back the commit and the release the worktree had.
- **A later failure**, in the machine step or at the record, moves the worktree back the same way, then restores the files and runs the
  previous release's own installers. Where that release cannot be laid again, the worktree stays on the new one, whole, so a tick
  still has code to run, and the activation is unfinished (above). The line `the dispatcher's worktree is NOT back at …` says why and gives the commands: a local
  change is set aside with `git stash`, never discarded. The files are restored all the same, and no installer runs over them: the worktree's are the new release's,
  so the line `NOT laid again` gives the previous ones to run once it is back.
- **A release that cannot be laid stops at the candidate**: one that is not installed and cannot be fetched, one whose
  `manifest.json` is not the pin's, or a commit whose `.gitignore` lacks the line `/rational-trains/`. None of its code has run and
  the installed release stays.
- **A commit that holds the pin and still tracks `rational-trains/`** is refused at `fetch`, with both named: take one of them out on `main`.
  A machine already on such a commit (a controller from before #2762 activated it) moves on from it, and a failure goes back to it by git
  alone, since no release is laid over a tracked folder.
- **A laid folder that was edited or deleted heals.** Each activation first holds the installed release's folder to its pin and lays
  it again where it differs, naming the files. Where the release is current and that fails, the activation has failed at `lay`. Where a newer
  commit waits, it is a line, and the activation goes on to that commit.

**The first move to a pin needs 0.8.11 on the machine.** The controller that is installed activates the next commit, so only one of 0.8.11 or
later can take a product from its copy to a pin. An older one finds no system in that commit, fails at `reading origin/main` on every tick
and keeps its release until a person runs `rt upgrade` on that machine. No update makes that move yet. The one that will is to refuse
while this machine's dispatcher is older than 0.8.11.

**The health check after it** (#948). Once the record is written and the candidate removed, the controller runs the
activated release's own `train/update-health.mjs --worktree <dispatcher's worktree>` (none in a release from before it:
no check). From that worktree it runs `ci/system-smoke.mjs --root`, `train/dispatch.mjs --dry-run --health` and the gate's
`--check` (`DISPATCH_GATE` where it is set), the gate passing on GO or WAIT: a WAIT on the usage window is no broken
release. Each failure is classified first:

- **unknown**: the output names a network error (a failed fetch, DNS, a refused or reset connection, a timeout, a 5xx,
  the usage endpoint unreachable), or the check timed out. Nothing paused, nothing pushed, one line; a hold the check
  took earlier stands, and the line says so. While `health.json` keeps an unknown verdict for the installed commit under
  its own hold, each activation that finds the release current runs the check again (#1046).
- **failed**: any other failure, run once more 60 s later; failed twice, the dispatcher is held
  (`dispatch-paused.json` as `{ owner: "health", token, at, reason: "health: <check> after v<version>" }`) and one push
  goes through the release's `train/notify.sh`, at most one per version (`health.json` keeps the version pushed).

An owner's pause is never overwritten: the failure is then recorded beside it (`paused: owner`), the pause kept byte for
byte. Every change of the pause, `--pause`, `--resume`, the hold and its release, takes `dispatch-pause.lock`, so one
made while a check runs is the one the check reads at its end. The next check that passes removes only the hold whose
token `health.json` names; an owner's pause put over it stays. **A hold does not stop activation**: `dispatch.sh`
skips the activation only under an owner's pause, so the tick still activates a newer (fixed) release under a hold,
and that release's passing check lifts it. The tick starts no train while either holds; `dispatch.mjs --dry-run` looks
past the hold, and with `--health` past an owner's pause too, so the check after it still reads the signal; with
`--health` a signal that could not be read (`error`, `inconsistent`) exits 1, its reason on the line (#1046). The checks
take no lock: the commit, the version and the hold's token are read before and after them, and a result whose state
changed meanwhile is dropped (`health: dropped, …`), nothing kept, journalled or paused. The verdict never rolls the release back: it is a line
after the activation's own, the `health` field of the result and the JSON line, and a `deployment_health` row (the
deployment, the release's version and commit, the activation's `at` and `caller` where the record names that commit,
the verdict, the check, what it did to the pause and the push; `train_issue` NULL, as no train runs under an
activation). `update.mjs` reads it from the activation; on the updater's path from before the controller, it runs the
check itself after `keepMigrated`. SessionStart activates nothing, so it runs no check.

**Both layouts:** every tool is read from its own checkout's system folder (`systemFolderOf`, `ci/system-smoke.mjs`):
`rational-trains/` in a product's copy, the root in the factory's own checkout, whose smoke runs its checks in place
rather than as a blank product's.

**SessionStart moves the primary only to an activated release** (#935). The session hook resolves `origin/main` once,
after its fetch, reads the deployment's `activation.json` once, and merges that very commit only where the record names it
as the release activated last; a different commit stays, whatever its version, with origin/main's `CLAUDE.md` and
`AGENTS.md` in the session's context:

- not activated yet: `origin/main brings Rational Trains <version> at <commit>, not activated on this machine yet: the
  dispatcher's next tick activates it`;
- its activation failed: the same, naming the step the record's `failed` names, and the command that runs the controller
  again (`node rational-trains/train/update.mjs --machine` in a product with a committed copy, `rt upgrade` in a pinned one,
  `node train/activate.mjs --check` in the factory's own checkout);
- the record missing, unreadable or not the controller's: no move, that command named, and exit 0 with one JSON line.

The record gates only a commit that carries the controller (`train/activate.mjs` in its system folder, as
`controlled()` in `train/dispatch-cron.mjs` reads `HEAD`): the machine has one hook copy, the newest deployment's, and a
deployment still on a release before 0.7.24 writes no record, so its primary moves as it did before 0.7.24 (#998). A
git that does not answer whether the commit carries it counts as one that does, and so does a commit with a `rational-trains.pin`,
whether or not that file reads: every release a pin can name has the controller.

The hook's copy keeps its files: it reads the record with `fs` and `JSON.parse`, never the controller. **The bootstrap's
baseline:** a machine step run outside any activation (`update-migrate.mjs --machine` without `--held`, as 0.7.23's
updater runs 0.7.24's) records the release it installed, its own `VERSION` and its checkout's `HEAD`, never the fetched
`origin/main`, once its watchdog is laid and before it lays the hook, and only where the record names no release. An
activation's own machine step is `--held` and records nothing: only the controller's last step does.

0.7.24 itself arrives the old way, by 0.7.23's code (D3 of #961); from it on, the tick, `update.mjs --machine` and
`dispatch.sh --install` move the worktree only through the controller (#934:
[Which code a tick runs](train-dispatcher.md#which-code-a-tick-runs)), so it guards every update from 0.7.25 on.

### The release SessionStart lays (#2764)

Git ignores a pinned product's `rational-trains/`, so a move of the primary checkout deletes the committed copy, or leaves the release
of the pin before, and a new worktree has no such folder. The session hook has the release laid, as `sh ~/.local/bin/rt lay --root <checkout>`:

- **After a move**, in the primary, before the after-move command and the plugin's refresh start, since both may run its tools.
- **With no move**, in the primary.
- **In the worktree the session starts in**, each time.

It lays only where the repository says `RT_PRIMARY_FOLLOWS_MAIN=yes`, as it moves only there; elsewhere `rt tick` and any `rt` command
lay it. A folder that is right adds nothing to the line; one that was laid is named with its release, and an edit it replaced by its file.

| What it finds | What it does |
|---|---|
| the folder is right | nothing, whether or not the release is still installed |
| it is missing or differs, and the release is installed | lays it with `--no-fetch`, within what is left of the hook's 60 seconds, 20 at most |
| the release is not installed, or the time ran out | starts the command detached, now with the download, its output in `primary-after-move.log`, and says that the folder follows in the background |
| no launcher in `~/.local/bin` | says so, with the command that installs it |
| the lay fails | says why, in `rt lay`'s own words |

In the last three rows, after a move, the after-move command and the plugin's refresh are not started, and the line gives both commands
to run once the release is laid. The hook exits 0 in every row.

**Back to a committed copy.** A rollback on `main` is a new commit, so the hook takes it as any other. It sets the laid folder aside in
`.git/rt-laid-aside` before the merge, removes it once the merge is done, and puts it back where the merge refuses.

**The merge waits for no lay** (#2800). Where the primary or `origin/main` has a pin, the hook takes the lay's lock for the merge and gives it back
before its own lay. Where another process holds it, the primary stays, the line names the lock, and the next session tries again.

`train/catch-up.mjs` makes the same move and the same lay. Where the release is not laid yet it stops there, exit 1, before it restarts
the Factory Center or refreshes the plugin; run it again once the release is laid. With `--dry-run` it says what it would lay,
and where the run itself would stop.

## Where the hub runs from (#2676)

The machine has one Factory Center hub, a service that serves every deployment's page. Its unit, or its LaunchAgent, runs

`~/.local/share/rational-trains/versions/<version>/rational-trains/train/ops/hub.mjs`

where `<version>` is the newest release a live deployment here runs, not the newest installed. Where that one is not installed,
the hub runs from the dispatcher's worktree that runs it. `<stateRoot()>/factory-hub-service.json` records it:

| field | what it holds |
|---|---|
| `release` | the installed release the hub runs from |
| `deployment` | in its place, the deployment whose dispatcher worktree supplies the hub, `null` for the first one; every record from before #2676 has it |
| `hub`, `port`, `products` | the `hub.mjs` the unit starts, its port and its `--product` checkouts, which each move keeps |
| `legacy`, `detached` | a hand-made unit's file, kept until an activation's record; the detached hub the install stopped, for a rollback to start again |
| `at` | when it was written |

`hubStep()` of `train/machine.mjs` alone writes it for a move, and an uninstall of the deployment it names. Who calls it, and when:
[Operations center](operations-center.md), "Who moves it". An installed release that this record names must not be removed.

## The installed Node's link (#2671)

`bin/install.sh` lays each release's Node as `~/.local/share/rational-trains/runtimes/node-<version>/`, a folder an
update replaces. What has to outlive that folder names the Node by one link beside it:

`~/.local/share/rational-trains/node -> runtimes/node-<version>`

**Who moves it.** `bin/install.sh` alone, in two cases:

- **a full install**: to the Node of the newest installed release, whichever release that run lays;
- **`--link-node`**, which `rt upgrade` runs after a deployment's activation (#2675): to the Node of the newest release that is
  installed and that a deployment here runs, an older one than the newest installed too.

`--release-only`, which the background check, the launcher and `rt upgrade` fetch with, never moves it, and neither does an
update that failed. It is replaced by a rename, so no reader finds it missing. A machine with no official Node build
(musl) gets no link, and a folder or a file of that name stops the install before anything is laid.

**Who reads it.** Each takes the link only where `node/bin/node` is there; with no link, each does what it did
before, byte for byte.

| reader | what it does |
|---|---|
| `jobEnv()` (`lib/platform.mjs`) and `train/dispatch.sh` | `node/bin` right after `~/.local/bin` on a scheduled job's `PATH`; a test holds the two equal |
| `nodeCommand()` (`lib/platform.mjs`) | the link's Node where the running one is an installed runtime, else the running one: for the hub's unit, the push guard, the nightly line (its `PATH` too), the journal's pull and macOS's `jobEnv()` |
| `bin/rt-node` | starts a script on the link's Node, `node/bin` last on its children's `PATH`, so a product's command keeps the person's own Node; else on the `PATH`'s `node`; else exit 127 with the install line |
| the hub's unit (`train/machine.mjs`) | its `Environment=PATH=` is `jobEnv()`'s; its `ExecStart` runs the hub of an installed release ([Where the hub runs from](#where-the-hub-runs-from-2676)) |
| the deployment check's night Node | asks for `node` on the same `PATH` as the dispatcher |

**What starts through `bin/rt-node`**, since a host or a timer starts it with whatever `PATH` it has, each on the copy
beside it, through `sh`, so nothing depends on `~/.local/bin` or on a file's mode:

- the plugin's MCP server (`.mcp.json`), from the plugin's own folder;
- the session hook's two lines, from the hook's own copy (`~/.rational-trains/session-hook/bin/rt-node`);
- `train/watchdog.sh`, from its installed copy (`~/.local/lib/rt-train/[<deployment>/]rt-node.sh`), else its system folder's.

Both copies are laid by their installers, looked for by their checks and kept by the activation's snapshot. A hook line of the older form,
`node '…/lib/session-hook.mjs' …`, is found by its mark and replaced.

**A rollback to a release from before `bin/rt-node`.** That release's check wants its own hook line, and on macOS its own
`PATH` in the watchdog's LaunchAgent, so it reads both as newly red, though its machine step lays them back. The rollback's
settings check (`settingsStep`, `train/update-trial.mjs`) lets each pass only as its item's one lack, only on a rollback to such a
release, and only where this machine holds exactly what this release wrote: both hook lines in every Claude folder; the
LaunchAgent byte for byte, with the link's folder in its `PATH`. A missing hook, or any other difference, still stops it.

**An agent laid before the link**, on macOS: by an older release, or by this one before `install.sh` ran. The deployment check
reads a watchdog LaunchAgent that lacks only the link's folder as ⚠️ with the command that adds it, never ❌: an update's trial
would read a ❌ as a new one and stop, and its own machine step lays the agent again.

**The doctor's Node row** judges the Node that runs the doctor, then the one `bin/rt-node` finds, where it is another.

**A session a person starts, and its skills, call a bare `node`.** For them the installer prints one line, whenever
`~/.local/bin` or the link's `bin` is missing from `PATH`:

```sh
export PATH="$HOME/.local/bin:$PATH:$HOME/.local/share/rational-trains/node/bin"
```

Put it in the shell's profile and open a new shell **before** starting Claude Code, or another host, from it: a host
passes the `PATH` it was started with to every skill. The trains' conductors start through a login shell, which reads
`~/.profile` (or `~/.bash_profile`), not `~/.bashrc`. The Node's folder is last, so a `node` of the person's own stays first for their other
work; where that one is too old for the system, put the folder before `$PATH`.

## The machine's own names (#494)

The folders, units, socket and worktree the system makes on a machine carry its own short name, `rt-`, never a
product's (`MACHINE_NAMES`, `lib/settings.mjs`). A named deployment (`RT_DEPLOYMENT`) adds its name, as `named()`
does everywhere (#1636).

| what | the first deployment's | a named deployment's |
|---|---|---|
| the settings folder | `~/.config/rt-train/`: `dispatch.env`, `notify.env` (every deployment's), the telemetry salt and token | its `dispatch-<deployment>.env` in the same folder |
| the watchdog's copies | `~/.local/lib/rt-train/` | `~/.local/lib/rt-train/<deployment>/` |
| the watchdog's units | `rt-train-watchdog.service`, `.timer` | `rt-train-watchdog@<deployment>.timer`, from the template |
| the conductors' tmux socket | `rt-trains` | `rt-trains-<deployment>` |
| the dispatcher's worktree, beside the primary checkout | `rt-dispatcher` | `rt-dispatcher-<deployment>` |
| the installed Node's link | `~/.local/share/rational-trains/node` ([below](#the-installed-nodes-link-2671)) | the same one, the machine's |

Until 0.7.18 they were `OLD_MACHINE_NAMES.dir`, `OLD_MACHINE_NAMES.watchdog`, `OLD_MACHINE_NAMES.socket` and `OLD_MACHINE_NAMES.dispatcher`
(`OLD_MACHINE_NAMES`). **For one release every reader takes both names**, the new one first; #496 retires the old:

- **The settings folder, file by file** (`machinePath`): a file is read, and written, where it is, the new folder's
  first. A file never moves alone, so a new deployment's file or a telemetry salt made before the move sits beside
  the old folder's `notify.env` and both are read.
- **The socket, per session**: a conductor's session is looked for on both sockets, the dispatcher's lock's first
  when it names that train, and every later pane read, key, doorbell and close goes to the socket it was found on
  (`socketFor`, `train/conductor-pane.mjs`). A train an older dispatcher started runs on its old socket to its end;
  `train-watch` and its `-l` look at both.
- **The dispatcher's worktree**: a tick runs from either name (`dispatch.sh`), and its update step moves the one
  there. `dispatch.sh --install` makes the new one and moves the schedule's line, or the LaunchAgent, to it; the
  old worktree is left as it was, named with the command that removes it. Before that command it names what still
  runs there (#679, `lib/processes.mjs`: a process whose working directory, or a path argument, is in the old
  worktree; "not known" when the list cannot be read), with `kill <pid>` beside a doorbell whose train has arrived or
  closed, and says the watch command's new path. It stops nothing itself.
- **The deployment check** reads an item under the old names as ✅, its note naming the step that renames it: an
  update's trial runs the new copy's check on the machine before the move, and a ❌ there would be new and stop it.
- **`notify.sh`** reads `~/.config/rt-train/notify.env`, else the old folder's.

### The move: the update's machine step (0.7.18)

The 0.7.18 entry of `lib/update-migrations.mjs` runs the machine step `machine-names` (`train/update-migrate.mjs`),
once per deployment, as its ledger records:

1. `~/.config/<OLD_MACHINE_NAMES.dir>` to `~/.config/rt-train` and `~/.local/lib/<OLD_MACHINE_NAMES.dir>` to `~/.local/lib/rt-train`, **a link
   left at each old name**: an older copy hard-codes `~/.config/<OLD_MACHINE_NAMES.dir>/notify.env`, and another deployment's
   units still run `~/.local/lib/<OLD_MACHINE_NAMES.dir>/<deployment>/watchdog.sh`. The first deployment to update moves them;
   the others find the link. A folder both names hold is merged: a name the new one lacks moves, and one both hold
   stays the new one's, in the settings folder only when the two files are the same; two different files stop the
   step with nothing moved, naming them.
2. This deployment's own files: a `WATCHDOG_NOTIFY_CMD` exactly as the wizard wrote it
   (`~/.local/lib/<OLD_MACHINE_NAMES.dir>/[<deployment>/]notify.sh`) takes the new folder; any other command is the operator's
   and stays.
3. Then the watchdog, by the new copy's own `train/machine.mjs`: its new timer enabled first, then this deployment's
   old timer disabled and its old units removed; a named deployment's shared template goes with the last instance
   still enabled, so another deployment's watchdog runs on.

The system's own deployment has no copy for an update to move, so its machine step is
`RT_DEPLOYMENT=rational-trains node train/update-migrate.mjs --machine` from its checkout (#678,
[updating.md](updating.md#what-an-update-migrates)); a product's deployment gets it from `update.mjs`.

**Left to the owner**, the release's manual tail: `dispatch.sh --install` from each deployment's checkout, then
`git worktree remove` of the old worktree once its last tick has ended. The links stay until #496.
