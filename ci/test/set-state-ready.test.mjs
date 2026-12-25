// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { LEAVE } from '../../train/arrival.mjs';
import { moveSaid } from '../../train/signal-journal.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';

const MOVED = { code: 0, line: '== #7: draft -> ready (the State line; no board; the journal written)' };

/** @param {import('node:test').TestContext} t @param {string} deployment */
function machine(t, deployment) {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'set-state-ready-'));
  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  return { top, env: { HOME: top, DISPATCH_CHECKOUT: path.join(top, 'product'), RT_DEPLOYMENT: deployment } };
}

// protects: a command that names another deployment's worktree or socket (unit)
test('[2616-2b7137] the two commands name the deployment, its dispatcher worktree and its socket', (t) => {
  for (const [deployment, suffix] of [['orchard', '-orchard'], ['', '']]) {
    const { top, env } = machine(t, deployment);
    const watch = path.join(top, `rt-dispatcher${suffix}`, systemPrefix(), 'train/watch/train-watch');
    assert.deepEqual(moveSaid(7, 'ready', MOVED, env).split('\n'), [MOVED.line, `RT_DEPLOYMENT=${deployment} ${watch} 7`, `tmux -L rt-trains${suffix} attach -t train-7   (${LEAVE})`]);
  }
});

// protects: a watch command for a train whose move failed, or that is not waiting to start (unit)
test('[2616-e84d12] another state, and a ready whose row was not written, say their answer alone', (t) => {
  const { env } = machine(t, 'orchard');
  for (const state of ['draft', 'running', 'arrived', 'closed']) assert.equal(moveSaid(7, state, MOVED, env), MOVED.line);
  const failed = { code: 1, line: '== #7: the State line moved; the journal did not record it: run it again' };
  assert.equal(moveSaid(7, 'ready', failed, env), failed.line);
});

// protects: a move that succeeded ending in a stack trace because its commands could not be named (unit)
test('a deployment name the loader refuses is said after the answer, never thrown', (t) => {
  const { env } = machine(t, 'no such/name');
  const [answer, why, ...more] = moveSaid(7, 'ready', MOVED, env).split('\n');
  assert.deepEqual([answer, more], [MOVED.line, []]);
  assert.match(why, /^== the commands to watch #7 are not known: ./);
});
