import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config, renderTemplate } from '../../lib/config.mjs';
import { OLD_PRODUCTION, PRODUCTION_MARK } from '../../lib/product.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { bqIso } from '../../lib/time.mjs';
import { loadReleaseFiles } from '../../train/release-files.mjs';
import { GATE_RUNS_CASE, LATEST_CASE, LATEST_FINDING_COLUMNS, latestRow, latestWant } from '../../quality/check-views.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import * as bench from '../../quality/bench/heavy-views.mjs';
import { dryRun, insertRows, query, readyJournal } from '../../quality/sqlite-journal.mjs';
import { tableSchema } from '../../quality/sqlite-schema.mjs';
import { BIGQUERY_READS, QUERIES } from '../../quality/check-views/queries.mjs';
import { checkReads } from '../../quality/sqlite-reads.mjs';
import { BIGQUERY_ONLY, cachedText, checkTwins, rebuildApart, staleTwins, ensureViews, expandTwin, journalStatements, LATEST_TWINS, latestDrift, latestShape, loadTwins, readTwin, rebuildMaterialised, releaseNames, renderTwin, shortHash, VIEWS_DIR } from '../../quality/sqlite-views.mjs';

const T0 = '2026-10-20T10:00:00.000Z';
const T1 = '2026-10-20T11:00:00.000Z';
const VALUE = { STRING: 'k1', INTEGER: 1, INT64: 1, FLOAT: 1.5, NUMERIC: 1, BOOLEAN: true, TIMESTAMP: T0 };
const views = (db) => db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'view' ORDER BY name").all().map((r) => [r.name, r.sql]);
const statements = () => journalStatements().texts.flatMap(([, s]) => s).length;
const tmp = () => fs.mkdtempSync(path.join(os.homedir(), 'rt-217-'));

/** A row of the table with every REQUIRED column filled. */
const rowOf = (table, extra = {}) => Object.fromEntries([...tableSchema(table).filter((f) => f.mode === 'REQUIRED').map((f) => [f.name, VALUE[f.type]]), ...Object.entries(extra)]);

// protects: a generated twin keeping an old write of a key, or filing a row with no repo under another repository
test('each generated twin folds two rows of a key into the newest, keeps another key, and serves a NULL repo as the checkout\'s', () => {
  const generic = Object.entries(LATEST_TWINS).filter(([view]) => view !== 'probe_runs_latest');
  assert.equal(generic.length, 19);
  for (const [view, { table, keys }] of generic) {
    const other = { [keys[0]]: tableSchema(table).find((f) => f.name === keys[0]).type === 'STRING' ? 'k2' : 2 };
    const db = fixtureJournal({ rows: { [table]: [rowOf(table, { recorded_at: T0 }), rowOf(table, { recorded_at: T1 }), rowOf(table, { ...other, recorded_at: T0, repo: 'other/repo' })] } });
    const got = db.query(`SELECT recorded_at, repo FROM ${view} ORDER BY recorded_at DESC`).map((r) => [bqIso(r.recorded_at), r.repo]);
    assert.deepEqual(got, [[T1, config().repo], [T0, 'other/repo']], view);
    db.close();
  }
});

// protects: the three views whose key or order is not the template's plain one answering as BigQuery's do not
test("manual_steps_latest breaks a tie by event_id; probe_runs_latest keeps the pushed row; main_commits_latest reads a NULL path as one key", () => {
  const steps = fixtureJournal({ rows: { manual_steps: ['229:manual:1:open', '229:manual:1:done'].map((id) => rowOf('manual_steps', { event_id: id, step_id: '229:manual:1' })) } });
  assert.deepEqual(steps.query('SELECT event_id FROM manual_steps_latest'), [{ event_id: '229:manual:1:done' }]);
  const probes = fixtureJournal({ rows: { probe_runs: [rowOf('probe_runs', { rt_version: '0.7.10' }), rowOf('probe_runs', { pushed: 'phone', rt_version: '0.7.9' })] } });
  assert.deepEqual(probes.query('SELECT pushed, rt_version FROM probe_runs_latest'), [{ pushed: 'phone', rt_version: '0.7.9' }]);
  const commits = fixtureJournal({ rows: { main_commits: [rowOf('main_commits', { recorded_at: T0 }), rowOf('main_commits', { recorded_at: T1 }), rowOf('main_commits', { path: 'a.mjs' })] } });
  assert.deepEqual(commits.query('SELECT path, recorded_at FROM main_commits_latest ORDER BY path').map((r) => [r.path, bqIso(r.recorded_at)]), [[null, T1], ['a.mjs', T0]]);
  for (const db of [steps, probes, commits]) db.close();
});

