import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { watchSaid } from '../../train/arrival.mjs';
import '../../train/signal.mjs';
import { REPO } from '../../lib/test-names.mjs';

const TRAIN = 92616;
const SIGNAL = fileURLToPath(new URL('../../train/signal.mjs', import.meta.url));
let invocation = 0;

function fixture(t, deployment) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-ready-output-2616-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = {
    HOME: root, RT_TEST_REAL_HOME: root, RT_DEPLOYMENT: deployment ?? '',
    RT_BOARD_NUMBER: 'none', RT_QUALITY_OFF: '1', RT_CODE_HOST_TRANSPORT: 'graphql',
    DISPATCH_WORKTREE: path.join(root, 'dispatcher checkout'),
  };
  const expected = watchSaid({ worktree: env.DISPATCH_WORKTREE, deployment }, TRAIN);
  const run = async (state, { from = 'ready', kind = 'standard', force = false } = {}) => {
    const issue = {
      number: TRAIN, title: 'Autopilot train: Window 0.5.1', state: 'OPEN',
      body: [`**Kind:** ${kind}`, '**Short name:** Window', '**Version:** 0.5.1', `**State:** ${from}`].join('\n'),
      repository: { nameWithOwner: REPO }, subIssues: { nodes: [], pageInfo: { hasNextPage: false } },
    };
    const savedEnv = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
    const argv = process.argv;
    const result = { status: null, stdout: '', stderr: '', issue };
    const exit = new Error('CLI exit');
    const exec = t.mock.method(childProcess, 'execFileSync', (command, args, options) => {
      if (command === 'gh') {
        const q = args.find((a) => a.startsWith('query=')) ?? '';
        if (q.includes(`issue(number: ${TRAIN})`) && q.includes('subIssues')) {
          return JSON.stringify({ data: { repository: { issue } } });
        }
        if (args[0] === 'issue' && args[1] === 'edit') {
          issue.body = options.input;
          return '';
        }
      }
      throw new Error(`unexpected command: ${command} ${args.join(' ')}`);
    });
    const spawn = t.mock.method(childProcess, 'spawnSync', (command, args) => {
      assert.equal(command, process.execPath);
      assert.ok(args[0].endsWith('/quality/journal-sync.mjs'), args.join(' '));
      return { status: 0, stdout: '[]\n', stderr: '' };
    });
    const stdout = t.mock.method(process.stdout, 'write', (text) => ((result.stdout += String(text)), true));
    const stderr = t.mock.method(process.stderr, 'write', (text) => ((result.stderr += String(text)), true));
    const stop = t.mock.method(process, 'exit', (code) => { result.status = code; throw exit; });
    try {
      Object.assign(process.env, env);
      process.argv = [process.execPath, SIGNAL, '--set-state', String(TRAIN), state, ...(force ? ['--force'] : [])];
      syncBuiltinESMExports();
      await assert.rejects(import(`${new URL('../../train/signal.mjs', import.meta.url).href}?ready-test-2616=${invocation++}`), (error) => error === exit);
    } finally {
      process.argv = argv;
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      for (const mocked of [stop, stdout, stderr, exec, spawn]) mocked.mock.restore();
      syncBuiltinESMExports();
    }
    return result;
  };
  return { run, expected };
}

// protects: successful ready commands losing the deployment's watch and attach commands (integration)
for (const deployment of ['orchard', null]) {
  test(`[2616-2b7137] --set-state ready ends with both commands for ${deployment ?? 'the first deployment'}`, { timeout: 60_000 }, async (t) => {
    const w = fixture(t, deployment);
    const r = await w.run('ready', { from: 'draft', force: true });
    assert.equal(r.status, 0, JSON.stringify(r));
    assert.match(r.issue.body, /\*\*State:\*\* ready/);
    const lines = r.stdout.trimEnd().split('\n');
    assert.ok(lines.length >= 3, `the move summary must be followed by both commands:\n${r.stdout}`);
    assert.ok(lines.at(-2).includes(w.expected.watch), r.stdout);
    assert.ok(lines.at(-1).includes(w.expected.attach), r.stdout);
  });
}

test('[2616-e84d12] other states and refused ready moves print neither command', { timeout: 60_000 }, async (t) => {
  const w = fixture(t, 'orchard');
  for (const state of ['draft', 'running', 'arrived', 'closed']) {
    const r = await w.run(state, { force: true });
    assert.equal(r.status, 0, JSON.stringify(r));
    for (const command of Object.values(w.expected).slice(0, 2)) {
      assert.ok(!`${r.stdout}\n${r.stderr}`.includes(command), r.stdout + r.stderr);
    }
    assert.doesNotMatch(r.stdout + r.stderr, /train-watch|tmux .*attach/);
  }
  for (const options of [{ from: 'running' }, { from: 'draft', kind: 'unknown' }]) {
    const r = await w.run('ready', options);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout + r.stderr, /train-watch|tmux .*attach/);
  }
});
