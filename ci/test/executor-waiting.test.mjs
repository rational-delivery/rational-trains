// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { boot, cleanUp, SIGNER, tmp } from './fixtures/bundle-run.mjs';
import { copySystem } from './fixtures/product.mjs';
import { stateDir } from '../../lib/files.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { coordinate } from '../../lib/test-executor/coordinator.mjs';
import { kubernetesExecutor } from '../../lib/test-executor/kubernetes.mjs';
import { mergeParts } from '../merge-parts.mjs';
import { testsEndEvent } from '../../quality/write-test-run.mjs';
import { NOT_RUN } from '../../lib/test-executor/port.mjs';
import { rideBars } from '../../quality/ride.mjs';
import { wrapperRow } from '../../quality/testRuns.mjs';
import { build } from '../../train/snapshot.mjs';
import { roadOf } from '../../train/ops/core/road.mjs';
import { lightStatus } from '../../train/status/board-view.mjs';
import { bqIso } from '../../lib/time.mjs';

after(cleanUp);

const here = path.dirname(fileURLToPath(import.meta.url));
const DIGEST = `sha256:${'cd'.repeat(32)}`;
const CLUSTER = { context: 'lab', namespace: 'rt-tests', registry: null, pullSecret: null };
const [PR, CAR, TRAIN] = [4321, 2230, 2235];
const QUOTA = 'exceeded quota: rt-quota, requested: cpu=4, used: cpu=8, limited: cpu=8';
const write = (/** @type {string} */ file, /** @type {string} */ text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text));

/** A fake cluster's folder (ci/test/fixtures/bin/kubectl): `files` its story. @param {Record<string, string>} files */
function cluster(files) {
  const dir = tmp('rt-2230-kube-');
  for (const [name, text] of Object.entries(files)) write(path.join(dir, name), text);
  return dir;
}
const callsOf = (/** @type {string} */ dir) => fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).slice(4, 6).join(' '));

// protects: [2230-1a11c4] a part the quota refused left silent until the run's own limit, or never started once room freed
test('[2230-1a11c4] a part the quota refuses reads as waiting (quota), its Job is nudged, and the run starts once room frees', { timeout: 60_000 }, async () => {
  const dir = cluster({ 'parts.json': JSON.stringify([{ exit: 0 }, { exit: 0 }]), quota: '1', room: 'nudge 2', 'source.tgz': 'the packed tree' });
  process.env.RT_FAKE_KUBE = dir;
  let said = '';
  /** @type {string[][]} */
  const marks = [];
  const at = { cluster: CLUSTER, signer: SIGNER, environment: { file: '.env', names: [], secret: null }, reports: `folder:${tmp('rt-2230-reports-')}`, pollMs: 10, nudgeMs: 0, limitMs: 10_000 };
  const executor = kubernetesExecutor({ ...at, out: { write: (t) => (said += t) }, mark: (stage, detail) => marks.push([stage, detail]), collect: async () => ({ status: 0 }) });
  const result = await executor.run({ run: 'car-2230-room', image: `registry.example.test/rt/runner@${DIGEST}`, source: path.join(dir, 'source.tgz'), env: {}, resources: { machine: null }, parts: 2 });
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual([result.value.status, result.value.notRun, result.value.parts.map((p) => p.report)], [0, undefined, [true, true]], said);
  assert.match(said, new RegExp(`^== waiting \\(quota\\): ${QUOTA}; the run starts when room frees, and is not run past 60 min$`, 'm'));
  assert.match(said, /^== resumed: every part has its Pod, after \d+ s waiting \(quota\)$/m);
  assert.deepEqual(marks.map(([stage]) => stage), ['tests_waiting', 'tests_resumed']);
  assert.equal(marks[0][1], `waiting (quota): ${QUOTA}`);
  assert.equal(callsOf(dir).filter((c) => c === 'annotate job').length, 2, 'nudged until room freed');
});