// protects: a generated twin's key or order drifting from the BigQuery file it stands for
test('LATEST_TWINS matches each BigQuery file\'s PARTITION BY and ORDER BY, read from quality/views/', () => {
  for (const view of Object.keys(LATEST_TWINS)) {
    const text = fs.readFileSync(path.join(VIEWS_DIR, `${view}.sql`), 'utf8');
    assert.ok(latestShape(text), view);
    assert.equal(latestDrift(view, text), null, view);
  }
  const gate = fs.readFileSync(path.join(VIEWS_DIR, 'gate_runs_latest.sql'), 'utf8');
  assert.match(String(latestDrift('gate_runs_latest', gate.replace('ORDER BY recorded_at DESC', 'ORDER BY recorded_at'))), /"order":"recorded_at"/);
  assert.match(String(latestDrift('gate_runs_latest', gate.replace('WHERE rn = 1', 'WHERE rn = 1 AND verdict IS NOT NULL'))), /no longer the newest-row template/);
});

// protects: a ported view's test reading other figures than check-views.mjs's BigQuery case
test("check-views.mjs's GATE_RUNS_CASE and LATEST_CASE's findings give their want through fixtureJournal", () => {
  const gate = fixtureJournal({ rows: { gate_runs: GATE_RUNS_CASE.rows.map((r) => ({ source: 'gate', ...r })) } });
  const got = gate.query("SELECT run_id, format_timestamp('%Y-%m-%dT%H:%M:%SZ', recorded_at) AS recorded_at, verdict FROM gate_runs_latest ORDER BY run_id");
  assert.deepEqual(got, GATE_RUNS_CASE.want);
  const findings = fixtureJournal({ rows: { findings: LATEST_CASE.findings.map((r) => ({ source: 'car-report', ...r })) } });
  const stamp = (c) => `format_timestamp('%Y-%m-%dT%H:%M:%SZ', ${c}) AS ${c}`;
  const rows = findings.query(`SELECT pr, head, finding_id, ${stamp('recorded_at')}, ${stamp('train_run_at')}, verdict FROM findings_latest ORDER BY pr, head, recorded_at DESC`);
  assert.deepEqual(rows.map((r) => latestRow(r, LATEST_FINDING_COLUMNS)), latestWant()[1]);
  gate.close();
  findings.close();
});

const twin = (name, sql, file = `/twins/${name}.sql`) => readTwin(name, sql, file);

