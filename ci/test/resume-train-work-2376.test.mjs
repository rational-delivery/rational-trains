import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config, conductorCommand, filesOf, HAND } from '../../train/dispatch.mjs';
import { recoveryOf, resumeHint, resumeTrain } from '../../train/conductor-start.mjs';
import { heartbeatFile } from '../../train/beat-file.mjs';
import { COMMENTED, issueSaid } from './fixtures/issue-gh.mjs';

const T = 708;
const SESSION = 'f7b50f12-b83c-4bd0-8d55-09d986d253cb';
const NOW = new Date('2026-12-16T12:00:00Z');
const GONE = '2026-12-16T11:40:00.000Z';

function world() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-work-2376-'));
  const checkout = path.join(home, 'checkout');
  fs.mkdirSync(checkout);
  const c = config({ HOME: home, DISPATCH_CHECKOUT: checkout, DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_GATE: 'GATE', DISPATCH_CLAUDE: '/home/x/.local/bin/claude', DISPATCH_START_CHECK_MS: '0' });
  const recovery = recoveryOf(c, null, conductorCommand(c, T, '🟢', c.roles, null, null, null, SESSION), 'boot-a');
  const lock = { train: T, session: `train-${T}`, socket: c.socket, light: '🟢', startedAt: '2026-12-16T11:00:00.000Z', recovery, gone: GONE };
  fs.mkdirSync(c.stateDir, { recursive: true });
  fs.writeFileSync(filesOf(c).lock, JSON.stringify(lock));
  const w = { home, c, lock, up: false, launches: [], comments: [] };
  const r = (status, stdout = '') => ({ status, stdout, stderr: '', error: null });
  w.run = (cmd, args, opts = {}) => {
    if (cmd === 'GH' && args[1] === 'view') return r(0, issueSaid(`**Short name:** T\n**State:** running\n`));
    if (cmd === 'GH' && args[1] === 'comment') return (w.comments.push(opts.input), r(0, COMMENTED));
    if (cmd === 'TMUX' && args[2] === 'has-session') return r(w.up ? 0 : 1);
    if (cmd === 'TMUX' && args[2] === 'new-session') return (w.launches.push(args), (w.up = true), r(0));
    if (cmd === 'TMUX') return r(1);
    throw new Error(`unexpected call: ${cmd} ${args.join(' ')}`);
  };
  w.beat = (at, bootId) => {
    fs.mkdirSync(c.beatDir, { recursive: true });
    fs.writeFileSync(heartbeatFile(T, c.beatDir), JSON.stringify({ train: T, at, line: 'at work', clock: { bootId } }));
  };
  w.resume = () => resumeTrain(c, T, HAND, { run: w.run, now: NOW, notify: () => true, sleep: () => {}, boot: 'boot-a', put: async () => ({ ok: true }) });
  w.done = () => fs.rmSync(home, { recursive: true, force: true });
  return w;
}

// protects: a second conductor started on a session a person already resumed outside tmux
test('#2376 --resume-train refuses, and the stale lock does not name it, while a heartbeat after the loss shows a conductor at work', async () => {
  const w = world();
  try {
    w.beat('2026-12-16T11:50:00.000Z', 'boot-a');
    const r = await w.resume();
    assert.equal(r.ok, false);
    assert.match(r.text, /^not resumed: its heartbeat of 2026-12-16T11:50:00\.000Z, written after its conductor was lost, says a conductor resumed outside tmux is at work/);
    assert.equal(w.launches.length, 0);
    assert.doesNotMatch(resumeHint(w.c, T, w.lock, 'boot-a'), /dispatch\.sh --resume-train/);
    w.beat('2026-12-16T11:30:00.000Z', 'boot-a');
    assert.match(resumeHint(w.c, T, w.lock, 'boot-a'), /dispatch\.sh --resume-train 708/, "the dead conductor's own last beat is no sign of work");
    const { gone, ...unmarked } = w.lock;
    assert.ok(gone);
    w.beat('2026-12-16T11:30:00.000Z', 'boot-b');
    assert.doesNotMatch(resumeHint(w.c, T, unmarked, 'boot-b'), /--resume-train 708/, 'a beat in a boot after its launch is a conductor at work');
  } finally {
    w.done();
  }
});

// protects: a lane still running after a crash started a second time on the same worktree
test('#2376 the prompt and the comment of a resume by hand say a lane may still run, and ask to look before starting it again', async () => {
  const w = world();
  try {
    const r = await w.resume();
    assert.equal(r.ok, true, r.text);
    const words = w.launches[0].at(-1);
    assert.match(words, /The host did not restart, so a lane or a command you started may still run/);
    assert.match(words, /lane-watch\.mjs --train 708/);
    assert.doesNotMatch(words, /Nothing you ran in the background survived/);
    assert.match(w.comments[0], /the host did not restart, so a lane or a command it started may still run/);
    assert.doesNotMatch(w.comments[0], /nothing in the background outlives/);
    assert.equal(JSON.parse(fs.readFileSync(filesOf(w.c).lock, 'utf8')).gone, undefined, 'the gone mark is lifted');
  } finally {
    w.done();
  }
});
