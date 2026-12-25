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
import { unlessReal } from './fixtures/stubs.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { pollUntil, running } from '../../lib/supervise.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};

// A stand-in for Vitest: its arguments, the workspace it ran in and a passing (or, SUITE_FAIL=1, failing) report.
const SUITE = `import fs from 'node:fs';
const log = (line) => process.env.SUITE_LOG && fs.appendFileSync(process.env.SUITE_LOG, line + '\\n');
log('start ' + process.env.RUN_DIR);
if (process.env.SUITE_LOG) fs.writeFileSync(process.env.SUITE_LOG + '.pid', String(process.pid));
console.log('suite args: ' + process.argv.slice(2).join(' '));
console.log('suite cwd: ' + process.cwd());
for (const d of ['node_modules', 'packages/x/node_modules']) {
  const st = fs.lstatSync(d, { throwIfNoEntry: false });
  console.log('suite ' + d + ': ' + (st?.isSymbolicLink() ? 'link ' + fs.realpathSync(d) : st ? 'folder' : 'none'));
}
console.log('suite env file: ' + (fs.existsSync('.env') ? 'there' : 'none'));
console.log('suite .venv: ' + (fs.existsSync('.venv/made-in') ? fs.readFileSync('.venv/made-in', 'utf8').trim() : 'none'));
await new Promise((r) => setTimeout(r, Number(process.env.SUITE_SLEEP_MS ?? 0)));
const failed = process.env.SUITE_FAIL === '1' ? 1 : 0;
const out = process.argv.find((a) => a.startsWith('--outputFile.json=')).slice('--outputFile.json='.length);
const status = failed ? 'failed' : 'passed';
fs.writeFileSync(out, JSON.stringify({ numTotalTests: 1, numPassedTests: 1 - failed, numFailedTests: failed, numPendingTests: 0, numTodoTests: 0, startTime: Date.now(), success: !failed,
  testResults: [{ name: process.cwd() + '/a.test.js', status, startTime: Date.now(), endTime: Date.now(), assertionResults: [{ fullName: 'a', status }] }] }));
log('end ' + process.env.RUN_DIR);
process.exit(failed);
`;

const LANE_TEST = "import { test } from 'node:test';\ntest('a', () => {});\n";
let system;

/** @param {Record<string, string>} [files] written over the checkout before it is packed @param {{ git?: boolean, lockfile?: boolean }} [o] */
function checkout(files = {}, { git = false, lockfile = true } = {}) {
  // No write-test-run.mjs: the run writes no rows, and asks no metadata server for a token.
  system ??= copySystem(path.join(tmp('rt-211-system-'), 'rational-trains'), { tests: false, skip: (rel) => rel === 'quality/write-test-run.mjs' });
  const dir = path.join(tmp('rt-211-checkout-'), 'product');
  fs.cpSync(path.join(here, 'fixtures/blank-product'), dir, { recursive: true });
  fs.cpSync(system, path.join(dir, 'rational-trains'), { recursive: true });
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, rel), text);
  for (const lane of ['ci', 'cloud-reviewer']) {
    fs.mkdirSync(path.join(dir, `rational-trains/${lane}/test`), { recursive: true });
    fs.writeFileSync(path.join(dir, `rational-trains/${lane}/test/a.test.mjs`), LANE_TEST);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ ...pkg, scripts: { test: 'node suite.mjs' } }));
  if (lockfile) fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ name: pkg.name, lockfileVersion: 3, requires: true, packages: { '': { name: pkg.name } } }));
  fs.writeFileSync(path.join(dir, 'suite.mjs'), SUITE);
  fs.appendFileSync(path.join(dir, 'rational-trains.product.conf'), '\nRT_STATIC_BASELINES=none\nRT_APP_ENV_SECRET=example-app-env\n');
  for (const d of ['node_modules/fake', 'node_modules/fake/node_modules/deep', 'packages/x/node_modules/y']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  fs.writeFileSync(path.join(dir, 'packages/x/package.json'), '{"name":"x"}');
  fs.writeFileSync(path.join(dir, '.env'), 'EXAMPLE_KEY=example-value\n');
  if (git) for (const a of [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'fixture']]) assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd: dir }).status, 0);
  const tgz = path.join(tmp('rt-211-pack-'), 'source.tgz');
  const packed = spawnSync('tar', ['-czf', tgz, '--exclude=node_modules', '--exclude=.env', '-C', dir, '.'], { encoding: 'utf8' });
  assert.equal(packed.status, 0, packed.stderr);
  return { dir, tgz, reports: tmp('rt-211-reports-'), home: tmp('rt-211-home-') };
}

function env(box, extra = {}) {
  // The outer run's own names (a coverage build's VITEST_COVERAGE, node --test's context) never reach the fixture's.
  const rest = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(RUN_|VITEST_|NODE_TEST_CONTEXT$|REPORTS_BUCKET$|BUILD_ID$)/.test(k)));
  return { ...rest, HOME: box.home, TMPDIR: tmp('rt-211-tmp-'), RUN_TEST_COMMAND: 'test', RUN_TEST_REPORT: 'vitest-json', RUN_SYSTEM_LANES: 'run', npm_config_update_notifier: 'false', ...extra };
}

