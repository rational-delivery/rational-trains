#!/usr/bin/env node
// @ts-check
// Usage: node rational-trains/quality/journal-check.mjs [--train <issue> ...] | --repos (check 4 alone) | --inbox (checks 5, 6)
// Exit 0 whatever it finds (2 on a usage error): one `!!` line per gap between GitHub and the journal; it writes nothing.
// Checks: 1 each merged car PR's rows, 2 the train's state row, 3 each gate GO's lease release, 4 the repo column and rows
// per repository (every repository's, on purpose), 5 the inbox files' ledger rows, 6 the dual write's parity.
import fs from 'node:fs';
import { parseArgs } from 'node:util';

import { gcloudToken, ofRepo, query, REPO_COLUMN, TRAIN_STATES } from './journal.mjs';
import { portsOn } from './host.mjs';
import { namedIssue } from './sync.mjs';
import { valueOf } from '../lib/code-host/hosts.mjs';
import { config } from '../lib/config.mjs';
import { openInbox } from '../lib/inbox.mjs';
import { isMain } from '../lib/main.mjs';
import { stateOf } from '../train/head-lines.mjs';

/** @typedef {import('./journal.mjs').Sql} Sql */

const Q = '{{project}}.{{dataset}}';
// This deployment's rows only: every view serves `repo`, the first deployment's under its own name.
const MINE = ofRepo();
/** @param {unknown} s */
const rank = (s) => TRAIN_STATES.indexOf(String(s));
/** @param {unknown} v */
const int = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Math.trunc(Number(v)));

/** @param {number[]} cars the train's sub-issues @param {{ number: number, headRefName?: string, title?: string }[]} merged @returns {{ car: number, pr: number }[]} */
export function carPrs(cars, merged) {
  const mine = new Set(cars.map(Number));
  return merged
    .filter((p) => !String(p.headRefName ?? '').startsWith('train/'))
    .map((p) => ({ car: namedIssue(p), pr: Number(p.number) }))
    .filter((x) => x.car != null && mine.has(x.car))
    .map((x) => ({ car: /** @type {number} */ (x.car), pr: x.pr }))
    .sort((a, b) => a.pr - b.pr);
}

const PR_ROWS = Object.freeze({ cars: 'car row (cars)', merged: '`merged` event (car_events)', reviews: "review of the car's own (review_runs with a round)", tests: 'cloud test run (test_runs_cars)' });

/** @param {number} train @param {{ car: number, pr: number }[]} prs @param {Record<string, any>[]} counts @returns {string[]} */
export function prGaps(train, prs, counts) {
  const out = [];
  for (const { car, pr } of prs) {
    const row = counts.find((c) => Number(c.pr) === pr) ?? {};
    const missing = Object.entries(PR_ROWS).filter(([key]) => !(Number(row[key]) > 0)).map(([, what]) => what);
    if (missing.length) out.push(`!!    #${train} PR #${pr} (car #${car}): no ${missing.join(', no ')}`);
  }
  return out;
}

/** `since`: the journal's first row (null: it holds no train); `lastCar`: its newest car's opening. @param {number} train @param {{ line: string | null, recorded: { state: string } | null, since: string | null, lastCar: string | null }} o @returns {string | null} */
export function stateGap(train, { line, recorded, since, lastCar }) {
  const said = rank(line) >= 0 ? line : null;
  if (!recorded) {
    if (!said || since == null) return null;
    // A train before the journal: derived in v_trains, never a gap (no backfill).
    if (!lastCar || Date.parse(lastCar) < Date.parse(since)) return null;
    return `!!    #${train}: its State line says ${said}, and the journal has no row for it: a move made with no row (signal.mjs --set-state ${train} ${said} records it as it stands)`;
  }
  if (!said) return `!!    #${train}: the journal says ${recorded.state}, and its State line names no state`;
  if (rank(said) > rank(recorded.state)) return `!!    #${train}: its State line says ${said}, the journal's furthest is ${recorded.state}: the move to ${said} has no row`;
  if (rank(said) < rank(recorded.state)) return `!!    #${train}: its State line says ${said}, the journal's furthest is ${recorded.state}: moved back with no forced row (signal.mjs --set-state ${train} ${said} --force writes one)`;
  return null;
}

/** @param {Record<string, any>[]} rows @returns {string[]} */
export function gateGaps(rows) {
  return rows
    .filter((r) => (r.merged === true || r.merged === 'true') && !r.released_at)
    .map((r) => `!!    #${r.train_issue} car #${r.car_issue}: a gate GO at ${r.go_at} and no lease released after it, though the car has merged`);
}