// protects: a journal whose views go stale after a system update, or are made again on every open
test('ensureViews twice changes nothing; a changed twin is in place after the next open; asRows makes a view a table of its rows', () => {
  const db = readyJournal(openDatabase(':memory:'));
  const before = views(db);
  assert.equal(before.length, statements());
  assert.deepEqual(ensureViews(db), []);
  assert.deepEqual(views(db), before);
  const typed = twin('v_typed', '-- bool: fresh\n-- array: names\nCREATE VIEW v_typed AS SELECT run_id, verdict = \'GO\' AS fresh, json_array(verdict) AS names FROM gate_runs_latest');
  const all = [...loadTwins(), typed];
  assert.equal(ensureViews(db, { all }).length, all.length);
  assert.deepEqual(ensureViews(db, { all }), []);
  const changed = twin('v_typed', typed.sql.replace("'GO'", "'WAIT'"));
  assert.equal(ensureViews(db, { all: [...loadTwins(), changed] }).length, all.length);
  assert.match(String(views(db).find(([name]) => name === 'v_typed')?.[1]), /'WAIT'/);
  const held = views(db);
  assert.throws(() => ensureViews(db, { all: [...loadTwins(), twin('v_bad', 'CREATE VIEW v_bad AS SELEC 1')] }), /views-sqlite\/v_bad\.sql: .*syntax error/);
  assert.deepEqual(views(db), held, 'a broken twin leaves the views as they were');
  db.prepare('INSERT INTO gate_runs (run_id, recorded_at, source, verdict) VALUES (?, ?, ?, ?)').run('r1', 1, 'gate', 'WAIT');
  assert.deepEqual(query('SELECT * FROM v_typed', { db }), [{ run_id: 'r1', fresh: 'true', names: [{ v: 'WAIT' }] }]);
  const fixture = fixtureJournal({ asRows: { gate_runs_latest: [{ run_id: 'r9', recorded_at: T1, verdict: 'GO', weekly_ignored: false }] } });
  assert.deepEqual(fixture.query('SELECT run_id, recorded_at, weekly_ignored, repo FROM gate_runs_latest'), [{ run_id: 'r9', recorded_at: String(Date.parse(T1) / 1000), weekly_ignored: 'false', repo: null }]);
  fixture.close();
  const file = path.join(tmp(), 'journal.db');
  readyJournal(openDatabase(file)).exec("DROP VIEW gate_runs_latest; UPDATE _meta SET value = 'an older system' WHERE key = 'views'");
  const open = `import { openDatabase } from './lib/sqlite.mjs'; import { readyJournal } from './quality/sqlite-journal.mjs'; console.log(readyJournal(openDatabase(${JSON.stringify(file)})).prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'view'").get().n);`;
  const next = spawnSync(process.execPath, ['--input-type=module', '-e', open], { cwd: systemRoot(), encoding: 'utf8' });
  assert.equal(next.stdout.trim(), String(statements()), next.stderr);
});

// protects: [2600-15b410] a broken or stale twin passing the offline check, or the check's command answering otherwise than it prints
test('--check fails a twin with a syntax error or a stale hash, naming it, and notes a BigQuery view with none', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'v_one.sql'), 'CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_one` AS SELECT 1 AS x\n');
  fs.writeFileSync(path.join(dir, 'v_two.sql'), 'CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_two` AS SELECT 2 AS x\n');
  fs.writeFileSync(path.join(dir, 'v_three.sql'), 'CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_three` AS SELECT 3 AS x\n');
  const head = (name) => `-- twin of quality/views/${name}.sql ${shortHash(fs.readFileSync(path.join(dir, `${name}.sql`)))}\n`;
  const lines = [];
  const all = [
    twin('v_one', `${head('v_one')}CREATE VIEW v_one AS SELECT 1 AS x`),
    twin('v_two', `${head('v_two')}CREATE VIEW v_two AS SELEC 2 AS x`),
    twin('v_three', '-- twin of quality/views/v_three.sql 000000000000\nCREATE VIEW v_three AS SELECT 3 AS x'),
    twin('_v_one_part', '-- helper of v_one\nCREATE VIEW _v_one_part AS SELECT x FROM v_one'),
  ];
  assert.equal(checkTwins({ all, views: dir, log: (l) => lines.push(l) }), 2);
  assert.deepEqual(lines.map((l) => l.replace(/: .*/, '')), ['OK    view v_one', 'FAIL  view v_two', 'FAIL  view v_three', 'OK    view _v_one_part']);
  assert.match(lines[1], /syntax error/);
  assert.match(lines[2], /quality\/views\/v_three\.sql changed/);
  lines.length = 0;
  assert.equal(checkTwins({ all: all.slice(0, 1), views: dir, log: (l) => lines.push(l) }), 0);
  assert.deepEqual(lines.slice(1), ['NOTE  view v_three: no SQLite twin yet', 'NOTE  view v_two: no SQLite twin yet']);
  const run = (flag) => spawnSync(process.execPath, ['quality/sqlite-views.mjs', flag], { cwd: systemRoot(), encoding: 'utf8' });
  const check = run('--check');
  assert.equal(check.status, 0, check.stdout);
  assert.equal(check.stdout.match(/^OK {4}view /gm)?.length, loadTwins().length);
  const list = run('--list').stdout;
  assert.match(list, /^TWIN {2}gate_runs_latest \(generated, LATEST_TWINS\)$/m);
  const helpers = loadTwins().filter((t) => t.helper).map((t) => t.name);
  assert.deepEqual(list.trim().split('\n').map((l) => l.split(/\s+/)[1]), [...fs.readdirSync(VIEWS_DIR).map((f) => f.replace(/\.sql$/, '')), ...helpers].sort());
  assert.match(list, /^HELP {2}_scorecard_cars \(helper of v_train_scorecard\)$/m);
  assert.equal(run('--nope').status, 2);
});

