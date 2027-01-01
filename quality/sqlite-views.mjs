// @ts-check
// node rational-trains/quality/sqlite-views.mjs --check | --list: the views' SQLite twins made and read in a ':memory:'
// journal, each held to its BigQuery file, then every registered read prepared there; --list names the views that have one.
// Exit 1 on a FAIL.
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CAR_ISSUE_TABLES } from '../lib/car-issue.mjs';
import { renderTemplate } from '../lib/config.mjs';
import { OLD_PRODUCTION, PRODUCTION_MARK } from '../lib/product.mjs';
import { compareReleases, isRelease } from '../lib/release.mjs';
import { isMainModule, loadSettings } from '../lib/settings.mjs';
import { openDatabase } from '../lib/sqlite.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { rtVersion } from '../lib/version.mjs';
import { withHostUrls } from './host-url-projections.mjs';
import { registerBigQueryFunctions } from './sqlite-functions.mjs';
import { ensureTables, journalTables, tableSchema } from './sqlite-schema.mjs';

/** @typedef {import('node:sqlite').DatabaseSync} Database */
/** @typedef {{ table: string, keys: readonly string[], order: string }} Latest */
/** @typedef {{ name: string, sql: string, file: string | null, of: string | null, hash: string | null, helper: string | null, bools: string[], arrays: string[] }} Twin */

const here = path.dirname(fileURLToPath(import.meta.url));
export const VIEWS_DIR = path.join(here, 'views');
export const TWINS_DIR = path.join(here, 'views-sqlite');

/** @param {string} table @param {readonly string[]} keys @param {string} [order] @returns {Latest} */
const latest = (table, keys, order = 'recorded_at DESC') => Object.freeze({ table, keys: Object.freeze(keys), order });

export const LATEST_TWINS = Object.freeze({
  car_costs_latest: latest('car_costs', ['pr']),
  car_proofs_latest: latest('car_proofs', ['pr', 'head', 'sha256']),
  coverage_dirs_latest: latest('coverage_dirs', ['run_id', 'dir']),
  e2e_runs_latest: latest('e2e_runs', ['run_id']),
  findings_latest: latest('findings', ['pr', 'head', 'finding_id', 'train_run_at']),
  finding_status_latest: latest('finding_status', ['finding_key']),
  gate_runs_latest: latest('gate_runs', ['run_id']),
  gemini_runs_latest: latest('gemini_runs', ['execution']),
  locked_tests_latest: latest('locked_tests', ['car_issue', 'revision', "IFNULL(path, '')"]),
  main_commits_latest: latest('main_commits', ['sha', "IFNULL(path, '')"]),
  manual_steps_latest: latest('manual_steps', ['step_id'], 'recorded_at DESC, event_id'),
  notifications_latest: latest('notifications', ['notification_id']),
  policy_moments_latest: latest('policy_moments', ['moment']),
  probe_runs_latest: latest('probe_runs', ['target', 'recorded_at'], 'pushed IS NULL, rt_version DESC'),
  review_rounds_latest: latest('review_rounds', ['pr', 'round']),
  static_findings_latest: latest('static_findings', ['run_id', 'tool', 'kind', 'rule']),
  sweep_runs_latest: latest('sweep_runs', ['run_id']),
  train_events_latest: latest('train_events', ['event_id']),
  turn_usage_latest: latest('turn_usage', ['car_issue', 'execution', 'turn']),
  usage_reads_latest: latest('usage_reads', ['read_id']),
});

const BILLING = "it reads Google Cloud's billing export, which only a Google Cloud installation has";
const DASHBOARDS = "read only by the Looker Studio dashboards (quality/dashboard-link.mjs), the weekly report and check-views.mjs, all BigQuery's: no SQLite installation has a reader; ported when one comes";

/** `{ view: why }`: the BigQuery views with no SQLite twin, on purpose (#228). */
export const BIGQUERY_ONLY = Object.freeze({
  v_costs: BILLING,
  v_gemini_reconcile: BILLING,
  ...Object.fromEntries(
    ['v_availability', 'v_cost_per_car', 'v_dora_deploys', 'v_dora_lead_time', 'v_dora_change_failure', 'v_review_latency', 'v_reviewer_daily', 'v_rt_versions'].map((view) => [view, DASHBOARDS]),
  ),
});

const REPO_KEY = "COALESCE(repo, '{{repo}}')";

/** @param {string} name */
const quoted = (name) => `"${name}"`;

/** #1996: a car-scoped table's newest row takes its car and train from car_identity where it names none of its own. @param {string} table */
const carScoped = (table) => CAR_ISSUE_TABLES.includes(table);

/** @param {string} view @param {Latest} twin @returns {string} */
function latestSql(view, { table, keys, order }) {
  const newest = [
    `SELECT {{columns:${table} -repo}}, ${REPO_KEY} AS repo`,
    'FROM (',
    `  SELECT *, ROW_NUMBER() OVER (PARTITION BY ${[REPO_KEY, ...keys].join(', ')} ORDER BY ${order}) AS rn`,
    `  FROM ${table}`,
    ')',
    'WHERE rn = 1',
  ];
  if (!carScoped(table)) return [`CREATE VIEW ${view} AS`, ...newest].join('\n');
  const train = tableSchema(table).some((f) => f.name === 'train_issue') ? 'COALESCE(l.train_issue, i.train_issue)' : 'i.train_issue';
  return [
    `CREATE VIEW ${view} AS`,
    `SELECT {{columns:${table} -repo -car_issue${train.startsWith('i.') ? '' : ' -train_issue'} @l}}, l.repo, COALESCE(l.car_issue, i.car_issue) AS car_issue, ${train} AS train_issue`,
    'FROM (',
    ...newest.map((line) => `  ${line}`),
    ') AS l',
    'LEFT JOIN car_identity AS i ON i.repo = l.repo AND i.pr = l.pr',
  ].join('\n');
}

const LATEST_SHAPE =
  /^CREATE OR REPLACE VIEW `\{\{project\}\}\.\{\{dataset\}\}\.(\w+)` AS SELECT \* EXCEPT \(rn\) REPLACE \(COALESCE\(repo, '\{\{repo\}\}'\) AS repo\) FROM \(SELECT (?:\w+\.)?\*, ROW_NUMBER\(\) OVER \(PARTITION BY (.+?) ORDER BY (.+?)\) AS rn FROM `\{\{project\}\}\.\{\{dataset\}\}\.(\w+)`(?: AS (\w+))?\) WHERE rn = 1$/;