const args = (box, run) => [path.join(box.dir, 'rational-trains/ci/local-run.sh'), '--source', box.tgz, '--reports', box.reports, '--run', run, '--checkout', box.dir];

const LIMIT_MS = 60_000;

/** Ends at the script's exit, and kills its group past `ms`: a hang fails with its output. @returns {Promise<{ status: number | null, stdout: string }>} */
function start(box, run, extra = {}, ms = LIMIT_MS) {
  const child = spawn('bash', args(box, run), { env: env(box, extra), stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let stdout = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stdout += d));
  const limit = setTimeout(() => {
    stdout += `\n(killed after ${ms} ms)`;
    process.kill(-child.pid, 'SIGKILL');
  }, ms);
  return new Promise((resolve) =>
    child.on('exit', (status) => {
      clearTimeout(limit);
      const done = () => {
        child.stdout.destroy();
        child.stderr.destroy();
        resolve({ status, stdout });
      };
      const late = setTimeout(done, 2000);
      child.on('close', () => {
        clearTimeout(late);
        done();
      });
    }),
  );
}

const report = (box, run, file) => fs.readFileSync(path.join(box.reports, run, file), 'utf8');
const slot = (box) => path.join(box.home, '.rational-trains/test-slot');
const DAY = 86_400_000;
/** A stand-in that outlives any wait here, so only a stop ends it. */
const FOREVER_MS = '600000';

/** @param {() => unknown} event @param {string} what @param {number} [ms] the failure bound, never the proof */
async function until(event, what, ms = LIMIT_MS) {
  assert.equal((await pollUntil(() => event() || null, { timeoutMs: ms, everyMs: 50 })).timedOut, false, `not within ${ms / 1000} s: ${what}`);
}
const textIn = (/** @type {string} */ file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '');
/** A failed stop's leftovers, killed so a FOREVER_MS stand-in never outlives its test. @param {import('node:child_process').ChildProcess} child @param {string[]} pidFiles */
function stopAll(child, pidFiles) {
  for (const pid of [child.exitCode === null ? child.pid : 0, ...pidFiles.map((f) => Number(textIn(f)))]) {
    try {
      if (pid) process.kill(pid, 'SIGKILL');
    } catch {
      // gone already
    }
  }
}

test('local-run.sh: the report in <reports>/<run>, the exit run-tests.sh gave, the links, then nothing left', async () => {
  const box = checkout();
  for (const [name, age] of [['old-run', 31], ['new-run', 1], ['evidence', 40]]) {
    fs.mkdirSync(path.join(box.reports, name));
    const at = new Date(Date.now() - age * DAY);
    fs.utimesSync(path.join(box.reports, name), at, at);
  }
  const pass = await start(box, 'run-pass');
  assert.equal(pass.status, 0, pass.stdout);
  for (const f of ['summary.json', 'report.html', 'vitest.txt', 'ci.status', 'reviewer.status', 'static.txt']) assert.ok(fs.existsSync(path.join(box.reports, 'run-pass', f)), f);
  assert.match(pass.stdout, /REPORT file:\/\/.*\/run-pass\/report\.html/);
  assert.equal(JSON.parse(report(box, 'run-pass', 'summary.json')).verdict, 'PASSED');
  for (const lane of ['ci', 'reviewer']) assert.match(report(box, 'run-pass', `${lane}.txt`), /^ℹ pass 1$/m, lane);
  const suite = report(box, 'run-pass', 'vitest.txt');
  const real = fs.realpathSync(box.dir);
  for (const d of ['node_modules', 'packages/x/node_modules']) assert.ok(suite.split('\n').includes(`suite ${d}: link ${path.join(real, d)}`), `${d} is a link into the checkout:\n${suite}`);
  assert.match(suite, /^suite env file: there$/m);
  assert.doesNotMatch(pass.stdout + suite, /example-value/, 'the .env is never printed');
  const workspace = /^suite cwd: (.+)$/m.exec(suite)?.[1];
  assert.ok(workspace && !fs.existsSync(path.dirname(workspace)), 'the scratch folder, .env and all, is gone');
  assert.ok(!fs.existsSync(slot(box)), 'the slot is released');
  assert.deepEqual(fs.readdirSync(box.reports).sort(), ['evidence', 'new-run', 'run-pass'], 'a run older than 30 days is removed, evidence/ kept');

  const fail = await start(box, 'run-fail', { SUITE_FAIL: '1' });
  assert.equal(fail.status, 1, fail.stdout);
  const failed = JSON.parse(report(box, 'run-fail', 'summary.json'));
  assert.equal(failed.verdict, 'FAILED');
  assert.deepEqual([failed.failures.map((f) => f.file), failed.slowest.map((f) => f.file)], [['a.test.js'], ['a.test.js']]);
});

test('local-run.sh: Vitest gets max(2, cores / 2) over the system default, and the environment value as set', async () => {
  const box = checkout();
  const cores = Math.max(2, Math.floor(os.availableParallelism() / 2));
  await start(box, 'run-default');
  assert.match(report(box, 'run-default', 'vitest.txt'), new RegExp(`--maxWorkers=${cores}(\\s|$)`));
  await start(box, 'run-set', { VITEST_WORKERS: '3' });
  assert.match(report(box, 'run-set', 'vitest.txt'), /--maxWorkers=3(\s|$)/);
});

