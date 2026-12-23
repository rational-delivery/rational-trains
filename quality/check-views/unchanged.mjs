// No view is created: a missing repo or pending column goes in as NULL, so this runs before `setup.sh --tables` too.
// `shallow` holds only because every view it reads is compared too. APPROX_QUANTILES columns differ run to run: dropped.
import fs from 'node:fs';
import path from 'node:path';

import { body, FIRST_REPO, none, Q, rowsOf } from './fixture.mjs';
import { CAR_ISSUE, CAR_ISSUE_TABLES } from '../../lib/car-issue.mjs';
import { BILLING_TYPES } from './costs.mjs';
import { SYSTEM_VERSION_COLUMN, SYSTEM_VERSION_TABLES } from '../journal.mjs';
import { LATE_COLUMNS } from '../record.mjs';
import { CHANGED_COVERAGE_COLUMNS, CPU_COLUMNS, GATE_COLUMNS, RETRIED_COLUMNS, RUNNER_COLUMNS, SCOPE_COLUMNS, SURVEY_COLUMNS } from '../testRuns.mjs';

const REF = /`\{\{project\}\}\.\{\{dataset\}\}\.([A-Za-z0-9_]+)`/g;

// `columns` reach `tables` with `setup.sh --tables`; `views` exist only after `setup.sh --views`.
/** @type {ReadonlyArray<{ by: string, columns: readonly string[], tables: readonly string[], views: readonly string[] }>} */
export const PENDING_COLUMNS = Object.freeze([
  { by: '#1701', columns: GATE_COLUMNS, tables: ['test_runs'], views: [] },
  { by: '#1749', columns: [SYSTEM_VERSION_COLUMN], tables: SYSTEM_VERSION_TABLES, views: ['rt_versions', 'rt_version_mixed'] },
  { by: '#1843', columns: ['set_feature_flag'], tables: ['cars'], views: [] },
  { by: '#1755', columns: CHANGED_COVERAGE_COLUMNS, tables: ['test_runs'], views: [] },
  { by: '#1757', columns: SURVEY_COLUMNS, tables: ['test_runs'], views: [] },
  { by: '#1761', columns: [], tables: [], views: ['prod_availability_state', 'prod_outages', 'prod_mttr_min'] },
  { by: '#1825', columns: SCOPE_COLUMNS, tables: ['test_runs'], views: [] },
  { by: '#1666', columns: CPU_COLUMNS, tables: ['test_runs'], views: [] },
  { by: '#1840', columns: RETRIED_COLUMNS, tables: ['test_runs'], views: [] },
  { by: '#801', columns: ['set_max_code_lines'], tables: ['cars'], views: ['max_code_lines', 'large_cap_min', 'large_cap_max'] },
  { by: '#802', columns: LATE_COLUMNS.car_costs.filter((c) => c.startsWith('session_')), tables: ['car_costs'], views: [] },
  { by: '#1743', columns: ['test_author_cost_usd'], tables: ['car_costs'], views: [] },
  { by: '#1197', columns: ['suite', 'component', 'target'], tables: ['test_files'], views: [] },
  { by: '#1283', columns: ['set_size_lines', 'set_size_captured'], tables: ['cars'], views: [] },
  { by: '#1737', columns: ['set_developer_executor'], tables: ['cars'], views: [] },
  { by: '#1995', columns: [CAR_ISSUE], tables: CAR_ISSUE_TABLES, views: [] },
  { by: '#2168', columns: RUNNER_COLUMNS, tables: ['test_runs'], views: [] },
  { by: '#2271', columns: ['reply_text', 'replied_at', 'reply_url'], tables: ['owner_messages'], views: [] },
  { by: '#2598', columns: LATE_COLUMNS.locked_tests, tables: ['locked_tests'], views: ['arm_off', 'none_reason'] },
]);

