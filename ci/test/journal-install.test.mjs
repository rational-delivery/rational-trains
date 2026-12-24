import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { tryHold } from '../../lib/lock.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { stateRoot } from '../../lib/settings.mjs';
import { rtVersion } from '../../lib/version.mjs';
import { applyTables, applyViews, backfillRepo, IDENTITY, installTables, installViews, LEGACY_KEY, LOCK, planTable, planTables, planView, planViews, tableDescriptions, TOOL, VIEWS } from '../../quality/journal-install.mjs';
import { ensureTables, INDEXES, journalFile, journalTables, SCHEMA_DIR, tableSchema } from '../../quality/sqlite-schema.mjs';
import { fakeTables, withRows } from './fixtures/bigquery-tables.mjs';

const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(os.tmpdir(), `rt-931-${name}-`));
const BACK = { INT64: 'INTEGER', FLOAT64: 'FLOAT', BOOL: 'BOOLEAN' };
/** As tables.get answers: legacy type names, and NULLABLE left out. */
const live = (fields) => fields.map(({ mode, ...f }) => ({ ...f, type: BACK[f.type] ?? f.type, ...(mode && mode !== 'NULLABLE' ? { mode } : {}) }));
const dataset = () => Object.fromEntries(journalTables().map((t) => [t, { type: 'TABLE', schema: { fields: live(tableSchema(t)) } }]));
const field = (name, type, mode, description) => ({ name, type, ...(mode ? { mode } : {}), ...(description ? { description } : {}) });
const on = (home) => ({ ...process.env, RT_QUALITY_OFF: '0', HOME: home });
const edit = (dir, table, change) => fs.writeFileSync(path.join(dir, `${table}.json`), JSON.stringify(change(JSON.parse(fs.readFileSync(path.join(dir, `${table}.json`), 'utf8')))));

const identity = (value = REPO, at = '2026-11-11T10:00:00.000Z') => ({ key: LEGACY_KEY, value, recorded_at: at, repo: value });

