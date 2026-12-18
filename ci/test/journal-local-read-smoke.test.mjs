// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { recordInstall, stateDir } from '../../lib/files.mjs';
import { TEST_REAL_HOME } from '../../lib/settings.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { MIGRATIONS } from '../../lib/update-migrations.mjs';
import { pullReady } from '../../quality/journal.mjs';
import { pulledTables } from '../../quality/sqlite-schema.mjs';
import { keyOfLine, recordIn, scheduleVerdict, targetsOn } from '../../train/journal-pull-schedule.mjs';
import { lineView } from '../../train/ops/core/model.mjs';
import { MACHINE } from '../../train/update-migrate.mjs';
import { cloud } from './fixtures/bigquery-journal.mjs';

// Step 2 of #1331 is not here (the cloud inbox, the station the one writer, BigQuery the sink), nor production's query cost.
const ROOT = systemRoot();
const here = path.dirname(fileURLToPath(import.meta.url));
const KEY = 'example-project.example_dataset';
const LIMIT_MS = 120_000;
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1341-')));
const HOME = path.join(dir, 'home');
const [CLOUD, BQ_LOG, TAB, CRONTAB, ANSWERS, BIN, BOX, GITHUB, GH_LOG, STUB_LOG] = ['cloud.db', 'bq.log', 'tab', 'crontab', 'answers', 'bin', 'inbox', 'github.json', 'gh.log', 'stub.log'].map((n) => path.join(dir, n));
const ID = /** @type {const} */ ({ fresh: '1a2b3c4d', upgraded: '5e6f7a8b', local: '9c0d1e2f' });
/** @typedef {keyof typeof ID} Deployment */
const ids = { ...ID };
const stampOf = (/** @type {Deployment} */ d) => `example-owner/${d}@${ids[d]}`;
const sourceOf = (/** @type {Deployment} */ d) => `${KEY} ${stampOf(d)}`;
const fileOf = (/** @type {Deployment} */ d) => path.join(stateDir(HOME, d), 'journal.db');
const ago = (/** @type {number} */ minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const [FRESH_TRAIN, UPGRADED_TRAIN, LOCAL_TRAIN] = [9600, 9700, 9800];

const bq = cloud({}, { file: CLOUD });
const trainRow = (/** @type {Deployment} */ d, /** @type {number} */ n, /** @type {string} */ state, /** @type {number} */ minutes) => ({ event_id: `${d}:${state}`, train_issue: n, recorded_at: ago(minutes), state, kind: 'standard', short_name: 'Smoke', version: '0.9.1', repo: stampOf(d) });
const carRow = (/** @type {Deployment} */ d, /** @type {number} */ n) => ({ pr: n + 12, recorded_at: ago(50), car_issue: n + 11, train_issue: n, state: 'OPEN', branch: `feat/${n + 11}-smoke`, repo: stampOf(d) });

const BODY = (/** @type {number} */ n) => ['**Kind:** standard', '**Short name:** Smoke', '**Version:** 0.9.1', '**State:** running', '**Manual:** none', '', '| # | car | depends on | touches | lane | status |', '|---|---|---|---|---|---|', `| 1 | #${n + 11}: one | — | \`a.mjs\` | A | ⏳ |`].join('\n');

/** @param {Deployment} d @param {Record<string, string>} [extra] */
function envOf(d, extra = {}) {
  /** @type {Record<string, string>} */
  const env = {
    ...process.env, HOME, [TEST_REAL_HOME]: HOME, RT_DEPLOYMENT: d, RT_REPO_NAME: d, RT_GCP_PROJECT: d === 'local' ? 'none' : 'example-project', RT_BOARD_NUMBER: 'none', RT_QUALITY_OFF: '0',
    PATH: `${BIN}${path.delimiter}${process.env.PATH}`, RT_STUB_ANSWERS: ANSWERS, RT_STUB_LOG: STUB_LOG, SMOKE_GITHUB: GITHUB, SMOKE_GH_LOG: GH_LOG, RT_INBOX: `folder:${BOX}`,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(path.join(here, 'fixtures', 'bigquery-journal.mjs')).href}`.trim(), BQ_JOURNAL_FILE: CLOUD, BQ_JOURNAL_LOG: BQ_LOG,
    DISPATCH_CRONTAB: CRONTAB, RT_PLATFORM_STANDIN: 'linux', GATE_LEFT_PCT: '80', GATE_LOADAVG: '0.01 0.01 0.01', ...extra,
  };
  for (const name of ['REPORTS_BUCKET', 'BUILD_ID', 'RT_INSTALL_ID']) delete env[name];
  return env;
}

/** @param {Deployment} d @param {string[]} args @param {Record<string, string>} [extra] */
const run = (d, args, extra) => spawnSync(process.execPath, args, { cwd: ROOT, env: envOf(d, extra), encoding: 'utf8', timeout: LIMIT_MS });
/** @param {Deployment} d @param {string} text its last stdout line is JSON */
const script = (d, text) => {
  const r = run(d, ['--input-type=module', '-e', text]);
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').at(-1) ?? 'null');
};
const at = (/** @type {string} */ rel) => pathToFileURL(path.join(ROOT, rel)).href;

/** @returns {Record<string, any>[]} */
const bqLog = () => (fs.existsSync(BQ_LOG) ? fs.readFileSync(BQ_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
/** What BigQuery was asked while `step` ran. @template T @param {() => T} step @returns {[T, Record<string, any>[]]} */
const asked = (step) => {
  const before = bqLog().length;
  const out = step();
  return [out, bqLog().slice(before)];
};

/** One tool call over stdio, as the Factory Center's client makes it. @param {Deployment} d @param {string} name @param {Record<string, unknown>} [args] */
function mcp(d, name, args = {}) {
  const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } };
  const r = spawnSync(process.execPath, [path.join(ROOT, 'train', 'status', 'mcp-server.mjs'), '--product', ROOT], { input: `${JSON.stringify(call)}\n`, env: envOf(d), cwd: os.tmpdir(), encoding: 'utf8', timeout: LIMIT_MS });
  const result = JSON.parse(r.stdout.split('\n').filter(Boolean)[0] ?? '{}').result;
  assert.ok(result && !result.isError, `${name}: ${JSON.stringify(result ?? r.stderr).slice(0, 600)}`);
  return result.structuredContent;
}

/** @param {Deployment} d @param {string} sql */
const local = (d, sql) => openDatabase(fileOf(d)).prepare(sql).all().map((r) => ({ ...r }));
const syncedOf = (/** @type {Deployment} */ d) => new Map(local(d, 'SELECT tbl, synced_at FROM _synced').map((r) => [String(r.tbl), String(r.synced_at)]));
const ready = (/** @type {Deployment} */ d) => pullReady({ file: fileOf(d), source: () => sourceOf(d) });

/** The crontab line's own command, under this file's stand-ins. @param {string[]} [more] @param {Record<string, string>} [extra] */
function scheduledPull(more = [], extra = {}) {
  const words = fs.readFileSync(TAB, 'utf8').trim().split(/\s+/);
  const i = words.indexOf('--run');
  assert.deepEqual([words[i - 2], words[i + 1]], [process.execPath, KEY]);
  return run('fresh', [words[i - 1], '--run', KEY, ...more], extra);
}

/** @param {Deployment} d */
function snapshot(d) {
  const r = run(d, [path.join(ROOT, 'train', 'snapshot.mjs'), '--now']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return JSON.parse(fs.readFileSync(path.join(stateDir(HOME, d), 'snapshot.json'), 'utf8'));
}

/** The Factory Center's line view of the status MCP's answer. @param {Record<string, any>} status */
const center = (status) => {
  const view = lineView({ fetched_at: new Date().toISOString(), calls: { status: { ok: true, data: status } } });
  return { journal: view.meta.sources.find((s) => s.name === 'journal'), running: view.running.map((t) => t.n) };
};

test.before(() => {
  for (const folder of [HOME, ANSWERS, BIN, BOX]) fs.mkdirSync(folder, { recursive: true });
  for (const d of /** @type {Deployment[]} */ (Object.keys(ID))) recordInstall(HOME, d, { repo: `example-owner/${d}`, id: ID[d] });
  fs.writeFileSync(path.join(ANSWERS, 'gcloud.out'), 'stand-in-token\n');
  fs.writeFileSync(CRONTAB, `#!/bin/sh\nif [ "$1" = -l ]; then cat '${TAB}' 2>/dev/null || { echo 'no crontab for tester' >&2; exit 1; }; else cat > '${TAB}'; fi\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(BIN, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(here, 'fixtures', 'scopeless-gh.mjs')}" "$@"\n`, { mode: 0o755 });
  const issue = (/** @type {number} */ n) => ({ number: n, title: 'Autopilot train: Smoke 0.9.1', body: BODY(n), cars: [n + 11], labels: ['P2', 'acme'] });
  fs.writeFileSync(GITHUB, JSON.stringify({ issues: { [FRESH_TRAIN]: issue(FRESH_TRAIN), [UPGRADED_TRAIN]: issue(UPGRADED_TRAIN), [FRESH_TRAIN + 11]: { number: FRESH_TRAIN + 11, title: 'one', body: '**Developer effort:** medium', labels: ['P2', 'rational-trains'] } } }));
  bq.add('trains', [trainRow('fresh', FRESH_TRAIN, 'ready', 120), trainRow('fresh', FRESH_TRAIN, 'running', 60), trainRow('upgraded', UPGRADED_TRAIN, 'running', 60)]);
  bq.add('cars', [carRow('fresh', FRESH_TRAIN), carRow('upgraded', UPGRADED_TRAIN)]);
  bq.add('notifications', [{ notification_id: 'n1', recorded_at: ago(40), kind: 'report', severity: 'action', text: `#${FRESH_TRAIN} a report`, train_issue: FRESH_TRAIN, repo: stampOf('fresh') }]);
  bq.add('benchmark_runs', [{ recorded_at: ago(30), set_name: 'RTB-1', task: 't1', arm: 'A', run_id: 'b1', repetition: 1, model: 'smoke-model', effort: 'high', status: 'resolved', resolved: true, regressions: 0, cost_usd: 1.5, repo: stampOf('fresh'), rt_version: '0.7.34' }]);
});

