// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CAR_ISSUE, CAR_ISSUE_SINCE, CAR_ISSUE_TABLES, carIssueOf, withCarIssue, writesCarIssue } from '../../lib/car-issue.mjs';
import { folderTransport, inbox } from '../../lib/inbox.mjs';
import { envelope, validate } from '../../lib/result-file.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { reviewedCar, reviewResult } from '../../cloud-reviewer/claude-pr.mjs';
import { carResult } from '../../train/car-result.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { ingestInbox } from '../../quality/ingest-inbox.mjs';
import { append } from '../../quality/journal.mjs';
import { IDENTITY, installTables, LEGACY_KEY } from '../../quality/journal-install.mjs';
import { record, recordEach, recordLate } from '../../quality/record.mjs';
import { ensureTables, journalTables, SCHEMA_DIR, tableSchema } from '../../quality/sqlite-schema.mjs';
import { RUNNER_COLUMNS } from '../../quality/testRuns.mjs';
import { rowsFor, testRunEnvelope, writeTestRun } from '../../quality/write-test-run.mjs';
import { fakeTables, withRows } from './fixtures/bigquery-tables.mjs';

const AT = '2026-12-03T10:00:00.000Z';
const NOW = new Date(AT);
const HEAD = 'c'.repeat(40);
const OPEN = '0.8.0';
const BEFORE = '0.7.47';
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(os.tmpdir(), `rt-1995-${name}-`));
const on = (/** @type {string} */ home) => ({ ...process.env, RT_QUALITY_OFF: '0', HOME: home });
const has = (/** @type {Record<string, unknown>} */ row) => Object.hasOwn(row, CAR_ISSUE);

const BACK = { INT64: 'INTEGER', FLOAT64: 'FLOAT', BOOL: 'BOOLEAN' };
/** As tables.get answers: legacy type names, NULLABLE left out. @param {any[]} fields */
const live = (fields) => fields.map(({ mode, ...f }) => ({ ...f, type: BACK[/** @type {keyof typeof BACK} */ (f.type)] ?? f.type, ...(mode && mode !== 'NULLABLE' ? { mode } : {}) }));
/** The journal as a release before this one left it: the eight tables without car_issue, `lacking` columns gone too. @param {Record<string, string[]>} [lacking] */
const dataset = (lacking = {}) =>
  Object.fromEntries(journalTables().map((t) => [t, { type: 'TABLE', schema: { fields: live(tableSchema(t).filter((f) => !(CAR_ISSUE_TABLES.includes(t) && f.name === CAR_ISSUE) && !(lacking[t] ?? []).includes(f.name))) } }]));
/** The journal as this release installs it. */
const expanded = () => Object.fromEntries(journalTables().map((t) => [t, { type: 'TABLE', schema: { fields: live(tableSchema(t)) } }]));
const identity = { key: LEGACY_KEY, value: REPO, recorded_at: '2026-11-11T10:00:00.000Z', repo: REPO };

/**
 * insertAll as BigQuery answers it over `fake`'s tables: a column the table lacks refused by name, the batch kept out; `lag`'s
 * tables still refuse car_issue, as a patched table's streaming does for minutes. @param {ReturnType<typeof fakeTables>} fake
 */
function strict(fake, { lag = /** @type {string[]} */ ([]) } = {}) {
  /** @type {Record<string, Record<string, any>[]>} */
  const rows = {};
  /** @type {{ table: string, refused: boolean }[]} */
  const posts = [];
  /** @param {RequestInfo | URL} input @param {RequestInit} [init] */
  const fetchImpl = async (input, init = {}) => {
    const into = /\/tables\/(\w+)\/insertAll$/.exec(String(input))?.[1];
    if (!into) return fake.fetchImpl(input, init);
    const sent = JSON.parse(String(init.body)).rows.map((/** @type {any} */ r) => r.json);
    const known = new Set(fake.tables[into].schema.fields.map((/** @type {any} */ f) => f.name).filter((/** @type {string} */ n) => !(lag.includes(into) && n === CAR_ISSUE)));
    const unknown = sent.map((/** @type {Record<string, unknown>} */ row) => Object.keys(row).find((k) => !known.has(k)));
    posts.push({ table: into, refused: unknown.some(Boolean) });
    if (unknown.some(Boolean)) return Response.json({ insertErrors: unknown.map((k, index) => ({ index, errors: [k ? { reason: 'invalid', location: k, debugInfo: '', message: `no such field: ${k}.` } : { reason: 'stopped', location: '', debugInfo: '', message: '' }] })) });
    (rows[into] ??= []).push(...sent);
    return Response.json({});
  };
  return { fetchImpl, rows, posts };
}