const IDENTITY_SHAPE =
  /^(CREATE OR REPLACE VIEW `[^`]+` AS) SELECT l\.\* REPLACE \(COALESCE\(l\.car_issue, i\.car_issue\) AS car_issue(?:, COALESCE\(l\.train_issue, i\.train_issue\) AS train_issue\)|\), i\.train_issue) FROM \((.+)\) AS l LEFT JOIN `\{\{project\}\}\.\{\{dataset\}\}\.car_identity` AS i ON i\.repo = l\.repo AND i\.pr = l\.pr$/;

/** A BigQuery file of the template, its alias dropped; null for any other shape. @param {string} text @returns {{ view: string, table: string, partition: string, order: string, identity: boolean } | null} */
export function latestShape(text) {
  const flat = text
    .split('\n')
    .filter((line) => !/^\s*--/.test(line))
    .join(' ')
    .replace(/\s+/g, ' ')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .trim();
  const wrapped = IDENTITY_SHAPE.exec(flat);
  const m = LATEST_SHAPE.exec(wrapped ? `${wrapped[1]} ${wrapped[2]}` : flat);
  if (!m) return null;
  const [, view, by, order, table, alias] = m;
  const bare = (/** @type {string} */ s) => (alias ? s.replace(new RegExp(`\\b${alias}\\.`, 'g'), '') : s);
  return { view, table, partition: bare(by), order: bare(order), identity: Boolean(wrapped) };
}

/** Why LATEST_TWINS and the BigQuery file differ, or null. @param {string} view @param {string} text */
export function latestDrift(view, text) {
  const twin = /** @type {Record<string, Latest>} */ (LATEST_TWINS)[view];
  const shape = latestShape(text);
  if (!shape) return `${bigQueryFile(view)} is no longer the newest-row template: write its twin in ${twinFile(view)} and take it out of LATEST_TWINS`;
  const want = { view, table: twin.table, partition: [REPO_KEY, ...twin.keys].join(', '), order: twin.order, identity: carScoped(twin.table) };
  const got = { view: shape.view, table: shape.table, partition: shape.partition, order: shape.order, identity: shape.identity };
  return JSON.stringify(want) === JSON.stringify(got) ? null : `LATEST_TWINS reads ${JSON.stringify(want)}, ${bigQueryFile(view)} ${JSON.stringify(got)}`;
}

/** @param {string} view */
const bigQueryFile = (view) => `quality/views/${view}.sql`;
/** @param {string} view */
const twinFile = (view) => `${systemPrefix()}quality/views-sqlite/${view}.sql`;

/** @param {string} text */
export const shortHash = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);

const require = createRequire(import.meta.url);

/** release-files.mjs's releaseAlternation, loaded only when a twin names it: the views' {{release_files}} (lib/config.mjs) alike. @param {import('../train/release-files.mjs').ReleaseFiles} files @returns {string} */
export const releaseNames = (files) => require('../train/release-files.mjs').releaseAlternation(files);

/** Read only when a twin names one: the journal's modules load no train/ module and read no setting for a twin without them. @type {Readonly<Record<string, () => string>>} */
export const FILLS = Object.freeze({
  time_zone: () => loadSettings().get('timeZone') ?? 'UTC',
  release_files: () => releaseNames(require('../train/release-files.mjs').releaseFiles()),
  old_live_project: () => OLD_PRODUCTION.project,
  production_mark: () => PRODUCTION_MARK,
});

/** `{{columns:<table> [-<col> …] [@<alias>]}}`: the schema's columns in order, BigQuery's `* EXCEPT`. @param {string} spec */
function columnsOf(spec) {
  const [table, ...rest] = spec.trim().split(/\s+/);
  const fields = tableSchema(table).map((f) => f.name);
  const alias = rest.find((w) => w.startsWith('@'))?.slice(1);
  const left = rest.filter((w) => w.startsWith('-')).map((w) => w.slice(1));
  const odd = [...left.filter((c) => !fields.includes(c)), ...rest.filter((w) => !/^[-@]\w+$/.test(w))];
  if (odd.length) throw new Error(`{{columns:${spec}}}: ${odd.join(', ')} is not a column of ${table} to leave out`);
  return fields
    .filter((f) => !left.includes(f))
    .map((f) => `${alias ? `${alias}.` : ''}${quoted(f)}`)
    .join(', ');
}

/** The expansions only a twin has, filled before renderTemplate fills the rest. @param {string} text @param {Readonly<Record<string, () => string>>} [fills] */
export function expandTwin(text, fills = FILLS) {
  return text
    .replace(/\{\{\s*columns:([^{}]*)\}\}/g, (_, spec) => columnsOf(spec))
    .replace(/\{\{\s*(\w+)\s*\}\}/g, (all, name) => (Object.hasOwn(fills, name) ? fills[name]() : all));
}

/** @param {Twin} twin @param {Readonly<Record<string, () => string>>} [fills] @returns {string} */
export function renderTwin(twin, fills) {
  if (/\{\{\s*(?:project|dataset)\s*\}\}/.test(twin.sql)) throw new Error('one database file is the whole dataset: a twin names a table or view by its name alone, never {{project}}.{{dataset}}');
  return renderTemplate(expandTwin(withHostUrls(twin.sql, 'sqlite'), fills));
}

/** @typedef {{ text: string, at: number, end: number, kw: string | null, name: string | null }} Token */

const TOKEN = /\s+|--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|[A-Za-z_][\w$]*|\d[\w.]*|[\s\S]/g;

/** SQL text's tokens, spaces and comments left out: `kw` a bare word upper-cased, `name` any identifier lower-cased. @param {string} sql @returns {Token[]} */
export function sqlTokens(sql) {
  /** @type {Token[]} */
  const out = [];
  for (const m of sql.matchAll(TOKEN)) {
    const text = m[0];
    if (/^\s/.test(text) || text.startsWith('--') || text.startsWith('/*')) continue;
    const bare = /^[A-Za-z_]/.test(text);
    const name = bare ? text : /^["`[]/.test(text) ? text.slice(1, -1) : null;
    out.push({ text, at: m.index, end: m.index + text.length, kw: bare ? text.toUpperCase() : null, name: name?.toLowerCase() ?? null });
  }
  return out;
}

