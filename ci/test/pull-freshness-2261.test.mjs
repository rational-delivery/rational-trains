// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { stateDir } from '../../lib/files.mjs';
import { agentFile, readAgent } from '../../lib/launchd.mjs';
import { loadSqlite, openDatabase } from '../../lib/sqlite.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { MIGRATIONS } from '../../lib/update-migrations.mjs';
import { freshness, pullMinutes, pullReady, pullSource, readStoreOf, staleMs, syncedAt } from '../../quality/journal.mjs';
import { pull } from '../../quality/journal-pull.mjs';
import { RAILGUN_CASE } from '../../quality/railgun-check.mjs';
import { readyJournal } from '../../quality/sqlite-journal.mjs';
import { journalFile, pulledTables } from '../../quality/sqlite-schema.mjs';
import { cadenceOf, keyOfLine, labelFor, logOf, RECORD, reconcile, recordIn, removePull, scheduleVerdict } from '../../train/journal-pull-schedule.mjs';
import { healthOf, machineReads } from '../../train/status/health-view.mjs';
import { LAST, MACHINE, pullBack } from '../../train/update-migrate.mjs';
import { cloud } from './fixtures/bigquery-journal.mjs';

const M = 60_000;
const NOW = Date.parse('2026-12-16T12:00:00.000Z');
const iso = (/** @type {number} */ ms) => new Date(ms).toISOString();
const KEY = 'example-project.example_dataset';
const SECOND = 'example-owner/second-repo';
const SCRIPT = path.join(systemRoot(), 'train', 'journal-pull-schedule.mjs');
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2261-')));
let homes = 0;
const off = { from: 'off', why: 'not read here' };

/** A settings stand-in whose RT_JOURNAL_PULL_MIN is `every`, on a cloud journal. @param {number} every */
const settingsOf = (every) => ({ get: (/** @type {string} */ key) => (key === 'journalPullMinutes' ? String(every) : null), atLevel: () => 'example-project' });

const done = (stdout = '', status = 0, stderr = '') => ({ status, stdout, stderr, error: null });

/** A temporary home whose crontab and launchctl are stood in. @param {'linux' | 'darwin'} platform */
function machine(platform) {
  const home = path.join(dir, `home-${(homes += 1)}`);
  fs.mkdirSync(home, { recursive: true });
  const state = { crontab: /** @type {string | null} */ (null), loaded: new Set() };
  /** @type {import('../../train/journal-pull-schedule.mjs').Run} */
  const run = (cmd, args, o) => {
    if (cmd === 'crontab') {
      if (args[0] === '-l') return state.crontab == null ? done('', 1, 'no crontab for tester') : done(state.crontab);
      state.crontab = String(o?.input ?? '');
      return done();
    }
    const label = path.basename(String(args.at(-1))).replace(/\.plist$/, '');
    if (args[0] === 'print') return state.loaded.has(label) ? done('state = waiting\n') : done('', 113);
    if (args[0] === 'bootout') return state.loaded.delete(label) ? done() : done('', 113);
    if (args[0] === 'bootstrap') state.loaded.add(label);
    return done();
  };
  return { home, run, state, m: { home, platform, run, crontab: 'crontab', dry: false } };
}

/** This deployment's record as a release writes it: `every` undefined is a release before #2261's. @param {string} home @param {string} deployment @param {number} [every] */
const me = (home, deployment, every) => ({ dir: stateDir(home, deployment), own: { dataset: KEY, repo: `example-owner/${deployment}`, first: false, source: `${KEY} example-owner/${deployment}`, script: SCRIPT, node: process.execPath, ...(every ? { every } : {}) } });

/** @param {ReturnType<typeof machine>} x */
const pullLine = (x) => (x.state.crontab ?? '').split('\n').filter((l) => keyOfLine(l) === KEY);

/** @param {ReturnType<typeof machine>} x */
const agentInterval = (x) => readAgent(fs.readFileSync(agentFile(x.home, labelFor(KEY)), 'utf8'))?.interval;

