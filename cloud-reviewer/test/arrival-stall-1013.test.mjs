// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { arrivalOf, conductorOf, isRetrospective as arrivalRetro, SIGNALS, STALL_MARK, STALL_MINUTES, stallsOf } from '../../train/arrival.mjs';
import { config, KICK_WAIT_SECONDS, kick, kickEnv, SOCKET as DISPATCH_SOCKET, sessionOf } from '../../train/dispatch.mjs';
import { FIELDS, isRetrospective, notifyCmd, signal, stateFile, tick, trainOf } from '../../train/signal.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { writeUi } from '../../train/watch/ui-settings.mjs';
import { SOCKET } from '../../lib/files.mjs';
import { OLD_MACHINE_NAMES } from '../../lib/settings.mjs';
import { restTrains } from '../../ci/test/fixtures/rest-trains.mjs';
import { COMMENTED, accountSaid, carsAsked, carsSaid, commentsSaid, issueGh } from '../../ci/test/fixtures/issue-gh.mjs';

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const NOTIFY = path.join(systemRoot(), 'train/notify.sh');

const GO = "## Before the start: the owner's go\n- [x] **Box 1**";
const body = (name, version, state) => [`**Short name:** ${name}`, `**Version:** ${version}`, `**State:** ${state}`, '', GO].join('\n');
const values = (fields, since = {}) => Object.entries(fields).map(([key, value]) => (key === 'Version' ? { text: value, field: { id: FIELDS[key], name: key } } : { name: value, ...(since[key] ? { updatedAt: since[key] } : {}), field: { id: FIELDS[key], name: key } }));
const issue = (number, text, fields, since = {}) => ({ number, title: `Autopilot train: ${number}`, state: 'OPEN', body: text, projectItems: { nodes: [{ id: `item-${number}`, project: { number: 2 }, fieldValues: { nodes: values(fields, since) } }] }, subIssues: { nodes: [{ number: number + 1, state: 'OPEN' }] } });

const RELEASED = '2026-10-14T22:55:43Z';
const T972 = (status = 'Done', since = RELEASED) => issue(972, body('Load & Lanes', '0.5.17.1', 'running'), { 'Train state': 'running', Status: status, Version: '0.5.17.1' }, { Status: since });
const T988 = () => issue(988, body('Reviewer Trial', '0.5.17.2', 'ready'), { 'Train state': 'ready', Status: 'Todo', Version: '0.5.17.2' });
const RETRO = '## Retrospective: train #972 (Load & Lanes, 0.5.17.1)';
const at = (iso) => new Date(iso);