/** @param {Token[]} tokens @param {number} open the index of a `(` @returns {number} its `)` */
function closing(tokens, open) {
  for (let i = open, depth = 0; i < tokens.length; i += 1) {
    depth += tokens[i].text === '(' ? 1 : tokens[i].text === ')' ? -1 : 0;
    if (depth === 0) return i;
  }
  throw new Error('a ( with no )');
}

const FROM_ENDS = new Set(['WHERE', 'GROUP', 'HAVING', 'WINDOW', 'ORDER', 'LIMIT', 'UNION', 'INTERSECT', 'EXCEPT', 'SELECT', 'VALUES']);
const NOT_ALIAS = new Set([...FROM_ENDS, 'JOIN', 'LEFT', 'RIGHT', 'FULL', 'INNER', 'OUTER', 'CROSS', 'NATURAL', 'ON', 'USING', 'INDEXED', 'NOT']);

/** @typedef {{ sql: string, tokens: Token[], hoisted: Map<string, string> }} Source */

/**
 * sql[start, end) with each table reference in tokens[from, to) to a key of `hoisted` named by its value, the old name kept as the alias.
 * @param {Source} src @param {{ from: number, to: number, start: number, end: number }} span
 */
function renamed({ sql, tokens, hoisted }, { from, to, start, end }) {
  /** @type {{ at: number, end: number, text: string }[]} */
  const edits = [];
  const inFrom = [false];
  let expect = false;
  for (let i = from; i < to; i += 1) {
    const edit = expect ? tableEdit(tokens[i], i + 1 < to ? tokens[i + 1] : undefined, hoisted) : null;
    if (edit) edits.push(edit);
    expect = expectsTable(tokens[i], inFrom);
  }
  let text = sql.slice(start, end);
  for (const e of edits.reverse()) text = text.slice(0, e.at - start) + e.text + text.slice(e.end - start);
  return text.trim();
}

/** @param {Token} t @param {Token | undefined} next @param {Map<string, string>} hoisted */
function tableEdit(t, next, hoisted) {
  const view = t.name == null ? undefined : hoisted.get(t.name);
  if (!view || next?.text === '(' || next?.text === '.') return null;
  const aliased = next?.kw === 'AS' || (next?.name != null && !NOT_ALIAS.has(next.kw ?? ''));
  return { at: t.at, end: t.end, text: aliased ? view : `${view} AS ${t.text}` };
}

/** @param {Token} t @param {boolean[]} inFrom @returns {boolean} whether a table reference comes next */
function expectsTable(t, inFrom) {
  if (t.text === '(') inFrom.push(false);
  else if (t.text === ')' && inFrom.length > 1) inFrom.pop();
  else if (t.kw === 'FROM' || t.kw === 'JOIN') {
    inFrom[inFrom.length - 1] = true;
    return true;
  } else if (t.text === ',') return inFrom[inFrom.length - 1];
  else if (FROM_ENDS.has(t.kw ?? '')) inFrom[inFrom.length - 1] = false;
  return false;
}

/** @param {Token[]} tokens */
function viewHead(tokens) {
  const create = tokens.findIndex((t) => t.kw === 'CREATE');
  const view = tokens[create + 2];
  if (create < 0 || tokens[create + 1]?.kw !== 'VIEW' || view?.name == null) throw new Error('a twin is one CREATE VIEW <name> AS');
  let as = create + 3;
  if (tokens[as]?.text === '(') as = closing(tokens, as) + 1;
  if (tokens[as]?.kw !== 'AS') throw new Error(`${view.text}: no AS after its name`);
  return { create, view, as };
}

/** @param {Source} src @param {number} i @param {Token} view */
function cteAt({ sql, tokens }, i, view) {
  const cte = tokens[i];
  let j = i + 1;
  const columns = tokens[j]?.text === '(' ? sql.slice(tokens[j].at, tokens[(j = closing(tokens, j))].end) : '';
  if (columns) j += 1;
  if (cte?.name == null || tokens[j]?.kw !== 'AS') throw new Error(`${view.text}: a CTE that is not <name> AS (…)`);
  j += tokens[j + 1]?.kw === 'NOT' ? 3 : tokens[j + 1]?.kw === 'MATERIALIZED' ? 2 : 1;
  if (tokens[j]?.text !== '(') throw new Error(`${view.text}: ${cte.text} has no ( after AS`);
  return { name: cte.name, columns, open: j, close: closing(tokens, j) };
}

/**
 * A rendered twin's statements: each of its CTEs a view of its own, `<view>__<cte>`, read under its old name, then
 * the view (#664). SQLite 3.54 refuses a CTE once its statement has opened 1000 cursors (its fix of 2026-10-04) and
 * counts no view; every reference expands a view again, and v_train_scorecard's statement opens some 12,000.
 * @param {string} sql @returns {{ name: string, sql: string }[]}
 */
export function viewStatements(sql) {
  const tokens = sqlTokens(sql);
  const { create, view, as } = viewHead(tokens);
  const head = sql.slice(tokens[create].at, tokens[as].end);
  if (tokens[as + 1]?.kw !== 'WITH') return [{ name: view.name, sql: sql.slice(tokens[create].at).trim() }];
  if (tokens[as + 2]?.kw === 'RECURSIVE') throw new Error(`${view.text}: a recursive CTE cannot be a view of its own`);
  /** @type {Source} */
  const src = { sql, tokens, hoisted: new Map() };
  const out = [];
  let i = as;
  for (i += 2; ; i += 1) {
    const cte = cteAt(src, i, view);
    const name = `${view.name}__${cte.name}`;
    out.push({ name, sql: `CREATE VIEW ${name}${cte.columns} AS\n${renamed(src, { from: cte.open + 1, to: cte.close, start: tokens[cte.open].end, end: tokens[cte.close].at })}` });
    src.hoisted.set(cte.name, name);
    i = cte.close + 1;
    if (tokens[i]?.text !== ',') break;
  }
  out.push({ name: view.name, sql: `${head}\n${renamed(src, { from: i, to: tokens.length, start: tokens[i - 1].end, end: sql.length })}` });
  return out;
}

const LIST = (/** @type {string} */ s) => s.split(',').map((c) => c.trim()).filter(Boolean);