// protects: round 1's S2, an events read that fails read as room, a false resumption journaled and the wait's clock restarted
test('#2230 an events read that fails neither starts nor ends a wait: one waiting, one resumption', { timeout: 60_000 }, async () => {
  const dir = cluster({ 'parts.json': JSON.stringify([{ exit: 0 }, { exit: 0 }]), quota: '1', room: 'read 5', 'event-blips': '2', 'source.tgz': 'the packed tree' });
  process.env.RT_FAKE_KUBE = dir;
  /** @type {string[]} */
  const marks = [];
  const at = { cluster: CLUSTER, signer: SIGNER, environment: { file: '.env', names: [], secret: null }, reports: `folder:${tmp('rt-2230-reports-')}`, pollMs: 10, nudgeMs: 60_000, limitMs: 10_000, out: { write: () => {} } };
  const result = await kubernetesExecutor({ ...at, mark: (stage) => marks.push(stage), collect: async () => ({ status: 0 }) }).run({ run: 'car-2230-blip', image: `registry.example.test/rt/runner@${DIGEST}`, source: path.join(dir, 'source.tgz'), env: {}, resources: { machine: null }, parts: 2 });
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(marks, ['tests_waiting', 'tests_resumed']);
});

// protects: round 1's S1 and C1, a run none of whose parts ever ran merged into a FAILED verdict
test('#2230 a run whose every part expired is not run: nothing merged or recorded, exit 75', async () => {
  const checkout = tmp('rt-2230-checkout-');
  fs.mkdirSync(path.join(checkout, 'node_modules'));
  const reports = tmp('rt-2230-reports-');
  const parts = [1, 2, 3].map((part) => ({ part, status: NOT_RUN.exit, report: false, expired: true }));
  const executor = { name: /** @type {const} */ ('kubernetes'), run: async () => ({ ok: /** @type {const} */ (true), value: { status: NOT_RUN.exit, notRun: NOT_RUN.why, log: null, reports: `folder:${reports}`, seconds: { run: 1, provision: null }, parts } }) };
  const r = await coordinate({ executor, spec: { run: 'r-all', image: null, source: '/x.tgz', env: {}, resources: { machine: null }, parts: 1 }, capacity: { fit: 3, why: 'room' }, reports, checkout, say: () => {} });
  assert.ok(r.ok);
  assert.deepEqual([r.value.status, r.value.notRun], [NOT_RUN.exit, NOT_RUN.why]);
  assert.deepEqual(fs.readdirSync(reports), [], 'no merge, no record');
});

// protects: round 1's C2, a part that never ran read as its gates' failure (the suite its own), or a part's own failure read as not run
test('#2230 a merge whose suite owner expired is not run; a part that failed still fails it', async () => {
  const kube = tmp('rt-2230-merge-');
  partReports(kube, 3);
  for (const k of [1, 2]) {
    const plan = path.join(kube, 'reports', String(k), 'part.json');
    fs.writeFileSync(plan, JSON.stringify({ ...JSON.parse(fs.readFileSync(plan, 'utf8')), owners: { static: 1, suite: 3 } }));
    const record = path.join(kube, 'reports', String(k), 'part-run.json');
    fs.writeFileSync(record, JSON.stringify({ ...JSON.parse(fs.readFileSync(record, 'utf8')), SUITE_COMMAND: 'cmd:true', SUITE_REPORT: 'none' }));
  }
  const dirs = [1, 2].map((k) => path.join(kube, 'reports', String(k)));
  const report = { gates: null, measured: () => [] };
  const notRun = await mergeParts(dirs, path.join(kube, 'out-1'), { expired: [3], afterTests: () => {}, report });
  assert.deepEqual([notRun.verdict, notRun.failedGates], [NOT_RUN.verdict, []]);
  const failed = await mergeParts(dirs, path.join(kube, 'out-2'), { expired: [3], failed: ['part 2/3 failed, exit 1'], afterTests: () => {}, report });
  assert.deepEqual([failed.verdict, failed.failedGates], ['FAILED', ['parts']]);
});

// protects: round 1's C3, a run in one part whose wait expired ending its ride as FAILED
test("#2230 a run in one part that expired ends with not run, from its launcher's word alone", () => {
  const event = testsEndEvent({ run: 'r1', exit: NOT_RUN.exit, commit: 'c0ffee1', branch: 'b', notRun: NOT_RUN.why });
  assert.equal(event.detail, NOT_RUN.words);
});