// #1996: the files' car-scoped views take car_issue and train_issue from car_identity where a row names none.
export const IDENTITY_VIEW = 'car_identity';
export const IDENTITY_COLUMNS = Object.freeze([CAR_ISSUE, 'train_issue']);
const NO_IDENTITY = `CREATE OR REPLACE VIEW \`${Q}.${IDENTITY_VIEW}\` AS
SELECT CAST(NULL AS STRING) AS repo, CAST(NULL AS INT64) AS pr, CAST(NULL AS INT64) AS car_issue, CAST(NULL AS INT64) AS train_issue LIMIT 0`;
/** @param {Record<string, string>} sql */
export const withoutIdentity = (sql) => (IDENTITY_VIEW in sql ? { ...sql, [IDENTITY_VIEW]: NO_IDENTITY } : sql);

// A column's name is data here, never made into a pattern.
const namesWord = (/** @type {string} */ text, /** @type {string} */ word) => String(text ?? '').split(/[^A-Za-z0-9_]+/).includes(word);

// A view carries a column it names, or one a view it reads carries (`SELECT t.*`); naming one it drops only compares an absent key.
/** @param {Record<string, string>} map @param {string} view @param {string} column @param {Set<string>} [seen] @returns {boolean} */
function carries(map, view, column, seen = new Set()) {
  if (seen.has(view)) return false;
  seen.add(view);
  return namesWord(body(map[view]), column) || readsOf(map[view]).some((dep) => dep in map && carries(map, dep, column, seen));
}

// #2063: the identity is emptied only where the other side has none; with both, the columns both views carry are compared.
/** @param {string} name @param {Record<string, string>} sql @param {{ have?: Map<string, Set<string>>, against?: Record<string, string> | null, added?: readonly string[] }} o */
export function identityPolicy(name, sql, { have, against = null, added = [] }) {
  const theirs = against ? IDENTITY_VIEW in against : IDENTITY_COLUMNS.every((c) => have?.get(c)?.has(IDENTITY_VIEW));
  const both = IDENTITY_VIEW in sql && theirs;
  const carried = (/** @type {string} */ c) => (against ? carries(against, name, c) : Boolean(have?.get(c)?.has(name)));
  const shared = both ? IDENTITY_COLUMNS.filter((c) => carries(sql, name, c) && carried(c)) : [];
  return { side: (/** @type {Record<string, string>} */ map) => (both ? map : withoutIdentity(map)), added: added.filter((c) => !shared.includes(c)) };
}

const pendingNames = (entries = PENDING_COLUMNS) => [...new Set(entries.flatMap((e) => [...e.columns, ...e.views]))];
const askedNames = (entries = PENDING_COLUMNS) => [...new Set([...pendingNames(entries), ...IDENTITY_COLUMNS])];

export const pendingColumnsSql = (entries = PENDING_COLUMNS) => `SELECT table_name, column_name FROM \`${Q}.INFORMATION_SCHEMA.COLUMNS\` WHERE column_name IN (${askedNames(entries).map((n) => `'${n}'`).join(', ')})`;

/** @param {Record<string, any>[]} rows */
export function haveOf(rows) {
  /** @type {Map<string, Set<string>>} */
  const have = new Map();
  for (const r of rows) have.set(String(r.column_name), (have.get(String(r.column_name)) ?? new Set()).add(String(r.table_name)));
  return have;
}

const SCHEMA = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'schema');
const CAST_TYPES = { INTEGER: 'INT64', FLOAT: 'FLOAT64', BOOLEAN: 'BOOL' };

/** @param {string} table @returns {Record<string, string>} */
export function schemaTypes(table) {
  const fields = JSON.parse(fs.readFileSync(path.join(SCHEMA, `${table}.json`), 'utf8'));
  return Object.fromEntries(fields.map((f) => [f.name, f.mode === 'REPEATED' ? `ARRAY<${CAST_TYPES[f.type] ?? f.type}>` : (CAST_TYPES[f.type] ?? f.type)]));
}