/** @param {string} name @param {string} sql @param {string | null} file @returns {Twin} */
export function readTwin(name, sql, file = null) {
  /** @type {Twin} */
  const twin = { name, sql, file, of: null, hash: null, helper: null, bools: [], arrays: [] };
  for (const line of sql.split('\n')) {
    const m = /^--\s*(twin of|helper of|bool:|array:)\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    const [, kind, rest] = m;
    if (kind === 'twin of') [twin.of, twin.hash] = [/^quality\/views\/(\w+)\.sql\b/.exec(rest)?.[1] ?? rest, /\b([0-9a-f]{12})$/.exec(rest)?.[1] ?? null];
    else if (kind === 'helper of') twin.helper = rest;
    else (kind === 'bool:' ? twin.bools : twin.arrays).push(...LIST(rest));
  }
  return twin;
}

/** @param {{ dir?: string }} [o] @returns {Twin[]} */
export function loadTwins({ dir = TWINS_DIR } = {}) {
  const twins = Object.entries(LATEST_TWINS).map(([name, t]) => readTwin(name, latestSql(name, t)));
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort() : [];
  for (const f of files) {
    const name = f.slice(0, -'.sql'.length);
    if (Object.hasOwn(LATEST_TWINS, name)) throw new Error(`${twinFile(name)}: ${name} is generated (LATEST_TWINS): one twin per view, take it out of one of them`);
    twins.push(readTwin(name, fs.readFileSync(path.join(dir, f), 'utf8'), path.join(dir, f)));
  }
  return twins;
}

/** @type {Twin[] | undefined} */
let mine;
export const twins = () => (mine ??= loadTwins());

/** @type {WeakMap<Database, Twin[]>} */
const made = new WeakMap();
/** The twins ensureViews made this connection's views of. @param {Database} db */
export const twinsOf = (db) => made.get(db) ?? twins();

/** @param {string} text @param {Twin[]} [all] */
export function twinTypes(text, all = twins()) {
  const words = new Set(text.match(/\w+/g));
  const named = all.filter((t) => words.has(t.name));
  return { bools: new Set(named.flatMap((t) => t.bools)), arrays: new Set(named.flatMap((t) => t.arrays)) };
}

/** SQLite's "no such table" for a BigQuery view with no twin, said as such; null otherwise. @param {string} message @param {Twin[]} [all] */
export function noTwin(message, all = twins()) {
  const name = /no such table: (?:\w+\.)?(\w+)/.exec(message)?.[1];
  if (!name || all.some((t) => t.name === name) || !fs.existsSync(path.join(VIEWS_DIR, `${name}.sql`))) return null;
  if (Object.hasOwn(BIGQUERY_ONLY, name)) return `${name} is BigQuery's only: ${/** @type {Record<string, string>} */ (BIGQUERY_ONLY)[name]}`;
  return `${name} has no SQLite twin yet (${twinFile(name)}): this read is BigQuery's only, for now`;
}

/** @param {Twin} twin @param {() => any} make */
const named = (twin, make) => {
  try {
    return make();
  } catch (error) {
    throw new Error(`${twin.file ? twinFile(twin.name) : `${twin.name} (LATEST_TWINS)`}: ${/** @type {Error} */ (error).message}`, { cause: error });
  }
};

/** @param {string} sql as sqlite_master keeps it: from CREATE to the last token */
const normal = (sql) => sql.trim().replace(/;$/, '').trim();

/** @param {Twin} twin @returns {{ name: string, sql: string }[]} */
const statementsOf = (twin) => named(twin, () => viewStatements(renderTwin(twin)));

/** #1600: the twins read from a table the pull rebuilds, by the bench's measure (quality/bench/heavy-views.mjs), each with its index's columns. */
const MATERIALISED = Object.freeze({
  cars_latest: ['repo', 'pr'],
  car_identity: ['repo', 'pr'],
  car_events_latest: ['repo', 'pr'],
  car_commits_latest: ['repo', 'pr'],
  car_diffs_latest: ['repo', 'pr'],
  review_runs_latest: ['repo', 'pr'],
  findings_latest: ['repo', 'pr'],
  static_findings_latest: ['repo', 'run_id'],
  test_runs_latest: ['repo', 'run_id'],
  main_commits_latest: ['repo', 'sha'],
  trains_latest: ['repo', 'train_issue'],
  train_events_latest: ['repo', 'train_issue'],
  car_costs_latest: ['repo', 'pr'],
  test_runs_cars: ['repo', 'car_pr'],
  v_cars: ['repo', 'pr'],
  v_trains: ['repo', 'train_issue'],
  v_pr_size: ['repo', 'pr'],
  reviewer_discounts: ['reviewer'],
  review_runs_facts: ['repo', 'pr'],
  v_reviewer_stats: ['repo'],
  railgun_lines: ['repo', 'pr'],
  turn_usage_latest: ['repo', 'car_issue'],
  v_railgun: ['repo', 'train_issue'],
});

/**
 * `_gen`: each table's generation; `_mv`: each materialised twin's fingerprint, sources and the generations it was built
 * at (NULL: never); `_gen_hold`: a row only inside a pull's window, which compares its rows and advances `_gen` itself;
 * `_cached`: each twin a read may take in its cached form, and the materialised twins that form reads (#1602).
 */
const MATERIAL_TABLES = Object.freeze({
  _gen: 'tbl TEXT PRIMARY KEY, gen INTEGER NOT NULL',
  _mv: 'name TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, sources TEXT NOT NULL, gen INTEGER',
  _gen_hold: 'held INTEGER',
  _cached: 'name TEXT PRIMARY KEY, cached TEXT NOT NULL, under TEXT NOT NULL',
});

/**
 * The tables, and a trigger per table and change that advances its generation in the writer's own transaction: a writer
 * that knows nothing of `_gen` (an older version's pull, a backfill) still leaves no twin current over rows it changed.
 * @param {Database} db
 */
export function ensureMaterialTables(db) {
  for (const [table, columns] of Object.entries(MATERIAL_TABLES)) db.exec(`CREATE TABLE IF NOT EXISTS ${table} (${columns})`);
  const held = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => String(r.name)));
  for (const table of journalTables().filter((t) => held.has(t))) {
    db.prepare('INSERT OR IGNORE INTO _gen (tbl, gen) VALUES (?, 0)').run(table);
    for (const event of ['INSERT', 'DELETE', 'UPDATE']) {
      db.exec(`CREATE TRIGGER IF NOT EXISTS ${quoted(`_gen_${table}_${event.toLowerCase()}`)} AFTER ${event} ON ${quoted(table)} WHEN NOT EXISTS (SELECT 1 FROM _gen_hold) BEGIN UPDATE _gen SET gen = gen + 1 WHERE tbl = '${table}'; END`);
    }
  }
}

