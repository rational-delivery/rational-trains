import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config } from '../../lib/config.mjs';
import { folderTransport, inbox } from '../../lib/inbox.mjs';
import { envelope, fileName } from '../../lib/result-file.mjs';
import { bqIso } from '../../lib/time.mjs';
import { TRAIN_STATE_CASE, trainsLatestInvariantsSql, trainStateOf, trainStatesWant } from '../../quality/check-views.mjs';
import { stamp } from '../../quality/check-views/fixture.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { ingestInbox, KNOWN_SQL, ledgerRow } from '../../quality/ingest-inbox.mjs';
import { checkJournal, gateSql, inboxNamesSql, ledgerSql, prRowsSql, repoColumnSql, reviewParitySql, TABLES, testParitySql } from '../../quality/journal-check.mjs';
import { append, manualStepRow, query, trainEventRow, trainState, trainStateRow } from '../../quality/journal.mjs';
import { shortHash } from '../../quality/sqlite-views.mjs';
import { carResult } from '../../train/car-result.mjs';
import { previousSql, readPrevious } from '../../train/gate-row.mjs';
import { ingestInputs, latestSql } from '../../train/ingest.mjs';
import { readJournal } from '../../train/render.mjs';
import { gather, SNAPSHOT_SQL, trainsOf } from '../../train/snapshot.mjs';

process.env.RT_GCP_PROJECT = 'none';

const H = 3600_000;
const D = 24 * H;
const REPO = config().repo;
const token = 'sqlite';
const T = (table) => `\`{{project}}.{{dataset}}.${table}\``;
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-218-'));
after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const tmp = (name) => fs.mkdtempSync(path.join(DIR, `${name}-`));
// SQLite's 'now' is the clock's: the rows are dated from it, to the second.
const ago = (ms) => new Date(Math.floor((Date.now() - ms) / 1000) * 1000);
const second = (d) => d.toISOString().replace('.000Z', 'Z');
const mine = (rows) => rows.map((r) => ({ ...r, repo: REPO }));
const quiet = { warn: () => {} };

// protects: the twin reading a train's state otherwise than BigQuery's view, or trainState() dropping SQLite's rows
test("trains_latest's twin gives TRAIN_STATE_CASE's want, and trainState() over the rows read back agrees train by train", () => {
  const fx = fixtureJournal({ rows: { trains: TRAIN_STATE_CASE.rows } });
  const got = fx.query(`SELECT train_issue, state, ${stamp('state_at')}, ${stamp('forced_at')}, kind, short_name, version FROM trains_latest ORDER BY train_issue`);
  assert.deepEqual(got.map(trainStateOf), trainStatesWant());
  const raw = fx.query(`SELECT train_issue, state, forced, recorded_at FROM ${T('trains')}`);
  assert.ok(raw.every((r) => /^\d+(\.\d+)?$/.test(r.recorded_at)), 'epoch seconds, as SQLite gives a TIMESTAMP');
  for (const t of fx.query('SELECT train_issue, state, state_at, forced_at FROM trains_latest')) {
    assert.deepEqual(trainState(raw, Number(t.train_issue)), t.state == null ? null : { state: t.state, state_at: bqIso(t.state_at), forced_at: bqIso(t.forced_at) }, `#${t.train_issue}`);
  }
  for (const keyed of [false, true]) assert.deepEqual(fx.query(trainsLatestInvariantsSql(keyed)), [{ n_rows: '4', train_twice: '0', no_state: '1' }], 'one row per train; 9704 never reached a state');
  fx.close();
});

// protects: trainState reading epoch seconds as no moment, and every SQLite train as having no state
test('trainState() over epoch seconds gives the state, state_at and forced_at it gives over ISO', () => {
  const epoch = TRAIN_STATE_CASE.rows.map((r) => ({ ...r, recorded_at: String(Date.parse(r.recorded_at) / 1000), forced: String(r.forced) }));
  for (const train of [9701, 9702, 9703]) assert.deepEqual(trainState(epoch, train), trainState(TRAIN_STATE_CASE.rows, train), `#${train}`);
  assert.equal(trainState(epoch, 9702)?.forced_at, '2026-10-14T09:00:00.000Z');
});

