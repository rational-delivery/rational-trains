import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config, filesOf, tick } from '../../train/dispatch.mjs';
import { stateOf } from '../../train/status/state-line.mjs';
import { COMMENTED, issueSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const NO_REPO = { head: () => 'a'.repeat(40), files: () => [], resolve: () => null, version: () => null };
const at = (minute) => new Date(`2026-12-03T10:${String(minute).padStart(2, '0')}:00.000Z`);

/** A journal that refuses `fails` writes, then takes them. @param {{ fails: number }} o */
function world({ fails }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'unlaunched-1990-'));
  const c = config({ HOME: home, RT_QUALITY_OFF: '0', DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_GATE: 'GATE', DISPATCH_CLAUDE: '/fixture/claude', DISPATCH_START_CHECK_MS: '0' });
  const w = { c, f: filesOf(c), state: 'ready', refused: 0, launches: 0, notices: /** @type {string[]} */ ([]), sessions: new Set() };
  const result = (status, stdout = '', stderr = '') => ({ status, stdout, stderr, error: null });
  const move = (/** @type {string} */ to) => {
    w.state = to;
    if (w.refused >= fails) return result(0, '== #1942: ready -> running (the State line; the board; the journal written)\n');
    w.refused++;
    return result(1, '== #1942: the State line moved (the board); the journal did not record running (busy): run it again\n');
  };
  const light = () => (w.state === 'ready' ? result(0, '#1942 🟢 green: may start\n') : result(4, '#1942 🔴 red: 1. #1942 is running\n'));
  const launch = (/** @type {string[]} */ args) => (w.launches++, w.sessions.add(args[args.indexOf('-s') + 1]), result(0));
  /** @type {Record<string, (args: string[]) => ReturnType<typeof result> | undefined>} */
  const answers = {
    SIGNAL: (args) => ({ '--set-state': () => move(args[2]), '--weekly-window': () => result(0, 'default\n') })[args[0]]?.() ?? light(),
    GH: (args) => ({ view: result(0, issueSaid(`**Short name:** Journal\n**State:** ${w.state}\n`)), comment: result(0, COMMENTED) })[args[1]],
    GATE: () => result(0, 'GATE: GO\n'),
    TMUX: (args) => ({ 'has-session': () => result(w.sessions.has(args[4].replace(/^=/, '')) ? 0 : 1), 'list-sessions': () => result(1, '', 'no server running'), 'new-session': () => launch(args) })[args[2]]?.(),
  };
  w.run = (/** @type {string} */ cmd, /** @type {string[]} */ args) => answers[cmd]?.(args) ?? assert.fail(`unexpected call: ${cmd} ${args.join(' ')}`);
  w.tick = (/** @type {Date} */ now) => tick({ c, run: w.run, now, sleep: () => {}, repo: () => NO_REPO, notify: (/** @type {string} */ text) => (w.notices.push(text), true) });
  w.lock = () => (fs.existsSync(w.f.lock) ? JSON.parse(fs.readFileSync(w.f.lock, 'utf8')) : null);
  w.done = () => fs.rmSync(home, { recursive: true, force: true });
  return w;
}

// protects: [1990-e08963] a journal down for several ticks: the unlaunched start is said once, never as a stale lock, and launches once the row is written
test('[1990-e08963] a start whose row fails for two ticks keeps its lock unlaunched, reports once, and launches on the third', () => {
  const w = world({ fails: 2 });
  try {
    assert.match(w.tick(at(0)), /not started: #1942's State line says running, but the journal has no running row from this start .*; reported$/);
    assert.equal(w.lock()?.launched, false);
    const second = w.tick(at(2));
    assert.match(second, /\| not started: #1942's State line says running, but the journal has no running row/);
    assert.match(second, /lock #1942 kept: #1942's start is not finished/);
    assert.doesNotMatch(second, /STALE/);
    assert.deepEqual(w.notices.map((n) => n.slice(0, 63)), ["Train dispatcher: The dispatcher's start of #1942 is not finish"], 'one report, no stale lock, nothing started');
    const third = w.tick(at(4));
    assert.match(third, /STARTED #1942 on 🟢: .*the start of 2026-12-03T10:02:00\.000Z finished once its running row was written/);
    assert.equal(w.launches, 1);
    assert.equal(w.lock()?.launched, undefined, 'the live conductor holds an ordinary lock');
  } finally {
    w.done();
  }
});

// protects: [1990-e08963] an unlaunched start given up by moving the train back is released, and the train starts as any ready train
test('[1990-e08963] an unlaunched start whose train is moved back to ready is released and started afresh', () => {
  const w = world({ fails: 1 });
  try {
    w.tick(at(0));
    w.state = 'ready';
    assert.match(w.tick(at(2)), /lock #1942 released \(#1942 is ready\)/);
    assert.equal(w.lock(), null);
    assert.equal(w.launches, 0);
    assert.match(w.tick(at(4)), /STARTED #1942 on 🟢/);
    assert.equal(w.launches, 1);
  } finally {
    w.done();
  }
});

// protects: [1990-c77dfb] a sight only the station's file holds takes the last whole read's time, and one with no time never moves the state
test('[1990-c77dfb] the State line with no said_at takes the read stamp, and with none the journal is shown', () => {
  const t = { state: 'ready', state_at: '2026-12-02T19:12:46.000Z' };
  const fresh = stateOf(t, { value: 'running', said_at: null }, '2026-12-02T19:26:00.000Z');
  assert.deepEqual([fresh.state, fresh.state_check?.shown, fresh.state_check?.line.seen_at], ['running', 'line', '2026-12-02T19:26:00.000Z']);
  const unknown = stateOf(t, { value: 'running', said_at: null }, null);
  assert.deepEqual([unknown.state, unknown.state_check?.shown], ['ready', 'journal']);
  assert.match(String(unknown.state_check?.why), /a time the station did not keep/);
  assert.deepEqual(stateOf(t, { value: 'none', said_at: '2026-12-02T19:26:00.000Z' }, null), { state: 'ready', state_check: null }, 'no line is no disagreement');
});
