import { NAMES_ENV } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ConfigError, DEPLOYMENT_NAME, TEST_CHECKOUT } from '../../lib/settings.mjs';
import { DEPLOYMENTS_DIR, named, REFUSED, SOCKET, socketOf, stateDir, stateRoot, UNREADABLE, viewName } from '../../lib/files.mjs';
import { attachLine, conductorOf, socketsOf } from '../../train/arrival.mjs';
import { heartbeatFile, readBeat } from '../../train/beat-file.mjs';
import { config, cronLine, filesOf, ownLine, remoteName, TAG, tagOf, taggedLines, tick, withCronLine, withoutCronLine } from '../../train/dispatch.mjs';
import { scheduleOf } from '../../lib/schedule.mjs';
import { conductorSessions } from '../../train/conductor-pane.mjs';
import { EXIT, runGate, signal, stateFile, trainOf } from '../../train/signal.mjs';
import { lineAccount } from '../../train/conductor-start.mjs';
import { runner } from '../../lib/command-result.mjs';
import { keepWait, waitsDir } from '../../train/gate-row.mjs';
import { cacheFile } from '../../train/usage.mjs';
import { accountNow } from '../../train/heartbeat.mjs';
import * as watchdog from '../../train/watchdog.mjs';
import { accountDir, gateEnv, gateHome, writeReading } from './fake-usage-endpoint.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { stubsInto } from '../../ci/test/fixtures/stubs.mjs';
import { copySystem } from '../../ci/test/fixtures/product.mjs';
import { activations, standInActivation } from '../../ci/test/fixtures/activation.mjs';
import { COMMENTED, issueSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const root = productRoot();
const RT = systemRoot();
const D = 'rational-delivery';
const NOW = new Date('2026-10-25T12:00:00Z');
const R = stateRoot('/home/andrei');
const GREEN = [0, "#708 🟢 green: Cart 0.5.3 may start (Owner's go and all six conditions hold)\n"];
const RED = [4, '#698 🔴 red: 1. #708 (Cart 0.5.3) is running\n'];
const NO_REPO = { head: () => 'c0ffee00'.padEnd(40, '0'), files: () => [], resolve: () => null, version: () => null };
const REAPER = '*/2 * * * * /home/andrei/.claude/scripts/browser-reaper.py >> /home/andrei/.claude/logs/browser-reaper.cron.log 2>&1  # #611 browser reaper';
const FIRST_LINE = `4-59/20 * * * * /home/x/solution/rt-dispatcher/${systemPrefix()}train/dispatch.sh --tick >> /home/andrei/.claude/logs/dispatcher.cron.log 2>&1  # #706 train dispatcher`;

test('unset: every name is what it was before #1636', () => {
  const c = config({ HOME: '/home/andrei', DISPATCH_CHECKOUT: '/home/x/solution/example-repo' });
  assert.equal(c.deployment, null);
  assert.equal(c.stateDir, R);
  assert.equal(c.beatDir, R);
  assert.equal(c.log, '/home/andrei/.claude/logs/dispatcher.log');
  assert.equal(c.cronLog, '/home/andrei/.claude/logs/dispatcher.cron.log');
  assert.equal(c.worktree, '/home/x/solution/rt-dispatcher');
  assert.equal(c.socket, 'rt-trains');
  assert.deepEqual(filesOf(c), { lock: `${R}/dispatch-lock.json`, paused: `${R}/dispatch-paused.json`, state: `${R}/dispatch-state.json` });
  assert.equal(cronLine(c), FIRST_LINE);
  assert.equal(tagOf(), TAG);
  assert.equal(SOCKET, 'rt-trains');
  assert.equal(socketOf(), 'rt-trains');
  assert.equal(attachLine(708), 'tmux -L rt-trains attach -t train-708');
  assert.equal(remoteName(708), '🚅 #708');
  assert.equal(stateDir('/home/andrei', null), R);
  assert.equal(stateDir('/home/andrei'), R, 'the setting unset: the first deployment');
  assert.equal(heartbeatFile(708, stateDir('/home/andrei')), `${R}/heartbeat-708.json`);
  assert.equal(stateFile(stateDir('/home/andrei')), `${R}/train-signal.json`);
  assert.equal(waitsDir({ HOME: '/home/andrei' }), `${R}/gate-waits`);
  assert.equal(cacheFile({ HOME: '/home/andrei' }), `${R}/usage-cache.json`);
  assert.equal(watchdog.stateDir(), stateDir(os.homedir(), null));
  assert.equal(watchdog.deploymentOf({}, path.join(os.tmpdir(), 'no-such-dir-1636', 'files.mjs')), null, 'the installed copy: no checkout beside it, no name in its unit');
  assert.equal(named('rt-dispatcher'), 'rt-dispatcher');
});

test("set: every name carries the deployment's", () => {
  const c = config({ HOME: '/home/andrei', DISPATCH_CHECKOUT: '/home/x/solution/rational-delivery', RT_DEPLOYMENT: D });
  const own = `${R}/${DEPLOYMENTS_DIR}/${D}`;
  assert.equal(c.deployment, D);
  assert.equal(c.stateDir, own);
  assert.equal(c.beatDir, own);
  assert.equal(c.log, `/home/andrei/.claude/logs/dispatcher-${D}.log`);
  assert.equal(c.cronLog, `/home/andrei/.claude/logs/dispatcher-${D}.cron.log`);
  assert.equal(c.worktree, `/home/x/solution/rt-dispatcher-${D}`);
  assert.equal(c.socket, `rt-trains-${D}`);
  assert.equal(filesOf(c).lock, `${own}/dispatch-lock.json`);
  assert.equal(cronLine(c), `${scheduleOf(D)} /home/x/solution/rt-dispatcher-${D}/${systemPrefix()}train/dispatch.sh --tick >> /home/andrei/.claude/logs/dispatcher-${D}.cron.log 2>&1  # #706 train dispatcher, deployment ${D}`);
  assert.equal(attachLine(708, D), `tmux -L rt-trains-${D} attach -t train-708`);
  assert.equal(remoteName(708, D), `🚅 #708 ${D}`);
  assert.equal(stateDir('/home/andrei', D), own);
  assert.equal(waitsDir({ HOME: '/home/andrei', RT_DEPLOYMENT: D }), `${own}/gate-waits`);
  assert.equal(cacheFile({ HOME: '/home/andrei', RT_DEPLOYMENT: D }), `${R}/usage-cache.json`, "the usage windows are the one subscription's: shared on purpose");
  assert.equal(watchdog.stateDir(D), stateDir(os.homedir(), D));
  assert.equal(watchdog.deploymentOf({ RT_DEPLOYMENT: D }), D);
  const moved = config({ HOME: '/h', DISPATCH_CHECKOUT: '/s/p', RT_DEPLOYMENT: D, DISPATCH_STATE_DIR: '/elsewhere' });
  assert.equal(moved.stateDir, '/elsewhere');
  assert.equal(moved.beatDir, `/h/.rational-trains/${DEPLOYMENTS_DIR}/${D}`);

  const bad = config({ HOME: '/h', DISPATCH_CHECKOUT: '/s/p', RT_DEPLOYMENT: 'Rational Delivery' });
  for (const name of ['stateDir', 'beatDir', 'log', 'socket', 'worktree']) assert.throws(() => bad[name], ConfigError, name);
  assert.throws(() => stateDir('/h', '../x'), ConfigError);
  assert.throws(() => named('rt-trains', 'a/b'), ConfigError);
  assert.throws(() => watchdog.deploymentOf({ RT_DEPLOYMENT: 'Bad' }), /not a deployment's short name/);
  assert.equal(keepWait({ dir: () => waitsDir({ HOME: '/h', RT_DEPLOYMENT: 'Bad' }), key: '1:2', verdict: 'WAIT', nowMs: NOW.getTime() }), null, 'the gate keeps no wait, and does not throw');
  assert.equal(watchdog.DEPLOYMENT_NAME.source, DEPLOYMENT_NAME.source, "the watchdog's copy of the rule is the loader's");
});

// protects: the phone's and the start comment's name carries the display name beside a named deployment (#658)
test('#658: the Remote Control name and files.mjs --view-name carry the display name', () => {
  const name = `Owner's "Mac" trains`;
  assert.equal(remoteName(708, D, name), `🚅 #708 ${name} (${D})`);
  assert.equal(remoteName(708, D, ` ${D} `), `🚅 #708 ${D}`);
  assert.equal(remoteName(708, D, 'a `b`'), `🚅 #708 ${D}`, 'a name the setting refuses gives way');
  assert.equal(remoteName(708, null, name), '🚅 #708', "the first deployment's name is as it was");
  assert.equal(viewName({ name, deployment: null }), null);
  assert.equal(config({ HOME: '/h', DISPATCH_CHECKOUT: '/s/p', RT_DEPLOYMENT: D, RT_SYSTEM_NAME: name }).systemName, name);
  const ask = (env) => spawnSync(process.execPath, [path.join(RT, 'lib/files.mjs'), '--view-name'], { env: { PATH: process.env.PATH, HOME: os.tmpdir(), [TEST_CHECKOUT]: process.env[TEST_CHECKOUT], ...env }, encoding: 'utf8' });
  assert.deepEqual([ask({ RT_DEPLOYMENT: D, RT_SYSTEM_NAME: name }).stdout, ask({ RT_SYSTEM_NAME: name }).stdout], [`${name} (${D})\n`, '\n']);
  assert.equal(ask({ RT_DEPLOYMENT: 'Bad' }).status, REFUSED);
});

test('files.mjs --deployment: the name dispatch.sh and the watchdog ask for', () => {
  const ask = (env) => spawnSync(process.execPath, [path.join(RT, 'lib/files.mjs'), '--deployment'], { env: { PATH: process.env.PATH, HOME: os.tmpdir(), [TEST_CHECKOUT]: process.env[TEST_CHECKOUT], ...env }, encoding: 'utf8' });
  const unset = ask({});
  assert.deepEqual([unset.status, unset.stdout], [0, '\n']);
  const set = ask({ RT_DEPLOYMENT: D });
  assert.deepEqual([set.status, set.stdout], [0, `${D}\n`]);
  const bad = ask({ RT_DEPLOYMENT: 'Bad' });
  assert.equal(bad.status, REFUSED);
  assert.equal(bad.stdout, '');
  assert.match(bad.stderr, /RT_DEPLOYMENT/);
});

test("the crontab: a second deployment's line beside the first deployment's, each install leaving the other's alone", () => {
  const ours = config({ HOME: '/home/andrei', DISPATCH_CHECKOUT: '/home/x/solution/rational-delivery', RT_DEPLOYMENT: D });
  const line = cronLine(ours);
  const before = `${REAPER}\n${FIRST_LINE}\n`;
  const both = withCronLine(before, line, D);
  assert.equal(both, `${REAPER}\n${FIRST_LINE}\n${line}\n`);
  assert.equal(withCronLine(both, line, D), both, 'idempotent');
  assert.equal(withCronLine(both, FIRST_LINE), both, "The first deployment's --install again: the other's line stays");
  assert.equal(withoutCronLine(both), `${REAPER}\n${line}\n`, "The first deployment's --uninstall takes its own line alone");
  assert.equal(withoutCronLine(both, D), before, "the second deployment's --uninstall takes its own alone");
  assert.deepEqual(taggedLines(both), [FIRST_LINE]);
  assert.deepEqual(taggedLines(both, D), [line]);
  assert.deepEqual(taggedLines(both, 'rational-trains'), [], 'a third deployment has no line yet');
  assert.ok(line.includes(TAG), "the second's tag carries the first's words: matching by `includes` alone would take it");
  assert.equal(ownLine(line), false);
  assert.equal(ownLine(FIRST_LINE, D), false);
  assert.equal(ownLine('0-59/20 * * * * /old/dispatch.sh --tick  # #706 train dispatcher'), true);
});

const CONDUCTOR_PS = '      1       0  90000 /sbin/init\n   4242       1   9000 /home/x/.local/bin/claude --model claude-sonnet-5-5\n';

function machine() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'deployment-1636-'));
  return { home, servers: new Map(), calls: [], done: () => fs.rmSync(home, { recursive: true, force: true }) };
}