const gateRun = (id, at, o = {}) => ({ run_id: id, recorded_at: at.toISOString(), source: 'gate', train_issue: 9218, car_issue: 218, verdict: 'GO', repo: REPO, ...o });

// protects: the gate's push memory on SQLite reading a stale or foreign run as the train's last pause
test("previousSql's pair reads the newest GO or window WAIT of the last 30 days, and never an older one", async () => {
  const resets = ago(-H);
  const wait = gateRun('wait', ago(2 * D), { verdict: 'WAIT', reason: '<8% of the 5-hour window left (10% reserve)', five_hour_resets_at: resets.toISOString() });
  const old = gateRun('old', ago(31 * D));
  const noise = [gateRun('unreadable', ago(D), { verdict: 'WAIT', reason: 'usage unreadable: HTTP 429' }), gateRun('check', ago(H), { car_issue: null }), gateRun('another train', ago(H), { train_issue: 9219 }), gateRun('another repo', ago(H), { repo: 'example-owner/other-repo' })];
  const fx = fixtureJournal({ rows: { gate_runs: [old, wait, ...noise] } });
  const got = await readPrevious(9218, { env: {}, read: async (sql) => fx.query(sql) });
  assert.deepEqual([got.ok, got.ok && got.row?.verdict, got.ok && bqIso(got.row?.recorded_at), got.ok && bqIso(got.row?.five_hour_resets_at)], [true, 'WAIT', wait.recorded_at, resets.toISOString()]);
  const stale = fixtureJournal({ rows: { gate_runs: [old] } });
  assert.deepEqual(stale.query(previousSql(9218)), []);
  fx.close();
  stale.close();
});

const stateRow = (train, state, at, o = {}) => ({ ...trainStateRow({ train, state, source: 'signal', recordedAt: at.toISOString(), ...o }), repo: REPO });

// protects: the road snapshot or the close-out renderer reading no train on SQLite, or reading it through gcloud
test("SNAPSHOT_SQL and render.mjs readJournal give the fixture's trains and steps; gather reads SQLite with no gcloud on PATH", async () => {
  const [t1, t2, t3, t4] = [4, 3, 2, 1].map((n) => ago(n * H));
  const trains = [stateRow(9301, 'ready', t1), stateRow(9301, 'running', t2, { shortName: 'Road', version: '0.7.10' }), stateRow(9302, 'running', t1), stateRow(9302, 'arrived', t3), stateRow(9302, 'closed', t4)];
  const steps = mine([manualStepRow({ train: 9301, step: '9301:manual:1', status: 'open', title: 'Apply the migration', source: 'manual-step', recordedAt: t2.toISOString() })]);
  const want = [[9301, 'running', second(t2), null, 'Road'], [9302, 'closed', second(t4), second(t3), null]];
  const road = (rows) => trainsOf(rows).map((t) => [t.train, t.state, t.state_at && second(new Date(t.state_at)), t.arrived_at && second(new Date(t.arrived_at)), t.short_name]);
  const fx = fixtureJournal({ rows: { trains, manual_steps: steps } });
  assert.deepEqual(road(fx.query(SNAPSHOT_SQL)), want);
  const read = await readJournal([9301, 9302], { queryImpl: async (sql) => fx.query(sql) });
  assert.deepEqual([...read.trains.values()].map((t) => [t.train, t.state, t.version]), [[9301, 'running', '0.7.10'], [9302, 'closed', null]]);
  assert.deepEqual(read.steps.get(9301)?.map((s) => [s.stepId, s.status, s.title, s.recordedAt]), [['9301:manual:1', 'open', 'Apply the migration', t2.toISOString()]]);
  fx.close();

  assert.equal(await append('trains', trains, { token }), trains.length);
  const PATH = process.env.PATH;
  process.env.PATH = tmp('no-gcloud');
  try {
    const { rows, state } = await gather({ by: 'heartbeat', dir: tmp('state'), versionsImpl: () => null, closeoutImpl: () => null });
    assert.deepEqual([state.journalError, typeof state.rowsAt], [null, 'string']);
    assert.deepEqual(road(rows?.trains ?? []), want);
  } finally {
    process.env.PATH = PATH;
  }
});

