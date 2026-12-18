// @ts-check
// The journal's one seam: nothing else talks to its store (journal-945.test.mjs fails when another file imports ./bigquery.mjs or ./sqlite-journal.mjs).
// SQLite always, BigQuery optional (#17's decision 5): one store written, never both (#216), RT_GCP_PROJECT=none SQLite, else BigQuery.
// With BigQuery, journal-pull.mjs keeps this machine's SQLite copy; BigQuery is the shared truth, one writer per row.
// Reads take readStore() (#1334): the local copy while bootstrapped and fresh (#1486), else the write store; a reader whose
// answer must hold its own or another writer's newest row passes `{ from: 'write' }` and authenticates with gcloudToken().
// Append-only: a rewrite is a new row and the `*_latest` views fold a key's rows; nothing is updated or deleted, but for
// one exception (#941): journal-install.mjs' backfillRepo() sets the NULL `repo` of the first deployment's older rows.
// A writer never reads back its own write to decide anything (the streaming buffer); the station's inbox_ledger read is the one exception.
// `repo`, `rt_version` and the provenance columns (#939) are stamped by the adapter's writer only: no writer sets them itself.
// A train's state is the FURTHEST reached since the newest `forced` row, never the newest row (trains_latest holds to it).
import { createHash } from 'node:crypto';
import path from 'node:path';

import { config } from '../lib/config.mjs';
import { readSwitch } from '../lib/env-names.mjs';
import { stateDir } from '../lib/files.mjs';
import { ownProvenance } from '../lib/provenance.mjs';
import { dueSnapshot, landedDigests, SNAPSHOT_TABLE } from '../lib/settings-digest.mjs';
import { googleCloudOff, ownSettings } from '../lib/settings.mjs';
import { openDatabase } from '../lib/sqlite.mjs';
import { bqIso } from '../lib/time.mjs';
import { rtVersion } from '../lib/version.mjs';
import { Contended, dryRun as adapterDryRun, gcloudToken as googleToken, insertRows, listRows as adapterListRows, metadataToken, ofRepo, patchFields as adapterPatch, PROVENANCE_COLUMNS, patchView as adapterPatchView, putTable as adapterPut, putView as adapterPutView, query as adapterQuery, REPO_COLUMN, repoStamp, RowsRefused, stamped, SYSTEM_VERSION_COLUMN, SYSTEM_VERSION_TABLES, tableMeta as adapterMeta } from './bigquery.mjs';
import { benchCopy, COPY_REFUSED, dryRun as sqliteDryRun, fileQuery, insertRows as sqliteInsert, INTO_COPY, markReload, mirrorJournal, query as sqliteQuery, readOnlyJournal, readyJournal, refreshWritten, RowsInvalid, setAsideCopy } from './sqlite-journal.mjs';
import { ensureTables, journalFile, journalTables, pulledTables, tableSchema } from './sqlite-schema.mjs';

export { journalToken as gcloudToken, metadataToken };
export { Contended, COPY_REFUSED, ofRepo, PROVENANCE_COLUMNS, REPO_COLUMN, repoStamp, RowsRefused, SYSTEM_VERSION_COLUMN, SYSTEM_VERSION_TABLES };

/** @import { Input, Table } from '../types/journal.generated.d.ts' */
/** @import { Provenance } from '../lib/provenance.mjs' */

/** @typedef {string | { bigquery: string, sqlite: string, bools?: string[] }} Sql */
/** @typedef {'sqlite' | 'bigquery'} Store */
/** @typedef {{ from?: 'read' | 'write' }} From */

/** @type {Store | undefined} */
let writes;
/** @typedef {{ store: Store, at: number }} Held */
/** @type {Held | undefined} */
let held;

/** Read once per process, and never by a probe. @returns {Store} */
export function writeStore() {
  writes ??= googleCloudOff(ownSettings()) ? 'sqlite' : 'bigquery';
  return writes;
}

/** How often a process re-reads its copy's synced_at (#1486). */
export const RECHECK_MS = 60_000;

/**
 * SQLite where it is written; else the copy while pullReady() and synced within the freshness limit, checked again once
 * RECHECK_MS has passed; BigQuery, once answered, for the rest of the process (#1486).
 * @param {{ write: Store, ready: () => boolean, syncedAt: () => string | null, now: number, held?: Held, limit?: number }} o @returns {Held}
 */
export function readStoreOf({ write, ready, syncedAt: synced, now, held: was, limit = staleMs() }) {
  if (write === 'sqlite') return { store: 'sqlite', at: now };
  if (was && (was.store === 'bigquery' || now - was.at <= RECHECK_MS)) return was;
  const at = ready() ? synced() : null;
  return { store: at != null && now - Date.parse(at) <= limit ? 'sqlite' : 'bigquery', at: now };
}

/** @returns {Store} */
export function readStore() {
  held = readStoreOf({ write: writeStore(), ready: () => pullReady(), syncedAt: () => syncedAt(), now: Date.now(), held });
  return held.store;
}

/** The read store answered so far, without a check: a parent's choice its journal-sync.mjs children keep. @returns {Store | undefined} */
export const heldStore = () => held?.store;

/** A child's read, or a parent's, came from BigQuery: so do this process's next ones. */
export function holdBigQuery() {
  held = { store: 'bigquery', at: Date.now() };
}

/**
 * One operation's reads from one store (#1486): when the read store turns during `run`, its rows are dropped and it runs
 * again, once, on BigQuery, taking its token afresh. @template T @param {(store: Store) => Promise<T>} run
 * @param {{ store?: () => Store }} [o] @returns {Promise<T>}
 */