// protects: a twin writing one of the first product's values, or a deployment's twin reading another's zone or files
test('each expansion: columns, time_zone, release_files, old_live_project and production_mark; no {{project}} in a twin', () => {
  const names = tableSchema('gate_runs').map((f) => f.name).filter((n) => !['repo', 'rt_version'].includes(n));
  assert.equal(expandTwin('{{columns:gate_runs -repo -rt_version @g}}'), names.map((n) => `g."${n}"`).join(', '));
  assert.throws(() => expandTwin('{{columns:gate_runs -nope}}'), /nope is not a column of gate_runs/);
  const zone = process.env.RT_TIME_ZONE;
  process.env.RT_TIME_ZONE = 'Europe/Berlin';
  try {
    const db = readyJournal(openDatabase(':memory:'));
    const sql = expandTwin("SELECT date_tz(unix_seconds, '{{time_zone}}') AS day FROM (SELECT ? AS unix_seconds)");
    assert.equal(db.prepare(sql).get(Date.parse('2026-10-20T22:30:00Z') / 1000).day, '2026-10-21', "22:30 UTC is the next day in Berlin, as BigQuery's DATE(ts, 'Europe/Berlin') reads it");
  } finally {
    if (zone === undefined) delete process.env.RT_TIME_ZONE;
    else process.env.RT_TIME_ZONE = zone;
  }
  const railgun = fs.readFileSync(path.join(VIEWS_DIR, 'railgun_lines.sql'), 'utf8');
  assert.ok(railgun.includes('(^|/)({{release_files}}|'), 'the BigQuery view names the release files as its twin does (#1973)');
  assert.ok(renderTemplate(railgun, config(), { fact: () => null }).includes(`(^|/)(${releaseNames(loadReleaseFiles({ fact: () => null }))}|`), "the first product's release files give the BigQuery view's old text");
  assert.equal(releaseNames(loadReleaseFiles({ fact: (k) => ({ versionFile: 'none', notesChangelog: 'NOTES.md', notesClient: 'none', notesGenerate: 'none' })[k] ?? null })), 'NOTES\\.md');
  const live = "detail = '{{old_live_project}}' OR ENDS_WITH(detail, '{{production_mark}}')";
  assert.equal(expandTwin(live), `detail = '${OLD_PRODUCTION.project}' OR ENDS_WITH(detail, '${PRODUCTION_MARK}')`);
  assert.ok(fs.readFileSync(path.join(VIEWS_DIR, 'v_cars.sql'), 'utf8').includes(expandTwin(live)));
  assert.throws(() => renderTwin(twin('v_x', 'CREATE VIEW v_x AS SELECT * FROM `{{project}}.{{dataset}}.cars`')), /one database file is the whole dataset/);
});