/** @param {() => Promise<unknown>} fn */
async function warnings(fn) {
  /** @type {string[]} */
  const said = [];
  const write = process.stderr.write;
  process.stderr.write = /** @type {any} */ ((/** @type {unknown} */ chunk) => (said.push(String(chunk)), true));
  try {
    await fn();
  } finally {
    process.stderr.write = write;
  }
  return said.join('').split('\n').filter((l) => l.includes(CAR_ISSUE));
}

/** A row of `table` with every REQUIRED column filled, its car given. @param {string} table @param {number | null} car */
function rowOf(table, car, extra = {}) {
  const value = { STRING: `${table}-1995`, INTEGER: 2010, INT64: 2010, FLOAT: 1.5, NUMERIC: 1, BOOLEAN: true, BOOL: true, TIMESTAMP: AT };
  const required = tableSchema(table).filter((f) => f.mode === 'REQUIRED').map((f) => [f.name, value[/** @type {keyof typeof value} */ (f.type)]]);
  return { ...Object.fromEntries(required), pr: 2010, [CAR_ISSUE]: car, ...extra };
}

const cache = (/** @type {string} */ branch) => {
  const file = path.join(tmp('cache'), 'last-run.json');
  fs.writeFileSync(file, JSON.stringify({ run: `2026-12-03T10-00-00Z_${branch.replace(/\W/g, '-')}_abc1234`, verdict: 'PASSED', exit: 0, branch, commit: 'abc1234', tests_total: 3, tests_passed: 3, tests_failed: 0 }));
  return file;
};
const handBack = (/** @type {Record<string, unknown>} */ o) => carResult({ car: 1995, pr: 2010, head: HEAD, branch: 'train/0.8.0', status: 'ready', refused: ['a refusal'], running: ['sonnet'], repo: REPO, now: NOW, provenance: {}, ...o });
const station = (/** @type {string} */ dir, /** @type {typeof fetch} */ fetchImpl) => ingestInbox({ box: inbox(folderTransport(dir), { warn: () => {} }), max: 50, token: () => 't', fetchImpl, cfg: { deployment: null, repo: REPO }, now: () => NOW });