/** A copy whose every pulled table was last synced at `synced`. @param {string} file @param {string} source @param {string} synced */
function copyAt(file, source, synced) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  readyJournal(openDatabase(file)).close();
  const db = new (loadSqlite().DatabaseSync)(file);
  for (const t of pulledTables()) db.prepare('INSERT OR REPLACE INTO _synced (tbl, source, bootstrapped_at, synced_at, watermark, rows) VALUES (?, ?, ?, ?, ?, 0)').run(t, source, synced, synced, synced);
  db.close();
}

/** A temporary home whose crontab program is a script over the file `tab`, for a step run as its own process. */
function crontabHome() {
  const home = path.join(dir, `home-${(homes += 1)}`);
  const tab = path.join(home, 'tab');
  const crontab = path.join(home, 'crontab');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(crontab, `#!/bin/sh\nif [ "$1" = -l ]; then cat '${tab}' 2>/dev/null || { echo 'no crontab for tester' >&2; exit 1; }; else cat > '${tab}'; fi\n`, { mode: 0o755 });
  return { home, tab, crontab };
}

/** @param {number} n @param {number} recorded @param {string} repo */
const events = (n, recorded, repo) => RAILGUN_CASE.events.slice(0, 3).map((e, i) => ({ ...e, event_id: `${e.event_id}:${n}:${i}`, recorded_at: iso(recorded), repo }));

// protects: a slower pull read as stale between two healthy pulls, so every reader of the machine moves to BigQuery for its lifetime
test('[2261-a30432] two deployments on one dataset at the new cadence: across two scheduled pulls no reader finds its copy stale, and none turns to BigQuery', async () => {
  const every = pullMinutes();
  assert.equal(every, 15, "the system's default cadence");
  const x = machine('linux');
  reconcile(me(x.home, 'one', every), x.m);
  reconcile(me(x.home, 'two', every), x.m);
  assert.equal(cadenceOf(x.home, KEY, { dir: stateDir(x.home, 'one'), record: null }), every);
  assert.match(pullLine(x)[0], /^\*\/15 \* \* \* \* /, 'one entry for both, at their cadence');

  const bq = cloud();
  const targets = [
    { file: path.join(dir, 'pulls', 'first.db'), repo: REPO, first: true, source: pullSource() },
    { file: path.join(dir, 'pulls', 'second.db'), repo: SECOND, first: false, source: `${KEY} ${SECOND}` },
  ];
  fs.mkdirSync(path.join(dir, 'pulls'), { recursive: true });
  const limit = staleMs();
  const readers = targets.map((t) => ({ t, held: /** @type {any} */ (undefined), stores: new Set(), stale: /** @type {string[]} */ ([]), legacy: 0 }));
  /** Each reader at `at`, a process alive across the pulls, and the copy as the last finished pull left it. @param {number} at */
  const read = (at) => {
    for (const r of readers) {
      const source = () => r.t.source;
      r.held = readStoreOf({ write: 'bigquery', ready: () => pullReady({ file: r.t.file, source }), syncedAt: () => syncedAt({ file: r.t.file, source }), now: at, held: r.held, limit });
      r.stores.add(r.held.store);
      const f = freshness({ now: () => at, store: 'sqlite', write: 'bigquery', limit, file: r.t.file, source });
      if (f.stale) r.stale.push(`${iso(at)}: ${f.why}`);
      if (readStoreOf({ write: 'bigquery', ready: () => true, syncedAt: () => syncedAt({ file: r.t.file, source }), now: at, limit: staleMs({ get: () => '5' }) }).store === 'bigquery') r.legacy += 1;
    }
  };
  let clock = NOW;
  for (const k of [0, 1, 2]) {
    clock = NOW + k * every * M;
    for (const t of targets) bq.add('car_events', events(k, clock - 2 * M, t.repo));
    const r = await pull(targets, { token: 't', fetchImpl: /** @type {typeof fetch} */ (/** @type {unknown} */ (bq.fetchImpl)), now: () => (clock += 3000), log: () => {} });
    assert.deepEqual([r.failed, r.refused], [[], []], `pull ${k}`);
    assert.ok(clock - (NOW + k * every * M) > M, `a pull runs over a minute here: ${(clock - NOW - k * every * M) / 1000} s`);
    // Until the next pull ends, 4 minutes past its start at the latest, the copy is as this one left it.
    if (k < 2) for (let at = clock; at <= NOW + (k + 1) * every * M + 4 * M; at += 30_000) read(at);
  }
  for (const r of readers) {
    assert.deepEqual([...r.stores], ['sqlite'], `${r.t.repo}: never BigQuery`);
    assert.deepEqual(r.stale, [], `${r.t.repo}: never stale`);
    assert.ok(r.legacy > 0, `${r.t.repo}: the 15-minute limit of a 5-minute pull would have sent it to BigQuery`);
  }
});