// protects: a release's new table or column left as a manual tail, a dropped or retyped column sent to the shared journal, a second run that writes
test('#931 against a stand-in BigQuery: a new table and a new column applied, a REQUIRED relaxed, a dropped or retyped column refused by name with nothing sent for it, and a second run writes nothing', async () => {
  const dir = tmp('schema');
  fs.cpSync(SCHEMA_DIR, dir, { recursive: true });
  edit(dir, 'cars', (fields) => [...fields.map((f) => (f.name === 'title' ? { ...f, type: 'INT64' } : f)), field('late_note', 'STRING', 'NULLABLE', 'A column a release adds.')]);
  const tables = dataset();
  delete tables.benchmark_runs;
  tables.review_runs.schema.fields = tables.review_runs.schema.fields.map((f) => (f.name === 'pr' ? { ...f, mode: 'REQUIRED' } : f));
  tables.findings.schema.fields.push(field('old_note', 'STRING', 'NULLABLE', 'A column its file dropped.'));
  const fake = fakeTables(tables);
  const journal = withRows(fake, { [IDENTITY]: [identity()] });
  const lines = [];
  const run = () => installTables({ env: on(tmp('home')), token: 't', fetchImpl: journal.fetchImpl, dir, log: (l) => lines.push(l) });

  const r = await run();
  assert.equal(r.ok, true, r.left.join('\n'));
  assert.deepEqual(fake.writes().map((w) => [w.method, w.table]), [['POST', 'benchmark_runs'], ['PATCH', 'cars'], ['PATCH', 'review_runs']]);
  const [created, cars, reviews] = fake.writes().map((w) => w.body);
  const [partition, ...clustering] = INDEXES.benchmark_runs;
  assert.deepEqual([created.timePartitioning, created.clustering.fields, created.description, created.schema.fields], [{ type: 'DAY', field: partition }, clustering, tableDescriptions().get('benchmark_runs'), tableSchema('benchmark_runs')]);
  assert.deepEqual(cars.schema.fields.map((f) => f.name), [...tableSchema('cars').map((f) => f.name), 'late_note'], 'every live column sent back, the new one at the end');
  assert.equal(cars.schema.fields.find((f) => f.name === 'title').type, 'STRING', 'the retyped column goes back as the journal has it');
  assert.equal(reviews.schema.fields.find((f) => f.name === 'pr').mode, 'NULLABLE');
  assert.deepEqual(r.plan.refused, ['cars.title: STRING in the journal, INT64 in its schema file', 'findings.old_note: in the journal, not in its schema file']);
  assert.equal(r.left.length, 1, r.left.join('\n'));
  assert.match(r.left[0], /cars\.title: .*findings\.old_note: .*\*\*Blocks:\*\* next train$/);
  assert.match(r.did[0], /^the journal's tables in `example_dataset`: benchmark_runs, cars, review_runs brought up to their schema files$/);
  assert.ok(lines.findIndex((l) => l.startsWith('PLAN  ')) < lines.findIndex((l) => l.startsWith('OK    ')), 'the plan is printed before anything is applied');
  assert.ok(lines.includes('REFUSE findings.old_note: in the journal, not in its schema file'), lines.join('\n'));

  const before = fake.writes().length;
  const again = await run();
  assert.equal(fake.writes().length, before, 'the second run sends no write');
  assert.deepEqual([again.ok, again.plan.changes, again.did[0], again.left.length], [true, [], "the journal's tables in `example_dataset`: nothing to change", 1]);
  const plans = await planTables({ token: 't', fetchImpl: fake.fetchImpl, dir });
  assert.deepEqual([plans.length, plans.filter((p) => p.create || p.patch).length], [journalTables().length, 0]);
  assert.deepEqual(await applyTables(plans, { token: 't', fetchImpl: fake.fetchImpl }), { applied: [], failed: [] });
  assert.equal(fake.writes().length, before);
});

// protects: a 403 failing the step, a write while another installation applies the journal, a write while the journal is off
test('#931 a 403 on the patch is one left line; a held journal.lock and RT_QUALITY_OFF=1 each skip the step with its line and no request', async () => {
  const home = tmp('home');
  const tables = dataset();
  tables.cars.schema.fields.pop();
  const denied = fakeTables(tables, { refuse: { PATCH: 403 } });
  const r = await installTables({ env: on(home), token: 't', fetchImpl: withRows(denied, { [IDENTITY]: [identity()] }).fetchImpl, log: () => {} });
  assert.equal(r.ok, false);
  assert.deepEqual(r.left.length, 1, r.left.join('\n'));
  assert.match(r.left[0], /^the journal's tables in `example_dataset`: not applied to cars \(cars: not patched: 403 Access Denied: .*\): once it is fixed: node .*journal-install\.mjs --tables, or the next update's machine step$/);

  const quiet = fakeTables(dataset());
  fs.mkdirSync(stateRoot(home), { recursive: true });
  const fd = tryHold(path.join(stateRoot(home), LOCK));
  assert.ok(fd != null);
  try {
    const held = await installTables({ env: on(home), token: 't', fetchImpl: quiet.fetchImpl, log: () => {} });
    assert.deepEqual([held.ok, held.held, held.did, quiet.requests.length], [true, true, [], 0]);
    assert.match(held.left.join('\n'), /^the journal's tables: skipped, another installation applies the journal \(.*journal\.lock is held\); the next machine step does, or node .*journal-install\.mjs --tables once it is done$/);
  } finally {
    fs.closeSync(fd);
  }
  const off = await installTables({ env: { ...on(home), RT_QUALITY_OFF: '1' }, token: 't', fetchImpl: quiet.fetchImpl });
  assert.deepEqual([off.ok, off.off, quiet.requests.length], [true, true, 0]);
});

// protects: a type's other name, a mode left out, a column's case or an older copy's description read as a change; a NULLABLE made REQUIRED, a new REQUIRED column or a view sent
test('#931 planTable: only a table, a column and a relax are applied; every other difference is refused by name', () => {
  const descriptions = new Map([['t', 'A table.']]);
  const same = planTable('t', [field('n', 'INT64'), field('b', 'BOOL', 'REQUIRED'), field('x', 'FLOAT64', 'NULLABLE')], { type: 'TABLE', fields: [field('N', 'INTEGER', 'NULLABLE'), field('b', 'BOOLEAN', 'REQUIRED'), field('x', 'FLOAT')], labels: {}, query: null, streaming: false }, descriptions);
  assert.deepEqual([same.patch, same.changes, same.refused], [null, [], []]);
  const file = [field('a', 'STRING', 'REQUIRED'), field('r', 'STRING', 'REPEATED'), field('d', 'STRING', 'NULLABLE', 'now'), field('k', 'STRING', 'NULLABLE'), field('late', 'STRING', 'REQUIRED')];
  const have = [field('a', 'STRING', 'NULLABLE'), field('r', 'STRING', 'NULLABLE'), field('d', 'STRING', 'NULLABLE', 'was'), field('k', 'STRING', 'REQUIRED', 'kept')];
  const p = planTable('t', file, { type: 'TABLE', fields: have, labels: {}, query: null, streaming: false }, descriptions);
  assert.deepEqual(p.refused, ['t.a: NULLABLE in the journal, REQUIRED in its schema file', 't.r: NULLABLE in the journal, REPEATED in its schema file', 't.late: new and REQUIRED in its schema file, and a table with rows takes a new column only NULLABLE']);
  assert.deepEqual(p.changes, ['t.k: relaxed to NULLABLE']);
  assert.deepEqual(p.patch, [have[0], have[1], have[2], { ...have[3], mode: 'NULLABLE' }], 'every description goes back as the journal has it');
  assert.equal(planTable('t', [field('d', 'STRING', 'NULLABLE', 'now')], { type: 'TABLE', fields: [have[2]], labels: {}, query: null, streaming: false }, descriptions).patch, null, 'a description alone is no change');
  assert.deepEqual(planTable('t', file, { type: 'VIEW', fields: [], labels: {}, query: 'SELECT 1', streaming: false }, descriptions).refused, ['t: a VIEW in the journal, not a table']);
  assert.throws(() => planTable('nowhere', file, null, descriptions), /nowhere: no INDEXES line in quality\/sqlite-schema\.mjs, or no table line in quality\/setup\.sh/);
});

// protects: a table created without setup.sh's description, or a description kept in a second place
test("#931 setup.sh's table lines are the one home of each table's description", () => {
  const descriptions = tableDescriptions();
  assert.deepEqual([...descriptions.keys()].sort(), journalTables());
  const setup = fs.readFileSync(path.join(path.dirname(TOOL), 'setup.sh'), 'utf8');
  for (const [table, text] of descriptions) {
    assert.ok(text.length > 20, table);
    assert.ok(setup.includes(`table ${table} ${INDEXES[table][0]} ${INDEXES[table].slice(1).join(',')} "${text}"\n`), table);
  }
  assert.deepEqual([...tableDescriptions('table a at b,c "One (#1)."\n  table b at c "indented"\ntable c at d "no end\n').entries()], [['a', 'One (#1).']]);
});

// protects: a local journal the step leaves behind, or a --diff that writes one
test('#931 the CLI on the SQLite journal: --diff writes nothing, the step brings every table up, a second run changes nothing; its last line is JSON', () => {
  const home = tmp('sqlite');
  const env = { ...on(home), RT_GCP_PROJECT: 'none' };
  const cli = (...args) => {
    const r = spawnSync(process.execPath, [TOOL, ...args], { env, encoding: 'utf8' });
    return { code: r.status, out: r.stdout, said: r.stdout.trim() ? JSON.parse(r.stdout.trim().split('\n').at(-1)) : null, err: r.stderr };
  };
  const file = journalFile(stateRoot(home));
  const diff = cli('--tables', '--diff');
  assert.equal(diff.code, 0, diff.out + diff.err);
  assert.deepEqual([diff.said.store, diff.said.plan.changes, fs.existsSync(file)], ['sqlite', journalTables().map((t) => `${t}: created`), false]);
  const first = cli('--tables');
  assert.equal(first.code, 0, first.out + first.err);
  assert.match(first.said.did[0], /^the journal's tables in the SQLite journal: benchmark_runs, .*, usage_reads brought up to their schema files$/);
  assert.ok(fs.existsSync(file));
  const again = cli('--tables');
  assert.deepEqual([again.code, again.said.did, again.said.left], [0, ["the journal's tables in the SQLite journal: nothing to change"], []]);
  assert.match(again.out, new RegExp(`^PLAN {2}nothing to change: the ${journalTables().length} tables match their schema files$`, 'm'));
  assert.equal(cli('--diff').code, 2);
});

const view = (query, labels = {}) => ({ type: 'VIEW', view: { query }, labels });
const viewsOf = (fake, o = {}) => installViews({ env: on(tmp('home')), token: 't', fetchImpl: fake.fetchImpl, version: '0.7.24', log: () => {}, pause: async () => {}, billing: null, ...o });

// protects: an older copy replacing a newer one's view, a view left unlabelled, an unchanged view sent again
test('#932 against a stand-in BigQuery: a newer label kept, an unlabelled or older view replaced and labelled, a missing one made, a second run writes nothing', async () => {
  const fake = fakeTables({ cars_latest: view('SELECT newer', { rt_version: '0_8_0' }), findings_latest: view('SELECT unlabelled'), review_runs_latest: view('SELECT older', { rt_version: '0_7_9', team: 'kept' }) });
  const lines = [];
  const r = await viewsOf(fake, { log: (l) => lines.push(l) });
  assert.equal(r.ok, true, r.left.join('\n'));
  assert.deepEqual(fake.writes('PATCH').map((w) => [w.table, w.ifMatch]), [['review_runs_latest', '"e3"'], ['findings_latest', '"e2"']], 'each replace conditioned on the etag it was read at');
  assert.deepEqual(fake.writes('POST').map((w) => w.table), VIEWS.filter((v) => !['cars_latest', 'findings_latest', 'review_runs_latest'].includes(v)));
  assert.ok(fake.writes('POST').some((w) => w.table === 'notifications_latest'), "#1273: the update's machine step names no view, and makes notifications_latest");
  assert.deepEqual([fake.tables.cars_latest.view.query, fake.tables.cars_latest.labels], ['SELECT newer', { rt_version: '0_8_0' }]);
  assert.deepEqual(fake.tables.review_runs_latest.labels, { rt_version: '0_7_24', team: 'kept' });
  for (const name of ['findings_latest', 'v_rt_versions']) assert.deepEqual([fake.tables[name].labels, fake.tables[name].view.useLegacySql], [{ rt_version: '0_7_24' }, false], name);
  assert.match(fake.tables.findings_latest.view.query, /SELECT \* EXCEPT \(rn\) REPLACE \(COALESCE\(repo, '[^']+'\) AS repo\)/);
  assert.equal(r.did[0], `the journal's views in \`example_dataset\`: ${VIEWS.length - 1} made, 0 unchanged; kept, a newer installation's: cars_latest; the cost views say the cost is not read: RT_BILLING_EXPORT is unset`);
  for (const line of ["KEEP  view cars_latest: kept, rt_version 0.8.0, a newer installation's than 0.7.24", 'PLAN  view findings_latest: replaced (unlabelled), rt_version 0.7.24', 'PLAN  view review_runs_latest: replaced (rt_version 0.7.9), rt_version 0.7.24', 'PLAN  view v_costs: created, rt_version 0.7.24', 'PLAN  the cost views say the cost is not read: RT_BILLING_EXPORT is unset']) assert.ok(lines.includes(line), line);
  assert.ok(lines.indexOf('PLAN  view v_rt_versions: created, rt_version 0.7.24') < lines.indexOf('OK    view sweep_runs_latest: created, rt_version 0.7.24'), 'the plan is printed before anything is made');

  const before = fake.writes().length;
  const again = await viewsOf(fake);
  assert.deepEqual([fake.writes().length, again.did[0]], [before, `the journal's views in \`example_dataset\`: 0 made, ${VIEWS.length - 1} unchanged; kept, a newer installation's: cars_latest; the cost views say the cost is not read: RT_BILLING_EXPORT is unset`], 'the second run sends no write');
  const plans = await planViews({ token: 't', fetchImpl: fake.fetchImpl, version: '0.7.24', billing: null });
  assert.deepEqual([plans.map((p) => p.view), [...new Set(plans.map((p) => p.action))].sort()], [[...VIEWS], ['keep', 'same']]);
  assert.deepEqual(await applyViews(plans, { token: 't', fetchImpl: fake.fetchImpl, version: '0.7.24' }), { made: [], kept: ['cars_latest'], same: VIEWS.filter((v) => v !== 'cars_latest'), failed: null, rest: [] });
  assert.equal(fake.writes().length, before);
  const newer = await viewsOf(fake, { names: ['v_costs', 'cars_latest'], version: '0.8.1' });
  assert.deepEqual([newer.did[0], fake.writes().slice(before).map((w) => [w.method, w.table])], [`the journal's views in \`example_dataset\`: 2 made, 0 unchanged; the cost views say the cost is not read: RT_BILLING_EXPORT is unset`, [['PATCH', 'v_costs'], ['PATCH', 'cars_latest']]]);
  const older = await viewsOf(fake, { names: ['v_costs', 'cars_latest'] });
  assert.match(older.did[0], /: 0 made, 0 unchanged; kept, a newer installation's: v_costs, cars_latest; the cost views say/);
});

// protects: a BigQuery journal that gets turn_usage or its view only from a person's setup.sh, or the table without its partition and clustering
test('[1752-a48497] against a stand-in BigQuery, the activation creates turn_usage, partitioned and clustered as setup.sh says, then turn_usage_latest', async () => {
  const tables = dataset();
  delete tables.turn_usage;
  const fake = fakeTables(tables);
  const made = await installTables({ env: on(tmp('home')), token: 't', fetchImpl: withRows(fake, { [IDENTITY]: [identity()] }).fetchImpl, log: () => {} });
  assert.equal(made.ok, true, made.left.join('\n'));
  assert.deepEqual(fake.writes().map((w) => [w.method, w.table]), [['POST', 'turn_usage']]);
  const [body] = fake.writes().map((w) => w.body);
  assert.deepEqual([body.timePartitioning, body.clustering.fields, body.description, body.schema.fields], [{ type: 'DAY', field: 'recorded_at' }, ['car_issue', 'execution'], tableDescriptions().get('turn_usage'), tableSchema('turn_usage')]);
  assert.deepEqual(body.schema.fields.filter((f) => f.name === 'pr').map((f) => f.mode), ['NULLABLE'], 'a turn needs no PR');

  const views = await viewsOf(fake, { names: ['car_costs_latest', 'turn_usage_latest'] });
  assert.equal(views.ok, true, views.left.join('\n'));
  assert.deepEqual(fake.writes('POST').map((w) => w.table).slice(1), ['car_costs_latest', 'turn_usage_latest']);
  assert.match(fake.tables.turn_usage_latest.view.query, /PARTITION BY COALESCE\(repo, '[^']+'\), car_issue, execution, turn ORDER BY recorded_at DESC\) AS rn\s+FROM `example-project\.example_dataset\.turn_usage`/);
  assert.deepEqual(fake.tables.turn_usage_latest.labels, { rt_version: '0_7_24' });
});

// protects: a BigQuery journal that gets locked_tests or its view only from a person's setup.sh, or a view that folds a none answer into a file's row
test('[1740-be1dcf] against a stand-in BigQuery, the activation creates locked_tests, partitioned and clustered as setup.sh says, then locked_tests_latest', async () => {
  const tables = dataset();
  delete tables.locked_tests;
  const fake = fakeTables(tables);
  const made = await installTables({ env: on(tmp('home')), token: 't', fetchImpl: withRows(fake, { [IDENTITY]: [identity()] }).fetchImpl, log: () => {} });
  assert.equal(made.ok, true, made.left.join('\n'));
  assert.deepEqual(fake.writes().map((w) => [w.method, w.table]), [['POST', 'locked_tests']]);
  const [body] = fake.writes().map((w) => w.body);
  assert.deepEqual([body.timePartitioning, body.clustering.fields, body.description, body.schema.fields], [{ type: 'DAY', field: 'recorded_at' }, ['car_issue', 'revision'], tableDescriptions().get('locked_tests'), tableSchema('locked_tests')]);
  assert.deepEqual(body.schema.fields.filter((f) => ['pr', 'path', 'author'].includes(f.name)).map((f) => f.mode), ['NULLABLE', 'NULLABLE', 'NULLABLE'], 'a none answer has no file and may have no author');

  const views = await viewsOf(fake, { names: ['turn_usage_latest', 'locked_tests_latest'] });
  assert.equal(views.ok, true, views.left.join('\n'));
  assert.deepEqual(fake.writes('POST').map((w) => w.table).slice(1), ['turn_usage_latest', 'locked_tests_latest']);
  assert.match(fake.tables.locked_tests_latest.view.query, /PARTITION BY COALESCE\(repo, '[^']+'\), car_issue, revision, IFNULL\(path, ''\) ORDER BY recorded_at DESC\) AS rn\s+FROM `example-project\.example_dataset\.locked_tests`/);
  assert.deepEqual(fake.tables.locked_tests_latest.labels, { rt_version: '0_7_24' });
});

// protects: an older installer overwriting a newer one's view from an ownership read made before the newer one's write
test("#932 two installers interleaved, both reading the older label: the older one's write is refused, it reads again and keeps the newer view", async () => {
  const fake = fakeTables({ cars_latest: view('SELECT 0.7.22', { rt_version: '0_7_22' }) });
  const read = fake.tables.cars_latest.etag;
  let blocked;
  let release;
  const reading = new Promise((resolve) => (blocked = resolve));
  const newerDone = new Promise((resolve) => (release = resolve));
  let held = false;
  const late = async (url, init = {}) => {
    if ((init.method ?? 'GET') !== 'GET' && !held) {
      held = true;
      blocked();
      await newerDone;
    }
    return fake.fetchImpl(url, init);
  };
  const [lines, pauses] = [[], []];
  const names = ['findings_latest', 'cars_latest'];
  const olderRun = viewsOf(fake, { fetchImpl: late, names, log: (l) => lines.push(l), pause: async (ms) => pauses.push(ms) });
  await reading;
  const newer = await viewsOf(fake, { names, version: '0.7.25' });
  release();
  const older = await olderRun;

  assert.deepEqual([newer.ok, newer.did[0]], [true, "the journal's views in `example_dataset`: 2 made, 0 unchanged"]);
  assert.deepEqual(fake.writes().map((w) => [w.method, w.table, w.status]), [['POST', 'findings_latest', 200], ['PATCH', 'cars_latest', 200], ['POST', 'findings_latest', 409], ['PATCH', 'cars_latest', 412]]);
  assert.deepEqual(fake.writes('PATCH').map((w) => w.ifMatch), [read, read], 'both wrote from the same read of the older label');
  assert.deepEqual([older.ok, older.did[0]], [true, "the journal's views in `example_dataset`: 0 made, 0 unchanged; kept, a newer installation's: findings_latest, cars_latest"]);
  for (const name of names) assert.deepEqual(fake.tables[name].labels, { rt_version: '0_7_25' }, name);
  assert.equal(lines.filter((l) => /^WARN {2}view (findings_latest|cars_latest), try 1 of 3: .*: (409|412) .*: another installation wrote it since it was read, so it is read again$/.test(l)).length, 2, lines.join('\n'));
  assert.ok(lines.includes("KEEP  view cars_latest: kept, rt_version 0.7.25, a newer installation's than 0.7.24, read again"), lines.join('\n'));
  assert.deepEqual(pauses, [], 'a lost write is read again at once');
});

// protects: a view's version read wrongly: no VERSION replacing a labelled view, a label that is no version read as one, a changed query of the same version left
test('#932 planView: the label decides, an unknown own version is older than every label, and a table under a view\'s name is refused', () => {
  const at = (labels, query = 'SELECT 1') => ({ type: 'VIEW', fields: [], labels, query, streaming: false, etag: '"e1"' });
  const plan = (live, version = '0.7.24', sql = 'SELECT 1') => planView('v', sql, live, version);
  assert.deepEqual([plan(null).action, plan(null, null).line], ['create', 'view v: created, no rt_version']);
  assert.deepEqual([plan(at({ rt_version: '0_7_24' })).action, plan(at({ rt_version: '0_7_24' }), '0.7.24', 'SELECT 2').line], ['same', 'view v: replaced (its query changed), rt_version 0.7.24']);
  assert.deepEqual([plan(at({ rt_version: '0_10_0' })).action, plan(at({ rt_version: '0_7_100' })).action, plan(at({ rt_version: '0_7_3' })).action], ['keep', 'keep', 'replace']);
  assert.deepEqual([plan(at({ rt_version: 'next' })).line, plan(at({ rt_version: '0_7_1' }), null).action, plan(at({}), null).action], ['view v: replaced (unlabelled), rt_version 0.7.24', 'keep', 'same']);
  const table = plan({ type: 'TABLE', fields: [], labels: {}, query: null, streaming: false, etag: '"e1"' });
  assert.deepEqual([table.action, table.line], ['refuse', 'view v: a TABLE in the journal, not a view']);
  assert.equal(plan(at({ rt_version: '0_7_1' })).etag, '"e1"');
});

// protects: a table in a view's place stopping nothing, or a refusal tried three times
test("#932 a table under a view's name stops the views after it, each named, with no write and no pause", async () => {
  const fake = fakeTables({ cars_latest: { type: 'TABLE', schema: { fields: [] } } });
  const [lines, pauses] = [[], []];
  const r = await viewsOf(fake, { names: ['findings_latest', 'cars_latest', 'v_cars'], log: (l) => lines.push(l), pause: async (ms) => pauses.push(ms) });
  assert.deepEqual([r.ok, r.plan.refused, fake.writes().map((w) => w.table), pauses], [false, ['view cars_latest: a TABLE in the journal, not a view'], ['findings_latest'], []]);
  assert.match(r.left[0], /^the journal's views in `example_dataset`: not made: cars_latest \(view cars_latest: a TABLE in the journal, not a view\), and the 1 after it: once it is fixed: node .*journal-install\.mjs --views cars_latest v_cars, or the next update's machine step$/);
  assert.ok(lines.includes('FAIL  view cars_latest: a TABLE in the journal, not a view'), lines.join('\n'));
});

// protects: a named deployment filing the first deployment's rows under its own repository by making the views
test('#932 a named deployment makes no view while a row of the journal lacks repo, and makes them once none does', async () => {
  const held = fakeTables({}, { unstamped: ['cars', 'test_runs'] });
  const r = await viewsOf(held, { deployment: 'pilot' });
  assert.deepEqual([r.ok, r.refused, held.requests.map((q) => [q.method, q.table])], [true, true, [['GET', IDENTITY], ['POST', null]]], 'whose the views are, one count, and no view read or written');
  assert.deepEqual(r.left, ["the journal's views in `example_dataset`: none made: this deployment names itself (RT_DEPLOYMENT=pilot), and the journal holds rows with no repo (in cars test_runs): the views file them under this checkout's repository, so only the first deployment makes them there (rt#201)"]);
  for (const t of journalTables()) assert.ok(held.requests[1].body.query.includes(`SELECT '${t}' AS t, COUNT(*) AS n FROM \`example-project.example_dataset.${t}\` WHERE repo IS NULL`), t);
  const free = fakeTables({});
  const lines = [];
  const made = await viewsOf(free, { deployment: 'pilot', names: ['cars_latest'], log: (l) => lines.push(l) });
  assert.deepEqual([made.ok, free.writes().map((w) => w.table)], [true, ['cars_latest']]);
  assert.equal(lines[0], "OK    no row of `example_dataset` lacks repo: its views are this deployment's (RT_DEPLOYMENT=pilot)");
});

// protects: a views step that fails on the SQLite journal, a --diff that writes one, a name that is no view
test('#932 the CLI: on the SQLite journal the views are its own open\'s, owned by this version; a name that is no view, or --tables with names, is usage', () => {
  const home = tmp('sqlite-views');
  const env = { ...on(home), RT_GCP_PROJECT: 'none' };
  const cli = (...args) => {
    const r = spawnSync(process.execPath, [TOOL, ...args], { env, encoding: 'utf8' });
    return { code: r.status, out: r.stdout, said: r.status !== 2 && r.stdout.trim() ? JSON.parse(r.stdout.trim().split('\n').at(-1)) : null, err: r.stderr };
  };
  const diff = cli('--views', '--diff');
  assert.deepEqual([diff.code, diff.said.store, fs.existsSync(journalFile(stateRoot(home)))], [0, 'sqlite', false]);
  const made = cli('--views');
  assert.equal(made.code, 0, made.out + made.err);
  assert.deepEqual(made.said.did, [`the journal's views in the SQLite journal: made by the journal's own open, rt_version ${rtVersion()}`]);
  const db = openDatabase(journalFile(stateRoot(home)));
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type = 'view' AND name = 'notifications_latest'").all().map((r) => r.name), ['notifications_latest'], '#1273');
  db.close();
  const typo = cli('--views', 'cars_latest', 'cars_lates');
  assert.deepEqual([typo.code, /^FAIL {2}no view cars_lates among the journal's views/.test(typo.out)], [2, true]);
  for (const args of [['--views', '--tables'], ['--tables', 'cars_latest'], []]) assert.equal(cli(...args).code, 2, args.join(' '));
});

// protects: a journal call after sqliteViews() in the same process meeting the closed database it shares
test("#999 sqliteViews() leaves the process's journal connection open: a later journal call in the same process reads it", () => {
  const journal = pathToFileURL(path.join(path.dirname(TOOL), 'journal.mjs')).href;
  const code = `const j = await import(${JSON.stringify(journal)}); const owner = j.sqliteViews(); const rows = await j.query('SELECT COUNT(*) AS n FROM cars', { token: '' }); console.log(JSON.stringify([owner, String(rows[0].n), j.sqliteViews()]));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...on(tmp('sqlite-open')), RT_GCP_PROJECT: 'none' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.trim()), [rtVersion(), '0', rtVersion()]);
});

const AT_BACKFILL = "the journal's legacy repo backfill in `example_dataset`";

// protects: the legacy rows left NULL, a NULL kept on the identity row that holds the views' guard, a second run's DML, a --diff that writes
test("#941 the first deployment's step records legacy_repo once and sets every NULL repo; a second run sends no UPDATE, and a named deployment's views then pass the guard", async () => {
  const fake = fakeTables(dataset());
  const OTHER = 'example-owner/rational-delivery';
  const journal = withRows(fake, { cars: [{ pr: 1 }, { pr: 2, repo: OTHER }], static_findings: [{ rule: 'a' }, { rule: 'b' }], trains: [{ train_issue: 9, repo: REPO }] });
  const lines = [];
  const run = (o = {}) => installTables({ env: on(tmp('home')), token: 't', fetchImpl: journal.fetchImpl, deployment: null, log: (l) => lines.push(l), ...o });
  await run({ diff: true });
  assert.deepEqual(journal.asked, [], '--diff reads no row and writes none');

  const copy = openDatabase(journalFile(stateRoot(os.homedir())));
  ensureTables(copy);
  for (const t of ['cars', 'static_findings', 'trains']) copy.prepare("INSERT OR REPLACE INTO _synced (tbl, source, bootstrapped_at, watermark) VALUES (?, 'example-project.example_dataset x', 'b', 'w')").run(t);
  const r = await run();
  assert.equal(r.ok, true, r.left.join('\n'));
  assert.deepEqual(copy.prepare('SELECT tbl, bootstrapped_at, watermark FROM _synced ORDER BY tbl').all().map((s) => [s.tbl, s.bootstrapped_at, s.watermark]), [['cars', 'b', null], ['static_findings', 'b', null], ['trains', 'b', 'w']], "#1335: the first deployment's copy of a backfilled table reloads in full");
  assert.ok(lines.includes('OK    the local copy: cars, static_findings loaded in full again at the next pull'), lines.join('\n'));
  assert.deepEqual(journal.rows[IDENTITY].map(({ key, value, repo }) => [key, value, repo]), [[LEGACY_KEY, REPO, REPO]]);
  assert.deepEqual([journal.updated(), journal.rows.cars.map((row) => row.repo)], [['cars', 'static_findings'], [REPO, OTHER]]);
  assert.equal(r.did.at(-1), `${AT_BACKFILL}: legacy_repo recorded as ${REPO}; repo set to ${REPO} on 3 rows (cars 1, static_findings 2)`);
  assert.ok(lines.includes(`OK    table static_findings: repo set to ${REPO} on 2 rows`), lines.join('\n'));

  const asked = journal.asked.length;
  const again = await run();
  assert.deepEqual([again.ok, again.did.at(-1), again.left], [true, `${AT_BACKFILL}: no row lacks repo`, []]);
  assert.deepEqual([journal.asked.length - asked, journal.inserts().length, journal.updated().length], [3, 1, 2], 'the identity read, the count and the rulings: no write, no UPDATE');
  const views = await viewsOf(journal, { deployment: 'pilot', names: ['cars_latest'] });
  assert.deepEqual([views.ok, views.left, fake.writes().map((w) => w.table)], [true, [], ['cars_latest']]);
});

// protects: #1020, a named deployment's views filing the first deployment's later NULL-repo rows under its own repository
test("#1020 views made by a named deployment after the backfill file a NULL repo under legacy_repo; with none recorded, under this checkout's", async () => {
  const LEGACY = 'example-owner/first-product';
  const names = ['findings_latest', 'main_commits_latest'];
  const fake = fakeTables(dataset());
  const made = await viewsOf(withRows(fake, { [IDENTITY]: [identity(LEGACY)], cars: [{ pr: 1, repo: LEGACY }] }), { deployment: 'pilot', names });
  assert.deepEqual([made.ok, made.left, fake.writes().map((w) => w.table)], [true, [], names]);
  for (const view of names) {
    assert.match(fake.tables[view].view.query, new RegExp(`COALESCE\\((?:m\\.)?repo, '${LEGACY}'\\)`), view);
    assert.ok(!fake.tables[view].view.query.includes(`'${REPO}'`), `${view}: not this checkout's`);
  }
  const bare = fakeTables({});
  assert.equal((await viewsOf(bare, { deployment: 'pilot', names: ['findings_latest'] })).ok, true);
  assert.ok(bare.tables.findings_latest.view.query.includes(`COALESCE(repo, '${REPO}')`), 'no journal_identity: as before');
  const odd = fakeTables(dataset());
  const refused = await viewsOf(withRows(odd, { [IDENTITY]: [identity("x' OR 1=1 --")] }), { names: ['findings_latest'] });
  assert.deepEqual([refused.ok, odd.writes().length], [false, 0], 'a legacy_repo not owner/name makes no view');
});

// protects: a named deployment recording whose rows carry none, backfilling with its own repository, or sending DML before the first deployment's step
test('#941 a named deployment sends no DML and records nothing while legacy_repo is missing; once recorded, it backfills with the oldest value, not its own', async () => {
  const journal = withRows(fakeTables(dataset()), { cars: [{ pr: 1 }] });
  const named = () => installTables({ env: on(tmp('home')), token: 't', fetchImpl: journal.fetchImpl, deployment: 'pilot', log: () => {} });
  const waiting = await named();
  assert.deepEqual([waiting.ok, waiting.did.at(-1), waiting.left], [true, `${AT_BACKFILL}: waiting for the first deployment's machine step, which records whose rows carry no repo`, []]);
  assert.deepEqual([journal.asked.length, journal.inserts(), journal.updated()], [2, [], []], 'the identity read and the rulings alone');

  journal.rows[IDENTITY] = [identity('example-owner/later', '2026-11-12T00:00:00.000Z'), identity('example-owner/acme')];
  const r = await named();
  assert.deepEqual([r.ok, journal.updated(), journal.rows.cars[0].repo, journal.inserts()], [true, ['cars'], 'example-owner/acme', []]);
});

// protects: an UPDATE sent into BigQuery's streaming buffer, the buffer's refusal read as a failure, a 403 that fails the step or is tried on every table after it
test('#941 a table with a streaming buffer is skipped and named, an UPDATE refused for the buffer is the same skip, and a 403 is one left line that stops the rest', async () => {
  const fake = fakeTables(dataset());
  fake.tables.cars.streamingBuffer = { estimatedRows: '4' };
  const nulls = Object.fromEntries(['cars', 'findings', 'gate_runs', 'trains'].map((t) => [t, [{ n: 1 }]]));
  const refuse = {
    findings: [400, 'UPDATE or DELETE statement over table example-project.example_dataset.findings would affect rows in the streaming buffer, which is not supported'],
    gate_runs: [403, 'Access Denied: Table example-project:example_dataset.gate_runs: User does not have bigquery.tables.updateData permission'],
  };
  const journal = withRows(fake, { [IDENTITY]: [identity()], ...nulls }, { refuse });
  const lines = [];
  const r = await backfillRepo({ token: 't', fetchImpl: journal.fetchImpl, deployment: 'pilot', log: (l) => lines.push(l) });
  assert.deepEqual([r.ok, r.did, journal.updated()], [false, [], ['findings', 'gate_runs']], 'no UPDATE for the buffered table, none after the refusal');
  assert.equal(r.left.length, 2, r.left.join('\n'));
  assert.match(r.left[0], /^the journal's legacy repo backfill in `example_dataset`: skipped cars, findings, whose streamed rows BigQuery still buffers, where no UPDATE may touch them: the next update's machine step tries again, or node .*journal-install\.mjs --tables$/);
  assert.match(r.left[1], /^the journal's legacy repo backfill in `example_dataset`: not applied to gate_runs \(query: 403 Access Denied: .*\), nor to the 1 after it: once it is fixed: node .*journal-install\.mjs --tables, or the next update's machine step$/);
  assert.ok(lines.includes('SKIP  table cars: a streaming buffer holds rows of it, which no UPDATE may touch; the next step tries again'), lines.join('\n'));
  assert.deepEqual(Object.values(journal.rows).flat().filter((row) => row.repo == null).length, 4, 'no row changed');
});