function dispatcher(m, { deployment = null, signal = GREEN, states = { 708: 'ready' }, env: extra = {}, body = '', usage = '', gate = 'GATE: GO' } = {}) {
  const env = { HOME: m.home, DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_GATE: 'GATE', DISPATCH_PS: 'PS', DISPATCH_CLAUDE: '/home/x/.local/bin/claude', DISPATCH_CRONTAB: 'CRONTAB', DISPATCH_START_CHECK_MS: '0', ...(deployment ? { RT_DEPLOYMENT: deployment } : {}), ...extra };
  const d = { c: config(env), signal, states: { ...states }, comments: [], notices: [], body, usage, gate };
  const r = (status, stdout = '', stderr = '') => ({ status, stdout, stderr, error: null });
  d.run = (cmd, args, opts = {}) => {
    m.calls.push({ who: deployment, call: [cmd, ...args], env: opts.env });
    if (cmd === 'SIGNAL' && args[0] === '--weekly-window') return r(0, 'default\n');
    if (cmd === 'SIGNAL' && args[0] === '--set-state') {
      d.states[args[1]] = args[2];
      return r(0, '== moved\n');
    }
    if (cmd === 'SIGNAL') return typeof d.signal === 'function' ? d.signal(opts) : r(d.signal[0], d.signal[1]);
    if (cmd === process.execPath && args[0].endsWith('/usage.mjs') && args[1] === '--best') return r(0, d.usage);
    if (cmd === 'GH' && args[1] === 'view') return r(0, issueSaid(`**Short name:** T\n**State:** ${d.states[args[2]]}\n${d.body}`));
    if (cmd === 'GH' && args[1] === 'comment') {
      d.comments.push([Number(args[2]), opts.input]);
      return r(0, COMMENTED);
    }
    if (cmd === 'GATE') return r(d.gate === 'GATE: GO' ? 0 : 2, `${d.gate}\n`);
    if (cmd === 'PS') return r(0, CONDUCTOR_PS);
    if (cmd === 'TMUX' && args[0] === '-L') {
      const socket = args[1];
      if (!m.servers.has(socket)) m.servers.set(socket, new Set());
      const sessions = m.servers.get(socket);
      const target = () => args[4].replace(/^=/, '').replace(/:$/, '');
      if (args[2] === 'has-session') return r(sessions.has(target()) ? 0 : 1, '', 'no server running\n');
      if (args[2] === 'new-session') {
        sessions.add(args[args.indexOf('-s') + 1]);
        return r(0);
      }
      if (args[2] === 'list-sessions') return sessions.size ? r(0, [...sessions].map((s) => `${s}\n`).join('')) : r(1, '', `no server running on /tmp/tmux-1000/${socket}\n`);
      if (args[2] === 'list-windows') return sessions.has(target()) ? r(0, `${Math.floor(NOW.getTime() / 1000)} 0\n`) : r(1, '', "can't find session\n");
      if (args[2] === 'capture-pane') return r(0, '● working on the next car\n');
      if (args[2] === 'list-panes') return r(0, '4242\n');
    }
    throw new Error(`unexpected call: ${cmd} ${args.join(' ')}`);
  };
  d.tick = () =>
    tick({
      c: d.c,
      run: d.run,
      notify: (msg) => (d.notices.push(msg), true),
      sleep: () => {},
      now: NOW,
      repo: () => NO_REPO,
      journal: () => {},
    });
  return d;
}

