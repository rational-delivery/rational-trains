#!/usr/bin/env node
// @ts-check
//   node rational-trains/quality/journal-install.mjs --tables [--diff]
//   node rational-trains/quality/journal-install.mjs --views [--diff] [<view> ...]
// The journal's tables brought up to quality/schema's files, additively (#931), then on BigQuery the first deployment's
// older rows given the `repo` they lack (#941), and its views made from quality/views' files, each owned by the version
// that made it (#932); --diff prints the plan and applies nothing.
// Its last line is one JSON line. 0 done, 1 a read or a write failed, 2 usage, or the views refused to a named deployment (rt#201).
// RT_JOURNAL_TOKEN: the token to apply them with, setup.sh's operator's (#523); unset, gcloudToken()'s, as the machine step's.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { config, renderTemplate } from '../lib/config.mjs';
import { tryHold } from '../lib/lock.mjs';
import { isRelease } from '../lib/release.mjs';
import { isMainModule, stateRoot } from '../lib/settings.mjs';
import { rtVersion } from '../lib/version.mjs';
import { body } from './check-views/fixture.mjs';
import { append, Contended, gcloudToken, journalName, patchFields, patchView, putTable, putView, query, reloadMirror, REPO_COLUMN, repoStamp, sqliteTables, sqliteViews, tableMeta, writeStore } from './journal.mjs';
import { billConfig, billLine, billSetting, billState, isBillingView } from './billing.mjs';
import { seedMoments } from './policy-moments.mjs';
import { qualityOff } from './record.mjs';
import { withHostUrls } from './host-url-projections.mjs';
import { INDEXES, journalTables, SCHEMA_DIR, tableSchema } from './sqlite-schema.mjs';
import { newerStamp } from './sqlite-views.mjs';
import { IDENTITY, identitySql, LEGACY_KEY, otherOwner, OWNER_NAME, ownersViews } from './views-owner.mjs';

export { IDENTITY, LEGACY_KEY };

/**
 * @typedef {import('./bigquery.mjs').TableField} Field
 * @typedef {import('./bigquery.mjs').TableMeta} TableMeta
 * @typedef {import('./bigquery.mjs').TableSpec} TableSpec
 * @typedef {{ token?: string, fetchImpl?: typeof fetch, project?: string, dataset?: string }} Target
 * @typedef {{ table: string, create: TableSpec | null, patch: Field[] | null, changes: string[], refused: string[] }} TablePlan
 * @typedef {'create' | 'replace' | 'keep' | 'same' | 'refuse'} ViewAction
 * @typedef {{ view: string, sql: string, action: ViewAction, etag: string | null, line: string, bill?: BillState, owner?: string }} ViewPlan
 * @typedef {{ made: string[], kept: string[], same: string[], failed: string | null, rest: string[], owner?: string }} ViewsDone
 * @typedef {import('./billing.mjs').BillState} BillState
 * @typedef {{ ok: boolean, store: string | null, plan: { changes: string[], refused: string[] }, did: string[], left: string[], held?: boolean, off?: boolean, refused?: boolean, owner?: string }} Result owner: --diff's, the repository whose the views are where it is another's (#2675)
 * @typedef {(line: string) => void} Log
 * @typedef {(ms: number) => Promise<unknown>} Pause
 */

export const TOOL = fileURLToPath(import.meta.url);
export const LOCK = 'journal.lock';
const SETUP = path.join(path.dirname(TOOL), 'setup.sh');
const VIEWS_DIR = path.join(path.dirname(TOOL), 'views');
const TABLE_LINE = /^table (\w+) \w+ [\w,]+ "([^"\n]*)"$/gm;
/** @type {Readonly<Record<string, string>>} */
const LEGACY = Object.freeze({ INT64: 'INTEGER', FLOAT64: 'FLOAT', BOOL: 'BOOLEAN', STRUCT: 'RECORD' });
const NO_PLAN = Object.freeze({ changes: [], refused: [] });
/** @type {import('./journal.mjs').From} */
const WRITE = { from: 'write' };

/** In the order the views read each other, so the first view not made stops the rest. */
export const VIEWS = Object.freeze([
  'sweep_runs_latest', 'e2e_runs_latest', 'cars_latest', 'car_identity', 'car_proofs_latest', 'test_runs_latest', 'test_files_latest', 'test_files_flaky', 'coverage_dirs_latest', 'static_findings_latest', 'review_runs_latest', 'review_rounds_latest', 'findings_latest', 'finding_status_latest', 'car_events_latest',
  'car_diffs_latest', 'car_commits_latest', 'main_commits_latest', 'car_costs_latest', 'turn_usage_latest', 'railgun_lines', 'v_railgun', 'v_railgun_trains', 'v_railgun_weeks', 'v_pr_size', 'v_hot_paths', 'v_cochange',
  'trains_latest', 'train_events_latest', 'manual_steps_latest', 'v_manual_steps_by_kind', 'gate_runs_latest', 'usage_reads_latest', 'probe_runs_latest', 'notifications_latest', 'owner_messages_latest', 'v_incidents', 'v_availability',
  'locked_tests_latest', 'gemini_runs_latest', 'test_runs_cars', 'reviewer_discounts', 'review_runs_facts', 'policy_moments_latest', 'v_cars', 'v_trains', 'v_compute_costs', 'v_car_stages', 'v_reviewer_stats', 'v_reviewer_daily', 'v_train_scorecard', 'v_tests_trend', 'v_slowest_files', 'v_flaky_files', 'v_coverage_trend', 'v_costs', 'v_gemini_reconcile', 'v_benchmark', 'v_locked_tests',
  'v_dora_deploys', 'v_dora_lead_time', 'v_dora_change_failure', 'v_review_latency', 'v_cost_per_car', 'v_car_size_effect', 'v_rt_versions',
]);
const OWNER = 'rt_version';
const TRIES = 3;
const PAUSE_MS = 10_000;
/** @type {Readonly<Record<ViewAction, string>>} */
const TAG = Object.freeze({ create: 'PLAN  ', replace: 'PLAN  ', keep: 'KEEP  ', same: 'OK    ', refuse: 'REFUSE ' });