/** @param {string} name @param {Map<string, Set<string>> | undefined} have @param {{ view?: boolean, entries?: typeof PENDING_COLUMNS }} [o] @returns {[string, string][]} */
export const missingOf = (name, have, { view = false, entries = PENDING_COLUMNS } = {}) =>
  !have ? [] : entries.filter((e) => view || e.tables.includes(name)).flatMap((e) => e.columns.filter((c) => !have.get(c)?.has(name)).map((c) => /** @type {[string, string]} */ ([c, schemaTypes(e.tables[0])[c]])));

export const addedOf = (view, have, { against = false, entries = PENDING_COLUMNS } = {}) => askedNames(entries).filter((n) => against || !have?.get(n)?.has(view));

// Null: the error is the files' own.
/** @param {string} message @param {Map<string, Set<string>>} have @param {Record<string, string>} sql  the files */
export function pendingIn(message, have, sql, entries = PENDING_COLUMNS) {
  const still = (/** @type {string} */ n) =>
    entries.some((e) => e.columns.includes(n) && e.tables.some((t) => !have.get(n)?.has(t))) || Object.keys(sql).some((v) => namesWord(body(sql[v]), n) && !have.get(n)?.has(v));
  return pendingNames(entries).find((n) => namesWord(message, n) && still(n)) ?? null;
}

/** @param {string} sql */
export const readsOf = (sql) => [...new Set([...body(sql).matchAll(REF)].map((m) => m[1]))];

/** @param {string} sql */
export const approxColumns = (sql) => [...new Set([...String(sql).matchAll(/APPROX_QUANTILES\([^\n]*?\)\[[^\]]+\]\s+AS\s+([A-Za-z0-9_]+)/g)].map((m) => m[1]))];

// The CTEs are in an order where each comes after what it reads.
/** @param {string} name @param {Record<string, string>} sql @param {{ tables: readonly string[], haveRepo: ReadonlySet<string>, have?: Map<string, Set<string>>, prefix?: string, shallow?: boolean }} o @returns {{ ctes: string[], select: string }} */
export function asFiles(name, sql, { tables, haveRepo, have, prefix = 'f', shallow = false }) {
  /** @type {string[]} */
  const order = [];
  const seen = new Set();
  const visit = (/** @type {string} */ view, /** @type {string[]} */ path) => {
    if (path.includes(view)) throw new Error(`views read each other in a circle: ${[...path, view].join(' -> ')}`);
    if (seen.has(view)) return;
    seen.add(view);
    if (!shallow || view === name) for (const dep of readsOf(sql[view])) if (dep in sql) visit(dep, [...path, view]);
    order.push(view);
  };
  visit(name, []);
  const inline = shallow ? [name] : order;
  const reads = inline.flatMap((view) => readsOf(sql[view]));
  const bare = [...new Set(reads.filter((t) => tables.includes(t) && (!haveRepo.has(t) || missingOf(t, have).length)))].sort();
  const live = shallow ? [...new Set(reads.filter((v) => v in sql))].sort() : [];
  const nulls = (/** @type {[string, string][]} */ cols) => cols.map(([c, type]) => `, CAST(NULL AS ${type}) AS ${c}`).join('');
  const swap = (/** @type {string} */ text) =>
    body(text).replace(REF, (whole, ref) => {
      if (ref in sql) return shallow ? `l_${ref}` : `${prefix}_${ref}`;
      if (bare.includes(ref)) return `t_${ref}`;
      return whole;
    });
  const ctes = [
    ...bare.map((t) => `t_${t} AS (SELECT *${haveRepo.has(t) ? '' : ', CAST(NULL AS STRING) AS repo'}${nulls(missingOf(t, have))} FROM \`${Q}.${t}\`)`),
    ...live.map((v) => `l_${v} AS (SELECT *${haveRepo.has(v) ? '' : `, '${FIRST_REPO}' AS repo`}${nulls(missingOf(v, have, { view: true }).filter(([c]) => namesWord(body(sql[name]), c)))} FROM \`${Q}.${v}\`)`),
    ...inline.filter((view) => view !== name).map((view) => `${prefix}_${view} AS (\n${swap(sql[view])}\n)`),
  ];
  return { ctes, select: swap(sql[name]) };
}

