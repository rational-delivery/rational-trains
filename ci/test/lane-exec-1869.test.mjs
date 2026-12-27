import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { evidenceOf } from '../../lib/command-result.mjs';
import { laneFile, main } from '../../train/lane-exec.mjs';

const CAR = 1869;
const PR = 99869;
const BASE = 'origin/train/0.7.44';
const SUMMARY = 'The unrelated setup-proof.test.mjs failure needs a separate fix.';
const SUITE = 'FAILED: tests 10/11 passed, 1 failed\nFAILED GATES ci';
const FAILED = `exit 1 after 3 s\n${SUITE}`;
const TESTS = '== ci lane\n✖ failing tests:\n✖ setup-proof.test.mjs\n  AssertionError: expected true';
const FILES = { 'changelog.d/1869.md': '**Change:** fix\n\n- the loop\n', 'lib/x.mjs': 'export const x = 1;\n' };
const STAND_IN = `import fs from 'node:fs';
import path from 'node:path';
const [turnFile, answer] = process.argv.slice(2);
const input = JSON.parse(fs.readFileSync(turnFile, 'utf8'));
const plan = JSON.parse(fs.readFileSync(process.env.RT_STANDIN_PLAN, 'utf8'));
fs.readFileSync(0, 'utf8');
for (const [file, text] of Object.entries(plan[input.turn] ?? {})) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
fs.writeFileSync(answer, JSON.stringify({ status: 'done', commit: 'fix(#1869): turn ' + input.turn, summary: ${JSON.stringify(SUMMARY)}, fixed: [], refused: [], block: null }));
`;

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function setup(t, { tests = TESTS, plan = { 1: FILES } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1869-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const [origin, repo, worktree] = ['origin.git', 'primary', 'worktree'].map((name) => path.join(dir, name));
  execFileSync('git', ['init', '-q', '--bare', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false']]) git(repo, 'config', key, value);
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
  fs.writeFileSync(path.join(repo, 'VERSION'), '0.7.43\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'start');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main:train/0.7.44');
  fs.writeFileSync(path.join(dir, 'stand-in.mjs'), STAND_IN);
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(plan));
  const calls = { suites: 0, handBacks: [] };
  const steps = {
    install: () => {},
    author: () => {},
    doneIds: async () => null,
    suite: async () => (calls.suites++, { ok: false, tail: SUITE, tests, evidence: evidenceOf({ exit: 1, seconds: 3, output: SUITE }) }),
    gh: () => JSON.stringify([{ number: PR }]),
    handBack: (args) => (calls.handBacks.push(args), 'handed back'),
  };
  const run = async () => {
    const printed = [];
    const code = await main(['--car', String(CAR), '--train', '1844', '--base', BASE, '--executor', 'command', '--command', path.join(dir, 'stand-in.mjs'), '--worktree', worktree, '--execution', 'command:test-1869', '--verifier-model', 'claude-opus-5-5'], {
      env: { ...process.env, RT_STANDIN_PLAN: path.join(dir, 'plan.json') }, repo, steps,
      issue: () => ({ title: 'A no-change turn after a failed suite', body: '**Developer effort:** high', text: 'the car', labels: ['rational-trains'] }),
      out: (s) => printed.push(s), write: async () => ({ ok: true }), rates: {},
    });
    return { code, result: JSON.parse(printed.join('')) };
  };
  const input = (turn) => JSON.parse(fs.readFileSync(laneFile(worktree, turn), 'utf8'));
  return { run, calls, input, worktree, steps };
}

test('[1869-f4f15a] done with no change after a failed suite blocks immediately with its failing tests and the summary', async (t) => {
  const s = setup(t);
  const { code, result } = await s.run();
  assert.deepEqual([code, result.status, result.turns], [2, 'blocked', [1, 2]]);
  assert.ok(result.block.includes(TESTS));
  assert.ok(result.block.includes(SUMMARY));
  assert.doesNotMatch(result.block, /the turn changed no file/);
  assert.equal(s.calls.suites, 1);
  assert.equal(git(s.worktree, 'rev-list', '--count', `${BASE}..HEAD`), '1');
  assert.equal(s.calls.handBacks.length, 1);
  const args = s.calls.handBacks[0];
  assert.equal(args[args.indexOf('--block') + 1], result.block);
});

test('[1869-f4f15a] a failed suite without named tests blocks with its tail and the summary', async (t) => {
  const s = setup(t, { tests: '' });
  const { result } = await s.run();
  assert.deepEqual([result.status, result.turns], ['blocked', [1, 2]]);
  assert.ok(result.block.includes(SUITE));
  assert.ok(result.block.includes(SUMMARY));
  assert.doesNotMatch(result.block, /the turn changed no file/);
});

test('[1869-53520d] a check retry keeps the failed suite and tests beside its check for the next turn', async (t) => {
  const s = setup(t, { plan: { 1: FILES, 2: { VERSION: '0.7.44\n' }, 3: { VERSION: '0.7.43\n' } } });
  const { result } = await s.run();
  assert.deepEqual(s.input(2).failed, { suite: FAILED, tests: TESTS });
  assert.deepEqual(s.input(3).failed, { suite: FAILED, tests: TESTS, check: 'the change carries a release file (VERSION): a car carries no version and no notes, only its fragment' });
  assert.deepEqual([result.status, result.turns], ['blocked', [1, 2, 3]]);
  assert.ok(result.block.includes(TESTS));
  assert.ok(result.block.includes(SUMMARY));
  assert.doesNotMatch(result.block, /the turn changed no file/);
  assert.equal(s.calls.suites, 1);
});

test('done with no change before any suite keeps the existing check retry', async (t) => {
  const s = setup(t, { plan: {} });
  const { result } = await s.run();
  assert.deepEqual([result.status, result.turns], ['blocked', [1, 2]]);
  assert.deepEqual(s.input(2).failed, { check: 'the turn changed no file' });
  assert.equal(result.block, 'a check refused the change twice: the turn changed no file');
  assert.equal(s.calls.suites, 0);
});

test('[1869-53520d] a done-ids hold after a new commit drops the previous head\'s suite failure', async (t) => {
  const s = setup(t, { plan: { 1: FILES, 2: { 'lib/x.mjs': 'export const x = 2;\n' } } });
  const hold = 'done-ids holds the car: a Done-when ID is missing';
  let checks = 0;
  s.steps.doneIds = async () => (++checks === 2 ? hold : null);
  const { code, result } = await s.run();
  assert.deepEqual([code, result.status, result.turns], [2, 'blocked', [1, 2, 3]]);
  assert.deepEqual(s.input(2).failed, { suite: FAILED, tests: TESTS });
  assert.deepEqual(s.input(3).failed, { check: hold });
  assert.equal(result.block, 'a check refused the change twice: the turn changed no file');
  assert.doesNotMatch(result.block, /the suite failed|setup-proof\.test\.mjs/);
  assert.equal(s.calls.suites, 1);
  assert.equal(checks, 2);
  assert.equal(git(s.worktree, 'rev-list', '--count', `${BASE}..HEAD`), '2');
  assert.equal(result.head, git(s.worktree, 'rev-parse', 'HEAD'));
  const args = s.calls.handBacks[0];
  assert.equal(args[args.indexOf('--head') + 1], result.head);
});