/** @param {string} [text] @returns {Map<string, string>} */
export const tableDescriptions = (text = fs.readFileSync(SETUP, 'utf8')) => new Map([...text.matchAll(TABLE_LINE)].map((m) => [m[1], m[2]]));

/** @param {Field} f */
const typeOf = (f) => LEGACY[f.type] ?? f.type;
/** @param {Field} f */
const modeOf = (f) => f.mode ?? 'NULLABLE';
/** @param {unknown} error */
const reason = (error) => String(error instanceof Error ? error.message : error).split('\n')[0];
/** @param {'tables' | 'views'} what */
const again = (what) => `once it is fixed: node ${TOOL} --${what}, or the next update's machine step`;
/** @param {number} ms */
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @param {string} table @param {readonly Field[]} fields @param {Map<string, string>} descriptions @returns {TableSpec} */
function tableSpec(table, fields, descriptions) {
  const [partition, ...clustering] = /** @type {Record<string, readonly string[]>} */ (INDEXES)[table] ?? [];
  const description = descriptions.get(table);
  if (!partition || description === undefined) throw new Error(`${table}: no INDEXES line in quality/sqlite-schema.mjs, or no table line in quality/setup.sh`);
  return { fields, partition, clustering, description };
}

/** A live column goes back as it is, its description too, but for a relax: an older copy never rewrites a newer one's. @param {string} table @param {Field} have @param {Field | undefined} want */
function column(table, have, want) {
  const at = `${table}.${have.name}`;
  const kept = (/** @type {string[]} */ refused) => ({ field: have, changes: [], refused });
  if (!want) return kept([`${at}: in the journal, not in its schema file`]);
  if (typeOf(want) !== typeOf(have)) return kept([`${at}: ${have.type} in the journal, ${want.type} in its schema file`]);
  const [was, now] = [modeOf(have), modeOf(want)];
  if (was === now) return kept([]);
  if (was !== 'REQUIRED' || now !== 'NULLABLE') return kept([`${at}: ${was} in the journal, ${now} in its schema file`]);
  return { field: { ...have, mode: now }, changes: [`${at}: relaxed to NULLABLE`], refused: [] };
}

/** @param {string} table @param {readonly Field[]} file @param {TableMeta | null} live @param {Map<string, string>} descriptions @returns {TablePlan} */
export function planTable(table, file, live, descriptions) {
  /** @type {TablePlan} */
  const plan = { table, create: null, patch: null, changes: [], refused: [] };
  if (!live) {
    const create = tableSpec(table, file, descriptions);
    return { ...plan, create, changes: [`${table}: created, ${file.length} columns, day partitions on ${create.partition}, clustered by ${create.clustering.join(', ')}`] };
  }
  if (live.type !== 'TABLE') return { ...plan, refused: [`${table}: a ${live.type} in the journal, not a table`] };
  const wanted = new Map(file.map((f) => [f.name.toLowerCase(), f]));
  const columns = live.fields.map((have) => column(table, have, wanted.get(have.name.toLowerCase())));
  const there = new Set(live.fields.map((f) => f.name.toLowerCase()));
  const fresh = file.filter((f) => !there.has(f.name.toLowerCase()));
  const added = fresh.filter((f) => modeOf(f) !== 'REQUIRED');
  const changes = [...columns.flatMap((c) => c.changes), ...added.map((f) => `${table}.${f.name}: added, ${f.type} ${modeOf(f)}`)];
  const refused = [...columns.flatMap((c) => c.refused), ...fresh.filter((f) => modeOf(f) === 'REQUIRED').map((f) => `${table}.${f.name}: new and REQUIRED in its schema file, and a table with rows takes a new column only NULLABLE`)];
  return { ...plan, patch: changes.length ? [...columns.map((c) => c.field), ...added] : null, changes, refused };
}

/** @param {Target & { dir?: string, descriptions?: Map<string, string> }} o @returns {Promise<TablePlan[]>} */
export function planTables({ dir = SCHEMA_DIR, descriptions = tableDescriptions(), ...target }) {
  const opts = { ...target, token: String(target.token) };
  return Promise.all(journalTables(dir).map(async (table) => planTable(table, tableSchema(table, dir), await tableMeta(table, opts), descriptions)));
}

