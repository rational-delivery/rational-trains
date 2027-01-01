import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { query } from '../../quality/journal.mjs';
import { journalFile } from '../../quality/sqlite-schema.mjs';
import { arrivalStep } from '../../train/arrival.mjs';
import { startByHand } from '../../train/conductor-start.mjs';
import { config, HAND } from '../../train/dispatch.mjs';
import { BUDGET_MS, pushStep, sendPush as gatePush, unreadablePush } from '../../train/gate-row.mjs';
import { billingPushes } from '../../train/heartbeat.mjs';
import { commandPush, journalWrite, notificationRow, notify, notifyCmd, PENDING } from '../../train/notify.mjs';
import { NO_CONDUCTOR } from '../../train/push-handoff.mjs';
import { decide, sendPush } from '../../train/notify-decisions.mjs';
import { MAKE_UP } from '../../train/plan-check.mjs';
import { EXIT, signal, summaryOf, trainOf } from '../../train/signal.mjs';
import { writeUi } from '../../train/watch/ui-settings.mjs';
import { COMMENTED, issueSaid } from './fixtures/issue-gh.mjs';

process.env.RT_GCP_PROJECT = 'none';
// The transport's tests push every severity; the level's own are notify-level-1651.test.mjs.
writeUi({ notifications: 'all' });

const REPO = { RT_REPO_OWNER: 'o', RT_REPO_NAME: 'r' };
const block = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** A journal and a push channel that write one log, in the order they ran. */
function stand({ ms = 0, down = false, status = 0, pushMs = 0 } = {}) {
  const s = { log: [], rows: [] };
  s.journal = (rows) => {
    block(ms);
    if (down) throw new Error('the journal is down');
    s.rows.push(...rows);
    s.log.push(`row ${rows[0].pushed}`);
  };
  s.spawn = (_cmd, _args, o) => (block(pushMs), s.log.push(`push ${o.input.split(' ')[0]}`), { status });
  s.env = { HOME: os.homedir(), WATCHDOG_NOTIFY_CMD: 'push' };
  s.notify = (m, o) => notifyCmd(m, { ...o, env: s.env, spawn: s.spawn, journal: s.journal });
  return s;
}

// protects: a push before its row, a Promise or a throw counted as a delivery, or a journal that fails stopping the push
test('#1272 notify(): the row first, the outcome second, and a boolean or null, never anything else', () => {
  const none = stand();
  assert.equal(notify({ kind: 'stall', text: '#901 is stalled' }, { push: null, journal: none.journal, repo: REPO }), null);
  assert.deepEqual(none.rows.map((r) => [r.pushed, r.push_error, r.train_issue, r.severity, r.link]), [[null, null, 901, 'warn', 'https://github.com/o/r/issues/901']]);

  const sent = stand();
  assert.equal(sent.notify('⏳ #902 waits for you', { kind: 'question' }), true);
  assert.deepEqual(sent.log, ['row false', 'push ⏳', 'row true']);
  assert.deepEqual(sent.rows.map((r) => [r.pushed, r.push_error, r.severity]), [[false, PENDING, 'action'], [true, null, 'action']]);
  assert.equal(sent.rows[0].notification_id, sent.rows[1].notification_id);
  assert.ok(sent.rows[1].recorded_at > sent.rows[0].recorded_at, 'the outcome is the newest row');

  const failed = stand({ status: 1 });
  assert.equal(failed.notify('#903 arrived'), false);
  assert.deepEqual(failed.rows.map((r) => [r.pushed, r.push_error, r.kind, r.severity]), [[false, PENDING, 'notice', 'info'], [false, 'exit 1', 'notice', 'info']]);

  for (const push of [async () => true, () => undefined, () => ({ then: () => {} })]) {
    const s = stand();
    assert.equal(notify({ text: '#904' }, { push, journal: s.journal }), false, String(push));
    assert.match(String(s.rows[1].push_error), /a promise is no delivery/);
  }
  const thrown = stand();
  assert.equal(notify({ text: '#905' }, { push: () => { throw new Error('curl: (6)\nmore'); }, journal: thrown.journal }), false);
  assert.equal(thrown.rows[1].push_error, 'curl: (6)');

  const down = stand({ down: true });
  assert.equal(down.notify('#906 started'), true, 'a journal that fails costs the push nothing');
  assert.deepEqual(down.log, ['push #906']);

  const slow = stand({ ms: 150 });
  const t0 = Date.now();
  assert.equal(slow.notify('#907 started'), true);
  assert.ok(Date.now() - t0 >= 300, 'both writes waited for');
  assert.deepEqual(slow.log, ['row false', 'push #907', 'row true']);

  const row = (text, o = {}) => notificationRow({ kind: 'waits', text, ...o }, { repo: {} });
  assert.equal(row(`#1 for "deploy --key sk-${'a'.repeat(32)}"`).text, '#1 for "deploy --key [redacted]"', 'a secret typed into a prompt is not kept');
  assert.equal(row('#1 a').notification_id, row('#1 a').notification_id, 'the same words: one notification');
  assert.notEqual(row('#1 a').notification_id, row('#1 b').notification_id);
  assert.deepEqual([row('no issue').train_issue, row('no issue').link, row('#7 x', { train: 8, car: 9 }).train_issue, row('#7 x', { car: 9 }).car_issue], [null, null, 8, 9]);
});

