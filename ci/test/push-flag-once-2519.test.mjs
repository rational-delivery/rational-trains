// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { receipt, reportsNotTo, spoolLine } from '../../train/conductor-push.mjs';
import { reportOnce } from '../../train/dispatch.mjs';
import { KIND, pushUnanswered } from '../../train/lane-watch.mjs';
import { sendPush } from '../../train/notify-decisions.mjs';
import { commandPush, notificationRow, notify, notifyCmd, PENDING_PUSH } from '../../train/notify.mjs';
import { entryOf, handOff, SPOOL } from '../../train/push-handoff.mjs';
import { writeUi } from '../../train/watch/ui-settings.mjs';

process.env.RT_QUALITY_OFF = '1';

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2519-'));
after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const STATE = path.join(DIR, 'state');
const HOME = path.join(DIR, 'home');
fs.mkdirSync(STATE, { recursive: true });
writeUi({ notifications: 'all' }, HOME);
const LOCK = path.join(STATE, 'dispatch-lock.json');
const { WATCHDOG_NOTIFY_CMD: _never, ...BASE } = process.env;
const ENV = { ...BASE, HOME, DISPATCH_STATE_DIR: STATE, RT_DEPLOYMENT: 'shop' };

// No push ever leaves: the shell is refused, tmux says the conductor's session is up.
const spawn = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
  if (cmd === 'sh') throw new Error('a real push was tried');
  return { status: args.includes('has-session') ? 0 : 1, stdout: '', stderr: '' };
};
const conductor = (train = 4100) => fs.writeFileSync(LOCK, JSON.stringify({ train, session: `train-${train}`, socket: 'rt-trains', startedAt: '2026-12-13T09:00:00.000Z', remote: { host: 'claude', state: 'on' } }));
const spooled = () => fs.readdirSync(path.join(STATE, SPOOL)).filter((n) => /^[0-9a-f]{16}\.json$/.test(n));
const fresh = () => fs.rmSync(path.join(STATE, SPOOL), { recursive: true, force: true });
const ok = async () => ({ ok: true, name: 'x', existed: false, where: 'x' });

// protects: [2519-flag] a lane-watch flag handed off anew at every heartbeat because its words carry its changing age
test('[2519-flag] the same lane-watch flag over several heartbeats makes one hand-off and one push, settled by its receipt', async () => {
  fresh();
  conductor();
  const watchDir = fs.mkdtempSync(path.join(DIR, 'watch-'));
  const ids = [];
  const push = (/** @type {string} */ text, /** @type {number} */ train, /** @type {number | null} */ car) =>
    notify({ source: 'lane-watch', kind: 'stall', severity: 'action', train, car, text }, { push: commandPush(text, { env: ENV, spawn, urgent: true, noTopic: true }), journal: () => {}, level: 'all', pending: (id) => ids.push(id) });
  const flag = (/** @type {number} */ minutes) => ({ kind: KIND.self, pid: 77, lane: 'lane 1', car: 4101, minutes, why: 'x', route: 'stop it' });
  const puts = [];
  const put = async (/** @type {any} */ f) => (puts.push(f), ok());
  const other = { ...flag(30), pid: 78 };
  for (const minutes of [12, 17, 0, 22]) {
    const flags = minutes ? [flag(minutes)] : [other];
    assert.deepEqual(pushUnanswered(4100, flags, minutes ? [flag(minutes - 5)] : [other], { dir: watchDir, push }), [], 'pending: not pushed yet; a beat that misses it keeps its words');
    await spoolLine({ env: ENV, put, spawn, dir: STATE });
  }
  assert.deepEqual([spooled().length, new Set(ids).size, puts.length], [2, 2, 2], 'one hand-off and one request put per flag');
  await receipt({ id: ids[0], delivered: true, env: ENV, put: ok, dir: STATE });
  assert.deepEqual(pushUnanswered(4100, [flag(27)], [flag(22)], { dir: watchDir, push }), [`${KIND.self}:77:4101`], 'its receipt settles it');
  assert.deepEqual(pushUnanswered(4100, [flag(32)], [flag(27)], { dir: watchDir, push }), [], 'pushed once');
  assert.deepEqual([spooled().length, new Set(ids).size], [2, 2]);
});