const CLOCK = /\b(current_timestamp|current_date|current_time|current_datetime|current_date_tz|(unixepoch|date|datetime|time|julianday)\(\s*\))|'now'/i;

/** @param {string} name */
const tableOf = (name) => `mv_${name}`;
/** @param {string} name */
const liveOf = (name) => `${name}__live`;

/** @typedef {{ name: string, fingerprint: string, sources: string[], reads: string[], keys: readonly string[] }} Plan sources: every table under it; reads: those its own SQL names */

/**
 * Live within the reader's own snapshot unless the table holds this fingerprint's rows at its sources' generations now.
 * @param {Plan} plan
 */
const current = ({ name, fingerprint, sources }) =>
  `EXISTS (SELECT 1 FROM _mv WHERE name = '${name}' AND fingerprint = '${fingerprint}' AND gen = (SELECT IFNULL(SUM(gen), 0) FROM _gen WHERE tbl IN (${sources.map((s) => `'${s}'`).join(', ')})))`;

/**
 * A materialised twin's statements: its own, the view renamed `<name>__live` and each table it reads behind a guard that
 * reads nothing while the table is current, so a current read never computes the window; then `<name>`, the table or the live SQL.
 * @param {Plan} plan @param {{ name: string, sql: string }[]} own
 */
function materialisedStatements(plan, own) {
  const guard = new Map(plan.reads.map((s) => [s, `${plan.name}__src_${s}`]));
  const live = own.map((s, i) => {
    const tokens = sqlTokens(s.sql);
    const sql = renamed({ sql: s.sql, tokens, hoisted: guard }, { from: 0, to: tokens.length, start: 0, end: s.sql.length });
    return i === own.length - 1 ? { name: liveOf(plan.name), sql: sql.replace(/^CREATE VIEW\s+\w+/, `CREATE VIEW ${liveOf(plan.name)}`) } : { name: s.name, sql };
  });
  return [
    ...[...guard].map(([table, view]) => ({ name: view, sql: `CREATE VIEW ${view} AS\nSELECT * FROM ${quoted(table)} WHERE NOT ${current(plan)}` })),
    ...live,
    { name: plan.name, sql: `CREATE VIEW ${plan.name} AS\nSELECT * FROM ${tableOf(plan.name)} WHERE ${current(plan)}\nUNION ALL\nSELECT * FROM ${liveOf(plan.name)} WHERE NOT ${current(plan)}` },
  ];
}

/** @typedef {{ name: string, cached: string, under: string[] }} Cached */

/**
 * #1602: a twin over materialised ones read whole compiles every live branch under it (v_train_scorecard: 7,904 scans,
 * some 260 MB) though none runs. So each such twin is made again as `<view>__cached`, every statement of it reading
 * `mv_<twin>` for a materialised twin and the cached form of every other; a read takes it while all of `under` is current.
 * @param {[Twin, { name: string, sql: string }[]][]} own @param {Plan[]} plans @param {Twin[]} all
 * @returns {{ forms: Map<string, { name: string, sql: string }[]>, cached: Cached[] }}
 */
function cachedForms(own, plans, all) {
  const planned = new Set(plans.map((p) => p.name));
  const over = own.map(([t, s]) => ({ name: t.name, statements: s, under: viewsUnder(t.name, all).filter((n) => planned.has(n)) })).filter((t) => t.under.length && !planned.has(t.name));
  const hoisted = new Map([...plans.map((p) => /** @type {[string, string]} */ ([p.name, tableOf(p.name)])), ...over.flatMap((t) => t.statements.map((s) => /** @type {[string, string]} */ ([s.name, `${s.name}__cached`])))]);
  /** @param {{ name: string, sql: string }} s */
  const form = (s) => {
    const tokens = sqlTokens(s.sql);
    const sql = renamed({ sql: s.sql, tokens, hoisted }, { from: 0, to: tokens.length, start: 0, end: s.sql.length });
    return { name: `${s.name}__cached`, sql: sql.replace(/^CREATE VIEW\s+\w+/, `CREATE VIEW ${s.name}__cached`) };
  };
  return {
    forms: new Map(over.map((t) => [t.name, t.statements.map(form)])),
    cached: [...plans.map((p) => ({ name: p.name, cached: tableOf(p.name), under: [p.name] })), ...over.map((t) => ({ name: t.name, cached: `${t.name}__cached`, under: t.under }))],
  };
}

const STALE = 'm.gen IS NOT (SELECT IFNULL(SUM(g.gen), 0) FROM _gen AS g WHERE g.tbl IN (SELECT value FROM json_each(m.sources)))';
const CURRENT_CACHED = `SELECT c.name, c.cached FROM _cached AS c WHERE NOT EXISTS (SELECT 1 FROM json_each(c.under) AS u LEFT JOIN _mv AS m ON m.name = u.value WHERE ${STALE})`;

/** The twins `text` names that have a cached form; none in a journal from before #1602. @param {Database} db @param {string} text */
export function cachedNamed(db, text) {
  const words = new Set([...namesIn(text)].map((w) => w.toLowerCase()));
  try {
    return db.prepare('SELECT name FROM _cached').all().map((r) => String(r.name)).filter((name) => words.has(name));
  } catch (error) {
    if (/no such table: _cached/.test(/** @type {Error} */ (error).message)) return [];
    throw error;
  }
}

/**
 * `text`, each twin it names read by its cached form where that form is current: the caller reads it in the snapshot this
 * read starts, so a twin made stale after it is still read whole (#1602).
 * @param {Database} db @param {string} text
 */
export function cachedText(db, text) {
  const hoisted = new Map(db.prepare(CURRENT_CACHED).all().map((r) => [String(r.name), String(r.cached)]));
  const tokens = sqlTokens(text);
  for (const name of tokens.filter((_, i) => namesCte(tokens, i)).map((t) => t.name)) hoisted.delete(String(name));
  return hoisted.size ? renamed({ sql: text, tokens, hoisted }, { from: 0, to: tokens.length, start: 0, end: text.length }) : text;
}