/** @typedef {{ bigquery: string, sqlite: string, bools: string[] }} Pair */
/**
 * @typedef {{ ago: (n: number, unit: 'DAY' | 'MINUTE') => string, list: (ns: number[]) => string, prs: (ns: number[]) => string, files: (column: string) => string,
 *   latest: (where: string) => string, int: (x: string) => string, greatest: string, text: string, lastReview: string, lastField: (field: string) => string }} Dialect
 */

const LEDGER_T = `\`${Q}.inbox_ledger\``;
const NEWEST_FILE = 'ROW_NUMBER() OVER (PARTITION BY x.file ORDER BY x.recorded_at DESC)';

/** @type {Dialect} */
const BIGQUERY = {
  ago: (n, unit) => `TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL ${Math.trunc(Number(n))} ${unit})`,
  list: (ns) => `UNNEST([${ns.map(Number).join(', ')}])`,
  prs: (ns) => `SELECT pr FROM ${BIGQUERY.list(ns)} AS pr`,
  files: (column) => `${column} IN UNNEST(SPLIT(@files, ','))`,
  latest: (where) => `FROM ${LEDGER_T} AS x WHERE ${where} QUALIFY ${NEWEST_FILE} = 1`,
  int: (x) => `SAFE_CAST(${x} AS INT64)`,
  greatest: 'GREATEST',
  text: 'STRING',
  lastReview: 'ARRAY_AGG(STRUCT(r.gate AS verdict, r.seconds AS seconds) ORDER BY r.round IS NULL, r.recorded_at DESC LIMIT 1)[OFFSET(0)] AS last',
  lastField: (field) => `d.last.${field}`,
};

/** @type {Dialect} */
const SQLITE = {
  ago: (n, unit) => `unixepoch('now', '-${Math.trunc(Number(n))} ${unit.toLowerCase()}s', 'subsec')`,
  list: (ns) => `(${ns.map(Number).join(', ')})`,
  prs: (ns) => `SELECT column1 AS pr FROM (VALUES ${ns.map((n) => `(${Number(n)})`).join(', ')})`,
  // A file's name is `<kind>.<hex>.json`, never with a comma: the list is matched comma to comma.
  files: (column) => `instr(',' || @files || ',', ',' || ${column} || ',') > 0`,
  latest: (where) => `FROM (SELECT x.*, ${NEWEST_FILE} AS rn FROM ${LEDGER_T} AS x WHERE ${where}) AS x WHERE x.rn = 1`,
  int: (x) => `safe_int(${x})`,
  greatest: 'max',
  text: 'TEXT',
  lastReview: 'newest(r.gate, r.round IS NOT NULL, r.recorded_at) AS last_verdict, newest(r.seconds, r.round IS NOT NULL, r.recorded_at) AS last_seconds',
  lastField: (field) => `d.last_${field}`,
};

/** @param {(q: Dialect) => string} text @param {string[]} [bools] its computed booleans, which SQLite gives as 1 and 0 otherwise @returns {Pair} */
const pair = (text, bools = []) => ({ bigquery: text(BIGQUERY), sqlite: text(SQLITE), bools });

/** @param {number[]} prs */
export const prRowsSql = (prs) =>
  pair((q) => {
    const list = q.list(prs);
    return [
      `WITH p AS (${q.prs(prs)}),`,
      `c AS (SELECT pr, COUNT(*) AS n FROM \`${Q}.cars_latest\` WHERE pr IN ${list} AND ${MINE} GROUP BY pr),`,
      `m AS (SELECT pr, COUNT(*) AS n FROM \`${Q}.car_events_latest\` WHERE stage = 'merged' AND pr IN ${list} AND ${MINE} GROUP BY pr),`,
      `r AS (SELECT pr, COUNT(*) AS n FROM \`${Q}.review_runs_latest\` WHERE round IS NOT NULL AND pr IN ${list} AND ${MINE} GROUP BY pr),`,
      `t AS (SELECT car_pr AS pr, COUNT(*) AS n FROM \`${Q}.test_runs_cars\` WHERE car_pr IN ${list} AND ${MINE} GROUP BY car_pr)`,
      'SELECT p.pr, IFNULL(c.n, 0) AS cars, IFNULL(m.n, 0) AS merged, IFNULL(r.n, 0) AS reviews, IFNULL(t.n, 0) AS tests',
      'FROM p LEFT JOIN c USING (pr) LEFT JOIN m USING (pr) LEFT JOIN r USING (pr) LEFT JOIN t USING (pr)',
    ].join('\n');
  });

