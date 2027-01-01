import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config, filesOf, tick } from '../../train/dispatch.mjs';
import { heartbeatFile } from '../../train/beat-file.mjs';
import { standingAt, startupState } from '../../train/conductor-pane.mjs';
import { COMMENTED, issueSaid } from './fixtures/issue-gh.mjs';

const START = '2026-12-20T23:00:00.000Z';
const BEAT = '2026-12-21T00:20:00.000Z';
const WAIT = '2026-12-21T00:25:00.000Z';
const GO = '2026-12-21T01:22:00.000Z';
const OWN_WORDS = 'Лимит исчерпан. Продолжу после сброса окна в 01:10 UTC.\n';
const UNFAMILIAR = ' Claude in Chrome extension detected\n Claude can now use the browser you have open.\n Press any key to continue\n';
const QUESTION = 'Do you want to continue with this account?\n(y/n)\n';
const MENU = 'Choose an account\n ❯ 1. Work\n   2. Personal\n';
const result = (status = 0, stdout = '', stderr = '') => ({ status, stdout, stderr, error: null });
const windowWait = (window = '5-hour') => result(2, `load 0.1 0.2 0.3 / 8 cores\nGATE: WAIT (<10% of the ${window} window left, account work)\n`);
const memory = (over = {}) => ({ train: 708, at: WAIT, window: '5-hour', ...over });

// protects: [2712-9e17b2] a reset leaving a silent conductor asleep, and a remembered WAIT typing over a person or a new launch (integration)
function machine(t, saved = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(GO) });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-nudge-2712-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const checkout = path.join(home, 'primary');
  fs.mkdirSync(checkout);
  const env = {
    HOME: home, DISPATCH_CHECKOUT: checkout, DISPATCH_SOURCE: checkout,
    DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX',
    DISPATCH_GATE: 'GATE', DISPATCH_PS: 'PS', DISPATCH_CLAUDE: '/fixture/claude',
  };
  const c = config(env);
  const f = filesOf(c);
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value));
  };
  const w = {
    c, f, now: new Date(GO), pane: OWN_WORDS, attached: false, silent: 40 * 60,
    gate: result(0, 'GATE: GO\n'), loop: '', calls: [], comments: [], unexpected: [],
    lock: { train: 708, session: 'train-708', socket: 'rt-trains', startedAt: START, account: 'work' },
  };
  w.saveLock = () => write(f.lock, w.lock);
  w.beat = (at) => write(heartbeatFile(708, c.beatDir), { train: 708, at });
  w.state = () => fs.existsSync(f.state) ? JSON.parse(fs.readFileSync(f.state, 'utf8')) : {};
  w.remember = (windowWait) => write(f.state, { ...w.state(), windowWait });
  w.keys = () => w.calls.filter(({ cmd, args }) => cmd === 'TMUX' && args[2] === 'send-keys').map(({ args }) => args.slice(5));
  const run = (cmd, args, opts = {}) => {
    w.calls.push({ cmd, args: [...args], env: opts.env });
    if (cmd === 'SIGNAL') return args[0] === '--weekly-window' ? result(0, 'default\n') : result(4, '#698 🔴 red: 1. #708 (Cart 0.5.3) is running\n');
    if (cmd === 'GH' && args[1] === 'view') return result(0, issueSaid('**Short name:** T\n**State:** running\n'));
    if (cmd === 'GH' && args[1] === 'comment') {
      w.comments.push(opts.input);
      return result(0, COMMENTED);
    }
    if (cmd === 'GATE') return w.gate;
    if (cmd === 'PS') return result(0, `4242 1 02:30:00 /fixture/claude\n${w.loop}`);
    if (cmd === 'TMUX') {
      switch (args[2]) {
        case 'has-session': return result();
        case 'list-sessions': return result(0, 'train-708\n');
        case 'list-windows': return result(0, `${w.now.getTime() / 1000 - w.silent} ${Number(w.attached)}\n`);
        case 'list-panes': return result(0, '4242\n');
        case 'capture-pane': return result(0, w.pane);
        case 'send-keys': return result();
      }
    }
    w.unexpected.push([cmd, ...args]);
    return result(1, '', 'unexpected fixture command');
  };
  w.tick = (at = GO) => {
    t.mock.timers.setTime(Date.parse(at));
    w.now = new Date(at);
    const line = tick({ c: config(env), run, now: w.now, notify: () => true, sleep: () => {}, journal: () => {}, stateOf: () => 'running' });
    assert.deepEqual(w.unexpected, [], 'all commands stay inside the fixture');
    assert.doesNotMatch(line, /no nudge:|no prompt check:|no loop check:/, line);
    return line;
  };
  w.saveLock();
  w.beat(BEAT);
  write(f.state, saved);
  return w;
}