/** One write at a time, and a refused change is never sent. @param {TablePlan[]} plans @param {Target} target @param {Log} [log] */
export async function applyTables(plans, target, log = () => {}) {
  const opts = { ...target, token: String(target.token) };
  /** @type {{ applied: string[], failed: string[] }} */
  const r = { applied: [], failed: [] };
  for (const p of plans) {
    try {
      if (p.create) await putTable(p.table, p.create, opts);
      else if (p.patch) await patchFields(p.table, p.patch, opts);
      else continue;
      r.applied.push(p.table);
      log(`OK    table ${p.table} ${p.create ? 'created' : `patched (${p.changes.length} change${p.changes.length === 1 ? '' : 's'})`}`);
    } catch (error) {
      r.failed.push(`${p.table} (${reason(error)})`);
      log(`FAIL  table ${p.table}: ${reason(error)}`);
    }
  }
  return r;
}

/** @param {TablePlan[]} plans @param {Log} log */
function printPlan(plans, log) {
  const lines = plans.flatMap((p) => [...p.changes.map((c) => `PLAN  ${c}`), ...p.refused.map((c) => `REFUSE ${c}`)]);
  for (const line of lines.length ? lines : [`PLAN  nothing to change: the ${plans.length} tables match their schema files`]) log(line);
}

/** @param {{ applied: string[] } | null} result null: --diff @param {number} changes */
const summary = (result, changes) => {
  if (!result) return `the plan alone (--diff): ${changes} change(s), nothing applied`;
  return result.applied.length ? `${result.applied.join(', ')} brought up to their schema files` : changes ? 'nothing applied' : 'nothing to change';
};

/** @param {string} where @param {TablePlan[]} plans @param {{ applied: string[], failed: string[] } | null} result null: --diff @returns {Omit<Result, 'store'>} */
function reported(where, plans, result) {
  const plan = { changes: plans.flatMap((p) => p.changes), refused: plans.flatMap((p) => p.refused) };
  const left = [
    ...(plan.refused.length ? [`the journal's tables in ${where}: ${plan.refused.join('; ')}: no update makes these changes, and the journal keeps what it has. A column in the journal that no schema file names may be a newer installation's; any other change is a manual tail with **Blocks:** next train`] : []),
    ...(result?.failed.length ? [`the journal's tables in ${where}: not applied to ${result.failed.join('; ')}: ${again('tables')}`] : []),
  ];
  return { ok: !result?.failed.length, plan, did: [`the journal's tables in ${where}: ${summary(result, plan.changes.length)}`], left };
}

/** @param {'tables' | 'views'} what @param {string | null} where @param {string} how @param {unknown} error @returns {Omit<Result, 'store'>} */
const failed = (what, where, how, error) => ({ ok: false, plan: NO_PLAN, did: [], left: [`the journal's ${what}${where ? ` in ${where}` : ''}: ${how} (${reason(error)}), nothing applied: ${again(what)}`] });

/** @param {{ created: string[], added: string[] }} made @returns {TablePlan[]} */
const sqlitePlans = (made) =>
  journalTables().map((table) => ({ table, create: null, patch: null, changes: [...(made.created.includes(table) ? [`${table}: created`] : []), ...made.added.filter((a) => a.startsWith(`${table}.`)).map((a) => `${a}: added`)], refused: [] }));

/** @param {{ diff: boolean, log: Log }} o */
function sqliteStep({ diff, log }) {
  const where = journalName(undefined, WRITE);
  try {
    const plans = sqlitePlans(sqliteTables({ apply: false }));
    printPlan(plans, log);
    if (diff) return reported(where, plans, null);
    const applied = sqlitePlans(sqliteTables({ apply: true })).filter((p) => p.changes.length).map((p) => p.table);
    for (const table of applied) log(`OK    table ${table} brought up by the journal's own open`);
    return reported(where, plans, { applied, failed: [] });
  } catch (error) {
    return failed('tables', where, 'not applied', error);
  }
}

const BUFFERED = /streaming buffer/i;

/** @param {string} table */
const backfillSql = (table) => `UPDATE \`{{project}}.{{dataset}}.${table}\` SET ${REPO_COLUMN} = @legacy WHERE ${REPO_COLUMN} IS NULL`;

/** The oldest row's value: recorded once, by the first deployment, and never taken from this checkout after. @param {Target & { token: string }} opts @returns {Promise<string | null>} */
async function legacyRepo(opts) {
  const [row] = await query(identitySql(), { ...opts, from: 'write' });
  return typeof row?.value === 'string' && row.value ? row.value : null;
}

/** @typedef {{ set: [string, number][], buffered: string[], failed: string }} Backfilled */

/** Where the first deployment finds none, it records its own repository first. @param {Target & { token: string }} opts @param {string | null} deployment @param {() => Date} now @param {Log} log */
async function legacyOf(opts, deployment, now, log) {
  const legacy = await legacyRepo(opts);
  if (legacy != null || deployment != null) return { legacy, recorded: false };
  const own = repoStamp();
  if (own == null) throw new Error('this checkout names no repository to record');
  await append(IDENTITY, [{ key: LEGACY_KEY, value: own, recorded_at: now().toISOString() }], opts);
  log(`OK    ${IDENTITY}: ${LEGACY_KEY} recorded as ${own}, whose rows carry no repo`);
  return { legacy: own, recorded: true };
}