export async function onOneStore(run, { store = readStore } = {}) {
  const first = store();
  try {
    const got = await run(first);
    if (store() === first) return got;
  } catch (error) {
    if (store() === first) throw error;
  }
  return run(store());
}

/** @param {From} [o] @returns {Store} */
const storeOf = (o) => (o?.from === 'write' ? writeStore() : readStore());

/** The identity the pull stamps on `_synced`: a copy of another project, dataset, repository or install is not this one's. */
export function pullSource() {
  const { project, dataset } = config();
  return `${project}.${dataset} ${repoStamp() ?? ''}`;
}

/**
 * Every pulled table bootstrapped from `source`; no file, no `_synced`, one row missing or another source's is false.
 * Opened read-only, so a check never makes the file.
 * @param {{ file?: string, source?: () => string, tables?: readonly string[] }} [o] @returns {boolean}
 */
export function pullReady({ file = journalFile(), source = pullSource, tables = pulledTables() } = {}) {
  let db = null;
  try {
    db = readOnlyJournal(file);
    if (!db) return false;
    const done = new Set(db.prepare('SELECT tbl FROM _synced WHERE source = ? AND bootstrapped_at IS NOT NULL').all(source()).map((r) => String(r.tbl)));
    return tables.length > 0 && tables.every((table) => done.has(table));
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

/** A record older than RT_JOURNAL_PULL_MIN asks the 5 minutes every pull ran at before it (#2261). */
export const LEGACY_PULL_MINUTES = 5;
/** Past the cadence: a pull's own run (87 s measured, 4 min seen) and the schedule's lateness (#2261). */
const PULL_RUN_MS = 10 * 60_000;

/** The minutes between two scheduled pulls (RT_JOURNAL_PULL_MIN). @param {{ get: (key: string) => unknown }} [settings] */
export const pullMinutes = (settings = ownSettings()) => Number(settings.get('journalPullMinutes')) || LEGACY_PULL_MINUTES;

/** The one freshness limit of the copy (#2261): the cadence and a pull's run, so a healthy schedule never reads stale. @param {{ get: (key: string) => unknown }} [settings] */
export const staleMs = (settings) => pullMinutes(settings) * 60_000 + PULL_RUN_MS;

/**
 * The oldest `synced_at` of `tables` pulled from `source` (#1336): a successful read of a table advances it, a failed one
 * never does. Null when one of them has none, or there is no copy.
 * @param {{ file?: string, source?: () => string, tables?: readonly string[] }} [o] @returns {string | null}
 */
export function syncedAt({ file = journalFile(), source = pullSource, tables = pulledTables() } = {}) {
  let db = null;
  try {
    db = readOnlyJournal(file);
    if (!db || !tables.length) return null;
    const at = new Map(db.prepare('SELECT tbl, synced_at FROM _synced WHERE source = ?').all(source()).map((r) => [String(r.tbl), r.synced_at == null ? null : String(r.synced_at)]));
    const each = tables.map((table) => at.get(table) ?? null);
    return each.includes(null) ? null : /** @type {string[]} */ (each).sort()[0];
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** @typedef {{ store: Store, synced_at: string | null, stale: boolean, why: string | null }} Freshness */

/**
 * How old the journal a read takes is: the local copy's oldest `synced_at`, stale past the freshness limit; BigQuery read
 * directly, or a journal written here, is never behind, and a read from BigQuery past a stale copy keeps that copy's `synced_at`.
 * @param {{ now?: () => number, store?: Store, write?: Store, limit?: number } & Parameters<typeof syncedAt>[0]} [o] @returns {Freshness}
 */
export function freshness({ now = Date.now, store = readStore(), write = writeStore(), limit = staleMs(), ...o } = {}) {
  if (write === 'sqlite') return { store, synced_at: null, stale: false, why: null };
  const at = syncedAt(o);
  const age = at == null ? null : now() - Date.parse(at);
  if (store === 'bigquery') return { store, synced_at: at, stale: false, why: cloudWhy(at, age, limit) };
  const stale = age == null || !(age <= limit);
  return { store, synced_at: at, stale, why: stale ? (at == null ? 'a table of the local copy has no successful pull' : `the local copy was last synced ${at}, over ${limit / 60_000} minutes ago: the pull is failing or not scheduled`) : null };
}

/** Why a read went to BigQuery: no copy, or one past the limit now or earlier in this process. @param {string | null} at @param {number | null} age @param {number} limit */
const cloudWhy = (at, age, limit) => {
  if (at == null) return 'no complete local copy of this journal yet (journal-pull.mjs makes it): read from BigQuery';
  return `the local copy was last synced ${at}, ${Number(age) > limit ? `over ${limit / 60_000} minutes ago` : 'and was stale earlier in this process'}: read from BigQuery`;
};

const pullsHere = () => {
  if (writeStore() === 'sqlite') throw new Error('the SQLite journal is the write store here (RT_GCP_PROJECT=none): nothing is pulled into it');
};

/** The pull's side of a journal file (#1335): never where the journal is written, by this process's switch or by the file's own marks (#1444). @param {string} file */
export function openMirror(file) {
  pullsHere();
  return mirrorJournal(file, { views: path.resolve(file) === path.resolve(journalFile()) });
}

/** #1474 @param {string} file @param {Parameters<typeof setAsideCopy>[1]} o */
export function healMirror(file, o) {
  pullsHere();
  return setAsideCopy(file, o);
}

/**
 * After backfillRepo() (#941): the first deployment's copy of `tables`, which held their NULL `repo` rows, loaded in
 * full again at the next pull. @param {readonly string[]} tables @param {{ project?: string, dataset?: string, file?: string }} [o] @returns {number}
 */
export function reloadMirror(tables, { project = config().project, dataset = config().dataset, file = journalFile(stateDir(undefined, null)) } = {}) {
  return markReload(file, tables, `${project}.${dataset} `);
}

/** The journal, or one of its tables, as a caption names it: local mode has no dataset to read. @param {string} [table] @param {From} [o] @returns {string} */
export function journalName(table, o) {
  if (storeOf(o) === 'sqlite') return table ? `\`${table}\` in the SQLite journal` : 'the SQLite journal';
  return `\`${config().dataset}${table ? `.${table}` : ''}\``;
}

/** Exported as gcloudToken: the write store's, which a writer and a `{ from: 'write' }` read take; SQLite needs no gcloud. @returns {string} */
function journalToken() {
  return writeStore() === 'sqlite' ? 'sqlite' : googleToken();
}

/** An ordinary read's token: none to ask gcloud for while the read store is local. @param {From} [o] @returns {string} */
export function readToken(o) {
  return storeOf(o) === 'sqlite' ? 'sqlite' : googleToken();
}

/** @param {{ token?: string }} opts */
const cloudToken = (opts) => {
  if (opts?.token === 'sqlite') throw new Error("a BigQuery read was given the local journal's token: a `{ from: 'write' }` read takes gcloudToken(), not readToken()");
};

/**
 * As BigQuery's writer works them out: `repo` undefined is this deployment's, null none; `rt_version` and the provenance
 * on SYSTEM_VERSION_TABLES only, undefined this process's own, null none.
 * @param {string} table @param {{ repo?: string | null, version?: string | null, provenance?: Provenance | null }} o
 */
const stampsOf = (table, { repo, version, provenance }) => {
  const every = SYSTEM_VERSION_TABLES.includes(table);
  return {
    repo: repo === undefined ? repoStamp() : repo,
    version: every ? (version === undefined ? rtVersion() : version) : null,
    provenance: every ? (provenance === undefined ? ownProvenance() : provenance) : null,
  };
};

const STAMPED = new Set([REPO_COLUMN, SYSTEM_VERSION_COLUMN, ...PROVENANCE_COLUMNS]);

/** @param {{ name: string }[]} fields a schema file's columns @returns {string[]} */
export const writersColumns = (fields) => fields.map((field) => field.name).filter((name) => !STAMPED.has(name));

/** Only the writer sets it. @param {string} column */
export const isStamped = (column) => STAMPED.has(column);

/** @typedef {Record<string, any>} Row */
/** @typedef {(row: Row) => string} IdOf */

const at = (/** @type {Row} */ r) => `:${r.recorded_at}`;
// Two runs of one reviewer on one merge commit, written in one call, are two rows, never one the dedupe keeps.
const run = (/** @type {Row} */ r) => (r.train_run_at ? `:${r.train_run_at}` : '');

const INSERT_ID_MAX = 128;
/** @param {string} id */
const cappedId = (id) => (id.length <= INSERT_ID_MAX ? id : createHash('sha256').update(id).digest('hex'));

/** A conductor's reply by its words (#2271): the same answer put again is one reply, another answer a new one. @param {unknown} text */
export const replyKey = (text) => createHash('sha256').update(String(text)).digest('hex').slice(0, 12);

/** A reply's own key, never its message's nor its receipt's (#2271). @type {IdOf} */
const messageRowId = (r) => cappedId(`${r.repo ?? ''}:${r.message_id}:${r.reply_text == null ? (r.read_at ?? 'sent') : `reply:${replyKey(r.reply_text)}`}`);

/** An empty identity keeps the id written before #1197, so a retried request still collapses; NULL and '' are one. @type {IdOf} */
const testFileId = (r) => {
  const identity = [r.suite, r.component, r.target].map((v) => v ?? '');
  if (!identity.some(Boolean)) return `${r.run_id}:${r.path}:${r.source}`;
  return createHash('sha256').update([r.run_id, r.path, r.source, ...identity].join('\n')).digest('hex');
};

/** @type {Readonly<Record<string, IdOf>>} */
export const ID_OF = Object.freeze({
  review_runs: (r) => `${r.pr}:${r.head}:${r.reviewer}${at(r)}${run(r)}`,
  findings: (r) => `${r.pr}:${r.head}:${r.finding_id}${at(r)}${run(r)}`,
  review_rounds: (r) => `${r.pr}:${r.round}:${r.head}${at(r)}`,
  finding_status: (r) => `${r.finding_key}:${r.status}:${r.head}${at(r)}`,
  cars: (r) => `${r.pr}${at(r)}`,
  car_events: (r) => `${r.event_id}${at(r)}`,
  car_costs: (r) => `${r.pr}${at(r)}`,
  // The turn alone, never its write moment: a retried write is the same turn (#1752).
  turn_usage: (r) => cappedId(`${r.repo ?? ''}:${r.car_issue}:${r.execution}:${r.turn}`),
  // A revision's file alone, as the turn is (#1740).
  locked_tests: (r) => cappedId(`${r.repo ?? ''}:${r.car_issue}:${r.revision}:${r.path ?? ''}`),
  gemini_runs: (r) => `${r.execution}${at(r)}`,
  sweep_runs: (r) => `${r.run_id}${at(r)}`,
  e2e_runs: (r) => `${r.run_id}${at(r)}`,
  test_runs: (r) => `${r.run_id}:${r.source}`,
  test_files: testFileId,
  coverage_dirs: (r) => `${r.run_id}:${r.dir}:${r.source}`,
  trains: (r) => `${r.event_id}${at(r)}`,
  train_events: (r) => `${r.event_id}${at(r)}`,
  manual_steps: (r) => `${r.event_id}${at(r)}`,
  gate_runs: (r) => `${r.run_id}${at(r)}`,
  usage_reads: (r) => `${r.read_id}${at(r)}`,
  car_diffs: (r) => `${r.pr}:${r.head}:${r.path}${at(r)}`,
  car_commits: (r) => `${r.pr}:${r.sha}:${r.path ?? ''}${at(r)}`,
  // The same file and caption stored again are the same proof (#1507); a corrected caption is a new row (#1622).
  car_proofs: (r) => cappedId(`${r.pr}:${r.head}:${r.sha256}:${r.caption ?? ''}`),
  main_commits: (r) => `${r.sha}:${r.path ?? ''}${at(r)}`,
  // A digest's snapshot is its content: written again under the same digest, it is the same rows.
  settings_snapshots: (r) => `${r.digest}:${r.key}`,
  // A run's row and the same row written again with its delivered push are two rows, never one the dedupe keeps.
  probe_runs: (r) => `${r.target}${at(r)}:${r.pushed ?? ''}`,
  inbox_ledger: (r) => `${r.file}${at(r)}`,
  journal_identity: (r) => `${r.key}${at(r)}`,
  policy_moments: (r) => `${r.moment}:${r.at}${at(r)}`,
  // The day is the key: a part not read again that day is the same row (#2111).
  read_refusals: (r) => cappedId(String(r.refusal_id)),
  deployment_health: (r) => cappedId(String(r.check_id)),
  notifications: (r) => cappedId(`${r.notification_id}${at(r)}`),
  // A message is one row however often its file is taken, and its receipt one more (#1939).
  // One row per action however often its file is taken (#2207).
  finding_actions: (r) => cappedId(`${r.install}:${r.action_id}`),
  owner_messages: messageRowId,
  // A value as long as a car's title would pass BigQuery's 128 characters: hashed past it, the short ids unchanged (#833).
  train_inputs: (r) => cappedId(`${r.event_id}:${r.said_at}`),
  // A task scored again is a new row at its own recorded_at; v_benchmark keeps the newest per repository, task, run and arm. #799
  // Hashed: BigQuery caps an insertId at 128 characters, and a task id with a repository stamp can pass it (#866).
  benchmark_runs: (r) => createHash('sha256').update([r.set_name, r.arm, r.run_id, r.task, r.recorded_at, r.repo ?? ''].join('\n')).digest('hex'),
});

export const FINDING_STATUSES = Object.freeze(['open', 'fixed', 'false', 'known', 'other', 'merged']);

/** #1584: a status is a verdict's, so a row without its verifier and head is refused. @param {Row} row */
export function statusRefusal(row) {
  if (!row?.finding_key) return 'it names no finding_key';
  if (!FINDING_STATUSES.includes(String(row.status))) return `"${row.status}" is no status (${FINDING_STATUSES.join(', ')})`;
  if (!row.verifier) return 'its verdict names no verifier';
  return /^[0-9a-f]{40}$/.test(String(row.head ?? '')) ? null : 'its verdict names no head';
}

/** @type {Readonly<Record<string, (row: Row) => string | null>>} */
const ROW_REFUSALS = Object.freeze({ finding_status: statusRefusal });

/** @typedef {{ token: string, idOf?: IdOf, fetchImpl?: typeof fetch, project?: string, dataset?: string, limits?: { maxRows?: number, maxBytes?: number }, repo?: string | null, version?: string | null, provenance?: Provenance | null }} AppendOptions */

/** @template {Table} T @param {T} table @param {Input<T>[]} rows @param {AppendOptions} opts @returns {Promise<number>} */
export function append(table, rows, opts) { return appendRows(table, rows, opts); }

/**
 * Throws with the first refusal: a bad row refuses the whole request, never half a run. `repo`/`version` null stamps nothing.
 * @param {string} table
 * @param {Row[]} rows
 * @param {AppendOptions} opts
 * @returns {Promise<number>} the rows written
 */
export async function appendRows(table, rows, { token, idOf, fetchImpl, project, dataset, limits, repo, version, provenance }) {
  const id = idOf ?? ID_OF[table];
  if (!id) throw new Error(`no such table here: ${table}`);
  const refused = rows.map((row, i) => [i, ROW_REFUSALS[table]?.(row)]).find(([, why]) => why);
  if (refused) throw new RowsRefused(`${table}: row ${refused[0]} refused: ${refused[1]}`);
  const target = { token, fetchImpl, project, dataset, limits, ...stampsOf(table, { repo, version, provenance }) };
  if (table === SNAPSHOT_TABLE) return insertSnapshot(rows, id, target);
  const written = await insertWith(table, rows, id, target);
  if (rows.length && Object.hasOwn(ID_OF, table)) await snapshotOnce({ token, fetchImpl, project, dataset, limits });
  return written;
}

/** @param {string} table @param {Row[]} rows @param {IdOf} idOf @param {Omit<AppendOptions, 'idOf' | 'repo' | 'version' | 'provenance'> & { repo: string | null, version: string | null, provenance: Provenance | null }} o */
async function insertWith(table, rows, idOf, { token, fetchImpl, project, dataset, limits, repo, version, provenance }) {
  if (writeStore() === 'bigquery') return insertRows(table, rows, { token, idOf, fetchImpl, project, dataset, limits, repo, version, provenance });
  let written;
  try {
    written = sqliteInsert(table, rows.map((row) => stamped(row, repo, version, provenance)), { idOf });
  } catch (error) {
    throw error instanceof RowsInvalid ? new RowsRefused(error.message, { cause: error }) : intoCopy(error);
  }
  refreshed();
  return written;
}

const REFRESH_MS = 1000;
let refreshedAt = 0;
let trailing = false;

/** #1602: the write store's twins over the rows just written rebuilt, at most once a second, the last write's before the process ends. */
function refreshed() {
  const wait = refreshedAt + REFRESH_MS - Date.now();
  if (wait <= 0) return refreshNow();
  if (trailing) return;
  if (!process.listeners('exit').includes(trail)) process.on('exit', trail);
  trailing = true;
  setTimeout(trail, wait).unref();
}

const trail = () => trailing && refreshNow();

/** One that fails is read live, and the rows stand. */
function refreshNow() {
  trailing = false;
  refreshedAt = Date.now();
  try {
    refreshWritten();
  } catch (error) {
    process.stderr.write(`warning: the journal's materialised twins were not rebuilt (${String(error instanceof Error ? error.message : error).replace(/\s+/g, ' ').slice(0, 300)}): they are read live until the next write rebuilds them\n`);
  }
}

/** #1474 @param {unknown} error */
function intoCopy(error) {
  if (/** @type {{ code?: unknown }} */ (error)?.code !== INTO_COPY) return error;
  const from = ownSettings().sourceOf('project');
  const where = from?.file ? `${from.file}, line ${from.line}` : "this process's environment";
  const why = `RT_GCP_PROJECT=none, from ${where}, makes the SQLite journal this process's write store, and ${journalFile()} is ${/** @type {Error} */ (error).message}: nothing is written into it. Where this deployment's journal is BigQuery, take the none out there; a deployment that turns local moves its copy aside first`;
  return Object.assign(new Error(why, { cause: error }), { code: INTO_COPY });
}

/** Where a digest's snapshot lands: the journal, and the repo its rows carry. @param {{ project?: string, dataset?: string, repo: string | null }} o */
const destination = ({ project, dataset, repo }) => `${writeStore() === 'sqlite' ? journalFile() : `${project ?? config().project}.${dataset ?? config().dataset}`} ${repo ?? ''}`;

/**
 * A digest already landed at its destination is left out; one is kept only once its whole write went in, so a failed
 * or partial one is written again (#1333).
 * @param {Row[]} rows @param {IdOf} idOf @param {Parameters<typeof insertWith>[3]} target
 */
async function insertSnapshot(rows, idOf, target) {
  const where = destination(target);
  const kept = landedDigests();
  const fresh = new Set([...new Set(rows.map((r) => String(r.digest)))].filter((d) => !kept.has(where, d)));
  const due = rows.filter((r) => fresh.has(String(r.digest)));
  if (!due.length) return 0;
  const written = await insertWith(SNAPSHOT_TABLE, due, idOf, target);
  try {
    kept.add(where, [...fresh]);
  } catch (error) {
    process.stderr.write(`warning: the settings snapshot landed, but the state file did not take it (${String(error instanceof Error ? error.message : error).slice(0, 300)}): it is written again next time\n`);
  }
  return written;
}

let snapshotTried = false;

/** Once a process, after its first row: a failed snapshot warns and the row stands; the state file moves only once it landed (#938). @param {Omit<AppendOptions, 'idOf' | 'repo' | 'version' | 'provenance'>} target */
async function snapshotOnce(target) {
  if (snapshotTried || readSwitch('QUALITY_OFF') === '1') return;
  snapshotTried = true;
  try {
    const stamps = { ...target, ...stampsOf(SNAPSHOT_TABLE, {}) };
    const due = dueSnapshot({ context: ownProvenance({ withContext: true }).settings, where: destination(stamps) });
    if (!due) return;
    await insertWith(SNAPSHOT_TABLE, due.rows, ID_OF[SNAPSHOT_TABLE], stamps);
    due.landed();
  } catch (error) {
    process.stderr.write(`warning: the settings snapshot was not written (${String(error instanceof Error ? error.message : error).replace(/\s+/g, ' ').slice(0, 300)}): the rows it rode with are written all the same\n`);
  }
}

/** A malformed pair throws on either store. @param {Sql} sql @returns {string} */
function bigqueryText(sql) {
  if (typeof sql !== 'object' || sql === null) return sql;
  if (typeof sql.bigquery !== 'string' || typeof sql.sqlite !== 'string') throw new Error('a dialect pair is { bigquery, sqlite, bools? }, each an SQL text');
  return sql.bigquery;
}

/** @template T @param {() => T | Promise<T>} run @returns {Promise<T>} */
const later = async (run) => run();

/** A value from outside goes in `params`, as `@name`, never quoted in. Values come back as strings, as BigQuery's REST answer gives them. @param {Sql} sql @param {{ token: string, fetchImpl?: typeof fetch, project?: string, retryMs?: number, params?: Record<string, string> | null } & From} opts @returns {Promise<Row[]>} */
export function query(sql, opts) {
  return later(() => {
    const text = bigqueryText(sql);
    if (storeOf(opts) === 'sqlite') return sqliteQuery(sql, opts);
    cloudToken(opts);
    return adapterQuery(text, opts);
  });
}

export class JournalMissing extends Error {}

class JournalIncompatible extends Error {}

const OLDER = /no such (table|column): ([\w.]+)/;

/**
 * query() that writes nothing (#798): SQLite's file read as readOnlyJournal opens it, JournalMissing when there is none,
 * JournalIncompatible when it predates a table, view or column the read names, since this open never upgrades it (#834).
 * A pulled copy is no write store: one lacking a name (another deployment's pull lays no views) is made ready, then read (#1341).
 * @param {Sql} sql @param {{ token: string, fetchImpl?: typeof fetch, project?: string, params?: Record<string, string> | null } & From} opts @returns {Promise<Row[]>}
 */
export function readOnlyQuery(sql, opts) {
  if (storeOf(opts) !== 'sqlite') return query(sql, opts);
  return later(() => {
    bigqueryText(sql);
    const db = readOnlyJournal();
    if (!db) throw new JournalMissing('there is no SQLite journal here yet: nothing to read, and a read makes none');
    try {
      return sqliteQuery(sql, { params: opts.params, db });
    } catch (error) {
      const older = OLDER.exec(/** @type {Error} */ (error).message);
      if (older && writeStore() !== 'sqlite') return sqliteQuery(sql, { params: opts.params });
      if (older) throw new JournalIncompatible(`the SQLite journal here predates its ${older[1]} ${older[2]}: the next tool that writes to it brings it up to date, and a read changes nothing`, { cause: error });
      throw error;
    } finally {
      db.close();
    }
  });
}

export { benchCopy };

/** quality/bench/heavy-views.mjs' read of its copy, in boundedRead's child (#1600). @param {{ file: string, sql: Sql }} o @returns {Row[]} */
export const benchRows = ({ file, sql }) => fileQuery(file, sql);

/** readOnlyQuery() as boundedRead's child calls it (#1599): its rows come back whole, or not at all. @param {{ sql: Sql, token?: string | null }} o */
export const readOnlyRows = ({ sql, token }) => readOnlyQuery(sql, { token: token ?? readToken() });

/** @param {Sql} sql @param {{ token: string, fetchImpl?: typeof fetch, project?: string } & From} opts @returns {Promise<void>} */
export function dryRun(sql, opts) {
  return later(() => {
    const text = bigqueryText(sql);
    if (storeOf(opts) === 'sqlite') return sqliteDryRun(sql);
    cloudToken(opts);
    return adapterDryRun(text, opts);
  });
}

/** The SQLite dryRun on a ':memory:' journal made as the store's (#2111), never the installation's; close it after. */
export function scratchDryRun() {
  const db = readyJournal(openDatabase(':memory:'));
  return { prepare: (/** @type {Sql} */ sql) => sqliteDryRun(sql, { db }), close: () => db.close() };
}

/** @typedef {import('./bigquery.mjs').TableOptions} TableOptions */

/**
 * A table's rows, `fields` alone, read with no query job: BigQuery's tabledata.list, which Data Editor allows (#1071).
 * @param {string} table @param {readonly string[]} fields @param {TableOptions & From} opts @returns {Promise<Row[]>}
 */
export function tableRows(table, fields, opts) {
  return later(() => {
    for (const name of [table, ...fields]) if (!/^[A-Za-z_]\w*$/.test(name)) throw new Error(`not a journal name: ${JSON.stringify(name)}`);
    if (storeOf(opts) === 'sqlite') return sqliteQuery(`SELECT ${fields.join(', ')} FROM ${table}`);
    cloudToken(opts);
    return adapterListRows(table, fields, opts);
  });
}

/** @template T @param {string} what @param {() => Promise<T>} call @returns {Promise<T>} */
const onBigQuery = (what, call) =>
  later(() => {
    if (writeStore() === 'sqlite') throw new Error(`${what}: the SQLite journal keeps no table metadata; its own open makes its tables (sqliteTables)`);
    return call();
  });

/** @param {string} table @param {TableOptions} opts @returns {Promise<import('./bigquery.mjs').TableMeta | null>} */
export function tableMeta(table, opts) {
  return onBigQuery('tableMeta', () => adapterMeta(table, opts));
}

/** @param {string} table @param {import('./bigquery.mjs').TableSpec} spec @param {TableOptions} opts @returns {Promise<void>} */
export function putTable(table, spec, opts) {
  return onBigQuery('putTable', () => adapterPut(table, spec, opts));
}

/** @param {string} table @param {readonly import('./bigquery.mjs').TableField[]} fields @param {TableOptions} opts @returns {Promise<void>} */
export function patchFields(table, fields, opts) {
  return onBigQuery('patchFields', () => adapterPatch(table, fields, opts));
}

/** @typedef {import('./bigquery.mjs').ViewSpec} ViewSpec */

/** Contended where the view is there already. @param {string} view @param {ViewSpec} spec @param {TableOptions} opts @returns {Promise<void>} */
export function putView(view, spec, opts) {
  return onBigQuery('putView', () => adapterPutView(view, spec, opts));
}

/** Only while the view's etag is `etag`, else Contended. @param {string} view @param {ViewSpec} spec @param {string} etag @param {TableOptions} opts @returns {Promise<void>} */
export function patchView(view, spec, etag, opts) {
  return onBigQuery('patchView', () => adapterPatchView(view, spec, etag, opts));
}

/** The journal's own open makes its views, owned by version (#930), and builds its materialised twins (#1602): the version that owns them after it. The process's one connection stays open. @returns {string | null} */
export function sqliteViews() {
  const db = readyJournal(openDatabase(journalFile()));
  refreshWritten(db);
  const owner = db.prepare("SELECT value FROM _meta WHERE key = 'views_version'").get()?.value;
  return owner == null ? null : String(owner);
}

/**
 * Applied, the journal's own open brings its tables up to the schema files; else a read that changes nothing says what it would.
 * @param {{ apply: boolean }} o @returns {{ created: string[], added: string[] }} added as `table.column`
 */
export function sqliteTables({ apply }) {
  if (apply) {
    const db = openDatabase(journalFile());
    const made = ensureTables(db);
    readyJournal(db);
    return made;
  }
  const db = readOnlyJournal();
  try {
    const have = (/** @type {string} */ table) => (db ? db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map((r) => String(r.name)) : []);
    const tables = journalTables().map((table) => ({ table, columns: have(table) }));
    return {
      created: tables.filter((t) => !t.columns.length).map((t) => t.table),
      added: tables.filter((t) => t.columns.length).flatMap((t) => tableSchema(t.table).filter((f) => !t.columns.includes(f.name)).map((f) => `${t.table}.${f.name}`)),
    };
  } finally {
    db?.close();
  }
}

/** Every part must be there: an id with a hole in it would be the same id for two different facts. @param {...(string | number | boolean)} parts */
export function eventId(...parts) {
  if (!parts.length) throw new Error('an event id needs at least one part');
  for (const part of parts) if (part == null || String(part) === '') throw new Error(`an event id has an empty part: ${JSON.stringify(parts)}`);
  return parts.map(String).join(':');
}

/** In the order a train moves through them; signal.mjs reads them from here. */
export const TRAIN_STATES = Object.freeze(['draft', 'ready', 'running', 'arrived', 'closed']);

/** @param {unknown} state */
const rank = (state) => TRAIN_STATES.indexOf(String(state));

const iso = bqIso;

/** @param {unknown} v @param {number} max */
const short = (v, max = 200) => (v == null || String(v).trim() === '' ? null : String(v).trim().slice(0, max));

/**
 * The same move written twice is one event; a `forced` move back is its own and starts trainState's new epoch.
 * @param {{ train: number, state: string, from?: string | null, forced?: boolean, kind?: string | null, shortName?: string | null, version?: string | null, source: string, recordedAt?: string, detail?: string | null }} o
 * @returns {Row}
 */
export function trainStateRow({ train, state, from = null, forced = false, kind = null, shortName = null, version = null, source, recordedAt = new Date().toISOString(), detail = null }) {
  const n = Number(train);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`a train is its issue number, not "${train}"`);
  if (rank(state) < 0) throw new Error(`not a train state: ${state} (one of ${TRAIN_STATES.join(', ')})`);
  if (!short(source, 40)) throw new Error('a row names its writer (source)');
  const when = iso(recordedAt);
  if (!when) throw new Error(`not a moment: ${recordedAt}`);
  const back = Boolean(forced);
  return {
    event_id: back ? eventId(n, 'state', state, 'forced', when) : eventId(n, 'state', state),
    train_issue: n,
    recorded_at: when,
    source: short(source, 40),
    state,
    forced: back,
    from_state: rank(from) >= 0 ? from : null,
    kind: short(kind, 40),
    short_name: short(shortName, 100),
    version: short(version, 40),
    detail: short(detail),
  };
}

/** @param {Row[]} rows @param {number} train @returns {{ state: string, state_at: string, forced_at: string | null } | null} */
export function trainState(rows, train) {
  const mine = (rows ?? []).filter((r) => Number(r?.train_issue) === Number(train) && rank(r.state) >= 0 && iso(r.recorded_at));
  if (!mine.length) return null;
  const forced = mine.filter((r) => r.forced === true || r.forced === 'true').map((r) => /** @type {string} */ (iso(r.recorded_at))).sort();
  const since = forced.at(-1) ?? null;
  const epoch = mine.filter((r) => since == null || /** @type {string} */ (iso(r.recorded_at)) >= since);
  const top = Math.max(...epoch.map((r) => rank(r.state)));
  const reached = epoch.filter((r) => rank(r.state) === top).map((r) => /** @type {string} */ (iso(r.recorded_at))).sort();
  return { state: TRAIN_STATES[top], state_at: reached[0], forced_at: since };
}

/** @param {{ train: number, step: string, status: 'open' | 'done' | 'dropped', issue?: number | null, ordinal?: number | null, title?: string | null, why?: string | null, blocks?: string | null, owner?: string | null, ts?: string | null, kind?: string | null, source: string, recordedAt?: string }} o @returns {Row} */
export function manualStepRow({ train, step, status, issue = null, ordinal = null, title = null, why = null, blocks = null, owner = null, ts = null, kind = null, source, recordedAt = new Date().toISOString() }) {
  const n = Number(train);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`a train is its issue number, not "${train}"`);
  if (!['open', 'done', 'dropped'].includes(status)) throw new Error(`a manual step is open, done or dropped, not "${status}"`);
  const when = iso(recordedAt);
  if (!when) throw new Error(`not a moment: ${recordedAt}`);
  return {
    event_id: eventId(step, status),
    step_id: eventId(step),
    train_issue: n,
    recorded_at: when,
    source: short(source, 40),
    status,
    issue: issue == null ? null : Number(issue),
    ordinal: ordinal == null ? null : Number(ordinal),
    title: short(title),
    why: short(why),
    blocks: short(blocks, 40),
    owner: short(owner, 40),
    ts: iso(ts),
    kind: short(kind, 40),
  };
}

/** @param {{ train: number, stage: string, key: string | number, ts: string, carIssue?: number | null, pr?: number | null, lane?: string | null, detail?: string | null, link?: string | null, exceptionSessionPct?: number | null, newErrorTypes?: number | null, source: string, recordedAt?: string }} o @returns {Input<'train_events'>} */
export function trainEventRow({ train, stage, key, ts, carIssue = null, pr = null, lane = null, detail = null, link = null, exceptionSessionPct = null, newErrorTypes = null, source, recordedAt = new Date().toISOString() }) {
  const n = Number(train);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`a train is its issue number, not "${train}"`);
  const when = iso(recordedAt);
  const happened = iso(ts);
  if (!when || !happened) throw new Error(`not a moment: ${!when ? recordedAt : ts}`);
  return {
    event_id: eventId(n, stage, key),
    train_issue: n,
    ts: happened,
    recorded_at: when,
    source: short(source, 40),
    stage: short(stage, 60),
    car_issue: carIssue == null ? null : Number(carIssue),
    pr: pr == null ? null : Number(pr),
    lane: short(lane, 40),
    detail: short(detail),
    link: short(link, 500),
    exception_session_pct: exceptionSessionPct == null ? null : Number(exceptionSessionPct),
    new_error_types: newErrorTypes == null ? null : Number(newErrorTypes),
  };
}

/**
 * Each input's newest value of these trains; `alsoManual` adds every train's manual-tail inputs, a closed train's among them.
 * @param {number[]} trains @param {{ alsoManual?: boolean }} [o] @returns {{ bigquery: string, sqlite: string }}
 */
export function trainInputsSql(trains, { alsoManual = false } = {}) {
  const list = trains.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const from = 'FROM `{{project}}.{{dataset}}.train_inputs`';
  const newest = 'ROW_NUMBER() OVER (PARTITION BY train_issue, input ORDER BY said_at DESC)';
  const which = (/** @type {string} */ inList) => {
    const mine = list.length ? `train_issue ${inList}` : 'FALSE';
    return `${alsoManual ? `(${mine} OR input LIKE 'manual%')` : mine} AND ${ofRepo(null, { raw: true })}`;
  };
  return {
    bigquery: [
      "SELECT train_issue, input, value, FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', said_at) AS said_at",
      from,
      `WHERE ${which(`IN UNNEST([${list.join(', ')}])`)}`,
      `QUALIFY ${newest} = 1`,
    ].join('\n'),
    sqlite: [
      "SELECT train_issue, input, value, format_timestamp('%Y-%m-%dT%H:%M:%SZ', said_at) AS said_at FROM (",
      `  SELECT train_issue, input, value, said_at, ${newest} AS rn ${from}`,
      `  WHERE ${which(`IN (${list.join(', ')})`)}`,
      ') WHERE rn = 1',
    ].join('\n'),
  };
}

/** The same value written again is one event; the newest said_at per input is the input now. @param {{ train: number, input: string, value: string, saidAt: string }} o @returns {Input<'train_inputs'>} */
export function trainInputRow({ train, input, value, saidAt }) {
  const n = Number(train);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`a train is its issue number, not "${train}"`);
  const when = iso(saidAt);
  if (!when) throw new Error(`not a moment: ${saidAt}`);
  return { event_id: eventId(n, input, value), train_issue: n, input: String(input), value: String(value), said_at: when };
}

