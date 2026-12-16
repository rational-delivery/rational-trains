// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { copySystem } from './fixtures/product.mjs';
import { analysersVerdict, NO_ENGINE, readImagePins } from '../../lib/image-tools.mjs';
import { placeOf } from '../../lib/test-executor/select.mjs';
import { validate } from '../../lib/result-file.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { summarise } from '../report.mjs';
import { runnerText } from '../run-scope.mjs';
import { testsLine } from '../../cloud-reviewer/lib/report-tests.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { priceRow, runRow, RUNNER_COLUMNS, wrapperRow } from '../../quality/testRuns.mjs';
import { rowsFor, testRunEnvelope } from '../../quality/write-test-run.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (/** @type {string} */ prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};

const RELEASED = '0.8.6';
const IMAGE_NODE = '20.99.0';
const SUITE = `import fs from 'node:fs';
const out = process.argv.find((a) => a.startsWith('--outputFile.json=')).slice('--outputFile.json='.length);
fs.writeFileSync(out, JSON.stringify({ numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, startTime: Date.now(), success: true,
  testResults: [{ name: process.cwd() + '/a.test.js', status: 'passed', startTime: Date.now(), endTime: Date.now(), assertionResults: [{ fullName: 'a', status: 'passed' }] }] }));
`;
// A container engine that answers and runs the step on this machine, the image's Node as FAKE_IMAGE_NODE says (#2168).
const DOCKER = `#!/usr/bin/env node
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.DOCKER_LOG, JSON.stringify(args) + '\\n');
if (args[0] === '--version') { console.log('Docker version 27.3.1, build 2c0f9d1'); process.exit(0); }
if (args[0] === 'image' && fs.existsSync(process.env.DOCKER_LOG + '.built')) console.log('sha256:' + 'e'.repeat(64));
if (args[0] === 'image') process.exit(fs.existsSync(process.env.DOCKER_LOG + '.built') ? 0 : 1);
if (args[0] === 'build') fs.writeFileSync(process.env.DOCKER_LOG + '.built', '');
if (args[0] !== 'run') process.exit(0);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k === 'PATH'));
if (process.env.FAKE_IMAGE_NODE) env.NODE_OPTIONS = "--import=data:text/javascript,Object.defineProperty(process.versions,'node',{value:'" + process.env.FAKE_IMAGE_NODE + "'})";
let i = 1;
let cwd = '/';
for (; args[i].startsWith('-'); i++) {
  if (['--rm', '--init'].includes(args[i]) || args[i].includes('=')) continue;
  const [flag, value] = [args[i], args[++i]];
  const eq = value.indexOf('=');
  if (flag === '-e' && eq === -1 && value in process.env) env[value] = process.env[value];
  if (flag === '-e' && eq !== -1) env[value.slice(0, eq)] = value.slice(eq + 1);
  if (flag === '-w') cwd = value;
}
spawn(args[i + 1], args.slice(i + 2), { cwd, env, stdio: 'inherit' }).on('exit', (code) => process.exit(code ?? 128));
`;
const RECORDER = `import fs from 'node:fs';
fs.appendFileSync(process.env.RECORDER_LOG, process.argv.slice(1).join(' ') + '\\n');
`;

const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

let system;
/** A product of the released version holding the system, one commit; `files` over it before the commit. @param {Record<string, string>} [files] */
function product(files = {}) {
  system ??= copySystem(path.join(tmp('rt-2168-system-'), 'rational-trains'), { tests: false });
  const dir = path.join(tmp('rt-2168-product-'), 'product');
  fs.cpSync(path.join(here, 'fixtures/blank-product'), dir, { recursive: true });
  fs.cpSync(system, path.join(dir, 'rational-trains'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'rational-trains/VERSION'), `${RELEASED}\n`);
  for (const lane of ['ci', 'cloud-reviewer']) {
    fs.mkdirSync(path.join(dir, `rational-trains/${lane}/test`), { recursive: true });
    fs.writeFileSync(path.join(dir, `rational-trains/${lane}/test/a.test.mjs`), "import { test } from 'node:test';\ntest('a', () => {});\n");
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ ...pkg, scripts: { test: 'node suite.mjs' } }));
  fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ name: pkg.name, lockfileVersion: 3, requires: true, packages: { '': { name: pkg.name } } }));
  fs.writeFileSync(path.join(dir, 'suite.mjs'), SUITE);
  fs.appendFileSync(path.join(dir, 'rational-trains.product.conf'), '\nRT_STATIC_BASELINES=none\nRT_APP_ENV_SECRET=none\nRT_TEST_COMMAND=test\nRT_TEST_REPORT=vitest-json\nRT_SYSTEM_LANES=run\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'rational-trains.env\n');
  fs.writeFileSync(path.join(dir, 'rational-trains.env'), 'RT_GCP_PROJECT=none\n');
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, rel), text);
  git(dir, 'init', '-q', '-b', 'feat/2168-x');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fixture');
  const bin = tmp('rt-2168-bin-');
  fs.writeFileSync(path.join(bin, 'docker'), DOCKER, { mode: 0o755 });
  const home = tmp('rt-2168-home-');
  return { dir, home, engine: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, DOCKER_LOG: path.join(home, 'docker.log') } };
}

