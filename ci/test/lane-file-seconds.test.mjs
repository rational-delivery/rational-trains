// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import laneFiles from '../lane-files.mjs';
import { SCHEMA_DIR } from '../../lib/result-file.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { redRunsSql } from '../../quality/replay-selection.mjs';
import { laneFileRows } from '../../quality/testRuns.mjs';
import { rowsFor, writeTestRun } from '../../quality/write-test-run.mjs';

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (/** @type {string} */ prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const write = (/** @type {string} */ file, /** @type {string} */ text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
// Today's, so v_slowest_files' 14 days hold it.
const RUN = `${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}Z_feat-2223-lane-file-seconds_abc1234_2223`;
const AT = new Date().toISOString();
const report = (/** @type {Record<string, string>} */ files = {}) => {
  const dir = tmp('rt-2223-report-');
  write(path.join(dir, 'summary.json'), JSON.stringify({ run: RUN, commit: 'abc1234', branch: 'feat/2223-lane-file-seconds', verdict: 'FAILED', seconds: 60 }));
  for (const [name, text] of Object.entries(files)) write(path.join(dir, name), text);
  return dir;
};

/** run-tests.sh's system_lane over `files`, node --test for real, without the made-up names it imports. @param {Record<string, string>} files */
function laneRun(files) {
  const script = fs.readFileSync(path.join(systemRoot(), 'ci/run-tests.sh'), 'utf8').split('\n');
  const from = script.indexOf('system_lane() { # system_lane <name> <test dir>');
  const lane = script.slice(from, script.findIndex((l, i) => i > from && l === '}') + 1).join('\n').replace('--import ./$rt/lib/test-names.mjs ', '');
  const dir = tmp('rt-2223-lane-');
  fs.mkdirSync(path.join(dir, 'report'));
  write(path.join(dir, 'ci/lane-files.mjs'), fs.readFileSync(path.join(systemRoot(), 'ci/lane-files.mjs'), 'utf8'));
  for (const [name, text] of Object.entries(files)) write(path.join(dir, 'ci/test', name), text);
  const out = spawnSync('bash', ['-c', `set -uo pipefail\nsrc=${JSON.stringify(dir)}\nrt=.\n${lane}\nsystem_lane ci ci/test\n`], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, VITEST_COVERAGE: '0' } });
  assert.equal(out.status, 0, out.stderr);
  return path.join(dir, 'report');
}

const ONE = "import test from 'node:test';\n";
test('[2223-3b35ef] a lane run writes one test_files row per lane file with its seconds, its imports counted, and the lane its suite', () => {
  const dir = laneRun({
    'fast.test.mjs': `${ONE}test('one', () => {});\ntest('two', () => {});\n`,
    'slow.test.mjs': `${ONE}const t0 = Date.now();\nwhile (Date.now() - t0 < 400);\ntest('waits', () => {});\ntest('later', { skip: true }, () => {});\n`,
    'red.test.mjs': `${ONE}test('fails', () => { throw new Error('no'); });\n`,
    'idle.test.mjs': `${ONE}test('off', { skip: true }, () => {});\ntest('soon', { todo: true }, () => {});\n`,
  });
  const said = fs.readFileSync(path.join(dir, 'ci.txt'), 'utf8');
  assert.match(said, /^ℹ pass 3$/m, "the lane's own output is the spec reporter's, which report.mjs reads");
  assert.equal(fs.readFileSync(path.join(dir, 'ci.status'), 'utf8').trim(), '1');
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ run: RUN, commit: 'abc1234', verdict: 'FAILED' }));
  const files = rowsFor({ report: dir, run: RUN, recordedAt: AT }, { measured: () => [] }).files.sort((a, b) => a.path.localeCompare(b.path));
  assert.deepEqual(files.map((f) => [f.path, f.suite, f.status, f.tests, f.tests_failed, f.tests_skipped, f.run_id, f.commit]), [
    ['ci/test/fast.test.mjs', 'ci', 'passed', 2, 0, 0, RUN, 'abc1234'],
    ['ci/test/idle.test.mjs', 'ci', 'skipped', 2, 0, 2, RUN, 'abc1234'],
    ['ci/test/red.test.mjs', 'ci', 'failed', 1, 1, 0, RUN, 'abc1234'],
    ['ci/test/slow.test.mjs', 'ci', 'passed', 2, 0, 1, RUN, 'abc1234'],
  ]);
  assert.ok(files.every((f) => typeof f.seconds === 'number' && f.seconds >= 0), JSON.stringify(files));
  assert.ok(files[3].seconds >= 0.4, `the file's process timed from spawn to exit, its module's 400 ms included: ${files[3].seconds}`);
});