/** @param {number[]} trains */
export const gateSql = (trains) =>
  pair(
    (q) =>
      [
        'WITH go AS (',
        `  SELECT train_issue, car_issue, MAX(recorded_at) AS go_at FROM \`${Q}.gate_runs_latest\``,
        `  WHERE verdict = 'GO' AND car_issue IS NOT NULL AND train_issue IN ${q.list(trains)} AND ${MINE}`,
        '  GROUP BY train_issue, car_issue',
        ')',
        'SELECT g.train_issue, g.car_issue, FORMAT_TIMESTAMP(\'%Y-%m-%dT%H:%M:%SZ\', g.go_at) AS go_at,',
        "  (SELECT FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', MIN(e.ts)) FROM `" + Q + ".train_events_latest` AS e WHERE e.stage = 'lease_released' AND e.car_issue = g.car_issue AND e.ts >= g.go_at AND " + ofRepo('e') + ') AS released_at,',
        `  EXISTS (SELECT 1 FROM \`${Q}.cars_latest\` AS c WHERE c.car_issue = g.car_issue AND c.state = 'MERGED' AND ${ofRepo('c')}) AS merged`,
        'FROM go AS g',
      ].join('\n'),
    ['merged'],
  );

export const TABLES = Object.freeze(
  fs
    .readdirSync(new URL('./schema/', import.meta.url))
    .filter((f) => /^[a-z0-9_]+\.json$/.test(f))
    .map((f) => f.slice(0, -'.json'.length))
    .sort(),
);

export const repoColumnSql = () => ({
  bigquery: `SELECT table_name FROM \`${Q}.INFORMATION_SCHEMA.COLUMNS\` WHERE column_name = '${REPO_COLUMN}'`,
  sqlite: `SELECT m.name AS table_name FROM sqlite_master AS m JOIN pragma_table_info(m.name) AS c WHERE m.type = 'table' AND c.name = '${REPO_COLUMN}'`,
});

/** @param {readonly string[]} tables */
export const repoRowsSql = (tables) =>
  tables
    .filter((t) => TABLES.includes(t))
    .map((t) => `SELECT '${t}' AS table_name, ${REPO_COLUMN} AS repo, COUNT(*) AS n FROM \`${Q}.${t}\` GROUP BY ${REPO_COLUMN}`)
    .join('\nUNION ALL\n');

export const FIRST_DEPLOYMENT = 'the first deployment (repo NULL)';

/** `deployment` null is the first deployment, for which a missing column is a WAIT, not a gap. @param {{ have: string[], rows: Record<string, any>[], deployment: string | null }} o @returns {string[]} */
export function repoLines({ have, rows, deployment }) {
  const missing = TABLES.filter((t) => !have.includes(t));
  const lines = [];
  if (!missing.length) lines.push(`OK    ${REPO_COLUMN} column: on all ${TABLES.length} journal tables`);
  else {
    const fix = 'bash rational-trains/quality/setup.sh --tables adds it, and changes no row';
    const list = missing.length === TABLES.length ? 'any journal table' : missing.join(', ');
    if (deployment) lines.push(`!!    ${REPO_COLUMN} column: not yet on ${list}, and this deployment (${deployment}) writes nothing there until it is (${fix})`);
    else lines.push(`WAIT  ${REPO_COLUMN} column: not yet on ${list} (${fix}): the first deployment's writes do not need it, a second deployment's are refused until then`);
  }
  /** @type {Map<string, Map<string, number>>} */
  const byRepo = new Map();
  for (const r of rows) {
    const who = r.repo == null || r.repo === '' ? FIRST_DEPLOYMENT : String(r.repo);
    const tables = byRepo.get(who) ?? new Map();
    tables.set(String(r.table_name), (tables.get(String(r.table_name)) ?? 0) + Number(r.n ?? 0));
    byRepo.set(who, tables);
  }
  const order = [...byRepo.keys()].sort((a, b) => (a === FIRST_DEPLOYMENT ? -1 : b === FIRST_DEPLOYMENT ? 1 : a.localeCompare(b)));
  for (const who of order) {
    const tables = /** @type {Map<string, number>} */ (byRepo.get(who));
    const total = [...tables.values()].reduce((s, n) => s + n, 0);
    const parts = [...tables].sort(([a], [b]) => a.localeCompare(b)).map(([t, n]) => `${t} ${n}`);
    lines.push(`OK    rows of ${who}: ${total} (${parts.join(', ')})`);
  }
  return lines;
}

/** A list that fills it is a `!!` line: older car PRs would go unseen. */
export const MERGED_LIMIT = 1000;

const notThere = (/** @type {unknown} */ error) => /Not found: Table/.test(String(/** @type {any} */ (error)?.message ?? error));

const INBOX_DAYS = 14;
/** Three 20-minute station ticks. */
const INBOX_GRACE_MINUTES = 60;
export const INBOX_NAMED = 10;