/** A store that answers `status` once it listens, `after` ms from now, on a port no one holds before; its requests counted. @param {number} status @param {number} after */
async function lateStore(status, after) {
  const probe = http.createServer();
  await new Promise((ok) => probe.listen(0, '127.0.0.1', () => ok(undefined)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (probe.address());
  await new Promise((ok) => probe.close(ok));
  const asked = { n: 0 };
  const store = http.createServer((req, res) => (asked.n++, res.writeHead(status).end('not a tarball')));
  setTimeout(() => store.listen(port, '127.0.0.1'), after);
  return { url: `http://127.0.0.1:${port}/source.tgz`, asked, close: () => store.close() };
}

// protects: a Pod whose network answers nothing in its first second (its NetworkPolicy not yet applied) failing the run, or an HTTP refusal fetched again
test("#2230 a Pod's first seconds: a source fetch with no answer is tried again until the store answers; an HTTP status is final", { timeout: 60_000 }, async () => {
  const late = await lateStore(200, 1500);
  const fetched = await boot({ RUN_SOURCE_GET: late.url, RUN_REPORT_PUT: '' }, 'run-2230-late');
  late.close();
  assert.equal(late.asked.n, 1, fetched.out);
  assert.doesNotMatch(fetched.out, /could not be fetched/);
  assert.notEqual(fetched.status, 64, 'fetched: it fails later, at the tarball it was given');

  const refusing = await lateStore(403, 0);
  await new Promise((ok) => setTimeout(ok, 100));
  const refused = await boot({ RUN_SOURCE_GET: refusing.url, RUN_REPORT_PUT: '' }, 'run-2230-403');
  refusing.close();
  assert.deepEqual([refused.status, refusing.asked.n], [64, 1], refused.out);
  assert.match(refused.out, /!! the source bundle could not be fetched \(403\): no test ran/);
});

const LANE = (/** @type {number} */ pass) => `ℹ tests ${pass}\nℹ pass ${pass}\nℹ fail 0\n`;
/** Part k's report folder, by #2225's shape, as the fake cluster puts it. @param {string} dir @param {number} parts */
function partReports(dir, parts) {
  for (let k = 1; k <= parts; k++) {
    const at = (/** @type {string} */ name) => path.join(dir, 'reports', String(k), name);
    for (const name of ['lint', 'format', 'typecheck', 'ci', 'reviewer']) write(at(`${name}.status`), '0\n');
    for (const name of ['lint', 'format', 'typecheck']) write(at(`${name}.txt`), '');
    for (const name of ['ci', 'reviewer']) write(at(`${name}.txt`), LANE(1));
    write(at('vitest.txt'), 'no tests ran: RT_TEST_COMMAND is none\n');
    write(at('vitest.status'), 'none\n');
    write(at('static.txt'), 'the static stage: nothing to run\n');
    write(at('part.json'), JSON.stringify({ part: k, parts, inputs: 'd1g35t', loads: [3, 3, 3], owners: { static: 1 }, files: { ci: [1, 1, 1], reviewer: [1, 1, 1] } }));
    write(at('part-run.json'), JSON.stringify({ SUITE_COMMAND: 'none', SUITE_REPORT: '', PRODUCT_LANES: '', SYSTEM_LANES: 'run', APP_SRC: '', RT_GATES: 'tests lint format typecheck lanes', RT_STATIC_MISSING: '', app: '.', vitest: [], coverage: [] }));
    write(at('summary.json'), JSON.stringify({ commit: 'c0ffee1', seconds: 100, version: '0.8.6', nodeVersion: '22.11.0' }));
  }
}

const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir }).status, 0);

/** A product with the system copied in and its real recorders; `project` its journal's, none for SQLite. @param {string} project */
function product(project) {
  const dir = path.join(tmp('rt-2230-product-'), 'product');
  fs.cpSync(path.join(here, 'fixtures/blank-product'), dir, { recursive: true });
  copySystem(path.join(dir, 'rational-trains'), { tests: false });
  const { name } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ name, lockfileVersion: 3, requires: true, packages: { '': { name } } }));
  fs.appendFileSync(path.join(dir, 'rational-trains.product.conf'), '\nRT_STATIC_BASELINES=none\nRT_APP_ENV_SECRET=none\nRT_SYSTEM_LANES=skip\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'rational-trains.env\n');
  fs.writeFileSync(path.join(dir, 'rational-trains.env'), `RT_GCP_PROJECT=${project}\nRT_DATASET=example_dataset\nRT_REPO_OWNER=example-owner\nRT_REPO_NAME=example-product\n`);
  fs.mkdirSync(path.join(dir, 'node_modules'));
  git(dir, 'init', '-q', '-b', 'feat/2230-x');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fixture');
  return dir;
}