test('local-run.sh: a second run waits for the first to end; a slot a dead pid left is taken over', async () => {
  const box = checkout();
  const log = path.join(box.home, 'suite.log');
  const first = start(box, 'run-a', { SUITE_LOG: log, SUITE_SLEEP_MS: '3000' });
  for (let i = 0; i < 300 && !fs.existsSync(path.join(slot(box), 'holder')); i++) await new Promise((r) => setTimeout(r, 50));
  const second = start(box, 'run-b', { SUITE_LOG: log });
  const [a, b] = await Promise.all([first, second]);
  assert.deepEqual([a.status, b.status], [0, 0], a.stdout + b.stdout);
  assert.match(b.stdout, /== waiting for the test slot: run-a \(pid \d+\) holds it/);
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), ['start run-a', 'end run-a', 'start run-b', 'end run-b']);

  const dead = spawnSync('true').pid;
  fs.mkdirSync(slot(box), { recursive: true });
  fs.writeFileSync(path.join(slot(box), 'holder'), `${dead} run-gone\n`);
  const taken = await start(box, 'run-c');
  assert.equal(taken.status, 0, taken.stdout);
  assert.doesNotMatch(taken.stdout, /waiting for the test slot/);
});

test('local-run.sh: a TERM stops the whole run, and frees the slot and the scratch folder', async () => {
  const box = checkout();
  const log = path.join(box.home, 'suite.log');
  const scratch = tmp('rt-211-tmp-');
  const child = spawn('bash', args(box, 'run-stopped'), { env: env(box, { SUITE_LOG: log, SUITE_SLEEP_MS: FOREVER_MS, TMPDIR: scratch }), stdio: 'ignore' });
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  try {
    await until(() => textIn(`${log}.pid`), 'the suite runs and has written its pid');
    const suite = Number(textIn(`${log}.pid`));
    child.kill('SIGTERM');
    assert.equal(await exited, 143);
    await until(() => !running(suite), 'the suite was stopped, not left running');
    await until(() => !fs.existsSync(slot(box)), 'the slot is released');
    await until(() => !fs.readdirSync(scratch).some((n) => n.startsWith('rt-local-run.')), 'the scratch folder, .env and all, is gone');
  } finally {
    stopAll(child, [`${log}.pid`]);
  }
});

// protects: no static stage outlives its run and the slot it freed
test('local-run.sh: a TERM stops the static stage too, though GNU timeout runs it in a group of its own', async () => {
  const box = checkout({ 'rational-trains/ci/static/run.mjs': `import fs from 'node:fs';\nfs.writeFileSync(process.env.SUITE_LOG + '.static', String(process.pid));\nsetTimeout(() => {}, ${FOREVER_MS});\n` });
  const log = path.join(box.home, 'suite.log');
  const child = spawn('bash', args(box, 'run-stopped'), { env: env(box, { SUITE_LOG: log, SUITE_SLEEP_MS: FOREVER_MS }), stdio: 'ignore' });
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  try {
    await until(() => textIn(`${log}.static`) && textIn(`${log}.pid`), 'the static stage and the suite run');
    const stage = Number(textIn(`${log}.static`));
    child.kill('SIGTERM');
    assert.equal(await exited, 143);
    await until(() => !running(stage), 'the static stage was stopped, not left running');
  } finally {
    stopAll(child, [`${log}.static`, `${log}.pid`]);
  }
});

/** A PATH of one folder: every tool of this one but `left`. @param {string[]} left */
function pathWithout(left) {
  const bin = tmp('rt-211-bin-');
  const linked = new Set(left);
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (!linked.has(name)) fs.symlinkSync(path.join(dir, name), path.join(bin, name));
      linked.add(name);
    }
  }
  return bin;
}