function assertNudge(w, line) {
  assert.deepEqual(w.keys(), [['-l', 'продолжай #708: окно сбросилось'], ['Enter']], line);
  assert.match(line, /NUDGED #708's conductor/);
  assert.equal(w.comments.filter((body) => body.startsWith('🔔')).length, 1);
}

for (const window of ['5-hour', 'weekly']) {
  test(`[2712-9e17b2] a ${window} WAIT is persisted while the last heartbeat is still fresh`, (t) => {
    const w = machine(t);
    w.gate = windowWait(window);
    w.silent = 60;
    w.tick(WAIT);
    assert.equal(w.keys().length, 0);
    const kept = w.state().windowWait;
    assert.equal(kept?.train, 708, 'a usage WAIT must survive this tick in dispatch-state.json');
    assert.equal(kept?.at, WAIT);
    assert.equal(kept?.window, window);
    const gates = w.calls.filter(({ cmd }) => cmd === 'GATE');
    assert.ok(gates.length > 0, 'a running conductor is checked even before it is stalled');
    assert.ok(gates.every(({ args, env }) => args.includes('--account') && args.includes('work') && env.GATE_SOURCE === 'dispatcher'));
  });
}

test('[2712-9e17b2] the night of #2298: WAIT then GO wakes the conductor once at the first qualifying tick', (t) => {
  const w = machine(t);
  w.gate = windowWait();
  w.tick(WAIT);
  w.tick('2026-12-21T01:02:00.000Z');
  assert.deepEqual(w.keys(), [], 'nothing is typed before the reset');
  w.gate = result(0, 'GATE: GO\n');
  assertNudge(w, w.tick());
  const kept = w.state().windowWait;
  assert.equal(kept.train, 708);
  assert.equal(kept.window, '5-hour');
  w.tick('2026-12-21T01:42:00.000Z');
  w.tick('2026-12-21T02:02:00.000Z');
  assert.equal(w.keys().length, 2, 'the later GO ticks send no second nudge within an hour');
  assert.equal(w.comments.filter((body) => body.startsWith('🔔')).length, 1);
});

for (const [name, change] of [
  ['a question', (w) => { w.pane = QUESTION; }],
  ['a menu', (w) => { w.pane = MENU; }],
  ['an attached person', (w) => { w.attached = true; }],
  ['a pane that is still writing', (w) => { w.silent = 60; }],
  ['a later heartbeat, even once it is stale', (w) => { w.beat('2026-12-21T00:40:00.000Z'); }],
  ['a heartbeat exactly at the WAIT', (w) => { w.beat(WAIT); }],
]) {
  test(`[2712-b30d4c] remembered WAIT does not bypass ${name}`, (t) => {
    const w = machine(t, { windowWait: memory() });
    change(w);
    w.tick();
    assert.deepEqual(w.keys(), []);
    assert.equal(w.comments.filter((body) => body.startsWith('🔔')).length, 0);
  });
}

for (const reason of ['memory below the reserve', 'load 8 7 above 6, three quarters of 8 cores', 'usage unreadable: HTTP 429, account work']) {
  test(`[2712-647d5b] ${reason} is not remembered as a usage-window stop`, (t) => {
    const w = machine(t);
    w.gate = result(2, `GATE: WAIT (${reason})\n`);
    w.tick();
    assert.equal(w.state().windowWait, undefined);
    w.gate = result(0, 'GATE: GO\n');
    w.tick('2026-12-21T01:42:00.000Z');
    assert.deepEqual(w.keys(), []);
  });
}

test('[2712-647d5b] another train\'s remembered window cannot authorize this conductor\'s nudge', (t) => {
  const w = machine(t, { windowWait: memory({ train: 707 }) });
  w.tick();
  assert.deepEqual(w.keys(), []);
});

test('[2712-647d5b] a non-window WAIT leaves existing window evidence intact for a later GO', (t) => {
  const kept = memory();
  const w = machine(t, { windowWait: kept });
  w.gate = result(2, 'GATE: WAIT (usage unreadable: HTTP 429, account work)\n');
  w.tick();
  assert.deepEqual(w.state().windowWait, kept);
  assert.deepEqual(w.keys(), []);
  w.gate = result(0, 'GATE: GO\n');
  assertNudge(w, w.tick('2026-12-21T01:42:00.000Z'));
});

test('[2712-bc3212] the log distinguishes a question from no sign of the usage limit', (t) => {
  const asking = machine(t, { windowWait: memory() });
  asking.pane = QUESTION;
  const question = asking.tick();
  t.mock.timers.reset();
  assert.match(question, /not nudged: its pane shows a question waiting for a person/);
  assert.doesNotMatch(question, /no sign of the usage limit|, or shows a question/);
  const plain = machine(t);
  const missing = plain.tick();
  assert.match(missing, /not nudged: no sign of the usage limit/);
  assert.doesNotMatch(missing, /question waiting for a person/);
  assert.deepEqual(asking.keys(), []);
  assert.deepEqual(plain.keys(), []);
});

test('[2712-84f5aa] the #2308 unfamiliar startup dialog vetoes WAIT-to-GO keys until the dialog leaves', (t) => {
  const dialog = startupState(UNFAMILIAR);
  const prompt = { train: 708, startedAt: START, startup: true, key: dialog.key, stand: dialog.stand, seenAt: BEAT, saidAt: BEAT, waits: true };
  assert.ok(standingAt(UNFAMILIAR, prompt), 'the fixture is a remembered unfamiliar startup dialog');
  const w = machine(t, { prompt, windowWait: memory() });
  w.pane = UNFAMILIAR;
  w.gate = windowWait();
  w.tick('2026-12-21T01:02:00.000Z');
  w.gate = result(0, 'GATE: GO\n');
  const held = w.tick();
  assert.deepEqual(w.keys(), [], held);
  assert.match(held, /not nudged: its pane shows a question waiting for a person/);
  w.pane = OWN_WORDS;
  assertNudge(w, w.tick('2026-12-21T01:42:00.000Z'));
});

for (const launch of ['startedAt', 'resumedAt']) {
  test(`[2712-3a551a] a WAIT newer than the old heartbeat but older than ${launch} cannot wake this launch`, (t) => {
    const w = machine(t, { windowWait: memory() });
    w.lock[launch] = '2026-12-21T00:40:00.000Z';
    w.saveLock();
    w.tick();
    assert.deepEqual(w.keys(), [], 'the old heartbeat must not make a pre-launch WAIT qualify');
    w.remember(memory({ at: w.lock[launch] }));
    w.tick('2026-12-21T01:42:00.000Z');
    assert.deepEqual(w.keys(), [], 'evidence must be strictly later than this launch');
    w.remember(memory({ at: '2026-12-21T00:50:00.000Z' }));
    assertNudge(w, w.tick('2026-12-21T02:02:00.000Z'));
  });
}

for (const mismatch of [{ train: 707 }, { startedAt: '2026-12-20T22:00:00.000Z' }]) {
  test(`[2712-84f5aa] a startup prompt from another lock ${JSON.stringify(mismatch)} cannot veto a nudge`, (t) => {
    const dialog = startupState(UNFAMILIAR);
    const prompt = { train: 708, startedAt: START, startup: true, key: dialog.key, stand: dialog.stand, seenAt: BEAT, saidAt: BEAT, waits: true, ...mismatch };
    const w = machine(t, { prompt, windowWait: memory() });
    w.pane = UNFAMILIAR;
    assertNudge(w, w.tick());
  });
}

const LIMIT = "⎿ You've hit your session limit · resets 1:10am\n❯\n";
const NUDGED = '❯ продолжай #708: окно сбросилось\n';
const NEXT = '2026-12-21T02:23:00.000Z';

// protects: [2742-d19d33] the conductor's own words on the limit read as a new stop, an answer as quick as the echo missed, or a pane redrawn taken for one (integration)
for (const [name, first, then, nudges] of [
  ['its reply names the session limit', LIMIT, `${LIMIT}${NUDGED}The session limit has reset, resuming.\nWhich design should I use?\n❯\n`, 1],
  ['the limit is named first in the reply to a WAIT', OWN_WORDS, `${OWN_WORDS}The session limit is back. Which design should I use?\n`, 1],
  ['the nudge stands in its input box, unread', LIMIT, LIMIT.replace('❯\n', NUDGED), 2],
  ['the pane is redrawn at another width', LIMIT, LIMIT.replace(' · ', '\n  · '), 2],
]) {
  test(`[2742-d19d33] after a nudge, ${name}: ${nudges === 1 ? 'nothing more is typed' : 'it is nudged again an hour later'}`, (t) => {
    const w = machine(t, { windowWait: memory() });
    w.pane = first;
    assertNudge(w, w.tick());
    w.pane = then;
    w.silent = (Date.parse(NEXT) - Date.parse(GO)) / 1000;
    const line = w.tick(NEXT);
    assert.equal(w.keys().filter(([key]) => key === 'Enter').length, nudges, line);
  });
}

// protects: [2742-d19d33] a conductor that answered one nudge never woken from its next stop (integration)
test('[2742-d19d33] after an answered nudge a later WAIT is a new stop', (t) => {
  const w = machine(t, { windowWait: memory() });
  assertNudge(w, w.tick());
  w.pane = 'I went on with the car.\n';
  w.gate = windowWait();
  w.tick('2026-12-21T06:00:00.000Z');
  w.gate = result(0, 'GATE: GO\n');
  assert.match(w.tick('2026-12-21T07:00:00.000Z'), /NUDGED .*the gate said WAIT for the 5-hour window at 2026-12-21 06:00/);
});

// protects: [2742-d19d33] a question about the loop that woke the conductor answered by the next nudge's Enter (integration)
test('[2742-d19d33] after an answered nudge the loop alive at it is no new stop, and one begun since is', (t) => {
  const loop = (age) => `4400 4242 ${age} bash -c until gh pr checks 9; do sleep 30; done\n`;
  const w = machine(t);
  w.loop = loop('00:50:00');
  assert.match(w.tick(), /NUDGED .*a wait loop in its shell \(pid 4400\)/);
  w.pane = 'That loop waits on the checks. Should I merge without them?\n';
  for (const age of ['01:51:00', '00:30:00']) {
    w.loop = loop(age);
    w.tick(NEXT);
    assert.equal(w.keys().length, 2, `aged ${age}: a clock that stepped makes the same loop look begun since`);
  }
  w.loop += loop('00:40:00').replace('4400', '4500');
  assert.match(w.tick('2026-12-21T02:43:00.000Z'), /NUDGED .*pid 4500/);
});

// protects: [2742-d19d33] a nudge an older release remembered, or one of an earlier launch, read as unanswered or as this launch's (integration)
test('[2742-d19d33] a nudge with no pane remembered cannot be told, and one before this launch consumes nothing', (t) => {
  const nudged = { train: 708, at: '2026-12-21T00:26:00.000Z' };
  const w = machine(t, { windowWait: memory(), nudged });
  w.pane = LIMIT;
  w.tick(NEXT);
  assert.deepEqual(w.keys(), []);
  w.lock.resumedAt = '2026-12-21T00:40:00.000Z';
  w.saveLock();
  assertNudge(w, w.tick('2026-12-21T02:43:00.000Z'));
});
