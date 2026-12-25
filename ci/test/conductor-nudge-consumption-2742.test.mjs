import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { heartbeatFile } from '../../train/beat-file.mjs';
import { nudgeStalled } from '../../train/conductor-nudge.mjs';
import { config, filesOf } from '../../train/dispatch-kick.mjs';

const START = '2026-12-20T23:00:00.000Z';
const BEAT = '2026-12-21T00:20:00.000Z';
const WAIT = '2026-12-21T00:25:00.000Z';
const GO = '2026-12-21T01:22:00.000Z';
const LATER = '2026-12-21T02:23:00.000Z';
const result = (status = 0, stdout = '') => ({ status, stdout, stderr: '', error: null });

// protects: [2742-b2f98d] [2742-d19d33] stale stop evidence sending Enter after the conductor already reacted (integration)
function conductor(t, { literal = false, remembered = true } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-consumption-2742-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const c = config({ HOME: home, DISPATCH_CHECKOUT: home, DISPATCH_SOURCE: home, DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GATE: 'GATE', DISPATCH_TMUX: 'TMUX', DISPATCH_PS: 'PS' });
  const files = filesOf(c);
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value));
  };
  write(files.lock, { train: 708, startedAt: START, account: 'work' });
  write(files.state, remembered ? { windowWait: { train: 708, at: WAIT, window: '5-hour' } } : {});
  const w = {
    c, files, keys: [], comments: [], activity: Date.parse('2026-12-21T00:42:00.000Z') / 1000,
    pane: literal ? 'You have hit your session limit\n' : 'The window is exhausted. I will continue after reset.\n',
    gate: () => result(0, 'GATE: GO\n'),
  };
  w.beat = (at) => write(heartbeatFile(708, c.beatDir), { train: 708, at });
  w.beat(BEAT);
  w.run = (cmd, args) => {
    if (cmd === 'SIGNAL') return result(0, 'default\n');
    if (cmd === 'GATE') return w.gate();
    if (cmd === 'PS') return result(0, '4242 1 02:30:00 /fixture/claude\n');
    assert.equal(cmd, 'TMUX', 'all commands stay in the fixture');
    switch (args[2]) {
      case 'list-windows': return result(0, `${w.activity} 0\n`);
      case 'capture-pane': return result(0, w.pane);
      case 'list-panes': return result(0, '4242\n');
      case 'send-keys': w.keys.push(args.slice(5)); return result();
      default: assert.fail(`unexpected tmux operation ${args[2]}`);
    }
  };
  w.tick = (at) => nudgeStalled(c, w.run, 708, { dry: false, now: new Date(at), say: (body) => w.comments.push(body) });
  return w;
}

test('[2742-b2f98d] a heartbeat during the gate query precedes the remembered WAIT, while a later heartbeat wins', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(WAIT) });
  const w = conductor(t, { remembered: false });
  w.gate = () => {
    t.mock.timers.tick(2_000);
    w.beat(new Date().toISOString());
    t.mock.timers.tick(3_000);
    return result(2, 'GATE: WAIT (<10% of the 5-hour window left, account work)\n');
  };
  w.tick(WAIT);
  assert.deepEqual(w.keys, []);
  w.gate = () => result(0, 'GATE: GO\n');
  t.mock.timers.setTime(Date.parse(GO));
  const line = w.tick(GO);
  assert.equal(w.keys.filter((keys) => keys[0] === 'Enter').length, 1, line);
  const saved = JSON.parse(fs.readFileSync(w.files.state, 'utf8')).windowWait;
  assert.equal(saved.at, '2026-12-21T00:25:05.000Z', 'stamp the answer, not the tick start');
  w.beat('2026-12-21T00:25:06.000Z');
  t.mock.timers.setTime(Date.parse(LATER));
  w.tick(LATER);
  assert.equal(w.keys.filter((keys) => keys[0] === 'Enter').length, 1, 'a heartbeat after WAIT revokes it');
});

for (const literal of [false, true]) {
  test(`[2742-d19d33] ${literal ? 'old literal limit text' : 'remembered WAIT'} is consumed after work without a heartbeat`, (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse(GO) });
    const w = conductor(t, { literal, remembered: !literal });
    assert.match(w.tick(GO), /NUDGED/);
    assert.equal(w.keys.filter((keys) => keys[0] === 'Enter').length, 1);
    w.activity = Date.parse('2026-12-21T01:25:00.000Z') / 1000;
    w.pane += 'I inspected the changes and finished the implementation.\nWhich design should I use for the remaining decision?\n';
    t.mock.timers.setTime(Date.parse(LATER));
    w.tick(LATER);
    assert.equal(w.keys.filter((keys) => keys[0] === 'Enter').length, 1, 'work after the nudge consumed the old stop; the question waits for the owner');
    assert.equal(w.comments.length, 1);
  });

  test(`[2742-d19d33] ${literal ? 'literal limit' : 'WAIT'} repeats hourly when the conductor never reacts`, (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse(GO) });
    const w = conductor(t, { literal, remembered: !literal });
    assert.match(w.tick(GO), /NUDGED/);
    t.mock.timers.setTime(Date.parse(LATER));
    assert.match(w.tick(LATER), /NUDGED/);
    assert.equal(w.keys.filter((keys) => keys[0] === 'Enter').length, 2);
  });
}