/** Six rows per table, two of each key, the newer holding true, false and NULL, a list and an empty one; text that reads as a number. @param {string} table */
const pairs = (table) =>
  Array.from({ length: 6 }, (_, i) => {
    const [p, newer] = [Math.floor(i / 2), i % 2 === 1];
    /** @param {{ name: string, type: string, mode?: string }} f */
    const value = (f) => {
      if (f.mode === 'REPEATED') return newer ? [['a', 'b'], [], ['c']][p] : ['z'];
      if (f.name === 'repo') return null;
      return { BOOL: newer ? [true, false, null][p] : [false, true, true][p], BOOLEAN: newer ? [true, false, null][p] : [false, true, true][p], STRING: `0${p}7`, INTEGER: p + 1, INT64: p + 1, FLOAT: p + 0.5, FLOAT64: p + 0.5, NUMERIC: p, TIMESTAMP: newer ? T1 : T0 }[f.type];
    };
    return Object.fromEntries(tableSchema(table).map((f) => [f.name, value(f) ?? (f.mode === 'REQUIRED' ? true : null)]));
  });

/** A journal holding pairs() in every table under a materialised twin. */
function pairedJournal() {
  const db = readyJournal(openDatabase(':memory:'));
  let n = 0;
  for (const table of new Set(journalStatements().plans.flatMap((p) => p.sources))) insertRows(table, pairs(table), { idOf: () => String((n += 1)), db });
  return db;
}
const sorted = (/** @type {Record<string, unknown>[]} */ rows) => rows.map((r) => JSON.stringify(r)).sort();
/** @param {import('node:sqlite').DatabaseSync} db */
const rebuilt = (db) => {
  db.exec('BEGIN IMMEDIATE');
  const names = rebuildMaterialised(db);
  db.exec('COMMIT');
  return names;
};

// protects: a materialised twin answering otherwise than its own SQL, a boolean or a list decoded otherwise (the grill of #1600)
test("every materialised twin's table answers its view's rows through the journal's query API, true, false, NULL and lists included", () => {
  const db = pairedJournal();
  const { plans } = journalStatements();
  assert.ok(['cars_latest', 'car_events_latest', 'v_railgun', 'v_trains'].every((name) => plans.some((p) => p.name === name)));
  const live = new Map(plans.map((p) => [p.name, query(`SELECT * FROM ${p.name}`, { db })]));
  assert.deepEqual(rebuilt(db), plans.map((p) => p.name));
  assert.deepEqual(rebuilt(db), [], 'current: nothing to rebuild');
  for (const { name } of plans) {
    assert.equal(local(db, `SELECT COUNT(*) AS n FROM mv_${name}`), live.get(name)?.length, name);
    assert.deepEqual(sorted(query(`SELECT * FROM ${name}`, { db })), sorted(/** @type {Record<string, unknown>[]} */ (live.get(name))), name);
  }
  const cars = query('SELECT pr, set_size_captured FROM cars_latest ORDER BY pr', { db });
  assert.ok(cars.length >= 2);
  const decoded = sorted(plans.flatMap((p) => query(`SELECT * FROM ${p.name}`, { db }))).join('\n');
  for (const v of ['"true"', '"false"', 'null', '[{"v":"a"},{"v":"b"}]', '[]']) assert.ok(decoded.includes(v), v);
  db.close();
});

const local = (/** @type {import('node:sqlite').DatabaseSync} */ db, /** @type {string} */ sql) => Number(Object.values(/** @type {object} */ (db.prepare(sql).get()))[0]);

// protects: an upgrade that changes a twin's SQL or its columns leaving the old version's rows current (the grill of #1600)
test('an upgrade that changes a materialised twin and its columns, no source row changed: read live until the refresh, then from the new table', () => {
  const db = pairedJournal();
  rebuilt(db);
  const added = loadTwins().map((t) => (t.name === 'cars_latest' ? readTwin(t.name, t.sql.replace('  c.repo_key AS repo\n', '  c.repo_key AS repo,\n  7 AS added\n'), t.file) : t));
  assert.notDeepEqual(added, loadTwins());
  assert.ok(ensureViews(db, { all: added }).includes('cars_latest'));
  assert.deepEqual([local(db, "SELECT COUNT(*) FROM _mv WHERE gen IS NOT NULL"), local(db, 'SELECT COUNT(*) FROM mv_cars_latest')], [0, 0], 'none current, in the same transaction as the views');
  assert.ok(db.prepare('SELECT * FROM mv_cars_latest LIMIT 0').columns().some((c) => c.name === 'added'));
  const want = query('SELECT pr, added FROM cars_latest ORDER BY pr', { db });
  assert.ok(want.length >= 2 && want.every((r) => r.added === '7'));
  assert.ok(rebuilt(db).includes('car_events_latest'), 'a twin over the changed one is rebuilt too');
  assert.deepEqual(query('SELECT pr, added FROM cars_latest ORDER BY pr', { db }), want);
  assert.equal(local(db, 'SELECT COUNT(*) FROM mv_cars_latest'), want.length);
  assert.throws(() => ensureViews(db, { materialised: { v_railgun_weeks: ['repo'] } }), /v_railgun_weeks: a materialised twin never reads the clock/);
  assert.throws(() => ensureViews(db, { materialised: { v_cars: ['repo', 'pr'] } }), /v_cars: a materialised twin reads tables and materialised twins only, and car_costs_latest, car_events_latest, cars_latest, review_runs_latest, test_runs_cars is neither/);
  db.close();
});