/** The ledger is a raw table: the first deployment's rows carry no repo. @param {string} a */
const mineRaw = (a) => ofRepo(a, { raw: true });
const filePut = "FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', f.produced_at) AS file_produced_at";
const IN_BOTH = ['in_file', 'in_direct'];
/** @param {Dialect} q @param {string} where @param {number} days */
const ledgerLatest = (q, where, days) => q.latest(`${where}x.recorded_at >= ${q.ago(days, 'DAY')} AND ${mineRaw('x')}`);

// Unscoped on purpose: the station stamps another repository's file with that repository, so a scoped read
// would call a file it took "not taken".
export const inboxNamesSql = () => pair((q) => `SELECT x.file, x.outcome ${q.latest(q.files('x.file'))}`);

/** @param {number} [days] */
export const ledgerSql = (days = INBOX_DAYS) =>
  pair((q) =>
    [
      `WITH l AS (SELECT x.file, x.kind, x.outcome, x.reason, x.subject, x.recorded_at ${ledgerLatest(q, '', days)}),`,
      `h AS (SELECT e.pr, e.head, COUNT(*) AS n FROM \`${Q}.car_events_latest\` AS e WHERE e.stage = 'handed_back' AND ${ofRepo('e')} GROUP BY e.pr, e.head)`,
      "SELECT l.file, l.kind, l.outcome, l.reason, FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', l.recorded_at) AS ledger_at, IFNULL(h.n, 0) AS found",
      `FROM l LEFT JOIN h ON l.kind = 'car-result' AND h.pr = ${q.int("JSON_VALUE(l.subject, '$.pr')")} AND h.head = JSON_VALUE(l.subject, '$.head')`,
      "WHERE l.outcome = 'rejected' OR (l.outcome = 'appended' AND l.kind = 'car-result')",
    ].join('\n'),
  );

/** The raw table finds a source that puts files: the view serves the newest row's source, the wrapper's, not the build's. @param {number} [days] */
export const testParitySql = (days = INBOX_DAYS) =>
  pair(
    (q) =>
      [
        `WITH f AS (SELECT JSON_VALUE(x.subject, '$.run_id') AS id, JSON_VALUE(x.subject, '$.source') AS source, x.tests_total, x.verdict, x.seconds, x.produced_at ${ledgerLatest(q, "x.kind = 'test-run' AND x.outcome = 'shadowed' AND ", days)}),`,
        'w AS (SELECT source, MIN(produced_at) AS since FROM f GROUP BY source),',
        `d AS (SELECT t.run_id AS id, t.tests_total, t.verdict, t.run_seconds AS seconds FROM \`${Q}.test_runs_latest\` AS t WHERE ${ofRepo('t')} AND (t.run_id IN (SELECT id FROM f)`,
        `  OR (t.started_at < ${q.ago(INBOX_GRACE_MINUTES, 'MINUTE')} AND EXISTS (SELECT 1 FROM \`${Q}.test_runs\` AS s JOIN w ON s.source = w.source`,
        `    WHERE s.run_id = t.run_id AND s.started_at >= ${q.greatest}(w.since, ${q.ago(days, 'DAY')}) AND ${mineRaw('s')}))))`,
        'SELECT COALESCE(f.id, d.id) AS id, f.id IS NOT NULL AS in_file, d.id IS NOT NULL AS in_direct,',
        `  f.tests_total AS file_tests_total, d.tests_total AS direct_tests_total, f.verdict AS file_verdict, d.verdict AS direct_verdict, f.seconds AS file_seconds, d.seconds AS direct_seconds, ${filePut}`,
        'FROM f FULL OUTER JOIN d ON f.id = d.id',
      ].join('\n'),
    IN_BOTH,
  );