test("the reporter writes a file's line once it has both its own test and its summary, in either order, one that died with no counts at the end, and says a file ended while its summary waits", async () => {
  // protects: a failed file whose summary comes after its process's end written with no counts, a crashed file losing its row
  const file = (/** @type {string} */ name) => path.resolve(name);
  const ran = (/** @type {string} */ name, passed = true) => ({ type: 'test:complete', data: { name, nesting: 0, file: file(name), details: { passed, duration_ms: 812 } } });
  const summary = (/** @type {string} */ name) => ({ type: 'test:summary', data: { file: file(name), counts: { tests: 1 } } });
  const events = [summary('ci/test/a.test.mjs'), { type: 'test:complete', data: { name: 'one', nesting: 0, file: file('ci/test/a.test.mjs'), details: { passed: true, duration_ms: 1 } } }, ran('ci/test/a.test.mjs'), ran('ci/test/b.test.mjs', false), ran('ci/test/c.test.mjs', false), summary('ci/test/b.test.mjs'), { type: 'test:summary', data: { counts: { tests: 3 } } }];
  const lines = [];
  for await (const line of laneFiles((async function* () { yield* events; })())) lines.push(JSON.parse(line));
  assert.deepEqual(lines, [
    { path: 'ci/test/a.test.mjs', passed: true, ms: 812, counts: { tests: 1 } },
    { path: 'ci/test/b.test.mjs', passed: false, ended: true },
    { path: 'ci/test/c.test.mjs', passed: false, ended: true },
    { path: 'ci/test/b.test.mjs', passed: false, ms: 812, counts: { tests: 1 } },
    { path: 'ci/test/c.test.mjs', passed: false, ms: 812, counts: null },
  ]);
});

// protects: a stopped lane naming files that had ended, whose counts the runner held back behind the one that hung; one the stop's signal ended read as ended (unit)
test('[2810-eeacac] the reporter marks a file as taken and as ended, but not one a signal ended', async () => {
  const of = (/** @type {string} */ name) => ({ name, nesting: 0, file: path.resolve(name) });
  const killed = Object.assign(new Error('test failed'), { signal: 'SIGTERM' });
  const events = [...['h', 'z', 'k'].map((n) => ({ type: 'test:dequeue', data: of(`ci/test/${n}.test.mjs`) })), { type: 'test:complete', data: { ...of('ci/test/z.test.mjs'), details: { passed: true, duration_ms: 5 } } }, { type: 'test:complete', data: { ...of('ci/test/k.test.mjs'), details: { passed: false, duration_ms: 5, error: killed } } }];
  /** @type {Record<string, any>[]} */
  const lines = [];
  const stopped = (async function* () { yield* events; throw new Error('the runner was stopped'); })();
  await assert.rejects(async () => { for await (const line of laneFiles(stopped)) lines.push(JSON.parse(line)); }, /the runner was stopped/);
  assert.deepEqual(lines, [...['h', 'z', 'k'].map((n) => ({ path: `ci/test/${n}.test.mjs`, started: true })), { path: 'ci/test/z.test.mjs', passed: true, ended: true }]);
});

test("laneFileRows keeps a count it was not given null, reads a cancelled test as failed and skips a line it cannot read; the replay leaves a lane's files out", () => {
  // protects: a file that crashed before its summary written with 0 tests, a timed-out test read as passing, a torn line losing the run's rows
  const text = ['{"path":"ci/test/a.test.mjs","passed":false,"ms":1234.5,"counts":{"tests":3,"failed":1,"cancelled":1,"passed":1,"skipped":0,"todo":0}}', '{"path":"ci/test/b.test.mjs","passed":false,"ms":null,"counts":null}', '{"path":"ci/te', '', '{"passed":true}'].join('\n');
  const rows = laneFileRows(text, 'reviewer', { runId: RUN, commit: null }, { recordedAt: AT, source: 'build' });
  assert.deepEqual(rows.map(({ path: p, suite, status, seconds, tests, tests_failed, tests_skipped, source }) => [p, suite, status, seconds, tests, tests_failed, tests_skipped, source]), [
    ['ci/test/a.test.mjs', 'reviewer', 'failed', 1.2, 3, 2, 0, 'build'],
    ['ci/test/b.test.mjs', 'reviewer', 'failed', null, null, null, null, 'build'],
  ]);
  assert.deepEqual(laneFileRows(null, 'ci', { runId: RUN }), []);
  assert.match(redRunsSql(5), /f\.status = 'failed' AND IFNULL\(f\.suite, ''\) = ''/, "a lane's file is no file the Vitest selection could have picked");
});