// protects: the health view, a reader or the snapshot keeping a limit of its own, so one says stale while another reads the copy
test('[2261-49a6b3] the readers and the health view read one freshness limit, the cadence and 10 minutes, from RT_JOURNAL_PULL_MIN', () => {
  for (const every of [5, 15, 30]) {
    const limit = staleMs(settingsOf(every));
    assert.equal(limit, (every + 10) * M, `${every} minutes`);
    const home = path.join(dir, `home-${(homes += 1)}`);
    const state = path.join(home, 'state');
    const source = `${KEY} ${REPO}`;
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(path.join(state, RECORD), JSON.stringify({ dataset: KEY, repo: REPO, first: true, source, script: SCRIPT, node: process.execPath, every }));
    fs.mkdirSync(path.dirname(logOf(home, KEY)), { recursive: true });
    fs.writeFileSync(logOf(home, KEY), `OK    ${iso(NOW - limit)} 1 journal(s) from ${KEY}\n`);
    copyAt(journalFile(state), source, iso(NOW - limit));
    const health = (/** @type {number} */ at) => healthOf(/** @type {any} */ ({ now: new Date(at), clock: null, health: off, versions: off, lastTick: null, beats: off, log: off, paused: off, journal: { from: 'journal' }, lastGood: null, reviewers: off, costs: off, nightly: off, usage: off, trains: off, newest: off, probes: off, rides: off, reserves: { fiveHour: 10, weekly: 10 }, repo: REPO, pull: machineReads({ stateDir: () => state, beatDir: () => state, log: () => path.join(state, 'none.log'), home, settings: () => settingsOf(every) }).pull }));
    const pulls = (/** @type {number} */ at) => health(at).findings.filter((/** @type {any} */ f) => f.signal === 'journal_pull');
    const reader = (/** @type {number} */ at) => ({
      store: readStoreOf({ write: 'bigquery', ready: () => true, syncedAt: () => syncedAt({ file: journalFile(state), source: () => source }), now: at, limit }).store,
      stale: freshness({ now: () => at, store: 'sqlite', write: 'bigquery', limit, file: journalFile(state), source: () => source }).stale,
    });
    assert.deepEqual([reader(NOW - 1000), pulls(NOW - 1000)], [{ store: 'sqlite', stale: false }, []], `${every}: inside the limit`);
    assert.deepEqual(reader(NOW + 1000), { store: 'bigquery', stale: true }, `${every}: past it`);
    assert.match(pulls(NOW + 1000)[0]?.what ?? '', new RegExp(`^no pull has advanced the journal's copy in over ${every + 10} min`), `${every}: the health past it`);
  }
  const child = (/** @type {Record<string, string>} */ env) => {
    const code = `import ${JSON.stringify(pathToFileURL(path.join(systemRoot(), 'lib', 'test-names.mjs')).href)}; const j = await import(${JSON.stringify(pathToFileURL(path.join(systemRoot(), 'quality', 'journal.mjs')).href)}); const at = Date.parse('${iso(NOW)}'); console.log(JSON.stringify({ limit: j.staleMs(), store: j.readStoreOf({ write: 'bigquery', ready: () => true, syncedAt: () => '${iso(NOW - 39 * M)}', now: at }).store }));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, ...env }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '{}');
  };
  assert.deepEqual(child({ RT_JOURNAL_PULL_MIN: '30' }), { limit: 40 * M, store: 'sqlite' }, 'a reader with no limit given takes the setting');
  assert.deepEqual(child({ RT_JOURNAL_PULL_MIN: '15' }), { limit: 25 * M, store: 'bigquery' });
});

// protects: a deployment of an older release on the same dataset left pulled less often than its readers' 15 minutes allow
test('#2261 one dataset of deployments of two releases runs at the shortest cadence any asks, 5 for a record before the setting; Linux and macOS', () => {
  for (const platform of /** @type {const} */ (['linux', 'darwin'])) {
    const x = machine(platform);
    const every = () => (platform === 'linux' ? Number(/^\*\/(\d+) /.exec(pullLine(x)[0] ?? '')?.[1]) : Number(agentInterval(x)) / 60);
    reconcile(me(x.home, 'old'), x.m);
    assert.equal(recordIn(stateDir(x.home, 'old'))?.every, undefined, 'an older release records no cadence');
    reconcile(me(x.home, 'rd', 15), x.m);
    assert.equal(every(), 5, `${platform}: the older release's deployment asks 5`);
    reconcile(me(x.home, 'old', 15), x.m);
    assert.equal(every(), 15, `${platform}: both updated`);
    reconcile(me(x.home, 'slow', 30), x.m);
    assert.equal(every(), 15, `${platform}: the shortest`);
    removePull({ home: x.home, deployment: 'rd', run: x.run, platform });
    removePull({ home: x.home, deployment: 'old', run: x.run, platform });
    assert.equal(every(), 30, `${platform}: the one left`);
    if (platform === 'linux') assert.equal(pullLine(x).length, 1, 'one line for the dataset');
  }
});