test('run-tests.sh with no timeout on PATH: node lib/timeout.mjs stands in, and the run passes', async () => {
  const box = checkout();
  const run = await start(box, 'run-no-timeout', { PATH: pathWithout(['timeout']) });
  assert.equal(run.status, 0, run.stdout);
  assert.match(run.stdout, /^== timeout: node rational-trains\/lib\/timeout\.mjs stands in$/m);
  assert.match(report(box, 'run-no-timeout', 'static.txt'), /the stage's exit status: \d+/);
});

const UV = `#!/usr/bin/env bash
[ "$1" = sync ] || exit 2
if [ -n "\${UV_FAIL:-}" ]; then echo "uv: no solution found"; exit 1; fi
[ -n "\${UV_NO_VENV:-}" ] || { mkdir -p .venv && pwd -P > .venv/made-in; }
`;
const PREPARED = 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_PREPARE_COMMAND=uv sync\nRT_PREPARE_OUTPUTS=.venv\n';

// protects: a Python product's local run testing a scratch tree nothing prepared, or linking node_modules it never had (#456)
test('#456 RT_PREPARE_COMMAND: a Python fixture\'s scratch tree prepared by uv sync before its tests; a failed or short one stops the run', async () => {
  const bin = tmp('rt-456-bin-');
  fs.writeFileSync(path.join(bin, 'uv'), UV, { mode: 0o755 });
  const uv = { PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const box = checkout({ 'rational-trains.product.conf': PREPARED, 'pyproject.toml': '[project]\nname = "fixture"\n' }, { lockfile: false });
  const pass = await start(box, 'run-uv', uv);
  assert.equal(pass.status, 0, pass.stdout);
  assert.match(pass.stdout, /^== prepare: uv sync, exit 0 in \d+s, outputs: \.venv$/m);
  const suite = report(box, 'run-uv', 'vitest.txt');
  const workspace = /^suite cwd: (.+)$/m.exec(suite)?.[1];
  assert.equal(/^suite \.venv: (.+)$/m.exec(suite)?.[1], workspace, 'uv sync ran in the tree the tests ran in');
  assert.match(suite, /^suite node_modules: none$/m, 'no lockfile: no node_modules linked');

  const failed = await start(box, 'run-uv-fail', { ...uv, UV_FAIL: '1' });
  assert.equal(failed.status, 1, failed.stdout);
  assert.match(failed.stdout, /uv: no solution found[^]*!! the preparation \(uv sync\) failed: no test ran/);
  assert.ok(!fs.existsSync(path.join(box.reports, 'run-uv-fail', 'vitest.txt')), 'no test ran');
  const short = await start(box, 'run-uv-short', { ...uv, UV_NO_VENV: '1' });
  assert.equal(short.status, 1, short.stdout);
  assert.match(short.stdout, /^== prepare: uv sync, exit 0 in \d+s, outputs: \.venv, not made: \.venv$/m);

  const npm = checkout({ 'rational-trains.product.conf': PREPARED });
  const linked = await start(npm, 'run-npm-uv', { PATH: uv.PATH });
  assert.equal(linked.status, 0, linked.stdout);
  assert.ok(report(npm, 'run-npm-uv', 'vitest.txt').includes(`suite node_modules: link ${path.join(fs.realpathSync(npm.dir), 'node_modules')}`), 'a lockfile keeps its links beside the preparation');
});

const IMAGE_ID = `sha256:${'f'.repeat(64)}`;
const DOCKER = `#!/usr/bin/env node
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const args = process.argv.slice(2);
const log = process.env.DOCKER_LOG;
fs.appendFileSync(log, JSON.stringify(args) + '\\n');
if (args[0] === 'image' && fs.existsSync(log + '.built')) console.log('${IMAGE_ID}');
if (args[0] === 'image') process.exit(fs.existsSync(log + '.built') ? 0 : 1);
if (args[0] === 'build') {
  const at = args.at(-1);
  if (!fs.existsSync(at + '/Dockerfile') || !fs.existsSync(at + '/manifests/' + (process.env.DOCKER_STAGED ?? 'package.json'))) process.exit(1);
  fs.cpSync(at, log + '.context', { recursive: true });
  fs.writeFileSync(log + '.built', '');
}
if (args[0] !== 'run') process.exit(0);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k === 'PATH' || k.startsWith('SUITE_')));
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
const child = spawn(args[i + 1], args.slice(i + 2), { cwd, env, stdio: 'inherit', detached: true });
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => process.kill(-child.pid, s));
child.on('exit', (code) => process.exit(code ?? 128));
`;

function dockerBox(files = {}, o = {}) {
  const box = checkout(files, { git: true, ...o });
  const bin = tmp('rt-746-bin-');
  fs.writeFileSync(path.join(bin, 'docker'), DOCKER, { mode: 0o755 });
  const log = path.join(box.home, 'docker.log');
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { box, calls, env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, DOCKER_LOG: log } };
}

/** @param {string[]} call @param {string} flag @returns {string[]} every value the flag takes */
const valuesOf = (call, flag) => call.flatMap((a, i) => (a === flag ? [call[i + 1]] : []));

// protects: a product with no adapter given node_modules it never installed, or a yarn product denied its own (#1935)
test("#1935 the checkout's node_modules go with a lockfile of the product adapter's: none with no adapter, linked by yarn.lock", async () => {
  const conf = `${fs.readFileSync(path.join(here, 'fixtures/blank-product/rational-trains.product.conf'), 'utf8')}\nRT_INSTALL_COMMAND=none\n`;
  for (const [files, linked] of /** @type {const} */ ([[{}, false], [{ 'yarn.lock': '# yarn lockfile v1\n' }, true]])) {
    const box = checkout({ ...files, 'rational-trains.product.conf': conf }, { lockfile: false });
    const run = await start(box, 'run-adapter', { RUN_INSTALL_COMMAND: 'none' });
    assert.equal(run.status, 0, run.stdout);
    const line = linked ? `suite node_modules: link ${path.join(fs.realpathSync(box.dir), 'node_modules')}` : 'suite node_modules: none';
    assert.ok(report(box, 'run-adapter', 'vitest.txt').split('\n').includes(line), `${Object.keys(files).join(', ') || 'no lockfile'}: ${line}`);
  }
});

const PROFILED = 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_INSTALL_COMMAND=uv sync\nRT_INSTALL_INPUTS=pyproject.toml\nRT_RUNNER_DOCKERFILE=runner.Dockerfile\n';

// protects: an image profile's product refused before its tests here, or tested in a tree its install never made (#457)
test("#457 an image profile's local run: on this machine uv sync makes the scratch tree and the run reaches its tests; in the image, the image's install", async () => {
  const bin = tmp('rt-457-bin-');
  fs.writeFileSync(path.join(bin, 'uv'), UV, { mode: 0o755 });
  const uv = { PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const files = { 'rational-trains.product.conf': PROFILED, 'pyproject.toml': '[project]\nname = "fixture"\n', 'runner.Dockerfile': 'FROM python:3.12-slim\n' };
  const box = checkout(files, { lockfile: false });
  const pass = await start(box, 'run-profile', uv);
  assert.equal(pass.status, 0, pass.stdout);
  assert.match(pass.stdout, /^== prepare: uv sync, exit 0 in \d+s$/m);
  const suite = report(box, 'run-profile', 'vitest.txt');
  assert.equal(/^suite \.venv: (.+)$/m.exec(suite)?.[1], /^suite cwd: (.+)$/m.exec(suite)?.[1], 'the install ran in the tree the tests ran in');
  assert.match(suite, /^suite node_modules: none$/m, "the checkout's node_modules are no part of the image's install");
  const failed = await start(box, 'run-profile-fail', { ...uv, UV_FAIL: '1' });
  assert.equal(failed.status, 1, failed.stdout);
  assert.match(failed.stdout, /!! the preparation \(uv sync\) failed: no test ran/);

  const { box: imaged, calls, env: docker } = dockerBox(files, { lockfile: false });
  const inImage = await start(imaged, 'run-profile-image', { ...uv, ...docker, RT_LOCAL_RUNNER: 'image', DOCKER_STAGED: 'pyproject.toml' });
  assert.equal(inImage.status, 0, inImage.stdout);
  const context = `${docker.DOCKER_LOG}.context`;
  assert.deepEqual(fs.readdirSync(path.join(context, 'manifests')), ['pyproject.toml']);
  const dockerfile = fs.readFileSync(path.join(context, 'Dockerfile'), 'utf8').trimEnd().split('\n');
  assert.deepEqual([dockerfile[0], dockerfile.at(-1)], ['FROM python:3.12-slim', 'RUN uv sync']);
  assert.doesNotMatch(inImage.stdout, /== prepare:/, 'the image holds the install: the tree is not installed again');
  assert.match(report(imaged, 'run-profile-image', 'vitest.txt'), /^suite \.venv: none$/m);
  const engineCalls = calls();
  for (const verb of ['build', 'run']) assert.deepEqual(valuesOf(engineCalls.find((c) => c[0] === verb), '--platform'), ['linux/amd64'], `#2231: a product's own Dockerfile is built and run for amd64 alone (${verb})`);

  const prepared = { ...files, 'rational-trains.product.conf': `${PROFILED}RT_PREPARE_COMMAND=uv sync\nRT_PREPARE_OUTPUTS=.venv\n` };
  const { box: both, env: engine } = dockerBox(prepared, { lockfile: false });
  const imageOnly = await start(both, 'run-profile-image-prepare', { ...uv, ...engine, RT_LOCAL_RUNNER: 'image', DOCKER_STAGED: 'pyproject.toml' });
  assert.equal(imageOnly.status, 0, imageOnly.stdout);
  assert.doesNotMatch(imageOnly.stdout, /== prepare:/, 'L3: the prepare command runs where no image is');
});

test('#746 RT_LOCAL_RUNNER=image: the tagged runner built once, run-tests.sh in it with the mounts, the uid and the names, the report where a host run puts it', async () => {
  const { box, calls, env: docker } = dockerBox();
  const host = await start(box, 'run-host', docker);
  assert.equal(host.status, 0, host.stdout);
  assert.deepEqual(calls(), [], 'host, the default, never calls docker');

  const first = await start(box, 'run-image', { ...docker, RT_LOCAL_RUNNER: 'image', RT_PRODUCT_ROOT: box.dir });
  assert.equal(first.status, 0, first.stdout);
  const tag = spawnSync(process.execPath, [path.join(box.dir, 'rational-trains/ci/runner-tag.mjs')], { cwd: box.dir, encoding: 'utf8' }).stdout.trim();
  const image = `rt-app-test-runner:${tag}`;
  const [info, version, inspect, build, id, run] = calls();
  const inspected = ['image', 'inspect', '--format', '{{.Id}}', image];
  assert.deepEqual([info, version, inspect, build.slice(0, -1), id], [['info'], ['--version'], inspected, ['build', '-q', '-t', image], inspected]);
  const at = run.indexOf(IMAGE_ID);
  assert.ok(at > 0 && !run.includes(image), `#2221: the run takes the built image by its id, never its tag: ${run}`);
  const [ws, src] = run.slice(at + 5, at + 7);
  const scratch = path.dirname(src);
  assert.deepEqual([run.slice(at + 1, at + 3), run.slice(at + 4), path.dirname(ws), build.at(-1)], [['bash', '-c'], ['link', ws, src, 'rational-trains'], scratch, path.join(scratch, 'runner')]);
  assert.deepEqual([valuesOf(run, '--user'), valuesOf(run, '--platform'), valuesOf(run, '-w'), run.includes('--rm'), run.includes('--init')], [[`${os.userInfo().uid}:${os.userInfo().gid}`], [], [src], true, true], '#2231: built and run for this machine\'s own architecture');
  const reports = fs.realpathSync(box.reports);
  assert.deepEqual(valuesOf(run, '-v'), [`${scratch}:${scratch}`, `${reports}:${reports}`, `${path.join(box.home, '.rational-trains')}:${scratch}/home/.rational-trains:ro`]);
  const names = valuesOf(run, '-e');
  for (const n of [`HOME=${scratch}/home`, 'RUN_DIR=run-image', `REPORTS_BUCKET=folder:${reports}`, 'RUN_APP_ENV_SECRET=none', 'RUN_TEST_COMMAND', 'RT_LOCAL_RUNNER']) assert.ok(names.includes(n), `${n} reaches the container: ${names}`);
  assert.ok(!names.some((n) => n.startsWith('RT_PRODUCT_ROOT')), 'the outer RT_PRODUCT_ROOT stops at the runner, as on the host (#502)');
  assert.equal(JSON.parse(report(box, 'run-image', 'summary.json')).verdict, 'PASSED');
  assert.match(report(box, 'run-image', 'vitest.txt'), new RegExp(`^suite cwd: ${ws}$[^]*^suite env file: there$`, 'm'));
  assert.ok(!fs.existsSync(scratch) && !fs.existsSync(slot(box)), 'the scratch folder and the slot are freed');

  const again = calls().length;
  const second = await start(box, 'run-image-2', { ...docker, RT_LOCAL_RUNNER: 'image' });
  assert.equal(second.status, 0, second.stdout);
  assert.deepEqual(calls().slice(again).map((c) => c[0]), ['info', '--version', 'image', 'run'], 'the image is there: no build');
});

// protects: [2168-08dcaa] an image run with no engine falling back to the host silently, or image,local falling back unsaid and unrecorded
test('[2168-08dcaa] local-run.sh alone: RT_TEST_EXECUTOR=image with no docker or podman stops with the reason, exit 64, nothing run; RT_TEST_EXECUTOR=image,local runs on the host, said once and named in its summary', async () => {
  const box = checkout();
  const PATH = pathWithout(['docker', 'podman']);
  const refused = await start(box, 'run-no-engine', { RT_TEST_EXECUTOR: 'image', PATH });
  assert.equal(refused.status, 64, refused.stdout);
  assert.equal(refused.stdout.match(/no docker or podman answers here/g)?.length, 1, refused.stdout);
  assert.ok(!fs.existsSync(path.join(box.reports, 'run-no-engine')) && !fs.existsSync(slot(box)), 'no report, no slot taken');
  const fell = await start(box, 'run-fell-back', { RT_TEST_EXECUTOR: 'image,local', PATH });
  assert.equal(fell.status, 0, fell.stdout);
  assert.equal(fell.stdout.match(/^== RT_TEST_EXECUTOR=image,local, and no docker or podman answers here: the run is on this machine's tools/gm)?.length, 1, fell.stdout);
  assert.ok(report(box, 'run-fell-back', 'vitest.txt').includes(`suite node_modules: link ${path.join(fs.realpathSync(box.dir), 'node_modules')}`));
  const summary = JSON.parse(report(box, 'run-fell-back', 'summary.json'));
  assert.deepEqual([summary.runner, summary.runnerLocation, summary.fellBackFrom, summary.fallbackReason], ['local', os.hostname(), 'image', 'no docker or podman answers here']);
});

test('#746 a TERM in image mode stops the run in the container and removes the container by its name', async () => {
  const { box, calls, env: docker } = dockerBox();
  const log = path.join(box.home, 'suite.log');
  const child = spawn('bash', args(box, 'run-stopped'), { env: env(box, { ...docker, RT_LOCAL_RUNNER: 'image', SUITE_LOG: log, SUITE_SLEEP_MS: '20000' }), stdio: 'ignore' });
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  for (let i = 0; i < 600 && !(fs.existsSync(log) && fs.readFileSync(log, 'utf8').includes('start')); i++) await new Promise((r) => setTimeout(r, 50));
  child.kill('SIGTERM');
  assert.equal(await exited, 143);
  assert.throws(() => process.kill(Number(fs.readFileSync(`${log}.pid`, 'utf8')), 0), { code: 'ESRCH' }, 'the suite was stopped');
  assert.deepEqual(calls().at(-1), ['rm', '-f', valuesOf(calls().find((c) => c[0] === 'run'), '--name')[0]]);
  assert.ok(!fs.existsSync(slot(box)), 'the slot is released');
});

const WRITE = "import fs from 'node:fs';\nfs.appendFileSync(process.env.SUITE_WRITE_LOG, JSON.stringify({ home: process.env.HOME, workspace: process.env.RUN_WORKSPACE, args: process.argv.slice(2) }) + '\\n');\n";

// protects: [1833-2f0eed] the host's journal naming the workspace, not /app; an image run that reads the machine's settings as a host run does, and writes the journal from the host, never through a mount
test('#823 L9 L10 image mode: the machine\'s settings and the state root mounted read-only, the journal written on the host after the run', async () => {
  const { box, calls, env: docker } = dockerBox({ 'rational-trains/quality/write-test-run.mjs': WRITE });
  fs.mkdirSync(path.join(box.home, '.config/rt-train'), { recursive: true });
  const log = path.join(box.home, 'write.log');
  const run = await start(box, 'run-journal', { ...docker, RT_LOCAL_RUNNER: 'image', SUITE_WRITE_LOG: log });
  assert.equal(run.status, 0, run.stdout);
  const call = calls().find((c) => c[0] === 'run');
  const src = valuesOf(call, '-w')[0];
  const home = `${path.dirname(src)}/home`;
  const mounts = valuesOf(call, '-v');
  for (const m of [`${path.join(box.home, '.rational-trains')}:${home}/.rational-trains:ro`, `${path.join(box.home, '.config/rt-train')}:${home}/.config/rt-train:ro`]) assert.ok(mounts.includes(m), `${m} in:\n${mounts.join('\n')}`);
  const writes = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(writes, [{ home: box.home, workspace: `${path.dirname(src)}/app`, args: ['--report', path.join(src, 'report'), '--run', 'run-journal', '--uploaded', '1', '--inbox', ''] }], 'one write, on the host');
});

// protects: [1833-2f0eed] a host run under a symlinked TMPDIR (macOS's /var) journaling its files by the absolute scratch path
test('#1833 a host run hands the journal its workspace resolved, as run-tests.sh saw it', async () => {
  const box = checkout({ 'rational-trains/quality/write-test-run.mjs': WRITE });
  const real = tmp('rt-1833-real-');
  const link = path.join(tmp('rt-1833-link-'), 'tmp');
  fs.symlinkSync(real, link);
  const log = path.join(box.home, 'write.log');
  const run = await start(box, 'run-host-journal', { TMPDIR: link, SUITE_WRITE_LOG: log });
  assert.equal(run.status, 0, run.stdout);
  const [write] = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.match(write.workspace, new RegExp(`^${fs.realpathSync(real).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/rt-local-run\\.\\w+/app$`));
});

/** A pnpm install as the image holds it: the manifests and node_modules only, `@x/lib` a `workspace:*` link. */
function pnpmInstall() {
  const [inst, ws] = [tmp('rt-823-app-'), tmp('rt-823-ws-')];
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(inst, rel)), { recursive: true });
    fs.writeFileSync(path.join(inst, rel), text);
  };
  const link = (rel, target) => {
    fs.mkdirSync(path.dirname(path.join(inst, rel)), { recursive: true });
    fs.symlinkSync(target, path.join(inst, rel));
  };
  put('packages/lib/package.json', '{"name":"@x/lib","main":"index.js"}');
  put('apps/web/package.json', '{"name":"web","dependencies":{"@x/lib":"workspace:*","dep":"1.0.0"}}');
  put('node_modules/.pnpm/dep@1.0.0/node_modules/dep/index.js', "module.exports = 'dep';\n");
  put('node_modules/.modules.yaml', 'layoutVersion: 5\n');
  link('node_modules/dep', '.pnpm/dep@1.0.0/node_modules/dep');
  link('apps/web/node_modules/dep', '../../../node_modules/.pnpm/dep@1.0.0/node_modules/dep');
  link('apps/web/node_modules/@x/lib', '../../../../packages/lib');
  for (const [rel, text] of [['pnpm-lock.yaml', "lockfileVersion: '9.0'\n"], ['packages/lib/package.json', '{"name":"@x/lib","main":"index.js"}'], ['packages/lib/index.js', "module.exports = 'lib source';\n"], ['apps/web/package.json', '{}']]) {
    fs.mkdirSync(path.dirname(path.join(ws, rel)), { recursive: true });
    fs.writeFileSync(path.join(ws, rel), text);
  }
  return { inst, ws };
}

// protects: an image run of a pnpm workspace whose workspace:* package resolves to its source, not the image's bare manifest
test('#823 C13 the image\'s node_modules in the workspace: workspace links resolve inside it, the .pnpm store stays one link', () => {
  const { inst, ws } = pnpmInstall();
  const linked = spawnSync(process.execPath, [path.join(systemRoot(), 'ci/link-modules.mjs'), inst, ws], { encoding: 'utf8' });
  assert.equal(linked.status, 0, linked.stderr);
  const required = spawnSync(process.execPath, ['-e', "console.log(require('@x/lib'), require('dep'))"], { cwd: path.join(ws, 'apps/web'), encoding: 'utf8' });
  assert.equal(required.stdout.trim(), 'lib source dep', required.stderr);
  assert.equal(fs.readlinkSync(path.join(ws, 'node_modules/.pnpm')), path.join(inst, 'node_modules/.pnpm'));
  assert.equal(fs.readlinkSync(path.join(ws, 'apps/web/node_modules/@x/lib')), '../../../../packages/lib', 'the link as pnpm wrote it');
  assert.ok(fs.existsSync(path.join(ws, 'node_modules/.modules.yaml')));

  const npm = { inst: tmp('rt-823-npm-'), ws: tmp('rt-823-npm-ws-') };
  fs.mkdirSync(path.join(npm.inst, 'node_modules/dep'), { recursive: true });
  fs.writeFileSync(path.join(npm.ws, 'package-lock.json'), '{"lockfileVersion":3}\n');
  assert.equal(spawnSync(process.execPath, [path.join(systemRoot(), 'ci/link-modules.mjs'), npm.inst, npm.ws]).status, 0);
  assert.equal(fs.readlinkSync(path.join(npm.ws, 'node_modules')), path.join(npm.inst, 'node_modules'), "npm's tree, with no workspace links, stays one link");
});

// protects: an image run of a product whose adapter makes no node_modules handed a JS tree it never installed; and one whose
// tree goes unlinked because the workspace is still empty when linked (local-run.sh), or its install is declared with no lockfile
test('[1936-ecf6d8] link-modules links nothing for a declared adapter that is not JS, and says so; pnpm and npm link as before, into an empty workspace too', () => {
  const linkCli = (inst, ws, cwd, env = {}) => spawnSync(process.execPath, [path.join(systemRoot(), 'ci/link-modules.mjs'), inst, ws], { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
  const src = tmp('rt-1936-src-');
  fs.writeFileSync(path.join(src, 'py.adapter.json'), fs.readFileSync(path.join(systemRoot(), 'lib/seams/js.adapter.json'), 'utf8').replace('"id": "js"', '"id": "py"'));
  const python = { inst: tmp('rt-1936-py-'), ws: tmp('rt-1936-py-ws-') };
  fs.mkdirSync(path.join(python.inst, 'node_modules/dep'), { recursive: true });
  const py = linkCli(python.inst, python.ws, src, { RT_PRODUCT_ADAPTER: 'py.adapter.json' });
  assert.deepEqual([py.status, py.stderr.trim(), fs.existsSync(path.join(python.ws, 'node_modules'))], [0, 'link-modules: the product adapter py (py.adapter.json) is not JS, whose install makes node_modules: nothing linked', false]);
  for (const env of [{}, { RT_PRODUCT_ADAPTER: 'none' }]) {
    const [inst, empty] = [pnpmInstall().inst, tmp('rt-1936-empty-ws-')];
    const run = linkCli(inst, empty, src, env);
    assert.deepEqual([run.status, run.stderr], [0, ''], JSON.stringify(env));
    assert.equal(fs.readlinkSync(path.join(empty, 'node_modules/.pnpm')), path.join(inst, 'node_modules/.pnpm'), `no lockfile where it starts nor in the workspace: linked as the image installed (${JSON.stringify(env)})`);
  }
});

// protects: a product whose own adapter installs by pnpm run with none of its dependencies (integration)
test('[2339-8f70ec] link-modules links for a custom adapter whose installing lockfile is pnpm\'s; one whose manager makes no node_modules still gets none', () => {
  const js = JSON.parse(fs.readFileSync(path.join(systemRoot(), 'lib/seams/js.adapter.json'), 'utf8'));
  const uv = { ...js, id: 'py', lockfiles: [{ file: 'uv.lock', manager: 'uv', format: 'uv-lock', osv: false, installs: true }, { ...js.lockfiles[0], installs: false }], managers: { ...js.managers, uv: { install: 'uv sync', run: { command: 'uv', separator: '' }, exec: ['uv', 'run'], filters: false } }, scripts: 'uv' };
  const src = tmp('rt-2339-src-');
  for (const [name, text] of Object.entries({ 'mine.json': JSON.stringify({ ...js, id: 'mine' }), 'uv.json': JSON.stringify(uv), 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n", 'uv.lock': 'version = 1\n' })) fs.writeFileSync(path.join(src, name), text);
  const link = (adapter) => {
    const [inst, ws] = [pnpmInstall().inst, tmp('rt-2339-ws-')];
    const run = spawnSync(process.execPath, [path.join(systemRoot(), 'ci/link-modules.mjs'), inst, ws], { cwd: src, encoding: 'utf8', env: { ...process.env, RT_PRODUCT_ADAPTER: adapter } });
    assert.equal(run.status, 0, run.stderr);
    return { linked: fs.existsSync(path.join(ws, 'node_modules/dep/index.js')), said: run.stderr.trim() };
  };
  assert.deepEqual(link('mine.json'), { linked: true, said: '' });
  assert.deepEqual(link('uv.json'), { linked: false, said: 'link-modules: the product adapter py (uv.json) is not JS, whose install makes node_modules: nothing linked' });
});

const BUILD_MS = 30 * 60_000;
test('#746 a real docker: the run in the built image completes as this uid, and the host reads its report', { skip: unlessReal('docker'), timeout: BUILD_MS }, async () => {
  const box = checkout({}, { git: true });
  const run = await start(box, 'run-real-image', { RT_LOCAL_RUNNER: 'image' }, BUILD_MS);
  assert.equal(run.status, 0, run.stdout);
  assert.match(report(box, 'run-real-image', 'vitest.txt'), /^suite env file: there$/m);
  const folder = path.join(box.reports, 'run-real-image');
  for (const f of fs.readdirSync(folder)) assert.equal(fs.statSync(path.join(folder, f)).uid, os.userInfo().uid, f);
});

test("run-tests.sh holds under macOS's bash 3.2: no mapfile, no bare expansion of a possibly empty array", () => {
  const text = fs.readFileSync(path.join(systemRoot(), 'ci/run-tests.sh'), 'utf8');
  assert.doesNotMatch(text, /\bmapfile\b/);
  const guarded = text.replace(/\$\{(limit|coverage|related)\[@\]\+"\$\{\1\[@\]\}"\}/g, '');
  assert.doesNotMatch(guarded, /"\$\{(limit|coverage|related)\[@\]\}"/);
  assert.match(text, /^ws=\/app$/m, "the image's workspace stays the default");
});