/** The rows it set, or null while BigQuery buffers streamed rows of the table, which no UPDATE may touch. @param {string} table @param {string} legacy @param {Target & { token: string }} opts @param {Log} log @returns {Promise<number | null>} */
async function setRepo(table, legacy, opts, log) {
  try {
    if ((await tableMeta(table, opts))?.streaming) {
      log(`SKIP  table ${table}: a streaming buffer holds rows of it, which no UPDATE may touch; the next step tries again`);
      return null;
    }
    const [row] = await query(backfillSql(table), { ...opts, params: { legacy }, from: 'write' });
    const rows = Number(row?.affected ?? 0);
    log(`OK    table ${table}: repo set to ${legacy} on ${rows} rows`);
    return rows;
  } catch (error) {
    if (!BUFFERED.test(reason(error))) throw error;
    log(`SKIP  table ${table}: ${reason(error)}`);
    return null;
  }
}

/** A table at a time; a refusal but the buffer's stops the rest. @param {string[]} held @param {string} legacy @param {Target & { token: string }} opts @param {Log} log @returns {Promise<Backfilled>} */
async function setRepos(held, legacy, opts, log) {
  /** @type {Backfilled} */
  const r = { set: [], buffered: [], failed: '' };
  for (const [i, table] of held.entries()) {
    try {
      const rows = await setRepo(table, legacy, opts, log);
      if (rows == null) r.buffered.push(table);
      else r.set.push([table, rows]);
    } catch (error) {
      const rest = held.length - i - 1;
      r.failed = `${table} (${reason(error)})${rest ? `, nor to the ${rest} after it` : ''}`;
      log(`FAIL  table ${table}: repo not set: ${reason(error)}`);
      break;
    }
  }
  return r;
}

/** @param {string} at @param {string} legacy @param {boolean} recorded @param {string[]} held @param {Backfilled} r @returns {Omit<Result, 'store' | 'plan'>} */
function backfilled(at, legacy, recorded, held, r) {
  const total = r.set.reduce((n, [, rows]) => n + rows, 0);
  const set = r.set.length ? `repo set to ${legacy} on ${total} rows (${r.set.map(([t, rows]) => `${t} ${rows}`).join(', ')})` : '';
  const said = [recorded ? `${LEGACY_KEY} recorded as ${legacy}` : '', held.length ? set : 'no row lacks repo'].filter(Boolean);
  const buffered = r.buffered.length ? [`${at}: skipped ${r.buffered.join(', ')}, whose streamed rows BigQuery still buffers, where no UPDATE may touch them: the next update's machine step tries again, or node ${TOOL} --tables`] : [];
  return { ok: !r.failed, did: said.length ? [`${at}: ${said.join('; ')}`] : [], left: [...buffered, ...(r.failed ? [`${at}: not applied to ${r.failed}: ${again('tables')}`] : [])] };
}

/**
 * The one exception to append-only (#941): each table's NULL `repo` set to journal_identity's legacy_repo, which the first
 * deployment records where there is none. A table BigQuery still buffers streamed rows of is left for the next step.
 * @param {Target & { token: string, deployment: string | null, log: Log, now?: () => Date }} o @returns {Promise<Omit<Result, 'store' | 'plan'>>}
 */
export async function backfillRepo({ deployment, log, now = () => new Date(), ...target }) {
  const at = `the journal's legacy repo backfill in ${journalName(undefined, WRITE)}`;
  const opts = { ...target, token: String(target.token) };
  let found;
  let held;
  try {
    found = await legacyOf(opts, deployment, now, log);
    held = found.legacy == null ? [] : await unstamped(opts);
  } catch (error) {
    log(`FAIL  legacy repo backfill: ${reason(error)}`);
    return { ok: false, did: [], left: [`${at}: not done (${reason(error)}): ${again('tables')}`] };
  }
  if (found.legacy == null) {
    log(`SKIP  legacy repo backfill: ${IDENTITY} has no ${LEGACY_KEY} yet, which the first deployment's machine step records`);
    return { ok: true, did: [`${at}: waiting for the first deployment's machine step, which records whose rows carry no repo`], left: [] };
  }
  const r = await setRepos(held, found.legacy, opts, log);
  reloaded(r.set.filter(([, rows]) => rows > 0).map(([table]) => table), target, log);
  return backfilled(at, found.legacy, found.recorded, held, r);
}

/** The first deployment's copy held those NULL rows: loaded in full again at the next pull (#1335). @param {string[]} tables @param {Target} target @param {Log} log */
function reloaded(tables, { project, dataset }, log) {
  try {
    if (reloadMirror(tables, { project, dataset })) log(`OK    the local copy: ${tables.join(', ')} loaded in full again at the next pull`);
  } catch (error) {
    log(`SKIP  the local copy: ${tables.join(', ')} not marked for a full reload (${reason(error)}): the pull's daily count reads them again`);
  }
}