/** The first write is read from the raw table: a rewrite by the car report is no new review. @param {number} [days] */
export const reviewParitySql = (days = INBOX_DAYS) =>
  pair(
    (q) =>
      [
        `WITH f AS (SELECT JSON_VALUE(x.subject, '$.reviewer') AS reviewer, ${q.int("JSON_VALUE(x.subject, '$.pr')")} AS pr, JSON_VALUE(x.subject, '$.head') AS head,`,
        `  x.verdict, x.seconds, ${q.int("JSON_VALUE(x.row_counts, '$.findings')")} AS findings, x.produced_at ${ledgerLatest(q, "x.kind = 'car-review' AND x.outcome = 'shadowed' AND ", days)}),`,
        `d AS (SELECT r.pr, r.head, r.reviewer, LOGICAL_OR(r.round IS NOT NULL) AS carded, ${q.lastReview}`,
        `  FROM \`${Q}.review_runs_latest\` AS r WHERE ${ofRepo('r')} AND r.pr IS NOT NULL AND r.reviewer IN (SELECT reviewer FROM f) GROUP BY r.pr, r.head, r.reviewer),`,
        `a AS (SELECT s.pr, s.head, s.reviewer, MIN(s.recorded_at) AS first_at FROM \`${Q}.review_runs\` AS s WHERE ${ofRepo('s', { raw: true })} AND s.round IS NOT NULL AND s.reviewer IN (SELECT reviewer FROM f) GROUP BY s.pr, s.head, s.reviewer),`,
        'w AS (SELECT reviewer, MIN(produced_at) AS since FROM f GROUP BY reviewer),',
        `g AS (SELECT k.pr, k.head, k.reviewer, COUNT(*) AS n FROM \`${Q}.findings_latest\` AS k WHERE ${ofRepo('k')} AND k.reviewer IN (SELECT reviewer FROM f) GROUP BY k.pr, k.head, k.reviewer)`,
        `SELECT CONCAT('PR #', CAST(COALESCE(f.pr, d.pr) AS ${q.text}), ' ', COALESCE(f.reviewer, d.reviewer), ' at ', SUBSTR(COALESCE(f.head, d.head), 1, 7)) AS id,`,
        `  f.pr IS NOT NULL AS in_file, d.pr IS NOT NULL AS in_direct, f.verdict AS file_verdict, ${q.lastField('verdict')} AS direct_verdict, f.seconds AS file_seconds, ${q.lastField('seconds')} AS direct_seconds,`,
        `  f.findings AS file_findings, IF(f.findings IS NULL, NULL, IFNULL(g.n, 0)) AS direct_findings, ${filePut}`,
        'FROM f FULL OUTER JOIN d ON f.pr = d.pr AND f.head = d.head AND f.reviewer = d.reviewer',
        'LEFT JOIN g ON g.pr = COALESCE(f.pr, d.pr) AND g.head = COALESCE(f.head, d.head) AND g.reviewer = COALESCE(f.reviewer, d.reviewer)',
        'LEFT JOIN w ON w.reviewer = d.reviewer',
        'LEFT JOIN a ON a.pr = d.pr AND a.head = d.head AND a.reviewer = d.reviewer',
        `WHERE f.pr IS NOT NULL OR (d.carded AND a.first_at >= ${q.greatest}(w.since, ${q.ago(days, 'DAY')}) AND a.first_at < ${q.ago(INBOX_GRACE_MINUTES, 'MINUTE')})`,
      ].join('\n'),
    IN_BOTH,
  );

/** The fields must match the parity queries' `file_<x>` and `direct_<x>` columns. */
const PARITY = Object.freeze({
  'test-run': Object.freeze({ direct: 'test_runs', fields: Object.freeze(['tests_total', 'verdict', 'seconds']) }),
  'car-review': Object.freeze({ direct: 'review_runs', fields: Object.freeze(['verdict', 'seconds', 'findings']) }),
});

/** @param {unknown} v */
const yes = (v) => v === true || v === 'true';
/** @param {unknown} v */
const norm = (v) => (v == null || v === '' ? null : String(v));

/** @param {string[]} gaps @param {string} more */
const capped = (gaps, more) => (gaps.length > INBOX_NAMED ? [...gaps.slice(0, INBOX_NAMED), `!!    ${more}: and ${gaps.length - INBOX_NAMED} more`] : gaps);

/** Findings are compared only where the file carried them; a file inside the grace waits for its direct row. @param {'test-run' | 'car-review'} kind @param {Record<string, any>[]} rows its parity query's @param {number} [days] @param {Date} [now] @returns {string[]} */
export function parityLines(kind, rows, days = INBOX_DAYS, now = new Date()) {
  const { direct, fields } = PARITY[kind];
  const cut = now.getTime() - INBOX_GRACE_MINUTES * 60_000;
  const gaps = [];
  let both = 0;
  let waiting = 0;
  for (const r of rows) {
    const inFile = yes(r.in_file);
    const inDirect = yes(r.in_direct);
    if (inFile && !inDirect && Date.parse(String(r.file_produced_at)) > cut) waiting += 1;
    else if (inFile && !inDirect) gaps.push(`!!    parity ${kind} ${r.id}: its file is in the ledger, and ${direct} has no row for it`);
    else if (!inFile && inDirect) gaps.push(`!!    parity ${kind} ${r.id}: ${direct} has its row, and the ledger no file for it`);
    else if (inFile) {
      both += 1;
      const differ = fields.filter((k) => !(k === 'findings' && r.file_findings == null) && norm(r[`file_${k}`]) !== norm(r[`direct_${k}`]));
      if (differ.length) gaps.push(`!!    parity ${kind} ${r.id}: ${differ.map((k) => `${k} ${norm(r[`file_${k}`]) ?? 'none'} in the file, ${norm(r[`direct_${k}`]) ?? 'none'} in ${direct}`).join('; ')}`);
    }
  }
  const fresh = waiting ? `${waiting} file${waiting === 1 ? '' : 's'} put in the last ${INBOX_GRACE_MINUTES} minutes, waiting for ${direct}` : '';
  if (gaps.length) return capped(gaps, `parity ${kind}`);
  if (!both) return [`WAIT  parity ${kind}: ${fresh || `no shadowed file in the ledger over the last ${days} days: nothing to compare`}`];
  return [`OK    parity ${kind}: ${both} over the last ${days} days, each the same in its file and in ${direct}${fresh ? `, and ${fresh}` : ''}`];
}