/** Whether tokens[i] names a CTE, `<name> [(<columns>)] AS [NOT] [MATERIALIZED] (`: a query's own name shadows a twin's. @param {Token[]} tokens @param {number} i */
function namesCte(tokens, i) {
  if (tokens[i].name == null) return false;
  let j = tokens[i + 1]?.text === '(' ? closing(tokens, i + 1) + 1 : i + 1;
  if (tokens[j]?.kw !== 'AS') return false;
  for (j += 1; tokens[j]?.kw === 'NOT' || tokens[j]?.kw === 'MATERIALIZED'; j += 1);
  return tokens[j]?.text === '(';
}

/**
 * The plans of `all`'s materialised twins, a twin's after those it reads. Its fingerprint holds its rendered SQL, the
 * fingerprints of the twins it reads and the schema of every table under it.
 * @param {[Twin, { name: string, sql: string }[]][]} texts @param {Readonly<Record<string, readonly string[]>>} which @returns {Plan[]}
 */
function plansOf(texts, which) {
  const tables = new Set(journalTables());
  const byName = new Map(texts.map(([t, s]) => [t.name, { twin: t, statements: s }]));
  const system = new Set(twins().map((t) => t.name));
  /** @type {Map<string, Plan | null>} */
  const plans = new Map();
  /** @param {string} name @returns {Plan | null} null: a twin it reads is not among `all`, so it stays a view */
  const plan = (name) => {
    const made = plans.get(name);
    if (made !== undefined) return made;
    const { twin, statements } = /** @type {{ twin: Twin, statements: { name: string, sql: string }[] }} */ (byName.get(name));
    const words = [...namesIn(twin.sql)].filter((w) => w !== name);
    const read = words.filter((w) => tables.has(w) || byName.has(w)).sort();
    if (CLOCK.test(twin.sql)) throw new Error(`${name}: a materialised twin never reads the clock: its rows would stand still until the pull`);
    const odd = read.filter((w) => byName.has(w) && !Object.hasOwn(which, w));
    if (odd.length) throw new Error(`${name}: a materialised twin reads tables and materialised twins only, and ${odd.join(', ')} is neither`);
    const deps = read.filter((w) => byName.has(w)).map(plan);
    if (words.some((w) => system.has(w) && !byName.has(w)) || deps.includes(null)) {
      plans.set(name, null);
      return null;
    }
    const reads = read.filter((w) => tables.has(w));
    const sources = [...new Set([...reads, ...deps.flatMap((d) => d?.sources ?? [])])].sort();
    const fingerprint = shortHash(JSON.stringify([statements.map((s) => s.sql), deps.map((d) => d?.fingerprint), sources.map((s) => [s, tableSchema(s)])]));
    const out = { name, fingerprint, sources, reads, keys: which[name] };
    plans.set(name, out);
    return out;
  };
  for (const name of Object.keys(which)) if (byName.has(name)) plan(name);
  return [...plans.values()].filter((p) => p !== null);
}

/** @param {Database} db @param {Plan[]} plans the materialised tables made again, empty, and none current @param {Cached[]} cached */
function madeEmpty(db, plans, cached) {
  const keep = new Set(plans.map((p) => tableOf(p.name)));
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'mv\\_%' ESCAPE '\\'").all()) if (!keep.has(String(name))) db.exec(`DROP TABLE ${quoted(String(name))}`);
  db.exec('DELETE FROM _mv');
  registerBigQueryFunctions(db);
  for (const plan of plans) {
    const columns = db.prepare(`SELECT * FROM ${liveOf(plan.name)} LIMIT 0`).columns();
    const table = tableOf(plan.name);
    db.exec(`DROP TABLE IF EXISTS ${table}`);
    db.exec(`CREATE TABLE ${table} (${columns.map((c) => `${quoted(c.name)}${c.type ? ` ${c.type}` : ''}`).join(', ')})`);
    db.exec(`CREATE INDEX ${table}_by ON ${table} (${plan.keys.map(quoted).join(', ')})`);
    db.prepare('INSERT INTO _mv (name, fingerprint, sources, gen) VALUES (?, ?, ?, NULL)').run(plan.name, plan.fingerprint, JSON.stringify(plan.sources));
  }
  db.exec('DELETE FROM _cached');
  for (const c of cached) db.prepare('INSERT INTO _cached (name, cached, under) VALUES (?, ?, ?)').run(c.name, c.cached, JSON.stringify(c.under));
}

/**
 * Each materialised twin not current, rebuilt from the snapshot of the caller's transaction and its generations taken.
 * @param {Database} db @returns {string[]} the twins rebuilt
 */
export function rebuildMaterialised(db) {
  const now = db.prepare('SELECT IFNULL(SUM(gen), 0) AS gen FROM _gen WHERE tbl IN (SELECT value FROM json_each(?))');
  const due = db
    .prepare('SELECT name, sources, gen FROM _mv ORDER BY rowid')
    .all()
    .map((r) => ({ name: String(r.name), gen: r.gen == null ? null : Number(r.gen), want: Number(now.get(String(r.sources))?.gen) }))
    .filter((r) => r.gen !== r.want);
  for (const { name, want } of due) {
    db.exec(`DELETE FROM ${tableOf(name)}`);
    db.exec(`INSERT INTO ${tableOf(name)} SELECT * FROM ${liveOf(name)}`);
    db.prepare('UPDATE _mv SET gen = ? WHERE name = ?').run(want, name);
  }
  return due.map((r) => r.name);
}

/**
 * #1602: `name` rebuilt into a temp table from one read snapshot, outside the journal's write lock, then put in place by
 * `put` (the caller's write transaction) only while its fingerprint, sources and their generations are those it read:
 * an upgrade between the two makes it again, and no generation would move for it.
 * @param {Database} db @param {string} name @param {(swap: () => string[]) => string[]} put @returns {string[]}
 */