// protects: [2519-pruned] a consumed request id issued again once its entry is pruned after seven days
test('[2519-pruned] a request id once consumed is never issued again after its entry is pruned', async () => {
  fresh();
  conductor();
  const row = notificationRow({ source: 'dispatch', kind: 'start', text: '#4100 started' }, { repo: {} });
  const first = handOff(row, { env: ENV, spawn, dir: STATE });
  assert.equal(first.pending?.endsWith('-1'), true);
  await receipt({ id: String(first.pending), delivered: true, env: ENV, put: ok, dir: STATE });
  assert.deepEqual(handOff(row, { env: ENV, spawn, dir: STATE }), { pushed: true });
  await spoolLine({ env: ENV, put: ok, spawn, dir: STATE, now: new Date(Date.now() + 8 * 86_400_000) });
  assert.equal(entryOf(STATE, String(first.pending)), null, 'pruned: its receipt answers nothing');
  const again = handOff(row, { env: ENV, spawn, dir: STATE });
  assert.equal(again.pending, String(first.pending).replace(/-1$/, '-2'), 'the next attempt, never the consumed id');
  await spoolLine({ env: ENV, put: ok, spawn, dir: STATE, now: new Date(Date.now() + 8 * 86_400_000) });
  assert.equal(entryOf(STATE, String(again.pending))?.state, 'put', 'a pending entry is never pruned');
});

// protects: [2519-senders] one notice handed to the conductor once per sending process, so the owner gets duplicates
test('[2519-senders] one notice sent by the dispatcher, the heartbeat and the reader makes one hand-off', () => {
  fresh();
  conductor();
  const argv1 = process.argv[1];
  try {
    const said = ['dispatch.mjs', 'heartbeat.mjs', 'snapshot.mjs'].map((script) => {
      process.argv[1] = path.join(DIR, script);
      return sendPush('🔔 #4100 waits for you (1 new):\n- a key', { env: ENV, spawn });
    });
    assert.deepEqual(said, [PENDING_PUSH, PENDING_PUSH, PENDING_PUSH]);
  } finally {
    process.argv[1] = argv1;
  }
  assert.equal(spooled().length, 1);
});

// protects: [2519-held] a held start's report handed to the held train's own conductor, which cannot push it, so it stays pending
test("[2519-held] a held start's report is never handed to the held train's own conductor", () => {
  fresh();
  conductor(4100);
  const c = { stateDir: fs.mkdtempSync(path.join(DIR, 'dispatch-')), gh: 'GH', env: ENV };
  const run = () => ({ status: 1, stdout: '', stderr: 'HTTP 502' });
  const outcomes = [];
  const notifyFn = (/** @type {string} */ m, /** @type {any} */ about) => {
    const r = notifyCmd(m, { ...about, env: ENV, spawn, journal: () => {} });
    outcomes.push(r);
    return r;
  };
  const line = reportOnce(c, run, notifyFn, '4100:t:dialog', 4100, '**#4100 is held at a dialog at its start.**', { dry: false, now: new Date() });
  assert.deepEqual([outcomes, fs.existsSync(path.join(STATE, SPOOL)) ? spooled() : []], [[false], []], 'not handed, so not pending');
  assert.match(line, /^reported nowhere/);
  reportOnce(c, run, notifyFn, '4200:t:dialog', 4200, '**#4200 did not start.**', { dry: false, now: new Date() });
  assert.deepEqual([outcomes.at(-1), spooled().length], [PENDING_PUSH, 1], "another train's report still goes to the running conductor");
});

// protects: [2519-held] a resumed train's held-start report handed to its own conductor, through the resume paths' reporter
test("[2519-held] the resume paths' reports about a train skip its own conductor; its other notices do not", () => {
  fresh();
  conductor(4100);
  const notifyFn = reportsNotTo((/** @type {string} */ m, /** @type {any} */ about) => notifyCmd(m, { ...about, env: ENV, spawn, journal: () => {} }), 4100);
  assert.equal(notifyFn('Train dispatcher: #4100 is held at a dialog at its start.', { kind: 'report' }), false);
  assert.equal(fs.existsSync(path.join(STATE, SPOOL)) ? spooled().length : 0, 0, 'not handed to the held conductor');
  assert.equal(notifyFn('Train dispatcher: #4100 resumed after a host restart.', { kind: 'resume' }), PENDING_PUSH, 'a resume notice still goes to it');
  const dispatch = fs.readFileSync(new URL('../../train/dispatch.mjs', import.meta.url), 'utf8');
  assert.match(dispatch, /resumeLost\(c, run, \{[^}]*notify: reportsNotTo\(notify, t\)/);
  assert.match(dispatch, /resumeTrain\(c, Number\(train\), HAND, \{ notify: reportsNotTo\(/);
});