// protects: the table missing from a fresh SQLite journal, or a channel's outcome not written beside its notice
test('#1272 a fresh SQLite journal makes the table; no channel is one row pushed NULL, a channel a row true or false, no conductor false (#2378)', async () => {
  const was = process.env.RT_QUALITY_OFF;
  process.env.RT_QUALITY_OFF = '0';
  try {
    assert.equal(fs.existsSync(journalFile()), false, 'a fresh journal');
    const env = (cmd) => ({ PATH: process.env.PATH, HOME: os.homedir(), ...(cmd == null ? {} : { WATCHDOG_NOTIFY_CMD: cmd }) });
    assert.deepEqual([notifyCmd('#911 none', { env: env(''), kind: 'stall' }), notifyCmd('#912 sent', { env: env('cat > /dev/null') }), notifyCmd('#913 failed', { env: env('exit 1') }), notifyCmd('#914 no conductor', { env: env(null) })], [null, true, false, false]);
    const rows = await query('SELECT train_issue, pushed, push_error FROM `{{project}}.{{dataset}}.notifications` ORDER BY recorded_at', { token: 'sqlite' });
    const by = (n) => rows.filter((r) => Number(r.train_issue) === n).map((r) => [String(r.pushed), r.push_error]);
    assert.deepEqual([by(911), by(912), by(913), by(914)], [[['null', null]], [['false', PENDING], ['true', null]], [['false', PENDING], ['false', 'exit 1']], [['false', PENDING], ['false', NO_CONDUCTOR]]], '#2378: an empty command is no channel, an absent one with no conductor is not pushed');
    const t0 = Date.now();
    const hung = journalWrite([{}], { timeoutMs: 300, spawn: (_c, _a, o) => spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], o) });
    assert.deepEqual([hung, Date.now() - t0 < 5000], [false, true], 'a journal that does not answer is cut at its bound');
  } finally {
    process.env.RT_QUALITY_OFF = was;
  }
});

// protects: a channel that exits before reading its stdin recorded as EPIPE, not its exit (#1355)
test('#1355 a channel that exits 1 unread reads exit 1, EPIPE only with no exit status', () => {
  const env = { PATH: process.env.PATH, WATCHDOG_NOTIFY_CMD: 'exit 1' };
  const epipe = Object.assign(new Error('spawnSync sh EPIPE'), { code: 'EPIPE' });
  const fake = (r) => commandPush('x', { env, spawn: () => r })();
  assert.deepEqual([fake({ status: 1, signal: null, error: epipe }), fake({ status: null, signal: null, error: epipe })], [{ pushed: false, error: 'exit 1' }, { pushed: false, error: 'spawnSync sh EPIPE' }]);
  for (let i = 0; i < 5; i++) assert.deepEqual(commandPush('#1355 '.repeat(200_000), { env })(), { pushed: false, error: 'exit 1' });
});