export function rebuildApart(db, name, put) {
  const row = db.prepare('SELECT fingerprint, sources, gen FROM _mv WHERE name = ?');
  const at = db.prepare('SELECT IFNULL(SUM(gen), 0) AS gen FROM _gen WHERE tbl IN (SELECT value FROM json_each(?))');
  const read = () => {
    const r = row.get(name);
    const want = r ? Number(at.get(String(r.sources))?.gen) : null;
    return { built: r?.gen == null ? null : Number(r.gen), want, held: JSON.stringify([r?.fingerprint ?? null, r?.sources ?? null, want]) };
  };
  db.exec('BEGIN');
  let first;
  try {
    first = read();
    if (first.want === null || first.built === first.want) return [];
    db.exec(`DROP TABLE IF EXISTS temp.mv_next; CREATE TEMP TABLE mv_next AS SELECT * FROM ${liveOf(name)}`);
  } finally {
    db.exec('COMMIT');
  }
  const { want, held } = first;
  try {
    return put(() => {
      if (read().held !== held) return [];
      db.exec(`DELETE FROM ${tableOf(name)}`);
      db.exec(`INSERT INTO ${tableOf(name)} SELECT * FROM temp.mv_next`);
      db.prepare('UPDATE _mv SET gen = ? WHERE name = ?').run(want, name);
      return [name];
    });
  } finally {
    db.exec('DROP TABLE IF EXISTS temp.mv_next');
  }
}

/** #1602: the materialised twins not current, a twin's after those it reads. @param {Database} db @returns {string[]} */
export const staleTwins = (db) => db.prepare(`SELECT name FROM _mv AS m WHERE ${STALE} ORDER BY rowid`).all().map((r) => String(r.name));

/** A stamp newer than `version`; an unknown own version is older than every stamp (#930). @param {unknown} stamp @param {string | null} version */
export const newerStamp = (stamp, version) => {
  if (!isRelease(stamp)) return false;
  return !version || compareReleases(stamp, version) > 0;
};

/**
 * The views a journal holds, each twin's statements with its materialised (#1600) or cached (#1602) ones, the
 * materialised twins' plans and the cached forms.
 * @param {Twin[]} [all] @param {Readonly<Record<string, readonly string[]>>} [materialised]
 */
export function journalStatements(all = twins(), materialised = MATERIALISED) {
  const own = all.map((t) => /** @type {[Twin, { name: string, sql: string }[]]} */ ([t, statementsOf(t)]));
  const plans = plansOf(own, materialised);
  const planOf = new Map(plans.map((p) => [p.name, p]));
  const { forms, cached } = cachedForms(own, plans, all);
  const texts = own.map(([t, s]) => /** @type {[Twin, { name: string, sql: string }[]]} */ ([t, planOf.has(t.name) ? materialisedStatements(/** @type {Plan} */ (planOf.get(t.name)), s) : [...s, ...(forms.get(t.name) ?? [])]]));
  return { texts, plans, cached };
}

/**
 * Every twin, made again in one transaction when their statements differ from `_meta.views`, or the views in the
 * file are not exactly their statements: a definition changed under an unchanged hash is made again too (#664).
 * The views are owned by the version stamped in `_meta.views_version` (#930): a newer one's are left as they are.
 * The materialised twins' tables are made again with them, empty and not current, in the same transaction (#1600).
 * @param {Database} db @param {{ all?: Twin[], version?: string | null, materialised?: Readonly<Record<string, readonly string[]>> }} [o]
 * @returns {string[]} the views made, none when they were in place or a newer version's
 */
export function ensureViews(db, { all = twins(), version = rtVersion(), materialised = MATERIALISED } = {}) {
  const { texts, plans, cached } = journalStatements(all, materialised);
  const statements = texts.flatMap(([, s]) => s);
  const hash = shortHash(JSON.stringify(texts.map(([t, s]) => [t.name, s.map((v) => v.sql)])));
  const meta = (/** @type {string} */ key) => db.prepare('SELECT value FROM _meta WHERE key = ?').get(key)?.value;
  const inPlace = () => {
    const have = new Map(db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'view'").all().map((r) => [String(r.name).toLowerCase(), normal(String(r.sql))]));
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => String(r.name)));
    return have.size === statements.length && statements.every((s) => have.get(s.name) === normal(s.sql)) && plans.every((p) => tables.has(tableOf(p.name)));
  };
  const kept = () => newerStamp(meta('views_version'), version) || (meta('views') === hash && meta('views_version') === (version ?? undefined) && inPlace());
  if (kept()) {
    made.set(db, all);
    return [];
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const stale = !kept();
    if (stale) {
      for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'view'").all()) db.exec(`DROP VIEW ${quoted(String(name))}`);
      ensureMaterialTables(db);
      for (const [twin, list] of texts) for (const s of list) named(twin, () => db.exec(s.sql));
      madeEmpty(db, plans, cached);
      db.prepare("INSERT OR REPLACE INTO _meta (key, value) VALUES ('views', ?)").run(hash);
      if (version) db.prepare("INSERT OR REPLACE INTO _meta (key, value) VALUES ('views_version', ?)").run(version);
      else db.exec("DELETE FROM _meta WHERE key = 'views_version'");
    }
    db.exec('COMMIT');
    made.set(db, all);
    return stale ? texts.map(([twin]) => twin.name) : [];
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** @param {string} [dir] @returns {string[]} */
const bigQueryViews = (dir = VIEWS_DIR) => fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).map((f) => f.slice(0, -'.sql'.length)).sort();

/** What holds a twin to its BigQuery file, or the reason it does not. @param {Twin} twin @param {string} views @param {Twin[]} all @returns {string | null} */
function drift(twin, views, all) {
  const made = /^\s*CREATE VIEW\s+(\w+)\s+AS\b/im.exec(twin.sql)?.[1];
  if (made !== twin.name) return `the file creates ${made ?? 'no view'}, not ${twin.name}`;
  const bigQuery = (/** @type {string} */ name) => path.join(views, `${name}.sql`);
  if (!twin.file) return fs.existsSync(bigQuery(twin.name)) ? latestDrift(twin.name, fs.readFileSync(bigQuery(twin.name), 'utf8')) : `${bigQueryFile(twin.name)} is gone`;
  if (twin.name.startsWith('_')) return twin.helper && (fs.existsSync(bigQuery(twin.helper)) || all.some((t) => t.name === twin.helper)) ? null : `a helper is headed -- helper of <view>, a view there is`;
  if (twin.of !== twin.name || !twin.hash) return `no -- twin of ${bigQueryFile(twin.name)} <12 hex of its sha256> line`;
  if (!fs.existsSync(bigQuery(twin.name))) return `${bigQueryFile(twin.name)} is gone`;
  const now = shortHash(fs.readFileSync(bigQuery(twin.name)));
  return now === twin.hash ? null : `${bigQueryFile(twin.name)} changed (${now}, the twin read ${twin.hash}): read the twin against it again, then write the new hash`;
}

