// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config } from '../../lib/config.mjs';
import { folderTransport, inbox } from '../../lib/inbox.mjs';
import { pushRequestFile, validate } from '../../lib/result-file.mjs';
import { ingestInbox } from '../../quality/ingest-inbox.mjs';
import { query } from '../../quality/journal.mjs';
import { arrivalStep } from '../../train/arrival.mjs';
import { pushesStep, receipt, rememberPush, send, spoolLine } from '../../train/conductor-push.mjs';
import { decide, undeliveredOf } from '../../train/notify-decisions.mjs';
import { channelOf, entryOf, NO_CONDUCTOR, requestKey, SPOOL } from '../../train/push-handoff.mjs';
import { doorbell, ownerBellFile, takeRings } from '../../train/doorbell.mjs';
import { billingPushes } from '../../train/heartbeat.mjs';
import { notifyCmd, PENDING_PUSH } from '../../train/notify.mjs';
import { settled } from '../../train/push-verdict.mjs';
import { handOff as watchdogHandOff, requestKey as watchdogKey } from '../../train/watchdog.mjs';
import { writeUi } from '../../train/watch/ui-settings.mjs';

process.env.RT_GCP_PROJECT = 'none';
delete process.env.RT_QUALITY_OFF;

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2378-'));
after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const STATE = path.join(DIR, 'state');
const HOME = path.join(DIR, 'home');
process.env.DISPATCH_STATE_DIR = STATE;
fs.mkdirSync(STATE, { recursive: true });
writeUi({ notifications: 'all' }, HOME);
const C = { stateDir: STATE, env: { DISPATCH_STATE_DIR: STATE } };
const LOCK = path.join(STATE, 'dispatch-lock.json');
const { WATCHDOG_NOTIFY_CMD: _never, ...BASE } = process.env;
const ENV = { ...BASE, HOME, DISPATCH_STATE_DIR: STATE, RT_DEPLOYMENT: 'shop' };
const T = (table) => `\`{{project}}.{{dataset}}.${table}\``;

let up = true;
const calls = [];
// No push ever leaves: the shell is refused, tmux answers as the fixture says.
const spawn = (cmd, args) => {
  calls.push([cmd, ...args].join(' '));
  if (cmd === 'sh') throw new Error('a real push was tried');
  return { status: args.includes('has-session') && up ? 0 : 1, stdout: '', stderr: '' };
};
const conductor = (remote = { host: 'claude', state: 'on' }) => fs.writeFileSync(LOCK, JSON.stringify({ train: 4100, session: 'train-4100', socket: 'rt-trains', startedAt: '2026-12-13T09:00:00.000Z', remote }));
const say = (text, env = ENV, kind = 'report') => {
  const rows = [];
  const ids = [];
  const pushed = notifyCmd(text, { env, spawn, kind, journal: (batch) => rows.push(...batch), pending: (id) => ids.push(id) });
  return { pushed, rows, ids };
};
const fresh = () => fs.rmSync(path.join(STATE, SPOOL), { recursive: true, force: true });
let boxes = 0;
const folder = () => {
  const dir = path.join(DIR, `inbox-${(boxes += 1)}`);
  fs.mkdirSync(dir, { recursive: true });
  return { dir, box: inbox(folderTransport(dir), { warn: () => {} }), top: () => fs.readdirSync(dir).filter((n) => n.endsWith('.json')) };
};