const LIMIT_MS = 240_000;
const QUOTAS = { items: [{ metadata: { name: 'rt-quota' }, status: { hard: { 'requests.cpu': '12' }, used: { 'requests.cpu': '0' } } }] };
const BIGQUERY = pathToFileURL(path.join(here, 'fixtures/bigquery-journal.mjs')).href;

/**
 * A journal's world, SQLite or the BigQuery stand-in: its home, its product and the file its rows land in.
 * @param {'sqlite' | 'bigquery'} store
 */
function world(store) {
  const home = tmp('rt-2230-home-');
  const [bin, answers] = [path.join(home, 'bin'), path.join(home, 'answers')];
  write(path.join(bin, 'oras'), `#!/bin/sh\n[ "$1" = resolve ] && echo '${DIGEST}'\n`);
  fs.chmodSync(path.join(bin, 'oras'), 0o755);
  write(path.join(answers, 'gh.out'), `${JSON.stringify([{ number: PR }])}\n`);
  write(path.join(answers, 'gcloud.out'), 'stand-in-token\n');
  const cloud = path.join(home, 'cloud.db');
  const journal = store === 'sqlite' ? path.join(stateDir(home, null), 'journal.db') : cloud;
  const backend = store === 'sqlite' ? { RT_GCP_PROJECT: 'none' } : { NODE_OPTIONS: `--import=${BIGQUERY}`, BQ_JOURNAL_FILE: cloud, BQ_JOURNAL_PASS: 'http://127.0.0.1:' };
  return { home, bin, answers, journal, backend, dir: product(store === 'sqlite' ? 'none' : 'example-project') };
}

/**
 * One cloud-test.sh run in Kubernetes through the fake cluster: three parts by the quota, `quota` the parts it refuses,
 * `room` when it frees, `wait` RT_TEST_WAIT_SECONDS. @param {ReturnType<typeof world>} w @param {{ quota: string, room?: string, wait: number }} o
 */