const testRun = (run, at) => ({ run_id: run, recorded_at: at.toISOString(), source: 'build', started_at: at.toISOString(), verdict: 'PASSED', from_summary: true, tests_total: 10, run_seconds: 5 });
const testRunFile = (run, at) => envelope({ kind: 'test-run', repo: REPO, subject: { run_id: run, source: 'build' }, rows: { test_runs: [testRun(run, at)] }, producer: 'write-test-run.mjs', now: at });
const HEAD = 'b'.repeat(40);

// protects: the station on SQLite appending a shadow file's rows, taking a file twice, or keeping a refused file's rows
test('the station on SQLite: the car-result rows, the test-run fingerprint, two ledger rows, nothing taken twice, a refused file rejected with its row', async () => {
  const now = ago(0);
  const box = inbox(folderTransport(tmp('inbox')), quiet);
  const result = carResult({ car: 218, pr: 9310, head: HEAD, status: 'ready', repo: REPO, now });
  const run = testRunFile('run-9310', now);
  const put = async () => {
    for (const f of [result, run]) assert.equal((await box.put(f)).ok, true);
  };
  await put();
  const first = await ingestInbox({ box, max: 10, cfg: config() });
  assert.deepEqual([first.appended, first.shadowed, first.rejected, first.stopped], [1, 1, [], null]);
  const events = () => query(`SELECT stage, pr, head FROM ${T('car_events')} WHERE pr IN UNNEST([9310, 9311, 9312])`, { token });
  assert.deepEqual(await events(), [{ stage: 'handed_back', pr: '9310', head: HEAD }]);
  assert.deepEqual(await query(`SELECT COUNT(*) AS n FROM ${T('test_runs')} WHERE run_id = 'run-9310'`, { token }), [{ n: '0' }], 'a shadow kind: its rows are the direct writer\'s');
  const ledger = () => query(`SELECT file, kind, outcome, tests_total, verdict, seconds FROM ${T('inbox_ledger')} ORDER BY kind, file`, { token });
  const two = [
    { file: fileName(result), kind: 'car-result', outcome: 'appended', tests_total: null, verdict: null, seconds: null },
    { file: fileName(run), kind: 'test-run', outcome: 'shadowed', tests_total: '10', verdict: 'PASSED', seconds: '5' },
  ];
  assert.deepEqual(await ledger(), two);

  await put();
  const again = await ingestInbox({ box, max: 10, cfg: config() });
  assert.deepEqual([again.appended, again.shadowed, again.again], [0, 0, 2]);
  assert.deepEqual([await ledger(), (await events()).length], [two, 1]);

  const unnamed = carResult({ car: 218, pr: 9311, head: HEAD, status: 'ready', repo: REPO, now });
  unnamed.rows.car_events[0].source = null;
  const untimed = carResult({ car: 218, pr: 9312, head: HEAD, status: 'ready', repo: REPO, now });
  untimed.rows.car_events[0].ts = 'not a moment';
  for (const f of [unnamed, untimed]) fs.writeFileSync(path.join(box.where, fileName(f)), JSON.stringify(f));
  const refused = await ingestInbox({ box, max: 10, cfg: config() });
  const why = new Map(refused.rejected.map((r) => [r.file, r.reason]));
  assert.match(String(why.get(fileName(unnamed))), /lacks source, which car_events requires/);
  assert.match(String(why.get(fileName(untimed))), /^the journal refused its rows: .*ts is TIMESTAMP, and not a moment is not one/);
  const rejected = await query(`SELECT file FROM ${T('inbox_ledger')} WHERE outcome = 'rejected' ORDER BY file`, { token });
  assert.deepEqual(rejected.map((r) => r.file), [fileName(unnamed), fileName(untimed)].sort());
  assert.equal((await events()).length, 1, 'a refused file leaves no row');
});

