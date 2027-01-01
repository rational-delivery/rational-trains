import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config, filesOf, HAND } from '../../train/dispatch.mjs';
import { MAKE_UP } from '../../train/plan-check.mjs';
import { COMMENTED, issueSaid } from './fixtures/issue-gh.mjs';

const TRAIN = 1942;
const NOW = new Date('2026-12-05T09:00:00.000Z');
const NO_REPO = { head: () => 'a'.repeat(40), files: () => [], resolve: () => null, version: () => null };

function resume(t, ownerStops) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'resumed-start-2060-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const c = config({ HOME: home, DISPATCH_CHECKOUT: path.join(home, 'primary'),
    DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX',
    DISPATCH_GATE: 'GATE', DISPATCH_CLAUDE: '/fixture/claude', DISPATCH_START_CHECK_MS: '0' });
  const lock = { train: TRAIN, session: `train-${TRAIN}`, socket: c.socket, light: '🟢',
    startedAt: '2026-12-05T08:58:00.000Z', launched: false };
  fs.mkdirSync(c.stateDir, { recursive: true });
  fs.writeFileSync(filesOf(c).lock, `${JSON.stringify(lock)}\n`);
  let state = 'running';
  let stopped = false;
  let launched = false;
  const moves = [];
  const reads = [];
  const result = (status, stdout = '') => ({ status, stdout, stderr: '', error: null });
  const run = (cmd, args) => {
    if (cmd === 'GH' && args[1] === 'view') {
      reads.push(state);
      return result(0, issueSaid(`**Short name:** Journal\n**State:** ${state}\n`));
    }
    if (cmd === 'GH' && args[1] === 'comment') return result(0, COMMENTED);
    if (cmd === 'SIGNAL' && args[0] === '--set-state') {
      moves.push(args.slice());
      state = args[2];
      return result(0, `== #${TRAIN}: the State line; the journal written\n`);
    }
    if (cmd === 'SIGNAL' && args[0] === '--weekly-window') return result(0, 'default\n');
    if (cmd === process.execPath && args[0] === MAKE_UP) return result(0, `${JSON.stringify({ ready: true, line: 'ready for the go' })}\n`);
    if (cmd === 'TMUX' && args[2] === 'has-session') return result(launched ? 0 : 1);
    if (cmd === 'TMUX' && args[2] === 'new-session') { launched = true; return result(0); }
    return assert.fail(`unexpected call: ${cmd} ${args.join(' ')}`);
  };
  const repo = () => {
    if (ownerStops && !stopped) {
      assert.deepEqual(reads, ['running'], 'the resumed start has already read its initial state');
      run('SIGNAL', ['--set-state', String(TRAIN), 'ready', '--force']);
      stopped = true;
    }
    return NO_REPO;
  };
  const text = HAND.start(c, run, () => true, TRAIN, '🟢', {
    dry: false, now: NOW, sleep: () => {}, repo, resume: lock,
  });
  return { text, state, moves, launched, stopped };
}

test('[2060-15fc49] a resumed start preserves the owner\'s forced ready state set during its preparation', (t) => {
  const r = resume(t, true);
  assert.equal(r.stopped, true, 'the owner stopped an already-resuming start');
  assert.deepEqual(r.moves, [['--set-state', String(TRAIN), 'ready', '--force']], 'the resumed start must issue no running move after the owner stopped it');
  assert.equal(r.state, 'ready');
  assert.equal(r.launched, false, 'no conductor may launch for the stopped train');
  assert.doesNotMatch(String(r.text), /STARTED/);
});

test('[2060-15fc49] a resumed start still finishes when the train remains running', (t) => {
  const r = resume(t, false);
  assert.equal(r.state, 'running');
  assert.equal(r.launched, true);
  assert.match(r.text, /^STARTED #1942/);
});