// protects: a cached form answering otherwise than its twin read live, taken over a stale twin, or compiling the live tree (#1602)
test('each cached form answers its twin read live; a read takes it only while every materialised twin under it is current', () => {
  const db = pairedJournal();
  const names = journalStatements().cached.filter((c) => c.cached === `${c.name}__cached`).map((c) => c.name);
  assert.ok(['v_train_scorecard', 'v_railgun_trains', '_scorecard_probe_window', '_scorecard_reliability'].every((n) => names.includes(n)));
  const live = new Map(names.map((n) => [n, query(`SELECT * FROM ${n}`, { db })]));
  const read = 'SELECT s.train_issue FROM v_train_scorecard AS s JOIN _scorecard_reliability USING (repo, train_issue)';
  assert.equal(cachedText(db, read), read, 'nothing built: nothing current');
  rebuilt(db);
  assert.equal(cachedText(db, read), 'SELECT s.train_issue FROM v_train_scorecard__cached AS s JOIN _scorecard_reliability__cached AS _scorecard_reliability USING (repo, train_issue)');
  for (const n of names) assert.deepEqual(sorted(query(`SELECT * FROM ${n}`, { db })), sorted(/** @type {Record<string, unknown>[]} */ (live.get(n))), n);
  const plan = (/** @type {string} */ view) => db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM ${view}`).all().length;
  assert.ok(plan('v_train_scorecard__cached') * 20 < plan('v_train_scorecard'), 'the cached form compiles no live branch');
  const shadow = 'WITH car_costs_latest AS (SELECT * FROM main.car_costs_latest WHERE pr = 1) SELECT pr FROM car_costs_latest';
  assert.equal(cachedText(db, shadow), shadow, "a query's own CTE keeps its name");
  insertRows('cars', [pairs('cars')[0]], { idOf: () => 'one more', db });
  assert.equal(cachedText(db, read), 'SELECT s.train_issue FROM v_train_scorecard AS s JOIN _scorecard_reliability__cached AS _scorecard_reliability USING (repo, train_issue)', 'cars is under the scorecard, not under train_events_latest');
  db.close();
});

// protects: a written journal's rebuild putting rows of the old SQL in place after an upgrade remade the twin (#1602)
test("a rebuild computed outside the write lock is put in place only while the twin's fingerprint, sources and generations are those it read", () => {
  const db = pairedJournal();
  rebuilt(db);
  insertRows('cars', [pairs('cars')[0]], { idOf: () => 'one more', db });
  const added = loadTwins().map((t) => (t.name === 'cars_latest' ? readTwin(t.name, t.sql.replace('  c.repo_key AS repo\n', '  c.repo_key AS repo,\n  7 AS added\n'), t.file) : t));
  const swapped = (/** @type {() => string[]} */ swap) => {
    db.exec('BEGIN IMMEDIATE');
    const out = swap();
    db.exec('COMMIT');
    return out;
  };
  assert.deepEqual(rebuildApart(db, 'cars_latest', (swap) => (ensureViews(db, { all: added }), swapped(swap))), [], 'upgraded in between: nothing put');
  assert.ok(staleTwins(db).includes('cars_latest'));
  assert.deepEqual(rebuildApart(db, 'cars_latest', swapped), ['cars_latest']);
  assert.ok(query('SELECT added FROM mv_cars_latest', { db }).every((r) => r.added === '7'));
  db.close();
});

// protects: a clock-dependent figure frozen by a cache, directly or through a helper over the probe window (the grill of #1602)
test('the seven-day probe window closes with no row written while the scorecard reads its cached form; no twin over the clock is materialised', () => {
  const db = pairedJournal();
  rebuilt(db);
  const released = Date.now() / 1000 - 7 * 86400 + 3;
  db.prepare('INSERT INTO mv_v_trains (repo, train_issue, started_at, cars, merged, released_once, release_live_at) VALUES (?, 1602, ?, 1, 1, 1, ?)').run(config().repo, released - 3600, released);
  for (const at of [released - 60, released + 1]) insertRows('probe_runs', [{ recorded_at: at, target: 'app', ok: true, latency_ms: 100 }], { idOf: () => String(at), db });
  const read = 'SELECT prod_availability_state FROM v_train_scorecard WHERE train_issue = 1602';
  assert.match(cachedText(db, read), /v_train_scorecard__cached/);
  assert.deepEqual(query(read, { db }), [{ prod_availability_state: 'window open' }]);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, (released + 7 * 86400 + 0.5) * 1000 - Date.now());
  assert.match(cachedText(db, read), /v_train_scorecard__cached/, 'no row written: still current');
  assert.deepEqual(query(read, { db }), [{ prod_availability_state: 'partly watched' }]);
  const watch = twin('_watch', '-- helper of v_train_scorecard\nCREATE VIEW _watch AS SELECT repo, train_issue, open FROM _scorecard_probe_window');
  const all = [...loadTwins(), watch];
  assert.throws(() => journalStatements(all, { _watch: ['repo'], _scorecard_probe_window: ['repo'] }), /_scorecard_probe_window: a materialised twin never reads the clock/);
  assert.throws(() => journalStatements(all, { _watch: ['repo'] }), /_watch: a materialised twin reads tables and materialised twins only, and _scorecard_probe_window is neither/);
  db.close();
});

// protects: the bench breaking unseen between the measures a car posts (#1600)
test('the heavy-views bench reads each twin under a view on a copy of a fixture journal, a line each, and leaves the journal as it was', async () => {
  const file = path.join(tmp(), 'journal.db');
  const db = readyJournal(openDatabase(file));
  insertRows('cars', pairs('cars'), { idOf: (r) => `${r.pr}:${r.recorded_at}`, db });
  rebuilt(db);
  const before = fs.statSync(file).mtimeMs;
  const lines = [];
  assert.equal(await bench.main(['--file', file, '--views', 'v_railgun_trains', '--s', '60'], { log: (l) => lines.push(l) }), 0);
  assert.match(lines[0], /^BUILT [1-9]\d* materialised twins in [\d.]+ s/, 'the copy of a journal whose twins are current rebuilds them all');
  const views = bench.benchViews(['v_railgun_trains']);
  assert.ok(views.length > 3 && views.at(-1) === 'v_railgun_trains');
  assert.deepEqual(lines.slice(1).map((l) => l.split(/\s+/)[0]), views);
  assert.ok(lines.slice(1).every((l) => / rows {2}\d+ scans with no index$/.test(l)), lines.join('\n'));
  assert.equal(fs.statSync(file).mtimeMs, before);
  const one = bench.readView({ file, view: 'cars_latest' });
  assert.deepEqual([one.view, one.rows, Array.isArray(one.scans)], ['cars_latest', 3, true]);
  assert.equal(await bench.main(['--mb', 'x'], { log: () => {} }), 2);
});

// protects: a read of a view not ported yet failing as a malformed query instead of saying what is missing
test('a query on a BigQuery-only view says why; on SQLite check-views.mjs points to the offline check', () => {
  const db = fixtureJournal();
  const twinned = new Set(loadTwins().map((t) => t.name));
  const bare = fs.readdirSync(VIEWS_DIR).map((f) => f.replace(/\.sql$/, '')).find((v) => !twinned.has(v));
  const why = `${bare} is BigQuery's only: ${BIGQUERY_ONLY[bare]}`;
  assert.throws(() => db.query(`SELECT * FROM ${bare}`), { message: why });
  assert.throws(() => dryRun(`SELECT * FROM \`{{project}}.{{dataset}}.${bare}\``, { db: readyJournal(openDatabase(':memory:')) }), { message: why });
  assert.throws(() => db.query('SELECT * FROM no_such_thing'), /SQLite cannot read it \(no such table: no_such_thing\)/);
  db.close();
  const check = spawnSync(process.execPath, ['quality/check-views.mjs'], { cwd: systemRoot(), encoding: 'utf8', env: { ...process.env, RT_GCP_PROJECT: 'none' } });
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /^NOTE {2}this journal is SQLite \(RT_GCP_PROJECT=none\).*sqlite-views\.mjs --check$/m);
});