/** @param {Target & { diff: boolean, log: Log, dir?: string, deployment: string | null }} o */
async function bigqueryStep({ diff, log, dir, deployment, ...target }) {
  const where = journalName(undefined, WRITE);
  let plans;
  let token;
  try {
    token = target.token ?? gcloudToken();
    plans = await planTables({ dir, ...target, token });
  } catch (error) {
    return failed('tables', where, 'not read', error);
  }
  printPlan(plans, log);
  if (diff) return reported(where, plans, null);
  const tables = reported(where, plans, await applyTables(plans, { ...target, token }, log));
  const legacy = await backfillRepo({ ...target, token, deployment, log });
  return { ...tables, ok: tables.ok && legacy.ok, did: [...tables.did, ...legacy.did], left: [...tables.left, ...legacy.left] };
}

/**
 * Under <state root>/journal.lock, taken without waiting; --diff takes none.
 * @param {'tables' | 'views'} what @param {{ diff: boolean, env: NodeJS.ProcessEnv }} o
 * @param {(store: string) => Omit<Result, 'store'> | Promise<Omit<Result, 'store'>>} step @returns {Promise<Result>}
 */
async function installing(what, { diff, env }, step) {
  const store = writeStore();
  const done = (/** @type {Partial<Result>} */ r) => ({ ok: true, store, plan: NO_PLAN, did: [], left: [], ...r });
  if (qualityOff(env)) return done({ off: true, did: [`the journal's ${what}: not applied, the journal is off here (RT_QUALITY_OFF=1)`] });
  const lock = path.join(stateRoot(env.HOME?.trim() || os.homedir()), LOCK);
  if (!diff) fs.mkdirSync(path.dirname(lock), { recursive: true });
  const fd = diff ? null : tryHold(lock);
  if (!diff && fd == null) return done({ held: true, left: [`the journal's ${what}: skipped, another installation applies the journal (${lock} is held); the next machine step does, or node ${TOOL} --${what} once it is done`] });
  try {
    return { store, ...(await step(store)) };
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

/**
 * The plan printed, then its additive part applied, then on BigQuery the legacy repo backfill.
 * @param {Target & { diff?: boolean, env?: NodeJS.ProcessEnv, log?: Log, dir?: string, deployment?: string | null }} [o] @returns {Promise<Result>}
 */
export function installTables({ diff = false, env = process.env, log = console.log, deployment, ...target } = {}) {
  return installing('tables', { diff, env }, async (store) => {
    const r = await (store === 'sqlite' ? sqliteStep({ diff, log }) : bigqueryStep({ diff, log, deployment: deployment === undefined ? config().deployment : deployment, ...target }));
    return diff || !r.ok ? r : withMoments(r, store, target, log);
  });
}

/** #1986: the first deployment's rulings become its rows; a failure leaves the tables done and is tried at the next step. @param {Omit<Result, 'store'>} r @param {string} store @param {Target} target @param {Log} log */
async function withMoments(r, store, target, log) {
  const at = `the policy moments in ${journalName(undefined, WRITE)}`;
  try {
    const s = await seedMoments({ ...target, token: target.token ?? (store === 'bigquery' ? gcloudToken() : '') });
    if (!s.seeded) return r;
    log(`OK    ${at}: the first deployment's rulings written, ${s.why}`);
    return { ...r, did: [...r.did, `${at}: the first deployment's rulings written (${s.why})`] };
  } catch (error) {
    log(`FAIL  ${at}: not written: ${reason(error)}`);
    return { ...r, ok: false, left: [...r.left, `${at}: the first deployment's rulings not written (${reason(error)}): ${again('tables')}`] };
  }
}

/** A label value takes no dot: 0.7.24 is labelled 0_7_24. @param {string} version */
const labelOf = (version) => version.replaceAll('.', '_');
/** @param {unknown} label @returns {string | null} */
const versionOf = (label) => {
  const version = typeof label === 'string' && !label.includes('.') ? label.replaceAll('_', '.') : null;
  return isRelease(version) ? version : null;
};
/** @param {string | null} version */
const ownedBy = (version) => (version ? `rt_version ${version}` : 'no rt_version');

/** A NULL `repo` is the first deployment's, whoever makes the views (#1020): `{{repo}}` is legacy_repo once recorded. @param {string} view @param {string | null} [legacy] */
/** @param {string} view @param {string | null} [legacy] @param {BillState | null} [bill] the billing views' export (#1986) */
const viewSql = (view, legacy = null, bill = null) => {
  const cfg = legacy ? Object.create(config(), { repo: { value: legacy } }) : config();
  return body(renderTemplate(withHostUrls(fs.readFileSync(path.join(VIEWS_DIR, `${view}.sql`), 'utf8'), 'bigquery'), bill && isBillingView(view) ? billConfig(cfg, bill) : cfg)).trim();
};

/** `otherOwner` for this checkout. @param {string | null} legacy */
const viewsOwner = (legacy) => (legacy == null ? null : otherOwner(legacy, config().repo));

/** journal_identity's legacy_repo, null where the table or the value is missing; a value not owner/name throws. @param {Target & { token: string }} opts @returns {Promise<string | null>} */
async function viewsLegacy(opts) {
  const legacy = (await tableMeta(IDENTITY, opts)) ? await legacyRepo(opts) : null;
  if (legacy != null && !OWNER_NAME.test(legacy)) throw new Error(`${IDENTITY}'s ${LEGACY_KEY} is ${JSON.stringify(legacy.slice(0, 80))}, not owner/name: no view is made from it`);
  return legacy;
}

/**
 * One view's plan from its metadata as read now: a newer version's view kept, this version's with the same query left
 * alone, any other replaced, and only while its etag is still the one read here. No VERSION is older than every label.
 * @param {string} view @param {string} sql @param {TableMeta | null} live @param {string | null} version @returns {ViewPlan}
 */
export function planView(view, sql, live, version) {
  const plan = (/** @type {ViewAction} */ action, /** @type {string} */ what) => ({ view, sql, action, etag: live?.etag ?? null, line: `view ${view}: ${what}` });
  if (!live) return plan('create', `created, ${ownedBy(version)}`);
  if (live.type !== 'VIEW') return plan('refuse', `a ${live.type} in the journal, not a view`);
  const owner = versionOf(live.labels[OWNER]);
  if (newerStamp(owner, version)) return plan('keep', `kept, rt_version ${owner}, a newer installation's than ${version ?? 'this copy with no VERSION'}`);
  if (owner === version && live.query?.trim() === sql) return plan('same', 'unchanged');
  return plan('replace', `replaced (${owner === version ? 'its query changed' : owner ? `rt_version ${owner}` : 'unlabelled'}), ${ownedBy(version)}`);
}

/**
 * planView where the views may be another deployment's (#2681): with `owner`, its repository, one that is there is kept whatever its version.
 * @param {string} view @param {string} sql @param {TableMeta | null} live @param {{ version: string | null, owner?: string | null }} o @returns {ViewPlan}
 */
function planOwned(view, sql, live, { version, owner }) {
  const plan = planView(view, sql, live, version);
  if (!owner) return plan;
  return live?.type === 'VIEW' ? { ...plan, owner, action: 'keep', line: `view ${view}: kept, ${owner}'s` } : { ...plan, owner };
}

/**
 * RT_BILLING_EXPORT's table as the journal's reader sees it, where it says it is (#1986); `billing`, a value in place of the
 * setting's. @param {Target & { token: string }} opts @param {string | null} [billing] @returns {Promise<BillState>}
 */
const viewsBill = (opts, billing) => billState(billing === undefined ? config() : billSetting(billing), async (t) => (await tableMeta(t.table, { ...opts, project: t.project, dataset: t.dataset })) != null);

/**
 * Every view's plan; the billing views are always made, reading the export or saying it is not read, never kept from an
 * export before (#1986), but for another deployment's, whose bill is not this one's to read (#2681). @param {Target & { names?: readonly string[], version?: string | null, legacy?: string | null, billing?: string | null }} o
 * @returns {Promise<ViewPlan[]>}
 */
export async function planViews({ names = VIEWS, version = rtVersion(), legacy = null, billing, ...target }) {
  const opts = { ...target, token: String(target.token) };
  const owner = viewsOwner(legacy);
  const live = await Promise.all(names.map((view) => tableMeta(view, opts)));
  const bills = names.map((view, i) => isBillingView(view) && !(owner && live[i]));
  const bill = bills.includes(true) ? await viewsBill(opts, billing) : null;
  return names.map((view, i) => {
    const plan = planOwned(view, viewSql(view, legacy, bill), live[i], { version, owner });
    return bill && bills[i] ? { ...plan, bill } : plan;
  });
}

/** @typedef {{ opts: Target & { token: string }, version: string | null, log: Log, pause: Pause }} Trying */

/** One try: whose the views are and the view's label read again after the first, then the write its plan asks for, if any. @param {ViewPlan} plan @param {boolean} again @param {Trying} o */
async function tryView(plan, again, { opts, version }) {
  const legacy = again ? await viewsLegacy(opts) : null;
  const now = again ? planOwned(plan.view, viewSql(plan.view, legacy, plan.bill), await tableMeta(plan.view, opts), { version, owner: viewsOwner(legacy) }) : plan;
  const spec = { query: now.sql, labels: version ? { [OWNER]: labelOf(version) } : {} };
  if (now.action === 'create') await putView(now.view, spec, opts);
  else if (now.action === 'replace') await patchView(now.view, spec, String(now.etag), opts);
  return now;
}

/** Three tries ten seconds apart (#591); a write another installation's came first to is read again at once. @param {ViewPlan} first @param {Trying} o @returns {Promise<{ plan: ViewPlan, error: unknown }>} */
async function settle(first, o) {
  let plan = first;
  for (let attempt = 1; ; attempt += 1) {
    try {
      plan = await tryView(plan, attempt > 1, o);
      return { plan, error: plan.action === 'refuse' ? new Error(plan.line) : null };
    } catch (error) {
      const lost = error instanceof Contended;
      o.log(`WARN  view ${plan.view}, try ${attempt} of ${TRIES}: ${reason(error)}${lost ? ': another installation wrote it since it was read, so it is read again' : ''}`);
      if (attempt === TRIES) return { plan, error };
      if (!lost) await o.pause(PAUSE_MS);
    }
  }
}

/**
 * In the plans' order, a view at a time, each try after the first reading the view's label again: no write rests on a
 * read another installation's write came after. The first view not made stops the rest.
 * @param {ViewPlan[]} plans @param {Target & { version?: string | null, log?: Log, pause?: Pause }} o @returns {Promise<ViewsDone>}
 */
export async function applyViews(plans, { version = rtVersion(), log = () => {}, pause = wait, ...target }) {
  /** @type {Trying} */
  const o = { opts: { ...target, token: String(target.token) }, version, log, pause };
  /** @type {ViewsDone} */
  const r = { made: [], kept: [], same: [], failed: null, rest: [] };
  const into = { create: r.made, replace: r.made, keep: r.kept, same: r.same, refuse: [] };
  for (const [i, first] of plans.entries()) {
    const { plan, error } = await settle(first, o);
    if (error) {
      r.failed = `${plan.view} (${reason(error)})`;
      r.rest = plans.slice(i).map((p) => p.view);
      log(plan.action === 'refuse' ? `FAIL  ${plan.line}` : `FAIL  view ${plan.view}: not made after ${TRIES} tries (the words above)`);
      log(`FAIL  views not made: ${r.rest.join(' ')}; once the cause is fixed: node ${TOOL} --views ${r.rest.join(' ')}`);
      return r;
    }
    into[plan.action].push(plan.view);
    if (plan.owner) r.owner = plan.owner;
    if (plan.action === 'create' || plan.action === 'replace') log(`OK    ${plan.line}`);
    else if (plan !== first) log(`${TAG[plan.action]}${plan.line}, read again`);
  }
  return r;
}

/** What the billing views say, of those `plans` make: another deployment's are never described by this one's setting (#2681). @param {ViewPlan[]} plans @param {string | null} [owner] @returns {{ state: BillState['state'], line: string } | null} */
function billOf(plans, owner) {
  const billed = plans.filter((p) => p.bill);
  const bill = billed[0]?.bill;
  return bill ? { state: bill.state, line: billLine(bill, owner ? `the cost views made here (${billed.map((p) => p.view).join(', ')})` : undefined) } : null;
}

/** @param {ViewPlan[]} plans @param {Log} log */
function printViewPlan(plans, log) {
  const owner = plans.find((p) => p.owner)?.owner ?? null;
  const bill = billOf(plans, owner);
  const kept = owner ? plans.filter((p) => p.action === 'keep').length : 0;
  if (bill) log(`${bill.state === 'unread' ? 'WARN  ' : 'PLAN  '}${bill.line}`);
  if (owner && kept) log(`${TAG.keep}${kept} of ${plans.length} views kept as they are: they are ${ownersViews(owner)}`);
  for (const p of plans) if (p.action !== 'same' && !(owner && p.action === 'keep')) log(`${TAG[p.action]}${p.line}`);
  if (!kept && !plans.some((p) => ['create', 'replace', 'refuse'].includes(p.action))) log(`PLAN  nothing to change: the ${plans.length} views are this copy's, or a newer one's`);
}

/** @param {string} where @param {ViewPlan[]} plans @param {ViewsDone | null} r null: --diff @returns {Omit<Result, 'store'>} */
function reportedViews(where, plans, r) {
  const of = (/** @type {ViewAction[]} */ actions) => plans.filter((p) => actions.includes(p.action)).map((p) => p.line);
  const plan = { changes: of(['create', 'replace']), refused: of(['refuse']) };
  const at = `the journal's views in ${where}`;
  if (!r) {
    const other = plans.find((p) => p.owner)?.owner;
    return { ok: true, ...(other ? { owner: other } : {}), plan, did: [`${at}: the plan alone (--diff): ${plan.changes.length} change(s), nothing applied`], left: [] };
  }
  const owner = r.owner ?? null;
  const named = !r.kept.length ? [] : [owner ? `; ${r.kept.length} kept as they are, ${ownersViews(owner)}` : `; kept, a newer installation's: ${r.kept.join(', ')}`];
  const bill = billOf(owner ? plans.filter((p) => r.made.includes(p.view)) : plans, owner);
  if (bill) named.push(`; ${bill.line}`);
  const rest = r.rest.length > 1 ? `, and the ${r.rest.length - 1} after it` : '';
  const left = r.failed ? [`${at}: not made: ${r.failed}${rest}: once it is fixed: node ${TOOL} --views ${r.rest.join(' ')}, or the next update's machine step`] : [];
  return { ok: !r.failed, plan, did: [`${at}: ${r.made.length} made, ${r.same.length} unchanged${named.join('')}`], left };
}

/** The tables holding a row with no repo, which the views file under this checkout's repository (rt#201). @param {Target & { token: string }} opts @returns {Promise<string[]>} */
async function unstamped(opts) {
  const counts = journalTables().map((t) => `SELECT '${t}' AS t, COUNT(*) AS n FROM \`{{project}}.{{dataset}}.${t}\` WHERE repo IS NULL`);
  return (await query(`SELECT t FROM (${counts.join(' UNION ALL ')}) WHERE n > 0 ORDER BY t`, { ...opts, from: 'write' })).map((row) => String(row.t));
}

/** @param {Target & { token: string }} opts */
const nullRepoTables = (opts) =>
  unstamped(opts).catch((error) => {
    throw new Error(`the rows with no repo could not be counted (${reason(error)}); bash rational-trains/quality/setup.sh --tables makes every table first`);
  });

/** #2210: the way out of rows with no repo, which was found only by reading the code (#941). */
const WAY_OUT = Object.freeze([
  'the way out: give those rows their repo with the legacy repo backfill, run from the first deployment, whose rows they are (its checkout, RT_DEPLOYMENT unset):',
  'node rational-trains/quality/journal-install.mjs --tables',
  'then run bash rational-trains/quality/setup.sh --views here again',
]);

/** @param {Target & { diff: boolean, log: Log, names: readonly string[], version: string | null, deployment: string | null, pause?: Pause, billing?: string | null }} o */
async function bigqueryViews({ diff, log, names, version, deployment, pause, billing, ...target }) {
  const where = journalName(undefined, WRITE);
  let token;
  let plans;
  try {
    token = target.token ?? gcloudToken();
    const to = { ...target, token };
    const { legacy, unread } = await viewsLegacy(to).then((found) => ({ legacy: found, unread: null }), (error) => ({ legacy: null, unread: error }));
    const guarded = deployment != null && legacy == null;
    const held = guarded ? await nullRepoTables(to) : [];
    if (held.length) {
      const line = `the journal's views in ${where}: none made: this deployment names itself (RT_DEPLOYMENT=${deployment}), and the journal holds rows with no repo (in ${held.join(' ')}): the views file them under this checkout's repository, so only the first deployment makes them there (rt#201)`;
      log(`REFUSE ${line}`);
      for (const step of WAY_OUT) log(`      ${step}`);
      return { ok: true, refused: true, plan: NO_PLAN, did: [], left: [line] };
    }
    if (guarded) log(`OK    no row of ${where} lacks repo: its views are this deployment's (RT_DEPLOYMENT=${deployment})`);
    if (unread) throw unread;
    plans = await planViews({ ...to, names, version, billing, legacy });
  } catch (error) {
    return failed('views', where, 'not read', error);
  }
  printViewPlan(plans, log);
  return reportedViews(where, plans, diff ? null : await applyViews(plans, { ...target, token, version, log, pause }));
}

/** @param {{ diff: boolean, log: Log }} o @returns {Omit<Result, 'store'>} */
function sqliteViewsStep({ diff, log }) {
  const at = `the journal's views in ${journalName(undefined, WRITE)}`;
  if (diff) return { ok: true, plan: NO_PLAN, did: [`${at}: the plan alone (--diff): the journal's own open makes them, owned by version (#930), nothing applied`], left: [] };
  try {
    const owner = ownedBy(sqliteViews());
    log(`OK    views made by the journal's own open, ${owner}`);
    return { ok: true, plan: NO_PLAN, did: [`${at}: made by the journal's own open, ${owner}`], left: [] };
  } catch (error) {
    return failed('views', journalName(undefined, WRITE), 'not made', error);
  }
}

/**
 * The plan printed, then each view made in turn; a named deployment makes none while a row of the journal lacks repo and no legacy_repo is recorded.
 * @param {Target & { diff?: boolean, names?: readonly string[], env?: NodeJS.ProcessEnv, log?: Log, version?: string | null, deployment?: string | null, pause?: Pause, billing?: string | null }} [o]
 * @returns {Promise<Result>}
 */
export function installViews({ diff = false, names = VIEWS, env = process.env, log = console.log, version = rtVersion(), deployment, pause, billing, ...target } = {}) {
  return installing('views', { diff, env }, (store) => (store === 'sqlite' ? sqliteViewsStep({ diff, log }) : bigqueryViews({ diff, log, names, version, deployment: deployment === undefined ? config().deployment : deployment, pause, billing, ...target })));
}

const USAGE = 'usage: node rational-trains/quality/journal-install.mjs --tables [--diff] | --views [--diff] [<view> ...]';

/** @param {string[]} argv @returns {Promise<number>} */
async function main(argv) {
  let a;
  try {
    a = parseArgs({ args: argv, options: { tables: { type: 'boolean' }, views: { type: 'boolean' }, diff: { type: 'boolean' } }, allowPositionals: true });
  } catch {
    a = null;
  }
  const asked = new Set(a?.positionals);
  if (!a || Boolean(a.values.tables) === Boolean(a.values.views) || (a.values.tables && asked.size)) {
    console.error(USAGE);
    return 2;
  }
  const { tables, diff } = a.values;
  const unknown = [...asked].filter((name) => !VIEWS.includes(name));
  if (unknown.length) {
    console.log(`FAIL  no view ${unknown.join(', ')} among the journal's views (VIEWS in ${TOOL}): nothing created`);
    return 2;
  }
  const what = tables ? 'tables' : 'views';
  const token = process.env.RT_JOURNAL_TOKEN || undefined;
  /** @type {Result} */
  let r;
  try {
    r = tables ? await installTables({ diff: Boolean(diff), token }) : await installViews({ diff: Boolean(diff), names: asked.size ? VIEWS.filter((v) => asked.has(v)) : VIEWS, token });
  } catch (error) {
    r = { store: null, ...failed(what, null, 'not applied', error) };
  }
  console.log(JSON.stringify(r));
  return r.refused ? 2 : r.ok ? 0 : 1;
}

if (isMainModule(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