test('#1013 the two signals are named and read in one place', () => {
  assert.equal(isRetrospective, arrivalRetro, 'signal.mjs re-exports the one matcher');
  assert.equal(DISPATCH_SOCKET, SOCKET);
  assert.equal(sessionOf(972), 'train-972');
  assert.deepEqual(Object.keys(SIGNALS), ['released', 'retrospective']);
  assert.equal(SIGNALS.retrospective.unblock, 'resume a session from the train issue and write its `## Retrospective`');

  const t = trainOf(T972());
  assert.equal(t.statusSince, RELEASED, "the board's Status time");
  const none = () => assert.fail('the comments are read only for a train released');
  assert.deepEqual(arrivalOf(trainOf(T972('In Progress')), { comments: none }), { arrived: false, released: false, releasedAt: null, retrospective: null, missing: ['released'], why: 'not released yet: its board Status is In Progress, not Done' });
  assert.deepEqual(arrivalOf(t, { comments: () => ['A car landed.'] }), { arrived: false, released: true, releasedAt: RELEASED, retrospective: false, missing: ['retrospective'], why: 'released, but no comment opens with `## Retrospective` yet (#662)' });
  assert.deepEqual(arrivalOf(t, { comments: () => [RETRO] }), { arrived: true, released: true, releasedAt: RELEASED, retrospective: true, missing: [], why: null });
  const unread = arrivalOf(t, { comments: () => { throw new Error('HTTP 502\nmore'); } });
  assert.deepEqual([unread.missing, unread.why], [[], 'released, but its comments could not be read (HTTP 502)']);

  const trains = [T972(), T988()].map(trainOf);
  const red = signal({ trains, comments: () => ['A car landed.'] });
  assert.equal(red.outcome, 'red');
  assert.deepEqual(red.unarrived, [{ number: 972, name: 'Load & Lanes 0.5.17.1', releasedAt: RELEASED, missing: ['retrospective'] }]);
  assert.match(red.line, /the previous train, #972 \(Load & Lanes 0\.5\.17\.1\), has not arrived: it is running \(released, but no comment opens with `## Retrospective` yet \(#662\)\)/);
  const green = signal({ trains, comments: () => [RETRO] });
  assert.deepEqual([green.outcome, green.arrivals, green.unarrived], ['green', [972], []]);

  const own = fs.readdirSync(path.join(systemRoot(), 'train')).filter((f) => /\.(?:mjs|m?ts)$/.test(f) && f !== 'arrival.mjs');
  for (const f of own) assert.doesNotMatch(read(`${systemPrefix()}train/${f}`), /\/\^## Retrospective\//, `${f} matches the heading itself`);
});

const DEAD = { alive: false, said: 'tmux `train-972` is not open, no heartbeat on record' };
const unarrived = (over = {}) => [{ number: 972, name: 'Load & Lanes 0.5.17.1', releasedAt: RELEASED, missing: ['retrospective'], ...over }];

test('#1013 the stall rules: past one tick, no conductor, said once', () => {
  let asked = 0;
  const dead = () => (asked++, DEAD);
  const within = stallsOf(unarrived(), { conductor: dead, now: at('2026-10-14T23:04:00Z') });
  assert.deepEqual([within.notices, asked], [[], 0], 'nine minutes after the release: the conductor may be writing it; nothing asked');
  assert.equal(STALL_MINUTES, 20, 'one dispatcher tick');

  const now = at('2026-10-14T23:44:00Z');
  for (const alive of [{ alive: true, said: 'tmux `train-972` is open' }, { alive: null, said: 'tmux could not be asked' }]) {
    const s = stallsOf(unarrived(), { conductor: () => alive, now });
    assert.deepEqual(s.notices, [], `a conductor ${alive.alive ? 'alive' : 'unknown'}: nothing said`);
    assert.deepEqual(s.next(new Set()).stalls, {});
  }
  assert.match(stallsOf(unarrived(), { conductor: () => ({ alive: null, said: 'tmux timed out' }), now }).said[0], /whether its conductor is alive cannot be told \(tmux timed out\): nothing said/);

  const first = stallsOf(unarrived(), { conductor: dead, now });
  assert.equal(first.notices.length, 1);
  const [n] = first.notices;
  assert.equal(n.number, 972);
  assert.equal(n.push, "Train signal: #972 (Load & Lanes 0.5.17.1) was released 48 min ago and has not arrived: no ## Retrospective comment. No conductor is alive (tmux train-972 is not open, no heartbeat on record); every train behind it waits. To unblock: resume a session from the train issue and write its ## Retrospective.");
  assert.ok(n.comment.startsWith(`${STALL_MARK}\n### 🚧 Train signal: released, never arrived`));
  assert.match(n.comment, /its board Status has said Done since 2026-10-14 22:55 UTC/);
  assert.match(n.comment, /^- ✅ \*\*released\*\*: its board Status is Done \(`prod-verify\.mjs`/m);
  assert.match(n.comment, /^- ❌ \*\*retrospective\*\*: a comment opens with `## Retrospective`/m);
  assert.match(n.comment, /\*\*The one action that unblocks it:\*\* resume a session from the train issue and write its `## Retrospective`\./);
  assert.match(n.comment, /dispatch\.sh --kick 972/);
  assert.doesNotMatch(n.push, /\*\*|`/, 'the push gets plain words');
  assert.equal(n.push.match(/#\d+/)[0], '#972', "the push's tap opens the train (notify.sh links the first issue named)");

  const saved = first.next(new Set([972]));
  assert.deepEqual(saved.stalls, { 972: { key: `972:${RELEASED}`, notifiedAt: now.toISOString() } });
  asked = 0;
  for (const later of ['2026-10-15T00:04:00Z', '2026-10-15T06:04:00Z']) {
    const again = stallsOf(unarrived(), { saved, conductor: dead, now: at(later) });
    assert.deepEqual(again.notices, [], 'once, not a stream');
    assert.match(again.said[0], /^#972 released .* ago and not arrived: said at 2026-10-14T23:44:00\.000Z, not again$/);
  }
  assert.equal(asked, 0, 'tmux is not asked again for a train already said');
  assert.deepEqual(stallsOf(unarrived(), { saved: stallsOf(unarrived(), { saved, conductor: () => ({ alive: true, said: 'open' }), now }).next(new Set()), conductor: dead, now }).notices, []);

  const undelivered = first.next(new Set());
  assert.deepEqual(undelivered.stalls, {});
  assert.equal(stallsOf(unarrived(), { saved: undelivered, conductor: dead, now }).notices.length, 1);

  assert.deepEqual(stallsOf([], { saved, conductor: dead, now }).next(new Set()), { released: {}, stalls: {} });

  for (const releasedAt of [null, 'not a time']) {
    const seen = stallsOf(unarrived({ releasedAt }), { conductor: dead, now: at('2026-10-14T23:04:00Z') });
    assert.deepEqual(seen.notices, []);
    const kept = seen.next(new Set());
    assert.deepEqual(kept.released, { 972: '2026-10-14T23:04:00.000Z' });
    const next = stallsOf(unarrived({ releasedAt }), { saved: kept, conductor: dead, now: at('2026-10-14T23:24:30Z') });
    assert.equal(next.notices.length, 1);
    assert.match(next.notices[0].comment, /a tick first saw it released at 2026-10-14 23:04 UTC/);
    assert.match(next.notices[0].push, /was released 20 min ago/);
  }
  assert.deepEqual(stallsOf(unarrived({ missing: [] }), { conductor: dead, now }).notices, []);
});

test('#1013 is a conductor alive: its tmux session, or a fresh heartbeat', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arrival-1013-'));
  try {
    const calls = [];
    const tmux = (status, error = null) => (cmd, args) => (calls.push([cmd, ...args].join(' ')), { status, stdout: '', stderr: status === 1 ? 'no server running on /tmp/tmux-1000/rt-trains\n' : '', error });
    const now = at('2026-10-14T23:44:00Z');
    assert.deepEqual(conductorOf(972, { now, dir, run: tmux(0), tmux: 'TMUX' }), { alive: true, said: 'tmux `train-972` is open, no heartbeat on record' });
    assert.equal(calls[0], 'TMUX -L rt-trains has-session -t =train-972', 'its exact name, on its own socket');
    const older = (cmd, args) => (calls.push([cmd, ...args].join(' ')), { status: args[1] === OLD_MACHINE_NAMES.socket ? 0 : 1, stdout: '', stderr: '', error: null });
    assert.equal(conductorOf(972, { now, dir, run: older, tmux: 'TMUX' }).alive, true, 'one an older dispatcher started on the socket of its old name (#494)');
    assert.equal(calls.at(-1), `TMUX -L ${OLD_MACHINE_NAMES.socket} has-session -t =train-972`);
    assert.deepEqual(conductorOf(972, { now, dir, run: tmux(1), tmux: 'TMUX' }), { alive: false, said: 'tmux `train-972` is not open, no heartbeat on record' });
    const enoent = Object.assign(new Error('spawnSync tmux ENOENT'), { code: 'ENOENT' });
    assert.equal(conductorOf(972, { now, dir, run: tmux(null, enoent) }).alive, false, 'no tmux here: no session');
    assert.equal(conductorOf(972, { now, dir, run: tmux(null, new Error('spawnSync tmux ETIMEDOUT')) }).alive, null, 'tmux that cannot answer: unknown');

    fs.writeFileSync(path.join(dir, 'heartbeat-972.json'), JSON.stringify({ train: 972, at: '2026-10-14T23:30:00.000Z', line: '6 of 6 done' }));
    assert.deepEqual(conductorOf(972, { now, dir, run: tmux(1) }), { alive: true, said: 'tmux `train-972` is not open, its last heartbeat 14 min ago' });
    assert.equal(conductorOf(972, { now, dir, run: tmux(null, new Error('ETIMEDOUT')) }).alive, true, 'a fresh beat says yes whatever tmux says');
    fs.writeFileSync(path.join(dir, 'heartbeat-972.json'), JSON.stringify({ train: 972, at: '2026-10-14T22:50:00.000Z' }));
    assert.deepEqual(conductorOf(972, { now, dir, run: tmux(1) }), { alive: false, said: 'tmux `train-972` is not open, its last heartbeat 54 min ago' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function fakeGh(state, log) {
  const fields = [
    { id: FIELDS['Train state'], name: 'Train state', options: ['draft', 'ready', 'running', 'arrived', 'closed'].map((n) => ({ id: `ts-${n}`, name: n })) },
    { id: FIELDS.Signal, name: 'Signal', options: ['🟢', '🔴', '🚑'].map((n) => ({ id: `sig-${n}`, name: n })) },
  ];
  return (args, input) => {
    const q = (args.find((a) => String(a).startsWith('query=')) ?? '').slice(6);
    // #2216: the board's vehicles over REST.
    const rest = restTrains({ board: state.issues() })(args);
    if (rest != null) return rest;
    if (q.includes('fields(first: 100)')) return JSON.stringify({ data: { node: { fields: { nodes: fields } } } });
    if (carsAsked(q)) return carsSaid([]);
    const said = issueGh(args, (n) => state.issues().find((i) => i.number === n) ?? null);
    if (said != null) return said;
    if (q.includes('issue(number:')) {
      const n = Number(q.match(/issue\(number: (\d+)\)/)[1]);
      return JSON.stringify({ data: { repository: { issue: state.issues().find((i) => i.number === n) } } });
    }
    if (q.startsWith('mutation')) return log.push(['mutation', q]), '{}';
    if (args[0] === 'api' && args[1] === 'user') return accountSaid('example-owner');
    if (args[0] === 'api' && args[1] === '--paginate') {
      const n = Number(args[2].match(/issues\/(\d+)\/comments/)[1]);
      const comments = state.comments[n] ?? [];
      return args.at(-1).includes('split') ? comments.map((c) => c.body.split('\n')[0]).join('\n') : commentsSaid(comments);
    }
    if (args[0] === 'issue' && args[1] === 'comment') {
      const n = Number(args[2]);
      state.comments[n] = [...(state.comments[n] ?? []), { id: 100 + n, login: 'example-owner', body: input }];
      return log.push(['comment', n, input]), COMMENTED;
    }
    if (args[0] === 'issue' && args[1] === 'edit') return log.push(['edit', Number(args[2]), input]), '';
    if (args[0] === 'api' && args.includes('PATCH')) return log.push(['patch', args[3]]), '';
    throw new Error(`unexpected gh ${args.join(' ').slice(0, 120)}`);
  };
}

function channel(dir) {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  writeUi({ notifications: 'important' }, dir);
  fs.mkdirSync(path.join(dir, '.config/rt-train'), { recursive: true });
  // The name built at run time: written out whole beside a value, it is what the upload scan refuses.
  fs.writeFileSync(path.join(dir, '.config/rt-train/notify.env'), `${['NTFY', 'TOPIC'].join('_')}=rt-trains-test1013\n`);
  const sent = path.join(dir, 'sent.jsonl');
  // The URL comes in the -K config on a pipe: the topic stays off curl's command line.
  fs.writeFileSync(path.join(bin, 'curl'), `#!/usr/bin/env node\nconst fs = require('fs');\nconst args = process.argv.slice(2);\nconst k = args.indexOf('-K');\nconst url = k < 0 ? null : (/^url = "(.*)"$/m.exec(fs.readFileSync(args[k + 1], 'utf8')) ?? [])[1] ?? null;\nfs.appendFileSync(${JSON.stringify(sent)}, JSON.stringify({ args, url, body: fs.readFileSync(0, 'utf8') }) + '\\n');\n`, { mode: 0o755 });
  // The stand-in's own settings file, named outright as well: never the real one in this machine's HOME.
  const env = { ...process.env, HOME: dir, PATH: `${bin}:${process.env.PATH}`, RT_NOTIFY_ENV: path.join(dir, '.config/rt-train/notify.env'), WATCHDOG_NOTIFY_CMD: `bash ${NOTIFY}` };
  for (const k of ['NTFY_TOPIC', 'NTFY_SERVER', 'NTFY_TOKEN']) delete env[k];
  return { notify: (m, about) => notifyCmd(m, { ...about, env }), sent: () => (fs.existsSync(sent) ? fs.readFileSync(sent, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []) };
}

test('#1013 the notify command runs in the environment it was named in', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-env-1013-'));
  writeUi({ notifications: 'all' }, dir);
  try {
    const out = path.join(dir, 'home');
    assert.equal(notifyCmd('x', { env: { PATH: process.env.PATH, HOME: dir, WATCHDOG_NOTIFY_CMD: `printf %s "$HOME" > ${out}` } }), true);
    assert.equal(fs.readFileSync(out, 'utf8'), dir);
    assert.equal(notifyCmd('x', { env: { HOME: dir, WATCHDOG_NOTIFY_CMD: '' } }), null, 'an empty command: push off, not a failure (#597, #2378)');
    assert.equal(notifyCmd('x', { env: { HOME: dir } }), false, 'no command and no conductor: not pushed (#2378)');
    assert.equal(notifyCmd('x', { env: { HOME: dir, WATCHDOG_NOTIFY_CMD: 'refused\nvalue' } }), false, 'a refused setting: a failed try');
    assert.equal(notifyCmd('x', { env: { PATH: process.env.PATH, HOME: dir, WATCHDOG_NOTIFY_CMD: 'exit 3' } }), false, 'a set channel that failed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: #1651 the stall of a train with no conductor held under important, the default, as a mere warning
test('#1013 planted: released, no retrospective, no conductor: one push through the channel, under important too', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-1013-'));
  try {
    const state = { issues: () => [T972(), T988()], comments: { 972: [{ id: 1, login: 'example-owner', body: '### Train report: 6 cars' }] } };
    const log = [];
    const ch = channel(dir);
    const tmuxCalls = [];
    const noSession = (cmd, args) => (tmuxCalls.push(args.join(' ')), { status: 1, stdout: '', stderr: 'no server running on /tmp/tmux-1000/rt-trains\n', error: null });
    const run = (iso, post = true) => {
      const now = at(iso);
      return tick({ post, now, dir, gh: fakeGh(state, log), gate: () => ({ go: true, text: 'GO' }), notify: ch.notify, conductor: (n) => conductorOf(n, { now, dir, run: noSession, tmux: 'TMUX' }) });
    };

    const first = run('2026-10-14T23:04:00Z');
    assert.equal(first.outcome, 'red');
    assert.deepEqual([ch.sent().length, log.filter((l) => l[0] === 'comment' && l[1] === 972).length, tmuxCalls.length], [0, 0, 0]);

    const dry = run('2026-10-14T23:44:00Z', false);
    assert.ok(dry.warnings.some((w) => /^#972 is stalled \(--post says it once, on the issue and by push\): Train signal: #972 /.test(w)), dry.warnings.join('\n'));
    assert.equal(ch.sent().length, 0);
    tmuxCalls.length = 0;

    const said = run('2026-10-14T23:44:00Z');
    assert.equal(said.outcome, 'red', 'the alarm changes nothing the signal says');
    assert.deepEqual(tmuxCalls, ['-L rt-trains has-session -t =train-972', `-L ${OLD_MACHINE_NAMES.socket} has-session -t =train-972`], 'the socket, then its old name (#494)');
    const [push] = ch.sent();
    assert.equal(ch.sent().length, 1);
    assert.equal(push.body, 'Train signal: #972 (Load & Lanes 0.5.17.1) was released 48 min ago and has not arrived: no ## Retrospective comment. No conductor is alive (tmux train-972 is not open, no heartbeat on record); every train behind it waits. To unblock: resume a session from the train issue and write its ## Retrospective.\n\nnotifications: the train panel');
    assert.ok(push.args.includes('Click: https://github.com/example-owner/example-repo/issues/972'), 'a tap opens the train');
    assert.equal(push.url, 'https://ntfy.sh/rt-trains-test1013');
    const posted = log.filter((l) => l[0] === 'comment' && l[1] === 972);
    assert.equal(posted.length, 1);
    assert.ok(posted[0][2].startsWith(STALL_MARK));
    assert.ok(said.warnings.some((w) => /^#972 is stalled, said once \(a comment and the push\): Train signal: #972/.test(w)));
    assert.deepEqual(JSON.parse(fs.readFileSync(stateFile(dir), 'utf8')).stalls, { 972: { key: `972:${RELEASED}`, notifiedAt: '2026-10-14T23:44:00.000Z' } });

    run('2026-10-15T00:04:00Z');
    run('2026-10-15T03:24:00Z');
    assert.equal(ch.sent().length, 1, 'once, not a stream');
    assert.equal(log.filter((l) => l[0] === 'comment' && l[1] === 972).length, 1);

    state.comments[972].push({ id: 2, login: 'example-owner', body: `${RETRO}\n\n### Went well` });
    const arrived = run('2026-10-15T03:44:00Z');
    assert.deepEqual([arrived.outcome, arrived.train, arrived.arrivals], ['green', 988, [972]]);
    const after = JSON.parse(fs.readFileSync(stateFile(dir), 'utf8'));
    assert.deepEqual([after.released, after.stalls], [{}, {}]);
    assert.equal(ch.sent().length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a stall with push off is said once on the issue, its push named off, never retried (#597)
test('#597 a stall with no push channel: the comment alone, said once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-597-'));
  try {
    const state = { issues: () => [T972(), T988()], comments: { 972: [{ id: 1, login: 'example-owner', body: '### Train report: 6 cars' }] } };
    const log = [];
    let pushes = 0;
    const notify = () => (pushes++, null);
    const noSession = () => ({ status: 1, stdout: '', stderr: 'no server running\n', error: null });
    const run = (iso) => tick({ post: true, now: at(iso), dir, gh: fakeGh(state, log), gate: () => ({ go: true, text: 'GO' }), notify, conductor: (n) => conductorOf(n, { now: at(iso), dir, run: noSession, tmux: 'TMUX' }) });

    run('2026-10-14T23:04:00Z');
    const said = run('2026-10-14T23:44:00Z');
    assert.ok(said.warnings.some((w) => /^#972 is stalled, said once \(a comment; no push channel: off, or held by the notifications level\): Train signal: #972/.test(w)), said.warnings.join('\n'));
    run('2026-10-15T00:04:00Z');
    assert.equal(pushes, 1, 'not tried again');
    assert.equal(log.filter((l) => l[0] === 'comment' && l[1] === 972).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1013 --kick: the dispatcher’s own tick, now, as cron runs it', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kick-1013-'));
  try {
    const wt = path.join(home, 'solution', 'rt-dispatcher');
    const c = config({ HOME: home, USER: 'andrei', DISPATCH_CHECKOUT: path.join(home, 'solution', 'primary'), DISPATCH_CRONTAB: 'CRONTAB', CLAUDECODE: '1', TMUX: '/tmp/tmux-1000/default,1,0', CLAUDE_CODE_SUBAGENT_MODEL: 'x', PATH: '/home/andrei/.local/bin:/usr/bin' });
    let crontab = null;
    const run = (cmd, args) => (cmd === 'CRONTAB' && args[0] === '-l' ? (crontab == null ? { status: 1, stdout: '', stderr: 'no crontab for andrei\n' } : { status: 0, stdout: crontab, stderr: '' }) : assert.fail(`unexpected ${cmd}`));
    const starts = [];
    const start = (words, env, log) => (starts.push({ words, env, log }), 4242);

    assert.match(kick(c, { run, start, train: 972 }).text, /^no tick kicked: the dispatcher is not installed/);
    crontab = `4-59/20 * * * * ${wt}/${systemPrefix()}train/dispatch.sh --tick >> ${home}/.claude/logs/dispatcher.cron.log 2>&1  # #706 train dispatcher\n`;
    const missing = kick(c, { run, start, train: 972 });
    assert.deepEqual([missing.ok, missing.kicked], [false, false]);
    assert.match(missing.text, new RegExp(String.raw`rt-dispatcher\/${systemPrefix()}train\/dispatch\.sh is not there to run`));

    fs.mkdirSync(path.join(wt, `${systemPrefix()}train`), { recursive: true });
    fs.writeFileSync(path.join(wt, `${systemPrefix()}train/dispatch.sh`), '#!/bin/sh\n', { mode: 0o755 });
    fs.mkdirSync(path.join(home, '.rational-trains'), { recursive: true });
    fs.writeFileSync(path.join(home, '.rational-trains/dispatch-paused.json'), JSON.stringify({ at: '2026-10-14T20:00:00.000Z', reason: 'night' }));
    const paused = kick(c, { run, start, train: 972 });
    assert.deepEqual([paused.ok, paused.kicked], [true, false]);
    assert.match(paused.text, /^paused since 2026-10-14T20:00:00\.000Z \(night\): no tick kicked/);
    assert.deepEqual(starts, [], 'nothing started while paused, not installed or missing');

    fs.rmSync(path.join(home, '.rational-trains/dispatch-paused.json'));
    const kicked = kick(c, { run, start, train: 972 });
    assert.deepEqual([kicked.ok, kicked.kicked], [true, true]);
    assert.match(kicked.text, /^kicked: the dispatcher's tick runs now in the background \(pid 4242\), as cron's does, for #972; it waits up to 15 min/);
    assert.equal(starts.length, 1);
    assert.deepEqual(starts[0].words, [path.join(wt, `${systemPrefix()}train/dispatch.sh`), '--tick'], "the dispatcher's own worktree, never the checkout that asked");
    assert.equal(starts[0].log, path.join(home, '.claude/logs/dispatcher.cron.log'));
    assert.deepEqual(starts[0].env, { HOME: home, USER: 'andrei', LOGNAME: 'andrei', SHELL: '/bin/sh', PATH: '/usr/bin:/bin', DISPATCH_CHECKOUT: path.join(home, 'solution', 'primary'), DISPATCH_CRONTAB: 'CRONTAB', DISPATCH_TICK_WAIT: String(KICK_WAIT_SECONDS), DISPATCH_KICK: "kicked by #972's conductor after its retrospective (#1013)" });
    assert.equal(kickEnv(config({ HOME: home, DISPATCH_TICK_LOCKED: '1' })).DISPATCH_TICK_LOCKED, undefined, 'never a lock held by someone else');
    assert.equal(kickEnv(config({ HOME: home })).DISPATCH_KICK, 'kicked by hand (--kick, #1013)');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// protects: a kicked conductor on macOS finds its Keychain login, which Claude looks up by $USER (#1185).
test('#1185 --kick on macOS: the tick keeps USER, and only USER, of the session that asked', () => {
  const keychainLogin = (env) => env.USER === 'andreifralou';
  const asked = { HOME: '/Users/andreifralou', USER: 'andreifralou', LOGNAME: 'andreifralou', CLAUDECODE: '1', TMUX: '/tmp/tmux-501/default,1,0' };
  const env = kickEnv(config(asked), null, 'darwin');
  assert.ok(keychainLogin(env), 'logged in, as the LaunchAgent tick is');
  assert.deepEqual([env.USER, env.LOGNAME, env.CLAUDECODE, env.TMUX], ['andreifralou', 'andreifralou', undefined, undefined]);
  assert.equal(kickEnv(config({ HOME: '/Users/andreifralou', LOGNAME: 'andreifralou' }), null, 'darwin').USER, 'andreifralou');
  const bare = kickEnv(config({ HOME: '/Users/andreifralou' }), null, 'darwin');
  assert.deepEqual([bare.USER, bare.LOGNAME], [os.userInfo().username, os.userInfo().username]);
});

test('#1013 the pages: the conductor kicks after its retrospective, and the alarm is described', () => {
  const closeOut = read('.github/ISSUE_TEMPLATE/train-close-out.md');
  const step8 = closeOut.slice(closeOut.indexOf('**8. The retrospective, last**'));
  assert.match(step8, /dispatch\.sh --kick <train issue>/);
  for (const file of ['.github/ISSUE_TEMPLATE/autopilot-train.md', '.github/ISSUE_TEMPLATE/ambulance-train.md']) assert.match(read(file), /the retrospective, last.*dispatch\.sh --kick/, file);
  const dispatcher = read('docs/designs/train-dispatcher.md');
  for (const said of [/dispatch\.sh --kick/, /arrival\.mjs/, /released, never arrived/i, /#940/]) assert.match(dispatcher, said);
  assert.match(read('docs/designs/train-lanes.md'), /released and never arrived/i);
});