// protects: a fresh installation or an upgrade that leaves a cloud journal with no pull, two pulls of one dataset, or a local journal given one
test('a fresh installation (the wizard\'s command) and an upgrade (the 0.7.34 machine step) lay one crontab line for the dataset; the check reads it; a local journal takes none', { timeout: LIMIT_MS }, () => {
  const fresh = run('fresh', [path.join(ROOT, 'train', 'journal-pull-schedule.mjs'), '--install']);
  assert.equal(fresh.status, 0, fresh.stderr);
  assert.match(fresh.stdout, /the pull of example-project\.example_dataset: added to the crontab, every 15 minutes/);
  assert.deepEqual(MIGRATIONS.find((m) => m.version === '0.7.34')?.machine, ['journal-pull']);
  assert.match(MACHINE['journal-pull']({ home: HOME, deployment: 'upgraded', env: envOf('upgraded') }), /recorded this deployment's pull of example-project\.example_dataset[\s\S]*the crontab line is already there$/);
  const off = run('local', [path.join(ROOT, 'train', 'journal-pull-schedule.mjs'), '--install']);
  assert.match(off.stdout, /the journal is local here \(RT_GCP_PROJECT=none\)/, off.stderr);
  assert.deepEqual(fs.readFileSync(TAB, 'utf8').trim().split('\n').map(keyOfLine), [KEY]);
  assert.deepEqual([recordIn(stateDir(HOME, 'fresh'))?.source, recordIn(stateDir(HOME, 'upgraded'))?.source, recordIn(stateDir(HOME, 'local'))], [sourceOf('fresh'), sourceOf('upgraded'), null]);
  assert.deepEqual(targetsOn(HOME, KEY).map((t) => t.file).sort(), [fileOf('fresh'), fileOf('upgraded')].sort());
  const verdict = scheduleVerdict({ home: HOME, deployment: 'upgraded', key: KEY, mac: false, crontab: () => fs.readFileSync(TAB, 'utf8'), run: () => ({ status: 1 }), fix: 'FIX' });
  assert.deepEqual([verdict.ok, verdict.warn, verdict.note], [true, undefined, 'every 15 minutes, one pull for 2 deployment(s) of this machine on the same dataset']);
});

// protects: a reader that turns local before any copy exists, or a cold read that hides it is BigQuery's
test('before any pull, the status MCP reads BigQuery and says why; the journal file is not made', { timeout: LIMIT_MS }, () => {
  const [got, sent] = asked(() => mcp('fresh', 'cost_per_car', { train: FRESH_TRAIN }));
  assert.deepEqual([got.journal.store, got.journal.stale, got.cars.map((/** @type {any} */ c) => c.car)], ['bigquery', false, [FRESH_TRAIN + 11]]);
  assert.match(got.journal.why, /no complete local copy of this journal yet/);
  assert.ok(sent.some((r) => /cars_latest/.test(r.query ?? '') && r.status === 200), JSON.stringify(sent));
  assert.equal(fs.existsSync(fileOf('fresh')), false);
});

// protects: reads turned local over a half-copied table, or one table's failure stopping the others
test('an interrupted bootstrap: the crontab line\'s pull fails one table, every other lands, and reads stay on BigQuery', { timeout: LIMIT_MS }, () => {
  const r = scheduledPull([], { BQ_JOURNAL_REFUSE: 'FROM `example-project\\.example_dataset\\.cars`' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^FAIL {2}table cars: query: 403 Quota exceeded$/m);
  assert.match(r.stdout, /^FAIL {2}\S+ 2 journal\(s\) from example-project\.example_dataset, failed: cars$/m);
  for (const d of /** @type {Deployment[]} */ (['fresh', 'upgraded'])) {
    assert.equal(ready(d), false, d);
    assert.deepEqual(local(d, "SELECT COUNT(*) AS n FROM _synced WHERE tbl = 'cars'"), [{ n: 0 }], d);
    assert.equal(local(d, 'SELECT COUNT(*) AS n FROM _synced WHERE bootstrapped_at IS NOT NULL')[0].n, pulledTables().length - 1, d);
  }
  assert.equal(mcp('fresh', 'cost_per_car', { train: FRESH_TRAIN }).journal.store, 'bigquery');
});

// protects: a copy that takes another deployment's or install's rows, or a local read that still asks BigQuery
test('the complete bootstrap: each copy holds its own rows only, and the MCP answers the same values from it with no BigQuery request', { timeout: LIMIT_MS }, () => {
  const r = scheduledPull();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^OK {4}\S+ 2 journal\(s\) from example-project\.example_dataset$/m);
  assert.deepEqual([ready('fresh'), ready('upgraded')], [true, true]);
  assert.deepEqual(local('fresh', 'SELECT pr, repo FROM cars'), [{ pr: FRESH_TRAIN + 12, repo: stampOf('fresh') }]);
  assert.deepEqual(local('upgraded', 'SELECT pr, repo FROM cars'), [{ pr: UPGRADED_TRAIN + 12, repo: stampOf('upgraded') }]);
  assert.deepEqual(local('fresh', 'SELECT COUNT(*) AS n FROM benchmark_runs'), [{ n: 0 }], 'benchmark_runs is never pulled');
  const [got, sent] = asked(() => mcp('fresh', 'cost_per_car', { train: FRESH_TRAIN }));
  assert.deepEqual([got.journal.store, got.journal.stale, got.journal.why, got.cars.map((/** @type {any} */ c) => c.car)], ['sqlite', false, null, [FRESH_TRAIN + 11]]);
  assert.ok(Date.now() - Date.parse(got.journal.synced_at) < 5 * 60_000, got.journal.synced_at);
  assert.deepEqual(sent, []);
});

// protects: a deployment whose copy another deployment's scheduled pull laid, with no views yet, answering an error where it read BigQuery
test("the other deployment on the dataset reads the copy the shared pull laid for it: its own rows, no BigQuery request", { timeout: LIMIT_MS }, () => {
  assert.deepEqual(local('upgraded', "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'view'"), [{ n: 0 }], "the pull renders no views for another deployment's copy");
  const [got, sent] = asked(() => mcp('upgraded', 'cost_per_car', { train: UPGRADED_TRAIN }));
  assert.deepEqual([got.journal.store, got.journal.stale, got.cars.map((/** @type {any} */ c) => c.car)], ['sqlite', false, [UPGRADED_TRAIN + 11]]);
  assert.deepEqual(sent, []);
});

// protects: a value that reaches the copy but not the snapshot, the MCP or the Factory Center, or a notice the owner no longer sees
test('a value followed through: the snapshot, the status MCP and the Factory Center show the running train from the copy, fresh; the notice is there', { timeout: LIMIT_MS }, () => {
  const [snap, sent] = asked(() => snapshot('fresh'));
  assert.deepEqual(sent, [], 'the snapshot read the copy');
  assert.deepEqual([snap.status.sources.journal.store, snap.status.sources.journal.stale, typeof snap.status.sources.journal.synced_at], ['sqlite', false, 'string']);
  assert.deepEqual(snap.status.trains.map((/** @type {any} */ t) => [t.train, t.state]), [[FRESH_TRAIN, 'running']]);
  const status = mcp('fresh', 'status');
  assert.deepEqual(status.status.trains.map((/** @type {any} */ t) => t.train), [FRESH_TRAIN]);
  const seen = center(status);
  assert.deepEqual([seen.journal.ok, seen.journal.stale, seen.journal.synced_at, seen.running], [true, false, snap.status.sources.journal.synced_at, [FRESH_TRAIN]]);
  const notices = mcp('fresh', 'notifications');
  assert.deepEqual([notices.journal.store, notices.notifications.map((/** @type {any} */ n) => n.notification_id)], ['sqlite', ['n1']]);
});

// protects: a late row lost or doubled by the overlap, or a backfill outside it never repaired
test('repeated pulls take a late row once, the window replaced; the nightly count repairs a backfilled day, once', { timeout: LIMIT_MS }, () => {
  bq.add('car_events', [{ event_id: 'late', recorded_at: ago(30), ts: ago(30), stage: 'status_ready', pr: FRESH_TRAIN + 12, repo: stampOf('fresh') }]);
  bq.add('trains', [{ ...trainRow('fresh', FRESH_TRAIN, 'draft', 3 * 24 * 60), event_id: 'backfilled' }]);
  const once = (/** @type {string} */ table, /** @type {string} */ id) => local('fresh', `SELECT COUNT(*) AS n FROM ${table} WHERE event_id = '${id}'`)[0].n;
  for (let i = 0; i < 2; i += 1) assert.equal(scheduledPull().status, 0);
  assert.deepEqual([once('car_events', 'late'), once('trains', 'backfilled'), once('trains', 'fresh:running')], [1, 0, 1]);
  for (let i = 0; i < 2; i += 1) assert.equal(scheduledPull(['--count']).status, 0);
  assert.deepEqual([once('car_events', 'late'), once('trains', 'backfilled'), once('trains', 'fresh:running')], [1, 1, 1]);
});

const NOTICE = `import { append, gcloudToken } from '${at('quality/journal.mjs')}';
await append('notifications', [{ notification_id: 'n2', recorded_at: new Date().toISOString(), source: 'smoke', kind: 'report', severity: 'info', text: 'written now' }], { token: gcloudToken() });
console.log('null');`;
const READS = `import { querySync } from '${at('quality/journal-sync.mjs')}';
import { gcloudToken } from '${at('quality/journal.mjs')}';
import { readJournal } from '${at('train/render.mjs')}';
import { readReport } from '${at('quality/bench/report.mjs')}';
const sql = "SELECT notification_id FROM \`{{project}}.{{dataset}}.notifications\` WHERE notification_id = 'n2'";
const read = querySync(sql);
const write = querySync(sql, { from: 'write' });
const journal = await readJournal([${FRESH_TRAIN}], { token: gcloudToken(), from: 'write' });
console.log(JSON.stringify({ read: [read.length, read.journal.store], write: write.map((r) => r.notification_id), trains: [...journal.trains.keys()], bench: await readReport() }));`;

// protects: a write that lands in the copy instead of BigQuery, or a reader that must see the newest row reading a copy behind it
test('cloud writes still land in BigQuery; the readers that decide from the newest rows read it, the others the copy, until the next pull', { timeout: LIMIT_MS }, () => {
  const [, wrote] = asked(() => script('fresh', NOTICE));
  assert.ok(wrote.some((r) => r.method === 'POST' && r.table === 'notifications' && r.status === 200), JSON.stringify(wrote));
  assert.deepEqual([bq.count("SELECT COUNT(*) FROM notifications WHERE notification_id = 'n2' AND repo = ?", stampOf('fresh')), local('fresh', "SELECT COUNT(*) AS n FROM notifications WHERE notification_id = 'n2'")[0].n], [1, 0]);
  const [got, sent] = asked(() => script('fresh', READS));
  assert.deepEqual([got.read, got.write, got.trains], [[0, 'sqlite'], ['n2'], [FRESH_TRAIN]]);
  assert.match(got.bench, /^RTB-1 on RT 0\.7\.34 with smoke-model \(high\): A 100\.0% \(1 run\)/);
  assert.ok(['notifications', 'trains_latest', 'v_benchmark'].every((v) => sent.some((r) => (r.query ?? '').includes(`.${v}\``))), JSON.stringify(sent.map((r) => r.query)));
  assert.equal(scheduledPull().status, 0);
  assert.equal(local('fresh', "SELECT COUNT(*) AS n FROM notifications WHERE notification_id = 'n2'")[0].n, 1);
});

// protects: an unchanged table read stale while its pulls succeed, a failed pull that refreshes the age, or a stale copy read at all (#1486)
test('an unchanged table stays fresh; failed pulls leave the copy stale, and the MCP, the snapshot, the signal and the marks read BigQuery past it', { timeout: LIMIT_MS * 2 }, () => {
  const before = syncedOf('fresh');
  assert.equal(scheduledPull().status, 0);
  const after = syncedOf('fresh');
  assert.ok(local('fresh', 'SELECT COUNT(*) AS n FROM gemini_runs')[0].n === 0 && after.get('gemini_runs') > (before.get('gemini_runs') ?? ''), 'a table with no rows at all');
  assert.deepEqual(pulledTables().filter((t) => !(String(after.get(t)) > String(before.get(t)))), [], 'every table, changed or not');
  const old = ago(30);
  openDatabase(fileOf('fresh')).prepare('UPDATE _synced SET synced_at = ?').run(old);
  assert.equal(scheduledPull([], { BQ_JOURNAL_REFUSE: '.' }).status, 1);
  assert.deepEqual([...new Set(syncedOf('fresh').values())], [old], 'a failed pull never advances it');

  const costs = mcp('fresh', 'cost_per_car', { train: FRESH_TRAIN });
  assert.deepEqual([costs.journal.store, costs.journal.stale, costs.journal.synced_at, costs.cars.map((/** @type {any} */ c) => c.car)], ['bigquery', false, old, [FRESH_TRAIN + 11]]);
  assert.match(costs.journal.why, /last synced .+, over 25 minutes ago: read from BigQuery/);
  const [, read] = asked(() => snapshot('fresh'));
  assert.ok(read.some((r) => (r.query ?? '').includes('.trains_latest`')), 'the snapshot read BigQuery, not the stale copy');

  const STALE = /stale local copy/;
  const sig = run('fresh', [path.join(ROOT, 'train', 'signal.mjs'), '--json']);
  const out = JSON.parse(sig.stdout.trim().split('\n').at(-1) ?? '{}');
  assert.ok(!out.warnings?.some((/** @type {string} */ w) => STALE.test(w)), sig.stdout + sig.stderr);
  const marks = run('fresh', [path.join(ROOT, 'quality', 'train-marks.mjs')]);
  assert.doesNotMatch(marks.stdout, STALE, marks.stdout + marks.stderr);

  assert.equal(scheduledPull().status, 0);
  const healed = mcp('fresh', 'cost_per_car', { train: FRESH_TRAIN }).journal;
  assert.deepEqual([healed.store, healed.stale], ['sqlite', false], 'a new process reads the healed copy');
});

// protects: a new install of the same repository reading the copy (or the rows) the last one left
test("a reinstall under a new id: its reads leave the old install's copy for BigQuery until its own bootstrap, which keeps none of the old rows", { timeout: LIMIT_MS }, () => {
  ids.fresh = 'aaaabbbb';
  recordInstall(HOME, 'fresh', { repo: 'example-owner/fresh', id: ids.fresh });
  assert.equal(ready('fresh'), false);
  const cold = mcp('fresh', 'cost_per_car', { train: FRESH_TRAIN });
  assert.deepEqual([cold.journal.store, cold.cars], ['bigquery', []]);
  assert.equal(run('fresh', [path.join(ROOT, 'train', 'journal-pull-schedule.mjs'), '--install']).status, 0);
  assert.equal(recordIn(stateDir(HOME, 'fresh'))?.source, sourceOf('fresh'));
  assert.equal(scheduledPull().status, 0);
  assert.equal(ready('fresh'), true);
  assert.deepEqual(local('fresh', 'SELECT COUNT(*) AS n FROM cars'), [{ n: 0 }]);
  assert.deepEqual(local('upgraded', 'SELECT pr FROM cars'), [{ pr: UPGRADED_TRAIN + 12 }], 'the other deployment\'s copy untouched');
});

const LOCAL_CAR = `import { append, gcloudToken } from '${at('quality/journal.mjs')}';
await append('cars', [{ pr: ${LOCAL_TRAIN + 12}, recorded_at: new Date().toISOString(), source: 'smoke', car_issue: ${LOCAL_TRAIN + 11}, train_issue: ${LOCAL_TRAIN}, state: 'OPEN', branch: 'feat/${LOCAL_TRAIN + 11}-smoke' }], { token: gcloudToken() });
console.log('null');`;

// protects: an installation without Google Cloud that asks BigQuery anything, or reads its own journal as a copy that ages
test('an installation without Google Cloud walks the same path with no pull: written and read here, never stale, BigQuery never asked', { timeout: LIMIT_MS }, () => {
  const [steps, sent] = asked(() => {
    const pulled = run('local', [path.join(ROOT, 'quality', 'journal-pull.mjs')]);
    const scheduled = run('local', [path.join(ROOT, 'train', 'journal-pull-schedule.mjs'), '--run', KEY]);
    script('local', LOCAL_CAR);
    return { pulled, scheduled, costs: mcp('local', 'cost_per_car', { train: LOCAL_TRAIN }), snap: snapshot('local') };
  });
  assert.deepEqual([steps.pulled.status, steps.pulled.stdout.trim()], [0, 'SKIP  the journal is local here (RT_GCP_PROJECT=none): nothing to pull']);
  assert.match(steps.scheduled.stdout, /^FAIL {2}\d{4}-\d\d-\d\dT[\d:.]+Z this copy's deployment pulls nothing \(RT_GCP_PROJECT=none\), not example-project\.example_dataset/);
  assert.deepEqual(steps.costs.journal, { ...steps.costs.journal, store: 'sqlite', synced_at: null, stale: false, why: null });
  assert.deepEqual(steps.costs.cars.map((/** @type {any} */ c) => c.car), [LOCAL_TRAIN + 11]);
  assert.deepEqual([steps.snap.status.sources.journal.store, steps.snap.status.sources.journal.stale], ['sqlite', false]);
  assert.deepEqual(local('local', 'SELECT COUNT(*) AS n FROM _synced'), [{ n: 0 }]);
  assert.deepEqual(sent, []);
});

// protects: a request the stand-in did not know, which outside a test would have gone to the network, or a gcloud call that is not a token
test('across the file: every BigQuery request was one the stand-in answers, and gcloud was asked for a token alone', () => {
  assert.deepEqual(bqLog().filter((r) => r.status === 404), []);
  const gcloud = fs.readFileSync(STUB_LOG, 'utf8').split('\n').filter((l) => l.startsWith('gcloud '));
  assert.ok(gcloud.length > 0);
  assert.deepEqual([...new Set(gcloud)], ['gcloud auth print-access-token']);
});

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