// protects: #725 C11, an earlier install's ledger claim skipping a clean reinstall's hand-back of the same car, PR, head and status
test("the station on SQLite: an install with an id takes a file an earlier install of the repository claimed, and never takes it twice itself", async () => {
  const now = ago(0);
  const handBack = () => carResult({ car: 725, pr: 9330, head: HEAD, status: 'ready', repo: REPO, now });
  const named = (installId) => ({ deployment: 'shop-725', repo: REPO, installId });
  const ingest = async (installId) => {
    const box = inbox(folderTransport(tmp(`inbox-${installId}`)), quiet);
    assert.equal((await box.put(handBack())).ok, true);
    return ingestInbox({ box, max: 10, cfg: named(installId) });
  };
  assert.equal((await ingest(null)).appended, 1, 'the install from before #674');
  assert.equal((await ingest('deadbeef')).appended, 1, 'a clean reinstall');
  assert.equal((await ingest('cafe0123')).appended, 1, 'another clean reinstall');
  const box = inbox(folderTransport(tmp('inbox-again')), quiet);
  await box.put(handBack());
  const again = await ingestInbox({ box, max: 10, cfg: named('cafe0123') });
  assert.deepEqual([again.appended, again.again], [0, 1], 'its own claim holds');
  assert.equal((await ingest(null)).again, 1, 'an install with no id reads every claim, as before');
  const stamps = await query(`SELECT repo FROM ${T('inbox_ledger')} WHERE file = '${fileName(handBack())}' ORDER BY repo`, { token });
  assert.deepEqual(stamps.map((r) => r.repo), [REPO, `${REPO}@cafe0123`, `${REPO}@deadbeef`]);
});

// protects: the tick's train inputs written to SQLite but never read back, so every tick writes them again
test("ingestInputs writes train_inputs on SQLite, latestSql's pair reads the newest value of each back, and nothing unchanged is written again", async () => {
  const file = path.join(tmp('inputs'), 'train-inputs.json');
  const road = (ticked) => () => [{ train: 9218, go: ticked.map((t, i) => ({ name: `Box ${i + 1}`, ticked: t })), weekly: 'default', tails: [], cars: [] }];
  const tick = (ticked, at) => ingestInputs({ read: road(ticked), file, now: () => new Date(at) });
  assert.deepEqual((await tick([true, false], '2026-11-03T10:00:00.000Z')).written.map((v) => `${v.input} ${v.value}`), ['go x-', 'weekly_window default', 'go:Box 1 ticked', 'go:Box 2 unticked']);
  fs.rmSync(file);
  assert.deepEqual((await tick([true, true], '2026-11-03T10:05:00.000Z')).written.map((v) => `${v.input} ${v.value}`), ['go xx', 'go:Box 2 ticked']);
  const back = await query(latestSql([9218]), { token });
  assert.deepEqual(back.map((r) => [r.input, r.value, r.said_at]).sort(), [['go', 'xx', '2026-11-03T10:05:00Z'], ['go:Box 1', 'ticked', '2026-11-03T10:00:00Z'], ['go:Box 2', 'ticked', '2026-11-03T10:05:00Z'], ['weekly_window', 'default', '2026-11-03T10:00:00Z']]);
  fs.rmSync(file);
  assert.deepEqual((await tick([true, true], '2026-11-03T10:10:00.000Z')).written, []);
});