/** Every folder of PATH but `left`'s programs, linked into one. @param {string[]} left */
function pathWithout(left) {
  const bin = tmp('rt-2168-path-');
  const linked = new Set(left);
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (!linked.has(name)) fs.symlinkSync(path.join(dir, name), path.join(bin, name));
      linked.add(name);
    }
  }
  return bin;
}

const LIMIT_MS = 120_000;
/** cloud-test.sh as a car runs it, on this machine. @param {ReturnType<typeof product>} box @param {Record<string, string>} [extra] @returns {Promise<{ status: number | null, out: string }>} */
function cloudTest(box, extra = {}) {
  const rest = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(RUN_|VITEST_|NODE_TEST_CONTEXT$|NODE_OPTIONS$|REPORTS_BUCKET$|BUILD_ID$|RT_TEST_|RT_LOCAL_RUNNER$|XDG_)/.test(k)));
  const env = { ...rest, HOME: box.home, RT_TEST_REAL_HOME: box.home, TMPDIR: tmp('rt-2168-tmp-'), RT_GCP_PROJECT: 'none', npm_config_update_notifier: 'false', ...extra };
  const child = spawn('bash', ['rational-trains/ci/cloud-test.sh'], { cwd: box.dir, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const limit = setTimeout(() => {
    out += `\n(killed after ${LIMIT_MS} ms)`;
    process.kill(-child.pid, 'SIGKILL');
  }, LIMIT_MS);
  return new Promise((resolve) => child.on('close', (status) => (clearTimeout(limit), resolve({ status, out }))));
}

const cacheFile = (box) => path.join(box.home, '.cache/rt-cloud-test/feat-2168-x.json');
const cacheOf = (box) => JSON.parse(fs.readFileSync(cacheFile(box), 'utf8'));
const inboxDir = (box) => path.join(box.home, '.rational-trains/inbox');
const inboxFiles = (box) => (fs.existsSync(inboxDir(box)) ? fs.readdirSync(inboxDir(box)).filter((f) => f.startsWith('test-run.')).map((f) => JSON.parse(fs.readFileSync(path.join(inboxDir(box), f), 'utf8'))) : []);
/** The journal's own rows, as the SQLite store keeps them; its connection is the process's. @param {ReturnType<typeof product>} box @param {string} sql */
function journal(box, sql) {
  const file = path.join(box.home, '.rational-trains/journal.db');
  return fs.existsSync(file) ? openDatabase(file).prepare(sql).all() : [];
}
const runRows = (box, run) => journal(box, `SELECT * FROM test_runs WHERE run_id = '${run}' ORDER BY source`);
const where = (r) => [r.runner, r.runner_location, r.fell_back_from, r.fallback_reason];

// protects: [2168-75edba] the runner as an executor's name, where, and a fallback as a decision
test('[2168-75edba] the test executor places local on the host name, image on its engine and version, and refuses or falls back when no engine answers', () => {
  const none = () => false;
  const docker = (/** @type {string} */ e) => e === 'docker';
  const versionOf = (/** @type {string} */ e) => (e === 'docker' ? '27.3.1' : null);
  const base = { versionOf, host: 'box-1', cloud: false };
  assert.deepEqual(placeOf({ ...base, choice: 'local', answers: docker }), { executor: 'local', engine: null, location: 'box-1', fellBackFrom: null, reason: null }, 'local never asks an engine');
  assert.deepEqual(placeOf({ ...base, choice: 'image', answers: docker }), { executor: 'image', engine: 'docker', location: 'docker 27.3.1', fellBackFrom: null, reason: null });
  assert.deepEqual(placeOf({ ...base, choice: 'image,local', answers: (e) => e === 'podman' }), { executor: 'image', engine: 'podman', location: 'podman', fellBackFrom: null, reason: null }, 'an engine with no version read');
  assert.match(String(/** @type {any} */ (placeOf({ ...base, choice: 'image', answers: none })).refused), new RegExp(`^RT_TEST_EXECUTOR=image, and ${NO_ENGINE}: nothing ran and nothing is recorded\\. .*RT_TEST_EXECUTOR=image,local`));
  assert.deepEqual(placeOf({ ...base, choice: 'image,local', answers: none }), { executor: 'local', engine: null, location: 'box-1', fellBackFrom: 'image', reason: NO_ENGINE });
});

// protects: [2168-08dcaa] the deployment check judging an image,local machine's host tools while its runs take the image, or hiding the fallback
test("[2168-08dcaa] the analysers' check reads the test executor as the run does: the runner image where an engine answers; with none, image,local this machine's tools with the fallback named, and image a failure, since every run stops", () => {
  const o = { missing: { semgrep: 'semgrep', gitleaks: null }, pins: readImagePins(), platform: 'linux', arch: 'x64', show: 'node rational-trains/train/analysers.mjs' };
  assert.deepEqual(analysersVerdict({ ...o, executor: 'image,local', engine: 'docker' }), { ok: true, note: 'in the runner image (RT_TEST_EXECUTOR=image,local, docker)' });
  const fell = analysersVerdict({ ...o, executor: 'image,local', engine: null });
  assert.equal(fell.warn, true);
  assert.match(fell.note, new RegExp(`^missing semgrep \\(RT_TEST_EXECUTOR=image,local, and ${NO_ENGINE}\\): `));
  for (const missing of [o.missing, { semgrep: null, gitleaks: null }]) {
    const stops = analysersVerdict({ ...o, missing, executor: 'image', engine: null });
    assert.deepEqual([stops.ok, stops.commands], [false, undefined], 'image with no engine fails the check, whatever the host has: every run stops');
    assert.match(stops.note, new RegExp(`^RT_TEST_EXECUTOR=image, and ${NO_ENGINE}: every run on this machine stops, exit 64, until one answers; RT_TEST_EXECUTOR=image,local `));
  }
});

// protects: [2168-75edba] a host run and an image run of one commit written as the same run, the journal unable to tell them apart
test('[2168-75edba] one commit on this machine\'s tools and in the runner image: each cache, journal row and result file names its runner and where, and the rows differ in runner and timings only', { timeout: 4 * LIMIT_MS }, async () => {
  // Its own VERSION: an image run links the image's /app files the tree lacks, and the cloud's own runner image holds one.
  const box = product({ VERSION: '1.2.3\n' });
  const host = await cloudTest(box);
  assert.equal(host.status, 0, host.out);
  const hostCache = cacheOf(box);
  const imaged = await cloudTest(box, { ...box.engine, RT_TEST_EXECUTOR: 'image' });
  assert.equal(imaged.status, 0, imaged.out);
  const imageCache = cacheOf(box);
  assert.deepEqual([hostCache.runner, hostCache.runnerLocation, imageCache.runner, imageCache.runnerLocation], ['local', os.hostname(), 'image', 'docker 27.3.1']);
  assert.equal(hostCache.commit, imageCache.commit, 'one commit');

  const [hostRows, imageRows] = [runRows(box, hostCache.run), runRows(box, imageCache.run)];
  assert.deepEqual(hostRows.map((r) => r.source), ['build', 'wrapper'], host.out);
  assert.deepEqual(imageRows.map((r) => r.source), ['build', 'wrapper'], imaged.out);
  for (const r of hostRows) assert.deepEqual(where(r), ['local', os.hostname(), null, null], r.source);
  for (const r of imageRows) assert.deepEqual(where(r), ['image', 'docker 27.3.1', null, null], r.source);
  // The settings digest holds RT_TEST_EXECUTOR itself, the one setting the two runs differ in.
  const VARYING = new Set(['run_id', 'recorded_at', 'started_at', 'vitest_seconds', 'run_seconds', 'wall_seconds', 'build_seconds', 'report_url', 'cpu_cores', 'cpu_busy_avg', 'settings_digest', 'runner', 'runner_location']);
  const same = (/** @type {Record<string, unknown>} */ r) => Object.fromEntries(Object.entries(r).filter(([k]) => !VARYING.has(k)));
  assert.deepEqual(imageRows.map(same), hostRows.map(same), 'beside the runner, ids, links and timings, the two runs are one');

  const files = inboxFiles(box);
  const byRun = (run) => files.find((f) => f.subject.run_id === run);
  for (const [run, said] of [[hostCache.run, ['local', os.hostname()]], [imageCache.run, ['image', 'docker 27.3.1']]]) {
    const file = byRun(run);
    assert.deepEqual(validate(file), []);
    assert.equal(file.rt_version, RELEASED);
    assert.deepEqual([file.rows.test_runs[0].runner, file.rows.test_runs[0].runner_location], said, run);
  }
  assert.deepEqual(
    journal(box, "SELECT run_id, runner FROM test_runs WHERE runner IS NULL"),
    [],
    'no row of either run goes without its runner',
  );
});

// protects: [2168-35d5df] an image run journalled with the Node of the host that records it, never the one the tests ran on
test("[2168-35d5df] an image run's node_version is the image's, read inside the run: its summary, cache, rows and result file, never the recording host's", { timeout: 2 * LIMIT_MS }, async () => {
  assert.notEqual(process.versions.node, IMAGE_NODE);
  const box = product();
  const run = await cloudTest(box, { ...box.engine, RT_TEST_EXECUTOR: 'image', FAKE_IMAGE_NODE: IMAGE_NODE });
  assert.equal(run.status, 0, run.out);
  const cache = cacheOf(box);
  const summary = JSON.parse(fs.readFileSync(path.join(box.home, '.rational-trains/reports', cache.run, 'summary.json'), 'utf8'));
  assert.deepEqual([summary.nodeVersion, cache.nodeVersion, cache.runner], [IMAGE_NODE, IMAGE_NODE, 'image']);
  const rows = runRows(box, cache.run);
  assert.deepEqual(rows.map((r) => [r.source, r.node_version]), [['build', IMAGE_NODE], ['wrapper', IMAGE_NODE]], run.out);
  const files = inboxFiles(box).filter((f) => f.subject.run_id === cache.run);
  assert.ok(files.length >= 1, run.out);
  for (const file of files) {
    assert.deepEqual(validate(file), []);
    assert.equal(file.node_version, IMAGE_NODE, 'the envelope carries it');
    assert.ok(!Object.hasOwn(file.rows.test_runs[0], 'node_version'), 'never its rows');
  }
});

// protects: [2168-08dcaa] an image run with no engine recorded as a failed run, or a fallback that goes unsaid and unrecorded
test('[2168-08dcaa] cloud-test.sh: RT_TEST_EXECUTOR=image with no engine stops before its start, exit 64 with the reason, nothing run or recorded; image,local runs on the host and says it fell back, in its row, cache, result file and the car report\'s line', { timeout: 3 * LIMIT_MS }, async () => {
  const PATH = pathWithout(['docker', 'podman']);
  const log = path.join(tmp('rt-2168-recorders-'), 'calls');
  const quiet = product({ 'rational-trains/quality/record-event.mjs': RECORDER, 'rational-trains/quality/write-test-run.mjs': RECORDER });
  const refused = await cloudTest(quiet, { PATH, RT_TEST_EXECUTOR: 'image', RECORDER_LOG: log });
  assert.equal(refused.status, 64, refused.out);
  assert.match(refused.out, new RegExp(`^!! RT_TEST_EXECUTOR=image, and ${NO_ENGINE}: nothing ran and nothing is recorded\\.`, 'm'));
  assert.doesNotMatch(refused.out, /== tests on this machine/, 'no run began');
  assert.equal(fs.existsSync(log), false, 'no run-start event, no row and no result file: no recorder ran');
  assert.deepEqual([fs.existsSync(cacheFile(quiet)), inboxFiles(quiet).length, fs.existsSync(path.join(quiet.home, '.rational-trains/reports'))], [false, 0, false], 'no cache, no result file, no report');

  const box = product();
  const fell = await cloudTest(box, { PATH, RT_TEST_EXECUTOR: 'image,local' });
  assert.equal(fell.status, 0, fell.out);
  assert.equal(fell.out.match(/^== RT_TEST_EXECUTOR=image,local, and no docker or podman answers here: the run is on this machine's tools/gm)?.length, 1, fell.out);
  const cache = cacheOf(box);
  const said = ['local', os.hostname(), 'image', NO_ENGINE];
  assert.deepEqual([cache.runner, cache.runnerLocation, cache.fellBackFrom, cache.fallbackReason], said);
  assert.deepEqual(runRows(box, cache.run).map((r) => [r.source, ...where(r)]), [['build', ...said], ['wrapper', ...said]], fell.out);
  const file = inboxFiles(box).find((f) => f.subject.run_id === cache.run);
  assert.deepEqual(validate(file), []);
  assert.deepEqual(where(file.rows.test_runs[0]), said);
  const line = testsLine({ tests: cache, stale: null, head: 'a'.repeat(40) });
  assert.match(line, new RegExp(`^\\*\\*Tests on this machine:\\*\\* PASSED · runner local on ${os.hostname()}, fallen back from image \\(${NO_ENGINE}\\) · `));
});

const CLOUD_TEST = fs.readFileSync(path.join(here, '../cloud-test.sh'), 'utf8');
/** The record cloud-test.sh's finish writes, as its launcher hands it the runner and where. @param {Record<string, unknown> | null} summary @param {string} runner @param {string} location */
function finished(summary, runner, location) {
  const start = CLOUD_TEST.indexOf(`printf '%s' "\${summary:-$empty}" | node -e '\n`);
  assert.ok(start >= 0, 'cloud-test.sh records the run');
  const from = CLOUD_TEST.indexOf('\n', start) + 1;
  const script = CLOUD_TEST.slice(from, CLOUD_TEST.indexOf(`\n' "$per_minute"`, from));
  const dir = tmp('rt-2168-finish-');
  const cache = path.join(dir, 'cache.json');
  const args = ['0.08', path.join(dir, 'none.json'), cache, '2026-12-14T10-00-00Z_feat-2168-x_abc1234_0a1b2c', '0', '0', '120', 'abc1234', 'feat/2168-x', runner, location, '', '', '0', 'bucket-2168', '5', path.join(dir, 'none.json')];
  const r = spawnSync(process.execPath, ['-e', script, ...args], { input: summary ? JSON.stringify(summary) : '', encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(fs.readFileSync(cache, 'utf8'));
}

// protects: [2168-75edba] a cloud run whose rows say nothing of Cloud Build, or the machine it ran on
test('[2168-75edba] a cloud run: report.mjs names cloud-build and its machine inside the build; the build row, the wrapper row from its cache, and a released result file carry them', () => {
  const dir = tmp('rt-2168-report-');
  for (const [file, text] of Object.entries({ 'vitest.json': JSON.stringify({ numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, testResults: [] }), 'lint.txt': '', 'lint.status': '0' })) fs.writeFileSync(path.join(dir, file), text);
  const env = { BUILD_ID: 'b-2168', RUN_MACHINE: 'E2_HIGHCPU_8', RUN_DIR: '2026-12-14T10-00-00Z_feat-2168-x_abc1234_0a1b2c', RUN_BRANCH: 'feat/2168-x', RUN_COMMIT: 'abc1234', VITEST_STATUS: '0' };
  const summary = summarise(dir, env, { baselineDir: tmp('rt-2168-baselines-'), changed: null, release: false });
  assert.deepEqual([summary.runner, summary.runnerLocation, summary.nodeVersion], ['cloud-build', 'E2_HIGHCPU_8', process.versions.node]);
  assert.equal(summarise(dir, { ...env, BUILD_ID: '' }, { baselineDir: tmp('rt-2168-baselines-'), changed: null, release: false }).runner, undefined, 'no build and no launcher: no runner said');
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary));
  const rows = rowsFor({ report: dir, run: env.RUN_DIR, recordedAt: '2026-12-14T10:05:00.000Z' }, { measured: () => [], version: RELEASED });
  assert.deepEqual(where(rows.runs[0]), ['cloud-build', 'E2_HIGHCPU_8', null, null]);
  const cache = { commit: 'abc1234', branch: 'feat/2168-x', run: env.RUN_DIR, exit: 1, runner: 'cloud-build', runnerLocation: 'E2_HIGHCPU_8' };
  assert.deepEqual(where(wrapperRow(cache)), ['cloud-build', 'E2_HIGHCPU_8', null, null], 'a summary that never arrived: the wrapper still knows where');
  assert.match(CLOUD_TEST, /^\[ "\$runner" = cloud-build \] && location=\$machine$/m, 'a cloud run is cloud-build on its machine');
  for (const arrived of [null, summary]) {
    const record = finished(arrived, 'cloud-build', 'E2_HIGHCPU_8');
    assert.deepEqual([record.runner, record.runnerLocation, record.fellBackFrom, record.nodeVersion ?? null], ['cloud-build', 'E2_HIGHCPU_8', undefined, arrived ? process.versions.node : null], `the cache record, ${arrived ? 'its summary arrived' : 'no summary'}`);
    assert.deepEqual(where(wrapperRow(record)), ['cloud-build', 'E2_HIGHCPU_8', null, null]);
  }
  const file = testRunEnvelope(rows, { repo: 'example-owner/example-product', version: RELEASED });
  assert.deepEqual(validate(file), []);
  assert.deepEqual(where(file.rows.test_runs[0]), ['cloud-build', 'E2_HIGHCPU_8', null, null]);
  assert.equal(runnerText(summary), 'runner cloud-build on E2_HIGHCPU_8');
  assert.match(testsLine({ tests: { ...cache, verdict: 'PASSED', exit: 0 }, stale: null, head: 'a'.repeat(40) }), /^\*\*Tests in the cloud:\*\* PASSED · runner cloud-build on E2_HIGHCPU_8 · /);
});

const RUN = '2026-12-14T09-00-00Z_feat-2168-x_abc1234_0a1b2c';
const OLD = '2026-12-01T09-00-00Z_feat-2000-y_def5678_1b2c3d';
const AT = (/** @type {string} */ hm) => `2026-12-14T${hm}:00.000Z`;

// protects: [2168-fa55bf] a view that drops the new columns, guesses for an old row, or lets a later partial row blank them
test('[2168-fa55bf] test_runs_latest serves every runner column on SQLite as its BigQuery file does: NULL for a row before them, kept over a wrapper row that knew less and a price-only row', () => {
  const sql = Object.fromEntries(['views', 'views-sqlite'].map((d) => [d, fs.readFileSync(path.join(here, `../../quality/${d}/test_runs_latest.sql`), 'utf8')]));
  for (const column of RUNNER_COLUMNS) {
    assert.match(sql.views, new RegExp(`ARRAY_AGG\\(${column} IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1\\)\\[SAFE_OFFSET\\(0\\)\\] AS ${column},`), `BigQuery: ${column}`);
    assert.match(sql['views-sqlite'], new RegExp(`newest_nonnull\\(${column}, recorded_at\\) AS ${column},`), `SQLite: ${column}`);
  }
  const fell = { runner: 'local', runnerLocation: 'box-1', fellBackFrom: 'image', fallbackReason: NO_ENGINE };
  const build = runRow({ verdict: 'PASSED', commit: 'abc1234', branch: 'feat/2168-x', buildId: 'b-1', ...fell }, { runId: RUN, recordedAt: AT('09:05') });
  const wrapper = wrapperRow({ run: RUN, exit: 0, commit: 'abc1234', branch: 'feat/2168-x', runner: 'local' }, { recordedAt: AT('09:06') });
  const price = priceRow({ run_id: RUN, build_id: 'b-1', verdict: 'PASSED' }, { buildSeconds: 60, provisionSeconds: 5, costUsd: 0.01 }, { recordedAt: AT('09:30') });
  assert.deepEqual(RUNNER_COLUMNS.filter((c) => Object.hasOwn(price, c)), [], 'a price names no runner');
  const before = { run_id: OLD, recorded_at: AT('08:00'), source: 'build', verdict: 'PASSED', from_summary: true };
  // As appendRuns sends them: a REPEATED column takes no null.
  const sent = [before, build, wrapper, price].map((r) => Object.fromEntries(Object.entries(r).filter(([k, v]) => !(k === 'failed_gates' && v == null))));
  const db = fixtureJournal({ rows: { test_runs: sent } });
  try {
    const got = db.query(`SELECT run_id, cost_usd, ${RUNNER_COLUMNS.join(', ')} FROM test_runs_latest ORDER BY run_id`);
    assert.deepEqual(got.map((r) => [r.run_id, ...RUNNER_COLUMNS.map((c) => r[c])]), [
      [OLD, null, null, null, null],
      [RUN, 'local', 'box-1', 'image', NO_ENGINE],
    ]);
    assert.equal(Number(got[1].cost_usd), 0.01, 'the price row still lands');
  } finally {
    db.close();
  }
});