test("two dispatchers on one machine: neither reads the other's lock, session or beat", () => {
  const m = machine();
  try {
    const first = dispatcher(m);
    // #1415: this repository's product file names its trains; the other deployment goes by its own name.
    const other = dispatcher(m, { deployment: D, env: { RT_SYSTEM_NAME: D } });
    assert.match(first.tick(), /\| STARTED #708 on 🟢: tmux train-708, the lock taken, #708 running;/);
    assert.match(other.tick(), /\| STARTED #708 on 🟢: tmux train-708, the lock taken, #708 running;/, "The first deployment's lock and its live #708 hold nothing of the other's");
    const ratioLock = JSON.parse(fs.readFileSync(path.join(m.home, '.rational-trains', 'dispatch-lock.json'), 'utf8'));
    const otherLock = JSON.parse(fs.readFileSync(path.join(m.home, '.rational-trains', DEPLOYMENTS_DIR, D, 'dispatch-lock.json'), 'utf8'));
    assert.deepEqual([ratioLock.train, ratioLock.socket], [708, 'rt-trains']);
    assert.deepEqual([otherLock.train, otherLock.socket], [708, `rt-trains-${D}`]);
    assert.deepEqual([...m.servers.get('rt-trains')], ['train-708']);
    assert.deepEqual([...m.servers.get(`rt-trains-${D}`)], ['train-708']);
    const starts = m.calls.filter((x) => x.call[3] === 'new-session');
    assert.deepEqual(
      starts.map((x) => [x.who, x.call[2], x.call[x.call.indexOf('--remote-control') + 1]]),
      [
        [null, 'rt-trains', '🚅 #708'],
        [D, `rt-trains-${D}`, `🚅 #708 ${D}`],
      ],
    );
    assert.match(other.comments[0][1], new RegExp(`\\(\`tmux -L rt-trains-${D} attach -t train-708\`\\), Remote Control "🚅 #708 ${D}"`));
    assert.match(first.comments[0][1], /\(`tmux -L rt-trains attach -t train-708`\), Remote Control "🚅 #708"/);
    assert.ok(
      m.calls.every((x) => x.call[0] !== 'TMUX' || socketsOf(x.who).includes(x.call[2])),
      "every tmux call on its own deployment's sockets, the old name's (#494) among them",
    );

    const otherBeat = heartbeatFile(708, other.c.beatDir);
    fs.mkdirSync(path.dirname(otherBeat), { recursive: true });
    fs.writeFileSync(otherBeat, JSON.stringify({ train: 708, at: NOW.toISOString(), line: 'the other deployment beats', inProgress: [{ car: 34 }] }));
    m.servers.get('rt-trains').delete('train-708');
    first.signal = RED;
    other.signal = RED;
    const stale = first.tick();
    assert.match(stale, /STALE lock #708: #708 is running but tmux train-708 is gone/, "the other's live train-708 is on another server");
    assert.match(first.comments.at(-1)[1], /No heartbeat of this run of #708 is on record/, "the other's fresh beat is not the first deployment's conductor");
    assert.doesNotMatch(first.comments.at(-1)[1], /the other deployment beats/);
    assert.match(other.tick(), /#708 is running, its conductor alive \(tmux train-708\): the lock holds/);
    assert.equal(readBeat(708, { dir: first.c.beatDir }), null);
    assert.equal(readBeat(708, { dir: other.c.beatDir })?.line, 'the other deployment beats');

    const ask = (deployment, dir) => conductorOf(708, { now: NOW, dir, deployment, run: (cmd, args, opts) => (deployment ? other : first).run(cmd, args, opts), tmux: 'TMUX' });
    assert.equal(ask(null, first.c.beatDir).alive, false);
    assert.equal(ask(D, other.c.beatDir).alive, true);
    assert.equal(conductorOf(708, { now: NOW, deployment: 'Bad Name', run: () => assert.fail('tmux asked under a refused name') }).alive, null);

    m.servers.get('rt-trains').add('train-699');
    assert.deepEqual(conductorSessions(first.c, first.run), [699]);
    assert.deepEqual(conductorSessions(other.c, other.run), [708]);
  } finally {
    m.done();
  }
});

test("each deployment's watchdog reads its own beats, and the first deployment's reads the root as before", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watchdog-1636-'));
  try {
    const home = path.join(dir, 'home');
    const copy = path.join(dir, 'lib', 'rt-train', 'watchdog.mjs');
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.copyFileSync(path.join(RT, 'train/watchdog.mjs'), copy);
    const old = new Date(Date.now() - 90 * 60_000).toISOString();
    const beat = (folder, train) => {
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, `heartbeat-${train}.json`), JSON.stringify({ train, at: old, line: `beat of #${train}`, inProgress: [{ car: train + 1 }] }));
    };
    beat(path.join(home, '.rational-trains'), 708);
    beat(path.join(home, '.rational-trains', DEPLOYMENTS_DIR, D), 12);
    const run = (env) => spawnSync(process.execPath, [copy, '--dry-run'], { env: { PATH: process.env.PATH, HOME: home, ...env }, encoding: 'utf8' });
    const first = run({});
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /^== #708 \(dry run\): Watchdog: no heartbeat from train #708's conductor/m);
    assert.doesNotMatch(first.stdout, /#12/);
    const second = run({ RT_DEPLOYMENT: D });
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /^== #12 \(dry run\): Watchdog: no heartbeat from train #12's conductor/m);
    assert.doesNotMatch(second.stdout, /#708/);
    const bad = run({ RT_DEPLOYMENT: '../..' });
    assert.equal(bad.status, 1);
    assert.equal(bad.stdout, '');
    assert.match(bad.stderr, /^watchdog: RT_DEPLOYMENT is not a deployment's short name: .*; nothing read$/m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the watchdog's units: a named instance per deployment, the first deployment's unit untouched", () => {
  const dir = path.join(RT, 'train/systemd');
  const files = fs.readdirSync(dir).sort();
  assert.deepEqual(files, ['rt-factory-center.service', 'rt-train-watchdog.service', 'rt-train-watchdog.timer', 'rt-train-watchdog@.service', 'rt-train-watchdog@.timer']);
  assert.deepEqual(
    files.filter((f) => f.startsWith('rt-train-watchdog.')),
    ['rt-train-watchdog.service', 'rt-train-watchdog.timer'],
    "The first deployment's `cp …/rt-train-watchdog.*` copies its own two",
  );
  const firstUnit = fs.readFileSync(path.join(dir, 'rt-train-watchdog.service'), 'utf8');
  assert.doesNotMatch(firstUnit, /RT_DEPLOYMENT/);
  assert.match(firstUnit, /^ExecStart=%h\/\.local\/lib\/rt-train\/watchdog\.sh --stale-min 30$/m);
  const unit = fs.readFileSync(path.join(dir, 'rt-train-watchdog@.service'), 'utf8');
  assert.match(unit, /^Environment=RT_DEPLOYMENT=%i$/m);
  assert.match(unit, /^Environment=WATCHDOG_NOTIFY_CMD=%h\/\.local\/lib\/rt-train\/%i\/notify\.sh$/m);
  assert.match(unit, /^ExecStart=%h\/\.local\/lib\/rt-train\/%i\/watchdog\.sh --stale-min 30$/m);
  assert.match(unit, /install -D -m 644 rational-trains\/train\/watchdog\.mjs ~\/\.local\/lib\/rt-train\/<deployment>\/watchdog\.mjs/);
  assert.match(fs.readFileSync(path.join(dir, 'rt-train-watchdog@.timer'), 'utf8'), /^OnUnitActiveSec=10min$/m);
});

const FAKE = `const fs = require('fs');
const path = require('path');
module.exports = (name) => {
  const file = path.join(__dirname, 'world.json');
  const world = JSON.parse(fs.readFileSync(file, 'utf8'));
  const args = process.argv.slice(2);
  let input = '';
  try { input = fs.readFileSync(0, 'utf8'); } catch {}
  fs.appendFileSync(path.join(__dirname, 'calls.jsonl'), JSON.stringify({ name, args }) + '\\n');
  const save = () => fs.writeFileSync(file, JSON.stringify(world));
  const exit = (code, out = '', err = '') => { process.stdout.write(out); process.stderr.write(err); process.exit(code); };
  const server = () => (world.servers[args[1]] = world.servers[args[1]] || []);
  if (name === 'signal' && args[0] === '--set-state') { world.states[args[1]] = args[2]; save(); return exit(0, '== moved\\n'); }
  if (name === 'signal' && args[0] === '--weekly-window') return exit(0, 'default\\n');
  if (name === 'signal') return exit(world.signal[0], world.signal[1]);
  if (name === 'gh' && args[1] === 'view') return exit(0, JSON.stringify({ body: '**State:** ' + world.states[args[2]] + '\\n', url: 'https://github.com/x/issues/1' }));
  if (name === 'gh' && args[1] === 'comment') return exit(0, 'https://github.com/x/issues/1#issuecomment-1\\n');
  if (name === 'tmux' && args[2] === 'has-session') return exit(server().includes(args[4].replace(/^=/, '')) ? 0 : 1, '', 'no server running\\n');
  if (name === 'tmux' && args[2] === 'new-session') { server().push(args[args.indexOf('-s') + 1]); save(); return exit(0); }
  if (name === 'tmux' && args[2] === 'list-sessions') return server().length ? exit(0, server().map((s) => s + '\\n').join('')) : exit(1, '', 'no server running on /tmp/tmux-1000/' + args[1] + '\\n');
  if (name === 'crontab' && args[0] === '-l') return exit(0, world.crontab);
  if (name === 'crontab' && args[0] === '-') { world.crontab = input; save(); return exit(0); }
  exit(2, '', 'a call no stand-in expects: ' + name + ' ' + args.join(' ') + '\\n');
};
`;

test("a second deployment under cron, beside the first deployment's: install, tick, status, uninstall, a refused name", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-1636-'));
  try {
    const home = path.join(tmp, 'home');
    const primary = path.join(tmp, 'solution', 'delivery');
    const origin = path.join(tmp, 'origin.git');
    const bin = path.join(tmp, 'bin');
    for (const d of [home, primary, bin]) fs.mkdirSync(d, { recursive: true });
    stubsInto(path.join(home, '.local/bin'));
    const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    execFileSync('git', ['init', '-q', '--bare', origin]);
    git(primary, 'init', '-q', '-b', 'main');
    copySystem(path.join(primary, 'rational-trains'), { skip: (rel) => rel === 'cloud-reviewer/test' });
    standInActivation(path.join(primary, 'rational-trains'));
    fs.chmodSync(path.join(primary, 'rational-trains/train/dispatch.sh'), 0o755);
    fs.writeFileSync(path.join(primary, '.gitignore'), 'rational-trains.env\n');
    const names = `${Object.entries(NAMES_ENV)
      .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
      .join('\n')}\n`;
    fs.writeFileSync(path.join(primary, 'rational-trains.env'), `${names}RT_DEPLOYMENT=${D}\n`);
    git(primary, 'add', '-A');
    git(primary, 'commit', '-qm', 'base');
    git(primary, 'remote', 'add', 'origin', origin);
    git(primary, 'push', '-q', 'origin', 'main');
    fs.writeFileSync(path.join(bin, 'fake.cjs'), FAKE);
    for (const name of ['signal', 'gh', 'tmux', 'crontab', 'claude']) fs.writeFileSync(path.join(bin, name), `#!${process.execPath}\nrequire(${JSON.stringify(path.join(bin, 'fake.cjs'))})(${JSON.stringify(name)});\n`, { mode: 0o755 });
    const ratioLine = `4-59/20 * * * * ${path.join(tmp, 'solution', 'rt-dispatcher')}/rational-trains/train/dispatch.sh --tick >> ${home}/.claude/logs/dispatcher.cron.log 2>&1  # #706 train dispatcher`;
    const setWorld = (value) => fs.writeFileSync(path.join(bin, 'world.json'), JSON.stringify(value));
    const world = () => JSON.parse(fs.readFileSync(path.join(bin, 'world.json'), 'utf8'));
    const calls = () => fs.readFileSync(path.join(bin, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const env = { HOME: home, LOGNAME: 'test', SHELL: '/bin/sh', PATH: '/usr/bin:/bin', DISPATCH_SIGNAL: path.join(bin, 'signal'), DISPATCH_GH: path.join(bin, 'gh'), DISPATCH_TMUX: path.join(bin, 'tmux'), DISPATCH_CLAUDE: path.join(bin, 'claude'), DISPATCH_CRONTAB: path.join(bin, 'crontab'), DISPATCH_START_CHECK_MS: '0' };
    const script = (where, ...args) => spawnSync(path.join(where, 'rational-trains/train/dispatch.sh'), args, { env, encoding: 'utf8', timeout: 60_000 });
    const wt = path.join(tmp, 'solution', `rt-dispatcher-${D}`);
    const own = path.join(home, '.rational-trains', DEPLOYMENTS_DIR, D);
    const logOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : []);
    setWorld({ signal: GREEN, states: { 708: 'ready' }, servers: { 'rt-trains': ['train-708'] }, crontab: `${REAPER}\n${ratioLine}\n` });

    const installed = script(primary, '--install');
    assert.equal(installed.status, 0, installed.stdout + installed.stderr);
    assert.ok(fs.existsSync(path.join(wt, 'rational-trains/train/dispatch.sh')), 'its own worktree, named');
    const line = `${scheduleOf(D)} ${wt}/rational-trains/train/dispatch.sh --tick >> ${home}/.claude/logs/dispatcher-${D}.cron.log 2>&1  # #706 train dispatcher, deployment ${D}`;
    assert.equal(world().crontab, `${REAPER}\n${ratioLine}\n${line}\n`, "The first deployment's line and the reaper, byte for byte");

    const ticked = spawnSync('/bin/sh', ['-c', line.split(' ').slice(5).join(' ')], { env, encoding: 'utf8', timeout: 60_000 });
    assert.equal(ticked.status, 0, logOf(path.join(home, `.claude/logs/dispatcher-${D}.cron.log`)).join('\n'));
    assert.match(logOf(path.join(home, `.claude/logs/dispatcher-${D}.log`)).at(-1), /\| #708 \| 🟢 \| green: .* \| STARTED #708 on 🟢: tmux train-708, the lock taken, #708 running on release \d+(?:\.\d+){2,3};/);
    assert.ok(fs.existsSync(path.join(own, 'dispatch-tick.lock')), "the shell's tick lock in its own folder");
    assert.ok(fs.existsSync(path.join(own, 'dispatch-lock.json')));
    for (const theirs of ['.claude/logs/dispatcher.log', '.rational-trains/dispatch-lock.json', '.rational-trains/dispatch-tick.lock']) assert.equal(fs.existsSync(path.join(home, theirs)), false, theirs);
    const start = calls().find((c) => c.name === 'tmux' && c.args[2] === 'new-session');
    assert.deepEqual(start.args.slice(0, 6), ['-L', `rt-trains-${D}`, 'new-session', '-d', '-s', 'train-708']);
    assert.deepEqual(world().servers, { 'rt-trains': ['train-708'], [`rt-trains-${D}`]: ['train-708'] });

    assert.match(script(wt, '--status').stdout, new RegExp(`^== installed: ${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\n`));
    assert.equal(script(wt, '--uninstall').status, 0);
    assert.equal(world().crontab, `${REAPER}\n${ratioLine}\n`, "its uninstall leaves the first deployment's line");

    fs.writeFileSync(path.join(primary, 'rational-trains.env'), `${names}RT_DEPLOYMENT=Not-A-Name\n`);
    const before = calls().length;
    const refused = script(wt, '--tick');
    assert.equal(refused.status, 1);
    assert.match(refused.stdout, /\| - \| - \| - \| refused: this deployment's name could not be read \(node \S+files\.mjs --deployment says why\): nothing run$/m);
    assert.equal(calls().length, before, 'nothing ran');

    fs.writeFileSync(path.join(primary, 'rational-trains.env'), `${names}RT_DEPLOYMENTS=on\n`);
    const asked = spawnSync(process.execPath, [path.join(primary, 'rational-trains/lib/files.mjs'), '--deployment'], { env, encoding: 'utf8' });
    assert.equal(asked.status, UNREADABLE, asked.stderr);
    assert.match(asked.stderr, /RT_DEPLOYMENTS, which no tool reads.*RT_DEPLOYMENT\b/, "the hint names RT_DEPLOYMENT, and it is still not the name's refusal (Sonnet, round 2)");
    const ratioWt = path.join(tmp, 'solution', 'rt-dispatcher');
    git(primary, 'worktree', 'add', '--detach', ratioWt, 'origin/main');
    fs.writeFileSync(path.join(primary, 'rational-trains/train/later.txt'), 'later\n');
    git(primary, 'add', '-A');
    git(primary, 'commit', '-qm', 'later');
    git(primary, 'push', '-q', 'origin', 'main');
    script(ratioWt, '--tick');
    assert.equal(git(ratioWt, 'rev-parse', 'HEAD'), git(primary, 'rev-parse', 'origin/main'), 'moved to origin/main, where the line would be known');
    assert.deepEqual(activations(home).at(-1), { caller: 'tick', wt: ratioWt, deployment: null }, "activated under the first deployment's names, never its loader's refusal (#934)");
    assert.doesNotMatch(logOf(path.join(home, '.claude/logs/dispatcher.log')).at(-1), /refused/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

const TWO = 'main=~/.claude,family=~/.claude-family';
const signIn = (home, folder) => {
  fs.mkdirSync(path.join(home, folder), { recursive: true });
  fs.writeFileSync(path.join(home, folder, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: `stand-in-${folder}` } }));
};
const as = ([status, stdout]) => ({ status, stdout, stderr: '', error: null });

test('#1778 main under its weekly reserve, family above: the train starts on family, and its gate reads family', () => {
  const h = gateHome();
  const m = { home: h.home, servers: new Map(), calls: [], done: h.done };
  try {
    const family = accountDir(h, 'family');
    writeReading(h.cache, { ageS: 5, five: 80, week: 3 });
    const whole = JSON.parse(fs.readFileSync(h.cache, 'utf8'));
    fs.writeFileSync(h.cache, JSON.stringify({ ...whole, accounts: { [family]: { ...whole, five_hour: { left: 50, resets_at: 'x' }, seven_day: { left: 60, resets_at: 'y' } } } }));
    const live = gateEnv(h, { url: 'http://127.0.0.1:9/api/oauth/usage' }, { RT_CLAUDE_ACCOUNTS: TWO, RT_QUALITY_OFF: '1' });
    const gate = (env = {}) => spawnSync('bash', [path.join(RT, 'train/gate.sh'), '--check'], { env: { ...live, ...env }, encoding: 'utf8', timeout: 60_000 }).stdout;
    assert.match(gate(), /^GATE: WAIT .*weekly/m, "main's own gate would hold the train");
    const d = dispatcher(m, { env: { RT_CLAUDE_ACCOUNTS: TWO } });
    const gated = [];
    d.signal = (opts) => {
      gated.push(gate(opts.env));
      return as(/^GATE: GO$/m.test(gated.at(-1)) ? GREEN : RED);
    };
    const stood = d.run;
    d.run = (cmd, args, opts = {}) => (cmd === process.execPath ? (m.calls.push({ call: [cmd, ...args], env: opts.env }), spawnSync(cmd, args, { env: { ...live, ...opts.env }, encoding: 'utf8', timeout: 60_000 })) : stood(cmd, args, opts));
    const line = d.tick();
    assert.match(line, /\| STARTED #708 on 🟢: tmux train-708, the lock taken, #708 running; Claude access: subscription; on the Claude account family \(the most weekly window left \(main: 5-hour 80% left, weekly 3% left; family: 5-hour 50% left, weekly 60% left\)\)/);
    assert.match(gated[0], /usage account: family \(CLAUDE_CONFIG_DIR/, "the signal's gate read family's windows");
    assert.match(gated[0], /^GATE: GO$/m);
    const started = m.calls.find((x) => x.call[3] === 'new-session').call;
    assert.ok(started.includes(`CLAUDE_CONFIG_DIR=${family}`), started.join(' '));
    assert.ok(started.indexOf(`CLAUDE_CONFIG_DIR=${family}`) < started.indexOf('/home/x/.local/bin/claude'), "set through env, after the login shell's profile");
    assert.match(d.comments[0][1], /On the Claude account `family` \(the most weekly window left .*#1778\); a conductor resumed by hand runs on it: `CLAUDE_CONFIG_DIR=~\/\.claude-family claude`\./);
    assert.ok(!d.comments[0][1].includes(h.home), 'the name and ~, never the home path');
    assert.match(d.notices[0], /, Claude account family\)\. Watch: /);
    assert.equal(JSON.parse(fs.readFileSync(filesOf(d.c).lock, 'utf8')).account, 'family');
  } finally {
    m.done();
  }
});

test("#1778 one account as before; a train's line wins; an unknown or unsigned account starts nothing, said once", () => {
  const each = (o, body) => {
    const m = machine();
    signIn(m.home, '.claude');
    signIn(m.home, '.claude-family');
    return { m, d: dispatcher(m, { body, usage: 'family\nmain: 5-hour 50% left, weekly 5% left\nfamily: 5-hour 50% left, weekly 70% left\n', ...o }) };
  };
  const one = each({}, '');
  try {
    assert.match(one.d.tick(), /\| STARTED #708 on 🟢: tmux train-708, the lock taken, #708 running;/);
    assert.ok(!one.m.calls.some((x) => String(x.call[1]).endsWith('/usage.mjs') || x.env?.CLAUDE_CONFIG_DIR), 'no account read or set');
    assert.ok(!one.m.calls.find((x) => x.call[3] === 'new-session').call.some((a) => String(a).startsWith('CLAUDE_CONFIG_DIR=')));
    assert.doesNotMatch(one.d.comments[0][1], /Claude account/);
    assert.equal(JSON.parse(fs.readFileSync(filesOf(one.d.c).lock, 'utf8')).account, undefined);
  } finally {
    one.m.done();
  }

  const THREE = { env: { RT_CLAUDE_ACCOUNTS: `${TWO},work=~/.claude-work` } };
  const named = each({ ...THREE, gate: 'GATE: WAIT (<10% of the weekly window left)' }, '**Claude account:** main\n');
  try {
    assert.match(named.d.tick(), /not started: the gate for #708's account `main` says GATE: WAIT \(<10% of the weekly window left\)/);
    assert.equal(named.d.comments.length, 0, 'a WAIT is the next tick, not a report');
    assert.equal(named.m.calls.find((x) => String(x.call[1]).endsWith('/usage.mjs')).env.RT_CLAUDE_ACCOUNTS, `main=${named.m.home}/.claude,family=${named.m.home}/.claude-family`, 'work, with no credentials, is never offered');
    assert.equal(named.m.calls.find((x) => x.call[0] === 'SIGNAL' && x.call[1] === '--post').env.CLAUDE_CONFIG_DIR, `${named.m.home}/.claude-family`, "the signal's gate reads the choice");
    assert.deepEqual(named.m.calls.find((x) => x.call[0] === 'GATE').call.slice(1), ['--account', 'main']);
    named.d.gate = 'GATE: GO';
    assert.match(named.d.tick(), /STARTED #708 .*on the Claude account main \(#708's \*\*Claude account:\*\* line\)/);
    assert.ok(!named.m.calls.find((x) => x.call[3] === 'new-session').call.some((a) => String(a).startsWith('CLAUDE_CONFIG_DIR=')), "main is the home's ~/.claude: no variable, as before");
    assert.match(named.d.comments[0][1], /On the Claude account `main` \(#708's \*\*Claude account:\*\* line; #1778\); a conductor resumed by hand runs on it: `claude`\. Not signed in, so never chosen: `work`/);
  } finally {
    named.m.done();
  }

  for (const [body, why] of [
    ['**Claude account:** nobody\n', /#708's \*\*Claude account:\*\* line names `nobody`, which RT_CLAUDE_ACCOUNTS does not list \(main, family, work\)/],
    ['**Claude account:** work\n', /#708's \*\*Claude account:\*\* line names `work`, whose folder has no credentials/],
    ['**Claude account:** Family!\n', /#708's \*\*Claude account:\*\* line says `Family!`, which is not allowed/],
  ]) {
    const t = each(THREE, body);
    try {
      assert.match(t.d.tick(), /not started: /);
      t.d.tick();
      assert.equal(t.d.comments.length, 1, `said once: ${body}`);
      assert.match(t.d.comments[0][1], why);
      assert.equal(t.d.states[708], 'ready');
      assert.ok(!fs.existsSync(filesOf(t.d.c).lock), 'nothing locked');
    } finally {
      t.m.done();
    }
  }
});

test('#1848 main red, family green: a train naming family, its weekly window ignored, is green on family and starts there', () => {
  const h = gateHome();
  const m = { home: h.home, servers: new Map(), calls: [], done: h.done };
  try {
    const family = accountDir(h, 'family');
    writeReading(h.cache, { ageS: 5, five: 3, week: 60 });
    const whole = JSON.parse(fs.readFileSync(h.cache, 'utf8'));
    fs.writeFileSync(h.cache, JSON.stringify({ ...whole, accounts: { [family]: { ...whole, five_hour: { left: 50, resets_at: 'x' }, seven_day: { left: 3, resets_at: 'y' } } } }));
    const live = gateEnv(h, { url: 'http://127.0.0.1:9/api/oauth/usage' }, { RT_CLAUDE_ACCOUNTS: TWO, RT_QUALITY_OFF: '1' });
    const lines = '**Claude account:** family\n**Weekly window:** ignored\n';
    assert.equal(runGate({ weeklyIgnored: true, env: live }).go, false, "main's own gate holds the train, its week ignored or not");
    const d = dispatcher(m, { env: { RT_CLAUDE_ACCOUNTS: TWO }, body: lines });
    const asked = [];
    const sixth = [];
    d.signal = (opts) => {
      const env = { ...live, ...opts.env };
      const issue = { number: 708, title: 'Autopilot train: T', state: 'OPEN', body: `**Short name:** T\n**Version:** 0.5.3\n**State:** ready\n${lines}\n## Before the start: Owner's go\n\n- [x] **Authority** as below.\n- [x] **Models** as below.`, subIssues: { nodes: [] } };
      const before = { number: 707, title: 'Autopilot train: S', state: 'CLOSED', body: '**Short name:** S\n**Version:** 0.5.2\n**State:** arrived\n', subIssues: { nodes: [] } };
      const r = signal({ trains: [before, issue].map((x) => trainOf(x)), gate: (o) => (asked.push(o), runGate({ ...o, env })), account: (t) => lineAccount(t.body, t.number, env) });
      sixth.push(r.conditions.find((x) => x.id === '6')?.text);
      return as([EXIT[r.outcome], `${r.line}\n`]);
    };
    const stood = d.run;
    const real = (cmd, args, opts) => (m.calls.push({ call: [cmd, ...args], env: opts.env }), spawnSync(cmd, args, { env: { ...live, ...opts.env }, encoding: 'utf8', timeout: 60_000 }));
    d.run = (cmd, args, opts = {}) => {
      if (cmd === process.execPath) return real(cmd, args, opts);
      if (cmd === 'GATE') return real('bash', [path.join(RT, 'train/gate.sh'), '--check', ...args], opts);
      if (cmd === 'SIGNAL' && args[0] === '--weekly-window') return as([0, 'ignored\n']);
      return stood(cmd, args, opts);
    };
    const line = d.tick();
    assert.deepEqual(asked, [{ weeklyIgnored: true, account: 'family' }], "the signal's gate read family, its week off");
    assert.match(sixth[0], /^the gate on its Claude account family says GO \(the 5-hour window; the weekly window is ignored for #708/);
    assert.match(line, /\| #708 \| 🟢 \| green: .*\| STARTED #708 on 🟢: tmux train-708, the lock taken, #708 running; Claude access: subscription; on the Claude account family \(#708's \*\*Claude account:\*\* line\)/);
    assert.match(m.calls.find((x) => x.call[0] === 'bash').call.join(' '), /gate\.sh --check --account family$/, "the start's own gate read family too");
    const started = m.calls.find((x) => x.call[3] === 'new-session').call;
    assert.ok(started.includes(`CLAUDE_CONFIG_DIR=${family}`), started.join(' '));
    assert.equal(JSON.parse(fs.readFileSync(filesOf(d.c).lock, 'utf8')).account, 'family');
  } finally {
    m.done();
  }
});

test('#1848 the home account chosen: an inherited CLAUDE_CONFIG_DIR reaches neither the signal nor the conductor', () => {
  const m = machine();
  const inherited = process.env.CLAUDE_CONFIG_DIR;
  try {
    signIn(m.home, '.claude');
    signIn(m.home, '.claude-family');
    const family = path.join(m.home, '.claude-family');
    process.env.CLAUDE_CONFIG_DIR = family;
    const d = dispatcher(m, { env: { RT_CLAUDE_ACCOUNTS: TWO }, usage: 'main\nmain: 5-hour 50% left, weekly 70% left\nfamily: 5-hour 50% left, weekly 5% left\n' });
    assert.match(d.tick(), /STARTED #708 .*on the Claude account main \(the most weekly window left/);
    const sig = m.calls.find((x) => x.call[0] === 'SIGNAL' && x.call[1] === '--post').env;
    assert.ok(Object.hasOwn(sig, 'CLAUDE_CONFIG_DIR') && sig.CLAUDE_CONFIG_DIR === undefined, 'named, to be removed');
    const read = ['-e', 'process.stdout.write(process.env.CLAUDE_CONFIG_DIR ?? "unset")'];
    assert.equal(runner(process.execPath, read, { env: sig }).stdout, 'unset', "the signal's child runs without it");
    assert.equal(runner(process.execPath, read, { env: {} }).stdout, family, 'inherited otherwise');
    const started = m.calls.find((x) => x.call[3] === 'new-session').call;
    const at = started.indexOf('env');
    assert.deepEqual(started.slice(at, at + 3), ['env', '-u', 'CLAUDE_CONFIG_DIR'], 'unset first: env takes options before assignments');
    assert.ok(!started.some((a) => String(a).startsWith('CLAUDE_CONFIG_DIR=')));
    const words = started.slice(at + 1, started.indexOf('/home/x/.local/bin/claude'));
    const ran = spawnSync('env', [...words, process.execPath, ...read], { env: { ...process.env, CLAUDE_CONFIG_DIR: family }, encoding: 'utf8' });
    assert.equal(ran.stdout, 'unset', `the conductor's env: ${words.join(' ')}`);
  } finally {
    if (inherited === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = inherited;
    m.done();
  }
});

test("#1778 the heartbeat names its conductor's account where there is a choice", () => {
  const home = '/home/someone';
  assert.equal(accountNow({ HOME: home, RT_CLAUDE_ACCOUNTS: TWO, CLAUDE_CONFIG_DIR: `${home}/.claude-family` }), 'family');
  assert.equal(accountNow({ HOME: home, RT_CLAUDE_ACCOUNTS: TWO }), 'main');
  assert.equal(accountNow({ HOME: home, RT_CLAUDE_ACCOUNTS: 'main=~/.claude-other,family=~/.claude' }), 'family');
  assert.equal(accountNow({ HOME: home, RT_CLAUDE_ACCOUNTS: 'main=~/.claude-a,family=~/.claude-b' }), 'main', 'neither is the home folder: main, as #1777 reads it');
  assert.equal(accountNow({ HOME: home, CLAUDE_CONFIG_DIR: `${home}/.claude-family` }), null, 'one account: nothing to name');
  assert.equal(accountNow({ HOME: home, RT_CLAUDE_ACCOUNTS: 'not a list' }), null);
});