/** notify.sh with curl stood in: each run's exit, the body it would send and its Priority and Tags headers, null where curl never ran. */
function notifySh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-1545-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'curl'), '#!/bin/sh\nprintf \'%s\\n\' "$@" > "$CURL_ARGS"\ncat > "$CURL_BODY"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'notify.env'), 'NTFY_TOPIC=stand_in_topic\n');
  writeUi({ notifications: 'all' }, dir);
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: dir, RT_NOTIFY_ENV: path.join(dir, 'notify.env'), CURL_ARGS: path.join(dir, 'args'), CURL_BODY: path.join(dir, 'body') };
  const sh = new URL('../../train/notify.sh', import.meta.url).pathname;
  return (/** @type {string} */ message, /** @type {string[]} */ args = [], more = {}) => {
    fs.rmSync(env.CURL_ARGS, { force: true });
    const r = spawnSync('bash', [sh, ...args], { input: message, env: { ...env, ...more }, encoding: 'utf8' });
    if (!fs.existsSync(env.CURL_ARGS)) return { status: r.status, body: null, headers: null };
    return { status: r.status, body: fs.readFileSync(env.CURL_BODY, 'utf8'), headers: fs.readFileSync(env.CURL_ARGS, 'utf8').split('\n').filter((a) => /^(Priority|Tags): /.test(a)) };
  };
}

const FOOT = '\n\nnotifications: the train panel';

// protects: #1545 a block that looks like every other push, or a plain push marked as an alarm; #1651 a push that does not say where its level is set
test('#1545 notify.sh: --urgent or RT_NOTIFY_URGENT=1 is urgent with rotating_light, ⛔ BLOCK or ⏳ DECIDE first; the rest default; every push ends with the train panel', () => {
  const send = notifySh();
  assert.deepEqual(send('🚅 #900 started on green'), { status: 0, body: `🚅 #900 started on green${FOOT}`, headers: ['Priority: default'] });
  assert.deepEqual(send('Train #900 holds: #901 blocked', ['--urgent']), { status: 0, body: `⛔ BLOCK: Train #900 holds: #901 blocked${FOOT}`, headers: ['Priority: urgent', 'Tags: rotating_light'] });
  assert.deepEqual(send('⏳ DECIDE #900 waits for you', [], { RT_NOTIFY_URGENT: '1' }), { status: 0, body: `⏳ DECIDE #900 waits for you${FOOT}`, headers: ['Priority: urgent', 'Tags: rotating_light'] });
  assert.equal(send(`#900 said once${FOOT}`).body, `#900 said once${FOOT}`, 'never twice');
  const seen = (/** @type {boolean | undefined} */ urgent) => {
    let got;
    commandPush('x', { env: { WATCHDOG_NOTIFY_CMD: 'push' }, repo: {}, urgent, spawn: /** @type {any} */ ((_c, _a, o) => ((got = o.env.RT_NOTIFY_URGENT), { status: 0 })) })?.();
    return got;
  };
  assert.deepEqual([seen(true), seen(undefined)], ['1', undefined]);
});

// protects: #1545 a car's blocked hand-back or a go pushed as a plain line, or a clearance of what waited reaching the phone
test("#1545 the station's waits: a blocked car is ⛔ BLOCK, a go ⏳ DECIDE, both urgent; what no longer waits is a row alone", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-1545-waits-'));
  const s = stand();
  const send = (m, o) => sendPush(m, { ...o, env: s.env, spawn: (_c, _a, x) => (s.log.push(`${x.env.RT_NOTIFY_URGENT ?? '-'} ${x.input.split('\n')[0]}`), { status: 0 }) });
  const snap = (waiting) => ({ status: { sources: { journal: { ok: true, read_at: new Date().toISOString() }, inbox: { ok: true } }, waiting } });
  const blocked = { kind: 'blocked', train: 900, car: 901, what: 'a key is missing', since: null };
  const go = { kind: 'go', train: 902, car: null, what: '1 of 3 go boxes unticked', since: null };
  decide(snap([blocked, go]), { dir, send });
  decide(snap([]), { dir, send });
  assert.deepEqual(s.log, ['1 ⛔ BLOCK #900 waits for you (1 new):', '1 ⏳ DECIDE #902 waits for you (1 new):']);
});

