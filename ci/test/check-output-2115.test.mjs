// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { inDir, shIn, trainCar } from '../../cloud-reviewer/test/fixtures/queue-car.mjs';
import { systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { evidenceLine, evidenceOf } from '../../lib/command-result.mjs';
import { laneFile, main, runEnded, runSuite } from '../../train/lane-exec.mjs';
import { cloudRunCache, liveSh, releaseCar, runCloudTests, stopHint } from '../../train/release-queue.mjs';
import { stopComment, stopStep } from '../../train/queue-stop.mjs';
import { stopOf } from '../../train/status/go-wait.mjs';
import { oneSide } from './fixtures/product.mjs';

const CLOUD_TEST = `${systemPrefix()}ci/cloud-test.sh`;
const REPORT = 'https://storage.cloud.google.com/bucket/run-2115/report.html';
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (/** @type {string} */ prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
/** An executable bash stand-in. @param {string} body */
const stub = (body) => {
  const file = path.join(tmp('rt-2115-stub-'), 'stand-in.sh');
  fs.writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  return file;
};
const lines = (/** @type {string} */ name, /** @type {number} */ from, /** @type {number} */ to) => Array.from({ length: to - from + 1 }, (_, i) => `${name}-${from + i}`).join('\n');
/** The queue's own sh, its cloud tests the stand-in, at `limitMs`. @param {string} file @param {number} [limitMs] */
const queueSh = (file, limitMs = 60_000) => {
  const live = liveSh({ limit: () => limitMs, log: () => {} });
  return (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ opts) => live(cmd === CLOUD_TEST ? file : cmd, args, opts);
};
/** runCloudTests into a train branch, its error. @param {string} file @param {number} [limitMs] */
const failedRun = (file, limitMs) => {
  const cacheFile = path.join(tmp('rt-2115-cache-'), 'car.json');
  try {
    runCloudTests({ sh: queueSh(file, limitMs), target: 'train/0.8.1', cacheFile });
  } catch (error) {
    return /** @type {any} */ (error);
  }
  return assert.fail('the run passed');
};

// protects: [2115-e9f6b7] a queue stop whose comment says only "exited 1", with no exit, seconds, report or output
test('[2115-e9f6b7] the queue\'s test step that exits 1 stops with its exit, seconds, report and last lines, and is still a tests stop', async () => {
  const car = trainCar();
  made.push(car.dir);
  if (oneSide()) {
    car.w('changelog.d/9.md', '**Change:** feature\n\n- **A car.** It does a thing (#9).\n');
    car.g('add', '-A');
    car.g('commit', '-qm', "the car's kind");
  }
  const cache = cloudRunCache('feat/9-car');
  const file = stub(`for i in $(seq 1 50); do echo "line-$i"; done\nmkdir -p "$(dirname "$STUB_CACHE")"\nprintf '{"run":"run-2115","report":"${REPORT}"}' > "$STUB_CACHE"\nexit 1`);
  process.env.STUB_CACHE = cache;
  const { sh } = shIn(car.work);
  const real = queueSh(file);
  const rows = [];
  const err = await inDir(car.work, () => releaseCar({ pr: 9, target: 'train/0.5.x', train: 7, releaseDate: () => '2026-12-07', localTests: false, log: () => {}, recordImpl: async (r) => void rows.push(r), sh: (cmd, args, opts) => (cmd === CLOUD_TEST ? real(cmd, args, opts) : sh(cmd, args)) })).catch((e) => e);
  delete process.env.STUB_CACHE;
  assert.equal(err?.message, `cloud tests on the tree being merged: ${file} exited 1`);
  const log = cache.replace(/\.json$/, '.log');
  assert.deepEqual({ ...err.evidence, seconds: 0 }, { exit: 1, signal: null, seconds: 0, log, report: REPORT, tail: lines('line', 11, 50) });
  assert.equal(fs.readFileSync(log, 'utf8'), `${lines('line', 1, 50)}\n`, 'the whole output is kept beside the run cache');

  const comment = stopComment(9, err.message, stopHint({ error: err, pr: 9, target: 'train/0.5.x' }), err.evidence);
  assert.ok(comment.includes(`\n\nIts output: exit 1 after ${err.evidence.seconds} s; report ${REPORT}\n\n\`\`\`\n${lines('line', 11, 50)}\n\`\`\``), comment);
  assert.ok(!comment.includes('line-10\n') && !comment.includes(log), 'at most 40 lines, and no local path posted');

  assert.equal(stopStep(err.step), 'tests');
  assert.deepEqual(rows.map((r) => [r.car_events[0].detail, r.car_events[0].link]), [['tests', REPORT]], 'it still exports queue_tests, never other');
  const token = 'ab12'.repeat(10);
  assert.equal(evidenceOf({ exit: 1, seconds: 1, output: `GET /x\nAuthorization: Bearer ${token}\n` }).tail, 'GET /x\nAuthorization: Bearer [redacted]', 'a tail is scrubbed as a posted text is');
});

// protects: [2115-4b1e09] a longer stop comment that go-wait.mjs no longer reads back
test('[2115-4b1e09] go-wait.mjs still reads the stop\'s PR and message from the comment with its output', () => {
  const message = 'cloud tests on the tree being merged: ci/cloud-test.sh exited 1';
  const evidence = { exit: 1, signal: null, seconds: 312, log: '/home/x/.cache/rt-cloud-test/car.log', report: REPORT, tail: 'a "quoted". line\n```\nfenced' };
  const body = stopComment(2115, message, 'The car stays at Ready for Deployment; nothing was merged.', evidence);
  assert.ok(body.includes('\n````\na "quoted". line\n```\nfenced\n````'), 'a fence the tail cannot close');
  assert.deepEqual(stopOf([{ body, url: 'https://github.com/o/r/issues/1#c', createdAt: '2026-12-07T10:00:00Z' }]), { pr: 2115, at: '2026-12-07T10:00:00Z', url: 'https://github.com/o/r/issues/1#c', why: message });
});

// protects: [2115-51f577] a queue test step stopped at its time limit with no word of what it wrote
test('[2115-51f577] the queue\'s test step killed at its time limit says so, with the lines it wrote or no output; exit 1 with none says no output', () => {
  const wrote = failedRun(stub('echo still-running\nexec sleep 30'), 1500);
  assert.match(wrote.message, /did not finish within 2 s and was stopped/);
  assert.equal(wrote.evidence.tail, 'still-running');
  assert.equal(evidenceLine({ ...wrote.evidence, log: null }), `killed by the time limit after ${wrote.evidence.seconds} s`);

  const silent = failedRun(stub('exec sleep 30'), 1500);
  assert.equal(silent.evidence.tail, `killed by the time limit after ${silent.evidence.seconds} s, no output`);

  const empty = failedRun(stub('exit 1'));
  assert.deepEqual([empty.evidence.exit, empty.evidence.tail, empty.evidence.report], [1, 'no output', null]);
  assert.match(stopComment(9, empty.message, 'hint', empty.evidence), /\nIts output: exit 1 after \d+ s\n\n```\nno output\n```$/);
});

const FILES = { 'changelog.d/2115.md': '**Change:** fix\n\n- the output\n', 'lib/x.mjs': 'export const x = 1;\n' };
const STAND_IN = `import fs from 'node:fs';
import path from 'node:path';
const [turnFile, answer] = process.argv.slice(2);
const input = JSON.parse(fs.readFileSync(turnFile, 'utf8'));
fs.readFileSync(0, 'utf8');
for (const [file, text] of Object.entries(input.turn === 1 ? ${JSON.stringify(FILES)} : {})) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
fs.writeFileSync(answer, JSON.stringify({ status: 'done', commit: 'fix(#2115): turn ' + input.turn, summary: 'done', fixed: [], refused: [], block: null }));
`;
const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A driver lane whose suite is the stand-in, run to its hand-back. @param {string} suite */
async function lane(suite) {
  const dir = tmp('rt-2115-lane-');
  const [origin, repo, worktree] = ['origin.git', 'primary', 'worktree'].map((name) => path.join(dir, name));
  execFileSync('git', ['init', '-q', '--bare', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false']]) git(repo, 'config', key, value);
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
  fs.writeFileSync(path.join(repo, 'VERSION'), '0.8.0\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'start');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main:train/0.8.1');
  fs.writeFileSync(path.join(dir, 'stand-in.mjs'), STAND_IN);
  const handBacks = [];
  const steps = {
    install: () => {},
    author: () => {},
    doneIds: async () => null,
    suite: (/** @type {any} */ o) => runSuite(o, { run: (_cmd, _args, opts) => runEnded('bash', [suite], opts) }),
    gh: () => JSON.stringify([{ number: 99115 }]),
    handBack: (/** @type {string[]} */ args) => (handBacks.push(args), 'handed back'),
  };
  const printed = [];
  await main(['--car', '2115', '--train', '2098', '--base', 'origin/train/0.8.1', '--executor', 'command', '--command', path.join(dir, 'stand-in.mjs'), '--worktree', worktree, '--execution', 'command:test-2115', '--verifier-model', 'claude-opus-5-5'], {
    env: process.env, repo, steps,
    issue: () => ({ title: 'A failed check carries its output', body: '**Developer effort:** high', text: 'the car', labels: ['rational-trains'] }),
    out: (s) => printed.push(s), write: async () => ({ ok: true }), rates: {},
  });
  const result = JSON.parse(printed.join(''));
  const failed = JSON.parse(fs.readFileSync(laneFile(worktree, 2), 'utf8')).failed;
  return { result, failed, block: handBacks[0][handBacks[0].indexOf('--block') + 1], log: laneFile(worktree, 1, 'suite.log') };
}

// protects: [2115-a6ebfd] a lane suite with no output, or killed by a signal, handed back as an empty "the suite failed:" block
test('[2115-a6ebfd] a lane suite that exits with no output, or is killed by a signal, hands back a block naming the exit or the signal and no output', async () => {
  const silent = await lane(stub('exit 3'));
  assert.equal(silent.result.status, 'blocked');
  assert.match(silent.failed.suite, /^exit 3 after \d+ s; log \S+suite\.log\nno output$/);
  assert.match(silent.block, /^the suite failed \(exit 3 after \d+ s; log \S+suite\.log\):\nno output\n\ndone$/);
  assert.ok(silent.block.slice(0, 200).includes('exit 3'), 'the hand-back keeps the exit');

  const killed = await lane(stub('kill -9 $$'));
  assert.match(killed.block, /^the suite failed \(killed by SIGKILL after \d+ s; log \S+\):\nkilled by SIGKILL, no output\n/);

  const ceiling = await runSuite({ car: 2115, worktree: tmp('rt-2115-wt-'), env: {}, log: path.join(tmp('rt-2115-log-'), 'suite.log') }, { run: async (_c, _a, o) => (fs.writeFileSync(o.log, '== report: file:///r/run/report.html\nlast words\n'), { code: 124, signal: null, error: null, seconds: 2700 }) });
  assert.equal(evidenceLine(ceiling.evidence).split('; log ')[0], 'killed by the time limit after 2700 s; report file:///r/run/report.html');
  assert.equal(ceiling.evidence.tail, '== report: file:///r/run/report.html\nlast words');
});

// protects: [2115-5fb46f] a failed product lane whose log line says "exit N" and nothing of its output
test('[2115-5fb46f] a failed product lane prints its last 20 lines after its exit line, or no output', () => {
  const text = fs.readFileSync(path.join(systemRoot(), 'ci/run-tests.sh'), 'utf8').split('\n');
  const from = text.findIndex((l) => l.startsWith('failed_tail() {'));
  const loop = text.find((l) => l.includes('== product lane $name ($run): exit'));
  assert.ok(from >= 0 && loop, 'run-tests.sh defines failed_tail and prints the product lanes');
  const src = tmp('rt-2115-run-');
  const report = path.join(src, 'report');
  fs.mkdirSync(report);
  for (const [name, status, output] of [['qa', '1', `${lines('qa', 1, 30)}\n`], ['empty', '2', ''], ['fine', '0', 'all good\n']]) {
    fs.writeFileSync(path.join(report, `lane-${name}.status`), `${status}\n`);
    fs.writeFileSync(path.join(report, `lane-${name}.txt`), output);
  }
  fs.writeFileSync(path.join(src, 'lanes'), ['qa', 'test:qa', 'empty', 'cmd:true', 'fine', 'test:fine', ''].join('\0'));
  const code = `set -uo pipefail\nsrc=${JSON.stringify(src)}\nlane_list=$src/lanes\n${text.slice(from, text.indexOf('}', from) + 1).join('\n')}\n${loop}\n`;
  const out = spawnSync('bash', ['-c', code], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout, `== product lane qa (test:qa): exit 1\n${lines('qa', 11, 30)}\n== product lane empty (cmd:true): exit 2\nno output\n== product lane fine (test:fine): exit 0\n`);
});
