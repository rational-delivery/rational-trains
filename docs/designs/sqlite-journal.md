# The SQLite journal

> **Status:** built · **Issue:** #216

An installation without Google Cloud keeps its journal in SQLite, on the machine, and runs everything
locally. This page says where the file lives, how its tables are made from `quality/schema/`, what Node and
SQLite it needs, how `quality/journal.mjs` writes and reads it (#216), and what never goes in it. The views'
SQLite twins (#217) stand on it; until they land a read of a view finds no table.

## What replaced E1 and E4

Rational Trains anywhere (the first product's page `rational-trains-anywhere.md`)
(2026-10-29) still says E1, "the station is the only writer", and E4, "BigQuery is a sink". The cars of the
SQLite trains cite that page for E3 (the store's settings), so this section says where E1 and E4 stand now.

Decision 5 of [#17](https://github.com/omicron-soft/rational-trains/issues/17), corrected on 2026-11-18 (the owner:
"SQLite в любом случае ставится, BigQuery — опционален"), replaces the older "either SQLite or BigQuery, never a
sink of the other".

- **SQLite always, BigQuery optional.** Every installation has a SQLite journal: the store itself, or the
  local copy the pull keeps. `writeStore()` of `quality/journal.mjs`
  is the one store rows are written to, chosen by `RT_GCP_PROJECT` (#216): `none` is SQLite, a project or unset is
  BigQuery. No row is written to both: there is no dual write.
- **The read store is local while it is fresh.** `readStore()` is SQLite where SQLite is the write store, or once the
  pull has bootstrapped every pulled table from this installation's source (`pullReady()`, read from `_synced`) and
  the copy's `syncedAt()` is within `STALE_MS`; otherwise it is BigQuery (#1486). A reader whose answer must hold its
  own or another writer's newest row passes `{ from: 'write' }`.
- **The pull now (#1335).** With BigQuery, `quality/journal-pull.mjs` copies its base tables into the local copy: the
  26 of `pulledTables()` (every journal table but `benchmark_runs` and `settings_snapshots`). A table with no complete
  copy from its source is loaded in full, then each pull reads it again from its oldest watermark less a 2-hour
  overlap and replaces that window; once a day it compares the per-day, per-repository counts and reads again the days
  that differ. A table partitioned on another column is bounded by the `MIN` of that column over the span read first,
  so no row is left out. A failed table never stops the others. The pull never writes a SQLite write store
  (`openMirror()` refuses it), by this process's switch or by the file's own marks (#1444): the local writer sets
  `_meta.written_here` in its rows' transaction, the pull's first use of a file sets `pulled_copy`, and a file with
  the writer's mark, or rows and no copy's mark, is refused (rows of `NOT_PULLED`, which no pull replaces, neither mark
  nor refuse a file) at the open and at every replace, so a journal that turns
  local while a pull runs leaves that run with its rows; the run's other targets are pulled, and it exits 1. A
  copy that carries both marks heals at the next pull instead
  ([A copy written here heals](#a-copy-written-here-heals-1474)).
- **No local write into a copy (#1474).** A process whose `RT_GCP_PROJECT=none` makes SQLite its write store never
  writes into a file that carries `pulled_copy`: `insertRows` refuses it in the rows' own transaction (`INTO_COPY`),
  and `journal.mjs` says where the none came from, "this process's environment" or the settings file and its line.
- **Who pulls.** `train/journal-pull-schedule.mjs --install` records the pull on this machine: one crontab entry per
  dataset, every `RT_JOURNAL_PULL_MIN` minutes (15; 5, 10, 15, 20 or 30), and its `--run` pulls every deployment here
  on that dataset under a per-dataset lock. Each deployment's record keeps the cadence it asks (`every`); the
  dataset's one entry runs at the shortest a live deployment here asks, and a record written before the setting
  asks 5 (#2261), so a deployment of an older release sharing the dataset is never pulled less often than it reads.
  Every table is read on every run: there is no unchanged-table skip yet (left for a probe on a real dataset).
- **Freshness (#1336).** `syncedAt()` is the oldest `synced_at` of the copy's pulled tables; `freshness()` marks a read
  of the copy stale past the one freshness limit, `staleMs()`: the cadence and 10 minutes for a pull's own run and the
  schedule's lateness (#2261), 25 minutes at the default 15, so a healthy schedule never reads stale. `readStore()`,
  the health view's `journal_pull` and the snapshot take the same limit. BigQuery read directly, or a journal written
  here, is never behind. A read sent to BigQuery past a stale copy keeps the copy's `synced_at`, is `stale: false`,
  and its `why` says "the local copy was last synced <at>, over 25 minutes ago: read from BigQuery" (#1486); the snapshot's
  `sources.journal` takes its staleness from `synced_at` only for a read of the copy, so such a read decides pushes.
- **The inbox with the sink next (step 2).** The station's inbox writing rows, and BigQuery fed from it, is the next
  step, not the state. Today the direct writers (`journal.mjs`'s `append`, and `quality/record.mjs`'s `record()` over
  it) stay, and the inbox's kinds stay as `lib/result-file.mjs` sets them (`KINDS`): `car-result` is `append` (the
  station appends its `car_events` rows, and nobody else writes them); `test-run`, `car-review` and `sweep-run` are
  `shadow` (written directly by their producers; the station only records each file in its ledger).
- **One writer per row.** Each row has one writer, which writes it to the write store once; the copy only receives.
- **Each machine its own local copy, BigQuery the shared truth.** A machine's copy is read there and never pushed;
  with BigQuery, what another machine sees is what BigQuery holds.
- **One station per deployment**, a rule: two stations on one deployment's inbox are not supported.

A later car that flips a kind to `append`, or retires a direct writer, says so here.

## A copy written here heals (#1474)

On 2026-11-21 one test run under `RT_GCP_PROJECT=none` wrote its rows into this deployment's copy, and the pull
refused that copy for eight hours until a person moved it. Now the next pull heals it, with no step left to a person:

- **What it heals.** Only a file with both `pulled_copy` and `written_here` (`setAsideCopy`, through `journal.mjs`'s
  `healMirror`). A journal written here that was never a copy is refused as before.
- **Its rows kept, the WAL's too.** `VACUUM INTO` copies the whole file, the committed rows still in its WAL with
  it, to `<file>.written-<written_here>` (then `-1`, `-2`, … when taken): a file with no WAL of its own, so no `-wal`
  or `-shm` is ever paired with another file. It is made as `.part` and renamed, so a cut-short copy is never taken
  for a whole one.
- **The copy emptied in place.** Under the write lock, and only while every pulled table still has the count the
  aside holds (counts alone: `VACUUM` may renumber rowids, and while `written_here` holds no pull deletes a row, so
  a change is a row that came), its pulled tables, `_synced`, `_inserts` and the `written_here` mark are deleted in
  one transaction; `pulled_copy` stays. A row that came meanwhile, a lock not taken, or a stop at any step leaves
  it as it was, the pull says why, and the next pull tries again; a refusal under the lock removes its own aside,
  which the untouched copy makes redundant.
- **No file is replaced.** Every connection to the copy, in this process (both caches, `openDatabase`'s and
  `openJournal`'s) or any other, holds the same file and sees the emptied tables at its next read, as SQLite's own
  locking orders it: nothing has to be reopened. Until the run lays the tables again `pullReady()` is false, so
  readers read BigQuery.
- **Said where.** The run logs `HEAL  journal <file>: a copy written here since <at>, set aside whole as <aside> (N
  rows, M newer than the pull's watermarks), and laid again from BigQuery`, and lays the copy in full in the same run.

**Where that run's none came from.** The #1420 lane ran `RT_GCP_PROJECT=none ci/cloud-test.sh` on a deployment
whose journal is BigQuery, to keep its car's "never run against the real project" (#1425, 00:44Z): a run on this
machine, as `instructions/cloud-tests.md` describes. The none was the process environment's, so `record-event.mjs`
(`tests_start`), the run's report writer and `write-test-run.mjs --cache` (`tests_end`, the wrapper row) all took
SQLite, the deployment's state folder under the real `HOME`: the pull's copy. Now `cloud-test.sh` and `local-run.sh`
run those recorders without a none the deployment's own files do not say, so the rows go to BigQuery once
(`local-run.sh` writes the report's rows on the host for either runner, `RUN_JOURNAL=host`), and a deployment whose
files say none keeps its local journal as before.

## Where the file lives

`journal.db` in the deployment's state folder (`stateDir()` of `lib/files.mjs`): `~/.rational-trains/journal.db`
for the first deployment, `~/.rational-trains/deployments/<name>/journal.db` for a named one, so each
installation has its own store. `journalFile()` in `quality/sqlite-schema.mjs` builds the path.

- **Local disk only.** `openDatabase()` refuses a file on a Windows drive under WSL (`/mnt/<letter>/…`): SQLite's
  locks are not reliable there (E3). A network drive is the person's to avoid; nothing can tell one apart.
- **WAL, a 10-second busy timeout, `synchronous=NORMAL`**, set on every open, and the parent folder made. One
  connection per file per process; every `':memory:'` is a database of its own.
- **`--move-state` carries it** (`lib/files.mjs`, `OWN_STATE`): `journal.db`, `journal.db-wal` and
  `journal.db-shm` move from `~/.gstack` with the rest of the state, a link left at each old name. The move
  runs with the tick and release locks held, so nothing is writing; a `-wal` a crashed writer left behind moves
  with its database, and its rows are there in the new root.

## Node and SQLite

`lib/sqlite.mjs` loads `node:sqlite` on the first `openDatabase()` call, never at import: the Gemini job's image
and the probe's run Node 22 and import `journal.mjs`, and a child that only imports the modules does not load
it. It refuses, in one sentence naming Node 24 LTS, when:

- `node:sqlite` is missing (Node before 22.13 without `--experimental-sqlite`);
- `DatabaseSync.prototype.aggregate` or `StatementSync.prototype.columns` is missing (#215's functions and #216's
  reads need both);
- `sqlite_version()` is below **3.48**, the first with the native `if()`, `concat()` and `string_agg()` the ported
  SQL calls. The check reads SQLite's own version, never Node's: a Homebrew Node on macOS may link Homebrew's
  SQLite.

Node 24 still prints `ExperimentalWarning: SQLite is an experimental feature and might change at any time` on
the first load. The loader drops that one warning, during the load only; every other warning passes.

**A SQLite newer than CI's is untested, not ok** (#664). `TESTED_SQLITE` (**3.54**, Node 26.13's) is the newest
SQLite the macOS smoke reads the views on; it runs on Node 24 and Node 26 (named, never `current`, which picked
a Node 27 alpha), and on every change to
the loader, the journal's modules, the twins and their tests. A newer one is never refused: `untestedSqlite()`
names it, the update's runtime line reads `runtime: untested (…; SQLite 3.55.0 is newer than 3.54, the newest the
journal's views are tested on)`, and the deployment check's "the journal opens" is ⚠️ with the same words, for
this shell's Node or the night's. A release older than #664 names none, and its line reads ok, as before.

## The tables

`node rational-trains/quality/sqlite-schema.mjs --tables [--file <path>]` is `setup.sh --tables` for SQLite: one
`OK    table <name> created` or `(schema up to date)` line per table (`(columns added: …)` when it added
some), the file `journalFile()` unless `--file` names one. `ensureTables(db)` does it in one `BEGIN IMMEDIATE`
transaction and returns `{ created, added }`; run again, both are empty.

- **One table per schema file**, its columns in the file's order. A field a table lacks is added by
  `ALTER TABLE … ADD COLUMN`, nullable and at the table's end, as `bq update` adds one.
- **No column is `NOT NULL`.** #216's writer checks `REQUIRED`, so a schema that relaxes a column (as #945 did
  twice) needs no rebuild.
- **Indexes from `setup.sh`'s `table` lines** (`INDEXES`): `<table>_at` on the partition column, and
  `<table>_by` on the clustering columns then the partition column. A schema file with no line is refused, as
  `setup.sh` never creates it.
- **Two tables of its own:** `_inserts(tbl, id, at)`, #216's insert-id window, and `_meta(key, value)`, whose
  `views` row is the hash of the twins in place (#217), and whose `written_here` and `pulled_copy` rows tell a journal
  written here from a pulled copy (#1444).

**The type map** (`TYPES`). Each declared type is chosen for SQLite's affinity and so that
`StatementSync.columns()` tells a reader the BigQuery type:

| BigQuery | declared | stored |
|---|---|---|
| `STRING` | `TEXT` | text; never `STRING`, whose affinity is NUMERIC and turns `'0042'` into 42 |
| `INTEGER`, `INT64` | `INTEGER` | integer |
| `FLOAT`, `FLOAT64` | `REAL` | real |
| `NUMERIC` | `NUMERIC` | number |
| `BOOL`, `BOOLEAN` | `BOOL` | 0 or 1 |
| `TIMESTAMP` | `TIMESTAMP` | epoch seconds as a number, so a value reads back as BigQuery's REST answer gives it, which every `bqMs()` reader takes |
| a `REPEATED` field | `TEXT_ARRAY` | a JSON array as text |

Any other type (a `RECORD`, a `GEOGRAPHY`) is refused, and the transaction leaves no table behind.

## The adapter behind `journal.mjs` (#216)

`quality/sqlite-journal.mjs` is the second adapter behind `quality/journal.mjs`, and `journal.mjs` is its only
importer, as it is `bigquery.mjs`'s (`cloud-reviewer/test/journal-945.test.mjs` holds both).

### One switch, one store

- **`RT_GCP_PROJECT` chooses, and nothing else** (#210's key, decision 4 of #17): `none` is SQLite; a project is
  BigQuery; unset is BigQuery too, with today's probe and, when it finds no project, today's refusal. A cloud
  installation that loses its env fails loudly; it never turns local. `writeStore()` reads the value once per
  process and never probes for it.
- **One writer, one store** (decision 5): `journal.mjs` writes the store the switch names and no other. Changing
  the switch moves no rows, and nothing exports one store into the other.
- **The read store** (#1334): `readStore()` is SQLite where the switch says `none`, and also where the pull
  (#1335) has bootstrapped every table it copies (`pulledTables()`, all but `NOT_PULLED`) from this
  installation's `pullSource()` (project, dataset, repository and install): each a `_synced` row of that source
  with `bootstrapped_at` set. No journal file, no `_synced` table, one table missing or another source's rows, and
  reads take the write store, as Cloud Build, Cloud Run's probe and a fresh installation do. A copy past `STALE_MS`
  is read from BigQuery, re-checked at most once a minute (`RECHECK_MS`), one way (#1486): the pure core
  `readStoreOf()` keeps `sqlite` with the time it was checked, and once a process answers `bigquery` it never
  turns back, though the copy heals. An operation of several reads (the snapshot's tick, a status MCP answer, a
  bundle's journal rows, a `journal-sync.mjs` child's query and its freshness) runs inside `onOneStore()`: when the
  store turns during it, its rows are dropped and it runs again on BigQuery, its token taken afresh. A
  `querySync()` child that read BigQuery holds its parent there, and the parent's later children get
  `--from-bigquery`, so a copy that heals between them cannot switch them back.
  `query`, `readOnlyQuery`, `dryRun`, `tableRows` and `journalName` take `{ from: 'write' }` for a reader that
  must see the newest rows (the inbox ledger, the gate's previous pause, `train_inputs` without its file, the
  probe, the deployment check, the BigQuery-only views, the journal's install and view checks, the telemetry
  receiver, the replay selection), and for every reader that decides a write from what it reads (#1339): the
  manual steps and the close-out (`readJournal`'s `from`), the Done once, the Status moved with no board
  (`querySync`'s `from`), the car's costs and board fields, the collections' and backfills' "already recorded"
  checks. `benchmark_runs` is not pulled, so its report reads the write store too. A copy another deployment's
  scheduled run pulled has its tables and no views (the pull renders views for its own journal alone), so a
  read-only read (`readOnlyQuery`, the status MCP's) of a pulled copy that lacks the name it reads makes the copy
  ready with this process's own views, then reads it (#1341); a journal written here is never changed by a read.
- **The pull** (#1335): `node rational-trains/quality/journal-pull.mjs [--count]` copies every table of
  `pulledTables()` from BigQuery into the installation's journal, by `recorded_at` (`said_at` for `train_inputs`),
  never by the partition column. A table with no complete copy from this `pullSource()`, or one marked for a reload,
  is loaded in full, day spans of about 50,000 rows, and only its last span sets `bootstrapped_at`. Otherwise each
  pull reads from the table's watermark (its newest row, never past the pull's start) less a 2-hour overlap and
  **replaces** that window: the delete, the insert and the `_synced` row in one transaction, after the whole answer
  has come. A table partitioned on another column (`started_at`, `ts`, `gemini_runs.finished_at`) is pruned only
  below the oldest partition value the window holds, read first, so a row recorded now with an old event time is
  never left out. Once a day it counts rows per day and repository on both sides and reads the days that differ
  again, so a backfill outside the window lands. Rows go in past `_inserts`: BigQuery's own are past its dedupe.
  One read serves every target it is given, its rows split by `repo` as `ofRepo()` reads them for each target: every
  row of its stamp, two targets with one stamp each taking all of them (#1444), the first deployment's also the rows
  with none; the command pulls its own deployment. After `backfillRepo()` sets the NULL repos,
  `reloadMirror()` marks the touched tables of the first deployment's copy, which reload in full while reads stay
  local. A `RT_GCP_PROJECT=none` installation has nothing to pull. **Its schedule** (#1340):
  `train/journal-pull-schedule.mjs --install`, from the wizard's machine step and the 0.7.34 update, records the
  deployment's target and lays one entry per dataset per machine (cron or launchd, every 5 minutes) that runs
  `--run <project>.<dataset>`: under the dataset's lock, so runs never overlap, one `pull()` of every live
  deployment recorded on that dataset. The deployment check names a missing or broken entry. A removal (`--remove`, or the uninstall), or a reinstall on another dataset (#1445), hands the old dataset's entry to another live deployment's copy on it, or removes it with the last. Unchanged tables are
  not skipped: whether `tables.get`'s `lastModifiedTime` moves with a streamed insert is not yet verified.
- **The journal's tokens**: the `gcloudToken` that `journal.mjs` exports is `journalToken()`, the write store's:
  under SQLite `'sqlite'`, running no `gcloud`; under BigQuery `lib/gcloud.mjs`'s, unchanged. Writers and
  `{ from: 'write' }` reads take it. `readToken()` is the read store's, `'sqlite'` while reads are local, so an
  ordinary reader needs no `gcloud` there; a BigQuery read given `'sqlite'` throws, never sends it.
  `metadataToken` stays Cloud Build's.

### Writing: `append`

`append` works out the stamps once, as BigQuery's writer does (`stampsOf`): `repo` is this deployment's
(`repoStamp()`) when the caller leaves it out, and none when the caller passes null; `rt_version` goes only on
`SYSTEM_VERSION_TABLES`. Then the chosen store's `insertRows` takes the stamped rows (`stamped()`). BigQuery gets
the same `insertAll` body as before. SQLite's `insertRows(table, rows, { idOf, db })` checks each row against
`tableSchema(table)`:

- **A column the table lacks** throws a plain `Error` with `no such field: <column>.`, BigQuery's words, which
  `write-test-run.mjs`'s late-column retry reads.
- **`RowsInvalid`**, which `journal.mjs` throws again as `RowsRefused`, so the station rejects the file as it
  rejects BigQuery's `invalid` (#1851): a `REQUIRED` field null or missing; a TIMESTAMP that does not parse; a
  non-integer in an INTEGER; a non-finite FLOAT or NUMERIC; a BOOL that is neither `true` nor `false`; a REPEATED
  column that is null, not a list, or has a null in it.
- **Stored as:** a TIMESTAMP (ISO, a `Date` or epoch seconds; a string with no zone is UTC, as BigQuery reads it)
  as REAL epoch seconds; a BOOL as 1 or 0; a REPEATED field as JSON text, `[]` when left out, as BigQuery stores it.
- **One transaction per call** (`BEGIN IMMEDIATE`): every row or none. BigQuery's "an earlier request wrote the
  first N rows" cannot happen here.
- **The insert-id window, made exact:** a row whose `idOf(row)` this table took in the last 60 seconds is skipped,
  as BigQuery's best-effort dedupe would skip it, and it is still counted, so the call returns `rows.length`.
  `_inserts` is keyed on `(tbl, id)`. Each call first deletes its table's ids older than 60 seconds, in the same
  transaction, so the table holds about a minute of ids and never grows with the journal. A second process on the
  same file sees the same ids.

### Reading: `query` and `dryRun`

`query(sql, opts)` and `dryRun(sql, opts)` take a string or a **dialect pair** `{ bigquery, sqlite, bools? }`.
BigQuery receives the pair's `bigquery` text, or the string, exactly as before.

On SQLite, a pair's `sqlite` text runs as written: its tables by name, or as `` `{{project}}.{{dataset}}.<name>` ``.
A string is BigQuery SQL made portable by four exact rewrites, none inside a string literal or a comment:

| BigQuery | SQLite |
|---|---|
| `` `{{project}}.{{dataset}}.<name>` `` (before rendering, so no project or dataset is read) | `` `<name>` `` |
| `IN UNNEST([a, b])` | `IN (a, b)` |
| a raw string `r'…'` | `'…'` (SQLite takes no backslash escapes, like a raw string) |
| `CAST(… AS STRING)` | `CAST(… AS TEXT)` |

`renderTemplate` then fills the rest (`{{repo}}`, `{{deployment}}`). Some BigQuery forms are refused in a string,
with a message that asks for a pair, because SQLite would answer them wrongly with no error:

- `DATE(…)` in any form: SQLite's `date()` reads REAL epoch seconds as a Julian day and a zone as an unknown
  modifier, and returns NULL;
- `CAST(… AS TIMESTAMP)`, and `AS DATETIME`, `AS DATE`, `AS BOOL` and `AS BOOLEAN`: SQLite gives a number of the
  text (`CAST('2026-10-15' AS DATE)` is 2026);
- `CURRENT_TIMESTAMP`, which SQLite gives as text where every TIMESTAMP is a number;
- a backslash in a string, an escape in BigQuery and a plain character in SQLite;
- `{{project}}` or `{{dataset}}` outside a table name (`INFORMATION_SCHEMA`): a SQLite journal has neither.

Every other BigQuery form (`QUALIFY`, `INTERVAL`, `* EXCEPT`, `ARRAY_AGG(…)[OFFSET]`, `STRUCT`, `TIMESTAMP_DIFF`'s
unit) fails in SQLite's parser. The error then carries SQLite's message and the query's first 80 characters, and
says a pair is needed. Some differences are neither rewritten nor refused, so a query that meets one needs a pair:
`/` of two integers truncates in SQLite, `CAST(x AS INT64)` drops a fraction where BigQuery rounds it, and a
TIMESTAMP compared with text (a string literal or a parameter) compares a number with text.

- **Parameters:** `@name` is bound as a string, as BigQuery's STRING parameters are. A name the text uses and
  `params` lacks is an error, never a NULL.
- **`LIKE` is case-sensitive**, as BigQuery's is (`PRAGMA case_sensitive_like` on the journal's connection).
- **`dryRun(sql)`** prepares the same text and throws SQLite's own message.

**The rows come back as BigQuery's REST answer gives them**, which every reader already parses. A column's type is
the one it was declared with (`StatementSync.columns()`); a computed value has none:

| value | comes back |
|---|---|
| NULL | `null` |
| any other value | a string |
| a BOOL column | `'true'` or `'false'` |
| a TIMESTAMP column, or a computed timestamp (`MAX(ts)`) | epoch seconds as text (`'1792071163.067'`), which `bqMs` and `bqIso` read |
| a REPEATED column | BigQuery's `[{ v }]` list, `[]` for none |
| a pair's `bools` | `'true'` or `'false'` |
| a computed boolean of a portable string | `'1'` or `'0'`: a reader that compares it with `'true'` gives its query a pair |

### The connection

`openJournal()` opens `journalFile()` through `openDatabase()` and makes it ready, once per process
(`readyJournal`): the tables, `LIKE`, BigQuery's functions (`quality/sqlite-functions.mjs`, #215) and the views'
twins (`ensureViews`, below). A test passes its own `db` to `insertRows`, `query` and `dryRun`.

`openDatabase()` sets a 10-second busy timeout, then WAL. Moving a new file into WAL, SQLite raises its read lock to
a write lock and calls no busy handler there, so a second process opening the same new journal got
`database is locked` at once (the "six writers at once" failure on #224's queue run). `toWal()` tries the switch
again on `SQLITE_BUSY` alone, within the same 10 seconds (#242).

## The views' twins (#217)

The 53 views of `quality/views/` are BigQuery SQL with forms SQLite has no mechanical match for (`QUALIFY`,
`ARRAY_AGG(…)[OFFSET]`, `STRUCT`, `UNNEST`, `* EXCEPT/REPLACE`), so nothing translates them. Each has, or will
have, a **twin**: SQLite SQL that answers the same, held to the BigQuery file by a hash and by the fixture cases
of `quality/check-views.mjs`. `quality/sqlite-views.mjs` makes and checks them.

- **A file twin** is `quality/views-sqlite/<view>.sql`, one `CREATE VIEW <view> AS …` naming tables and views by
  name alone: one database file is the whole dataset, so `{{project}}.{{dataset}}` is refused. A file named
  `_<name>.sql` is a helper only SQLite has (a long view split under the car size cap), headed
  `-- helper of <view>`.
- **A generated twin** is one of `LATEST_TWINS`, `{ table, keys, order }` for the 13 views of one template: the
  newest row per key, `repo` served as `COALESCE(repo, '{{repo}}')`. Its columns are the schema file's, in order,
  so a new column flows through as BigQuery's `*` lets it. `main_commits_latest` keys on `IFNULL(path, '')`,
  `manual_steps_latest` orders `recorded_at DESC, event_id`, `probe_runs_latest` `pushed IS NULL, rt_version DESC`.
  A file and a generated twin of one name are refused. `test_files_latest` left the template for a file twin
  (#1197): it serves the empty test identity as `''`, which the template's `REPLACE` of `repo` alone cannot.
- **Head lines** of a file twin: `-- twin of quality/views/<view>.sql <12 hex of its sha256>`, which the port
  updates with the twin; `-- bool: <columns>` and `-- array: <columns>`, the twin's computed booleans and arrays,
  which `query` returns as BigQuery does (`'true'`/`'false'`, `[{ v }]`). A column with a declared type keeps it.
- **Expansions**, filled before `renderTemplate` fills `{{repo}}` and the rest, so no twin writes one of the first product's
  values (`lib/boundary.mjs`'s `PRODUCT_VALUES` gains no place):

  | expansion | becomes |
  |---|---|
  | `{{columns:<table> [-<col> …] [@<alias>]}}` | the schema's columns in order, some left out (BigQuery's `* EXCEPT`), each `"<col>"` or `<alias>."<col>"`; a column the table lacks is an error |
  | `{{host_url:issue <alias>.<column>}}`, `{{host_url:commit <alias>.<column>}}` | the address of that issue or commit on the row's own host (#2924): the BigQuery files name it the same, and `quality/host-url-projections.mjs` fills both ([Quality metrics](quality-metrics.md)) |
  | `{{time_zone}}` | `RT_TIME_ZONE`, the deployment's zone (`UTC` by default): the BigQuery views take it as the same `{{time_zone}}`, rendered by `config.mjs` (#68; the first product names its own), and a twin's test sets it to hold the twin to BigQuery's figures |
  | `{{release_files}}` | the product's release files' names as a regex alternation, from `train/release-files.mjs`, in `quality/railgun.mjs`'s order (the first product's give the BigQuery views' text); the version manifest is not one |
  | `{{old_live_project}}`, `{{production_mark}}` | `lib/product.mjs`'s `OLD_PRODUCTION.project` and `PRODUCTION_MARK`, which `v_cars` and `v_trains` match |

  Each is read only when a twin names it: a twin without them loads no `train/` module and reads no setting.

### Made at open: `ensureViews(db)`

Every twin is rendered; when the hash of their statements differs from `_meta.views`, or the views in the file
are not exactly those statements (a name more or less, or a definition changed under the same hash, #664), every
view is dropped and all are created again in one `BEGIN IMMEDIATE` transaction, and the hash written. SQLite resolves a view's names when
it is read, so the order of `setup.sh`'s list is not needed. The adapter runs it at every open, after the tables:
a new system version's twins (or a new column, or a changed `RT_TIME_ZONE`) are in place at its first read, with
no setup step for a person. Run twice, it changes nothing. A twin that SQLite refuses fails the open, naming its
file, and leaves the views as they were.

**The views belong to the version that made them** (#930, row 10 of #922). Beside the hash, the same transaction
writes `_meta.views_version`, the system's version (`ensureViews(db, { version })`, `rtVersion()` by default). An
open by a process older than that stamp leaves the views as they are, drops nothing and makes none: an older
checkout or a product's older copy reading a journal a newer one upgraded no longer replaces its views, nor does
the newer one replace them back at its next open. An equal version with another hash (a developer's checkout), an
older stamp, no stamp (a journal made before 0.7.24) or a stamp that is no `<major>.<minor>.<patch>` is made again
as above and stamped. A process whose `VERSION` is unreadable counts as older than every stamp, and makes and
stamps nothing over a stamped journal. A system rolled back to an older version therefore reads the newer views
until a process of that newer version or later opens the journal again; deleting the `views_version` row of
`_meta` hands them back to the version that opens next. `readOnlyJournal()` makes no views and is unchanged. The materialised twins' tables are made with the views, empty
([Materialised twins](#materialised-twins-1600)).

**A twin's CTEs are views of their own** (#664). `viewStatements()` makes each CTE of a twin a view,
`<view>__<cte>` (`v_trains__ev`, `v_train_scorecard__figures`), created before the view, and reads it in the
view under its old name as the alias; a `MATERIALIZED` hint goes with it. The twin's file keeps its CTEs, as the
BigQuery file has them. The reason is SQLite 3.54 (Node 26): since its fix of 2026-10-04 it refuses a CTE once
the statement has opened 1000 cursors, with `VIEWs and/or subqueries nested too deep`, and every later CTE then
reads as `no such table: main.<cte>`. SQLite expands a view's text again at every reference, so a CTE read twice
is expanded twice: `v_train_scorecard`'s statement opens some 12,000 cursors, `v_railgun_trains`' 2,200,
`_scorecard_train_run`'s 1,100, and all four views over them failed on Node 26 while Node 24's SQLite read them.
A view SQLite never counts, so no view of the journal reads a CTE (`sqlite-views-664.test.mjs`); a reader's own
query may still have one, read before the views it joins. The cost stays as it was: preparing
`v_train_scorecard` takes about 0.8 s on an empty journal.

**No reader's SQLite form reads a CTE over a view either** (#2111), but a named list. `carsSql`, the speed
figures' read, was `WITH quality AS (… v_cars …) … FROM v_railgun LEFT JOIN quality`: SQLite 3.54.1 (Node 24.22.3,
Node 26.13.1) refused it, and the train report, the Quality history's speed section and `readRailgun` said nothing.
Its SQLite form now reads `v_railgun` alone, its rows marked `quality_apart`, and `carQualitySql` reads the quality
rows from `v_cars`; `readRailgun` joins them on the repository and `IFNULL(car_issue, -first_pr)`, a car with no
quality row reading NULL as the `LEFT JOIN` gave. The BigQuery text is the one query it was, character for
character. The cursor count does not mark a refused read (`trainsSql` opens some 21,000 cursors, has no CTE, and
passes), so the rule a test holds is the shape: `ci/test/sqlite-reads-cte.test.mjs` fails a registered read whose
SQLite form has a CTE and names a view, on any Node, but the reads its `CTE_OVER_VIEW` names, each prepared on
3.54.1 by the `sqlite-node` job (`lanesSql` and five of `journal-check.mjs`'s). No SQLite limit reproduces the
refusal on an older SQLite: Node's `limits` (v25.8.0 on) map SQLite's run-time limits, and none is this nesting.
**The `sqlite-node` workflow** runs the SQLite journal tests and `sqlite-views.mjs --check` on the newest Node 24
and Node 26 (`actions/setup-node`, never an alias) for pull requests into `main` and `train/*` that touch the
journal's reads, and prints the Node and SQLite it ran on; the test runner's own Node stays pinned (#1502).

A read of a BigQuery view with no twin says so, in place of SQLite's `no such table`: a view of `BIGQUERY_ONLY`
(#228) as `v_x is BigQuery's only: <its reason>`, any other as
`v_x has no SQLite twin yet (quality/views-sqlite/v_x.sql): this read is BigQuery's only, for now`.

### The offline check: `--check` and `--list`

`node rational-trains/quality/sqlite-views.mjs --check` is the counterpart of `check-views.mjs`'s dry run, with
no network: every twin is created in a `':memory:'` journal with the tables and functions and read with
`SELECT * FROM <view> LIMIT 0`, and held to its BigQuery file, one line each:

- `OK    view <name>`;
- `FAIL  view <name>: …`: SQLite's message, a stale or missing head line, a file that creates another view, a
  helper with no view, or a generated twin whose BigQuery file no longer has `LATEST_TWINS`'s `PARTITION BY` and
  `ORDER BY` (or is no longer the template: its twin is then a file);
- `SKIP  view <name>: <why>`, for each view of `BIGQUERY_ONLY` (#228);
- `NOTE  view <name>: no SQLite twin yet`, for a BigQuery view with neither, which `ci/test/sqlite-twins.test.mjs`
  fails.

Then every registered read (`quality/check-views/queries.mjs`'s `QUERIES`, #2111) is prepared by `quality/sqlite-reads.mjs`, in a process of its own, in the same kind
of journal, as `dryRun` prepares it, one line each: `OK    read <file> <name>`, `FAIL  read <file> <name>: <SQLite's
message>`, or `SKIP  read <file> <name>: <why>` for a read of `BIGQUERY_READS`, which has no SQLite form on purpose
(the replay of the test selection, check-views' own fixtures; the coupling reads until #2114). A read of that list
that prepares on SQLite fails `ci/test/sqlite-views.test.mjs`: its entry comes off. The deployment check's row
"the journal opens (SQLite, on this Node)" prepares the same reads and is ❌ on a refused one:
`SQLite <v> on Node <version> refuses <n> of the journal's reads (<file> <name>: <SQLite's message>): the reports
that use them say "not read"`; its ✅ counts the reads prepared and names the BigQuery-only ones with their reasons.
`TESTED_SQLITE` stays a warning about a newer minor.

It exits 1 on a FAIL. `--list` prints each view, `TWIN` (generated, or its file), `HELP` for a helper, `SKIP` for a
BigQuery-only view, or `NONE`.
`quality/check-views.mjs` on a SQLite journal (`RT_GCP_PROJECT=none`) prints a `NOTE` pointing here and exits 0,
asking BigQuery nothing.

### The fixture journal

`fixtureJournal({ rows, asRows })` in `quality/check-views/sqlite.mjs` is a `':memory:'` journal with the
tables, the functions and the twins, never the installation's store (`journal-945.test.mjs` names it as the
adapter's one other importer). `rows`, by table, go in through the adapter's own `insertRows`, so types, stamps
and refusals are the real ones (a case's row leaving out a `REQUIRED` column is refused, as BigQuery would
refuse it). `asRows`, by view, makes that name a table of the given rows instead, as `check-views.mjs`'s cases
feed some views their rows directly; its columns take the twin's types, or the values' where it has none. It
returns `{ query(sql, params), close() }`, and each port's test runs `check-views.mjs`'s own case for its view
through it (`GATE_RUNS_CASE` on `gate_runs_latest`, `LATEST_CASE`'s findings on `findings_latest`).

## The road and the station on SQLite (#218)

Every journal read the road makes runs on either store. Where SQLite has no mechanical match, the query is a dialect
pair; on BigQuery each text is byte for byte what it was (`ci/test/sqlite-road.test.mjs` holds their hashes).

| process | reads | how |
|---|---|---|
| the dispatcher's tick and the heartbeat: the road snapshot (`train/snapshot.mjs`) | `SNAPSHOT_SQL` over `trains_latest` and `trains` | portable as it is; `gather` takes `journal.mjs`'s `gcloudToken`, so it runs with no `gcloud`; the bucket copy keeps `lib/gcloud.mjs`'s |
| the station (`quality/ingest-inbox.mjs`) | `KNOWN_SQL`, the ledger before it takes a file | a pair |
| the station's inputs (`train/ingest.mjs`) | `latestSql`, the newest value of each train input | a pair |
| the gate (`train/gate-row.mjs`) | `previousSql`, the last GO or window WAIT of 30 days, the push's memory | a pair |
| the close-out renderer (`train/render.mjs`), and `quality/train-marks.mjs` through it | `readJournal`: `trains_latest`, `manual_steps_latest` | portable as they are |
| the car report's journal section, `journal-check.mjs --inbox` | `prRowsSql`, `gateSql`, `repoColumnSql`, `inboxNamesSql`, `ledgerSql`, `testParitySql`, `reviewParitySql` | pairs; `repoRowsSql` and the two inline reads are portable |

**`trains_latest`** is a file twin: the furthest state since the newest `forced` row, as `trainState()` reads it,
with `ARRAY_AGG(… IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)]` as `newest_nonnull(…, recorded_at)`.
`trainState()` reads a TIMESTAMP as either store gives it (`bqIso`), so SQLite's epoch seconds are moments, not
rows dropped.

How a pair's SQLite text says what BigQuery's does:

| BigQuery | SQLite |
|---|---|
| `QUALIFY ROW_NUMBER() OVER (…) = 1` | the same `ROW_NUMBER()` as `rn` in a subquery, `WHERE rn = 1` |
| `TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL n DAY)` | `unixepoch('now', '-n days', 'subsec')` (and `minutes`) |
| `IN UNNEST(SPLIT(@files, ','))` | `instr(',' \|\| @files \|\| ',', ',' \|\| file \|\| ',') > 0`: a file's name, `<kind>.<hex>.json`, holds no comma |
| `FROM UNNEST([a, b]) AS pr`, `IN UNNEST([a, b])` | `FROM (VALUES (a), (b))`, `IN (a, b)` |
| `INFORMATION_SCHEMA.COLUMNS` | `pragma_table_info` over `sqlite_master`'s tables |
| `SAFE_CAST(… AS INT64)`, `GREATEST` | `safe_int(…)`, `max(…)` |
| `ARRAY_AGG(STRUCT(a, b) ORDER BY k LIMIT 1)[OFFSET(0)]` | `newest(a, k…)` and `newest(b, k…)`, one per field, with the same keys |

A computed boolean a reader compares with `'true'` (`gateSql`'s `merged`, the parity queries' `in_file` and
`in_direct`) is in its pair's `bools`; as a portable string it would come back `'1'`.

**The station on SQLite** writes through `append` into the one store `RT_GCP_PROJECT` selects: it is not a second
writer. Its ledger read stays the house rule's one exception (a writer reads the ledger before it takes a file). A
`car-result` file's rows are appended, a `shadow` kind's file (`test-run`, `car-review`, `sweep-run`) leaves its
fingerprint in the ledger only, and a file that fails its check (a `REQUIRED` field null) or whose rows the journal
refuses (`RowsRefused`, a TIMESTAMP that does not parse) is rejected with its ledger row; the refused call's rows are
not kept, as SQLite writes each call all or none.

**Older result files (#562).** Every producer's copy may be older than the station's, and an update can leave files
in the inbox that the older copy wrote. So the station upgrades a file before it validates it: `upgrade()` in
`lib/result-file.mjs`.

- **Supported versions.** The station reads every envelope version in `SUPPORTED_ENVELOPES`: the current
  `ENVELOPE_VERSION` (1), and each older version that has an upgrade in `UPGRADES`, applied one version at a time.
  Any other `v` is rejected, as before.
- **Retired columns.** A column dropped from a journal table is declared in `RETIRED`
  (`{ table: { column: '<version it went in>' } }`). A file produced before that version (its `rt_version`), or one
  with no version, has the column dropped. Its other columns are appended, and its ledger row's `reason` names
  what was dropped: `taken without <table>.<column>, retired since its rt_version <version>`. A file from that version
  on that still carries the column is rejected as before.
- **The order rule.** A table gains a column before any writer sends it (`quality/setup.sh --tables`). The station
  then keeps taking the files of every supported version.

This is plain data in the module, not TypeSpec (#444, decision 10).

## Railgun on SQLite (#221)

`railgun_lines` and `v_railgun` are file twins, and the car summary's Speed line (`quality/car-summary.mjs`) and the
train report's speed (`quality/railgun-report.mjs`, `car-report.mjs --train`) read them on either store.

- **`railgun_lines`**: the classifier, first match wins, in `quality/railgun.mjs`'s `PATH_CLASSES` order, the
  product's release files through `{{release_files}}`; the format commits are the BigQuery file's list, sha for sha.
  So every open of the journal reads `train/release-files.mjs`, which the journal's modules now carry with them.
- **`v_railgun`**: `TIMESTAMP_DIFF(a, b, SECOND)` is `CAST(a - b AS INTEGER)`, and every `/` on those seconds and on
  line counts divides by a REAL (`60.0`, `3600.0`, `2.0`, `CAST(commit_lines AS REAL)`), since SQLite divides two
  integers as integers; `ARRAY_AGG(p.pr ORDER BY …) AS prs` is an ordered `json_group_array`, `prs[OFFSET(0)]` its
  `json_extract(prs, '$[0]')`.
- **The readers are pairs**, their BigQuery texts unchanged (`ci/test/sqlite-railgun.test.mjs` holds them): SQLite's
  text reads `SELECT *` or `r.*` with the quality columns named, and `prs` is dropped in JavaScript for both stores.
  `trainsSql`'s SQLite text leaves the `v_train_scorecard` join out and reads `manual_releases_after` and
  `known_issues_left` as NULL, which the report shows as not measured; it was written before #228's twin.
- **The test** feeds `quality/railgun-check.mjs`'s `RAILGUN_CASE` through `fixtureJournal`, whose `twins` option
  makes the case's own format commits (`FORMAT_CASE`) and another product's release files; `v_cars`,
  `v_railgun_trains` and `v_trains` go in as `asRows` until their twins land.

## Sizes, the trains' Railgun and the tests' trends on SQLite (#222)

`v_pr_size`, `v_railgun_trains`, `v_tests_trend`, `v_slowest_files`, `v_flaky_files` and `v_coverage_trend` are
file twins, so the car report's size line, the train's Railgun and the Quality history's test sections read a
SQLite journal.

- **`v_pr_size`**: the release class through `{{release_files}}`, as `railgun_lines`'; the generated, docs and tests
  classes are the BigQuery file's patterns, in its order.
- **`v_railgun_trains`** reads the `v_railgun` twin; its hours and speed divide by `3600.0`.
- **The tests' views**: `DATE(x, '{{time_zone}}')` is `date_tz(x, '{{time_zone}}')`, so a day starts at midnight in
  `RT_TIME_ZONE` (a run at 23:30 UTC on a summer day is the next day in Warsaw, the same day in UTC);
  `APPROX_QUANTILES(x, n)[OFFSET(k)]` is `approx_quantile(x, n, k)`, computed exactly;
  `TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 14 DAY)` is `unixepoch('now', '-14 days', 'subsec')`. Each keeps
  full runs only, as `quality/check-views/scope.mjs` holds.
- **The Quality history** (`quality/history.mjs`): the nightly coverage read is a pair, its SQLite day in
  `RT_TIME_ZONE`. `v_costs` and `v_gemini_reconcile` read Google Cloud's billing export, which a SQLite journal does
  not have: on SQLite neither is asked for, and the two bill sections are one line saying so. The
  scorecard is read through its twin (#228).
  The BigQuery texts are unchanged.
- **The test**, `ci/test/sqlite-trends.test.mjs` under a non-UTC `RT_TIME_ZONE`, runs `pr-size-check.mjs`'s
  `SIZE_PATH_CASES` and `PR_SIZE_CASE`, `railgun-check.mjs`'s `RAILGUN_CASE` (through the `v_railgun` twin, which
  landed first) and `check-views.mjs`'s `FLAKY_CASE`, each to its BigQuery want; `v_trains`, `v_reviewer_stats`
  and `v_cars` go in as `asRows` until their twins land.

## The reviewers' figures on SQLite (#223)

`reviewer_discounts`, `review_runs_facts` and `v_reviewer_stats` are file twins, so the Quality history's
"Reviewers, by train" reads a SQLite journal with BigQuery's numbers, and `v_train_scorecard`'s twin has the facts
it reads.

- **`reviewer_discounts`**: the literal `UNNEST([STRUCT(…)])` is a `VALUES` list, the same rows; a date is
  `'YYYY-MM-DD'` text, as `date_tz` gives a day.
- **`review_runs_facts`**: `UNNEST(overlap_ids)` is `json_each(overlap_ids)` (a `TEXT_ARRAY`);
  `SPLIT(reviewer, '_')[OFFSET(0)]` is `split_part(reviewer, '_', 0)`; `SAFE_CAST(REGEXP_EXTRACT(…) AS INT64)` is
  `safe_int(regexp_extract(…))`; `GREATEST` is `max`; `QUALIFY ROW_NUMBER() …` is an `rn` in a `priced` step,
  `WHERE rn = 1`; `DATE(landed_at, '{{time_zone}}')` is `date_tz(landed_at, '{{time_zone}}')`, so a discount's days
  and a review's `day` start at midnight in `RT_TIME_ZONE`; `r.* EXCEPT (train_issue)` is
  `{{columns:review_runs -train_issue @r}}`. `model_unrecorded`, `alone` and `failed_no_usage` are its `-- bool:`.
- **`v_reviewer_stats`**: SQLite takes `DISTINCT` in a one-argument aggregate only, so
  `STRING_AGG(DISTINCT x, ', ' ORDER BY x)` is `string_agg(if(n = 1, x, NULL), ', ' ORDER BY x)`, `n` a
  `ROW_NUMBER()` per group and value; `SUM(seconds) / 60` divides by `60.0`.
- **The test**, `ci/test/sqlite-reviewers.test.mjs` under a non-UTC `RT_TIME_ZONE`, feeds `check-views.mjs`'s
  `REVIEWERS_CASE` through `fixtureJournal` (its discounts as `asRows`): `v_reviewer_stats` gives its want and
  `WHOLE_TRAIN_WANT`, and `review_runs_facts` gives each review the day, and the effective price, of
  `v_reviewer_daily`'s want. On the `reviewer_discounts` twin itself, the argon discount applies from the first
  second of its first day in Warsaw to the last of its last, never the recorded one with no first day, and the
  twin's rows are `gemini-rates.mjs`'s. `v_reviewer_daily` is BigQuery's only (#228): nothing on SQLite reads it.

## A car's row and the probe's outages on SQLite (#224)

`v_cars` (one row per car: its ride, its reviews, its tests and its costs) and `v_incidents` (the probe's outages)
are file twins.

- **`v_cars`**: each field of the last test run's STRUCT is its own `newest(…, started_at)`, from the same row;
  `rv.* EXCEPT (repo, pr)` is its columns named, in the BigQuery file's order; `rt_versions` an ordered
  `json_group_array` (`-- array:`), `rt_version_mixed` its `json_array_length(…) > 1` (`-- bool:`). The live arm is
  `detail = '{{old_live_project}}' OR ends_with(detail, '{{production_mark}}')`, the rule `lib/product.mjs`'s
  `PRODUCTION_MARK` shares with the views: a preview counts only when the car has no live of its own production.
- **Minutes**: `TIMESTAMP_DIFF(a, b, SECOND) / 60` is `CAST(a - b AS INTEGER) / 60.0`. BigQuery's `/` is always
  FLOAT64, and SQLite's between two integers is an integer division, so a car opened at 10:00:00 and merged at
  10:01:31.9 reads 1.5167 minutes (91 whole seconds), never 1.
- **`v_incidents`**: the gap's `TIMESTAMP_DIFF(…, MILLISECOND)` is `CAST((a - b) * 1000 AS INTEGER)`; the running
  `COUNTIF(ok OR after_gap) OVER (…)` is `SUM(if(ok OR after_gap, 1, 0)) OVER (…)`, since a registered aggregate
  is never a window; the streak's first reason is `oldest_nonnull(reason, recorded_at)`.
- **The test**, `ci/test/sqlite-cars-rollup.test.mjs`, holds `check-views/scope.mjs`'s `SCOPE_COUNTS` row for `v_cars`,
  `availability.mjs`'s `AVAILABILITY_WANT.v_incidents` on its probe rows, `rt-versions.mjs`'s
  `SYSTEM_VERSIONS_WANT.v_cars`, the live arms, and the whole-second minutes against `Math.trunc(seconds) / 60`.

## A train's row on SQLite (#225)

`v_trains` (one row per train: its cars, versions, release, Dev Time and Release Time) is a file twin over the
`v_cars` twin, so the Quality history's trains, the train's Railgun report and `human.mjs` read a SQLite journal.

- **The picks**: the release's `STRUCT(pr, version, live_at)` is three `newest(…, merged_at)`, from the same row; a
  car issue's newest PR is `newest(pr, opened_at)`; the first and last version `oldest_nonnull` and
  `newest_nonnull` over `merged_at`; the train's `rt_version` `newest(rt_version, n, last_at)`.
- **`rt_versions`**: `UNNEST(rt_versions) WITH OFFSET` is `json_each`, its `key` the offset; each version's first
  car is `oldest(…, opened_at, key)`, and the list an ordered `json_group_array` (`-- array:`). `released_once`
  and `rt_version_mixed` are its `-- bool:`.
- **Minutes and hours**: `ROUND(TIMESTAMP_DIFF(…, MILLISECOND) / 60000)` is
  `ROUND(CAST((a - b) * 1000 AS INTEGER) / 60000.0)`: the two `ROUND`s both round half away from zero, so 91 s
  of Dev Time is 2 minutes and 89 s is 1, as the board's `Math.round` gives. `lead_time_hours` is
  `CAST(a - b AS INTEGER) / 3600.0`: a 22-minute lead is 0.3667 hours, never 0.
- **`* EXCEPT` and `REPLACE`** are the columns named, in the BigQuery file's order, with the whole-train review
  sums in place of the cars'. The live arm is `v_cars`' (`{{old_live_project}}`, `{{production_mark}}`).
- **The test**, `ci/test/sqlite-trains-rollup.test.mjs`, feeds `check-views/trains.mjs`'s `TRAINS_CASE` and
  `TRAINS_RECORDED_CASE` through `fixtureJournal` (`v_cars`, `car_events_latest` and the whole-train reviews as
  `asRows`, the recorded rows in `trains`) to `trainsWant()` and `trainsRecordedWant()`. It also holds the minute
  and hour boundaries above, and, over the `v_cars` twin, `check-views/scope.mjs`'s `SCOPE_COUNTS` row and
  `SYSTEM_VERSIONS_WANT.v_trains`.

## The scorecard's inputs on SQLite (#226)

`v_train_scorecard` is one statement of 469 lines, so its twin comes in three cars (#226, #227, #228): each CTE the
`figures` CTE reads becomes a helper only SQLite has, `quality/views-sqlite/_scorecard_<cte>.sql`, headed
`-- helper of v_train_scorecard`, its SQL the CTE's own; #228's twin is `figures` and the final select over them.
This car is the train, policy and review parts, and `v_compute_costs`, which the `compute` part reads.

- **`v_compute_costs`** is a file twin over `test_runs_cars`, `v_cars` and `v_trains`: `COUNTIF`, `ANY_VALUE` and
  `STARTS_WITH` are #215's functions, and the `CAST(NULL AS …)` columns are `NULL`. It returns no boolean, so it has
  no `-- bool:` line.
- **The helpers**: `_scorecard_trains` (`-- bool: released_once`), `_scorecard_policy`, `_scorecard_cars`,
  `_scorecard_manual`, `_scorecard_rounds`, `_scorecard_reviewers`, `_scorecard_briefs`, `_scorecard_known_filed`
  (`known_events`, its only reader's, a CTE inside it), `_scorecard_known_since`, `_scorecard_compute` and
  `_scorecard_reliability`. A helper that reads another names it (`_scorecard_cars`), never repeats its SQL.
  `--check` holds a helper to a view that exists, and `--list` prints it `HELP`.
- **The rulings**: `policy`'s `TIMESTAMP '…+00'` is `unixepoch('…+00:00')`, epoch seconds as the journal's
  timestamps are (SQLite reads no `+00`, and would give NULL); the comments naming each ruling are kept.
- **The test**, `ci/test/sqlite-scorecard-inputs.test.mjs`: `costs.mjs`'s `COMPUTE_CASE` gives `COMPUTE_WANT` on
  `v_compute_costs`, and its `SCOPE_COUNTS` row holds over the twins. `scorecard.mjs`'s `SCORECARD_CASE` and
  `SCORECARD_STATES_CASE`, their inputs as `asRows` (the raw `car_events` as rows), give the case's own wants
  for each figure one or two helpers make (`released`, `manual_releases_after`, `rounds_per_car`, the reviewers'
  pairs, the compute figures, the reliability reading, the known issues, the unread briefs' note), and rows of
  their own for `_scorecard_manual`, `_scorecard_cars` and `_scorecard_known_since`. The policy's moments are
  read from the BigQuery file's `policy` CTE, and `reliability_from` is `reliability.mjs`'s `MEASURED_FROM`.

## The scorecard's runs, sizes and availability on SQLite (#227)

The second half of `v_train_scorecard`'s inputs: seven more helpers, over #226's `_scorecard_trains` and
`_scorecard_cars`, so #228's twin of `figures` reads every part it joins.

- **The helpers**: `_scorecard_probe_window` (`probe_moments` inside it; `-- bool: watched, open, counted`),
  `_scorecard_outages` (over the `v_incidents` twin), `_scorecard_sizes` (`size_rows` inside it, over `v_pr_size`),
  `_scorecard_train_run` (`runs` and `train_runs` inside it), `_scorecard_static` (over `_scorecard_train_run`;
  `-- bool:` its seven `<tool>_ok`), `_scorecard_coverage` (`train_branches` inside it) and `_scorecard_nightly`.
  The comments that state the rules in capitals (THE TRAIN'S RUN, COVERAGE, the nightly AFTER the release) are kept
  on the helper that keeps the rule.
- **A STRUCT is its fields**: `train_run`'s `run` is the columns `run_id`, `started_at`, `run_of` and
  `type_checked_pct`; `coverage`'s and `nightly`'s `build` are `run_id`, `started_at`, `lines_pct`, `branches_pct`
  (and `changed_lines_pct`, `changed_branches_pct` for the own build). #228 reads `tr.run_id` for `tr.run.run_id`.
- **The picks**: `ARRAY_AGG(… ORDER BY tier, started_at DESC LIMIT 1)[OFFSET(0)]` is one `newest(…, -tier,
  started_at)` per field, the same keys, so every field comes from the one row; the own build's `ORDER BY started_at
  DESC` is `newest(…, started_at)`, the nightly's `ORDER BY started_at` `oldest(…, started_at)`.
- **Time**: `INTERVAL n DAY` and `INTERVAL n MINUTE` are `n * 86400` and `n * 60` on epoch seconds;
  `TIMESTAMP_DIFF(…, SECOND)` and `MILLISECOND` are `CAST(a - b AS INTEGER)` and `CAST((a - b) * 1000 AS INTEGER)`;
  `CURRENT_TIMESTAMP()` is `unixepoch('now', 'subsec')`; `GREATEST` is `max`. The 1% allowance divides by `100.0`.
- **The medians**: `PERCENTILE_CONT(x, 0.5) OVER (PARTITION BY repo, train_issue)`, read once per train through
  `ANY_VALUE`, is #215's `percentile_cont(x, 0.5)` in the same `GROUP BY` (a registered aggregate is never a window).
- **The test**, `ci/test/sqlite-scorecard-runs.test.mjs`: `scorecard.mjs`'s `SCORECARD_CASE`,
  `SCORECARD_RELEASED_CASE` and `SCORECARD_STATES_CASE`, their runs, static findings and probes as rows in
  `test_runs`, `static_findings` and `probe_runs` (so the `test_runs_cars` and `static_findings_latest` twins read
  them), `v_trains`, `v_cars`, `v_pr_size` and `v_incidents` as the cases' `asRows`, give each train its run, its
  static figures, its coverage run and source, its availability and its sizes as the cases' wants. A case of its own
  holds the product's issue 958: a train whose release is in the store and whose release run is not has no run and no static
  figure, though its car's queue run passed.

## The scorecard, and what stays BigQuery's (#228)

`v_train_scorecard` is a file twin over #226's and #227's helpers: its `figures` CTE and its final select, so the
Quality history's scorecard and `reliability.mjs`'s released trains read a SQLite journal. With it, 39 of the 53
BigQuery views have a twin (25 files and 14 `LATEST_TWINS` entries); the other
14 are `BIGQUERY_ONLY`, each with its reason.

- **`-- bool:`**: `released_once`, `released` and every `<figure>_worse` mark, so each comes back `'true'`/`'false'`.
- **The marks**: `LAST_VALUE(x IGNORE NULLS) OVER before` (SQLite has no `IGNORE NULLS`) is a self-join, each train
  `f` with the trains `b` of its repo before it by `ROW_NUMBER() OVER (PARTITION BY repo ORDER BY started_at,
  train_issue)`, and `newest_nonnull(b.x, b.rn)` in a `GROUP BY` of `f`: the last earlier train that has the figure.
  `figures` is `MATERIALIZED`, worked out once for both sides.
- **`compute_cost_usd`**: `cost_usd` is BigQuery's `NUMERIC`, whose `ROUND` is decimal: `ROUND(2.405, 2)` is 2.41,
  where SQLite's of the REAL is 2.4. The twin rounds the nine decimals first,
  `ROUND(ROUND(x * 1e9) / 1e7) / 100.0`. A `FLOAT64` figure keeps `ROUND`, which both stores round alike.
- **The rest**: `FORMAT` is SQLite's `format`; `TIMESTAMP_DIFF(…, HOUR)` is the whole seconds divided by 3600 in
  integers; `100 * a / b` divides by `100.0`; `f.* EXCEPT (repo)` then `f.repo` is the columns named, in the
  BigQuery file's order.
- **The test**, `ci/test/sqlite-scorecard.test.mjs`: `scorecard.mjs`'s `SCORECARD_CASE`, `SCORECARD_RELEASED_CASE`
  and `check-views/scope.mjs`'s `SCORECARD_SCOPE_CASE` give `scorecardWant()` and `scorecardReleasedWant()`, and
  `SCORECARD_STATES_CASE` gives `SCORECARD_STATES_WANT`, their inputs as #226's and #227's tests feed them. On the
  tables alone (cars and their `live` events, no `asRows`), `history.mjs`'s `readScorecard` and
  `reliability.mjs`'s `readJournal` give the fixture's trains.

### The BigQuery-only views

`BIGQUERY_ONLY` in `quality/sqlite-views.mjs`, `{ view: why }`:

| views | why |
|---|---|
| `v_costs`, `v_gemini_reconcile` | they read Google Cloud's billing export, which only a Google Cloud installation has; `history.mjs` asks for neither on SQLite |
| `v_availability`, `v_cost_per_car`, `v_dora_deploys`, `v_dora_lead_time`, `v_dora_change_failure`, `v_review_latency`, `v_reviewer_daily`, `v_rt_versions` | read only by the Looker Studio dashboards (`quality/dashboard-link.mjs`), the weekly report and `check-views.mjs`, all BigQuery's: no SQLite installation has a reader. Each is ported when one comes |

`v_car_stages` and `v_railgun_weeks` were in that row until the status server read them (#1111, its `car_events` and
`railgun` tools): their twins are held to the BigQuery files by one case each, `CAR_STAGES_CASE`
(`quality/check-views/car-stages.mjs`) and `WEEKS_CASE` (`quality/railgun-check.mjs`), which `check-views.mjs` runs on
BigQuery and `ci/test/sqlite-railgun.test.mjs` on SQLite.

`v_cochange` and `v_hot_paths` left the list when a SQLite installation needed the close-out's coupling report
(#2114): their twins split the path into a JSON list (`json_quote`, then `json_each`) for the domain, and keep each
train list as a JSON list (`-- array: train_issues`), which `coupling.mjs`'s SQLite form filters with `json_each`.
`check-views/coupling.mjs`'s `COUPLING_ROWS` and `COUPLING_WANT` hold both, on BigQuery by `check-views.mjs` and on
SQLite by `ci/test/sqlite-coupling.test.mjs` (the rows as `cars_latest` and `railgun_lines`, `couplingTables`).

### A new BigQuery view

A view added to `quality/views/` brings, in the same car, **its twin** (a file in `quality/views-sqlite/`, or a
`LATEST_TWINS` entry for the newest-row template) **or its entry in `BIGQUERY_ONLY`** with the reason no SQLite
installation reads it. `ci/test/sqlite-twins.test.mjs` holds the rule (`coverageGaps()`): each BigQuery view has a
twin or an entry, never both and never neither; each twin's BigQuery file and each entry's view exists; each helper
(`_*.sql`) is read by a twin, directly or through another helper. A view ported later leaves `BIGQUERY_ONLY` in the
car that writes its twin.

## The smoke (#234)

`ci/test/sqlite-process-smoke.test.mjs` runs the SQLite path once as a colleague's machine runs it: separate `node`
processes on one `journal.db`, under a fresh `HOME`, with `RT_GCP_PROJECT=none`, `RT_BOARD_NUMBER=none`, a folder
inbox (`RT_INBOX=folder:<tmp>`) and the stand-in `gcloud`, `bq` and `gh` first on `PATH`. Its processes name a
deployment (`RT_DEPLOYMENT=smoke`), so the checkout's own `rational-trains.env` cannot move one process's journal.

- **One file, writers at once:** six processes, three from this checkout and three from a linked worktree of a
  temporary repository that holds a copy of the system, append `gate_runs`, `trains`, `car_events`, `review_runs`
  and `test_runs` rows through `journal.mjs`, one call per row. Each resolves the same `journalFile()`, each row is
  there exactly once with no write failed (a failure is said, never a silent loss, and fails the smoke), and at the
  end one `journal.db` is under `HOME`.
- **The station:** a `car-result` file put by `train/car-result.mjs` and a `test-run` file, taken twice through
  `train/ingest.mjs`'s `ingestLine`: the `handed_back` row once, the `test-run` file's fingerprint only (its
  `test_runs` row is its writer's), two ledger rows, and the second run takes nothing.
- **The deciders' reads,** in a process apart from the writers: `gate-row.mjs`'s last GO or window WAIT,
  `snapshot.mjs`'s `gather` (its `rowsAt` filled, no `journalError`), `trainState()` over the raw rows,
  `queue-skip.mjs`'s `carLastRun`; with no board, `moveStatus` from the worktree and `readStatus` from the checkout
  (#209); and `node quality/journal-check.mjs --inbox` with no `!!` line.
- **`deployment.mjs --check`** opens the same file: its "the journal opens" is ✅. Only its GitHub items ask a
  stand-in (`gh`); nothing calls `gcloud` or `bq`.

**"The journal opens"**, `deployment.mjs --check`'s item in the Google Cloud group: with `RT_GCP_PROJECT=none` it
runs `loadSqlite()`'s checks and opens `journalFile()` through `openDatabase()`, as the first write does, so a Node
the loader refuses (a Node 22 from Homebrew or nvm) is ❌ with the loader's sentence naming Node 24 LTS at the check,
never at the first write of a night. The same checks then run under the `node` the night runs (#269):
`dispatch.sh` puts `$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin` first (the installed Node's folder second, where
it is linked: #2671) and calls plain `node`, so a
shell on nvm's Node 24 with Ubuntu's Node 22 at `/usr/bin/node` is ❌ with the loader's sentence and that path,
and no `node` on that PATH is ❌ too. ✅ names SQLite's and Node's versions, the shell's and the night's; a SQLite
newer than `TESTED_SQLITE`, of either, makes it ⚠️ (#664). It
makes the state folder's `journal.db` when there is none, as that write would. With `RT_GCP_PROJECT` a project,
or unset, it is ➖.

What the smoke cannot run until 0.7.11 (#230): the local test runner with its reports and leases (#211, #213), the
signal and Train Guard reading the journal (#212, `plan-lint`'s make-up with no board among them), and the views
that have no twin yet (#221 to #225).

## Local mode, end to end (#242)

`ci/test/local-journal-smoke.test.mjs` joins this train's local paths as a colleague's night runs them, each step
its own process on one `journal.db`. Its installation is #234's, from `ci/test/lib/local-install.mjs`, which both
smokes import. It adds a product: `ci/test/fixtures/blank-product` with the system copied in, its own
`rational-trains.env` saying `RT_GCP_PROJECT=none` and `RT_BOARD_NUMBER=none` (the environment names neither), and
a local bare `origin`. The stand-ins stop at Google Cloud and GitHub: `gcloud` and `bq` are the stubs that log and
fail, and `gh` is `ci/test/fixtures/scopeless-gh.mjs`. That stand-in answers as GitHub answers a default
`gh auth login` token (`repo`, `read:org`, `gist`, no `read:project`): a query that names `projectItems` or a
`ProjectV2` type, in any case, and `gh project` get `INSUFFICIENT_SCOPES` and exit 1. Every call is logged, and a call
it has no answer for fails the smoke too.

- **The run:** `bash rational-trains/ci/cloud-test.sh --full smoke` passes. It leaves its report under the state
  folder (a `file://` link), the cache with `runner: 'local'`, the run's `test_runs` rows (the build's, which the
  inbox's one `test-run` file carries, and the wrapper's, with the exit, as a cloud run leaves them) and that file.
  `ingestInbox()` in another process shadows it: the ledger row, and no row taken twice.
- **The failing run:** the same, with a system lane's test made to fail, exits 1. Its cache, its report and both
  rows say `FAILED`.
- **The train:** `signal.mjs --set-state <N> ready` passes the make-up lint (`plan-lint.mjs --json`) and writes the
  `trains` row. `signal.mjs --json` is 🟢 for `<N>`, found by that row (no "by its title alone"), with the gate on
  its stand-in figures (`GATE_LEFT_PCT`, `GATE_LOADAVG`). `makeUpOf` reads one car In Progress and one with no Status
  from the journal, and its lint names no board item.
- **The lease:** `lease.mjs take` writes `<state root>/leases.db`. The car's `status_done` goes in by `moveStatus`,
  the path `train-board.mjs` moves a Status by. One `heartbeat.mjs` beat releases the lane, and `train_events` holds
  `lease_taken` and `lease_released`.
- **Unreadable:** the journal at mode 000 gives `signal.mjs --json` exit 1, outcome `error`, no light. Root reads
  any file, so a run as root skips this step.
- **Across the file:** no `gcloud` or `bq` call, and the `gh` log holds no board word and no unanswered call.

Left to the acceptance runs of 0.7.12 and 0.7.13: the wizard's install, a real colleague's Claude review, the proof
car's merge and release, the macOS run, and telemetry's consent, send and receive.

## A car's end in local mode (#405)

The Linux rehearsal of 2026-11-04 (rational-trains#392) stopped both proof trains at `car-report.mjs --post`: `The
BigQuery dataset of the journal is not configured (RT_DATASET)`. Every read and write went to SQLite already; what
threw was four captions that named the dataset (`config().dataset`), and the ride's ran outside any `try`, after the
rows were written and before the comment went out.

- **The journal has one name in a caption:** `journalName(table?)` in `quality/journal.mjs`, the dataset in code
  font on BigQuery (`` `<dataset>.car_events` ``), "the SQLite journal" (`` `car_events` in the SQLite journal ``)
  otherwise, where `RT_DATASET` is never read. The car's ride and the train status (`quality/ride.mjs`), the car
  summary and the Quality history (`quality/summary.mjs`) take it; the cloud installation's captions read as before.
- **The car report's ride is guarded** (`guardedRide` in `cloud-reviewer/car-report.mjs`): a ride whose rows or
  caption fail is one line in the report, `**The ride:** not drawn (…)`, and the comment, the Status and the train
  status still go out.
- **`config.mjs --check`:** the journal's dataset and gcloud's login are required only with Google Cloud on; under
  `RT_GCP_PROJECT=none` both read optional.
- **The test** (`ci/test/local-end-of-car-405.test.mjs`): the installation of #234 with no `rational-trains.env`,
  `RT_DATASET` deleted from the child's environment and a scratch `HOME`, so neither `lib/test-names.mjs`'s
  made-up dataset nor a worktree's primary checkout's file can stand in for one. Its `gh` is
  `ci/test/fixtures/car-end-gh.mjs`, which keeps the issues, the PRs and the comments it is handed in a file.
  `car-report.mjs --pr N --post` posts the report, its ride captioned from the SQLite journal, and the train
  status; the PR merged, `train/preview-verify.mjs` under `RT_PREVIEW_PROJECT=none` writes the car summary, the
  train status and the Quality history, each caption naming the SQLite journal. Each is read from what the
  stand-in was handed, never from an exit code: every step of a car's end warns and never fails.

## The colleague's path, end to end (#409)

`ci/test/colleague-path-smoke.test.mjs` is train 0.7.15's whole-train smoke: one scratch product walked from its
bootstrap to a car's end, in local mode, so a colleague's first install is proved by every run of the suite and not
only by the rehearsals by hand (rational-trains#382). Its installation is `localInstall()`'s; the system it installs
from is a scratch repository of the system's copy with three release tags, the issue templates beside it as a
checkout of the system's repository holds them. `gh` is the stub of `ci/test/fixtures/bin` with a fixed answer, then
`car-end-gh.mjs` for the car's end; `update.mjs` runs in the test's process with a stand-in GitHub and a stand-in
queue, the merges of both a clone of the scratch origin. Nothing reaches a real `gh`, `claude`, `systemctl` or
`launchctl`.

1. **Bootstrap** (#380), as a process from the system's checkout, into the product through a symlinked folder, by a
   user whose global git config names them: one commit on its own branch, the copy's integrity ✅.
2. **The copy is not collected** (#404): a bare `node --test` at the product's root runs the product's one test and,
   of `rational-trains/`, `lib/test-names.mjs` alone: 2 tests, 2 passed, exit 0, on the collected list itself.
3. **The install PR** (#400): the wizard's product step writes the product's facts (`RT_VERSION_LINE` among them,
   which `update.mjs` and `car-report.mjs` need), committed onto the install branch; the PR is squash-merged, and
   `wizard.mjs --only machine-install --dry-run` reads the copy as on `origin/main` and offers the dispatcher and the
   watchdog.
4. **An update from a plain clone** (#394): no `rational-trains.env`, no dispatcher worktree. `update.mjs --yes` to
   the next tag prints `the machine: skipped, this checkout is not a deployment here (no rational-trains.env)` and
   leaves the first deployment's planted watchdog and units byte for byte.
5. **A car's end** (#405): `car-report.mjs --post`, then `preview-verify.mjs` under `RT_PREVIEW_PROJECT=none`, with no
   `RT_DATASET`: `preview_verified` and the car's `status_done` in the journal, the car summary, a new train status
   and the Quality history in the stand-in's comments, no board query and no unanswered call.
6. **A later update with client notes** (#412): `RT_NOTES_CLIENT` named on main, `update.mjs --yes` to the last tag
   opens a PR whose head carries the next version, the `CHANGELOG.md` entry and the client note; the queue merges it,
   and `update.mjs` never calls `gh pr merge`.

The steps share one product, so a step that fails leaves the next ones red too. Undoing one car's fix in a copy of
the tree turns its own step red, shown once in the PR: #380 the first (and every later one, as nothing is
installed), #404 the second, #400 the third, #394 the fourth (and the sixth, on the trial folder it leaves), #405 the
fifth, #412 the sixth.

## The reader's journal, end to end (#1341)

`ci/test/journal-local-read-smoke.test.mjs` is train 0.7.34's whole-train smoke: three scratch deployments under
one scratch `HOME`, each step its own process, BigQuery stood in for by `ci/test/fixtures/bigquery-journal.mjs` (an
SQLite journal that answers the REST API's queries, `insertAll` and `tables.get`, put in each child's `fetch` by
`NODE_OPTIONS=--import`, every request logged and any other refused), `gcloud` the stub that gives a token, `gh`
`scopeless-gh.mjs`, the crontab `DISPATCH_CRONTAB`'s stand-in.

1. **Installed:** `fresh` by the wizard's command (`journal-pull-schedule.mjs --install`), `upgraded` by the update's
   0.7.34 machine step: one crontab line for their dataset, both recorded, the deployment check's verdict ✅; `local`
   (`RT_GCP_PROJECT=none`) takes none.
2. **Cold:** before any pull the status MCP reads BigQuery and says why.
3. **Interrupted, then complete:** the crontab line's own command, one table refused, leaves that table unmarked and
   the reads on BigQuery; the next run bootstraps both copies, each with its own rows only, and the MCP answers the
   same values from the copy with no BigQuery request; `upgraded`'s copy, filled by `fresh`'s run, reads too.
4. **Followed through:** the snapshot, the MCP's `status` and the Factory Center's line view show the running train
   from the copy, fresh; the notice is in `notifications`.
5. **Repeated pulls:** a late row inside the overlap lands once; a backfill outside it lands at `--count`, once.
6. **Writes and the write store's readers:** a notice written goes to BigQuery and reaches the copy at the next pull;
   `querySync` reads the copy, `{ from: 'write' }`, the close-out's `readJournal` and the benchmark report BigQuery.
7. **Freshness:** a pull advances every table's `synced_at`, empty ones too; with the copy 20 minutes old and every
   read refused, it stays old, and the MCP, the snapshot, the Factory Center, the push's decision, `signal.mjs
   --json` (the dispatcher's read) and `train-marks.mjs` say stale; a good pull makes it fresh.
8. **A reinstall** under a new id reads BigQuery, finds none of the old install's rows, and bootstraps its own copy.
9. **No Google Cloud:** `local` pulls nothing, writes and reads its own journal, never stale, and asks BigQuery nothing.

Not proved here: step 2 of #1331 (the cloud inbox, the station the one writer, BigQuery the sink), and production's
query cost, which a stand-in cannot show.

## Heavy views (#1599)

Five views are too heavy for the SQLite copy in their present form: `HEAVY_VIEWS` in `quality/bounded-read.mjs`,
`v_train_scorecard`, `v_reviewer_stats`, `v_railgun`, `v_railgun_trains` and `v_trains`. One unbounded read of
them passed 4 GB, then 6 GB (#1454, #1460), and the status MCP once stood at 5.4 GB. A view joins the set by a
measure on the owner's journal over 256 MB: `v_trains`, which the board and `review_yield` read, peaked at 619 MB
in 10.5 s; `v_railgun_weeks` stays out at 120 MB in 0.4 s (the measures are in the PR).

- **The fuse.** No reader runs them in its own process on SQLite. `boundedRead` runs the read in a child, killed
  past its memory or its time. The status MCP's budget is `HEAVY_BUDGET`, 512 MB and 45 s, through
  `journal.mjs`' `readOnlyRows`; the history and the train status keep `READ_BUDGET`, 512 MB and 120 s. A read cut
  short gives no row: the child's answer comes whole, or not at all.
- **The fallback.** Where the write store is BigQuery, a read over its budget runs once more there (`from:
  'write'`, the write store's own token). The answer's `journal` says `store: 'bigquery'` and why: "the local
  copy's v_train_scorecard is over its budget (over its 512 MB budget, stopped): read from BigQuery". The Factory
  Center shows it as the figure's tooltip. The history reads the whole history again from BigQuery, as strict as
  the first read, and its footer names the store; the train status does the same for its scorecard. Both
  BigQuery reads are bounded by `CLOUD_BUDGET`, not by the SQLite fuse.
- **The hold.** For the next 6 hours (`HEAVY_HOLD_MS`) the status MCP reads that view from BigQuery without trying
  the copy. The hold is a map in the process, never written into the copy, and `readStore()` stays as it was for
  every other view. A group of reads (`railgun`, `board`) stays on one store: when one member falls back or is
  held, the group's local rows are dropped and the whole group is read from BigQuery.
- **The deadline.** `scorecard`, `review_yield` and `railgun` answer within `HEAVY_DEADLINE_MS` (240 s: two local
  reads at their 45 s budget, then both again from BigQuery). The Factory Center's client waits 30 s more for
  them and for `train_figures`, and 90 s for every other tool.
- **Journal written here** (`RT_GCP_PROJECT=none`): there is nothing to fall back to. The tool answers no rows,
  with `journal.measured: false` and the budget in `why`, and the page reads "not measured", never 0. The hold
  keeps it from trying again for 6 hours. [#1600](https://github.com/omicron-soft/rational-trains/issues/1600)
  makes the twins fit (below), so the fallback is rare, and
  [#1602](https://github.com/omicron-soft/rational-trains/issues/1602) keeps them built where the journal is written.

### Materialised twins (#1600)

The cost was measured, not guessed: `node quality/bench/heavy-views.mjs [--file <journal>] [--views <v,…>] [--live]`
copies the journal (`VACUUM INTO`, the journal only read) and reads each heavy view and every twin under it, each in
a `boundedRead` child of 2048 MB and 300 s (`--mb`, `--s`), printing its time, peak RSS, rows and the plan's scans
with no index; `--live` reads every twin by its own SQL. Two costs made the reads heavy. Every reference to a view
expands it again, so a `*_latest` window ran once per reference, and `v_railgun_trains` read `railgun_lines` at
least 25 times. And `node:sqlite` keeps the arguments of every JavaScript function call (`newest`, `countif`,
`regexp_contains`) until the statement ends, so memory grew with the calls, not the rows.

- **What.** `MATERIALISED` in `quality/sqlite-views.mjs`: the twelve `*_latest` twins the heavy views read, and
  `test_runs_cars`, `v_cars`, `v_trains`, `v_pr_size`, `railgun_lines`, `v_railgun`, `reviewer_discounts`,
  `review_runs_facts` and `v_reviewer_stats`, which the measure named. A materialised twin reads tables and
  materialised twins only, and never the clock (`CURRENT_TIMESTAMP`, `'now'`): its rows would stand still until
  the pull. The `_scorecard_*` helpers stay views: read by their cached forms (below), none is over 64 MB (#1602).
- **How.** Each becomes three: `mv_<name>`, a table whose columns are declared as its SQL gives them (a `BOOL`
  or a list decodes as before) with an index on its keys; `<name>__live`, its own SQL, each table it reads behind
  a guard that reads no row while the table is current; and `<name>`, `mv_<name>` when current, else
  `<name>__live`, decided inside the reader's own statement, so in its own snapshot. A current read never runs the
  window.
- **Freshness.** `_gen` holds each table's generation. A trigger per table and change advances it in the
  writer's own transaction, whatever the writer: an older version's pull, a backfill, a set-aside. The pull's
  window holds the triggers (`_gen_hold`) and advances it itself when its rows changed: their count, or, at an
  equal count, their stored values compared, so an overlap read again changes nothing and a recount that only
  deletes does. `_mv` holds each twin's fingerprint
  (its rendered SQL, the fingerprints of the twins it reads, the schema of every table under it), its tables, and
  the sum of their generations it was built at. Current means both still hold. `_synced.synced_at` stays the
  pull's freshness, never the cache's.
- **The rebuild.** After each table of a pull, `refresh()` rebuilds each twin not current, from one snapshot and
  in one transaction, with the generations it read: a heavy read finds a twin live for seconds, never for the rest
  of the pull. A refresh that fails logs `FAIL  materialised twins of …`, puts
  `materialised` beside the failed tables (exit 1), and leaves the twins read live. The bench's `BUILT` line is
  the most a pull adds, every twin rebuilt: 5 s on the owner's journal.
- **An upgrade.** `ensureViews()` makes the `mv_` tables again, empty and not current, in the transaction that
  makes the views: a changed twin, column or helper under it is read live until the next pull builds it, with no
  row of its tables changed.
- **Written here.** A journal written here (`RT_GCP_PROJECT=none`) is below (#1602).

### Cached forms and the journal written here (#1602)

#1600 left `v_train_scorecard` at 440 MB, 260 MB of it compiling the statement: a materialised twin's view holds its
live branch, which SQLite compiles though it never runs, and every reference expands it again (`cars_latest` 544
times, 7,904 scans).

- **Cached forms.** Each twin over a materialised one, a materialised one aside, is made again as
  `<view>__cached`: its own SQL, every materialised twin it reads replaced by `mv_<twin>` and every other twin by its
  cached form. `_cached` names each twin a read may replace, its replacement (`mv_<twin>` for a materialised twin)
  and the materialised twins under it.
- **The read.** `query()` takes a replacement only when every materialised twin under it is current, checked in the
  read transaction it then reads in: a twin made stale after the check is still read whole, a stale one is read by
  its own view, as before. A query that names no such twin opens no transaction. Nothing is written.
- **The clock.** A cached form runs its own SQL, `'now'` included, at each read: only the tables of materialised
  twins, which never read the clock, stand still between writes. The seven-day probe window
  (`_scorecard_probe_window`) and the coverage and CRAP windows of a train not released yet close by the clock with
  no row written, and a twin over them is refused for materialisation as before. No `_scorecard_*` helper is
  materialised: by the bench, read by its cached form, none passes 64 MB.
- **Written here.** The insert's triggers leave every twin over its table not current, in the insert's own
  transaction. The seam (`journal.mjs`) then rebuilds them, at most once a second per process, and the last write's
  as the process exits. Each twin is computed into a temp table outside the write lock and put in place in a short
  transaction of its own, only while its sources hold the generations it read; when another writer holds the
  journal, the refresh gives way at once, since that writer refreshes after its own write. One that fails warns and
  is read live until the next write. On the owner's journal a write rebuilds 0 to 6 s of twins by its table
  (`static_findings` 5 s, `car_events` 3 s, with two lanes running), in the writer's own process. The views step
  of `journal-install.mjs` (`setup.sh --views`, an update's machine step) builds them for a populated journal; a
  pull's copy stays its pull's.

The bench on the owner's journal, before and after: `v_train_scorecard` 5.64 s, 431 MB, 7,904 scans with no index,
then 1.94 s, 101 MB, 35; `v_railgun_trains` 1.93 s, 152 MB, then 0.04 s, 82 MB.

### The Quality history in parts (#2112)

On a SQLite write store `history.mjs` reads in parts, one bounded child at a time (`READ_BUDGET`, 512 MB, which
stays the guard, #1460):

- **Posting, the twins first.** `refreshTwins` rebuilds the twins a write left not current in a child of its own,
  never in the posting process. A rebuild that fails, times out or passes its memory is one line,
  `== quality history: the materialised twins were not rebuilt (<why>): the heavy parts are read live`, and the
  reads go on. A preview rebuilds nothing and writes nothing.
- **The light reads together, each heavy part apart**: the scorecard, the speed figures (`readRailgun`), the trains
  (`v_trains`) and the reviewers (`v_reviewer_stats`). One over its budget is left out with its section's line,
  `not read: over its 512 MB budget on this SQLite journal; node rational-trains/quality/bench/heavy-views.mjs measures
  each view`, and the rest posts. A light read over its budget still holds the whole history.
- **A refused read** (#2111) says `not read on this host's SQLite <v> (<SQLite's message>): the deployment check
  names the read`, in the history and in the train report alike.
- **Recorded once a day.** A posting run writes each part it left out to `read_refusals`, one row a day per
  deployment, source and part (`quality/read-refusals.mjs`), its train only where the caller read for one: the train
  report's also writes a `train_events` row `read_refused` for its train; the history, deployment-wide, never
  names a train.
- **On BigQuery nothing changes**: one read, and #1599's read from BigQuery past the local copy's budget.

## What is never in it

What BigQuery's journal never holds ([Quality metrics](quality-metrics.md)): no user data, no secrets, no code,
no diffs. Branch names, commits, file paths, counts, issue titles, the text of manual steps and the values of
settings that are not secrets only. Secrets have their own place, never the journal.