// protects: the gate's two notice writes and its push outgrowing gate.sh's 75 s, or a gate notice lost where it is no push (#1459)
test("#1272 the gate's notice fits its 75 s, and a pause is a row all the same", async () => {
  const { memory, row, notice, push } = BUDGET_MS;
  assert.ok(memory + row + 2 * notice + push <= 75_000 - 4_000, 'four seconds left for the process itself');
  assert.match(fs.readFileSync(path.join(systemRoot(), 'train/gate.sh'), 'utf8'), /bounded 75 node "\$here\/train\/gate-row\.mjs"/);
  const gate = { train_issue: 940, car_issue: 947, verdict: 'WAIT', reason: '<10% of the weekly window left, resets x', weekly_left_pct: 8, weekly_reserve_pct: 10 };
  const s = stand();
  const sent = [];
  const on = await pushStep({ ok: true, row: null }, gate, { env: { WATCHDOG_NOTIFY_CMD: 'x' }, journal: s.journal, warn: () => {}, send: (m) => (sent.push(m), { sent: true }) });
  assert.deepEqual([on.sent, s.rows.map((r) => [r.kind, r.severity, r.train_issue, r.car_issue, r.pushed])], [null, [['pause', 'warn', 940, 947, null]]]);
  const off = stand();
  await pushStep({ ok: true, row: null }, gate, { env: {}, journal: off.journal, warn: () => {}, send: (m) => (sent.push(m), { sent: true }) });
  assert.deepEqual([sent.length, off.rows.map((r) => r.pushed)], [0, [null]]);
});

// protects: [1836-58f6dd] the gate's notice journalled as a failed push ('exit 2') where notify.sh said there is no channel
test("[1836-58f6dd] notify.sh's exit 2 is no push channel for the gate: its notice is pushed NULL with no error, and nothing is said", async () => {
  const row = { train_issue: 940, car_issue: 947, account: 'main', verdict: 'WAIT', reason: 'usage unreadable: HTTPError 429, 3 tries' };
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-1836-'));
  writeUi({ notifications: 'all' }, home);
  const exit = (/** @type {number} */ status) => (/** @type {string} */ m, /** @type {any} */ o) => gatePush(m, { ...o, repo: REPO, spawn: /** @type {any} */ (() => ({ status })) });
  const said = [];
  const run = (/** @type {string} */ key, /** @type {any} */ journal, /** @type {number} */ status) => [0, 6].map((min) => unreadablePush({ dir: () => home, key, row, nowMs: Date.UTC(2026, 11, 1, 10, min), env: { HOME: home, WATCHDOG_NOTIFY_CMD: 'notify.sh', GATE_UNREADABLE_PUSH_MIN: '5' }, journal, warn: (l) => said.push(l), send: exit(status) })).at(-1);
  const none = stand();
  const r = run('940:947', none.journal, 2);
  assert.deepEqual([r.sent, none.rows.map((x) => [x.pushed, x.push_error])], [false, [[false, PENDING], [null, null]]]);
  assert.deepEqual(said, [], 'no channel: nothing to say');
  const failed = stand();
  run('940:948', failed.journal, 1);
  assert.deepEqual(failed.rows.at(-1).push_error, 'exit 1', 'any other exit is still a failed push');
  assert.match(said[0], /^== gate push: not delivered \(exit 1\)/);
  assert.deepEqual([0, 2].map((status) => exit(status)('x', { env: { WATCHDOG_NOTIFY_CMD: 'notify.sh' } })), [{ sent: true }, { sent: null }]);
  fs.rmSync(home, { recursive: true, force: true });
});

const T951 = { number: 951, kind: 'standard', shortName: 'Rows', version: '0.7.1' };

// protects: a delayed or failed journal, or a failed push, moving the heartbeat's or the arrival's memory wrongly
test('#1272 the heartbeat and the arrival: their memory moves on a delivery alone, whatever the journal did', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-1272-'));
  try {
    const failing = [{ key: 'sonnet', why: 'balance', cars: 3, from: 9, gating: true }];
    assert.deepEqual(billingPushes(950, failing, { dir, notify: stand({ status: 1 }).notify }), [], 'a failed push is not remembered');
    const late = stand({ ms: 100, down: true });
    assert.deepEqual(billingPushes(950, failing, { dir, notify: late.notify }), ['sonnet'], 'a journal down and late: the push still counts');
    assert.deepEqual(late.log, ['push Train']);

    const file = path.join(dir, 'signal.json');
    const step = (s) => arrivalStep([T951], { post: true, file, notify: (m) => s.notify(m, { kind: 'arrival' }), now: new Date('2026-11-18T10:00:00Z'), cars: () => ({ done: 2, total: 2 }), manualImpl: async () => false });
    const down = stand({ status: 1 });
    await step(down);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).arrivals[951].notifiedAt, null, 'tried again next tick');
    const slow = stand({ ms: 100 });
    await step(slow);
    assert.deepEqual([slow.log, slow.rows.map((r) => r.kind)], [['row false', 'push 🏁', 'row true'], ['arrival', 'arrival']]);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).arrivals[951].notifiedAt, '2026-11-18T10:00:00.000Z');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const red = (n) => {
  const t = trainOf({ number: n, title: '', state: 'OPEN', body: ['**Short name:** T', '**Version:** 0.1.0', '**State:** ready', '', '## Before the start: the go', '', '- [x] **Box 1**'].join('\n'), projectItems: { nodes: [] }, subIssues: { nodes: [] } });
  const r = summaryOf(signal({ trains: [t], blockers: [{ number: 950 }], comments: () => [], tails: () => [], issues: () => ({}), gate: () => ({ go: false, text: 'WAIT (<10% of the weekly window left)' }) }));
  return [EXIT[r.outcome], `${JSON.stringify(r)}\n`];
};