const LANES = {
  'reviewer-files.jsonl': '{"path":"cloud-reviewer/test/r.test.mjs","passed":true,"ms":2049.9,"counts":{"tests":4,"failed":0,"cancelled":0,"passed":3,"skipped":1,"todo":0}}\n',
  'ci-files.jsonl': '{"path":"ci/test/c.test.mjs","passed":false,"ms":15320,"counts":{"tests":2,"failed":1,"cancelled":0,"passed":1,"skipped":0,"todo":0}}\n',
};
const COLUMNS = ['run_id', 'path', 'suite', 'status', 'seconds', 'tests', 'tests_failed', 'tests_skipped', 'source', 'commit'];
const asText = (/** @type {Record<string, any>} */ row) => COLUMNS.map((c) => (row[c] == null ? null : String(row[c])));

test('[2223-ed07ca] the SQLite journal and BigQuery get the same lane rows, and v_slowest_files reads them', async () => {
  const dir = report(LANES);
  /** @type {Record<string, any>[]} */
  const sent = [];
  /** @param {string | URL | Request} url @param {RequestInit} [init] */
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    const table = /\/tables\/([a-z_]+)(\/insertAll)?$/.exec(u.pathname);
    if (u.host !== 'bigquery.googleapis.com' || !table) throw new Error(`not a call the writer makes: ${init.method ?? 'GET'} ${u}`);
    if (!table[2]) return Response.json({ schema: { fields: JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, `${table[1]}.json`), 'utf8')) } });
    if (table[1] === 'test_files') sent.push(...JSON.parse(String(init.body)).rows.map((/** @type {any} */ r) => r.json));
    return Response.json({});
  };
  const bigquery = await writeTestRun({ report: dir, run: RUN, recordedAt: AT }, { token: 't', fetchImpl });
  assert.deepEqual([bigquery.ok, bigquery.files], [true, 2], JSON.stringify(bigquery));

  const child = `import { writeTestRun } from './quality/write-test-run.mjs';
import { query, writeStore } from './quality/journal.mjs';
const written = await writeTestRun({ report: ${JSON.stringify(dir)}, run: ${JSON.stringify(RUN)}, recordedAt: ${JSON.stringify(AT)} }, { token: 'sqlite' });
const rows = await query('SELECT * FROM \`{{project}}.{{dataset}}.test_files\` WHERE run_id = @run ORDER BY path', { token: 'sqlite', params: { run: ${JSON.stringify(RUN)} } });
const slowest = await query('SELECT path, max_seconds FROM \`{{project}}.{{dataset}}.v_slowest_files\` ORDER BY path', { token: 'sqlite' });
console.log(JSON.stringify({ store: writeStore(), written, rows, slowest }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', child], { cwd: systemRoot(), encoding: 'utf8', env: { ...process.env, RT_GCP_PROJECT: 'none', HOME: tmp('rt-2223-home-') } });
  assert.equal(r.status, 0, r.stderr);
  const local = JSON.parse(r.stdout.trim().split('\n').at(-1) ?? 'null');
  assert.deepEqual([local.store, local.written.ok, local.written.files], ['sqlite', true, 2], JSON.stringify(local.written));
  assert.deepEqual(local.rows.map(asText), sent.sort((a, b) => a.path.localeCompare(b.path)).map(asText), 'each store holds the rows the other was sent');
  assert.deepEqual(sent.map((f) => [f.path, f.suite, f.seconds]), [['ci/test/c.test.mjs', 'ci', 15.3], ['cloud-reviewer/test/r.test.mjs', 'reviewer', 2]]);
  assert.deepEqual(local.slowest, [{ path: 'ci/test/c.test.mjs', max_seconds: '15.3' }, { path: 'cloud-reviewer/test/r.test.mjs', max_seconds: '2' }]);
});