// protects: a car the journal can only reach through its PR, or a column that rewrites the shared journal's rows to be added
test('[1995-316fe8] each of the eight PR-keyed tables ends with a nullable INTEGER car_issue that says what NULL is, or with the columns a later car appended after it; no other table gains one', () => {
  for (const table of CAR_ISSUE_TABLES) {
    const fields = tableSchema(table);
    const at = fields.findIndex((f) => f.name === CAR_ISSUE);
    assert.deepEqual(fields.slice(at + 1).map((f) => f.name), table === 'test_runs' ? [...RUNNER_COLUMNS] : [], `${table}: after it, only #2168's runner columns`);
    const last = fields[at];
    assert.deepEqual([last?.name, last?.type, last?.mode], [CAR_ISSUE, 'INTEGER', 'NULLABLE'], table);
    assert.match(String(last?.description), /#1995[\s\S]*NULL[\s\S]*never a guess/, table);
  }
  const others = journalTables().filter((t) => !CAR_ISSUE_TABLES.includes(t));
  for (const t of others) assert.doesNotMatch(String(tableSchema(t).find((f) => f.name === CAR_ISSUE)?.description), /#1995/, `${t}: a car_issue of its own, as before`);
  assert.match(fs.readFileSync(path.join(SCHEMA_DIR, '..', '..', 'types', 'journal.generated.d.ts'), 'utf8'), /review_rounds: \{[^}]*car_issue: IntegerCell \| null;/, 'the types know it');
});

// protects: the release's install rewriting the shared journal's rows, or leaving a table without the column
test('[1995-316fe8] the journal install adds car_issue to the end of each existing table by a schema patch alone: no row rewritten, a second run changes nothing', async () => {
  const fake = fakeTables(dataset());
  const held = { [IDENTITY]: [identity], car_events: [{ event_id: 'e-1', recorded_at: AT, source: 'car-result', ts: AT, stage: 'handed_back', pr: 2010, repo: REPO }] };
  const kept = structuredClone(held.car_events);
  const before = Object.fromEntries(CAR_ISSUE_TABLES.map((t) => [t, fake.tables[t].schema.fields.map((/** @type {any} */ f) => f.name)]));
  const journal = withRows(fake, held);
  const run = () => installTables({ env: on(tmp('home')), token: 't', fetchImpl: journal.fetchImpl, log: () => {} });

  const r = await run();
  assert.equal(r.ok, true, r.left.join('\n'));
  assert.deepEqual(fake.writes().map((w) => [w.method, w.table]).sort(), CAR_ISSUE_TABLES.map((t) => ['PATCH', t]).sort());
  for (const w of fake.writes()) {
    const names = w.body.schema.fields.map((/** @type {any} */ f) => f.name);
    assert.deepEqual(names, [...before[/** @type {string} */ (w.table)], CAR_ISSUE], `${w.table}: every live column as it was, car_issue at the end`);
    assert.deepEqual([w.body.schema.fields.at(-1).type, w.body.schema.fields.at(-1).mode ?? 'NULLABLE'], ['INTEGER', 'NULLABLE']);
  }
  assert.deepEqual([journal.updated(), journal.inserts()], [[], []], 'no UPDATE, no insert: the rows stay as written');
  assert.deepEqual(held.car_events, kept);

  const writes = fake.writes().length;
  const again = await run();
  assert.deepEqual([again.ok, fake.writes().length], [true, writes], 'a second run sends no write');
});

// protects: the SQLite journal of a machine that never reaches BigQuery left without the column, or its rows rewritten
test('[1995-316fe8] the SQLite journal adds car_issue to each existing table on its open, every row kept as it was', () => {
  const dir = tmp('schema');
  for (const table of journalTables()) {
    const fields = tableSchema(table).filter((f) => !(CAR_ISSUE_TABLES.includes(table) && f.name === CAR_ISSUE));
    fs.writeFileSync(path.join(dir, `${table}.json`), JSON.stringify(fields));
  }
  const db = openDatabase(path.join(tmp('sqlite'), 'journal.sqlite'));
  try {
    ensureTables(db, { dir });
    db.prepare('INSERT INTO car_events (event_id, recorded_at, source, ts, stage, pr) VALUES (?, ?, ?, ?, ?, ?)').run('e-1', AT, 'car-result', AT, 'handed_back', 2010);
    const read = () => db.prepare('SELECT rowid, * FROM car_events').all().map((r) => ({ ...r }));
    const [row] = read();
    assert.ok(!has(row));
    assert.deepEqual(ensureTables(db), { created: [], added: CAR_ISSUE_TABLES.map((t) => `${t}.${CAR_ISSUE}`).sort() });
    assert.deepEqual(read(), [{ ...row, [CAR_ISSUE]: null }], 'the same row, at the same rowid, its car NULL');
    assert.deepEqual(ensureTables(db), { created: [], added: [] });
  } finally {
    db.close();
  }
});

// protects: a car guessed from a branch that names none, or a number that is no issue
test('[1995-2aed89] the car is an explicit issue, else a car branch\'s; anything else is NULL, never a guess', () => {
  assert.equal(carIssueOf({ car: 1995, branch: 'fix/7-other' }), 1995, 'the explicit car first');
  for (const [branch, car] of /** @type {[string, number | null][]} */ ([['feat/1995-car-identity', 1995], ['fix/1996-x', 1996], ['feat/x', null], ['feat/0-x', null], ['feat/1995', null], ['train/0.8.0', null], ['main', null], ['chore/1995-x', null], ['feat/1995-x/y', null]])) assert.equal(carIssueOf({ branch }), car, branch);
  for (const car of ['1995', 0, -3, 19.95, Number.MAX_SAFE_INTEGER + 2, null]) assert.equal(carIssueOf({ car }), null, String(car));
  const rows = [{ pr: 1, branch: 'feat/1995-x' }, { pr: 2, branch: 'main' }, { pr: 3, branch: 'main', [CAR_ISSUE]: 7 }];
  assert.deepEqual(withCarIssue('test_runs', rows), [{ ...rows[0], [CAR_ISSUE]: 1995 }, rows[1], rows[2]], "a row's own car_issue kept; one of no car left out, NULL");
  assert.deepEqual(withCarIssue('test_files', rows, 1995), rows, 'a table of another key untouched');
  assert.deepEqual([writesCarIssue(OPEN), writesCarIssue('0.8.1'), writesCarIssue('1.0.0'), writesCarIssue(BEFORE), writesCarIssue('0.7.99'), writesCarIssue(null), writesCarIssue('0.8')], [true, true, true, false, false, false, false]);
  assert.equal(CAR_ISSUE_SINCE, OPEN);
  assert.equal(reviewedCar('1995')('fix/7-other'), 1995, "--car over the PR's branch");
  assert.equal(reviewedCar(undefined)('feat/1995-car-identity'), 1995, "the PR's own head branch");
  assert.equal(reviewedCar(undefined)(undefined), null, 'a PR view with no head branch');
  assert.equal(reviewedCar(undefined)('dependabot/npm/x-1.2.3'), null);
  assert.throws(() => reviewedCar('PR-12'), /--car is the car's issue number/, 'refused before anything runs');
});

// protects: a hand-back that names its car journalled under its PR alone, or a file a station of an older release refuses whole
test('[1995-2aed89] car-result: every hand-back row carries its car from 0.8.0; a producer of an earlier release puts none, as its station refuses the column', () => {
  const file = handBack({ version: OPEN });
  assert.deepEqual(validate(file), []);
  assert.equal(file.rows.car_events.length, 3);
  assert.deepEqual(file.rows.car_events.map((r) => r[CAR_ISSUE]), [1995, 1995, 1995], 'the explicit car, not the branch');
  const earlier = handBack({ version: BEFORE });
  assert.deepEqual(validate(earlier), []);
  assert.ok(!earlier.rows.car_events.some(has));
});

// protects: a review journalled under no car where its car is known, or under one guessed where it is not
test('[1995-2aed89] car-review: the review_runs row carries the summary\'s car, none where the summary names none', () => {
  const summary = { kind: 'claude-review', reviewer: 'sonnet', model: 'claude-sonnet-5-5', effort: 'high', pr: 2010, head: HEAD, gate: 'PASS', kept: [], dropped: [], readable: 1, changedRead: 1, seconds: 5 };
  const known = reviewResult({ ...summary, carIssue: 1995 }, { repo: REPO, now: NOW, version: OPEN });
  assert.deepEqual(validate(known), []);
  assert.equal(known.rows.review_runs[0][CAR_ISSUE], 1995);
  for (const unknown of [reviewResult({ ...summary, carIssue: null }, { repo: REPO, now: NOW, version: OPEN }), reviewResult(summary, { repo: REPO, now: NOW, version: OPEN }), reviewResult({ ...summary, carIssue: 1995 }, { repo: REPO, now: NOW, version: BEFORE })]) {
    assert.deepEqual(validate(unknown), []);
    assert.ok(!has(unknown.rows.review_runs[0]));
  }
});

// protects: a run row and its event that disagree between the direct write and the result file, or a car read off another branch
test('[1995-2aed89] test-run: the run row and its tests_end event carry the car their branch names, the direct rows and the file\'s alike; another branch none', () => {
  for (const [branch, car] of /** @type {[string, number | null][]} */ ([['feat/1995-car-identity', 1995], ['train/0.8.0', null]])) {
    const rows = rowsFor({ cache: cache(branch), recordedAt: AT }, { version: OPEN });
    assert.deepEqual([rows.runs.length, rows.events.length], [1, 1]);
    for (const row of [...rows.runs, ...rows.events]) assert.equal(row[CAR_ISSUE] ?? null, car, branch);
    const file = testRunEnvelope(rows, { repo: REPO, now: NOW, provenance: {}, version: OPEN });
    assert.deepEqual(validate(file), []);
    const sent = (/** @type {Record<string, unknown>} */ { failed_gates, ...row }) => (failed_gates == null ? row : { ...row, failed_gates });
    assert.deepEqual([file.rows.test_runs, file.rows.car_events], [rows.runs.map(sent), rows.events], 'the file carries the rows the direct write sends');
  }
  const earlier = rowsFor({ cache: cache('feat/1995-car-identity'), recordedAt: AT }, { version: BEFORE });
  assert.ok(![...earlier.runs, ...earlier.events].some(has), 'before 0.8.0 neither path sends it, so they stay alike');
});

// protects: a station that journals a hand-back under its PR alone, or files a row under a car it guessed
test('[1995-2aed89] the inbox ingestion fills a car-scoped row from its file\'s car, else its own car branch, and leaves one of neither NULL', async () => {
  const dir = tmp('inbox');
  const box = inbox(folderTransport(dir), { warn: () => {} });
  const row = (/** @type {number} */ pr, /** @type {string} */ branch) => ({ event_id: `handed_back:${pr}`, recorded_at: AT, source: 'car-result', ts: AT, stage: 'handed_back', pr, branch });
  const put = (/** @type {Record<string, unknown>} */ subject, /** @type {Record<string, unknown>} */ one, version = BEFORE) => box.put(envelope({ kind: 'car-result', repo: REPO, subject, rows: { car_events: [one] }, producer: 'car-result.mjs', version, now: NOW }));
  await put({ car: 1995, pr: 2010 }, row(2010, 'main'));
  await put({ pr: 2011 }, row(2011, 'fix/1996-x'));
  await put({ pr: 2012 }, row(2012, 'main'));
  await put({ car: 'not-a-number', pr: 2013 }, row(2013, 'feat/x'));
  await put({ car: 1997, pr: 2014 }, { ...row(2014, 'main'), [CAR_ISSUE]: 1997 }, OPEN);
  const bq = strict(fakeTables(expanded()));
  const s = await station(dir, bq.fetchImpl);
  assert.deepEqual([s.appended, s.rejected], [5, []]);
  const got = Object.fromEntries(bq.rows.car_events.map((r) => [r.pr, r[CAR_ISSUE] ?? null]));
  assert.deepEqual(got, { 2010: 1995, 2011: 1996, 2012: null, 2013: null, 2014: 1997 });
  assert.ok(!bq.rows.car_events.filter((r) => r[CAR_ISSUE] == null).some(has), 'NULL by leaving it out');
});

/** Every write path to the eight tables, each table's row carrying car 1995; what each path said. @param {typeof fetch} fetchImpl */
async function everyPath(fetchImpl, project = 'example-project') {
  const token = 't';
  const via = (/** @type {Record<string, any[]>} */ tables, /** @type {Record<string, unknown>} */ o) => record(tables, { ...o, token, fetchImpl, env: {} });
  const results = /** @type {Record<string, unknown>} */ ({});
  for (const table of ['car_proofs', 'gemini_runs', 'review_rounds']) results[table] = await append(table, [rowOf(table, 1995)], { token, fetchImpl, project });
  results.review_runs = await record({ review_runs: [rowOf('review_runs', 1995, { reviewer: 'sonnet' })] }, { token, fetchImpl, env: {} });
  results.findings = await recordLate({ findings: [rowOf('findings', 1995, { finding_key: 'k-1' })] }, { recordImpl: via, warn: () => {} });
  results.finding_status = await recordEach([{ tables: { finding_status: [rowOf('finding_status', 1995, { status: 'open', head: HEAD })] }, provenance: { plugin_version: null, node_version: null, settings_digest: null } }], { recordImpl: via, warn: () => {} });
  results.test_runs = await writeTestRun({ cache: cache('feat/1995-car-identity'), recordedAt: AT }, { token, fetchImpl, version: OPEN });
  const dir = tmp('inbox');
  await inbox(folderTransport(dir), { warn: () => {} }).put(handBack({ version: BEFORE }));
  results.car_events = await station(dir, fetchImpl);
  return results;
}

/** @param {Record<string, any>} results */
function allWritten(results) {
  for (const table of ['car_proofs', 'gemini_runs', 'review_rounds']) assert.equal(results[table], 1, table);
  for (const table of ['review_runs', 'findings', 'finding_status']) assert.equal(results[table].ok, true, `${table}: ${results[table].error}`);
  assert.equal(results.test_runs.ok, true, results.test_runs.error);
  assert.deepEqual([results.car_events.appended, results.car_events.rejected], [1, []]);
}

// protects: a write refused whole, or a row lost, by a journal whose tables the release has not expanded yet
test('[1995-54f5e1] every write path to the eight tables, against tables not yet expanded: each row goes without car_issue with a warning naming its table; after the install, with it', async () => {
  const fake = fakeTables(dataset({ findings: ['finding_key'], test_runs: ['provision_seconds'] }));
  const bq = strict(fake);
  let results = {};
  const said = await warnings(async () => (results = await everyPath(bq.fetchImpl)));
  allWritten(results);
  assert.deepEqual(Object.keys(bq.rows).filter((t) => CAR_ISSUE_TABLES.includes(t)).sort(), [...CAR_ISSUE_TABLES].sort());
  for (const table of CAR_ISSUE_TABLES) {
    assert.ok(bq.rows[table].length && !bq.rows[table].some(has), `${table}: the row kept, without car_issue`);
    assert.ok(said.some((l) => l.startsWith(`warning: ${table} has no car_issue column yet (bash rational-trains/quality/setup.sh --tables adds it): `)), `${table} said: ${said.join(' | ')}`);
  }
  assert.ok(!bq.rows.findings.some((r) => Object.hasOwn(r, 'finding_key')) && !bq.rows.test_runs.some((r) => Object.hasOwn(r, 'provision_seconds')), "recordLate's and write-test-run's own retries still drop their late columns");
  assert.match(String(results.test_runs.schemaBehind), /provision_seconds/);

  const installed = await installTables({ env: on(tmp('home')), token: 't', fetchImpl: withRows(fake, { [IDENTITY]: [identity] }).fetchImpl, log: () => {} });
  assert.equal(installed.ok, true, installed.left.join('\n'));
  const after = strict(fake);
  const quiet = await warnings(async () => allWritten(await everyPath(after.fetchImpl)));
  assert.deepEqual(quiet, [], 'no warning once the tables have it');
  for (const table of CAR_ISSUE_TABLES) assert.ok(after.rows[table].every((r) => r[CAR_ISSUE] === 1995), `${table}: the row with its car`);
  assert.deepEqual(after.posts.filter((p) => p.refused), [], 'no refusal on the way');
});

// protects: an activation that patched some tables and not others leaving the rest of the journal unwritable
test('[1995-54f5e1] an activation whose expansion stays unfinished: the patched tables take car_issue, the two left take the row without it and say so', async () => {
  const fake = fakeTables(dataset());
  const left = ['review_runs', 'test_runs'];
  const journal = withRows(fake, { [IDENTITY]: [identity] });
  /** @param {RequestInfo | URL} input @param {RequestInit} [init] */
  const refusing = async (input, init = {}) => {
    const table = /\/tables\/(\w+)$/.exec(String(input))?.[1] ?? '';
    if (init.method === 'PATCH' && left.includes(table)) return Response.json({ error: { code: 403, message: `Access Denied: Table ${table}` } }, { status: 403 });
    return journal.fetchImpl(input, init);
  };
  const r = await installTables({ env: on(tmp('home')), token: 't', fetchImpl: refusing, log: () => {} });
  assert.equal(r.ok, false);
  assert.match(r.left.join('\n'), /not applied to review_runs \(.*\); test_runs \(/);
  const bq = strict(fake);
  let results = {};
  const said = await warnings(async () => (results = await everyPath(bq.fetchImpl, 'p-unfinished')));
  allWritten(results);
  for (const table of CAR_ISSUE_TABLES) {
    const without = left.includes(table);
    assert.ok(bq.rows[table].length && bq.rows[table].every((row) => has(row) !== without), `${table}: ${without ? 'without' : 'with'} car_issue`);
    assert.equal(said.some((l) => l.startsWith(`warning: ${table} has no car_issue`)), without, table);
  }
});

// protects: a table patched a moment ago whose streaming still refuses the column losing the write
test('[1995-54f5e1] a table whose schema has car_issue while its streaming still refuses it: the write goes again once without it, with the warning, and the next batches without it too', async () => {
  const bq = strict(fakeTables(expanded()), { lag: ['car_events'] });
  const rows = Array.from({ length: 3 }, (_, i) => rowOf('car_events', 1995, { event_id: `e-${i}` }));
  let n = 0;
  const said = await warnings(async () => (n = await append('car_events', rows, { token: 't', fetchImpl: bq.fetchImpl, project: 'p-lag', limits: { maxRows: 2 } })));
  assert.equal(n, 3);
  assert.deepEqual(bq.rows.car_events.map((r) => [r.event_id, has(r)]), [['e-0', false], ['e-1', false], ['e-2', false]]);
  assert.deepEqual(bq.posts.map((p) => p.refused), [true, false, false], 'one refusal, then every batch without it');
  assert.deepEqual(said, ['warning: car_events has no car_issue column yet (bash rational-trains/quality/setup.sh --tables adds it): 3 rows written without it']);
});

// protects: a warning for a row that loses nothing
test('[1995-54f5e1] a row whose car_issue is NULL goes into a table without the column as it is, and nothing is said', async () => {
  const bq = strict(fakeTables(dataset()));
  let n = 0;
  const said = await warnings(async () => (n = await append('car_events', [rowOf('car_events', null)], { token: 't', fetchImpl: bq.fetchImpl, project: 'p-null' })));
  assert.equal(n, 1);
  assert.ok(!has(bq.rows.car_events[0]));
  assert.deepEqual(said, []);
});

// protects: a reader of pr that answers differently once the rows carry their car
test('[1995-48731a] every SQLite view over the eight tables answers as before: the same rows, by pr, whether or not they carry car_issue', () => {
  const rows = (/** @type {boolean} */ filled) => Object.fromEntries(CAR_ISSUE_TABLES.map((t) => [t, [2010, 2011].map((pr) => { const { [CAR_ISSUE]: car, ...row } = rowOf(t, pr - 15, { pr }); return filled ? { ...row, [CAR_ISSUE]: car } : row; })]));
  const [before, after] = [false, true].map((filled) => fixtureJournal({ rows: rows(filled) }));
  try {
    const views = before.query("SELECT name, sql FROM sqlite_master WHERE type = 'view' ORDER BY name").filter((v) => CAR_ISSUE_TABLES.some((t) => new RegExp(`\\b${t}\\b`).test(String(v.sql))));
    assert.ok(views.length >= CAR_ISSUE_TABLES.length, views.map((v) => v.name).join(', '));
    const strip = (/** @type {Record<string, unknown>[]} */ list) => list.map(({ [CAR_ISSUE]: _car, ...row }) => row);
    for (const { name } of views) assert.deepEqual(strip(after.query(`SELECT * FROM ${name}`)), strip(before.query(`SELECT * FROM ${name}`)), String(name));
  } finally {
    before.close();
    after.close();
  }
});