/** @param {Record<string, any>[]} rows ledgerSql's @param {number} [days] @returns {string[]} */
export function ledgerLines(rows, days = INBOX_DAYS) {
  const refused = 'if a column was missing, bash rational-trains/quality/setup.sh --tables adds it; on a bucket inbox the file stays rejected (#2046)';
  const rejected = rows
    .filter((r) => r.outcome === 'rejected')
    .map((r) => `!!    inbox_ledger: ${r.file} rejected at ${r.ledger_at}: ${String(r.reason ?? 'no reason kept').slice(0, 200)}${/^the journal refused its rows/.test(String(r.reason)) ? ` (${refused})` : ''}`);
  const lost = rows.filter((r) => r.outcome === 'appended' && !(Number(r.found) > 0)).map((r) => `!!    inbox_ledger: ${r.file} appended at ${r.ledger_at}, and car_events has no handed_back row for its PR and head`);
  const gaps = [...capped(rejected, 'inbox_ledger rejected'), ...capped(lost, 'inbox_ledger appended with no rows')];
  return gaps.length ? gaps : [`OK    inbox_ledger: over the last ${days} days no file rejected, and every appended file's rows in the journal`];
}

/** @param {{ where: string, names: string[], known: Set<string>, ages: Map<string, string | null>, now: Date }} o @returns {string[]} */
export function inboxLines({ where, names, known, ages, now }) {
  const cut = now.getTime() - INBOX_GRACE_MINUTES * 60_000;
  const missing = names.filter((n) => !known.has(n));
  const waiting = missing.filter((n) => Date.parse(String(ages.get(n))) > cut);
  const late = missing.filter((n) => !waiting.includes(n)).map((n) => `!!    inbox ${where}: ${n} has no row in inbox_ledger: the station has not taken it (is the dispatcher's tick running, with this RT_INBOX?)`);
  if (late.length) return capped(late, `inbox ${where} files with no row`);
  return [`OK    inbox ${where}: ${names.length} file${names.length === 1 ? '' : 's'}, each with its row in inbox_ledger${waiting.length ? ` but ${waiting.length} put in the last ${INBOX_GRACE_MINUTES} minutes, waiting for the next tick` : ''}`];
}

/** Never throws: a read that fails is a `!!` line; the ledger not there yet is one WAIT line. @param {{ token?: string, queryImpl?: typeof query, box?: import('../lib/inbox.mjs').Inbox, days?: number, now?: Date }} [o] @returns {Promise<string[]>} */
export async function checkInbox({ token, queryImpl = query, box, days = INBOX_DAYS, now = new Date() } = {}) {
  /** @param {Sql} sql @param {Record<string, string>} [params] */
  const run = (sql, params) => queryImpl(sql, { token: /** @type {string} */ (token ?? gcloudToken()), from: 'write', ...(params ? { params } : {}) });
  /** @param {string} what @param {unknown} error */
  const failed = (what, error) => `!!    ${what} could not be read (${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 200)})`;
  const lines = [];
  try {
    lines.push(...ledgerLines(await run(ledgerSql(days)), days));
  } catch (error) {
    if (notThere(error)) return ['WAIT  inbox_ledger is not there yet (bash rational-trains/quality/setup.sh --tables makes it): the inbox and the parity are not checked'];
    lines.push(failed('inbox_ledger', error));
  }
  try {
    const inbox = box ?? openInbox();
    const names = await inbox.list();
    const known = new Set(names.length ? (await run(inboxNamesSql(), { files: names.join(',') })).map((r) => String(r.file)) : []);
    /** @type {Map<string, string | null>} */
    const ages = new Map();
    for (const name of names.filter((n) => !known.has(n))) {
      const file = /** @type {{ produced_at?: string } | null} */ (await inbox.read(name).catch(() => null));
      ages.set(name, file?.produced_at ?? null);
    }
    lines.push(...inboxLines({ where: inbox.where, names, known, ages, now }));
  } catch (error) {
    lines.push(failed('the inbox', error));
  }
  for (const [kind, sql] of /** @type {const} */ ([['test-run', testParitySql], ['car-review', reviewParitySql]])) {
    try {
      lines.push(...parityLines(kind, await run(sql(days)), days, now));
    } catch (error) {
      lines.push(failed(`the parity of ${kind}`, error));
    }
  }
  return lines;
}

