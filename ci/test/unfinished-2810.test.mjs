import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import laneFiles from '../lane-files.mjs';
import { mergeParts } from '../merge-parts.mjs';
import { summaryLines } from '../report.mjs';
import { laneFileRows } from '../../quality/testRuns.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { copySystem } from './fixtures/product.mjs';

const made = [];
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2810-stop-'));
  made.push(dir);
  return dir;
};
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const read = (file) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
const json = (file) => {
  try { return JSON.parse(read(file)); } catch { return null; }
};
const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;
const kill = (pid) => {
  try { process.kill(-pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
};

// protects: a deadline losing the identity of running files, their failure verdict and their uploaded explanation (process)
test('[2810-eeacac] the file reporter announces dequeue only for a file, before it ends', async () => {
  const file = path.resolve('ci/test/a.test.mjs');
  const events = [
    { type: 'test:dequeue', data: { file, nesting: 0, name: file } },
    { type: 'test:dequeue', data: { file, nesting: 0, name: 'a test inside the file' } },
    { type: 'test:dequeue', data: { file, nesting: 1, name: 'nested test' } },
    { type: 'test:complete', data: { file, nesting: 0, name: file, details: { passed: true, duration_ms: 10 } } },
    { type: 'test:summary', data: { file, counts: { tests: 1, passed: 1, failed: 0, skipped: 0, todo: 0, cancelled: 0 } } },
  ];
  const rows = [];
  for await (const line of laneFiles((async function* () { yield* events; })())) rows.push(JSON.parse(line));
  assert.deepEqual(rows.filter((row) => row.started), [{ path: 'ci/test/a.test.mjs', started: true }]);
  assert.equal(rows[0].started, true);
  assert.equal(rows[1].passed, true);
});

test('[2810-882ff1] start records add no journal rows and leave completed file measurements unchanged', () => {
  const completed = { path: 'ci/test/a.test.mjs', passed: true, ms: 1200, counts: { tests: 1, passed: 1, failed: 0 } };
  const starts = [completed.path, 'ci/test/hanging.test.mjs'].map((file) => ({ path: file, started: true }));
  const args = ['ci', { runId: 'run-2810', commit: 'abc1234' }, { recordedAt: '2026-12-28T00:00:00Z' }];
  assert.deepEqual(laneFileRows([...starts, completed].map(JSON.stringify).join('\n'), ...args), laneFileRows(JSON.stringify(completed), ...args));
});

const ACTOR = `import fs from 'node:fs';
const work = process.argv[2];
if (work === process.env.FIXTURE_WORK) {
  console.log(work + ': output before the stop');
  fs.writeFileSync(process.env.FIXTURE_READY + '.next', JSON.stringify({ bounded: process.env.FIXTURE_BOUNDED === '1', wrapper: process.env.FIXTURE_WRAPPER, work }));
  fs.renameSync(process.env.FIXTURE_READY + '.next', process.env.FIXTURE_READY);
  await new Promise(() => { setInterval(() => {}, 60000); });
}
console.log('ℹ tests 1\\nℹ pass 1\\nℹ fail 0');
`;

// Its stdin ends with the runner: stopped any sooner, it frees the one slot and the queued file starts (#2844).
const HANG = `import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
process.on('SIGTERM', () => {});
test('hang', async () => {
  const [, signal] = await once(spawn(process.execPath, ['work.mjs', 'ci'], { stdio: 'inherit' }), 'close');
  if (signal) await once(process.stdin.resume(), 'end');
});
`;

const TIMEOUT = `import { spawn } from 'node:child_process';
import fs from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === '-k') args.splice(0, 2);
const seconds = Number(args.shift());
fs.appendFileSync(process.env.FIXTURE_CALLS, JSON.stringify({ seconds, args }) + '\\n');
if (args.some((arg) => arg.endsWith('/ci/static/run.mjs'))) process.exit(0);
const wrapper = String(process.pid);
const child = spawn(args[0], args.slice(1), { detached: true, stdio: 'inherit', env: { ...process.env, FIXTURE_BOUNDED: '1', FIXTURE_WRAPPER: wrapper } });
fs.appendFileSync(process.env.FIXTURE_GROUPS, child.pid + '\\n');
let stopped = false;
const poll = setInterval(() => {
  let ready;
  try { ready = JSON.parse(fs.readFileSync(process.env.FIXTURE_READY, 'utf8')); } catch { return; }
  if (ready.wrapper !== wrapper) return;
  if (ready.work === 'ci') {
    let rows;
    try { rows = fs.readFileSync(process.env.FIXTURE_REPORT + '/ci-files.jsonl', 'utf8').trim().split('\\n').map((line) => JSON.parse(line)); } catch { return; }
    if (!rows.some((row) => row.path.endsWith('/a-done.test.mjs') && row.passed === true)) return;
    if (!rows.some((row) => row.path.endsWith('/b-hang.test.mjs') && row.started === true)) return;
  }
  stopped = true;
  clearInterval(poll);
  process.kill(-child.pid, 'SIGTERM');
}, 10);
const bound = setTimeout(() => { process.kill(-child.pid, 'SIGKILL'); }, 120000);
child.once('close', (code) => { clearInterval(poll); clearTimeout(bound); process.exitCode = stopped ? 124 : code ?? 1; });
`;

let system;
async function run(t, { work = '', label = 'car-2810', local = false, runner = 'cloud-build', elapsed = '' } = {}) {
  system ??= copySystem(path.join(tmp(), 'rational-trains'), { tests: false, skip: (rel) => rel === 'quality/write-test-run.mjs' });
  const dir = tmp();
  const src = path.join(dir, 'src');
  const ws = path.join(dir, 'workspace');
  const bin = path.join(dir, 'bin');
  const report = path.join(src, 'report');
  const uploaded = path.join(dir, 'uploaded', 'run-2810');
  const control = path.join(dir, 'control');
  for (const folder of [src, ws, bin, control]) fs.mkdirSync(folder, { recursive: true });
  fs.cpSync(system, path.join(src, 'rational-trains'), { recursive: true });
  write(path.join(src, 'rational-trains.product.conf'), 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_STATIC_BASELINES=none\n');
  write(path.join(src, 'package.json'), JSON.stringify({ name: 'stop-fixture', private: true, scripts: { pretest: 'node work.mjs pretest' } }));
  write(path.join(src, 'package-lock.json'), '{"name":"stop-fixture","lockfileVersion":3,"packages":{}}');
  write(path.join(src, 'work.mjs'), ACTOR);
  write(path.join(src, 'lanes.json'), JSON.stringify([{ name: 'extra', command: 'node work.mjs extra', report: { format: 'none' } }]));
  const pass = "import test from 'node:test'; test('passes', () => {});\n";
  write(path.join(src, 'rational-trains/cloud-reviewer/test/pass.test.mjs'), pass);
  write(path.join(src, 'rational-trains/ci/test/a-done.test.mjs'), pass);
  write(path.join(src, 'rational-trains/ci/test/b-hang.test.mjs'), HANG);
  write(path.join(src, 'rational-trains/ci/test/c-pending.test.mjs'), pass);
  write(path.join(bin, 'timeout.mjs'), TIMEOUT);
  write(path.join(bin, 'timeout'), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(path.join(bin, 'timeout.mjs'))} "$@"\n`);
  write(path.join(bin, 'node'), `#!/bin/sh\ncase "$*" in *ci/static/run.mjs*) exit 0 ;; esac\nif [ "$1" = --test ]; then exec ${quote(process.execPath)} --test-concurrency=1 "$@"; fi\nexec ${quote(process.execPath)} "$@"\n`);
  for (const tool of ['node', 'timeout']) fs.chmodSync(path.join(bin, tool), 0o755);
  write(path.join(dir, 'bash-env'), `cp() {
  if [ "$#" = 3 ] && [ "$1" = -a ] && [ "$3" = /app/ ]; then
    ws=$FIXTURE_WS
    command cp -a "$2" "$ws/"
  else command cp "$@"; fi
}
if [ -n "$FIXTURE_ELAPSED" ]; then
  unset SECONDS
  SECONDS=0
  set -T
  trap 'case "$BASH_COMMAND" in "cpu_mark tests start") SECONDS=$FIXTURE_ELAPSED ;; esac' DEBUG
fi
`);
  const env = {
    ...NAMES_ENV, PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOME: path.join(dir, 'home'), TMPDIR: dir,
    BASH_ENV: path.join(dir, 'bash-env'), FIXTURE_WS: ws, FIXTURE_WORK: work, FIXTURE_READY: path.join(control, 'ready'), FIXTURE_ELAPSED: String(elapsed),
    FIXTURE_CALLS: path.join(control, 'calls'), FIXTURE_GROUPS: path.join(control, 'groups'), FIXTURE_REPORT: report,
    RUN_TEST_COMMAND: work === 'pretest' ? '' : 'cmd:node work.mjs suite', RUN_TEST_REPORT: work === 'pretest' ? 'vitest-json' : 'none',
    RUN_TEST_LANES: 'lanes.json', RUN_SYSTEM_LANES: 'run', RUN_APP_ENV_SECRET: 'none', RUN_GATES: 'tests lanes lint format typecheck',
    RUN_LINT: work === 'lint' ? 'cmd:node work.mjs lint' : 'none', RUN_FORMAT_CHECK: work === 'format' ? 'cmd:node work.mjs format' : 'none',
    RUN_TYPECHECK: work === 'typecheck' ? 'cmd:node work.mjs typecheck' : 'none', RUN_LABEL: label, RUN_RUNNER: runner,
    RUN_DIR: 'run-2810', RUN_COMMIT: 'abc1234', RUN_JOURNAL: 'host', REPORTS_BUCKET: `folder:${path.join(dir, 'uploaded')}`,
    RT_QUALITY_OFF: '1', RT_LEASES_OFF: '1', RT_LEDGER_OFF: '1', RT_RELEASE_FETCH: 'off', BUILD_ID: runner === 'cloud-build' ? 'fixture-build-2810' : '',
  };
  fs.mkdirSync(env.HOME);
  const args = ['rational-trains/ci/run-tests.sh', ...(local ? ['--workspace', ws] : [])];
  const child = spawn('bash', args, { cwd: src, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  let unbounded = false;
  child.stdout.on('data', (data) => output += data);
  child.stderr.on('data', (data) => output += data);
  const cleanup = () => {
    if (child.exitCode === null && child.signalCode === null) kill(child.pid);
    for (const pid of read(env.FIXTURE_GROUPS).trim().split('\n').map(Number).filter(Boolean)) kill(pid);
  };
  t.after(cleanup);
  const poll = setInterval(() => {
    if (json(env.FIXTURE_READY)?.bounded === false) { unbounded = true; cleanup(); }
  }, 10);
  const bound = setTimeout(cleanup, 180_000);
  const status = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve(code));
  }).finally(() => { clearInterval(poll); clearTimeout(bound); });
  return { dir, src, report, uploaded, env, output, status, unbounded, calls: read(env.FIXTURE_CALLS).trim().split('\n').filter(Boolean).map(JSON.parse) };
}

function stopped(result, name) {
  assert.equal(result.unbounded, false, `${name} began without a timeout; the fixture killed the unbounded run\n${result.output}`);
  assert.equal(result.status, 1, result.output);
  assert.ok(fs.existsSync(path.join(result.uploaded, 'summary.json')), `the failed report was uploaded\n${result.output}`);
  const summary = json(path.join(result.uploaded, 'summary.json'));
  assert.equal(summary.verdict, 'FAILED');
  assert.match(result.output, /^== tests started, to end by \d+ s/m);
  for (const text of [result.output, summaryLines(summary).join('\n'), read(path.join(result.uploaded, 'report.html'))]) {
    assert.match(text, /STOPPED/);
    assert.match(text, new RegExp(name));
  }
  return summary;
}

test('[2810-eeacac] a stopped system lane uploads FAILED, names the file that started and counts the one still queued', async (t) => {
  const result = await run(t, { work: 'ci' });
  stopped(result, 'ci');
  const explanation = summaryLines(json(path.join(result.uploaded, 'summary.json'))).join('\n');
  assert.match(explanation, /b-hang\.test\.mjs/);
  assert.match(explanation, /1 (?:(?:test )?files? )?had not (?:yet )?started/);
  assert.doesNotMatch(explanation.split('\n').filter((line) => line.includes('STOPPED')).join('\n'), /a-done\.test\.mjs/);
  assert.match(JSON.stringify(json(path.join(result.uploaded, 'unfinished.json'))), /b-hang\.test\.mjs/);
  assert.ok(['124', '137'].includes(read(path.join(result.uploaded, 'ci.status')).trim()));
});

for (const work of ['suite', 'extra']) test(`[2810-62a087] a stopped ${work} uploads its failure and explanation`, async (t) => {
  const result = await run(t, { work });
  stopped(result, work === 'suite' ? '(suite|vitest|main)' : 'extra');
  if (work === 'suite') assert.match(read(path.join(result.uploaded, 'vitest.txt')), /suite: output before the stop/);
});

for (const work of ['lint', 'format', 'typecheck', 'pretest']) test(`[2810-fc0913] a hanging ${work} is bounded and its FAILED report is uploaded`, async (t) => {
  const result = await run(t, { work });
  stopped(result, work);
});

test('[2810-fe34ec] each test command receives the shared build budget less the seconds already gone', async (t) => {
  const result = await run(t, { elapsed: 123 });
  assert.equal(result.status, 0, result.output);
  const buildSeconds = Number(/^timeout: (\d+)s$/m.exec(read(path.join(systemRoot(), 'ci/cloudbuild-tests.yaml')))?.[1]);
  assert.equal(buildSeconds, 3000);
  const testCalls = result.calls.filter((call) => !call.args.some((arg) => arg.endsWith('/ci/static/run.mjs')));
  assert.ok(testCalls.length >= 4, 'both system lanes, the main suite and the extra lane have a deadline');
  for (const call of testCalls) assert.equal(call.seconds, buildSeconds - 240 - 123, JSON.stringify(call.args));
  assert.match(result.output.split('\n')[0], /^== tests started, to end by 2760 s$/);
});

test('[2810-fe34ec] local, Kubernetes and scheduled builds give no deadline to the tests', async (t) => {
  for (const options of [{ local: true }, { runner: 'kubernetes' }, { label: 'nightly-train' }, { label: 'coverage-daily' }]) {
    const result = await run(t, options);
    assert.equal(result.status, 0, result.output);
    assert.equal(json(path.join(result.uploaded, 'summary.json')).verdict, 'PASSED');
    assert.deepEqual(result.calls.filter((call) => !call.args.some((arg) => arg.endsWith('/ci/static/run.mjs'))), [], JSON.stringify(options));
    assert.doesNotMatch(summaryLines(json(path.join(result.uploaded, 'summary.json'))).join('\n'), /STOPPED/);
  }
});

test('[2810-882ff1] an in-time run keeps its verdict and completed journal rows with no stopped explanation', async (t) => {
  const result = await run(t);
  assert.equal(result.status, 0, result.output);
  const summary = json(path.join(result.uploaded, 'summary.json'));
  assert.equal(summary.verdict, 'PASSED');
  const rows = laneFileRows(read(path.join(result.uploaded, 'ci-files.jsonl')), 'ci', { runId: 'run-2810' });
  assert.equal(rows.length, 3);
  assert.ok(rows.every((row) => row.status === 'passed'));
  for (const text of [result.output, summaryLines(summary).join('\n'), read(path.join(result.uploaded, 'report.html'))]) assert.doesNotMatch(text, /STOPPED/);
});

test('[2810-c44738] merging a stopped part with a successful part retains its lane, filename, queued count and FAILED explanation', async (t) => {
  const bad = await run(t, { work: 'ci' });
  stopped(bad, 'ci');
  const good = await run(t);
  assert.equal(good.status, 0, good.output);
  const owners = { static: 1, suite: 2, 'lane-extra': 2 };
  for (const [i, result] of [bad, good].entries()) {
    write(path.join(result.report, 'part.json'), JSON.stringify({ part: i + 1, parts: 2, inputs: 'same-inputs', owners, files: {} }));
    write(path.join(result.report, 'part-run.json'), JSON.stringify({ SUITE_COMMAND: 'cmd:node work.mjs suite', SUITE_REPORT: 'none', PRODUCT_LANES: path.join(good.src, 'lanes.json'), SYSTEM_LANES: 'run', RT_GATES: 'tests lanes', app: '.', vitest: [], coverage: [] }));
  }
  const out = path.join(tmp(), 'merged');
  const merged = await mergeParts([bad.report, good.report], out, { afterTests: () => {}, report: { baselineDir: [], measured: () => [], changed: null, release: false } });
  assert.equal(merged.verdict, 'FAILED');
  assert.ok(fs.existsSync(path.join(out, 'unfinished.json')), 'the merge kept the unfinished work before regenerating its report');
  assert.match(read(path.join(out, 'unfinished.json')), /b-hang\.test\.mjs/);
  const printed = spawnSync(process.execPath, [path.join(systemRoot(), 'ci/report.mjs'), '--print'], { input: read(path.join(out, 'summary.json')), encoding: 'utf8', env: good.env });
  assert.equal(printed.status, 0, printed.stderr);
  for (const text of [summaryLines(merged).join('\n'), read(path.join(out, 'report.html')), printed.stdout]) {
    assert.match(text, /STOPPED/);
    assert.match(text, /part 1(?:\/2)?/i);
    assert.match(text, /ci/);
    assert.match(text, /b-hang\.test\.mjs/);
    assert.match(text, /1 (?:(?:test )?files? )?had not (?:yet )?started/);
  }
});