// protects: a report's read SQLite refuses passing --check, which held the views alone (#2111)
test('[2111-6e1451] --check prints OK, FAIL or SKIP per registered read, a SKIP with its reason, and fails on a refused read', async () => {
  const lines = [];
  const refused = await checkReads({ log: (l) => lines.push(l), prepare: (sql) => {
    if ((typeof sql === 'string' ? sql : sql.sqlite).includes('v_cars')) throw new Error('VIEWs and/or subqueries nested too deep');
  } });
  assert.equal(lines.length, QUERIES.length);
  assert.ok(refused > 0 && refused === lines.filter((l) => l.startsWith('FAIL  read ')).length);
  assert.ok(lines.includes('FAIL  read quality/railgun-report.mjs carQualitySql: VIEWs and/or subqueries nested too deep'), lines.join('\n'));
  assert.ok(lines.includes('OK    read train/ingest.mjs latestSql'), lines.join('\n'));
  assert.ok(lines.includes(`SKIP  read quality/replay-selection.mjs redRunsSql: ${BIGQUERY_READS['quality/replay-selection.mjs redRunsSql']}`), lines.join('\n'));
  lines.length = 0;
  assert.equal(await checkReads({ log: (l) => lines.push(l) }), 0, lines.join('\n'));
  assert.deepEqual(lines.filter((l) => l.startsWith('SKIP')).map((l) => l.split(' ').slice(3, 5).join(' ').replace(/:$/, '')), Object.keys(BIGQUERY_READS));
  assert.match(spawnSync(process.execPath, ['quality/sqlite-views.mjs', '--check'], { cwd: systemRoot(), encoding: 'utf8' }).stdout, /^OK {4}read quality\/railgun-report\.mjs carsSql$/m);
});

// protects: a BigQuery-only read that gained a SQLite form (#2114's coupling reads) never probed, or a pair's SQLite text lost to binding
test("each BigQuery-only read still fails on SQLite, and a bound pair keeps its SQLite text", async () => {
  const db = readyJournal(openDatabase(':memory:'));
  for (const key of Object.keys(BIGQUERY_READS)) {
    const q = QUERIES.find((r) => `${r.file} ${r.name}` === key);
    assert.ok(q, `${key} is registered`);
    const texts = [await q.sql(Object.fromEntries(fs.readdirSync(VIEWS_DIR).map((f) => [f.replace(/\.sql$/, ''), fs.readFileSync(path.join(VIEWS_DIR, f), 'utf8')])))].flat();
    assert.ok(texts.some((t) => { try { dryRun(t, { db }); return false; } catch { return true; } }), `${key} prepares on SQLite now: take it off BIGQUERY_READS`);
  }
  db.close();
  const inbox = await QUERIES.find((q) => q.name === 'inboxNamesSql').sql({});
  assert.match(inbox.sqlite, /'a\.json'/);
  assert.match(inbox.bigquery, /'a\.json'/);
  assert.notEqual(inbox.sqlite, inbox.bigquery);
});