/** Never throws: a read that fails is a `!!` line of its own. @param {{ trains?: number[], token?: string, queryImpl?: typeof query, gh?: import('./host.mjs').Gh, ports?: () => import('../lib/code-host/hosts.mjs').Ports, deployment?: string | null, box?: import('../lib/inbox.mjs').Inbox }} [o] @returns {Promise<{ lines: string[], gaps: number }>} */
export async function checkJournal({ trains = [], token, queryImpl = query, gh, ports = () => portsOn(gh), deployment, box } = {}) {
  const lines = [];
  /** @param {Sql} sql */
  const run = (sql) => queryImpl(sql, { token: /** @type {string} */ (token ?? gcloudToken()), from: 'write' });
  /** @param {string} what @param {unknown} error */
  const failed = (what, error) => lines.push(`!!    ${what} could not be read (${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 200)})`);

  let recorded = /** @type {Record<string, any>[]} */ ([]);
  try {
    recorded = await run(`SELECT train_issue, state, FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', first_recorded_at) AS first_recorded_at FROM \`${Q}.trains_latest\` WHERE ${MINE}`);
  } catch (error) {
    if (notThere(error)) lines.push('WAIT  trains_latest is not there yet (bash rational-trains/quality/setup.sh makes it): no state is checked');
    else failed('trains_latest', error);
  }
  const since = recorded.map((r) => r.first_recorded_at).filter(Boolean).sort()[0] ?? null;
  /** @type {Map<number, string>} */
  const lastCar = new Map();
  try {
    const rows = await run(`SELECT train_issue, FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', MAX(opened_at)) AS last_car FROM \`${Q}.cars_latest\` WHERE train_issue IS NOT NULL AND NOT STARTS_WITH(IFNULL(branch, ''), 'train/') AND ${MINE} GROUP BY train_issue`);
    for (const r of rows) lastCar.set(Number(r.train_issue), r.last_car);
  } catch (error) {
    failed('the cars', error);
  }
  const scope = trains.length
    ? [...new Set(trains.map(Number))]
    : [...new Set([...recorded.map((r) => Number(r.train_issue)), ...(since ? [...lastCar].filter(([, at]) => Date.parse(at) >= Date.parse(since)).map(([t]) => t) : [])])].sort((a, b) => a - b);
  if (!scope.length) {
    // A read that failed is not an empty journal: its `!!` line counts, and the OK line is not said.
    if (!lines.some((l) => l.startsWith('!!'))) lines.push(`OK    the journal holds no train yet, and no train was named: no train to reconcile (name one with --train)`);
    // Checks 5, 6 and 4 are no train's: an empty journal is when a new deployment's first rows are checked.
    lines.push(...(await checkInbox({ token, queryImpl, box })), ...(await checkRepos({ token, queryImpl, deployment })));
    return { lines, gaps: lines.filter((l) => l.startsWith('!!')).length };
  }

  /** @type {{ number: number, headRefName?: string, title?: string }[] | null} */
  let merged = null;
  try {
    merged = valueOf(ports().codeHost.prs({ state: 'merged', limit: MERGED_LIMIT }, ['number', 'branch', 'title'])).map((p) => ({ number: p.number, headRefName: p.branch, title: p.title }));
    // A list that fills its limit has dropped the oldest PRs: a car among them would read as no PR at all.
    if (merged.length >= MERGED_LIMIT) lines.push(`!!    GitHub's merged PRs: the list hit its limit of ${MERGED_LIMIT}, so older car PRs are not seen; raise MERGED_LIMIT in journal-check.mjs`);
  } catch (error) {
    failed("GitHub's merged PRs", error);
  }

  for (const train of scope) {
    if (merged) {
      try {
        const cars = valueOf(ports().tracker.carsOf(train, ['number'])).map((c) => c.number);
        const prs = carPrs(cars, merged);
        if (!prs.length) lines.push(`OK    #${train}: no merged car PR yet`);
        else {
          const gaps = prGaps(train, prs, await run(prRowsSql(prs.map((p) => p.pr))));
          lines.push(...(gaps.length ? gaps : [`OK    #${train}: ${prs.length} merged car PR${prs.length === 1 ? '' : 's'}, each with its car, merge, review and test rows`]));
        }
      } catch (error) {
        failed(`#${train}'s car PRs`, error);
      }
    }
    try {
      const issue = valueOf(ports().tracker.issue(train, ['body']));
      const line = stateOf(issue?.body ?? '') ?? null;
      const rec = /** @type {{ state: string } | null} */ (recorded.find((r) => Number(r.train_issue) === train) ?? null);
      const gap = stateGap(train, { line, recorded: rec, since, lastCar: lastCar.get(train) ?? null });
      lines.push(gap ?? `OK    #${train}: ${rec ? `state ${rec.state}, as its State line says` : `no state row, and none due (${line ? `its line says ${line}; ` : ''}before the journal: v_trains derives it)`}`);
    } catch (error) {
      failed(`#${train}'s State line`, error);
    }
  }

  try {
    const gaps = gateGaps(await run(gateSql(scope)));
    lines.push(...(gaps.length ? gaps : [`OK    every gate GO of ${scope.map((t) => `#${t}`).join(', ')} on a merged car has its lease released`]));
  } catch (error) {
    if (notThere(error)) lines.push('WAIT  gate GOs: gate_runs is not there yet (car #946 creates it): not checked');
    else failed('the gate runs', error);
  }

  lines.push(...(await checkInbox({ token, queryImpl, box })));
  lines.push(...(await checkRepos({ token, queryImpl, deployment })));
  return { lines, gaps: lines.filter((l) => l.startsWith('!!')).length };
}

/** Never throws: a read that fails, or an RT_DEPLOYMENT the settings refuse, is a `!!` line. @param {{ token?: string, queryImpl?: typeof query, deployment?: string | null }} [o] @returns {Promise<string[]>} */
export async function checkRepos({ token, queryImpl = query, deployment } = {}) {
  try {
    const mine = deployment === undefined ? config().deployment : deployment;
    /** @param {Sql} sql */
    const run = (sql) => queryImpl(sql, { token: /** @type {string} */ (token ?? gcloudToken()), from: 'write' });
    const have = (await run(repoColumnSql())).map((r) => String(r.table_name)).filter((t) => TABLES.includes(t));
    return repoLines({ have, rows: have.length ? await run(repoRowsSql(have)) : [], deployment: mine });
  } catch (error) {
    return [`!!    the repository key could not be read (${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 200)})`];
  }
}

/** @param {{ lines: string[], gaps: number } | Error} result */
export function journalSection(result) {
  if (result instanceof Error) return `### The journal (#945)\n\n**Not checked:** ${String(result.message).slice(0, 200)}.`;
  return [
    '### The journal (#945)',
    '',
    `_\`node rational-trains/quality/journal-check.mjs\`: every merged car PR with its rows, the train's state with its row, every gate GO with its lease released, the rows by repository (#1638), the inbox's files with their rows and the dual write's parity (#1855). ${result.gaps ? `**${result.gaps} gap${result.gaps === 1 ? '' : 's'}**: a writer that did not write. Nothing here changes a verdict._` : 'No gap._'}`,
    '',
    '```',
    ...result.lines,
    '```',
  ].join('\n');
}

if (isMain(import.meta.url)) {
  const usage = 'usage: node rational-trains/quality/journal-check.mjs [--train <issue> ...] | --repos | --inbox';
  let a;
  try {
    ({ values: a } = parseArgs({ options: { train: { type: 'string', multiple: true }, repos: { type: 'boolean' }, inbox: { type: 'boolean' } } }));
  } catch (error) {
    process.stderr.write(`${String(/** @type {any} */ (error)?.message ?? error)}\n${usage}\n`);
    process.exit(2);
  }
  const trains = (a.train ?? []).map((t) => int(t));
  if (trains.some((t) => t == null || t <= 0) || [a.repos, a.inbox, trains.length > 0].filter(Boolean).length > 1) {
    process.stderr.write(`${usage} (a train is its issue number; --repos checks the repository key alone, --inbox the inbox and the parity)\n`);
    process.exit(2);
  }
  const alone = a.repos ? checkRepos() : a.inbox ? checkInbox() : null;
  const { lines, gaps } = alone ? await alone.then((l) => ({ lines: l, gaps: l.filter((x) => x.startsWith('!!')).length })) : await checkJournal({ trains: /** @type {number[]} */ (trains) });
  for (const line of lines) console.log(line);
  console.log(`== journal check: ${gaps ? `${gaps} gap${gaps === 1 ? '' : 's'}` : 'no gap'} (it never changes a verdict: exit 0)`);
}