/** dispatch-start-1873's world, cut to the start: its calls answered, its comments kept. */
function dispatcher(s) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-start-'));
  writeUi({ notifications: 'all' }, home);
  const w = { home, comments: [], sessions: new Set(), states: { 901: 'ready' } };
  w.c = config({ HOME: home, DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_GATE: 'GATE', DISPATCH_CLAUDE: '/home/x/.local/bin/claude', DISPATCH_START_CHECK_MS: '0', WATCHDOG_NOTIFY_CMD: 'push' });
  const sig = red(901);
  const r = (status, stdout = '') => ({ status, stdout, stderr: '', error: null });
  const any = () => true;
  /** @type {[string, number, string | ((arg: string) => boolean), (args: string[], opts: any) => any][]} the command, which argument, its value or a test, the answer */
  const answers = [
    ['SIGNAL', 0, '--weekly-window', () => r(0, 'default\n')],
    ['SIGNAL', 0, '--set-state', (args) => ((w.states[args[1]] = args[2]), r(0))],
    ['SIGNAL', 0, any, () => r(...sig)],
    [process.execPath, 0, MAKE_UP, () => r(0, `${JSON.stringify({ ready: true, line: 'ready' })}\n`)],
    [process.execPath, 0, (a) => a.endsWith('/usage.mjs'), () => r(0, '')],
    ['GH', 1, 'view', (args) => r(0, issueSaid(`**Short name:** T\n**State:** ${w.states[args[2]]}\n`))],
    ['GH', 1, 'comment', (_args, opts) => (w.comments.push(opts.input), r(0, COMMENTED))],
    ['GATE', 0, any, () => r(0, 'GATE: GO\n')],
    ['TMUX', 2, 'has-session', (args) => r(w.sessions.has(args[4].replace(/^=/, '')) ? 0 : 1)],
    ['TMUX', 2, 'new-session', (args) => (w.sessions.add(args[args.indexOf('-s') + 1]), r(0))],
  ];
  w.run = (cmd, args, opts = {}) => {
    const hit = answers.find(([c, i, v]) => c === cmd && (typeof v === 'function' ? v(String(args[i])) : args[i] === v));
    if (!hit) throw new Error(`unexpected call: ${cmd} ${args.join(' ')}`);
    return hit[3](args, opts);
  };
  const d = { ...HAND, notifyCmd: (m, o) => notifyCmd(m, { ...o, spawn: s.spawn, journal: s.journal }) };
  w.start = () => startByHand(w.c, 901, d, { run: w.run, now: new Date('2026-11-18T09:00:00Z'), sleep: () => {}, repo: { head: () => '0'.repeat(40), files: () => [], resolve: () => null, version: () => null } });
  return w;
}

// protects: the dispatcher's start notice pushed before its row, or its comment claiming a push that failed
test("#1272 the dispatcher's start notice: its row before the push, through the start's own wrapper", () => {
  const cases = [[stand({ ms: 100 }), /The dispatcher pushed the start notice/, 2], [stand({ status: 1 }), /The start notice reached no push channel/, 2], [stand({ down: true, pushMs: 100 }), /The dispatcher pushed the start notice/, 0]];
  for (const [s, said, rows] of cases) {
    const w = dispatcher(s);
    try {
      assert.equal(w.start().ok, true);
      assert.deepEqual([s.log.filter((l) => l.startsWith('push')).length, s.log.indexOf('row false'), s.rows.map((r) => [r.kind, r.train_issue])], [1, rows ? 0 : -1, Array(rows).fill(['start', 901])]);
      assert.match(w.comments[0], said);
    } finally {
      fs.rmSync(w.home, { recursive: true, force: true });
    }
  }
});