/** journal_identity's key of a completed import of a machine's rounds files (#1593): with no row, a PR with no review_rounds row has its history unknown, never none. */
export const ROUNDS_IMPORTED = 'imported:review_rounds';

/** journal_identity's key of the journal's authority over review rounds (#1597): recorded once, by --activate-rounds, never inferred from a read. */
export const ROUNDS_ACTIVE = 'active:review_rounds';

/** Each PR's newest row per round (every PR's when `prs` is empty), the PRs with any row, any host's import mark and `host`'s own, the activation, and a read of the table and its view (#1593, #1597). @param {number[]} [prs] @param {{ host?: string }} [o] */
export function reviewRoundsSql(prs = [], { host = 'none' } = {}) {
  if (!/^[\w.-]+$/.test(host)) throw new Error(`not a host name: ${JSON.stringify(String(host).slice(0, 60))}`);
  const list = prs.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const mine = ofRepo(null, { raw: true });
  const table = (/** @type {string} */ name) => `\`{{project}}.{{dataset}}.${name}\``;
  const which = list.length ? `pr IN (${list.join(', ')}) AND ${mine}` : mine;
  return {
    rounds: [
      'SELECT pr, round, rounds, head, body, recorded_ms FROM (',
      `  SELECT pr, round, rounds, head, body, UNIX_MILLIS(recorded_at) AS recorded_ms, ROW_NUMBER() OVER (PARTITION BY pr, round ORDER BY recorded_at DESC) AS rn FROM ${table('review_rounds')}`,
      `  WHERE ${which}`,
      ') WHERE rn = 1 ORDER BY pr, round',
    ].join('\n'),
    prs: `SELECT DISTINCT pr FROM ${table('review_rounds')} WHERE ${mine}`,
    imported: `SELECT value FROM ${table('journal_identity')} WHERE key = '${ROUNDS_IMPORTED}' AND ${mine} LIMIT 1`,
    importedHere: `SELECT value FROM ${table('journal_identity')} WHERE key = '${ROUNDS_IMPORTED}' AND value = '${host}' AND ${mine} LIMIT 1`,
    active: `SELECT value FROM ${table('journal_identity')} WHERE key = '${ROUNDS_ACTIVE}' AND ${mine} LIMIT 1`,
    table: `SELECT pr FROM ${table('review_rounds')} LIMIT 1`,
    view: `SELECT pr FROM ${table('review_rounds_latest')} LIMIT 1`,
  };
}