// protects: the deployment check passing a schedule slower than the readers' limit allows
test('#2261 the check fails an entry slower than RT_JOURNAL_PULL_MIN asks, and names its cadence', () => {
  const x = machine('linux');
  reconcile(me(x.home, 'rd', 30), x.m);
  const v = (/** @type {number} */ want) => scheduleVerdict({ home: x.home, deployment: 'rd', key: KEY, mac: false, crontab: () => x.state.crontab, run: x.run, fix: 'FIX', want });
  assert.deepEqual([v(30).ok, v(30).note], [true, 'every 30 minutes, one pull for 1 deployment(s) of this machine on the same dataset']);
  assert.deepEqual(v(15), { ok: false, note: 'it runs every 30 minutes, where RT_JOURNAL_PULL_MIN asks 15: the readers would find the copy stale: FIX' });
});

// protects: an update leaving the old 5-minute entry, or rewriting the tick's or the nightly's lines with the pull's
test("#2261 the 0.8.7 update lays this deployment's pull at its cadence, after the tick's step, and leaves the tick's and the nightly's lines alone", () => {
  const tick = MIGRATIONS.findIndex((e) => e.version === '0.8.7' && e.machine.includes('tick-minute'));
  const step = MIGRATIONS.findIndex((e) => e.version === '0.8.7' && e.machine.includes('journal-pull'));
  assert.ok(tick >= 0 && step > tick, `the pull's step after the tick's: ${tick}, ${step}`);
  const { home, tab, crontab } = crontabHome();
  const others = ['7 * * * * /s/rt-dispatcher-rd/train/dispatch.sh --tick >> /l 2>&1  # #706 train dispatcher, deployment rd', '30 2 * * * PATH=/bin /n /s/lib/test-executor/schedule.mjs --run nightly >> /l 2>&1  # #2237 nightly runs, deployment rd'];
  const x = machine('linux');
  x.m.home = home;
  reconcile(me(home, 'rd'), x.m);
  fs.writeFileSync(tab, [...others, ...pullLine(x)].map((l) => `${l}\n`).join(''));
  assert.match(fs.readFileSync(tab, 'utf8'), /^\*\/5 .*# #1340 journal pull/m, 'as 0.8.6 left it');
  const env = { ...process.env, HOME: home, RT_DEPLOYMENT: 'rd', DISPATCH_CRONTAB: crontab, RT_PLATFORM_STANDIN: 'linux', RT_JOURNAL_PULL_MIN: '15' };
  const said = MACHINE['journal-pull']({ home, deployment: 'rd', env });
  assert.match(String(said), /added to the crontab, every 15 minutes/);
  const after = fs.readFileSync(tab, 'utf8').trim().split('\n');
  assert.deepEqual(after.slice(0, 2), others, "the tick's and the nightly's lines as they were");
  assert.match(after[2], /^\*\/15 \* \* \* \* .*# #1340 journal pull, dataset example-project\.example_dataset$/);
  assert.equal(recordIn(stateDir(home, 'rd'))?.every, 15);
  assert.match(String(MACHINE['journal-pull']({ home, deployment: 'rd', env })), /the crontab line is already there$/);
});

// protects: a rollback below 0.8.7, or a failed update to it, leaving the pull slower than the older release's 15-minute limit allows
test('#2261 --back records this deployment as an older release does and lays its dataset\'s entry back at 5 minutes', () => {
  const { home, tab, crontab } = crontabHome();
  const env = { ...process.env, HOME: home, RT_DEPLOYMENT: 'rd', DISPATCH_CRONTAB: crontab, RT_PLATFORM_STANDIN: 'linux', RT_JOURNAL_PULL_MIN: '30' };
  assert.match(String(MACHINE['journal-pull']({ home, deployment: 'rd', env })), /every 30 minutes/);
  assert.equal(recordIn(stateDir(home, 'rd'))?.every, 30);
  const back = spawnSync(process.execPath, [SCRIPT, '--back'], { env, encoding: 'utf8' });
  assert.equal(back.status, 0, back.stdout + back.stderr);
  assert.match(fs.readFileSync(tab, 'utf8'), /^\*\/5 \* \* \* \* .*# #1340 journal pull, dataset example-project\.example_dataset$/m);
  assert.equal(recordIn(stateDir(home, 'rd'))?.every, undefined, 'the record an older release writes');
  assert.match(spawnSync(process.execPath, [SCRIPT, '--back'], { env, encoding: 'utf8' }).stdout, /the crontab line is already there/);
});

// protects: an update that fails after the pull's step leaving the older controller a slower pull, or a way back that touches an older release's record
test("#2261 the pull's step runs last, after the hub's; the update's way back runs --back only for a record with its own cadence", () => {
  assert.deepEqual(LAST.slice(-1), ['journal-pull'], 'once every other part of the machine step passed');
  const { home, tab, crontab } = crontabHome();
  const env = { ...process.env, HOME: home, RT_DEPLOYMENT: 'rd', DISPATCH_CRONTAB: crontab, RT_PLATFORM_STANDIN: 'linux', RT_JOURNAL_PULL_MIN: '15' };
  assert.deepEqual(pullBack({ home, deployment: 'rd', env }), [], 'no record');
  MACHINE['journal-pull']({ home, deployment: 'rd', env });
  assert.match(pullBack({ home, deployment: 'rd', env })[0] ?? '', /^the journal's pull: .*added to the crontab, every 5 minutes/);
  assert.match(fs.readFileSync(tab, 'utf8'), /^\*\/5 \* \* \* \* /m);
  assert.deepEqual(pullBack({ home, deployment: 'rd', env }), [], "an older release's record is left as it is");
});