function launch(w, { quota, room, wait }) {
  const kube = cluster({ 'parts.json': JSON.stringify([{ exit: 0 }, { exit: 0 }, { exit: 0 }]), 'quotas.json': JSON.stringify(QUOTAS), quota, ...(room ? { room } : {}) });
  partReports(kube, 3);
  const rest = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(RUN_|VITEST_|NODE_TEST_CONTEXT$|NODE_OPTIONS$|RT_|XDG_|GCLOUD_|REPORTS_BUCKET$|BUILD_ID$|BQ_)/.test(k)));
  const env = {
    ...rest, HOME: w.home, RT_TEST_REAL_HOME: w.home, TMPDIR: tmp('rt-2230-tmp-'), PATH: `${w.bin}${path.delimiter}${process.env.PATH}`, npm_config_update_notifier: 'false', RT_QUALITY_OFF: '0', RT_STUB_ANSWERS: w.answers,
    RT_REPO_OWNER: 'example-owner', RT_REPO_NAME: 'example-product', RT_DATASET: 'example_dataset', RT_TEST_EXECUTOR: 'kubernetes', RT_KUBERNETES_CONTEXT: 'lab', RT_KUBERNETES_NAMESPACE: 'rt-tests', RT_KUBERNETES_REGISTRY: 'registry.example.test/rt/runner', RT_TEST_BUNDLE_SIGNER: SIGNER, RT_FAKE_KUBE: kube, RT_TEST_WAIT_SECONDS: String(wait), ...w.backend,
  };
  const child = spawn('bash', ['rational-trains/ci/cloud-test.sh', '--no-local-static'], { cwd: w.dir, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const limit = setTimeout(() => child.pid && process.kill(-child.pid, 'SIGKILL'), LIMIT_MS);
  return /** @type {Promise<{ status: number | null, out: string, cache: any, reports: string }>} */ (
    new Promise((resolve) =>
      child.on('close', (status) => {
        clearTimeout(limit);
        const file = path.join(w.home, '.cache/rt-cloud-test/feat-2230-x.json');
        resolve({ status, out, cache: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null, reports: path.join(stateDir(w.home, null), 'reports') });
      }),
    )
  );
}

/** A journal's rows of one run, as its tables hold them; openDatabase keeps the file open for the process. @param {string} file @param {string} run */
function rowsOf(file, run) {
  const db = openDatabase(file);
  const events = db.prepare('SELECT event_id, recorded_at, stage, pr, ts, reviewer, head, detail, link FROM car_events WHERE event_id LIKE ? ORDER BY ts').all(`${run}:%`);
  const runs = db.prepare('SELECT run_id, source, pr, branch, "commit", verdict, exit_code, started_at, wall_seconds, run_seconds, tests_total, tests_passed, tests_skipped, files_total, coverage_build, dirty FROM test_runs WHERE run_id = ? ORDER BY source').all(run);
  return { events, runs };
}

/** @type {Promise<{ resumed: Awaited<ReturnType<typeof launch>>, expired: Awaited<ReturnType<typeof launch>>, journal: string }> | null} */
let sqliteRuns = null;
const sqliteWorld = () =>
  (sqliteRuns ??= (async () => {
    const w = world('sqlite');
    const resumed = await launch(w, { quota: '2', room: 'read 3', wait: 600 });
    const expired = await launch(w, { quota: '2', wait: 2 });
    return { resumed, expired, journal: w.journal };
  })());

/** What every expired run says: exit 75, its merge not run, its journal's rows not run and never failed. @param {Awaited<ReturnType<typeof launch>>} run @param {string} journal */
function assertNotRun(run, journal) {
  assert.equal(run.status, NOT_RUN.exit, run.out);
  const name = run.cache.run;
  assert.match(run.out, new RegExp(`^!! not run \\(waited too long\\): ${QUOTA}, for \\d+ s; the Job is deleted, and no verdict of its tests recorded$`, 'm'));
  assert.match(run.out, /^ {3}PARTS part 3\/3 never ran: not run \(waited too long\)$/m);
  const merged = JSON.parse(fs.readFileSync(path.join(run.reports, name, 'summary.json'), 'utf8'));
  assert.deepEqual([merged.verdict, merged.failedGates, merged.parts], [NOT_RUN.verdict, [], { count: 3, problems: [], expired: ['part 3/3 never ran: not run (waited too long)'] }], 'two parts ran and passed: the third never ran');
  assert.deepEqual([run.cache.exit, run.cache.verdict, run.cache.notRun], [NOT_RUN.exit, NOT_RUN.verdict, NOT_RUN.why]);
  const { events, runs } = rowsOf(journal, name);
  assert.deepEqual(runs.map((r) => [r.source, r.verdict, r.exit_code, r.tests_total, r.tests_passed, r.files_total]), [['build', NOT_RUN.verdict, null, null, null, null], ['wrapper', NOT_RUN.verdict, NOT_RUN.exit, null, null, null]], 'no count, no pass, never failed');
  assert.deepEqual(events.map((e) => e.stage), ['tests_start', 'tests_waiting', 'tests_wait_expired', 'tests_end']);
  assert.deepEqual(events.map((e) => Number(e.pr)), [PR, PR, PR, PR]);
  assert.equal(events.at(-1).detail, NOT_RUN.words);
  assert.match(events[2].detail, new RegExp(`^not run \\(waited too long\\): \\d+ s waiting \\(quota\\), ${QUOTA}$`));
  return { events, runs };
}

// protects: [2230-49d0df] a run whose wait for room expired recorded as failed, as passed, with counts, or not recorded at all
test('[2230-49d0df] past its wait for room a run is not run (waited too long), never failed: cloud-test.sh on SQLite and on BigQuery, two of its three parts done', { timeout: LIMIT_MS * 3 }, async () => {
  const { expired, journal } = await sqliteWorld();
  assertNotRun(expired, journal);

  const w = world('bigquery');
  const run = await launch(w, { quota: '2', wait: 2 });
  assertNotRun(run, w.journal);
  assert.equal(fs.existsSync(path.join(w.home, '.rational-trains/journal.db')), false, 'BigQuery, never a local journal');

  const row = wrapperRow({ run: 'r1', exit: NOT_RUN.exit, commit: 'c0ffee1', branch: 'b', notRun: NOT_RUN.why });
  assert.deepEqual([row.verdict, row.tests_total, row.exit_code], [NOT_RUN.verdict, null, NOT_RUN.exit], "the launcher's word alone, a run in one part with no summary");
});

/** The snapshot of one car from a journal's rows, through build(), then the pane's light status, as JSON. @param {{ events: any[], runs: any[] }} rows */
function paneCar({ events, runs }) {
  const trains = [{ train_issue: String(TRAIN), state: 'running', state_at: '1765000000', kind: 'standard', short_name: 'Any Cluster', version: '0.8.6' }];
  const cars = [{ pr: PR, car_issue: CAR, train_issue: TRAIN, state: 'OPEN', branch: 'feat/2230-x', opened_at: events[0]?.ts }];
  const tests = runs.filter((r) => r.source === 'wrapper');
  const status = { rows: { cars, reviews: [], tests, costs: [], steps: [], gates: [], handbacks: [], roles: [], events, inputs: [{ train_issue: String(TRAIN), input: 'roster', value: String(CAR), said_at: events[0]?.ts }], trains }, error: null };
  const at = new Date().toISOString();
  const snapshot = build({ trains }, /** @type {any} */ ({ by: 'heartbeat', at, repo: 'example-owner/example-product', deployment: null, rowsAt: at, journalError: null, dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, systemName: 'Shop', inbox: { rows: [], at, error: null }, inputsAt: at, inputsReadAt: at, status, previous: null, question: null }));
  const pane = JSON.parse(JSON.stringify(lightStatus(snapshot.status)));
  const car = pane.trains[0].cars.find((/** @type {any} */ c) => c.car === CAR);
  assert.ok(car, JSON.stringify(pane.trains[0].cars));
  return car;
}
const testsStep = (/** @type {any} */ car, now = Date.now()) => roadOf(car, ['codex'], now).steps.find((s) => s.name === 'tests');
/** The ride's events as carRideEvents reads them: the journal's rows, each moment an ISO string. @param {any[]} events */
const ride = (events, now = new Date().toISOString()) => rideBars(events.map((e) => ({ ...e, ts: bqIso(e.ts) })), { now }).map((b) => [b.name.replace(/\d+ min/, 'N min'), b.tag ?? 'milestone']);
const upTo = (/** @type {any[]} */ events, /** @type {string} */ stage) => events.slice(0, events.findIndex((e) => e.stage === stage) + 1);

// protects: [2230-ebf54a] a wait, its resumption or its expiry lost between the journal and the ride or the Factory Center's road, or a waiting run read as running or failed
test('[2230-ebf54a] the ride and the road, from the journal through the pane: waiting time, resumption, and expiry as not run', { timeout: LIMIT_MS * 2 }, async () => {
  const { resumed, expired, journal } = await sqliteWorld();
  assert.equal(resumed.status, 0, resumed.out);
  assert.match(resumed.out, /^== resumed: every part has its Pod, after \d+ s waiting \(quota\)$/m);
  const first = rowsOf(journal, resumed.cache.run);
  assert.deepEqual(first.events.map((e) => e.stage), ['tests_start', 'tests_waiting', 'tests_resumed', 'tests_end']);
  const last = rowsOf(journal, expired.cache.run);

  const waiting = paneCar({ events: upTo(last.events, 'tests_waiting'), runs: first.runs });
  assert.deepEqual(waiting.events.find((/** @type {any} */ e) => e.stage === 'tests_waiting').detail, `waiting (quota): ${QUOTA}`, 'the reason kept through the pane');
  assert.deepEqual(testsStep(waiting, Date.parse(bqIso(last.events[1].ts) ?? '') + 12 * 60_000), { name: 'tests', mark: 'doing', count: 'waiting (quota) 12 min' });
  assert.deepEqual(ride(upTo(last.events, 'tests_waiting')), [['tests waiting (quota)', 'active'], ['waiting (quota) N min', 'active']], 'a run that waits never reads as running');

  const back = paneCar({ events: upTo(first.events, 'tests_resumed'), runs: [] });
  assert.match(testsStep(back).count, /^waited \d+ min$/);
  assert.equal(testsStep(back).mark, 'doing');

  const both = paneCar({ events: [...first.events, ...last.events], runs: [...first.runs, ...last.runs] });
  assert.deepEqual(testsStep(both), { name: 'tests', mark: 'todo', count: 'not run (waited too long, 0 min)' }, 'never failed');
  assert.deepEqual(ride([...first.events, ...last.events]), [
    ['tests PASSED', 'done'],
    ['waiting (quota) N min', 'done'],
    ['tests resumed', 'milestone'],
    ['tests not run (waited too long)', 'done'],
    ['waiting (quota) N min', 'done'],
  ]);
  const gone = paneCar({ events: last.events.filter((e) => e.stage !== 'tests_end'), runs: [] });
  assert.deepEqual(testsStep(gone).mark, 'todo', "the expiry's own event ends the run, its tests_end not yet written");
});