// protects: [2378-cf6e6c] setup's saved No or an empty command reaching any channel, an absent command not handed to a capable running conductor, a push with no conductor not recorded as not pushed, or the level skipped before a hand-off
test('[2378-cf6e6c] an empty command keeps the saved No everywhere; an absent one hands off to a running conductor that can push, else is recorded not pushed', () => {
  const saved = path.join(HOME, '.config', 'rt-train', 'dispatch-shop.env');
  fs.mkdirSync(path.dirname(saved), { recursive: true });
  fs.writeFileSync(saved, 'WATCHDOG_NOTIFY_CMD=\n');
  conductor();
  const no = say('#4100 setup said no');
  assert.deepEqual([channelOf(ENV), no.pushed, no.rows.map((r) => r.pushed), fs.existsSync(path.join(STATE, SPOOL))], ['off', null, [null], false], "an upgraded installation's saved No: no channel, no hand-off");
  assert.equal(send('#4100 by hand', { env: ENV }).code, 2, "the conductor's own push keeps the No too");
  fs.rmSync(saved);
  assert.deepEqual([channelOf({ ...ENV, WATCHDOG_NOTIFY_CMD: '' }), say('#4100 empty in the environment', { ...ENV, WATCHDOG_NOTIFY_CMD: ' ' }).pushed], ['off', null]);

  const handed = say('#4100 handed');
  assert.equal(handed.pushed, PENDING_PUSH);
  assert.notEqual(handed.pushed, null, 'pending is no "no channel"');
  const [id] = handed.ids;
  assert.match(id, /^[0-9a-f]{16}-1$/);
  assert.deepEqual([entryOf(STATE, id).state, entryOf(STATE, id).conductor, handed.rows.at(-1).pushed], ['spooled', 4100, false]);
  assert.match(handed.rows.at(-1).push_error, /handed to the running conductor, pending its receipt/);
  assert.deepEqual([say('#4100 handed').pushed, say('#4100 handed').ids], [PENDING_PUSH, [id]], 'said again: the same hand-off, never a second');
  assert.deepEqual(calls.filter((c) => c.startsWith('sh')), []);

  up = false;
  const none = say('#4100 nobody runs');
  assert.deepEqual([none.pushed, none.rows.at(-1).pushed, none.rows.at(-1).push_error], [false, false, NO_CONDUCTOR]);
  up = true;
  conductor({ host: 'claude', state: 'missing' });
  assert.match(say('#4100 a key session').rows.at(-1).push_error, /^not pushed: #4100's conductor runs without Remote Control/);
  conductor({ host: 'elsewhere', state: 'on' });
  assert.match(say('#4100 another host').rows.at(-1).push_error, /^not pushed: #4100's conductor runs on a host whose push is not known/);

  conductor();
  writeUi({ notifications: 'important' }, HOME);
  const held = say('#4100 news', ENV, 'notice');
  writeUi({ notifications: 'all' }, HOME);
  assert.deepEqual([held.pushed, held.ids, held.rows[0].push_error], [null, [], 'held: notifications are important'], 'the level holds it before any hand-off');
});

// protects: [2378-7bc2f1] a hand-off that never reaches the conductor's doorbell, one rung twice, a delivery claimed without a receipt, a receipt not correlated with its notice, or a conductor's death left pending forever
test('[2378-7bc2f1] producer, inbox, station, doorbell and receipt: rung once, completed only by its receipt, failed when the conductor dies', async () => {
  fresh();
  conductor();
  const f = folder();
  const text = '#4100 started on green';
  const first = say(text, ENV, 'start');
  const [id] = first.ids;
  assert.equal(await spoolLine({ env: ENV, put: f.box.put, spawn, dir: STATE }), `pushes handed off: ${id} put for #4100's conductor`);
  const [name] = f.top();
  const file = JSON.parse(fs.readFileSync(path.join(f.dir, name), 'utf8'));
  assert.deepEqual([file.kind, file.subject, validate(file)], ['push-request', { request: id, conductor: 4100 }, []]);
  assert.equal(await spoolLine({ env: ENV, put: f.box.put, spawn, dir: STATE }), null, 'put once');

  let s = await ingestInbox({ box: f.box, max: 10, cfg: config() });
  assert.deepEqual([s.appended, s.pushes, s.rung], [1, 1, 0]);
  assert.equal((await f.box.put(file)).ok, true, 'the same request again');
  s = await ingestInbox({ box: f.box, max: 10, cfg: config() });
  assert.deepEqual([s.appended, s.again, s.pushes], [0, 1, 0], 'ingested twice, rung once');
  const printed = doorbell(C, 4100, { lock: LOCK, sleep: () => {}, waits: 1 });
  assert.match(printed, /^Your doorbell rang, #4100 \(#2378\)/);
  assert.ok(printed.includes(`- request ${id} (info), handed at `) && printed.includes(`  > ${text}`), printed);
  assert.match(printed, /conductor-push\.mjs'? --receipt <its request id> --delivered/);
  assert.deepEqual(takeRings(C, 4100, LOCK), [], 'taken once');
  assert.equal(fs.existsSync(ownerBellFile(C, 4100)), false);

  assert.equal(say(text, ENV, 'start').pushed, PENDING_PUSH, 'no receipt yet: still pending, never delivered');
  assert.equal((await receipt({ id, delivered: true, env: ENV, put: f.box.put, dir: STATE })).ok, true);
  assert.match((await receipt({ id, delivered: false, why: 'late', env: ENV, put: f.box.put, dir: STATE })).line, /already kept/, 'a second receipt changes nothing');
  s = await ingestInbox({ box: f.box, max: 10, cfg: config() });
  assert.deepEqual([s.appended, s.pushes], [1, 0], 'a receipt rings nothing');
  const rows = await query(`SELECT pushed, push_error FROM ${T('notifications')} WHERE notification_id = @id ORDER BY recorded_at`, { token: 'sqlite', params: { id: first.rows[0].notification_id } });
  assert.deepEqual(rows.map((r) => [[true, 1, '1', 'true'].includes(r.pushed), r.push_error === null]), [[false, false], [true, true]], "the request, then its receipt, on the notice's own id");
  assert.equal(say(text, ENV, 'start').pushed, true, 'the receipt completes the notice');

  const dying = say('#4100 lost on the way', ENV, 'start');
  await spoolLine({ env: ENV, put: f.box.put, spawn, dir: STATE });
  up = false;
  assert.match(await spoolLine({ env: ENV, put: f.box.put, spawn, dir: STATE }), new RegExp(`${dying.ids[0]} not delivered \\(#4100's conductor ended before its receipt\\)`));
  up = true;
  const told = say('#4100 lost on the way', ENV, 'start');
  assert.deepEqual([told.pushed, told.rows.at(-1).push_error], [false, "#4100's conductor ended before its receipt"]);
  assert.throws(() => pushRequestFile({ repo: config().repo, request: id, receipt: 'delivered', row: { ...first.rows[0], pushed: false }, producer: 'x' }), /a delivered's row says pushed true/);
});

// protects: [2378-7bc2f1] an arrival whose hand-off is counted delivered, or forgotten, before its receipt
test('[2378-7bc2f1] an arrival handed to the conductor is remembered until its receipt says delivered', async () => {
  fresh();
  conductor();
  const file = path.join(DIR, 'signal.json');
  const notify = (line) => notifyCmd(line, { env: ENV, spawn, kind: 'arrival', journal: () => {} });
  const train = { number: 4100, kind: 'standard', shortName: 'Hand-off', version: '0.5.99' };
  const warned = await arrivalStep([train], { post: true, file, notify, now: new Date('2026-12-13T10:00:00Z'), manualImpl: async () => false });
  assert.ok(warned.some((w) => /handed to the running conductor to push, pending its receipt/.test(w)), warned.join('\n'));
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).arrivals[4100].notifiedAt, null);
  const [entry] = fs.readdirSync(path.join(STATE, SPOOL)).filter((n) => n.endsWith('.json')).map((n) => JSON.parse(fs.readFileSync(path.join(STATE, SPOOL, n), 'utf8'))).filter((e) => e.row?.kind === 'arrival');
  await receipt({ id: entry.id, delivered: true, env: ENV, put: async () => ({ ok: true, name: 'x', existed: false, where: 'x' }), dir: STATE });
  await arrivalStep([], { post: true, file, notify, now: new Date('2026-12-13T10:20:00Z'), manualImpl: async () => false });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).arrivals[4100].notifiedAt, '2026-12-13T10:20:00.000Z');
});

// protects: [2378-7bc2f1] the installed watchdog importing the repository, or its hand-off keyed apart from the station's
test('[2378-7bc2f1] the watchdog hands off through the spool by itself, and the station gives it a conductor or records it not pushed', async () => {
  const n = { source: 'watchdog', kind: 'stall', train: 4100, text: 'Watchdog: silence' };
  assert.equal(watchdogKey(n), requestKey(n));
  assert.doesNotMatch(fs.readFileSync(new URL('../../train/watchdog.mjs', import.meta.url), 'utf8'), /from '\.\.?\//, 'the installed copy imports nothing from the repository');
  fresh();
  const puts = [];
  const put = async (file) => (puts.push(file), { ok: true, name: 'x', existed: false, where: 'x' });
  fs.rmSync(LOCK, { force: true });
  assert.equal(watchdogHandOff(n.text, 4100, STATE), false);
  assert.match(await spoolLine({ env: ENV, put, spawn, dir: STATE }), /not delivered \(not pushed: no push command, and no running conductor to hand it to\)/);
  assert.deepEqual([puts.at(-1).subject.receipt, puts.at(-1).rows.notifications[0].source], ['failed', 'watchdog']);
  assert.equal(watchdogHandOff(n.text, 4100, STATE), false, 'its failed receipt read, and taken away');
  assert.equal(watchdogHandOff(n.text, 4100, STATE), false, 'handed again by the next notice');
  conductor();
  assert.match(await spoolLine({ env: ENV, put, spawn, dir: STATE }), /put for #4100's conductor/);
  await receipt({ id: puts.at(-1).subject.request, delivered: true, env: ENV, put, dir: STATE });
  assert.equal(watchdogHandOff(n.text, 4100, STATE), true);
});

// protects: [2378-d36a9e] a receipt the dispatcher already said answering a later notice of the same words, which is then never pushed
test('[2378-d36a9e] a receipt is told once: said by the dispatcher, a later notice of the same words is handed again', async () => {
  fresh();
  conductor();
  const stateFile = path.join(DIR, 'dispatch-state.json');
  const first = say('#4100 the same words', ENV, 'refused');
  rememberPush(stateFile, first.ids[0], { what: 'refusal retry push', train: 4100 });
  await receipt({ id: first.ids[0], delivered: true, env: ENV, put: async () => ({ ok: true, name: 'x', existed: false, where: 'x' }), dir: STATE });
  assert.match(pushesStep({ stateFile, dir: STATE }).join(), /#4100's refusal retry push: pushed by #4100's conductor/);
  const again = say('#4100 the same words', ENV, 'refused');
  assert.deepEqual([again.pushed, again.ids], [PENDING_PUSH, [first.ids[0].replace(/-1$/, '-2')]], 'a new attempt, never the old receipt');
});

// protects: [2378-7bc2f1] the station's waits counting a hand-off as sent, so a failed receipt is never retried, or showing it as a push not delivered
test('[2378-7bc2f1] a wait handed to the conductor is retried until its receipt, and shown as no failure meanwhile', () => {
  const dir = fs.mkdtempSync(path.join(DIR, 'waits-'));
  const snap = (waiting) => ({ status: { sources: { journal: { ok: true, read_at: new Date().toISOString() }, inbox: { ok: true } }, waiting } });
  const blocked = { kind: 'blocked', train: 4100, car: 4101, what: 'a key is missing', since: null };
  let answer = PENDING_PUSH;
  const sends = [];
  const send = (m) => (sends.push(m), answer);
  assert.deepEqual(decide(snap([blocked]), { dir, send }).sent, []);
  assert.deepEqual(undeliveredOf(dir), [], 'pending is no push not delivered');
  answer = true;
  decide(snap([blocked]), { dir, send });
  decide(snap([blocked]), { dir, send });
  assert.equal(sends.length, 2, 'sent again until its receipt, then told');
});

// protects: [2378-7bc2f1] a watchdog hand-off keyed by words that change every run, or a later attempt of an episode reusing a request id already read
test('[2378-7bc2f1] the watchdog keys a hand-off by its episode, and hands it again as the next attempt', async () => {
  fresh();
  conductor();
  const puts = [];
  const put = async (file) => (puts.push(file), { ok: true, name: 'x', existed: false, where: 'x' });
  assert.equal(watchdogHandOff('silent for 30 min', 4100, STATE, 'heartbeat T1'), false);
  assert.equal(watchdogHandOff('silent for 40 min', 4100, STATE, 'heartbeat T1'), false, 'the same episode: no second hand-off');
  await spoolLine({ env: ENV, put, spawn, dir: STATE });
  assert.deepEqual(puts.map((f) => f.subject.request.split('-')[1]), ['1']);
  await receipt({ id: puts[0].subject.request, delivered: false, why: 'no phone', env: ENV, put, dir: STATE });
  assert.equal(watchdogHandOff('silent for 50 min', 4100, STATE, 'heartbeat T1'), false);
  assert.equal(watchdogHandOff('silent for 60 min', 4100, STATE, 'heartbeat T1'), false);
  await spoolLine({ env: ENV, put, spawn, dir: STATE });
  assert.equal(puts.at(-1).subject.request, puts[0].subject.request.replace(/-1$/, '-2'), 'its next attempt, a request id never read');
});

// protects: [2378-7bc2f1] a reader that tests `!== false` counting a hand-off as said, so a failed receipt is never pushed again
test('[2378-7bc2f1] the billing push handed to the conductor is not said until its receipt', () => {
  const dir = fs.mkdtempSync(path.join(DIR, 'billing-'));
  const failing = [{ key: 'sonnet', why: 'balance', cars: 3, from: 4101 }];
  assert.deepEqual(billingPushes(4100, failing, { dir, notify: () => PENDING_PUSH }), [], 'handed: tried again next beat');
  assert.deepEqual(billingPushes(4100, failing, { dir, notify: () => true }), ['sonnet']);
  assert.deepEqual([settled(PENDING_PUSH), settled(false), settled(null), settled(true)], [false, false, true, true]);
});