// protects: the car report's journal section on SQLite reading no rows, or a computed boolean that is never 'true'
test("journal-check's queries on a fixture journal: every check reads its rows, and the inbox's parity holds a file and its direct rows in step", async () => {
  const at = ago(2 * H);
  const sec = at.getTime() / 1000;
  const iso = at.toISOString();
  const review = { pr: 9320, head: HEAD, reviewer: 'sonnet', recorded_at: iso, source: 'claude-pr', round: 1, gate: 'PASS', seconds: 64 };
  const findings = ['S1', 'S2'].map((id) => ({ pr: 9320, head: HEAD, finding_id: id, recorded_at: iso, source: 'car-report', reviewer: 'sonnet', round: 1 }));
  const files = [
    carResult({ car: 218, pr: 9320, head: HEAD, status: 'ready', repo: REPO, now: at }),
    testRunFile('run-9320', at),
    envelope({ kind: 'car-review', repo: REPO, subject: { reviewer: 'sonnet', pr: 9320, head: HEAD }, rows: { review_runs: [review], findings }, producer: 'claude-pr.mjs', now: at }),
  ];
  const box = inbox(folderTransport(tmp('check')), quiet);
  for (const f of files) assert.equal((await box.put(f)).ok, true);
  const goAt = ago(3 * H);
  const fx = fixtureJournal({
    rows: {
      trains: [stateRow(9218, 'running', at)],
      gate_runs: mine([gateRun('go-218', goAt), gateRun('go-219', goAt, { car_issue: 219 })]),
      train_events: mine([trainEventRow({ train: 9218, stage: 'lease_released', key: 'lease-218', ts: iso, carIssue: 218, source: 'lease', recordedAt: iso })]),
      inbox_ledger: mine(files.map((f, i) => ledgerRow(fileName(f), i ? 'shadowed' : 'appended', iso, { file: f }))),
      test_runs: mine([testRun('run-9320', at)]),
      review_runs: mine([review]),
      findings: mine(findings),
    },
    asRows: {
      cars_latest: mine([218, 219].map((car) => ({ pr: car + 9102, car_issue: car, train_issue: 9218, state: 'MERGED', branch: `feat/${car}-x`, opened_at: sec }))),
      car_events_latest: mine(['merged', 'handed_back'].map((stage) => ({ pr: 9320, head: HEAD, stage }))),
      review_runs_latest: mine([{ ...review, recorded_at: sec }, { ...review, round: null, gate: 'FAIL', seconds: 9, recorded_at: sec + 60 }]),
      test_runs_latest: mine([{ run_id: 'run-9320', tests_total: 10, verdict: 'PASSED', run_seconds: 5, started_at: sec }]),
      test_runs_cars: mine([{ car_pr: 9320, run_id: 'run-9320' }]),
    },
  });
  const repository = { nameWithOwner: 'example-owner/example-repo' };
  const gh = (args) => (args[0] === 'pr' ? [{ number: 9320, headRefName: 'feat/218-x', title: 'x' }] : args[1] === 'graphql' ? { data: { repository: { issue: { repository, subIssues: { nodes: [218, 219].map((number) => ({ number, repository })) } } } } } : { body: '**State:** running.', url: 'https://github.com/example-owner/example-repo/issues/9218' });
  const { lines, gaps } = await checkJournal({ trains: [9218], token, queryImpl: async (sql, o) => fx.query(sql, o?.params ?? null), gh, deployment: null, box });
  assert.deepEqual(lines.slice(0, -1), [
    'OK    #9218: 1 merged car PR, each with its car, merge, review and test rows',
    'OK    #9218: state running, as its State line says',
    `!!    #9218 car #219: a gate GO at ${second(goAt)} and no lease released after it, though the car has merged`,
    "OK    inbox_ledger: over the last 14 days no file rejected, and every appended file's rows in the journal",
    `OK    inbox ${box.where}: 3 files, each with its row in inbox_ledger`,
    'OK    parity test-run: 1 over the last 14 days, each the same in its file and in test_runs',
    'OK    parity car-review: 1 over the last 14 days, each the same in its file and in review_runs',
    `OK    repo column: on all ${TABLES.length} journal tables`,
  ]);
  assert.match(String(lines.at(-1)), new RegExp(`^OK {4}rows of ${REPO}: \\d+ \\(`));
  assert.equal(gaps, 1);
  fx.close();
});

// protects: a BigQuery text changed on its way into a dialect pair
test("on BigQuery every changed query's text is byte for byte today's", () => {
  const texts = { previousSql: previousSql(9218), KNOWN_SQL, latestSql: latestSql([9218, 9219]), prRowsSql: prRowsSql([9300, 9301]), repoColumnSql: repoColumnSql(), inboxNamesSql: inboxNamesSql(), ledgerSql: ledgerSql(), testParitySql: testParitySql(), reviewParitySql: reviewParitySql(), gateSql: gateSql([9218, 9219]) };
  assert.deepEqual(Object.fromEntries(Object.entries(texts).map(([name, pair]) => [name, shortHash(pair.bigquery)])), {
    previousSql: 'e4c14c7c2570',
    KNOWN_SQL: 'b800c002ef05',
    latestSql: 'c448924ea0ce',
    prRowsSql: '991abc4bb4d0',
    repoColumnSql: 'f93853c166b3',
    inboxNamesSql: '5763f75b500c',
    ledgerSql: 'ed73ea5f9ce2',
    testParitySql: '0ad64c7e2eb9',
    reviewParitySql: '77fb4891e370',
    gateSql: '61fb77d8a370',
  });
});