/** SQL names read, comments left out. @param {string} sql */
const namesIn = (sql) => new Set(sql.replace(/--[^\n]*/g, '').match(/\w+/g));

/**
 * The coverage rule: each BigQuery view a twin or a BIGQUERY_ONLY entry, never both nor neither; each twin's BigQuery file there; each helper read by a twin.
 * @param {{ all?: Twin[], views?: string, only?: Readonly<Record<string, string>> }} [o]
 * @returns {string[]} what breaks it, none when it holds
 */
export function coverageGaps({ all = twins(), views = VIEWS_DIR, only = BIGQUERY_ONLY } = {}) {
  const files = new Set(bigQueryViews(views));
  const twinned = new Set(all.map((t) => t.name));
  /** @type {string[]} */
  const gaps = [];
  for (const name of files) {
    if (twinned.has(name) && Object.hasOwn(only, name)) gaps.push(`${name}: a twin and a BIGQUERY_ONLY entry, never both`);
    if (!twinned.has(name) && !Object.hasOwn(only, name)) gaps.push(`${name}: no twin and no BIGQUERY_ONLY entry: write its twin in ${twinFile(name)}, or its reason in BIGQUERY_ONLY`);
  }
  for (const name of Object.keys(only)) if (!files.has(name)) gaps.push(`BIGQUERY_ONLY names ${name}, and ${bigQueryFile(name)} is gone`);
  for (const t of all) if (!t.name.startsWith('_') && !files.has(t.name)) gaps.push(`${t.name}: a twin of ${bigQueryFile(t.name)}, which is gone`);
  const read = helpersRead(all);
  gaps.push(...all.filter((t) => t.name.startsWith('_') && !read.has(t.name)).map((t) => `${t.name}: a helper no twin reads`));
  return gaps;
}

/** `view` and every twin under it, each after the twins it reads. @param {string} view @param {Twin[]} [all] @returns {string[]} */
export function viewsUnder(view, all = twins()) {
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  /** @param {string} name */
  const visit = (name) => {
    const twin = all.find((t) => t.name === name);
    if (!twin || seen.has(name)) return;
    seen.add(name);
    for (const w of [...namesIn(twin.sql)].sort()) if (w !== name) visit(w);
    out.push(name);
  };
  visit(view);
  return out;
}

/** @param {Twin[]} all */
function helpersRead(all) {
  /** @type {Set<string>} */
  const read = new Set();
  const queue = all.filter((t) => !t.name.startsWith('_'));
  for (let t = queue.pop(); t; t = queue.pop()) {
    const names = namesIn(t.sql);
    for (const helper of all.filter((h) => h.name.startsWith('_') && !read.has(h.name) && names.has(h.name))) {
      read.add(helper.name);
      queue.push(helper);
    }
  }
  return read;
}

/** @param {Database} db @param {Twin[]} all @returns {Map<string, string>} the twins that could not be made, with why */
function madeIn(db, all) {
  /** @type {Map<string, string>} */
  const broken = new Map();
  for (const twin of all) {
    try {
      for (const s of viewStatements(renderTwin(twin))) db.exec(s.sql);
    } catch (error) {
      broken.set(twin.name, /** @type {Error} */ (error).message);
    }
  }
  return broken;
}

/** @param {Database} db @param {Twin} twin @returns {string | null} */
function unreadable(db, twin) {
  try {
    db.prepare(`SELECT * FROM ${quoted(twin.name)} LIMIT 0`).all();
    return null;
  } catch (error) {
    return /** @type {Error} */ (error).message;
  }
}

/** @param {{ all?: Twin[], views?: string, only?: Readonly<Record<string, string>>, log?: (line: string) => void }} [o] @returns {number} the FAILs */
export function checkTwins({ all = twins(), views = VIEWS_DIR, only = BIGQUERY_ONLY, log = console.log } = {}) {
  const db = registerBigQueryFunctions(openDatabase(':memory:'));
  try {
    ensureTables(db);
    db.exec('PRAGMA case_sensitive_like = true');
    const broken = madeIn(db, all);
    let failed = 0;
    for (const twin of all) {
      const why = (broken.get(twin.name) ?? drift(twin, views, all)) || unreadable(db, twin);
      if (why) failed += 1;
      log(why ? `FAIL  view ${twin.name}: ${why}` : `OK    view ${twin.name}`);
    }
    for (const name of bigQueryViews(views)) if (!all.some((t) => t.name === name)) log(Object.hasOwn(only, name) ? `SKIP  view ${name}: ${only[name]}` : `NOTE  view ${name}: no SQLite twin yet`);
    return failed;
  } finally {
    db.close();
  }
}

/** @param {{ all?: Twin[], views?: string, log?: (line: string) => void }} [o] */
function listTwins({ all = twins(), views = VIEWS_DIR, log = console.log } = {}) {
  const names = [...new Set([...bigQueryViews(views), ...all.map((t) => t.name)])].sort();
  for (const name of names) {
    const twin = all.find((t) => t.name === name);
    log(!twin ? (Object.hasOwn(BIGQUERY_ONLY, name) ? `SKIP  ${name} (BigQuery only)` : `NONE  ${name}`) : twin.helper ? `HELP  ${name} (helper of ${twin.helper})` : `TWIN  ${name} (${twin.file ? twinFile(name) : 'generated, LATEST_TWINS'})`);
  }
}

const USAGE = 'usage: node rational-trains/quality/sqlite-views.mjs --check | --list';

/** @param {string[]} argv @returns {number} */
function main(argv) {
  if (argv.length !== 1 || !['--check', '--list'].includes(argv[0])) {
    console.log(`FAIL  ${USAGE}`);
    return 2;
  }
  try {
    if (argv[0] === '--list') {
      listTwins();
      return 0;
    }
    const failed = checkTwins();
    console.log(failed ? `\n${failed} twin(s) failed\n` : '\nevery twin made, read and held to its BigQuery file\n');
    // Its own process: the reads' journal imports this module (#2111).
    const reads = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(here, 'sqlite-reads.mjs')], { stdio: 'inherit' });
    return failed || reads.status !== 0 ? 1 : 0;
  } catch (error) {
    console.log(`FAIL  ${error instanceof Error ? error.message : error}`);
    return 1;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