const JOURNAL = fs.readdirSync(SCHEMA).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''));
// #1986: the export as a table of no row, named by its placeholder or, in a view before 0.8.0, by its table.
const BILLING = /`\{\{project\}\}\.billing_export\.[A-Za-z0-9_]+`|\{\{billing_export\}\}/g;

// The last CTE, `fresh`, is the view. Throws when the text would still read the project.
/** @param {string} view @param {Record<string, string>} sql @param {Record<string, Record<string, any>[]>} rows */
export function fixtureSql(view, sql, rows) {
  const side = asFiles(view, sql, { tables: JOURNAL, haveRepo: new Set(JOURNAL) });
  const swap = (/** @type {string} */ text) => text.replace(REF, (whole, t) => (JOURNAL.includes(t) ? `fx_${t}` : whole)).replace(BILLING, `(${none(BILLING_TYPES)})`).replaceAll('{{billing_unread}}', 'CAST(NULL AS STRING)');
  const read = [...new Set([...side.ctes, side.select].flatMap((text) => [...text.matchAll(REF)].map((m) => m[1])))].filter((t) => JOURNAL.includes(t)).sort();
  const text = `WITH ${[...read.map((t) => `fx_${t} AS (${rowsOf(rows[t], schemaTypes(t))})`), ...side.ctes.map(swap), `fresh AS (\n${swap(side.select)}\n)`].join(',\n')}`;
  if (text.includes('{{project}}.')) throw new Error(`the ${view} fixture still reads the project: ${text.match(/`\{\{project\}\}\.[^`]+`/)?.[0]}`);
  return text;
}

/** BigQuery's JSON sorts an object's keys, so a moved column changes nothing. @param {string} from @param {string[]} drop */
const asJson = (from, drop) => `SELECT TO_JSON_STRING(JSON_REMOVE(TO_JSON(t, stringify_wide_numbers => TRUE), ${['repo', ...drop].map((c) => `'$.${c}'`).join(', ')})) AS j FROM ${from} AS t`;

// Rows count as a multiset: a row twice on one side and once on the other is a difference.
/** @param {string} name @param {Record<string, string>} sql  the files @param {{ tables: readonly string[], haveRepo: ReadonlySet<string>, have?: Map<string, Set<string>>, against?: Record<string, string> | null, added?: readonly string[] }} o */
export function unchangedSql(name, sql, { tables, haveRepo, have, against = null, added = [] }) {
  const identity = identityPolicy(name, sql, { have, against, added });
  const mine = asFiles(name, identity.side(sql), { tables, haveRepo, have, prefix: 'f' });
  const theirs = against ? asFiles(name, identity.side(against), { tables, haveRepo, have, prefix: 'o' }) : null;
  const ctes = [...new Set([...mine.ctes, ...(theirs?.ctes ?? [])])];
  const drop = [...approxColumns(sql[name]), ...identity.added];
  return [
    `WITH ${[...ctes, `fresh AS (\n${mine.select}\n)`, ...(theirs ? [`other AS (\n${theirs.select}\n)`] : [])].join(',\n')},`,
    `a AS (${asJson('fresh', drop)}),`,
    `b AS (${asJson(theirs ? 'other' : `\`${Q}.${name}\``, drop)}),`,
    'ca AS (SELECT j, COUNT(*) AS n FROM a GROUP BY j),',
    'cb AS (SELECT j, COUNT(*) AS n FROM b GROUP BY j)',
    'SELECT',
    '  (SELECT COUNT(*) FROM a) AS files_rows,',
    '  (SELECT COUNT(*) FROM b) AS other_rows,',
    '  COUNTIF(ca.n IS NULL OR cb.n IS NULL OR ca.n != cb.n) AS differ,',
    "  STRING_AGG(IF(ca.n IS NULL OR cb.n IS NULL OR ca.n != cb.n, FORMAT('%s (%d in the files, %d in the other)', j, IFNULL(ca.n, 0), IFNULL(cb.n, 0)), NULL), '; ' ORDER BY j LIMIT 3) AS samples",
    'FROM ca FULL OUTER JOIN cb USING (j)',
  ].join('\n');
}

/** @param {{ ctes: string[], select: string }} side @param {string[]} drop */
const fingerprintSql = (side, drop) =>
  [`WITH ${[...side.ctes, `fresh AS (\n${side.select}\n)`].join(',\n')}`, `SELECT COUNT(*) AS n, CAST(SUM(CAST(FARM_FINGERPRINT(j) AS BIGNUMERIC)) AS STRING) AS h FROM (${asJson('fresh', drop)})`].join('\n');

/** @param {string} message */
export const tooLarge = (message) => /too complex|too many subqueries|not complete within/i.test(String(message ?? ''));

// Falls back to each side by its fingerprint, then to `shallow`, only when a query is too large.
/** @param {string} name @param {Record<string, string>} sql  the files @param {{ tables: readonly string[], haveRepo: ReadonlySet<string>, have?: Map<string, Set<string>>, against?: Record<string, string> | null, other: string, run: (q: string) => Promise<Record<string, any>[]>, added?: readonly string[] }} o  `added`: columns the files add, which the other side cannot have @returns {Promise<{ ok: boolean, line: string }>} */
export async function compareView(name, sql, { tables, haveRepo, have, against = null, other, run, added: asked = [] }) {
  const identity = identityPolicy(name, sql, { have, against, added: asked });
  const added = identity.added;
  const approx = approxColumns(sql[name]);
  const drop = [...approx, ...added];
  const own = added.filter((c) => namesWord(body(sql[name]), c));
  const notes = [approx.length && `approximate, not compared: ${approx.join(', ')}`, own.length && `new in the files, not compared: ${own.join(', ')}`].filter(Boolean);
  const said = () => (notes.length ? ` (${notes.join('; ')})` : '');
  try {
    const [row] = await run(unchangedSql(name, sql, { tables, haveRepo, have, against, added }));
    const [differ, files, theirs] = [Number(row.differ), Number(row.files_rows), Number(row.other_rows)];
    if (differ === 0 && files === theirs) return { ok: true, line: `${name}: unchanged against ${other}, ${files} rows${said()}` };
    return { ok: false, line: `${name}: ${differ} distinct row(s) differ against ${other} (files ${files} rows, ${other} ${theirs})${said()}${row.samples ? `: ${row.samples}` : ''}` };
  } catch (error) {
    if (!tooLarge(error.message)) throw error;
  }
  const side = async (/** @type {Record<string, string>} */ map, /** @type {string} */ prefix) => {
    try {
      return (await run(fingerprintSql(asFiles(name, identity.side(map), { tables, haveRepo, have, prefix }), drop)))[0];
    } catch (error) {
      if (!tooLarge(error.message)) throw error;
      if (!notes.includes('compared on its own, over the deployed views it reads')) notes.unshift('compared on its own, over the deployed views it reads');
      return (await run(fingerprintSql(asFiles(name, identity.side(map), { tables, haveRepo, have, prefix, shallow: true }), drop)))[0];
    }
  };
  const mine = await side(sql, 'f');
  const theirs = against ? await side(against, 'o') : (await run(fingerprintSql({ ctes: [], select: `SELECT * FROM \`${Q}.${name}\`` }, drop)))[0];
  notes.unshift('each side alone, by its fingerprint');
  const [files, others] = [Number(mine.n), Number(theirs.n)];
  if (files === others && String(mine.h) === String(theirs.h)) return { ok: true, line: `${name}: unchanged against ${other}, ${files} rows${said()}` };
  return { ok: false, line: `${name}: its rows differ from ${other} (files ${files} rows, ${other} ${others})${said()}` };
}
