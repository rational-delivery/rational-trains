// Imported first: the made-up names, before the code it tests.
import { NAMES_ENV, REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { doorbell, doorbellCommand, doorbellFile, DOORBELL_POLL_MS, ringDoorbell, takeRings } from '../../train/doorbell.mjs';
import { closeFinished, config, conductorCommand, configuredRoles, cronLine, doorbellOf, EFFORTS, filesOf, installRefusal, lastSeen, LOOP_MINUTES, loopsOf, parseSignal, pause, promptOf, PROMPT_MINUTES, readTrain, REFUSED_STAGE, resume, ROLE_ENV, ROLES, runTick, staleLine, tick, TICK_FAILED, unlock, withCronLine, withoutCronLine } from '../../train/dispatch.mjs';
import { promptAt, refusalAt } from '../../train/conductor-pane.mjs';
import { watchFile } from '../../train/self-wait-watch.mjs';
import { ERROR_PANE, FOOT, NO_VERDICT_LINE, refusedPane, RESULT_REASON, retriedPane } from './fixtures/refusal-1733.mjs';
import { fakeUsage, gateEnv, gateHome, LIMITED, writeReading } from './fake-usage-endpoint.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { stubsInto } from '../../ci/test/fixtures/stubs.mjs';
import { copySystem } from '../../ci/test/fixtures/product.mjs';
import { pinned, putAll, unlayable } from '../../ci/test/fixtures/laid-release.mjs';
import { activations, standInActivation } from '../../ci/test/fixtures/activation.mjs';
import { stateDir } from '../../lib/files.mjs';
import { writeUi } from '../../train/watch/ui-settings.mjs';
import { questionIn, STATE_FILE } from '../../train/question-wait.mjs';
import { loadSettings, OLD_MACHINE_NAMES } from '../../lib/settings.mjs';
import { COMMENTED, issueSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const root = productRoot();
const DISPATCH = path.join(systemRoot(), 'train/dispatch.sh');
const REAPER = '*/2 * * * * /home/andrei/.claude/scripts/browser-reaper.py >> /home/andrei/.claude/logs/browser-reaper.cron.log 2>&1  # #611 browser reaper';
const NOW = new Date('2026-10-09T18:24:00Z');
const GREEN = [0, "#708 🟢 green: Cart 0.5.3 may start (Owner's go and all six conditions hold)\n"];
const RED = [4, '#698 🔴 red: 1. #708 (Cart 0.5.3) is running\n'];
const AMBULANCE = [3, "#702 🚑 ambulance: Ambulance #1 0.5.8 may start past #708 (Cart 0.5.3)'s red (Owner's go, no train running, the gate says GO)\n"];
const NO_REPO = { head: () => 'c0ffee00'.padEnd(40, '0'), files: () => [], resolve: () => null, version: () => null };
const NO_PLAN = 'plan vs main c0ffee00: no touches, no Baseline line, no Version line';
const lockOf = (train, startedAt = '2026-10-09T16:04:00.000Z') => `${JSON.stringify({ train, session: `train-${train}`, socket: 'rt-trains', light: '🟢', startedAt })}\n`;

// What `ps -A -o pid=,ppid=,etime=,args=` prints under a conductor's pane (pid 4242), with no wait loop.
const CONDUCTOR_PS = ['      1       0  1-01:00:00 /sbin/init', '   4242       1    02:30:00 /home/x/.local/bin/claude --model claude-sonnet-5-5 --effort high', '   4300    4242       50:00 /usr/bin/node /home/x/mcp/server.js'].map((l) => `${l}\n`).join('');

// `silent`: seconds since a session's last output; `tmuxLists`: null as tmux is, else list-sessions' [status, stderr],
// or 'gone'.
// `oldSessions`: on the socket's name before #494, where an older dispatcher started them.
function world({ signal = GREEN, states = { 708: 'ready' }, sessions = [], oldSessions = [], setState = 'ok', tmuxStarts = true, lock = null, silent = {}, windows = {}, attached = [], tmuxLists = null, tmuxKills = true, env = {}, bodies = {} } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-'));
  const w = { home, signal, states: { ...states }, bodies: { ...bodies }, sessions: new Set(sessions), oldSessions: new Set(oldSessions), setState, tmuxStarts, silent: { ...silent }, windows: { ...windows }, attached: new Set(attached), tmuxLists, tmuxKills, calls: [], comments: [], notices: [], commentsOk: true, notifyOk: true, gate: [0, 'GATE: GO\n'], pane: "You've hit your session limit · resets 3pm (Europe/Berlin)\n", panePids: '4242\n', ps: CONDUCTOR_PS };
  w.c = config({ HOME: home, DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_GATE: 'GATE', DISPATCH_PS: 'PS', DISPATCH_CLAUDE: '/home/x/.local/bin/claude', DISPATCH_CRONTAB: 'CRONTAB', DISPATCH_START_CHECK_MS: '0', ...env });
  w.c.startWatchMs = 0;
  w.f = filesOf(w.c);
  const r = (status, stdout = '', stderr = '') => ({ status, stdout, stderr, error: null });
  // As tmux 3.4 answers (checked on a server of its own): a name a line, or exit 1 with no server.
  const listSessions = (on, socket) => {
    if (w.tmuxLists === 'throws') throw new Error('a fault nobody foresaw\nat somewhere');
    if (w.tmuxLists === 'gone') return { status: null, stdout: '', stderr: '', error: 'spawnSync TMUX ENOENT' };
    if (w.tmuxLists) return r(w.tmuxLists[0], '', w.tmuxLists[1]);
    return on.size ? r(0, [...on].map((s) => `${s}\n`).join('')) : r(1, '', `no server running on /tmp/tmux-1000/${socket}\n`);
  };
  // One line a window: the time of its last output, then the clients attached to the session.
  const listWindows = (on, name) => {
    if (!on.has(name) || w.windows[name] === null) return r(1, '', `can't find session: ${name}\n`);
    return r(0, w.windows[name] ?? `${NOW.getTime() / 1000 - (w.silent[name] ?? 0)} ${w.attached.has(name) ? 1 : 0}\n`);
  };
  const gate = (env) => {
    w.gateEnv = env ?? null;
    if (!w.realGate) return r(w.gate[0], w.gate[1]);
    const g = spawnSync('bash', [path.join(systemRoot(), 'train/gate.sh'), '--check'], { env: { ...w.realGate, ...(env ?? {}) }, encoding: 'utf8', timeout: 60_000 });
    w.gateRuns = [...(w.gateRuns ?? []), g.stdout];
    return r(g.status, g.stdout, g.stderr);
  };
  w.run = (cmd, args, opts = {}) => {
    w.calls.push([cmd, ...args].join(' '));
    if (cmd === 'SIGNAL' && args[0] === '--weekly-window') return r(0, `${w.weekly ?? 'default'}\n`);
    if (cmd === 'SIGNAL' && args[0] === '--set-state') {
      if (w.setState === 'fails') return r(1, `== #${args[1]} not moved: boom\n`);
      w.states[args[1]] = args[2];
      return w.setState === 'board fails' ? r(1, `== #${args[1]}: the State line moved, the board did not (boom); the journal written\n`) : r(0, `== #${args[1]}: ready -> ${args[2]}\n`);
    }
    if (cmd === 'SIGNAL') {
      w.duringSignal?.();
      return r(w.signal[0], w.signal[1]);
    }
    if (cmd === 'GH' && args[1] === 'view') return w.states[args[2]] === undefined ? r(1, '', 'GraphQL: Could not resolve to an issue\n') : r(0, issueSaid(`**Short name:** T\n**State:** ${w.states[args[2]]}\n${w.bodies[args[2]] ?? ''}`));
    if (cmd === 'GH' && args[1] === 'comment') {
      if (!w.commentsOk) return r(1, '', 'HTTP 502');
      w.comments.push([Number(args[2]), opts.input]);
      return r(0, COMMENTED);
    }
    const on = cmd === 'TMUX' && args[1] === OLD_MACHINE_NAMES.socket ? w.oldSessions : w.sessions;
    if (cmd === 'TMUX' && args[2] === 'has-session') return r(on.has(args[4].replace(/^=/, '')) ? 0 : 1, '', 'no server running');
    if (cmd === 'TMUX' && args[2] === 'new-session') {
      if (!w.tmuxStarts) return r(1, '', 'no server: boom');
      w.sessions.add(args[args.indexOf('-s') + 1]);
      return r(0);
    }
    if (cmd === 'TMUX' && args[2] === 'list-sessions') return listSessions(on, args[1]);
    if (cmd === 'TMUX' && args[2] === 'list-windows') return listWindows(on, args[4].replace(/^=/, ''));
    if (cmd === 'GATE') return gate(opts.env);
    if (cmd === 'TMUX' && args[2] === 'list-panes') return w.panePids === null ? r(1, '', "can't find session: train-708\n") : r(0, w.panePids);
    if (cmd === 'PS') return w.ps === null ? r(1, '', 'ps: boom\n') : r(0, w.ps);
    if (cmd === 'TMUX' && args[2] === 'capture-pane') {
      if (w.pane === 'throws') throw new Error('a pane nobody foresaw\nat somewhere');
      return w.pane === null ? r(1, '', "can't find pane: train-708\n") : r(0, w.pane);
    }
    if (cmd === 'TMUX' && args[2] === 'send-keys') {
      w.onKeys?.(args.slice(5));
      return r(w.keysFail ? 1 : 0, '', w.keysFail ? 'no current client\n' : '');
    }
    if (cmd === 'TMUX' && args[2] === 'kill-session') {
      if (!w.tmuxKills) return r(1, '', 'server exited unexpectedly\n');
      on.delete(args[4].replace(/^=/, ''));
      return r(0);
    }
    throw new Error(`unexpected call: ${cmd} ${args.join(' ')}`);
  };
  w.notify = (m) => {
    w.notices.push(m);
    return w.notifyOk;
  };
  w.rows = [];
  w.tick = (over = {}) => tick({ c: w.c, run: w.run, notify: w.notify, sleep: () => {}, now: NOW, repo: () => NO_REPO, journal: (row) => w.rows.push(row), ...over });
  w.log = () => (fs.existsSync(w.c.log) ? fs.readFileSync(w.c.log, 'utf8').trim().split('\n') : []);
  w.lock = () => (fs.existsSync(w.f.lock) ? JSON.parse(fs.readFileSync(w.f.lock, 'utf8')) : null);
  w.started = () => w.calls.filter((c) => c.includes(' new-session ')).length;
  w.closes = () => w.calls.filter((c) => /kill-(session|server)/.test(c));
  w.done = () => fs.rmSync(home, { recursive: true, force: true });
  if (lock) {
    fs.mkdirSync(w.c.stateDir, { recursive: true });
    fs.writeFileSync(w.f.lock, lock);
  }
  return w;
}

test('#708 starts on green: the lock, its state, the tmux session, one comment and one log line', () => {
  const w = world();
  try {
    const line = w.tick();
    assert.equal(w.calls[0], 'SIGNAL --post', 'every tick posts the signal');
    const at = (s) => w.calls.findIndex((c) => c.startsWith(s));
    assert.ok(at('GH issue view 708') < at('TMUX -L rt-trains has-session -t =train-708'));
    assert.ok(at('TMUX -L rt-trains has-session') < at('SIGNAL --set-state 708 running'));
    assert.ok(at('SIGNAL --set-state 708 running') < at('TMUX -L rt-trains new-session'));
    assert.ok(at('TMUX -L rt-trains new-session') < at('GH issue comment 708'));
    const args = conductorCommand(w.c, 708, '🟢', w.c.roles, NO_REPO.head());
    assert.match(args.at(-1), / The plan \(#1070\): the dispatcher checked it against origin\/main at c0ffee0{34}, and its start comment on #708 says what went stale; cut the train branch from exactly that commit, and resolve what the comment lists before the first car\.$/);
    assert.doesNotMatch(conductorCommand(w.c, 708, '🟢').at(-1), /#1070/, 'no commit, no sentence');
    assert.deepEqual(args.slice(0, -1), ['-L', 'rt-trains', 'new-session', '-d', '-s', 'train-708', '-x', '200', '-y', '50', '-c', '/repo/primary', 'bash', '-lc', 'exec "$0" "$@"', 'env', '-u', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_SUBAGENT_MODEL=claude-opus-5-6', 'CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false', `GH_REPO=${REPO}`, '/home/x/.local/bin/claude', '--model', 'claude-sonnet-5-6', '--effort', 'high', '--remote-control', '🚅 #708', '-n', '🚅 #708 conductor', '--permission-mode', 'auto']);
    assert.match(args.at(-1), /^стартуй #708\. Started by the dispatcher on 🟢 .*: first send the owner a push notification "#708 started on green", then read #708\. The roles \(#832\): /);
    const named = conductorCommand(w.c, 708, '🟢', w.c.roles, NO_REPO.head(), null, null, w.lock().recovery.session);
    assert.ok(w.calls.includes(`TMUX ${named.join(' ')}`), 'tmux got exactly that, its Claude session named (#2257)');
    assert.deepEqual({ ...w.lock(), remote: w.lock().remote?.label, recovery: w.lock().recovery?.v }, { train: 708, session: 'train-708', socket: 'rt-trains', light: '🟢', startedAt: '2026-10-09T18:24:00.000Z', remote: 'Remote Control "🚅 #708"', recovery: 1 });
    assert.equal(w.states[708], 'running');
    assert.equal(w.comments.length, 1);
    assert.equal(w.comments[0][0], 708);
    assert.match(w.comments[0][1], /^🚦 \*\*Started by the dispatcher\*\* at 2026-10-09 18:24 UTC on 🟢: tmux `train-708` \(`tmux -L rt-trains attach -t train-708`\)/);
    const watch = `RT_DEPLOYMENT= ${path.join('/repo/rt-dispatcher', systemPrefix(), 'train/watch/train-watch')} 708`;
    const leave = 'leave with Ctrl+b, then d; Ctrl+C interrupts the conductor';
    assert.deepEqual(w.notices, [`#708 started on green: the dispatcher started its conductor at 2026-10-09 18:24 UTC (tmux train-708, Remote Control "🚅 #708"). Watch: ${watch}. Attach: tmux -L rt-trains attach -t train-708 (${leave}).`]);
    assert.ok(w.comments[0][1].includes(`**To watch it** (it only reads): \`${watch}\`. To type into its conductor: \`tmux -L rt-trains attach -t train-708\` (${leave}).`), 'the start comment names the command to watch it (#111)');
    assert.match(w.comments[0][1], /The dispatcher pushed the start notice to the owner \(#732\); the conductor's own push, which its prompt asks for, is the second try\./);
    assert.deepEqual(w.log(), [line]);
    assert.match(line, /^2026-10-09T18:24:00Z \| #708 \| 🟢 \| green: Cart 0\.5\.3 may start \(Owner's go and all six conditions hold\) \| STARTED #708 on 🟢: tmux train-708, the lock taken, #708 running; Claude access: subscription; plan vs main c0ffee00: no touches, no Baseline line, no Version line$/);

    w.signal = RED;
    const next = w.tick();
    assert.equal(w.started(), 1);
    assert.match(next, / \| #698 \| 🔴 \| red: 1\. #708 \(Cart 0\.5\.3\) is running \| #708 is running, its conductor alive \(tmux train-708\): the lock holds$/);
    assert.equal(w.log().length, 2, 'one line per tick');
    assert.equal(w.notices.length, 1, 'one start notice per start, none per tick');
  } finally {
    w.done();
  }
});

test('#732 the dispatcher sends the start notice itself, once per start, and a dead channel holds nothing', () => {
  const w = world();
  try {
    w.notifyOk = false;
    const line = w.tick();
    assert.match(line, /\| STARTED #708 on 🟢: tmux train-708, the lock taken, #708 running; Claude access: subscription; the start notice reached no push channel \(the conductor's own push is the only try\); plan vs main c0ffee00: no touches, no Baseline line, no Version line$/);
    assert.equal(w.notices.length, 1);
    assert.match(w.notices[0], /^#708 started on green: /);
    assert.equal(w.lock().train, 708, 'the start stands');
    assert.match(w.comments[0][1], /The start notice reached no push channel \(#732\): the conductor's own push, which its prompt asks for, is the only try\./);
    assert.match(conductorCommand(w.c, 708, '🟢').at(-1), /first send the owner a push notification "#708 started on green"/);
    w.notifyOk = true;
    w.signal = RED;
    w.tick();
    w.tick();
    assert.equal(w.notices.length, 1, 'a notice no channel took is not sent again: the start is over');
  } finally {
    w.done();
  }
});

// protects: push off is named off, never "reached no channel", and a failed comment alone is what retries (#597)
test('#597 with no push channel the dispatcher says off, not a failed delivery', () => {
  const w = world();
  try {
    w.notifyOk = null;
    assert.match(w.tick(), /; the start notice: no push channel: off, or held by the notifications level; plan vs main/);
    assert.match(w.comments[0][1], /The start notice was not pushed: no push channel: off, or held by the notifications level \(#597\)\./);
  } finally {
    w.done();
  }
  const quiet = world({ signal: RED, states: { 708: 'running' }, lock: lockOf(708) });
  try {
    quiet.commentsOk = false;
    quiet.notifyOk = null;
    assert.match(quiet.tick(), /reported nowhere \(no channel took it, no push channel: off, or held by the notifications level; the next tick tries again\)/);
    quiet.commentsOk = true;
    assert.match(quiet.tick(), /; reported; not replaced$/, 'the comment, tried again, is taken');
  } finally {
    quiet.done();
  }
});

test('never a draft, never twice, never on a line that disagrees with its exit code', () => {
  assert.deepEqual(parseSignal(...GREEN), { outcome: 'green', train: 708, light: '🟢', reason: "green: Cart 0.5.3 may start (Owner's go and all six conditions hold)" });
  assert.equal(parseSignal(...AMBULANCE).outcome, 'ambulance');
  assert.equal(parseSignal(...AMBULANCE).train, 702);
  assert.equal(parseSignal(...RED).outcome, 'red');
  assert.equal(parseSignal(5, 'idle: no ready train (the last train, #708 (Cart 0.5.3), has arrived)\n').outcome, 'idle');
  assert.equal(parseSignal(1, 'signal unreadable: the board could not be read\n').outcome, 'error');
  for (const [status, out] of [[0, ''], [0, RED[1]], [4, GREEN[1]], [3, GREEN[1]], [0, GREEN[1] + GREEN[1]], [64, 'usage: signal.mjs\n'], [null, ''], [0, '#708 🔴 green: x\n']]) {
    assert.equal(parseSignal(status, out).outcome, 'inconsistent', `exit ${status} with ${JSON.stringify(out)}`);
  }

  const cases = [
    [{ states: { 708: 'draft' } }, /\| not started: #708 reads draft, not ready$/],
    [{ states: { 708: 'running' } }, /\| not started: #708 reads running, not ready$/],
    [{ states: {} }, /\| not started: #708 reads unreadable, not ready$/],
    [{ sessions: ['train-708'] }, /\| not started: tmux train-708 is already open \(a conductor is never started twice\)$/],
    [{ signal: [0, ''] }, /^\S+ \| - \| \? \| exit 0 with 0 lines: no line \| nothing to start$/],
    [{ signal: [0, RED[1]] }, /\| - \| \? \| the line and exit 0 disagree: #698 🔴 red: .* \| nothing to start$/],
    [{ signal: [4, GREEN[1]] }, /\| - \| \? \| the line and exit 4 disagree: .* \| nothing to start$/],
    [{ signal: [5, 'idle: no ready train\n'] }, /\| - \| idle \| idle: no ready train \| nothing to start$/],
    [{ signal: [1, 'signal unreadable: GraphQL down\n'] }, /\| - \| \? \| signal unreadable: GraphQL down \| nothing to start$/],
  ];
  for (const [over, expected] of cases) {
    const w = world(over);
    try {
      assert.match(w.tick(), expected);
      assert.equal(w.started(), 0);
      assert.ok(!w.calls.some((c) => c.includes('--set-state')), 'no state moved');
      assert.equal(w.lock(), null, 'no lock taken');
    } finally {
      w.done();
    }
  }
});

test('a stale lock is reported once and never replaced', () => {
  const w = world({ signal: RED, states: { 708: 'running', 698: 'ready' }, lock: lockOf(708) });
  try {
    assert.match(w.tick(), /\| STALE lock #708: #708 is running but tmux train-708 is gone; reported; not replaced$/);
    assert.equal(w.comments.length, 1);
    assert.equal(w.comments[0][0], 708);
    assert.match(w.comments[0][1], new RegExp(String.raw`^⚠️ \*\*The dispatcher's lock is stale:\*\* #708's conductor .* started 2026-10-09T16:04:00\.000Z\) is gone .*\`${systemPrefix()}train\/dispatch\.sh --unlock\``));
    assert.equal(w.notices.length, 1);
    assert.doesNotMatch(w.notices[0], /\*\*|`/, 'the push gets plain words');
    assert.match(w.tick(), /\| STALE lock #708: .*; reported 2026-10-09T18:24:00\.000Z; not replaced$/);
    assert.equal(w.comments.length, 1, 'once, not once a tick');
    assert.equal(w.notices.length, 1);
    w.signal = [0, '#698 🟢 green: Quality Guard 0.5.4 may start (…)\n'];
    assert.match(w.tick(), /; #698 not started: the lock holds$/);
    assert.equal(w.started(), 0);
    assert.equal(w.lock().train, 708, 'never replaced');
    assert.equal(w.log().length, 3);
  } finally {
    w.done();
  }
  const quiet = world({ signal: RED, states: { 708: 'running' }, lock: lockOf(708) });
  try {
    quiet.commentsOk = false;
    quiet.notifyOk = false;
    assert.match(quiet.tick(), /reported nowhere \(no channel took it; the next tick tries again\)/);
    quiet.notifyOk = true;
    assert.match(quiet.tick(), /; reported; not replaced$/, 'tried again, and taken');
    assert.equal(quiet.notices.length, 2);
  } finally {
    quiet.done();
  }
});

test('#984: the stale lock says when its conductor was last seen, once', () => {
  const w = world({ signal: RED, states: { 708: 'running' }, lock: lockOf(708) });
  try {
    fs.mkdirSync(w.c.stateDir, { recursive: true });
    fs.writeFileSync(path.join(w.c.stateDir, 'heartbeat-708.json'), JSON.stringify({ train: 708, at: '2026-10-09T16:30:00.000Z', line: '2 of 5 done; in progress: #702 (lane 1)' }));
    w.tick();
    const seen = 'last seen at 2026-10-09 16:30 UTC, 114 min ago (its last heartbeat: "2 of 5 done; in progress: #702 (lane 1)")';
    assert.ok(w.comments[0][1].includes(seen), w.comments[0][1]);
    assert.ok(w.notices[0].includes(seen), w.notices[0]);
    w.tick();
    assert.equal(w.notices.length, 1);
    assert.equal(w.comments.length, 1);
    assert.equal(w.log().length, 2);
  } finally {
    w.done();
  }
  for (const beat of [null, { train: 708, at: '2026-10-09T15:00:00.000Z', line: 'an earlier run' }]) {
    const old = world({ signal: RED, states: { 708: 'running' }, lock: lockOf(708) });
    try {
      if (beat) {
        fs.mkdirSync(old.c.stateDir, { recursive: true });
        fs.writeFileSync(path.join(old.c.stateDir, 'heartbeat-708.json'), JSON.stringify(beat));
      }
      old.tick();
      assert.match(old.notices[0], /No heartbeat of this run of #708 is on record, so it was last seen when the lock was taken\./);
      assert.doesNotMatch(old.notices[0], /an earlier run/);
    } finally {
      old.done();
    }
  }
});

const uninstalled = (w) => {
  const run = w.run;
  w.run = (cmd, args, opts) => {
    if (cmd !== 'CRONTAB') return run(cmd, args, opts);
    w.calls.push(`CRONTAB ${args.join(' ')}`);
    return { status: 1, stdout: '', stderr: 'no crontab for test\n', error: null };
  };
  return w;
};

// protects: the train behind an arrived one never starts in the tick that frees the lock, on the release the last one started on (#1781)
test('a train that arrived frees the lock, and the next one waits for the activation of the tick it kicks', () => {
  const waits = (freed, n) => new RegExp(`; #${n} waits for the activation: this tick freed #${freed}'s lock, and no tick kicked: the dispatcher is not installed \\(no crontab line; the owner runs \\S*train/dispatch\\.sh --install\\), so the next tick does \\(#1781\\)$`);
  const w = uninstalled(world({ states: { 707: 'arrived', 708: 'ready' }, sessions: ['train-707'], silent: { 'train-707': 3 * 60 }, lock: lockOf(707) }));
  try {
    const line = w.tick();
    assert.match(line, /\| lock #707 released \(#707 is arrived; its tmux train-707 is still open\); tmux train-707 left open \(#707 is arrived, its last output 3 min ago: closed after 15 min of silence\); #708 waits/);
    assert.match(line, waits(707, 708));
    assert.ok(w.calls.includes('CRONTAB -l'), 'the kick was tried');
    assert.equal(w.lock(), null);
    assert.equal(w.started(), 0, 'nothing starts in the tick that freed the lock');
    assert.equal(w.states[708], 'ready');
    assert.deepEqual(w.closes(), []);
    assert.match(w.tick(), /; STARTED #708 on 🟢: tmux train-708, the lock taken, #708 running; /, 'the next tick, with no lock to free, starts it');
  } finally {
    w.done();
  }
  const idle = uninstalled(world({ states: { 707: 'arrived', 708: 'ready' }, sessions: ['train-707'], silent: { 'train-707': 40 * 60 }, lock: lockOf(707) }));
  try {
    const line = idle.tick();
    assert.match(line, /\| lock #707 released \(#707 is arrived; its tmux train-707 is still open\); CLOSED tmux train-707 \(#707 is arrived, silent for 40 min\); #708 waits/);
    assert.match(line, waits(707, 708));
    assert.deepEqual(idle.closes(), ['TMUX -L rt-trains kill-session -t =train-707']);
    assert.deepEqual([...idle.sessions], [], 'the old conductor is gone, and no new one beside it yet');
  } finally {
    idle.done();
  }
  const again = uninstalled(world({ states: { 708: 'ready' }, lock: lockOf(708) }));
  try {
    const line = again.tick();
    assert.match(line, /\| lock #708 released \(#708 is ready\); #708 waits/);
    assert.match(line, waits(708, 708));
  } finally {
    again.done();
  }
  const kept = world({ states: { 708: 'ready' }, sessions: ['train-708'], lock: lockOf(708) });
  try {
    assert.match(kept.tick(), /\| lock #708 kept: #708 is ready but tmux train-708 is open; #708 not started: the lock holds$/);
  } finally {
    kept.done();
  }
});

// protects: [1781-65f755] the start's log line names the release the dispatcher's worktree holds, the one its conductor runs on
test('a STARTED line names the release a train starts on, the VERSION of the dispatcher’s worktree', () => {
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-release-'));
  const version = path.join(wt, systemPrefix(), 'VERSION');
  fs.mkdirSync(path.dirname(version), { recursive: true });
  try {
    for (const [text, said] of [['0.7.42\n', '0\\.7\\.42'], ['not a version\n', 'unknown \\(no VERSION read\\)']]) {
      fs.writeFileSync(version, text);
      const w = world({ env: { DISPATCH_WORKTREE: wt } });
      try {
        assert.match(w.tick(), new RegExp(`\\| STARTED #708 on 🟢: tmux train-708, the lock taken, #708 running on release ${said}; Claude access: subscription; plan vs main c0ffee00: no touches, no Baseline line, no Version line$`));
      } finally {
        w.done();
      }
    }
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('paused: the tick logs it and does nothing else', () => {
  const w = world();
  try {
    assert.match(pause(w.c, 'Owner checks #504 on his devices', { now: NOW }), /\| - \| - \| by hand \| PAUSED: Owner checks #504 on his devices$/);
    assert.match(w.tick(), /^2026-10-09T18:24:00Z \| - \| - \| - \| paused since 2026-10-09T18:24:00\.000Z \(Owner checks #504 on his devices\): nothing done$/);
    assert.deepEqual(w.calls, []);
    assert.match(resume(w.c, { now: NOW }), /\| by hand \| RESUMED$/);
    assert.equal(resume(w.c, { now: NOW }), 'not paused');
    assert.match(w.tick(), /STARTED #708/);
    assert.equal(w.log().length, 4);
  } finally {
    w.done();
  }
});

// protects: [1814-9784eb] a conductor that starts logged out sitting silent behind a running train and a held lock
test('#1185 a conductor whose pane reads "Not logged in" at its start is a ❌ the tick reports once, the lock kept', () => {
  const w = world();
  w.pane = '  ⎿  Not logged in · Please run /login\n';
  try {
    assert.match(w.tick(), /\| ❌ the conductor is not logged in to Claude \(its pane reads "Not logged in"\); reported; the lock stays$/);
    assert.match(w.comments[0][1], /^⚠️ \*\*#708's conductor is not logged in to Claude\*\*.*\/login there.*deployment\.mjs --check/s);
    assert.equal(w.notices.length, 1, 'the failure is the one notice: nothing says the train started');
    assert.equal(w.lock().train, 708);
    assert.match(w.tick(), /the lock holds; ❌ the conductor is not logged in to Claude \(its pane reads "Not logged in"\); reported 2026-10-09T18:24:00\.000Z/, 'the next tick says it again, and reports it no more');
    assert.equal(w.comments.length, 1);
  } finally {
    w.done();
  }
});

// protects: [1814-9784eb] a login notice Claude Code draws after the start's one look going unreported
test('#1185 a running conductor whose pane comes to read "Not logged in" is reported once by a later tick; the words in its transcript are not', () => {
  const w = world({ signal: RED, sessions: ['train-708'], states: { 708: 'running' }, lock: lockOf(708) });
  w.pane = 'the diff names "Not logged in · Please run /login"\n' + 'line\n'.repeat(8) + '> \n';
  try {
    assert.doesNotMatch(w.tick(), /not logged in to Claude/);
    w.pane = '  ⎿  Not logged in · Please run /login\n\n> \n                                    Not logged in · Run /login\n';
    assert.match(w.tick(), /#708 is running, its conductor alive .*; ❌ the conductor is not logged in to Claude \(its pane reads "Not logged in"\); reported/);
    assert.match(w.comments.at(-1)[1], /^⚠️ \*\*#708's conductor is not logged in to Claude\*\*/);
  } finally {
    w.done();
  }
});

// protects: [1912-f6b5d4] a stale lock never reported because a logged-out report of the same start took its key
test('[1912-f6b5d4] a logged-out report does not silence a later stale-lock report of the same start', () => {
  const stale = /\| STALE lock #708: #708 is running but tmux train-708 is gone; reported; not replaced$/;
  const running = world({ signal: RED, sessions: ['train-708'], states: { 708: 'running' }, lock: lockOf(708) });
  running.pane = '  ⎿  Not logged in · Please run /login\n';
  try {
    assert.match(running.tick(), /❌ the conductor is not logged in to Claude \(its pane reads "Not logged in"\); reported/);
    running.sessions.delete('train-708');
    assert.match(running.tick(), stale);
    assert.match(running.comments.at(-1)[1], /^⚠️ \*\*The dispatcher's lock is stale:\*\*/);
    assert.equal(running.comments.length, 2);
  } finally {
    running.done();
  }
  const starting = world();
  starting.pane = '  ⎿  Not logged in · Please run /login\n';
  try {
    assert.match(starting.tick(), /❌ the conductor is not logged in to Claude .*; reported; the lock stays$/);
    starting.sessions.delete('train-708');
    starting.signal = RED;
    assert.match(starting.tick(), stale);
    assert.equal(starting.comments.length, 2);
  } finally {
    starting.done();
  }
});

test('a start that fails is reported once; a state that was not written starts nothing', () => {
  const w = world({ tmuxStarts: false });
  try {
    assert.match(w.tick(), /\| the conductor did not start \(tmux: no server: boom\); reported; the lock stays$/);
    assert.match(w.comments[0][1], /^⚠️ \*\*The dispatcher could not start #708's conductor\*\*/);
    assert.equal(w.notices.length, 1, 'the failure is the one notice: nothing says the train started (#732)');
    assert.match(w.notices[0], /^Train dispatcher: The dispatcher could not start #708's conductor/);
    assert.equal(w.lock().train, 708);
    w.signal = RED;
    assert.match(w.tick(), /STALE lock #708: .*; reported 2026-10-09T18:24:00\.000Z; not replaced$/);
    assert.equal(w.comments.length, 1, 'the stale lock is the same report');
  } finally {
    w.done();
  }
  const nothing = world({ setState: 'fails' });
  try {
    assert.match(nothing.tick(), /\| not started: --set-state failed \(== #708 not moved: boom\); the lock released, the next tick tries again$/);
    assert.equal(nothing.lock(), null);
    assert.equal(nothing.started(), 0);
  } finally {
    nothing.done();
  }
  const half = world({ setState: 'board fails' });
  try {
    assert.match(half.tick(), /\| STARTED #708 on 🟢: tmux train-708, the lock taken, #708 running; Claude access: subscription; --set-state warned \(== #708: the State line moved, the board did not \(boom\); the journal written\), but the State line says running; plan vs main c0ffee00: no touches, no Baseline line, no Version line$/);
  } finally {
    half.done();
  }
});

test('the dry run writes nothing and says what a tick would do', () => {
  const w = world({ states: { 707: 'arrived', 708: 'ready' }, lock: lockOf(707) });
  try {
    const line = w.tick({ dry: true });
    assert.equal(w.calls[0], 'SIGNAL', 'no --post');
    assert.ok(!w.calls.some((c) => /--set-state| new-session | comment /.test(c)));
    assert.equal(w.lock().train, 707, 'the lock left as it was');
    assert.deepEqual(w.log(), []);
    assert.ok(!w.calls.includes('CRONTAB -l'), 'a dry run kicks no tick');
    assert.match(line, /\| lock #707 would be released \(#707 is arrived\); #708 would wait for the activation, which a tick this one kicks runs before it starts #708 as follows \(#1781\); would start #708: the lock, --set-state 708 running, then TMUX -L rt-trains new-session -d -s train-708 -x 200 -y 50 -c \/repo\/primary bash -lc 'exec "\$0" "\$@"' env -u ANTHROPIC_API_KEY CLAUDE_CODE_SUBAGENT_MODEL=claude-opus-5-6 CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false GH_REPO=example-owner\/example-repo \/home\/x\/\.local\/bin\/claude --model claude-sonnet-5-6 --effort high --remote-control '🚅 #708' -n '🚅 #708 conductor' --permission-mode auto 'стартуй #708\. /);
    assert.doesNotMatch(line, /'\\''/, 'the prompt carries no apostrophe to mangle');
  } finally {
    w.done();
  }
});

test('the Ambulance starts on 🚑, and --unlock spares a live conductor', () => {
  const w = world({ signal: AMBULANCE, states: { 702: 'ready' } });
  try {
    assert.match(w.tick(), /\| #702 \| 🚑 \| ambulance: Ambulance #1 0\.5\.8 may start past .* \| STARTED #702 on 🚑: tmux train-702, the lock taken, #702 running; Claude access: subscription; plan vs main c0ffee00: no touches, no Baseline line, no Version line$/);
    assert.match(conductorCommand(w.c, 702, '🚑').at(-1), /push notification "#702 started on 🚑"/);
    assert.match(w.notices.join('\n'), /^#702 started on 🚑: the dispatcher started its conductor at /, "the dispatcher's own notice says 🚑 too (#732)");
    assert.match(unlock(w.c, w.run, { now: NOW }).text, /^refused: tmux train-702 is open/);
    assert.equal(w.lock().train, 702);
    w.sessions.clear();
    const r = unlock(w.c, w.run, { now: NOW });
    assert.ok(r.ok);
    assert.match(r.text, /\| #702 \| - \| by hand \| lock removed by hand \(--unlock\)$/);
    assert.equal(w.lock(), null);
  } finally {
    w.done();
  }
});

const IDLE = [5, 'idle: no ready train (the last train, #699 (Atlas 0.5.5), has arrived)\n'];
const HOUR = 3600;

test('a finished train’s idle conductor is closed, and nothing else is', () => {
  const others = ['claude-rc', 'main', 'train-', 'train-x', 'train-0699', 'train-699-notes', 'xtrain-699', 'train-6 99', '🚅 #699'];
  const w = world({
    signal: IDLE,
    states: { 698: 'closed', 699: 'arrived', 707: 'arrived', 708: 'running', 710: 'ready', 711: 'draft' },
    sessions: ['train-708', 'train-699', 'train-698', 'train-707', 'train-710', 'train-711', ...others],
    silent: { 'train-698': 11 * HOUR, 'train-699': 15 * 60, 'train-707': 15 * 60 - 1, 'train-708': 9 * HOUR, 'train-710': 9 * HOUR, 'train-711': 9 * HOUR },
  });
  try {
    const line = w.tick();
    assert.match(
      line,
      /^2026-10-09T18:24:00Z \| - \| idle \| idle: no ready train .* \| CLOSED tmux train-698 \(#698 is closed, silent for 660 min\); CLOSED tmux train-699 \(#699 is arrived, silent for 15 min\); tmux train-707 left open \(#707 is arrived, its last output 14 min ago: closed after 15 min of silence\)$/
    );
    assert.deepEqual(w.closes(), ['TMUX -L rt-trains kill-session -t =train-698', 'TMUX -L rt-trains kill-session -t =train-699']);
    for (const call of w.calls.filter((c) => c.startsWith('TMUX '))) {
      assert.match(call, new RegExp(`^TMUX -L (rt-trains (list-sessions -F #\\{session_name\\}|list-windows -t =train-[1-9]\\d* -F #\\{window_activity\\} #\\{session_attached\\}|kill-session -t =train-[1-9]\\d*)|${OLD_MACHINE_NAMES.socket} list-sessions -F #\\{session_name\\})$`));
    }
    assert.deepEqual([...w.sessions].sort(), ['train-707', 'train-708', 'train-710', 'train-711', ...others].sort(), 'every other session is as it was');
    assert.deepEqual(w.calls.filter((c) => c.startsWith('GH issue view ')).map((c) => c.split(' ')[3]), ['698', '699', '707', '708', '710', '711'], 'only a train-N session has its train read');
    assert.ok(!w.calls.some((c) => /list-windows -t =train-(708|710|711)/.test(c)), 'a train still to run or running: its silence is not even asked');
    assert.deepEqual(w.comments, [], 'the log line has it; the train is over, so no comment');
    assert.deepEqual(w.notices, []);
    assert.deepEqual(w.log(), [line]);

    w.calls.length = 0;
    w.silent['train-707'] = 35 * 60;
    assert.match(w.tick(), /\| CLOSED tmux train-707 \(#707 is arrived, silent for 35 min\)$/);
    assert.deepEqual(w.closes(), ['TMUX -L rt-trains kill-session -t =train-707']);
    w.calls.length = 0;
    assert.match(w.tick(), /\| idle: no ready train .* \| nothing to start$/, 'a quiet tick says nothing about conductors');
    assert.deepEqual(w.closes(), []);

    w.states[708] = 'arrived';
    pause(w.c, 'night', { now: NOW });
    w.calls.length = 0;
    w.tick();
    assert.deepEqual(w.calls, []);
    resume(w.c, { now: NOW });
    assert.match(w.tick(), /\| CLOSED tmux train-708 \(#708 is arrived, silent for 540 min\)$/);
  } finally {
    w.done();
  }
});

test('whatever cannot be read closes nothing; nor does an attached or a writing session', () => {
  const base = { signal: IDLE, states: { 699: 'arrived' }, sessions: ['train-699'], silent: { 'train-699': 2 * HOUR } };
  const at = (secondsAgo) => NOW.getTime() / 1000 - secondsAgo;
  const cases = [
    [{ tmuxLists: 'gone' }, /\| no conductor closed: tmux could not list the sessions$/],
    [{ tmuxLists: [1, 'lost server\n'] }, /\| no conductor closed: tmux could not list the sessions$/],
    [{ tmuxLists: [1, 'error connecting to /tmp/tmux-1000/rt-trains (No such file or directory)\n'] }, /\| nothing to start$/],
    [{ states: {} }, /\| tmux train-699 left open: #699 has a state that could not be read$/],
    [{ states: { 699: 'done' } }, /\| tmux train-699 left open: #699 has no \*\*State:\*\* line$/],
    [{ states: { 699: 'running' } }, /\| nothing to start$/],
    [{ states: { 699: 'ready' } }, /\| nothing to start$/],
    [{ states: { 699: 'draft' } }, /\| nothing to start$/],
    [{ windows: { 'train-699': null } }, /\| tmux train-699 left open: tmux could not be asked about it \(can't find session: train-699\)$/],
    [{ windows: { 'train-699': '' } }, /\| tmux train-699 left open: its last output could not be read \(tmux said ""\)$/],
    [{ windows: { 'train-699': ' 0\n' } }, /\| tmux train-699 left open: its last output could not be read \(tmux said "0"\)$/],
    [{ windows: { 'train-699': '0 0\n' } }, /left open: its last output could not be read/],
    [{ windows: { 'train-699': `${at(2 * HOUR)}\n` } }, /left open: its last output could not be read/],
    [{ windows: { 'train-699': 'yesterday 0\n' } }, /left open: its last output could not be read/],
    [{ windows: { 'train-699': `-${at(2 * HOUR)} 0\n` } }, /left open: its last output could not be read/],
    [{ windows: { 'train-699': `${at(2 * HOUR)} 0\n#{window_activity} 0\n` } }, /left open: its last output could not be read/],
    [{ windows: { 'train-699': `${'9'.repeat(30)} 0\n` } }, /left open: its last output could not be read \(a time out of range\)$/],
    [{ windows: { 'train-699': `${at(2 * HOUR)} 0\n${at(60)} 0\n` } }, /\| tmux train-699 left open \(#699 is arrived, its last output 1 min ago: closed after 15 min of silence\)$/],
    [{ silent: { 'train-699': -300 } }, /\| tmux train-699 left open \(#699 is arrived, its last output 0 min ago: closed after 15 min of silence\)$/],
    [{ attached: ['train-699'] }, /\| tmux train-699 left open \(#699 is arrived, a client is attached\)$/],
    [{ tmuxKills: false }, /\| tmux train-699 not closed \(tmux: server exited unexpectedly\)$/],
    [{ env: { DISPATCH_IDLE_MINUTES: '121' } }, /\| tmux train-699 left open \(#699 is arrived, its last output 120 min ago: closed after 121 min of silence\)$/],
  ];
  for (const [over, expected] of cases) {
    const w = world({ ...base, ...over });
    try {
      assert.match(w.tick(), expected);
      assert.ok(w.sessions.has('train-699'), `still open: ${JSON.stringify(over)}`);
      if (!('tmuxKills' in over)) assert.deepEqual(w.closes(), [], JSON.stringify(over));
      assert.deepEqual(w.comments, []);
    } finally {
      w.done();
    }
  }

  assert.equal(config({ HOME: '/h' }).idleMinutes, 15);
  assert.equal(config({ HOME: '/h', DISPATCH_IDLE_MINUTES: '120' }).idleMinutes, 120);
  assert.equal(config({ HOME: '/h', DISPATCH_IDLE_MINUTES: '' }).idleMinutes, 15);
  assert.equal(config({ HOME: '/h', DISPATCH_IDLE_MINUTES: ' 20' }).idleMinutes, 20);
  for (const bad of ['0', '00', '-5', '1.5', 'soon', '2e1']) assert.throws(() => config({ HOME: '/h', DISPATCH_IDLE_MINUTES: bad }).idleMinutes, /\(DISPATCH_IDLE_MINUTES\) is not a whole number of minutes, 1 or more/, JSON.stringify(bad));
  const longer = world({ ...base, env: { DISPATCH_IDLE_MINUTES: '120' } });
  try {
    assert.match(longer.tick(), /\| CLOSED tmux train-699 \(#699 is arrived, silent for 120 min\)$/);
  } finally {
    longer.done();
  }

  const faulty = world({ states: { 699: 'arrived', 708: 'ready' }, sessions: ['train-699'], silent: { 'train-699': 2 * HOUR }, tmuxLists: 'throws' });
  try {
    assert.match(faulty.tick(), /\| no conductor closed: a fault nobody foresaw; STARTED #708 on 🟢: tmux train-708, the lock taken, #708 running; Claude access: subscription; plan vs main c0ffee00: no touches, no Baseline line, no Version line$/);
    assert.deepEqual(faulty.closes(), []);
  } finally {
    faulty.done();
  }

  const paused = world(base);
  try {
    paused.duringSignal = () => pause(paused.c, 'Owner, mid-tick', { now: NOW });
    assert.match(paused.tick(), /\| tmux train-699 left open: paused during this tick$/);
    assert.deepEqual(paused.closes(), []);
  } finally {
    paused.done();
  }

  const dry = world(base);
  try {
    assert.match(dry.tick({ dry: true }), /\| would close tmux train-699 \(#699 is arrived, silent for 120 min\)$/);
    assert.deepEqual(dry.closes(), []);
    assert.ok(dry.sessions.has('train-699'));
    assert.deepEqual(dry.log(), []);
  } finally {
    dry.done();
  }
});

// protects: #670, the uninstall's close reads the trains of the product it removes, never this checkout's repository
test('closeFinished reads the trains of the repository its caller names', () => {
  const w = world({ states: { 699: 'closed', 700: 'running' }, sessions: ['train-699', 'train-700'], silent: { 'train-699': 2 * HOUR, 'train-700': 2 * HOUR } });
  try {
    const c = Object.create(w.c, { trainRepo: { value: 'example-owner/removed-product' } });
    assert.deepEqual(closeFinished(c, w.run, { dry: false, now: NOW }), ['CLOSED tmux train-699 (#699 is closed, silent for 120 min)']);
    assert.deepEqual(w.closes(), ['TMUX -L rt-trains kill-session -t =train-699']);
    const asked = w.calls.filter((call) => call.startsWith('GH issue view '));
    assert.ok(asked.length === 2 && asked.every((call) => call.includes('--repo example-owner/removed-product')), asked.join('\n'));
  } finally {
    w.done();
  }
});

test("the crontab line: added once, beside the reaper, removed alone", () => {
  const c = config({ HOME: '/home/andrei', DISPATCH_CHECKOUT: '/home/x/solution/example-repo' });
  const line = cronLine(c);
  assert.equal(line, `4-59/20 * * * * /home/x/solution/rt-dispatcher/${systemPrefix()}train/dispatch.sh --tick >> /home/andrei/.claude/logs/dispatcher.cron.log 2>&1  # #706 train dispatcher`);
  const once = withCronLine(`${REAPER}\n`, line);
  assert.equal(once, `${REAPER}\n${line}\n`);
  assert.equal(withCronLine(once, line), once, 'idempotent');
  assert.equal(withCronLine(REAPER, line), `${REAPER}\n${line}\n`, 'a crontab with no last newline');
  assert.equal(withCronLine(`# m h dom mon dow command\n0-59/20 * * * * /old/dispatch.sh --tick  # #706 train dispatcher\n${REAPER}\n`, line), `# m h dom mon dow command\n${line}\n${REAPER}\n`, 'an older line replaced where it was');
  assert.equal(withoutCronLine(once), `${REAPER}\n`);
  assert.equal(withoutCronLine(`${line}\n`), '');
  assert.equal(withCronLine('', line), `${line}\n`);
  assert.match(cronLine(config({ HOME: '/home/a%b', DISPATCH_CHECKOUT: '/s/p' })), /\/home\/a\\%b\/\.claude\/logs/);
  assert.match(cronLine(config({ HOME: '/h', DISPATCH_CHECKOUT: '/my solution/p' })), new RegExp(String.raw`^4-59\/20 \* \* \* \* '\/my solution\/rt-dispatcher\/${systemPrefix()}train\/dispatch\.sh' --tick`));
});

test('#950 a crontab line from before the move is named, with the command that re-installs it', () => {
  const c = config({ HOME: '/home/andrei', DISPATCH_CHECKOUT: '/home/x/solution/example-repo' });
  const old = `4-59/20 * * * * /home/x/solution/${OLD_MACHINE_NAMES.dispatcher}/tools/train/dispatch.sh --tick >> /home/andrei/.claude/logs/dispatcher.cron.log 2>&1  # #706 train dispatcher`;
  assert.equal(staleLine(c, []), null, 'no line: nothing stale (not installed is said elsewhere)');
  assert.equal(staleLine(c, [cronLine(c)]), null, 'the current line');
  assert.equal(staleLine(c, [old]), `the crontab line does not run /home/x/solution/rt-dispatcher/${systemPrefix()}train/dispatch.sh: a person re-installs it, in manual mode (/home/x/solution/rt-dispatcher/${systemPrefix()}train/dispatch.sh --install replaces the line in place; docs/designs/train-dispatcher.md, "Installing")`);
});

const FAKE = `const fs = require('fs');
const path = require('path');
module.exports = (name) => {
  const file = path.join(__dirname, 'world.json');
  const world = JSON.parse(fs.readFileSync(file, 'utf8'));
  const args = process.argv.slice(2);
  let input = '';
  try { input = fs.readFileSync(0, 'utf8'); } catch {}
  // #1013: what of a session's own environment reached the call (a kicked tick must carry none of it).
  fs.appendFileSync(path.join(__dirname, 'calls.jsonl'), JSON.stringify({ name, args, input, claudecode: process.env.CLAUDECODE || null, tmuxEnv: process.env.TMUX || null }) + '\\n');
  const save = () => fs.writeFileSync(file, JSON.stringify(world));
  const exit = (code, out = '', err = '') => { process.stdout.write(out); process.stderr.write(err); process.exit(code); };
  if (name === 'signal' && args[0] === '--set-state') { world.states[args[1]] = args[2]; save(); return exit(0, '== moved\\n'); }
  if (name === 'signal') return exit(world.signal[0], world.signal[1]);
  if (name === 'gh' && args[1] === 'view') return world.states[args[2]] ? exit(0, JSON.stringify({ body: '**State:** ' + world.states[args[2]] + '\\n', url: 'https://github.com/x/issues/' + args[2] })) : exit(1, '', 'no issue\\n');
  if (name === 'gh' && args[1] === 'comment') return exit(0, 'https://github.com/x/issues/1#issuecomment-1\\n');
  // oldSessions: on the socket's name before #494.
  const on = name === 'tmux' && args[1] === ${JSON.stringify(OLD_MACHINE_NAMES.socket)} ? world.oldSessions || [] : world.sessions;
  if (name === 'tmux' && args[2] === 'has-session') return exit(on.includes(args[4].replace(/^=/, '')) ? 0 : 1, '', 'no server running\\n');
  if (name === 'tmux' && args[2] === 'new-session') { world.sessions.push(args[args.indexOf('-s') + 1]); save(); return exit(0); }
  if (name === 'tmux' && args[2] === 'list-sessions') return on.length ? exit(0, on.map((s) => s + '\\n').join('')) : exit(1, '', 'no server running on /tmp/tmux-1000/' + args[1] + '\\n');
  if (name === 'tmux' && args[2] === 'list-windows') { const s = args[4].replace(/^=/, ''); return on.includes(s) ? exit(0, (world.windows || {})[s] || Math.floor(Date.now() / 1000) + ' 0\\n') : exit(1, '', "can't find session: " + s + '\\n'); }
  if (name === 'tmux' && args[2] === 'kill-session') { world.sessions = world.sessions.filter((s) => s !== args[4].replace(/^=/, '')); save(); return exit(0); }
  if (name === 'crontab' && args[0] === '-l') return world.crontab == null ? exit(1, '', 'no crontab for test\\n') : exit(0, world.crontab);
  if (name === 'crontab' && args[0] === '-') { world.crontab = input; world.crontabWrites = (world.crontabWrites || 0) + 1; save(); return exit(0); }
  exit(2, '', 'a call no stand-in expects: ' + name + ' ' + args.join(' ') + '\\n');
};
`;

/** A kicked tick stays at its end, its lock held, while its home holds the file tick-held. */
function holdAtItsEnd(script) {
  const end = '  return "$code"\n}\n';
  const text = fs.readFileSync(script, 'utf8');
  assert.ok(text.includes(end), 'the tick ends where it did');
  fs.writeFileSync(script, text.replace(end, () => `  while [ -n "$kicked" ] && [ -e "$HOME/tick-held" ]; do sleep 0.05; done\n${end}`));
}

function cronWorld({ heldAtItsEnd = false } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-cron-'));
  const home = path.join(tmp, 'home');
  const primary = path.join(tmp, 'solution', 'primary');
  const origin = path.join(tmp, 'origin.git');
  const bin = path.join(tmp, 'bin');
  for (const d of [home, primary, bin]) fs.mkdirSync(d, { recursive: true });
  writeUi({ notifications: 'all' }, home);
  const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  execFileSync('git', ['init', '-q', '--bare', origin]);
  git(primary, 'init', '-q', '-b', 'main');
  copySystem(path.join(primary, 'rational-trains'), { skip: (rel) => rel === 'cloud-reviewer/test' });
  standInActivation(path.join(primary, 'rational-trains'));
  if (heldAtItsEnd) holdAtItsEnd(path.join(primary, 'rational-trains/train/dispatch.sh'));
  fs.chmodSync(path.join(primary, 'rational-trains/train/dispatch.sh'), 0o755);
  fs.writeFileSync(path.join(primary, '.gitignore'), 'rational-trains.env\n');
  fs.writeFileSync(path.join(primary, 'rational-trains.env'), `${Object.entries(NAMES_ENV).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join('\n')}\n`);
  git(primary, 'add', '-A');
  git(primary, 'commit', '-qm', 'base');
  git(primary, 'remote', 'add', 'origin', origin);
  git(primary, 'push', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(bin, 'fake.cjs'), FAKE);
  for (const name of ['signal', 'gh', 'tmux', 'crontab', 'claude']) fs.writeFileSync(path.join(bin, name), `#!${process.execPath}\nrequire(${JSON.stringify(path.join(bin, 'fake.cjs'))})(${JSON.stringify(name)});\n`, { mode: 0o755 });
  stubsInto(path.join(home, '.local/bin'));
  fs.mkdirSync(path.join(home, '.config/rt-train'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config/rt-train/dispatch.env'), `WATCHDOG_NOTIFY_CMD='cat >> ${path.join(tmp, 'notified')}'\nDISPATCH_CONDUCTOR_EFFORT=xhigh\n`);
  const w = { tmp, home, primary, origin, bin, wt: path.join(tmp, 'solution', 'rt-dispatcher'), git };
  w.setWorld = (value) => fs.writeFileSync(path.join(bin, 'world.json'), JSON.stringify(value));
  w.world = () => JSON.parse(fs.readFileSync(path.join(bin, 'world.json'), 'utf8'));
  w.calls = () => (fs.existsSync(path.join(bin, 'calls.jsonl')) ? fs.readFileSync(path.join(bin, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  w.log = () => (fs.existsSync(path.join(home, '.claude/logs/dispatcher.log')) ? fs.readFileSync(path.join(home, '.claude/logs/dispatcher.log'), 'utf8').trim().split('\n') : []);
  // Cron's environment: HOME, LOGNAME, SHELL and PATH=/usr/bin:/bin, nothing else.
  w.env = { HOME: home, LOGNAME: 'test', SHELL: '/bin/sh', PATH: '/usr/bin:/bin', RT_QUALITY_OFF: '1', DISPATCH_SIGNAL: path.join(bin, 'signal'), DISPATCH_GH: path.join(bin, 'gh'), DISPATCH_TMUX: path.join(bin, 'tmux'), DISPATCH_CLAUDE: path.join(bin, 'claude'), DISPATCH_CRONTAB: path.join(bin, 'crontab'), DISPATCH_START_CHECK_MS: '0' };
  w.script = (where, ...args) => spawnSync(path.join(where, 'rational-trains/train/dispatch.sh'), args, { env: w.env, encoding: 'utf8', timeout: 60_000 });
  w.done = () => fs.rmSync(tmp, { recursive: true, force: true });
  w.tickLock = path.join(home, '.rational-trains/dispatch-tick.lock');
  w.tickEnded = (whileHeld = () => {}) => {
    for (let i = 0; i < 600; i++) {
      if (spawnSync('flock', ['-n', w.tickLock, 'true']).status === 0) return;
      whileHeld();
      spawnSync('sleep', ['0.1']);
    }
    assert.fail(`${w.tickLock} is still held: ${w.log().join('\n')}`);
  };
  return w;
}

test('in cron’s environment, end to end: install, tick, refusals, pause, uninstall', () => {
  assert.ok(fs.statSync(DISPATCH).mode & 0o100, 'cron runs the script itself: it must be executable');
  const w = cronWorld();
  try {
    w.setWorld({ signal: GREEN, states: { 708: 'ready' }, sessions: [], crontab: `${REAPER}\n` });

    const installed = w.script(w.primary, '--install');
    assert.equal(installed.status, 0, installed.stdout + installed.stderr);
    assert.equal(w.git(w.wt, 'rev-parse', 'HEAD'), w.git(w.primary, 'rev-parse', 'origin/main'));
    assert.equal(spawnSync('git', ['-C', w.wt, 'symbolic-ref', '-q', 'HEAD']).status, 1, 'detached');
    const line = `4-59/20 * * * * ${w.wt}/rational-trains/train/dispatch.sh --tick >> ${w.home}/.claude/logs/dispatcher.cron.log 2>&1  # #706 train dispatcher`;
    assert.equal(w.world().crontab, `${REAPER}\n${line}\n`);
    assert.match(w.script(w.primary, '--install').stdout, /already there/);
    assert.equal(w.world().crontabWrites, 1, 'a second install writes nothing');

    const dry = w.script(w.primary, '--dry-run');
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /would start #708: .* -c \S+\/solution\/primary bash -lc/);
    assert.deepEqual(w.log(), []);

    fs.writeFileSync(path.join(w.primary, 'rational-trains/train/later.txt'), 'later\n');
    w.git(w.primary, 'add', '-A');
    w.git(w.primary, 'commit', '-qm', 'later');
    w.git(w.primary, 'push', '-q', 'origin', 'main');
    const command = line.split(' ').slice(5).join(' ');
    const ticked = spawnSync('/bin/sh', ['-c', command], { env: w.env, encoding: 'utf8', timeout: 60_000 });
    assert.equal(ticked.status, 0, fs.readFileSync(path.join(w.home, '.claude/logs/dispatcher.cron.log'), 'utf8'));
    assert.equal(w.git(w.wt, 'rev-parse', 'HEAD'), w.git(w.primary, 'rev-parse', 'HEAD'), 'the tick ran origin/main');
    assert.ok(fs.existsSync(path.join(w.wt, 'rational-trains/train/later.txt')));
    assert.match(w.log().at(-1), /\| #708 \| 🟢 \| green: .* \| STARTED #708 on 🟢: tmux train-708, the lock taken, #708 running on release \d+(?:\.\d+){2,3}; Claude access: subscription; plan vs main [0-9a-f]{8}: no touches, no Baseline line, no Version line; worktrees: 0 removable, 2 kept: 1 the dispatcher's worktree, 1 the primary checkout \(off: a dry run at 24 h; worktrees \d+(?:\.\d)? [kMG]B, \d+(?:\.\d)? [kMG]B free\); activation: [0-9a-f]{8} activated, from [0-9a-f]{8}$/);
    const started = w.calls().find((c) => c.name === 'tmux' && c.args[2] === 'new-session');
    assert.deepEqual(started.args.slice(0, 12), ['-L', 'rt-trains', 'new-session', '-d', '-s', 'train-708', '-x', '200', '-y', '50', '-c', w.primary]);
    assert.deepEqual(started.args.slice(15, 32), ['env', '-u', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_SUBAGENT_MODEL=claude-opus-5-6', 'CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false', `GH_REPO=${REPO}`, path.join(w.bin, 'claude'), '--model', 'claude-sonnet-5-6', '--effort', 'xhigh', '--remote-control', '🚅 #708', '-n', '🚅 #708 conductor', '--permission-mode', 'auto']);
    assert.match(started.args.at(-1), /^стартуй #708\. .*"#708 started on green"/);
    assert.ok(w.calls().some((c) => c.name === 'signal' && c.args.join(' ') === '--set-state 708 running'));
    assert.match(w.calls().find((c) => c.name === 'gh' && c.args[1] === 'comment').input, /Started by the dispatcher/);
    assert.match(fs.readFileSync(path.join(w.home, '.claude/logs/dispatcher.cron.log'), 'utf8'), /STARTED #708/);
    assert.equal(fs.existsSync(path.join(w.wt, 'rational-trains.env')), false);
    assert.ok(!Object.keys(w.env).some((k) => k.startsWith('RT_') && k !== 'RT_QUALITY_OFF'), 'no setting in cron\'s environment, the journal\'s switch aside');
    const [owner, name] = REPO.split('/');
    for (const c of w.calls().filter((c) => c.name === 'gh')) {
      if (c.args[0] === 'project' && c.args[1] === 'view') assert.equal(c.args[c.args.indexOf('--owner') + 1], owner, '#470: the board by its number, of this owner');
      else if (c.args[0] === 'api' && c.args[1] === 'graphql') assert.ok(c.args.some((a) => a.includes(`repository(owner: "${owner}", name: "${name}")`)), c.args.join(' '));
      else assert.equal(c.args[c.args.indexOf('--repo') + 1], REPO, c.args.join(' '));
    }

    w.setWorld({ ...w.world(), signal: RED, sessions: [] });
    assert.equal(spawnSync('/bin/sh', ['-c', command], { env: w.env }).status, 0);
    assert.match(w.log().at(-1), /STALE lock #708/);
    assert.match(fs.readFileSync(path.join(w.tmp, 'notified'), 'utf8'), /^#708 started on green: the dispatcher started its conductor at .*\)\.(?:🔴 health: the journal cannot be read: .*?)?Train dispatcher: The dispatcher's lock is stale: #708's conductor/s, '#1273: the tick tells the journal it cannot read');
    assert.match(w.script(w.wt, '--status').stdout, /== installed: 4-59\/20 .*\n== not paused\n== lock: #708 since .* tmux train-708 GONE/);

    // #2094: the health a tick reads lists the schedule (crontab -l), which acts on nothing.
    const acted = () => w.calls().filter((c) => !(c.name === 'crontab' && c.args[0] === '-l')).length;
    const before = acted();
    const elsewhere = w.script(w.primary, '--tick');
    assert.equal(elsewhere.status, 1);
    assert.match(w.log().at(-1), /\| - \| - \| - \| refused: --tick runs only from the dispatcher's own worktree, \S+\/rt-dispatcher, not \S+\/primary/);
    fs.writeFileSync(path.join(w.wt, 'stray.txt'), 'x');
    assert.equal(w.script(w.wt, '--tick').status, 1);
    assert.match(w.log().at(-1), /refused: the dispatcher's worktree \S+ has local changes/);
    fs.rmSync(path.join(w.wt, 'stray.txt'));
    assert.equal(acted(), before, 'nothing ran');

    assert.equal(w.script(w.wt, '--pause', 'night').status, 0);
    fs.writeFileSync(path.join(w.primary, 'rational-trains/train/later.txt'), 'later still\n');
    w.git(w.primary, 'commit', '-qam', 'later still');
    w.git(w.primary, 'push', '-q', 'origin', 'main');
    const head = w.git(w.wt, 'rev-parse', 'HEAD');
    assert.equal(w.script(w.wt, '--tick').status, 0);
    assert.equal(w.git(w.wt, 'rev-parse', 'HEAD'), head);
    assert.match(w.log().at(-1), /paused since .* \(night\): nothing done$/);
    assert.equal(acted(), before);
    assert.equal(w.script(w.wt, '--resume').status, 0);

    const holder = spawn('flock', ['-x', '-o', w.tickLock, 'sleep', '20'], { stdio: 'ignore', detached: true });
    try {
      for (let i = 0; i < 100 && spawnSync('flock', ['-n', w.tickLock, 'true']).status === 0; i++) spawnSync('sleep', ['0.05']);
      assert.notEqual(w.git(w.primary, 'rev-parse', 'origin/main'), head, 'main is ahead of the worktree');
      assert.equal(w.script(w.wt, '--tick').status, 0);
      assert.match(w.log().at(-1), /\| skipped: the previous tick still runs$/);
      assert.equal(w.git(w.wt, 'rev-parse', 'HEAD'), head, 'not moved under the running tick');
      assert.equal(acted(), before);
    } finally {
      process.kill(-holder.pid);
    }

    w.tickEnded();
    const quiet = `${Math.floor(Date.now() / 1000) - 20 * 60} 0\n`;
    w.setWorld({ ...w.world(), signal: [5, 'idle: no ready train (the last train, #708 (Cart 0.5.3), has arrived)\n'], states: { 708: 'arrived' }, sessions: ['train-708', 'notes'], windows: { 'train-708': quiet } });
    const dryClose = w.script(w.primary, '--dry-run');
    assert.match(dryClose.stdout, /\| lock #708 would be released \(#708 is arrived; its tmux train-708 is still open\); would close tmux train-708 \(#708 is arrived, silent for 20 min\); worktrees: 0 removable, 2 kept: 1 the dispatcher's worktree, 1 the primary checkout \(off: a dry run at 24 h; worktrees \d+(?:\.\d)? [kMG]B, \d+(?:\.\d)? [kMG]B free\)$/m, dryClose.stderr);
    assert.deepEqual(w.world().sessions, ['train-708', 'notes'], 'a dry run closes nothing');
    assert.equal(spawnSync('/bin/sh', ['-c', command], { env: w.env }).status, 0);
    assert.match(w.log().at(-1), /\| - \| idle \| idle: .* \| lock #708 released \(#708 is arrived; its tmux train-708 is still open\); CLOSED tmux train-708 \(#708 is arrived, silent for 20 min\); worktrees: 0 removable, 2 kept: 1 the dispatcher's worktree, 1 the primary checkout \(off: a dry run at 24 h; worktrees \d+(?:\.\d)? [kMG]B, \d+(?:\.\d)? [kMG]B free\); activation: nothing activated, train #708 runs \(\S+\): a train keeps the versions it started on \(exit 3\)$/, 'the activation ran before the lock was freed');
    assert.deepEqual(w.world().sessions, ['notes']);
    const tmuxCalls = w.calls().filter((c) => c.name === 'tmux');
    assert.deepEqual(tmuxCalls.filter((c) => c.args[2] === 'kill-session').map((c) => c.args), [['-L', 'rt-trains', 'kill-session', '-t', '=train-708']]);
    assert.deepEqual(tmuxCalls.at(-2).args, ['-L', 'rt-trains', 'list-windows', '-t', '=train-708', '-F', '#{window_activity} #{session_attached}'], 'the format reaches tmux whole');
    assert.ok(tmuxCalls.every((c) => c.args[0] === '-L' && (c.args[1] === 'rt-trains' || (c.args[1] === OLD_MACHINE_NAMES.socket && ['has-session', 'list-sessions'].includes(c.args[2])))), 'never another socket: the old name (#494) only asked whether a session is there');
    assert.equal(spawnSync('/bin/sh', ['-c', command], { env: w.env }).status, 0);
    assert.match(w.log().at(-1), /; activation: [0-9a-f]{8} activated, from [0-9a-f]{8}$/, 'the commit pushed while it was paused, once no lock holds it');

    assert.equal(w.script(w.wt, '--uninstall').status, 0);
    assert.equal(w.world().crontab, `${REAPER}\n`);
  } finally {
    w.done();
  }
});

// protects: an updated machine's dispatcher keeps ticking from its old worktree and sees the train it started on the old socket (#494)
test('#494 in cron’s environment, a machine from before the names: the old worktree ticks, its running train holds, --install moves it', () => {
  const w = cronWorld();
  try {
    const old = path.join(w.tmp, 'solution', OLD_MACHINE_NAMES.dispatcher);
    w.git(w.primary, 'worktree', 'add', '-q', '--detach', old, 'origin/main');
    fs.renameSync(path.join(w.home, '.config/rt-train'), path.join(w.home, `.config/${OLD_MACHINE_NAMES.dir}`));
    const line = `4-59/20 * * * * ${old}/rational-trains/train/dispatch.sh --tick >> ${w.home}/.claude/logs/dispatcher.cron.log 2>&1  # #706 train dispatcher`;
    w.setWorld({ signal: RED, states: { 708: 'running' }, sessions: [], oldSessions: ['train-708'], crontab: `${REAPER}\n${line}\n` });
    for (const dir of ['.rational-trains', '.claude/logs']) fs.mkdirSync(path.join(w.home, dir), { recursive: true });
    fs.writeFileSync(path.join(w.home, '.rational-trains/dispatch-lock.json'), `${JSON.stringify({ train: 708, session: 'train-708', socket: OLD_MACHINE_NAMES.socket, light: '🟢', startedAt: new Date().toISOString() })}\n`);

    const ticked = spawnSync('/bin/sh', ['-c', line.split(' ').slice(5).join(' ')], { env: w.env, encoding: 'utf8', timeout: 60_000 });
    assert.equal(ticked.status, 0, fs.readFileSync(path.join(w.home, '.claude/logs/dispatcher.cron.log'), 'utf8'));
    assert.match(w.log().at(-1), /\| #698 \| 🔴 \| .* \| #708 is running, its conductor alive \(tmux train-708\): the lock holds; .*worktrees: 0 removable, 2 kept: 1 the dispatcher's worktree, 1 the primary checkout/);
    assert.equal(w.calls().filter((c) => c.name === 'tmux' && c.args[2] === 'new-session').length, 0, 'never a second conductor beside it');
    assert.match(w.script(old, '--status').stdout, /== lock: #708 since .* tmux train-708 open/);

    const installed = w.script(w.primary, '--install');
    assert.equal(installed.status, 0, installed.stdout + installed.stderr);
    assert.ok(installed.stdout.startsWith(`== made the dispatcher's worktree ${w.wt} at ${w.git(old, 'rev-parse', '--short=7', 'HEAD')}, the release that runs now\n   activation: current, `), installed.stdout);
    assert.deepEqual(activations(w.home).map((a) => [a.caller, a.wt]), [['tick', old], ['install', w.wt]], 'the tick activates the worktree it runs from, the install the one it made');
    assert.match(installed.stdout, new RegExp(`== left as it was: the worktree under its old name, ${old}, which the schedule no longer runs`));
    assert.equal(w.world().crontab, `${REAPER}\n${line.replace(old, w.wt)}\n`, 'the line replaced in place');
  } finally {
    w.done();
  }
});

// protects: [2763-2e4864] a committed copy's kick starting anything but its worktree's own script (process)
test('#1013 a retrospective posted, a kick: the next train starts now, not at the next 20-minute mark', () => {
  const w = cronWorld();
  const RED_988 = [4, '#988 🔴 red: 1. #972 (Load & Lanes 0.5.17.1) is running (released, but no comment opens with `## Retrospective` yet (#662)); 2. the previous train, #972 (Load & Lanes 0.5.17.1), has not arrived\n'];
  const GREEN_988 = [0, "#988 🟢 green: Reviewer Trial 0.5.17.2 may start (Owner's go and all six conditions hold)\n"];
  let holder = null;
  try {
    w.setWorld({ signal: RED_988, states: { 972: 'running', 988: 'ready' }, sessions: [], crontab: `${REAPER}\n` });
    assert.equal(w.script(w.primary, '--install').status, 0);
    const session = { ...w.env, PATH: process.env.PATH, CLAUDECODE: '1', TMUX: '/tmp/tmux-1000/rt-trains,77,0' };
    const kick = (...args) => spawnSync(path.join(w.primary, 'rational-trains/train/dispatch.sh'), ['--kick', ...args], { env: session, encoding: 'utf8', timeout: 60_000 });
    assert.equal(kick('nine').status, 64, 'a train is a number');

    w.setWorld({ ...w.world(), signal: GREEN_988, states: { 972: 'arrived', 988: 'ready' } });
    fs.mkdirSync(path.dirname(w.tickLock), { recursive: true });
    holder = spawn('flock', ['-x', '-o', w.tickLock, 'sleep', '2'], { stdio: 'ignore', detached: true });
    for (let i = 0; i < 100 && spawnSync('flock', ['-n', w.tickLock, 'true']).status === 0; i++) spawnSync('sleep', ['0.05']);

    const began = Date.now();
    const asked = kick('972');
    assert.equal(asked.status, 0, asked.stdout + asked.stderr);
    assert.match(asked.stdout, /^kicked: the dispatcher's tick runs now in the background \(pid \d+\), as cron's does, for #972/);
    assert.ok(Date.now() - began < 10_000, 'the conductor does not wait for the tick');
    for (let i = 0; i < 600 && !w.log().some((l) => /STARTED #988/.test(l)); i++) spawnSync('sleep', ['0.1']);
    w.tickEnded();
    const line = w.log().find((l) => /STARTED #988/.test(l));
    const cronLog = path.join(w.home, '.claude/logs/dispatcher.cron.log');
    assert.ok(line, `no start: ${w.log().join('\n')}\n${fs.existsSync(cronLog) ? fs.readFileSync(cronLog, 'utf8') : ''}`);
    assert.match(line, /\| #988 \| 🟢 \| green: .* \| STARTED #988 on 🟢: tmux train-988, the lock taken, #988 running on release \d+(?:\.\d+){2,3}; Claude access: subscription; plan vs main [0-9a-f]{8}: no touches, no Baseline line, no Version line; worktrees: 0 removable, 2 kept: 1 the dispatcher's worktree, 1 the primary checkout \(off: a dry run at 24 h; worktrees \d+(?:\.\d)? [kMG]B, \d+(?:\.\d)? [kMG]B free\); kicked by #972's conductor after its retrospective \(#1013\)$/);
    assert.ok(!w.log().some((l) => /skipped/.test(l)), 'it waited for the running tick, and did not skip');
    const started = w.calls().find((c) => c.name === 'tmux' && c.args[2] === 'new-session');
    assert.deepEqual([started.claudecode, started.tmuxEnv], [null, null], "the session's own CLAUDECODE and TMUX stay with it");
    assert.equal(w.git(w.wt, 'rev-parse', 'HEAD'), w.git(w.primary, 'rev-parse', 'origin/main'), "the dispatcher's own worktree, at origin/main, ran it");

    assert.equal(w.script(w.wt, '--pause', 'night').status, 0);
    const before = w.calls().length;
    const paused = kick('972');
    assert.equal(paused.status, 0);
    assert.match(paused.stdout, /^paused since .* \(night\): no tick kicked/);
    assert.equal(w.calls().length, before);
  } finally {
    if (holder) {
      try {
        process.kill(-holder.pid);
      } catch {
        // It ended by itself.
      }
    }
    w.done();
  }
});

// protects: [1781-5e3f66] [1781-f79eb5] back to back, the activation runs between the two trains and the next one starts on main's release; a failed one starts it on the installed release, said on the line
test('#1781 in cron’s environment, back to back: the tick that frees the lock kicks one that activates main’s release, then starts the next train on it, or on the installed one when it fails', () => {
  const w = cronWorld({ heldAtItsEnd: true });
  const GREEN_709 = [0, "#709 🟢 green: Cart 0.5.4 may start (Owner's go and all six conditions hold)\n"];
  const command = `${w.wt}/rational-trains/train/dispatch.sh --tick >> ${w.home}/.claude/logs/dispatcher.cron.log 2>&1`;
  const cronLog = path.join(w.home, '.claude/logs/dispatcher.cron.log');
  const release = (version) => {
    fs.writeFileSync(path.join(w.primary, 'rational-trains/VERSION'), `${version}\n`);
    w.git(w.primary, 'commit', '-qam', `release ${version}`);
    w.git(w.primary, 'push', '-q', 'origin', 'main');
    return w.git(w.primary, 'rev-parse', 'HEAD').slice(0, 8);
  };
  const held = path.join(w.home, 'tick-held');
  const tickOn = (n) => {
    fs.writeFileSync(held, '');
    assert.equal(spawnSync('/bin/sh', ['-c', command], { env: w.env, encoding: 'utf8', timeout: 60_000 }).status, 0);
    for (let i = 0; i < 600 && !w.log().some((l) => l.includes(`STARTED #${n} `)); i++) spawnSync('sleep', ['0.1']);
    const started = w.log().find((l) => l.includes(`STARTED #${n} `));
    assert.ok(started, `no start: ${w.log().join('\n')}\n${fs.existsSync(cronLog) ? fs.readFileSync(cronLog, 'utf8') : ''}`);
    w.tickEnded(() => fs.rmSync(held, { force: true }));
    return { freed: w.log().find((l) => l.includes(`; #${n} waits for the activation`)), started };
  };
  try {
    w.setWorld({ signal: RED, states: { 707: 'running', 708: 'ready' }, sessions: [], crontab: `${REAPER}\n` });
    assert.equal(w.script(w.primary, '--install').status, 0);
    const installed = w.git(w.wt, 'rev-parse', 'HEAD').slice(0, 8);
    fs.mkdirSync(path.join(w.home, '.rational-trains'), { recursive: true });
    fs.writeFileSync(path.join(w.home, '.rational-trains/dispatch-lock.json'), lockOf(707, new Date().toISOString()));
    const main = release('9.9.9');
    w.setWorld({ ...w.world(), signal: GREEN, states: { 707: 'arrived', 708: 'ready' } });

    const first = tickOn(708);
    assert.match(first.freed, /\| #708 \| 🟢 \| green: .* \| lock #707 released \(#707 is arrived\); #708 waits for the activation: this tick freed #707's lock, and the tick it kicked activates main's release, then starts #708 \(#1781\); .*; activation: nothing activated, train #707 runs \(\S+dispatch-lock\.json\): a train keeps the versions it started on \(exit 3\)$/);
    assert.match(first.started, /\| #708 \| 🟢 \| green: .* \| STARTED #708 on 🟢: tmux train-708, the lock taken, #708 running on release 9\.9\.9; /);
    assert.ok(first.started.endsWith(`; kicked by the tick that freed #707's lock, to run the activation before #708 starts (#1781); activation: ${main} activated, from ${installed}`), first.started);
    assert.equal(w.git(w.wt, 'rev-parse', 'HEAD').slice(0, 8), main, "the dispatcher's worktree holds main's release");
    assert.deepEqual(activations(w.home).map((a) => a.caller), ['install', 'tick', 'tick'], 'refused while #707 held the lock, then run before the start');
    assert.equal(w.calls().filter((c) => c.name === 'tmux' && c.args[2] === 'new-session').length, 1);

    release('9.9.10');
    fs.writeFileSync(path.join(w.home, 'activation-fails'), "the candidate's smoke failed\n");
    w.setWorld({ ...w.world(), signal: GREEN_709, states: { 707: 'arrived', 708: 'arrived', 709: 'ready' }, sessions: [] });
    const second = tickOn(709);
    assert.match(second.freed, /\| lock #708 released \(#708 is arrived\); #709 waits for the activation: this tick freed #708's lock, and the tick it kicked activates main's release, then starts #709 \(#1781\); /);
    assert.match(second.started, /\| STARTED #709 on 🟢: tmux train-709, the lock taken, #709 running on release 9\.9\.9; /, 'started on the installed release');
    assert.ok(second.started.endsWith(`; kicked by the tick that freed #708's lock, to run the activation before #709 starts (#1781); activation: FAILED at the smoke (the candidate's smoke failed); ${main} stays installed (exit 1)`), second.started);
    assert.equal(w.git(w.wt, 'rev-parse', 'HEAD').slice(0, 8), main);
  } finally {
    w.done();
  }
});

test('#799 a stalled conductor is nudged once after the window is back, and only then', () => {
  const stalled = { states: { 708: 'running' }, signal: RED, sessions: ['train-708'], silent: { 'train-708': 40 * 60 }, lock: lockOf(708, '2026-10-09T16:04:00.000Z') };
  const keys = (w) => w.calls.filter((c) => c.includes(' send-keys '));

  const w = world(stalled);
  try {
    assert.match(w.tick(), /\| #708 is running, its conductor alive \(tmux train-708\): the lock holds; NUDGED #708's conductor \(no heartbeat for 140 min, silent for 40 min, the pane shows the limit, the gate says GO\)$/);
    assert.deepEqual(keys(w), ['TMUX -L rt-trains send-keys -t =train-708: -l продолжай #708: окно сбросилось', 'TMUX -L rt-trains send-keys -t =train-708: Enter']);
    assert.match(w.comments.at(-1)[1], /^🔔 \*\*The dispatcher nudged #708's conductor\*\*/);
    w.tick();
    assert.equal(keys(w).length, 2, 'not again within the hour');
    w.tick({ now: new Date(NOW.getTime() + 61 * 60_000) });
    assert.equal(keys(w).length, 4, 'again after an hour of the same stall');
  } finally {
    w.done();
  }

  const early = world(stalled);
  try {
    early.gate = [2, 'GATE: WAIT (<10% of the 5-hour window left)\n'];
    assert.match(early.tick(), /not nudged: the gate does not say GO yet/);
    assert.deepEqual(keys(early), []);
  } finally {
    early.done();
  }

  const weekly = world(stalled);
  try {
    weekly.weekly = 'ignored';
    weekly.tick();
    assert.deepEqual(weekly.gateEnv, { GATE_SOURCE: 'dispatcher', GATE_WEEKLY_RESERVE_PCT: '0' });
    const plain = world(stalled);
    plain.tick();
    assert.deepEqual(plain.gateEnv, { GATE_SOURCE: 'dispatcher' }, 'any other train keeps the reserve; the dispatcher names itself in the records (#1041)');
    plain.done();
  } finally {
    weekly.done();
  }

  for (const pane of ['Do you want to proceed?\n❯ 1. Yes\n  2. No\n', 'the build is running\n']) {
    const q = world(stalled);
    try {
      q.pane = pane;
      assert.match(q.tick(), pane.startsWith('Do you') ? /not nudged: its pane shows a question waiting for a person$/ : /not nudged: no sign of the usage limit$/);
      assert.deepEqual(keys(q), pane.startsWith('Do you') ? ['TMUX -L rt-trains send-keys -t =train-708: 2'] : []);
    } finally {
      q.done();
    }
  }
  const fresh = world({ ...stalled, lock: lockOf(708, new Date(NOW.getTime() - 16 * 60_000).toISOString()) });
  try {
    fs.mkdirSync(fresh.c.stateDir, { recursive: true });
    fs.writeFileSync(path.join(fresh.c.stateDir, 'heartbeat-708.json'), JSON.stringify({ train: 708, at: '2026-10-08T01:00:00.000Z' }));
    fresh.tick();
    assert.deepEqual(keys(fresh), []);
  } finally {
    fresh.done();
  }

  const beat = world(stalled);
  try {
    fs.mkdirSync(beat.c.stateDir, { recursive: true });
    fs.writeFileSync(path.join(beat.c.stateDir, 'heartbeat-708.json'), JSON.stringify({ train: 708, at: new Date(NOW.getTime() - 10 * 60_000).toISOString() }));
    beat.tick();
    assert.deepEqual(keys(beat), [], 'a conductor that beat 10 min ago is waiting, not stalled');
  } finally {
    beat.done();
  }
  for (const over of [{ attached: ['train-708'] }, { silent: { 'train-708': 3 * 60 } }]) {
    const x = world({ ...stalled, ...over });
    try {
      x.tick();
      assert.deepEqual(keys(x), []);
    } finally {
      x.done();
    }
  }
  const dry = world(stalled);
  try {
    assert.match(dry.tick({ dry: true }), /would nudge #708's conductor/);
    assert.deepEqual(keys(dry), []);
  } finally {
    dry.done();
  }
});

// protects: what changes between the gate's GO and the keys sending them all the same (integration)
test('#2712 a tick that finds the pane unreadable, or taken before its keys, sends none and says why', () => {
  const stalled = { states: { 708: 'running' }, signal: RED, sessions: ['train-708'], silent: { 'train-708': 40 * 60 }, lock: lockOf(708) };
  const keys = (w) => w.calls.filter((c) => c.includes(' send-keys '));
  const cases = [
    [(w) => pause(w.c, 'by the owner'), /not nudged: paused during this tick$/],
    [(w) => w.attached.add('train-708'), /not nudged: a person attached, or the pane wrote, during the tick$/],
    [(w) => (w.windows['train-708'] = null), /not nudged: .*can't find session: train-708/],
  ];
  for (const [change, says] of cases) {
    const w = world(stalled);
    try {
      const run = w.run;
      w.run = (cmd, args, opts) => {
        const r = run(cmd, args, opts);
        if (args[2] === 'capture-pane' && w.calls.includes('GATE')) change(w);
        return r;
      };
      assert.match(w.tick(), says);
      assert.deepEqual(keys(w), []);
      assert.equal(fs.existsSync(w.f.state), false, 'no nudge is remembered');
    } finally {
      w.done();
    }
  }
  const blind = world(stalled);
  try {
    blind.pane = null;
    assert.match(blind.tick(), /not nudged: its pane could not be read \(can't find pane: train-708\)$/);
    assert.deepEqual(keys(blind), []);
  } finally {
    blind.done();
  }
  const refused = world(stalled);
  try {
    refused.keysFail = true;
    assert.match(refused.tick(), /not nudged: tmux: no current client$/);
    assert.equal(keys(refused).length, 1, 'no Enter after a line that was not typed');
    assert.equal(refused.comments.length, 0);
  } finally {
    refused.done();
  }
});

// protects: a dry run writing the window it saw (integration)
test('#2712 a dry run remembers no window', () => {
  const w = world({ states: { 708: 'running' }, signal: RED, sessions: ['train-708'], lock: lockOf(708) });
  try {
    w.gate = [2, 'GATE: WAIT (<10% of the 5-hour window left)\n'];
    w.tick({ dry: true });
    assert.ok(w.calls.includes('GATE'), 'the gate was asked');
    assert.equal(fs.existsSync(w.f.state), false);
  } finally {
    w.done();
  }
});

test('#832 the roles: written once, each changed only by a value the CLI takes', () => {
  assert.deepEqual({ ...ROLES }, { conductorModel: 'claude-sonnet-5-6', conductorEffort: 'high', subagentModel: 'claude-opus-5-6', developerEffort: 'high' });
  assert.deepEqual({ ...ROLE_ENV }, { conductorModel: 'DISPATCH_CONDUCTOR_MODEL', conductorEffort: 'DISPATCH_CONDUCTOR_EFFORT', subagentModel: 'DISPATCH_SUBAGENT_MODEL', developerEffort: 'DISPATCH_DEVELOPER_EFFORT' });
  const SYSTEM = { conductorModel: 'system', conductorEffort: 'system', subagentModel: 'system', developerEffort: 'system' };
  const roles = (env) => configuredRoles({ env, localDir: null });
  assert.deepEqual(roles({}), { ...ROLES, levels: SYSTEM });
  assert.deepEqual(config({ HOME: '/h' }).roles, { ...ROLES, levels: SYSTEM }, 'config carries them');
  for (const effort of EFFORTS) {
    assert.equal(roles({ DISPATCH_CONDUCTOR_EFFORT: effort }).conductorEffort, effort);
    assert.equal(roles({ DISPATCH_DEVELOPER_EFFORT: effort }).developerEffort, effort);
  }
  for (const model of ['sonnet', 'opus', 'opus[1m]', 'claude-opus-5-5', 'claude-sonnet-5-5']) {
    assert.equal(roles({ DISPATCH_CONDUCTOR_MODEL: model }).conductorModel, model);
    assert.equal(roles({ DISPATCH_SUBAGENT_MODEL: model }).subagentModel, model);
  }
  assert.deepEqual(roles({ DISPATCH_CONDUCTOR_MODEL: '', DISPATCH_CONDUCTOR_EFFORT: '' }), { ...ROLES, levels: SYSTEM }, 'an empty variable is unset');
  for (const [name, bad] of [['DISPATCH_CONDUCTOR_EFFORT', 'bogus'], ['DISPATCH_CONDUCTOR_EFFORT', 'High'], ['DISPATCH_CONDUCTOR_MODEL', '--dangerously-skip-permissions'], ['DISPATCH_CONDUCTOR_MODEL', 'opus 5'], ['DISPATCH_SUBAGENT_MODEL', 'sonnet;rm -rf ~'], ['DISPATCH_SUBAGENT_MODEL', '-m']]) {
    assert.throws(() => roles({ [name]: bad }), (e) => e.name === 'ConfigError' && e.message.includes(`(${name}) is not`) && e.message.includes(`, from ${name} in the environment`), `${name}=${bad}: refused, never the default`);
  }
});

// protects: [2158-c9d0fc] a conductor started on this machine's model over the team's, with nothing on the train issue saying so
test("[2158-c9d0fc] the start comment names each team key this machine overrides, the file and the machine, never a value; none where it overrides none", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-team-'));
  const w = world();
  try {
    fs.writeFileSync(path.join(dir, 'rational-trains.product.conf'), 'DISPATCH_CONDUCTOR_MODEL=claude-team-1\nDISPATCH_DEVELOPER_EFFORT=high\n');
    fs.writeFileSync(path.join(dir, 'dispatch.env'), 'DISPATCH_CONDUCTOR_MODEL=claude-mine-1\nDISPATCH_DEVELOPER_EFFORT=high\n');
    const roles = configuredRoles({ settings: loadSettings({ env: {}, root: null, localDir: dir, repoRoot: dir }) });
    Object.defineProperty(w.c, 'roles', { value: roles });
    w.tick();
    const said = w.comments[0][1];
    assert.ok(said.includes(`From: the conductor's model local, its effort system, the subagents' model system, the developers' effort local.\n\n**Overridden on ${os.hostname()}** (#2158): \`DISPATCH_CONDUCTOR_MODEL\` is set from dispatch.env, over the team's value in \`rational-trains.product.conf\`; \`node ${systemPrefix()}lib/settings.mjs --show\` on that machine prints both.\n\n`), said);
    assert.ok(!said.includes('claude-team-1'), "the team's value is not on the public issue (#2357)");
    assert.equal(said.split('**Overridden on').length, 2, 'the same value in both is no override');
  } finally {
    w.done();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#832 the conductor starts by role, and dispatch.env changes it', () => {
  const w = world();
  try {
    assert.match(w.tick(), /\| STARTED #708 on 🟢: tmux train-708, the lock taken, #708 running; Claude access: subscription; plan vs main c0ffee00: no touches, no Baseline line, no Version line$/);
    const args = conductorCommand(w.c, 708, '🟢');
    const at = args.indexOf('bash');
    assert.deepEqual(args.slice(at, at + 14), ['bash', '-lc', 'exec "$0" "$@"', 'env', '-u', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_SUBAGENT_MODEL=claude-opus-5-6', 'CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false', `GH_REPO=${REPO}`, '/home/x/.local/bin/claude', '--model', 'claude-sonnet-5-6', '--effort', 'high']);
    assert.match(args.at(-1), /The roles \(#832\): you are the conductor, on claude-sonnet-5-6 at high effort, and you write the code of no car\. The developer of each car is a subagent \(the Agent tool, isolation: "worktree"\), which runs on claude-opus-5-6; pass effort: "high" on every such call, because the effort of a subagent is not forced; the \*\*Developer effort:\*\* line on the car issue, which the gate prints at the start of each car, wins over this default \(#989\)\. The rules \(#1443\): /);
    assert.match(w.comments[0][1], /\n\nBy role: the conductor on `claude-sonnet-5-6` at `high` effort, its subagents on `claude-opus-5-6`, developers asked for `high` \(#832\)\. From: the conductor's model system, its effort system, the subagents' model system, the developers' effort system\.\n\n/);
  } finally {
    w.done();
  }

  const local = world();
  try {
    fs.mkdirSync(path.join(local.home, '.config', OLD_MACHINE_NAMES.dir), { recursive: true });
    fs.writeFileSync(path.join(local.home, '.config', OLD_MACHINE_NAMES.dir, 'dispatch.env'), 'DISPATCH_CONDUCTOR_EFFORT=medium\nDISPATCH_DEVELOPER_EFFORT=high\n');
    assert.match(local.tick({ dry: true }), /; the roles from the conductor's model system, its effort local, the subagents' model system, the developers' effort local; /);
    local.tick();
    const started = local.calls.find((c) => c.includes(' new-session '));
    assert.ok(started.includes(' --model claude-sonnet-5-6 --effort medium '), started);
    assert.match(started, /pass effort: "high" on every such call/);
    assert.match(local.comments[0][1], /developers asked for `high` \(#832\)\. From: the conductor's model system, its effort local, the subagents' model system, the developers' effort local\./);
  } finally {
    local.done();
  }

  const changed = world({ env: { DISPATCH_CONDUCTOR_MODEL: 'claude-opus-5-5', DISPATCH_CONDUCTOR_EFFORT: 'max', DISPATCH_SUBAGENT_MODEL: 'sonnet', DISPATCH_DEVELOPER_EFFORT: 'high' } });
  try {
    changed.tick();
    const started = changed.calls.find((c) => c.includes(' new-session '));
    assert.ok(started.includes(` env -u ANTHROPIC_API_KEY CLAUDE_CODE_SUBAGENT_MODEL=sonnet CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false GH_REPO=${REPO} /home/x/.local/bin/claude --model claude-opus-5-5 --effort max --remote-control `), started);
    assert.match(started, /on claude-opus-5-5 at max effort, .* which runs on sonnet; pass effort: "high" on every such call/);
    assert.match(changed.comments[0][1], /By role: the conductor on `claude-opus-5-5` at `max` effort, its subagents on `sonnet`, developers asked for `high` \(#832\)\./);
  } finally {
    changed.done();
  }

  const typo = world({ env: { DISPATCH_CONDUCTOR_EFFORT: 'bogus', DISPATCH_SUBAGENT_MODEL: '--dangerously-skip-permissions' } });
  try {
    const r = runTick({ c: typo.c, run: typo.run, notify: typo.notify, sleep: () => {}, now: NOW, repo: () => NO_REPO });
    assert.equal(r.ok, false);
    assert.match(r.line, /FAILED: the tick stopped on an error \(the conductor's effort \(DISPATCH_CONDUCTOR_EFFORT\) is not an effort the CLI takes/);
    assert.equal(typo.started(), 0, 'no conductor on a default');
    assert.equal(typo.lock(), null);
    assert.ok(!typo.calls.some((c) => c.includes('--dangerously-skip-permissions')));
  } finally {
    typo.done();
  }
  const typoFile = world();
  try {
    fs.mkdirSync(path.join(typoFile.home, '.config', OLD_MACHINE_NAMES.dir), { recursive: true });
    fs.writeFileSync(path.join(typoFile.home, '.config', OLD_MACHINE_NAMES.dir, 'dispatch.env'), 'DISPATCH_CONDUCTOR_EFORT=max\n');
    const r = runTick({ c: typoFile.c, run: typoFile.run, notify: typoFile.notify, sleep: () => {}, now: NOW, repo: () => NO_REPO });
    assert.match(r.line, /FAILED: .*dispatch\.env, line 1: DISPATCH_CONDUCTOR_EFORT, which no tool reads/);
    assert.equal(typoFile.started(), 0);
  } finally {
    typoFile.done();
  }

  // The command as tmux would run it: a real login shell, whose profile sets the variable to something else.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-roles-'));
  try {
    const claude = path.join(tmp, 'claude');
    const out = path.join(tmp, 'out');
    fs.writeFileSync(claude, `#!/bin/sh\nprintf '%s\\n' "$CLAUDE_CODE_SUBAGENT_MODEL" "$@" > ${JSON.stringify(out)}\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(tmp, '.bash_profile'), 'export CLAUDE_CODE_SUBAGENT_MODEL=claude-haiku-from-the-profile\n');
    const args = conductorCommand(config({ HOME: tmp, DISPATCH_CHECKOUT: tmp, DISPATCH_CLAUDE: claude }), 708, '🟢');
    const tail = args.slice(args.indexOf('bash'));
    const r = spawnSync(tail[0], tail.slice(1), { env: { HOME: tmp, PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 30_000 });
    assert.equal(r.status, 0, r.stderr);
    const got = fs.readFileSync(out, 'utf8').split('\n');
    assert.equal(got[0], 'claude-opus-5-6', 'the dispatcher sets it after the profile');
    assert.deepEqual(got.slice(1, 7), ['--model', 'claude-sonnet-5-6', '--effort', 'high', '--remote-control', '🚅 #708']);
    assert.match(got.slice(1).join('\n'), /effort: "high" on every such call/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

const asPattern = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test("#989 a train's own models start its conductor, and a refused one starts nothing", () => {
  const w = world({ env: { DISPATCH_CONDUCTOR_MODEL: 'claude-sonnet-5-5', DISPATCH_SUBAGENT_MODEL: 'sonnet' }, bodies: { 708: '**Conductor model:** claude-opus-5-5\n**Developer model:** claude-opus-5-5[1m]\n' } });
  try {
    assert.match(w.tick(), /\| STARTED #708 on 🟢: tmux train-708, the lock taken, #708 running; Claude access: subscription; plan vs main c0ffee00: no touches, no Baseline line, no Version line$/);
    const started = w.calls.find((c) => c.includes(' new-session '));
    assert.ok(started.includes(` env -u ANTHROPIC_API_KEY CLAUDE_CODE_SUBAGENT_MODEL=claude-opus-5-5[1m] CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false GH_REPO=${REPO} /home/x/.local/bin/claude --model claude-opus-5-5 --effort high `), started);
    assert.match(started, /which runs on claude-opus-5-5\[1m\]; pass effort: "high"/);
    assert.match(w.comments[0][1], /By role: the conductor on `claude-opus-5-5` \(#708's \*\*Conductor model:\*\* line\) at `high` effort, its subagents on `claude-opus-5-5\[1m\]` \(#708's \*\*Developer model:\*\* line\), developers asked for `high` \(#832\)\./);
  } finally {
    w.done();
  }

  const quoted = world({ bodies: { 708: '```\n**Conductor model:** claude-opus-5-5\n```\n    **Developer model:** opus\n<!-- **Developer model:** opus -->\n' } });
  try {
    quoted.tick();
    const started = quoted.calls.find((c) => c.includes(' new-session '));
    assert.ok(started.includes(` env -u ANTHROPIC_API_KEY CLAUDE_CODE_SUBAGENT_MODEL=claude-opus-5-6 CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false GH_REPO=${REPO} /home/x/.local/bin/claude --model claude-sonnet-5-6 --effort high `), started);
    assert.doesNotMatch(quoted.comments[0][1], /line\)/);
  } finally {
    quoted.done();
  }

  for (const [line, bad] of [['Conductor model', '--dangerously-skip-permissions'], ['Conductor model', 'opus 5'], ['Developer model', 'sonnet;rm -rf ~'], ['Developer model', '-m']]) {
    const r = world({ bodies: { 708: `**${line}:** ${bad}\n` } });
    try {
      const first = r.tick();
      assert.ok(first.endsWith(`not started: #708's ${line} line says ${JSON.stringify(bad)}, not allowed; reported`), first);
      assert.equal(r.started(), 0, `${bad}: no conductor`);
      assert.equal(r.lock(), null, `${bad}: no lock`);
      assert.equal(r.states[708], 'ready', `${bad}: still ready`);
      assert.equal(r.comments.length, 1);
      assert.match(r.comments[0][1], new RegExp(`^⚠️ \\*\\*The dispatcher did not start #708:\\*\\* #708's \\*\\*${line}:\\*\\* line says \`${asPattern(bad)}\`, which is not allowed: it takes a model name`));
      assert.match(r.comments[0][1], /#708 stays `ready` and nothing is locked; the next tick starts it once the line is fixed\./);
      assert.equal(r.notices.length, 1);
      assert.ok(!r.calls.some((c) => c.startsWith('TMUX') && c.includes(bad)), 'never on a tmux command line');
      assert.match(r.tick(), new RegExp(`not started: #708's ${line} line says .*, not allowed; reported \\d{4}-`));
      assert.deepEqual([r.comments.length, r.notices.length], [1, 1], 'said once');
      assert.match(r.tick({ dry: true }), /not started: #708's /);
    } finally {
      r.done();
    }
  }
});

// What a conductor's pane shows, as tmux's capture-pane prints it (Claude Code 2.1.296).
const IDLE_PANE = [
  '● Car #829 is in train/0.5.11; car #832 has started.',
  '  Earlier I quoted the dialog: "Enter to confirm · Esc to cancel", and a list:',
  '  1. Yes, the reviews passed',
  '  Do you want to know more? Read #836.',
  '────────────────────────────────────────────────────────── 🚅 #708 conductor ─',
  '❯ проверь окно',
  '────────────────────────────────────────────────────────────────────────────',
  '  ⏵⏵ auto mode on · PR #841 · 1 shell · ← for agents · ↓ to manage',
  '  ● main',
  '',
].join('\n');
const AUTO_MODE_PANE = [
  '● The gate says GO for #832. Starting its developer.',
  '',
  '────────────────────────────────────────────────────────────────────────────',
  ' Teach auto mode about your environment?',
  '',
  ' Auto mode works better when it knows your environment. Takes about a minute.',
  '',
  ' ❯ 1. Yes',
  '   2. Not now',
  "   3. Don't show again",
  '',
  ' Enter to confirm · Esc to cancel',
  '  ⏵⏵ auto mode on · 1 shell',
  '',
].join('\n');
const PERMISSION_PANE = [
  '╭──────────────────────────────────────────────╮',
  '│ Bash command                                  │',
  '│                                               │',
  '│   rm -rf /tmp/build                           │',
  '│                                               │',
  '│ Do you want to proceed?                       │',
  '│ ❯ 1. Yes                                      │',
  "│   2. Yes, and don't ask again for rm commands │",
  '│   3. No, and tell Claude what to do (esc)     │',
  '╰──────────────────────────────────────────────╯',
].join('\n');
const TRUST_PANE = [' Accessing workspace:', ' /home/x/.rational-trains/conductors/708', " Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this folder first.", ' ❯ 1. Yes, I trust this folder', '   2. No, exit', ' Enter to confirm · Esc to cancel'].join('\n');
const LIMIT_MENU_PANE = ["  ⎿  You've hit your session limit · resets 3pm (Europe/Berlin)", ' What do you want to do?', ' ❯ 1. Stop and wait for limit to reset', '   2. Upgrade your plan', ' Enter to confirm · Esc to cancel'].join('\n');
const STALE_RULE_PANE = [
  "Some earlier output from the conductor's own work.",
  '──────────────────────────────',
  '  Do you want to know more? Read #836.',
  'More transcript text explaining something unrelated.',
  'Still more lines of ordinary output here to pad the tail out.',
  'A few more lines so this looks like a real pane capture now.',
  '❯',
].join('\n');
const NUMBERED_INPUT_PANE = ['Conductor finished reviewing #832 and is about to type its next message.', '──────────────────────────────', "❯ 1. Review #832's open findings next"].join('\n');
const POINTER_UNDER_RULE_PANE = ['● The gate says GO for #850.', ' What do you want to do?', '────────────────────────────────', ' ❯ 1. Stop and wait for limit to reset', '   2. Upgrade your plan'].join('\n');
const LONG_DRAFT_PANE = [
  '● Done with #832.',
  '──────────────────────────────────── 🚅 #708 conductor ─',
  "❯ 1. Review #832's open findings",
  ...Array.from({ length: 30 }, (_, i) => `  ${i + 2}. No, item ${i + 2}`),
  '────────────────────────────────────────────────────────',
  '  ⏵⏵ auto mode on · 1 shell · ↓ to manage',
].join('\n');

test('#832 promptOf: what is a question in a pane, and what is not', () => {
  assert.deepEqual(promptOf(AUTO_MODE_PANE), { line: '❯ 1. Yes', question: 'Teach auto mode about your environment?' });
  assert.deepEqual(promptOf(PERMISSION_PANE), { line: 'Do you want to proceed?', question: null }, 'the box edges off; the line is its own question');
  assert.deepEqual(promptOf(LIMIT_MENU_PANE), { line: '❯ 1. Stop and wait for limit to reset', question: 'What do you want to do?' });
  assert.deepEqual(promptOf('Proceed with the merge (y/n)'), { line: 'Proceed with the merge (y/n)', question: null });
  assert.deepEqual(promptOf('  1. Yes\n  2. No\n'), { line: '1. Yes', question: null }, 'a plain numbered choice');
  assert.deepEqual(promptOf('Pick one\n  `a` or `b`?\n  Esc to cancel\n'), { line: 'Esc to cancel', question: "'a' or 'b'?" }, 'no backtick survives into a code span');
  assert.equal(promptOf(IDLE_PANE), null, 'a conductor at its own prompt, whatever its transcript quotes');
  assert.equal(promptOf(IDLE_PANE.replace('❯ проверь окно', '❯ ')), null, 'an empty input box too');
  assert.equal(promptOf(`${AUTO_MODE_PANE}\n● Answered.\n${IDLE_PANE}`), null, 'a dialog above the input box was answered');
  assert.equal(promptOf(['Esc to cancel', ...Array.from({ length: 30 }, (_, i) => `line ${i}`)].join('\n')), null, 'only the last lines count');
  for (const nothing of ['', null, undefined, "You've hit your session limit · resets 3pm\n", 'the build is running\n']) assert.equal(promptOf(nothing), null, JSON.stringify(nothing));
});

test('#850 promptOf: the input box is its `❯` line, whatever the conductor typed in it', () => {
  assert.equal(promptOf(STALE_RULE_PANE), null, 'a transcript line under a rule, the empty input box below it');
  assert.equal(promptOf(NUMBERED_INPUT_PANE), null, 'the conductor’s own numbered message in its input box');
  const boxed = ['● Done with #832.', '──────────────────────────────────── 🚅 #708 conductor ─', "❯ 1. Review #832's open findings next", '────────────────────────────────────────────────────────', '  ⏵⏵ auto mode on · 1 shell · ↓ to manage'].join('\n');
  assert.equal(promptOf(boxed), null, 'the same, with the box’s bottom rule and its status line');
  assert.equal(promptOf(['● Answered.', '────────────────────', '❯ 2. No, use the old one', '  and say why in the PR', '────────────────────'].join('\n')), null, 'a message that begins "2. No", on two lines');
  assert.equal(promptOf(IDLE_PANE.replace('❯ проверь окно', '❯ Do you want to see the gate? (y/n)')), null, 'a prompt line typed into the input box');
  const list = ['● Done with #832.', '──────────────────────────────────── 🚅 #708 conductor ─', "❯ 1. Review #832's open findings", '  2. Fix it', '  3. No, wait for the gate', '────────────────────────────────────────────────────────', '  ⏵⏵ auto mode on · 1 shell · ↓ to manage'].join('\n');
  assert.equal(promptOf(list), null, 'a numbered list typed into the input box, on three lines');
  const long = ["❯ 1. Review #832's open findings", ...Array.from({ length: 22 }, (_, i) => `  ${i + 2}. No, item ${i + 2}`), '────────────────────────────────────────────────────────', '  ⏵⏵ auto mode on · 1 shell · ↓ to manage'];
  assert.equal(promptOf(['────────────────────', ...long].join('\n')), null, 'a list so long its top rule is out of the tail');

  assert.deepEqual(promptOf(POINTER_UNDER_RULE_PANE), { line: '❯ 1. Stop and wait for limit to reset', question: 'What do you want to do?' }, 'a pointer straight under a rule, its next option below it');
  assert.deepEqual(promptOf(POINTER_UNDER_RULE_PANE.replace(' ❯ 1.', '❯ 1.').replace('   2.', '  2.')), { line: '❯ 1. Stop and wait for limit to reset', question: 'What do you want to do?' }, 'the same at the left edge');
  assert.deepEqual(promptOf(['● The gate says GO for #850.', 'What do you want to do?', '❯ 1. Stop and wait for limit to reset', '  2. Upgrade your plan'].join('\n')), { line: '❯ 1. Stop and wait for limit to reset', question: 'What do you want to do?' }, 'a pointer at the left edge under its title, no rule: never the input box');
  assert.deepEqual(promptOf(`${IDLE_PANE}\n${POINTER_UNDER_RULE_PANE}`), { line: '❯ 1. Stop and wait for limit to reset', question: 'What do you want to do?' }, 'below an input box, the question above the dialog’s rule still names it');
  assert.deepEqual(promptOf(['────────────────────', '│ Do you want to proceed?', '│ ❯ 1. Yes', '│   2. No'].join('\n')), { line: 'Do you want to proceed?', question: null }, 'a boxed prompt under a rule');
  assert.deepEqual(promptOf(`${NUMBERED_INPUT_PANE}\n${AUTO_MODE_PANE}`), { line: '❯ 1. Yes', question: 'Teach auto mode about your environment?' }, 'a dialog below the numbered message');
  assert.deepEqual(promptOf(`${STALE_RULE_PANE}\n${LIMIT_MENU_PANE}`), { line: '❯ 1. Stop and wait for limit to reset', question: 'What do you want to do?' }, 'a dialog below the stale line');
  for (const pane of [AUTO_MODE_PANE, PERMISSION_PANE, LIMIT_MENU_PANE]) assert.notEqual(promptOf(pane), null, pane);
});

test('#902 promptOf: a draft longer than the tail is still the input box', () => {
  const filler = (k) => Array.from({ length: k }, (_, i) => `  transcript line ${i}`).join('\n');
  assert.ok(LONG_DRAFT_PANE.split('\n').length > 25 + 2, 'the draft’s `❯` line is above the last 25 lines');
  assert.equal(promptOf(LONG_DRAFT_PANE), null, 'a 30-line numbered draft in the input box');
  assert.equal(promptOf(`${IDLE_PANE}\n${LONG_DRAFT_PANE}`), null, 'the same under an older box');
  assert.deepEqual(promptOf(`${LONG_DRAFT_PANE}\n${AUTO_MODE_PANE}`), { line: '❯ 1. Yes', question: 'Teach auto mode about your environment?' }, 'a dialog below the long draft');
  assert.deepEqual(promptOf(`${LONG_DRAFT_PANE}\n${LIMIT_MENU_PANE}`), { line: '❯ 1. Stop and wait for limit to reset', question: 'What do you want to do?' }, 'the limit menu below it');
  const tall = ["❯ Notes for #832's review:", ...Array.from({ length: 60 }, (_, i) => `  note ${i + 1} on the findings`), '  Do you want to merge it once Sonnet passes? (y/n)', '────────────────────────────────────────────────────────', '  ⏵⏵ auto mode on · 1 shell · ↓ to manage', '  ● main'];
  const screen = tall.slice(-50).join('\n');
  assert.ok(!screen.includes('❯'), 'the draft’s `❯` line is off the screen');
  assert.equal(promptOf(screen), null, 'a draft taller than the pane, its `❯` line scrolled off');
  const numbered = ["❯ 1. Review #832's open findings", ...Array.from({ length: 60 }, (_, i) => `  ${i + 2}. No, item ${i + 2}`), ...tall.slice(-3)];
  assert.equal(promptOf(numbered.slice(-50).join('\n')), null, 'the same as a numbered list');
  assert.deepEqual(promptOf(`${filler(40)}\n${AUTO_MODE_PANE}`), { line: '❯ 1. Yes', question: 'Teach auto mode about your environment?' }, 'the auto mode dialog with its status line, at the bottom of a full screen');
  assert.deepEqual(promptOf(`${filler(30)}\n${LIMIT_MENU_PANE}\n  ⏵⏵ auto mode on · 1 shell`), { line: '❯ 1. Stop and wait for limit to reset', question: 'What do you want to do?' }, 'the limit menu and a status line');
  const above = ['Esc to cancel', 'What do you want to do?', ...Array.from({ length: 25 }, (_, i) => `line ${i}`)].join('\n');
  assert.equal(promptOf(above), null, 'a prompt line above the last 25 lines still counts for nothing');
  const named = ['Which one?', 'line a', '❯ 1. Yes', '  2. No', ...Array.from({ length: 22 }, (_, i) => `line ${i}`)].join('\n');
  assert.deepEqual(promptOf(named), { line: '❯ 1. Yes', question: null }, 'nor names a question from above the tail');
});

test('#850 a conductor at its own prompt is never said to be at a question, whatever it typed', () => {
  const w = world({ states: { 708: 'running' }, signal: RED, sessions: ['train-708'], lock: lockOf(708, new Date(NOW.getTime() - 10 * 60_000).toISOString()), silent: { 'train-708': 2 * HOUR } });
  try {
    for (const pane of [NUMBERED_INPUT_PANE, STALE_RULE_PANE]) {
      w.pane = pane;
      assert.match(w.tick(), /the lock holds$/, pane);
      assert.deepEqual(w.comments, []);
      assert.deepEqual(w.notices, []);
    }
    w.pane = `${NUMBERED_INPUT_PANE}\n${AUTO_MODE_PANE}`;
    assert.match(w.tick(), /; SAID #708's conductor is at a question for 120 min \("Teach auto mode about your environment\?"\), not answered$/);
    assert.equal(w.comments.length, 1);
    assert.equal(w.notices.length, 1);
    assert.deepEqual(w.calls.filter((c) => c.includes(' send-keys ')), [], 'never answered');
  } finally {
    w.done();
  }
});

// protects: [1857-3adb2e] a conductor at "trust this folder?" that the dispatcher said while no view called it a wait
test('[1857-3adb2e] a question the dispatcher found is a wait of its run, said or not, and none once the pane is clean', () => {
  const running = { states: { 708: 'running' }, signal: RED, sessions: ['train-708'], lock: lockOf(708), silent: { 'train-708': 15 * 60 } };
  const WAIT = { kind: 'question', train: 708, car: null, what: 'its conductor stands at a question: "❯ 1. Yes, I trust this folder"', since: NOW.toISOString() };
  const w = world(running);
  try {
    assert.equal(w.f.state, path.join(w.c.stateDir, STATE_FILE), "the snapshot reads the dispatcher's own file");
    w.pane = TRUST_PANE;
    assert.match(w.tick(), /; SAID #708's conductor is at a question for 15 min \("❯ 1\. Yes, I trust this folder"\), not answered;/);
    assert.deepEqual(questionIn(w.c.stateDir), WAIT);
    w.tick();
    assert.deepEqual(questionIn(w.c.stateDir), WAIT, 'still there, still the same wait');
    fs.writeFileSync(w.f.lock, lockOf(708, '2026-10-09T18:00:00.000Z'));
    assert.equal(questionIn(w.c.stateDir), null, "another run's question is none of this one's");
    fs.writeFileSync(w.f.lock, lockOf(708));

    w.sessions.delete('train-708');
    assert.match(w.tick({ dry: true }), /STALE lock #708/);
    assert.deepEqual(questionIn(w.c.stateDir), WAIT, 'a dry run forgets nothing');
    assert.match(w.tick(), /STALE lock #708/);
    assert.equal(questionIn(w.c.stateDir), null, 'a conductor gone, its lock stale, is at no question');
    w.sessions.add('train-708');
    assert.match(w.tick(), /SAID #708's conductor is at a question/);
    assert.deepEqual(questionIn(w.c.stateDir), WAIT);

    w.pane = IDLE_PANE;
    w.tick();
    assert.equal(questionIn(w.c.stateDir), null, 'a clean pane forgets it');
  } finally {
    w.done();
  }

  const quiet = world(running);
  try {
    quiet.pane = TRUST_PANE;
    quiet.commentsOk = false;
    quiet.notifyOk = false;
    assert.match(quiet.tick(), /said nowhere \(no channel took it; the next tick tries again\)/);
    assert.deepEqual(questionIn(quiet.c.stateDir), WAIT, 'said nowhere, it still waits');
  } finally {
    quiet.done();
  }

  const fresh = world({ ...running, silent: { 'train-708': 60 } });
  try {
    fresh.pane = TRUST_PANE;
    assert.doesNotMatch(fresh.tick(), /SAID|said nowhere/);
    assert.equal(questionIn(fresh.c.stateDir), null, 'not yet stood for PROMPT_MINUTES: no wait');
  } finally {
    fresh.done();
  }
});

test('#832 a conductor at a question is said once, naming the line, and never answered', () => {
  const running = { states: { 708: 'running' }, signal: RED, sessions: ['train-708'], lock: lockOf(708, new Date(NOW.getTime() - 10 * 60_000).toISOString()) };
  const keys = (w) => w.calls.filter((c) => c.includes(' send-keys '));
  const HELD = / \| #698 \| 🔴 \| red: 1\. #708 \(Cart 0\.5\.3\) is running \| #708 is running, its conductor alive \(tmux train-708\): the lock holds/;

  const w = world({ ...running, silent: { 'train-708': 6 * 60 } });
  try {
    w.pane = AUTO_MODE_PANE;
    const line = w.tick();
    assert.match(line, HELD);
    assert.ok(line.endsWith('; SAID #708\'s conductor is at a question for 6 min ("Teach auto mode about your environment?"), not answered'), line);
    assert.equal(w.comments.length, 1);
    assert.equal(w.comments[0][0], 708);
    assert.match(w.comments[0][1], /^⏸️ \*\*#708's conductor is waiting at a question\*\* \(2026-10-09 18:24 UTC\): its pane has shown `Teach auto mode about your environment\?` \(`❯ 1\. Yes`\) for 6 min\. .*the dispatcher never answers it \(#832\)\. Answer it in the pane \(`tmux -L rt-trains attach -t train-708`\) or from Remote Control "🚅 #708"\./);
    assert.match(w.comments[0][1], /\*\*Don't show again\*\* is the lasting answer, and the owner's one machine-wide setting/);
    assert.deepEqual(w.notices, ['Train dispatcher: #708\'s conductor is waiting at a question for 6 min: "Teach auto mode about your environment?". Nobody has answered it; the dispatcher never does.']);
    assert.deepEqual(keys(w), [], 'never answered');

    assert.ok(w.tick().endsWith('; #708\'s conductor still at a question ("Teach auto mode about your environment?"), said at 2026-10-09T18:24:00.000Z'));
    assert.equal(w.comments.length, 1);
    assert.equal(w.notices.length, 1);

    w.pane = IDLE_PANE;
    assert.match(w.tick(), /the lock holds$/);
    assert.equal(JSON.parse(fs.readFileSync(w.f.state, 'utf8')).prompt, undefined);
    w.pane = AUTO_MODE_PANE;
    assert.match(w.tick(), /SAID #708's conductor is at a question/);
    assert.equal(w.comments.length, 2);
    assert.deepEqual(keys(w), []);
  } finally {
    w.done();
  }

  const busy = world({ ...running, silent: { 'train-708': 60 } });
  try {
    busy.pane = LIMIT_MENU_PANE;
    assert.match(busy.tick(), /the lock holds$/, 'first seen: not yet');
    assert.equal(busy.comments.length, 0);
    const later = new Date(NOW.getTime() + PROMPT_MINUTES * 60_000);
    busy.silent['train-708'] = 60 - PROMPT_MINUTES * 60; // still written a minute before `later`
    assert.ok(busy.tick({ now: later }).endsWith('; SAID #708\'s conductor is at a question for 5 min ("What do you want to do?"), not answered'));
    assert.match(busy.comments[0][1], /its pane has shown `What do you want to do\?` \(`❯ 1\. Stop and wait for limit to reset`\) for 5 min/);
    assert.doesNotMatch(busy.comments[0][1], /Don't show again/, 'the auto mode hint only for that dialog');
  } finally {
    busy.done();
  }

  const asked = world({ ...running, silent: { 'train-708': 2 * HOUR } });
  try {
    asked.pane = IDLE_PANE;
    assert.match(asked.tick(), /the lock holds$/);
    assert.equal(asked.comments.length, 0);
    asked.pane = PERMISSION_PANE;
    assert.match(asked.tick(), /; SAID #708's conductor is at a question for 120 min \("Do you want to proceed\?"\), the No was sent, and the prompt still stands$/);
    assert.match(asked.comments[0][1], /its pane has shown `Do you want to proceed\?` for 120 min/);
    assert.deepEqual(keys(asked), ['TMUX -L rt-trains send-keys -t =train-708: Escape'], 'the No alone: no text after it, and the nudge, which a question stops, sent nothing either');
  } finally {
    asked.done();
  }

  const quiet = world({ ...running, silent: { 'train-708': 6 * 60 } });
  try {
    quiet.pane = AUTO_MODE_PANE;
    quiet.commentsOk = false;
    quiet.notifyOk = false;
    assert.ok(quiet.tick().endsWith('; #708\'s conductor at a question for 6 min ("Teach auto mode about your environment?"): said nowhere (no channel took it; the next tick tries again)'));
    quiet.commentsOk = true;
    assert.match(quiet.tick(), /SAID #708's conductor is at a question/);
    assert.equal(quiet.comments.length, 1);
  } finally {
    quiet.done();
  }

  const dry = world({ ...running, silent: { 'train-708': 6 * 60 } });
  try {
    dry.pane = AUTO_MODE_PANE;
    const said = dry.tick({ dry: true });
    assert.ok(said.endsWith('; would say #708\'s conductor is at a question for 6 min: "Teach auto mode about your environment?" ("❯ 1. Yes"); #698\'s plan not checked: the issue could not be read'), said);
    assert.deepEqual(dry.comments, []);
    assert.deepEqual(dry.notices, []);
    assert.ok(!fs.existsSync(dry.f.state), 'no state written');
  } finally {
    dry.done();
  }

  for (const [pane, expected] of [[null, /the lock holds$/], ['throws', /the lock holds; no prompt check: a pane nobody foresaw; no refusal check: a pane nobody foresaw$/]]) {
    const x = world({ ...running, silent: { 'train-708': 6 * 60 } });
    try {
      x.pane = pane;
      assert.match(x.tick(), expected);
      assert.deepEqual(x.comments, []);
    } finally {
      x.done();
    }
  }
  const blind = world({ ...running, windows: { 'train-708': '' } });
  try {
    blind.pane = AUTO_MODE_PANE;
    assert.match(blind.tick(), /the lock holds$/);
    assert.match(blind.tick({ now: new Date(NOW.getTime() + 20 * 60_000) }), /SAID #708's conductor is at a question for 20 min/);
  } finally {
    blind.done();
  }
});

test('#832 the nudge holds back for a question, not for a "1. No" in the conductor’s own report', () => {
  const stalled = { states: { 708: 'running' }, signal: RED, sessions: ['train-708'], silent: { 'train-708': 40 * 60 }, lock: lockOf(708, '2026-10-09T16:04:00.000Z') };
  const keys = (w) => w.calls.filter((c) => c.includes(' send-keys '));
  const limit = "  ⎿  You've hit your session limit · resets 3pm (Europe/Berlin)";
  const report = ['● Round 1 of #832:', '  1. No findings from Sonnet', '  2. Yes, the tests passed', limit, IDLE_PANE.split('\n').slice(4).join('\n')].join('\n');
  const w = world(stalled);
  try {
    w.pane = report;
    assert.match(w.tick(), /; NUDGED #708's conductor \(no heartbeat for 140 min, silent for 40 min, the pane shows the limit, the gate says GO\)$/);
    assert.equal(keys(w).length, 2);
    assert.deepEqual(w.comments.map(([, body]) => body.split(' ')[1]), ['**The'], 'one comment, the nudge’s; no question said');
  } finally {
    w.done();
  }
  for (const pane of [`${limit}\n Which one?\n   1. Wait\n   2. No`, `${limit}\n${IDLE_PANE}\n Esc to cancel`, `${limit}\n  Do you want to see more? (quoted)\n${IDLE_PANE}`]) {
    const x = world(stalled);
    try {
      x.pane = pane;
      assert.match(x.tick(), /not nudged: its pane shows a question waiting for a person/, pane);
      assert.deepEqual(keys(x), []);
    } finally {
      x.done();
    }
  }
});

const SELF_LOOP = 'until ! pgrep -f "rational-trains/ci/cloud-sweep.sh|rational-trains/ci/cloud-e2e.sh|codex-train.mjs" >/dev/null; do sleep 20; done';
const etime = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
const loopPs = (pid = 4400, loop = SELF_LOOP, seconds = 1620) => `${CONDUCTOR_PS}   ${pid}    4242   ${etime(seconds)} /bin/bash -c -l source /home/x/.claude/shell-snapshots/snapshot-bash.sh && eval '${loop.replace(/'/g, `'"'"'`)}' < /dev/null && pwd -P >| /tmp/claude-a1b2-cwd\n   ${pid + 1}    ${pid}   00:05 sleep 20\n`;
const QUIET_PANE = ['● Waiting for the sweep, the flows and Codex to finish.', '────────────────────────────────────────────────── 🚅 #708 conductor ─', '❯ ', '────────────────────────────────────────────────────────────────────────────', '  ⏵⏵ auto mode on · 1 shell · ↓ to manage', ''].join('\n');

test('#839 loopsOf: the wait loops under a conductor, and whether they can find themselves', () => {
  const w = world({ sessions: ['train-708'] });
  try {
    w.ps = loopPs();
    assert.deepEqual(loopsOf(w.c, w.run, 708), [{ pid: 4400, seconds: 1620, selfMatching: true }], 'its pid, its age and whether it finds itself; never its command (#882)');
    assert.ok(w.calls.includes('TMUX -L rt-trains list-panes -s -t =train-708 -F #{pane_pid}'));
    assert.ok(w.calls.includes('PS -A -o pid=,ppid=,etime=,args='));
    const classed = SELF_LOOP.replace('"rational-trains/ci/cloud-sweep.sh|rational-trains/ci/cloud-e2e.sh|codex-train.mjs"', '"[c]i/cloud-sweep.sh|[c]i/cloud-e2e.sh|[c]odex-train.mjs"');
    w.ps = loopPs(4400, classed);
    assert.equal(loopsOf(w.c, w.run, 708)[0].selfMatching, false, 'a character class does not match its own command line');
    w.ps = loopPs(4400, 'while kill -0 4300 2>/dev/null; do sleep 30; done');
    assert.deepEqual(loopsOf(w.c, w.run, 708).map((l) => [l.pid, l.selfMatching]), [[4400, false]]);
    w.ps = `${loopPs()}   4500    4401   00:05 bash -c until true; do sleep 1; done\n`;
    assert.deepEqual(loopsOf(w.c, w.run, 708).map((l) => l.pid), [4400]);
    w.ps = `${CONDUCTOR_PS}   4600       1   27:00 /bin/bash -c ${SELF_LOOP}\n   4700    4242   01:00 /bin/bash -c rational-trains/ci/cloud-test.sh\n   4800    4242   01:00 sleep 600\n`;
    assert.deepEqual(loopsOf(w.c, w.run, 708), []);
    w.ps = null;
    assert.equal(loopsOf(w.c, w.run, 708), null);
    w.ps = loopPs();
    w.panePids = null;
    assert.equal(loopsOf(w.c, w.run, 708), null);
  } finally {
    w.done();
  }
});

const GREP_LOOP = 'while ! grep -q PASS /tmp/sweep.log; do sleep 30; done';

test('#839 a conductor silent on a wait loop is named once, and not again at the next tick; a self-matching one is the alert\'s (#1586)', () => {
  const idle = { states: { 708: 'running' }, signal: RED, sessions: ['train-708'], silent: { 'train-708': 27 * 60 }, lock: lockOf(708) };
  const touched = (w) => w.calls.filter((c) => c.includes(' send-keys ') || c.includes(' kill-session '));
  const notices = (w) => w.comments.filter(([, body]) => body.startsWith('⏳'));
  const setUp = (over = {}) => {
    const w = world({ ...idle, ...over });
    w.pane = QUIET_PANE;
    w.ps = loopPs(4400, GREP_LOOP);
    w.gate = [2, 'GATE: WAIT (usage unreadable)\n'];
    return w;
  };

  const w = setUp();
  try {
    const first = w.tick();
    assert.ok(first.includes("; SAID #708's conductor is silent for 27 min on a wait loop (pid 4400);"), first);
    assert.equal(notices(w).length, 1);
    const [train, body] = notices(w)[0];
    assert.equal(train, 708);
    assert.match(body, /^⏳ \*\*#708's conductor has been silent for 27 min, waiting on a loop in its own shell\*\* \(2026-10-09 18:24 UTC\): pid 4400, running for 27 min\. Its command is not repeated here, since it may carry credentials; on the machine, `ps -o args= -p 4400` shows it\./);
    assert.ok(!body.includes('sweep.log'), 'the loop named by its pid, never its command (#882)');
    assert.match(body, /answers nothing, sends no key and kills nothing \(#839\)/);
    assert.deepEqual(touched(w), []);
    assert.deepEqual(JSON.parse(fs.readFileSync(w.f.state, 'utf8')).loop, { train: 708, pid: 4400, saidAt: NOW.toISOString() });

    const later = new Date(NOW.getTime() + 20 * 60_000);
    // The pane's last output unchanged (tmux's time, counted from NOW): 47 min of silence at `later`.
    assert.ok(w.tick({ now: later }).includes("; #708's conductor still silent on a wait loop (pid 4400), said at 2026-10-09T18:24:00.000Z"));
    assert.equal(notices(w).length, 1);

    w.ps = CONDUCTOR_PS;
    w.tick({ now: later });
    assert.equal(JSON.parse(fs.readFileSync(w.f.state, 'utf8')).loop, undefined);
    w.ps = loopPs(4900, GREP_LOOP, 1500);
    assert.match(w.tick({ now: later }), /SAID #708's conductor is silent for 47 min on a wait loop \(pid 4900\)/);
    assert.equal(notices(w).length, 2);
    w.ps = loopPs(5000, SELF_LOOP, 1500);
    const self = w.tick({ now: later });
    assert.match(self, /SAID and pushed a self-matching wait under #708's conductor \(pid 5000, 25 min\)/);
    assert.doesNotMatch(self, /on a wait loop \(pid 5000\)/, 'the alert says it, never the silence notice too');
    assert.equal(notices(w).length, 2);
    assert.deepEqual(touched(w), [], 'never a key, never a kill');
  } finally {
    w.done();
  }

  const busy = setUp({ silent: { 'train-708': (LOOP_MINUTES - 1) * 60 } });
  try {
    busy.tick();
    assert.equal(notices(busy).length, 0, 'a pane at work: no silence notice');
    busy.ps = loopPs(4400, SELF_LOOP);
    busy.tick();
    assert.equal(busy.comments.filter(([, body]) => body.startsWith('⛔')).length, 1, 'a self-matching wait is said whatever the pane does (#1586)');
  } finally {
    busy.done();
  }
  const refused = setUp();
  try {
    refused.commentsOk = false;
    assert.match(refused.tick(), /on a wait loop \(pid 4400\): said nowhere \(the comment failed; the next tick tries again\)/);
    refused.commentsOk = true;
    assert.match(refused.tick(), /SAID #708's conductor is silent for 27 min on a wait loop/);
    assert.equal(notices(refused).length, 1);
  } finally {
    refused.done();
  }
  const dry = setUp();
  try {
    assert.match(dry.tick({ dry: true }), /would say #708's conductor is silent for 27 min on a wait loop \(pid 4400\);/);
    assert.deepEqual([dry.comments.length, fs.existsSync(dry.f.state)], [0, false]);
  } finally {
    dry.done();
  }
  const blind = setUp();
  try {
    blind.ps = null;
    assert.match(blind.tick(), /the lock holds; #708 silent for 27 min, not nudged: the gate does not say GO yet/);
    assert.equal(notices(blind).length, 0);
  } finally {
    blind.done();
  }
});

// protects: the every-minute watch is started by the tick, left alone while it polls, and started again once it stops
test('#1586 the tick keeps the self-wait watch: started when none polls, left alone while one does', () => {
  const w = world({ states: { 708: 'running' }, signal: RED, sessions: ['train-708'], lock: lockOf(708) });
  try {
    w.pane = QUIET_PANE;
    w.ps = loopPs(4400, SELF_LOOP);
    const started = [];
    const watch = (n) => {
      started.push(n);
      return true;
    };
    assert.match(w.tick({ watch }), /SAID and pushed a self-matching wait under #708's conductor \(pid 4400, 27 min\); self-wait watch started for #708 \(tmux window self-wait, every 60 s\)/);
    assert.deepEqual(started, [708]);
    fs.writeFileSync(watchFile(w.c), JSON.stringify({ ...JSON.parse(fs.readFileSync(watchFile(w.c), 'utf8')), pid: 9100, at: NOW.toISOString() }));
    const calls = w.calls.length;
    assert.doesNotMatch(w.tick({ watch, now: new Date(NOW.getTime() + 2 * 60_000) }), /self-wait/, 'a watch that polled 2 min ago is left alone');
    assert.deepEqual(started, [708]);
    assert.ok(!w.calls.slice(calls).some((c) => c.startsWith('PS ')), 'nor read twice');
    assert.match(w.tick({ watch, now: new Date(NOW.getTime() + 4 * 60_000) }), /self-wait watch started for #708 \(tmux window/);
    assert.match(w.tick({ watch: () => false, now: new Date(NOW.getTime() + 8 * 60_000) }), /no self-wait watch for #708: its tmux window did not open/);
    assert.deepEqual(started, [708, 708]);
    assert.equal(w.comments.filter(([, body]) => body.startsWith('⛔')).length, 1, 'said once across them');
    assert.doesNotMatch(w.tick({ watch, dry: true, now: new Date(NOW.getTime() + 8 * 60_000) }), /self-wait watch started/);
  } finally {
    w.done();
  }
});

test('#839 the conductor idle on a loop is nudged once when the gate says GO, from the shared reading after a 429', async () => {
  const usage = await fakeUsage([LIMITED]);
  const h = gateHome();
  const idle = { states: { 708: 'running' }, signal: RED, sessions: ['train-708'], silent: { 'train-708': 27 * 60 }, lock: lockOf(708) };
  const keys = (w) => w.calls.filter((c) => c.includes(' send-keys '));
  try {
    const w = world(idle);
    try {
      w.pane = QUIET_PANE;
      w.ps = loopPs();
      w.realGate = gateEnv(h, usage);
      writeReading(h.cache, { ageS: 5 * 60 + 5, five: 45, week: 48 });
      const line = w.tick();
      assert.ok(line.endsWith("; NUDGED #708's conductor (no heartbeat for 140 min, silent for 27 min, a wait loop in its shell (pid 4400), the gate says GO)"), line);
      assert.equal(usage.requests(), 3, 'the gate asked, and was limited every time');
      assert.match(w.gateRuns[0], /from the cache, 5 min old: the endpoint said HTTPError 429, 3 tries\)\nweekly window left: 48(\.0)?% \(resets [^)]*\)\nGATE: GO\n$/);
      assert.deepEqual(keys(w), ['TMUX -L rt-trains send-keys -t =train-708: -l продолжай #708: ты ждёшь в цикле (pid 4400), а панель молчит 27 мин; проверь, не ждёт ли он сам себя', 'TMUX -L rt-trains send-keys -t =train-708: Enter']);
      const nudge = w.comments.find(([, body]) => body.startsWith('🔔'));
      assert.ok(nudge[1].includes('a wait loop alive in its shell (pid 4400), the gate saying GO (#839)'), nudge[1]);
      w.tick({ now: new Date(NOW.getTime() + 20 * 60_000) });
      assert.equal(keys(w).length, 2, 'once');
      assert.equal(w.comments.filter(([, body]) => body.startsWith('🔔')).length, 1);
    } finally {
      w.done();
    }

    const late = world(idle);
    try {
      late.pane = QUIET_PANE;
      late.ps = loopPs();
      late.realGate = gateEnv(h, usage);
      writeReading(h.cache, { ageS: 12 * 60, five: 45, week: 48 });
      assert.match(late.tick(), /#708 silent for 27 min, not nudged: the gate does not say GO yet \(/);
      assert.deepEqual(keys(late), []);
    } finally {
      late.done();
    }
    const plain = world(idle);
    try {
      plain.pane = QUIET_PANE;
      plain.realGate = gateEnv(h, usage);
      writeReading(h.cache, { ageS: 5 * 60, five: 45, week: 48 });
      assert.match(plain.tick(), /not nudged: no sign of the usage limit$/);
      assert.deepEqual(keys(plain), []);
    } finally {
      plain.done();
    }
  } finally {
    usage.close();
    h.done();
  }
});

const SECRET_LOOP = `until curl -sf -H "Authorization: Bearer s3cr3tT0ken" -d '{"password":"it'"'"'sAbc"}' -b "sid=c00kieV4l" "http://127.0.0.1:9/ready?token=abc123" && redis-cli -a r3disPw ping && mysql -pmy5qlPw -e 'select 1' && ! pgrep -f "curl -H Authorization: Bearer s3cr3tT0ken"; do sleep 20; done`;
const SECRETS = ['s3cr3tT0ken', 'sAbc', 'c00kieV4l', 'abc123', 'r3disPw', 'my5qlPw', 'curl', 'redis-cli', 'mysql'];

test("#882 a loop's command line is never printed, so none of its credentials can be", () => {
  const idle = { states: { 708: 'running' }, signal: RED, sessions: ['train-708'], silent: { 'train-708': 27 * 60 }, lock: lockOf(708) };
  const clean = (text, where) => {
    for (const secret of SECRETS) assert.ok(!String(text).includes(secret), `${where}: ${secret} is not there`);
  };
  for (const [gate, dry] of [[[2, 'GATE: WAIT (usage unreadable)\n'], false], [[2, 'GATE: WAIT (usage unreadable)\n'], true], [[0, 'GATE: GO\n'], false]]) {
    const w = world(idle);
    try {
      w.pane = QUIET_PANE;
      w.ps = loopPs(4400, SECRET_LOOP);
      w.gate = gate;
      const [loop] = loopsOf(w.c, w.run, 708);
      assert.deepEqual(loop, { pid: 4400, seconds: 1620, selfMatching: true }, 'read from the command as it runs');
      const line = w.tick({ dry });
      clean(line, 'the tick');
      assert.match(line, dry ? /would say and push a self-matching wait under #708's conductor \(pid 4400, 27 min\)/ : /SAID and pushed a self-matching wait under #708's conductor \(pid 4400, 27 min\)/);
      if (gate[0] === 0 && !dry) assert.match(line, /NUDGED #708's conductor \(.*a wait loop in its shell \(pid 4400\)/);
      if (!dry) assert.match(w.comments.find(([, body]) => body.startsWith('⛔'))[1], /matches the shell that runs it, so it finds itself and never ends/);
      for (const m of w.notices) clean(m, 'every push');
      if (gate[0] === 0) assert.ok(w.comments.some(([, body]) => body.startsWith('🔔')), 'nudged');
      for (const [, body] of w.comments) clean(body, 'every comment');
      for (const l of w.log()) clean(l, 'the log');
      for (const c of w.calls.filter((x) => x.includes(' send-keys '))) clean(c, 'the keys sent');
      if (fs.existsSync(w.f.state)) clean(fs.readFileSync(w.f.state, 'utf8'), 'the state file');
    } finally {
      w.done();
    }
  }
});

test('#882 the heartbeats are read where heartbeat.mjs writes them, whatever DISPATCH_STATE_DIR says', () => {
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-state-'));
  const beatAt = (w, at, line = '2 of 5 done; in progress: #702 (lane 1)') => {
    fs.mkdirSync(path.join(w.home, '.rational-trains'), { recursive: true });
    fs.writeFileSync(path.join(w.home, '.rational-trains', 'heartbeat-708.json'), JSON.stringify({ train: 708, at, line }));
  };
  try {
    const w = world({ signal: RED, states: { 708: 'running' }, lock: lockOf(708), env: { DISPATCH_STATE_DIR: elsewhere } });
    try {
      assert.equal(w.c.stateDir, elsewhere);
      assert.equal(w.c.beatDir, path.join(w.home, '.rational-trains'));
      beatAt(w, '2026-10-09T16:30:00.000Z');
      assert.match(lastSeen(w.c, 708, w.lock(), NOW), /^Its conductor was last seen at 2026-10-09 16:30 UTC, 114 min ago/);
      w.tick();
      assert.ok(w.notices[0].includes('last seen at 2026-10-09 16:30 UTC, 114 min ago'), w.notices[0]);
      assert.ok(fs.existsSync(path.join(elsewhere, 'dispatch-lock.json')), "the dispatcher's own files where the variable says");
    } finally {
      w.done();
    }
    fs.rmSync(path.join(elsewhere, 'dispatch-state.json'), { force: true });
    const alive = world({ signal: RED, states: { 708: 'running' }, sessions: ['train-708'], silent: { 'train-708': 40 * 60 }, lock: lockOf(708), env: { DISPATCH_STATE_DIR: elsewhere } });
    try {
      beatAt(alive, new Date(NOW.getTime() - 10 * 60_000).toISOString());
      const line = alive.tick();
      assert.doesNotMatch(line, /NUDGED|not nudged/, line);
      assert.deepEqual(alive.calls.filter((c) => c.includes(' send-keys ')), []);
    } finally {
      alive.done();
    }
  } finally {
    fs.rmSync(elsewhere, { recursive: true, force: true });
  }
});

test('#882 the prompt watch: a long title, the auto mode hint, two stops with one title, a new run, an unreadable time', () => {
  const running = (startedAt = new Date(NOW.getTime() - 10 * 60_000).toISOString()) => ({ states: { 708: 'running' }, signal: RED, sessions: ['train-708'], lock: lockOf(708, startedAt) });
  const asked = (w) => w.comments.filter(([, body]) => body.startsWith('⏸️'));

  const title = `Should the dispatcher keep waiting for ${'the cloud tests and the reviews of every car in this train, '.repeat(2)}or stop now?`;
  assert.ok(title.length > 120);
  const longPane = ['● Waiting.', '────────────────────────────────', ` ${title}`, ' ❯ 1. Yes', '   2. No', ' Enter to confirm · Esc to cancel'].join('\n');
  const long = promptOf(longPane);
  assert.equal(long.line, '❯ 1. Yes');
  assert.ok(long.question.length <= 120, long.question);
  assert.ok(long.question.endsWith('…') && title.startsWith(long.question.slice(0, -1)), long.question);

  const other = world({ ...running(), silent: { 'train-708': 2 * HOUR } });
  try {
    other.pane = ['────────────────────────────────', ' Turn auto mode off for the rest of this session?', ' ❯ 1. Yes', '   2. No', ' Enter to confirm · Esc to cancel'].join('\n');
    assert.match(other.tick(), /SAID #708's conductor is at a question for 120 min \("Turn auto mode off for the rest of this session\?"\)/);
    assert.doesNotMatch(asked(other)[0][1], /Don't show again/);
  } finally {
    other.done();
  }

  const two = world({ ...running(), silent: { 'train-708': 2 * HOUR } });
  try {
    two.pane = PERMISSION_PANE;
    assert.match(two.tick(), /SAID #708's conductor is at a question for 120 min \("Do you want to proceed\?"\)/);
    assert.match(two.tick(), /still at a question \("Do you want to proceed\?"\), said at/);
    two.pane = PERMISSION_PANE.replace('rm -rf /tmp/build   ', 'git push --force   ');
    assert.notEqual(two.pane, PERMISSION_PANE);
    assert.match(two.tick(), /SAID #708's conductor is at a question for 120 min \("Do you want to proceed\?"\)/);
    assert.match(two.tick(), /still at a question/);
    assert.equal(asked(two).length, 2);
    assert.ok(!fs.readFileSync(two.f.state, 'utf8').includes('git push'), 'the state file keeps a hash of the dialog, never its text');
  } finally {
    two.done();
  }

  const again = world({ ...running(), silent: { 'train-708': 2 * HOUR } });
  try {
    again.pane = AUTO_MODE_PANE;
    assert.match(again.tick(), /SAID #708's conductor is at a question/);
    fs.writeFileSync(again.f.lock, lockOf(708, new Date(NOW.getTime() - 5 * 60_000).toISOString()));
    assert.match(again.tick(), /SAID #708's conductor is at a question/);
    assert.equal(asked(again).length, 2);
    assert.match(again.tick(), /still at a question/);
  } finally {
    again.done();
  }

  const busy = world({ ...running(), silent: { 'train-708': 60 } });
  try {
    busy.pane = LIMIT_MENU_PANE;
    assert.match(busy.tick(), /the lock holds$/);
    const saved = JSON.parse(fs.readFileSync(busy.f.state, 'utf8'));
    fs.writeFileSync(busy.f.state, JSON.stringify({ ...saved, prompt: { ...saved.prompt, seenAt: 'not a time' } }));
    const at = (min) => new Date(NOW.getTime() + min * 60_000);
    busy.silent['train-708'] = 60 - 60; // written at `at(1)`
    assert.match(busy.tick({ now: at(1) }), /the lock holds$/);
    assert.equal(JSON.parse(fs.readFileSync(busy.f.state, 'utf8')).prompt.seenAt, at(1).toISOString(), 'the time rewritten');
    busy.silent['train-708'] = 60 - (1 + PROMPT_MINUTES) * 60; // still written a minute before
    assert.match(busy.tick({ now: at(1 + PROMPT_MINUTES) }), /SAID #708's conductor is at a question for 5 min \("What do you want to do\?"\)/);
  } finally {
    busy.done();
  }
});

test('#1181 C7: two permission prompts that differ only in line 1 of a 14-line command are two stops', () => {
  const pane = (first) => [
    '╭──────────────────────────────────────────────╮',
    '│ Bash command                                  │',
    '│                                               │',
    `│   ${first.padEnd(44)}│`,
    ...Array.from({ length: 13 }, (_, i) => `│   line ${String(i + 2).padEnd(39)}│`),
    '│                                               │',
    '│ Do you want to proceed?                       │',
    '│ ❯ 1. Yes                                      │',
    '│   2. No, and tell Claude what to do (esc)     │',
    '╰──────────────────────────────────────────────╯',
  ].join('\n');
  const startedAt = new Date(NOW.getTime() - 10 * 60_000).toISOString();
  const w = world({ states: { 708: 'running' }, signal: RED, sessions: ['train-708'], lock: lockOf(708, startedAt), silent: { 'train-708': 2 * HOUR } });
  try {
    w.pane = pane("cat <<'EOF' > /tmp/a");
    assert.match(w.tick(), /SAID #708's conductor is at a question for 120 min \("Do you want to proceed\?"\)/);
    assert.match(w.tick(), /still at a question/);
    w.pane = pane("cat <<'EOF' > /tmp/b");
    assert.match(w.tick(), /SAID #708's conductor is at a question for 120 min \("Do you want to proceed\?"\)/, 'the second command is a new stop');
    assert.equal(w.comments.filter(([, body]) => body.startsWith('⏸️')).length, 2);
  } finally {
    w.done();
  }
});

const LANE_PROMPT_PANE = (command = 'git switch fix/1531-closeout --token=sekret-1534') => [
  '● Agent(car #1531) is moving its worktree',
  '──────────────────────────────────────────────────',
  ' Bash command',
  '',
  `   ${command}`,
  '   Move the sandbox onto the car branch',
  '',
  ' Do you want to proceed?',
  ' ❯ 1. Yes',
  "   2. Yes, and don't ask again for git switch commands in /home/x/repo/.claude/worktrees/agent-1",
  '   3. No, and tell Claude what to do differently (esc)',
].join('\n');
const EDIT_PROMPT_PANE = ['──────────────────────────────────────────────────', ' Edit file', ' apps/web/.env', ' + KEY=sekret-1534', ' Do you want to make this edit to .env?', ' ❯ 1. Yes', '   2. No'].join('\n');
const AFTER_NO_PANE = ['  ⎿  User rejected the tool use', '──────────────────────────────────────────────────', '❯ ', '──────────────────────────────────────────────────', '  ⏵⏵ auto mode on'].join('\n');

test('#1534 promptAt: a permission prompt, its No and the command without its arguments', () => {
  assert.deepEqual(promptAt(PERMISSION_PANE).permission, { key: 'Escape', command: 'rm …', question: 'Do you want to proceed?' });
  assert.deepEqual(promptAt(LANE_PROMPT_PANE()).permission, { key: 'Escape', command: 'git switch …', question: 'Do you want to proceed?' });
  assert.deepEqual(promptAt(LANE_PROMPT_PANE('pnpm install')).permission, { key: 'Escape', command: 'pnpm install', question: 'Do you want to proceed?' }, 'all of it named: no cut mark');
  assert.deepEqual(promptAt(LANE_PROMPT_PANE("TOKEN=sekret-1534 node x.mjs")).permission, { key: 'Escape', command: null, question: 'Do you want to proceed?' }, 'an assignment first: nothing named');
  assert.deepEqual(promptAt(LANE_PROMPT_PANE('curl -H "Authorization: Bearer sekret-1534" https://x')).permission, { key: 'Escape', command: 'curl …', question: 'Do you want to proceed?' });
  for (const [cmd, named] of [['echo ghpSekret1534 more', 'echo …'], ['mysql prodpass', 'mysql …'], ['cat id_rsa', 'cat …'], ['git push --force', 'git push …'], ['git ghpSekret1534', 'git …'], ['gh pr view 1554', 'gh pr …']]) {
    assert.equal(promptAt(LANE_PROMPT_PANE(cmd)).permission.command, named, cmd);
  }
  assert.deepEqual(promptAt(EDIT_PROMPT_PANE).permission, { key: '2', command: 'Edit file', question: 'Do you want to make …?' }, 'a numbered No; another tool named by its title; the question without its file');
  assert.deepEqual(promptAt('Do you want to proceed?\n❯ 1. Yes\n  2. No\n').permission, { key: '2', command: null, question: 'Do you want to proceed?' }, 'no title above it');
  const heredoc = ['──────────────────────────────', ' Bash command', '', "   cat <<'EOF' > /tmp/x", ...Array.from({ length: 45 }, (_, i) => `   API_KEY=sekret-1534-${i}`), '   EOF', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No, and tell Claude what to do differently (esc)'].join('\n');
  assert.deepEqual(promptAt(heredoc).permission, { key: 'Escape', command: null, question: 'Do you want to proceed?' });
  assert.equal(promptAt(EDIT_PROMPT_PANE.replace(' Edit file', ' Password hunter2')).permission.command, null, 'a line that is no known title names nothing');
  for (const pane of [AUTO_MODE_PANE, LIMIT_MENU_PANE, IDLE_PANE, NUMBERED_INPUT_PANE, ['────────────────', ' Turn auto mode off for the rest of this session?', ' ❯ 1. Yes', '   2. No', ' Enter to confirm · Esc to cancel'].join('\n'), 'Do you want to proceed?\n❯ 1. Yes\n  2. Yes, and allow all\n']) {
    assert.equal(promptAt(pane)?.permission ?? null, null, pane.split('\n').find((l) => l.trim()));
  }
  const all = JSON.stringify([LANE_PROMPT_PANE(), EDIT_PROMPT_PANE, heredoc].map((p) => promptAt(p).permission));
  assert.ok(!/sekret|fix\/1531|\.env|--token/.test(all), all);
});

test('#1534 a permission prompt in a train pane is answered No, its one key alone, and the No recorded', () => {
  const startedAt = new Date(NOW.getTime() - 30 * 60_000).toISOString();
  const keys = (w) => w.calls.filter((c) => c.includes(' send-keys ')).map((c) => c.replace('TMUX -L rt-trains send-keys -t =train-708: ', ''));
  const w = world({ states: { 708: 'running' }, signal: RED, sessions: ['train-708'], lock: lockOf(708, startedAt), silent: { 'train-708': 6 * 60 } });
  try {
    w.pane = LANE_PROMPT_PANE();
    w.onKeys = (k) => {
      if (k[0] === 'Escape' || k[0] === '2') w.pane = AFTER_NO_PANE;
    };
    const line = w.tick();
    assert.ok(line.endsWith('; ANSWERED No to #708\'s permission prompt for "git switch …" (6 min, No 1 in this run): nothing typed after it, no doorbell armed (the ring waits)'), line);
    assert.deepEqual(keys(w), ['Escape'], 'the No alone (#1561): no reason typed, no Enter, never a Yes');
    const captures = w.calls.filter((c) => c.includes(' capture-pane '));
    assert.ok(captures.length >= 3, 'read, read again before the key, read after it');
    const key = w.calls.findIndex((c) => c.endsWith(': Escape'));
    assert.match(w.calls[key - 1], / capture-pane /, 'the pane read right before the key');
    assert.match(w.calls[key + 1], / capture-pane /, 'and right after it');
    assert.equal(w.comments.length, 1);
    const [n, body] = w.comments[0];
    assert.equal(n, 708);
    assert.match(body, /^🚫 \*\*The dispatcher answered No to a permission prompt\*\* in #708's pane \(tmux `train-708`, the conductor or one of its lanes\) at 2026-10-09 18:24 UTC: `Do you want to proceed\?`, for `git switch …`, standing 6 min\. A Yes stays a person's act; a No is the dispatcher's \(#1534\)\. Nothing was typed after the No \(#1561\): Claude Code's own denial tells the session the call was refused\. A lane's refused call goes back to the lane/);
    assert.match(body, /The 1st No in this run of the conductor: no push\./);
    assert.deepEqual(w.notices, [], 'no push for a No that needed nobody');
    assert.equal(w.rows.length, 1);
    assert.deepEqual({ ...w.rows[0], event_id: undefined, recorded_at: undefined }, { event_id: undefined, train_issue: 708, ts: NOW.toISOString(), recorded_at: undefined, source: 'dispatcher', stage: REFUSED_STAGE, car_issue: null, pr: null, lane: null, detail: 'git switch … · tmux train-708 · No 1 in this run', link: null, exception_session_pct: null, new_error_types: null });
    const state = fs.readFileSync(w.f.state, 'utf8');
    for (const text of [body, JSON.stringify(w.rows), state, line]) assert.ok(!/sekret|fix\/1531|--token|agent-1/.test(text), text);
    assert.deepEqual(JSON.parse(state).refused, { train: 708, startedAt, count: 1, at: NOW.toISOString() });

    assert.match(w.tick(), /the lock holds$/);
    w.pane = LANE_PROMPT_PANE('git reset --hard origin/train/0.5.30');
    assert.ok(w.tick().endsWith('; ANSWERED No to #708\'s permission prompt for "git reset …" (6 min, No 2 in this run): nothing typed after it, no doorbell armed (the ring waits), the owner pushed'));
    assert.equal(w.notices.length, 1);
    assert.match(w.notices[0], /^Train dispatcher: #708's conductor met another permission prompt after an earlier No in this run, and the dispatcher answered No again \(the 2nd No in this run\), for "git reset …"\./);
    assert.match(w.comments[1][1], /The 2nd No in this run of the conductor: the owner got a push\./);
    assert.equal(w.rows.length, 2);
    assert.notEqual(w.rows[0].event_id, w.rows[1].event_id, 'two Nos, two events');
    assert.ok(!keys(w).some((k) => k === '1' || /^y$/i.test(k)), 'never a Yes');

    fs.writeFileSync(w.f.lock, lockOf(708, new Date(NOW.getTime() - 5 * 60_000).toISOString()));
    w.pane = EDIT_PROMPT_PANE;
    assert.ok(w.tick().endsWith('; ANSWERED No to #708\'s permission prompt for "Edit file" (6 min, No 1 in this run): nothing typed after it, no doorbell armed (the ring waits)'));
    assert.equal(keys(w).at(-1), '2', 'the numbered No, and nothing after it');
    assert.equal(keys(w).length, 3, 'one key a No');
    assert.match(w.comments.at(-1)[1], /: `Do you want to make …\?`, for `Edit file`/);
    assert.ok(!/\.env|sekret/.test(w.comments.at(-1)[1] + JSON.stringify(w.rows)), 'the file it would edit is not named');
    assert.equal(w.notices.length, 1);
  } finally {
    w.done();
  }
});

// protects: a conductor an older dispatcher started on the socket's old name is still watched, answered and closed there (#494)
test('#494 a conductor on the old socket: its lock holds, its prompt is answered No there, and a finished one is closed there', () => {
  const startedAt = new Date(NOW.getTime() - 30 * 60_000).toISOString();
  const old = `${JSON.stringify({ train: 708, session: 'train-708', socket: OLD_MACHINE_NAMES.socket, light: '🟢', startedAt })}\n`;
  const w = world({ states: { 708: 'running', 699: 'arrived' }, signal: RED, oldSessions: ['train-708', 'train-699'], lock: old, silent: { 'train-708': 6 * 60, 'train-699': 20 * 60 } });
  try {
    w.pane = LANE_PROMPT_PANE();
    w.onKeys = (k) => {
      if (k[0] === 'Escape') w.pane = AFTER_NO_PANE;
    };
    const line = w.tick();
    assert.match(line, /#708 is running, its conductor alive \(tmux train-708\): the lock holds; ANSWERED No to #708's permission prompt/, line);
    assert.match(line, /CLOSED tmux train-699 \(#699 is arrived, silent for 20 min\)/, 'a finished session the lock does not name, found on the old socket');
    assert.equal(w.started(), 0, 'never started twice beside it');
    const pane = w.calls.filter((c) => c.startsWith('TMUX ') && !/ (has-session|list-sessions) /.test(c));
    assert.ok(pane.length > 4, pane.join('\n'));
    for (const call of pane) assert.ok(call.startsWith(`TMUX -L ${OLD_MACHINE_NAMES.socket} `), 'every read, key and close on the socket the session is on');
    assert.deepEqual(w.closes(), [`TMUX -L ${OLD_MACHINE_NAMES.socket} kill-session -t =train-699`]);
    assert.deepEqual([...w.oldSessions], ['train-708']);
    assert.match(w.comments.find(([n]) => n === 708)?.[1] ?? '', /^🚫 \*\*The dispatcher answered No/);
  } finally {
    w.done();
  }
});

test('#1534 the No only where it is safe, and said as before where it is not', () => {
  const running = (over = {}) => ({ states: { 708: 'running' }, signal: RED, sessions: ['train-708'], lock: lockOf(708, new Date(NOW.getTime() - 30 * 60_000).toISOString()), silent: { 'train-708': 6 * 60 }, ...over });
  const keys = (w) => w.calls.filter((c) => c.includes(' send-keys '));

  const fresh = world(running({ silent: { 'train-708': 60 } }));
  try {
    fresh.pane = LANE_PROMPT_PANE();
    assert.match(fresh.tick(), /the lock holds$/, 'a minute old: not yet');
    assert.deepEqual(keys(fresh), []);
  } finally {
    fresh.done();
  }

  const attached = world(running({ attached: ['train-708'] }));
  try {
    attached.pane = LANE_PROMPT_PANE();
    assert.ok(attached.tick().endsWith('; SAID #708\'s conductor is at a question for 6 min ("Do you want to proceed?"), not answered No: a person is attached to the session'));
    assert.deepEqual(keys(attached), []);
    assert.match(attached.comments[0][1], /the dispatcher answers a permission prompt No and never Yes \(#1534\), and this one is still open: not answered No: a person is attached/);
    assert.equal(attached.rows.length, 0);
  } finally {
    attached.done();
  }

  const moved = world(running());
  try {
    const reads = () => moved.calls.filter((c) => c.includes(' capture-pane ')).length;
    Object.defineProperty(moved, 'pane', { get: () => (reads() <= 1 ? LANE_PROMPT_PANE() : LANE_PROMPT_PANE('git push --force')), configurable: true });
    assert.ok(moved.tick().includes("; #708's permission prompt changed during the tick: not answered, read again at the next tick"));
    assert.deepEqual(keys(moved), []);
    assert.equal(moved.comments.length, 0);
  } finally {
    moved.done();
  }

  const failing = world(running());
  try {
    failing.pane = LANE_PROMPT_PANE();
    failing.keysFail = true;
    assert.ok(failing.tick().endsWith('; SAID #708\'s conductor is at a question for 6 min ("Do you want to proceed?"), the No could not be sent (tmux: no current client)'));
    assert.equal(keys(failing).length, 1, 'the one No tried, no text after it');
    assert.match(failing.notices[0], /It is a permission prompt the dispatcher could not answer No \(the No could not be sent/);
  } finally {
    failing.done();
  }
  const unread = world(running());
  try {
    unread.pane = LANE_PROMPT_PANE();
    unread.onKeys = () => {
      unread.pane = null;
    };
    assert.match(unread.tick(), /SAID #708's conductor is at a question for 6 min \("Do you want to proceed\?"\), the No was sent, and the pane could not be read after it/);
    assert.equal(keys(unread).length, 1);
  } finally {
    unread.done();
  }

  const next = world(running());
  try {
    next.pane = LANE_PROMPT_PANE();
    next.onKeys = (k) => {
      if (k[0] === 'Escape') next.pane = LANE_PROMPT_PANE('pnpm install');
    };
    assert.ok(next.tick().endsWith('; ANSWERED No to #708\'s permission prompt for "git switch …" (6 min, No 1 in this run): nothing typed after it, no doorbell armed (the ring waits), another question already on the pane'));
    assert.deepEqual(keys(next), ['TMUX -L rt-trains send-keys -t =train-708: Escape'], 'no text, no Enter under the new prompt');
    assert.match(next.comments[0][1], /refused; another question was already on the pane, and the next tick reads it afresh\./);
    assert.equal(next.rows[0].detail, 'git switch … · tmux train-708 · No 1 in this run');
  } finally {
    next.done();
  }

  const dry = world(running());
  try {
    dry.pane = LANE_PROMPT_PANE();
    const said = dry.tick({ dry: true });
    assert.ok(said.includes('; would answer No to #708\'s permission prompt for "git switch …" (6 min), its one key and nothing after it;'), said);
    assert.deepEqual(keys(dry), []);
    assert.equal(dry.comments.length, 0);
    assert.equal(dry.rows.length, 0);
    assert.ok(!fs.existsSync(dry.f.state));
    dry.onKeys = () => {
      dry.pane = AFTER_NO_PANE;
    };
    const r = runTick({ c: dry.c, run: dry.run, notify: dry.notify, sleep: () => {}, now: NOW, repo: () => NO_REPO });
    assert.equal(r.ok, true);
    assert.deepEqual(r.rows.map((x) => x.stage), [REFUSED_STAGE]);
    assert.deepEqual(runTick({ c: dry.c, run: dry.run, notify: dry.notify, sleep: () => {}, now: NOW, repo: () => NO_REPO, dry: true }).rows, []);
  } finally {
    dry.done();
  }
});

test('#1561 C1: a prompt that appears after the No meets no key from the dispatcher', () => {
  const running = () => ({ states: { 708: 'running' }, signal: RED, sessions: ['train-708'], lock: lockOf(708, new Date(NOW.getTime() - 30 * 60_000).toISOString()), silent: { 'train-708': 6 * 60 } });
  for (const [first, no] of [[LANE_PROMPT_PANE(), 'Escape'], [EDIT_PROMPT_PANE, '2']]) {
    const w = world(running());
    try {
      const second = LANE_PROMPT_PANE('pnpm publish --otp 153412');
      let noAt = -1;
      Object.defineProperty(w, 'pane', {
        get: () => {
          if (noAt < 0) return first;
          const reads = w.calls.slice(noAt).filter((c) => c.includes(' capture-pane ')).length;
          return reads <= 1 ? AFTER_NO_PANE : second;
        },
        configurable: true,
      });
      w.onKeys = (k) => {
        if (noAt < 0 && k[0] === no) noAt = w.calls.length;
      };
      const line = w.tick();
      const keys = w.calls.filter((c) => c.includes(' send-keys '));
      assert.deepEqual(keys, [`TMUX -L rt-trains send-keys -t =train-708: ${no}`], `${no}: the No alone`);
      assert.ok(line.includes(': nothing typed after it'), line);
      w.onKeys = (k) => {
        if (k[0] === 'Escape') noAt = Infinity;
      };
      assert.match(w.tick(), /ANSWERED No to #708's permission prompt for "pnpm publish …"/);
      assert.deepEqual(w.calls.filter((c) => c.includes(' send-keys ')).map((c) => c.split(': ').at(-1)), [no, 'Escape'], 'two prompts, two Nos, nothing else');

      const early = world(running());
      try {
        early.pane = first;
        early.onKeys = (k) => {
          if (k[0] === no) early.pane = second;
        };
        assert.ok(early.tick().includes(': nothing typed after it, no doorbell armed (the ring waits), another question already on the pane'));
        assert.deepEqual(early.calls.filter((c) => c.includes(' send-keys ')), [`TMUX -L rt-trains send-keys -t =train-708: ${no}`]);
        early.onKeys = (k) => {
          if (k[0] === 'Escape') early.pane = AFTER_NO_PANE;
        };
        assert.ok(early.tick().includes(`ANSWERED No to #708's permission prompt for "pnpm publish …"`));
        const all = early.calls.filter((c) => c.includes(' send-keys ')).map((c) => c.replace('TMUX -L rt-trains send-keys -t =train-708: ', ''));
        assert.deepEqual(all, [no, 'Escape'], 'two prompts, two Nos, nothing else');
      } finally {
        early.done();
      }
    } finally {
      w.done();
    }
  }
});

test('#1561 answerNo sends the No and no other key', () => {
  const src = fs.readFileSync(path.join(systemRoot(), 'train/dispatch.mjs'), 'utf8');
  const start = src.indexOf('\nfunction answerNo(');
  assert.ok(start > 0, 'answerNo is where it was');
  const body = src.slice(start, src.indexOf('\n}\n', start));
  assert.equal(body.match(/'send-keys'/g)?.length, 1, 'one send-keys: the No');
  assert.doesNotMatch(body, /'Enter'|'-l'|\bC-m\b/, 'no Enter and no typed text');
});

const doorbellPs = (train = 708, pid = 4500) => `${CONDUCTOR_PS}   ${pid}    4242   10:00 /bin/bash -c -l source /home/x/.claude/shell-snapshots/snapshot-bash.sh && eval '/home/x/rt-dispatcher/rational-trains/train/dispatch.sh --doorbell ${train}' < /dev/null && pwd -P >| /tmp/claude-a1b2-cwd\n   ${pid + 1}    ${pid}   10:00 node /home/x/rt-dispatcher/rational-trains/train/dispatch.mjs --doorbell ${train}\n`;
const runningNo = (over = {}) => ({ states: { 708: 'running' }, signal: RED, sessions: ['train-708'], lock: lockOf(708, new Date(NOW.getTime() - 30 * 60_000).toISOString()), silent: { 'train-708': 6 * 60 }, ...over });

test('#1565 doorbellOf: an armed doorbell under the pane, by its train, and never a wait loop', () => {
  const w = world(runningNo());
  try {
    w.ps = doorbellPs();
    assert.deepEqual(doorbellOf(w.c, w.run, 708), { pid: 4500 });
    assert.deepEqual(loopsOf(w.c, w.run, 708), [], 'no wait loop: no until/while, no sleep');
    w.ps = doorbellPs(7080);
    assert.equal(doorbellOf(w.c, w.run, 708), false, "another train's doorbell is not this one's");
    w.ps = doorbellPs().replace(/\n.*dispatch\.mjs.*\n$/, '\n').replace("eval '/home/x/rt-dispatcher/rational-trains/train/dispatch.sh --doorbell 708'", "eval ''\\''/home/x/my dir/rational-trains/train/dispatch.sh'\\'' --doorbell 708'");
    assert.deepEqual(doorbellOf(w.c, w.run, 708), { pid: 4500 }, 'a quoted path, as quote() writes one with a space');
    w.ps = CONDUCTOR_PS;
    assert.equal(doorbellOf(w.c, w.run, 708), false);
    w.ps = null;
    assert.equal(doorbellOf(w.c, w.run, 708), null, 'ps unreadable: not known, never "none"');
    w.ps = doorbellPs();
    w.panePids = null;
    assert.equal(doorbellOf(w.c, w.run, 708), null);
  } finally {
    w.done();
  }
});

test('#1565 after a No, the doorbell tells the conductor the path is blocked, and no key does', () => {
  const w = world(runningNo());
  try {
    w.ps = doorbellPs();
    w.pane = LANE_PROMPT_PANE();
    w.onKeys = (k) => {
      if (k[0] === 'Escape') w.pane = AFTER_NO_PANE;
    };
    const line = w.tick();
    assert.ok(line.endsWith('ANSWERED No to #708\'s permission prompt for "git switch …" (6 min, No 1 in this run): nothing typed after it, the doorbell rang (pid 4500)'), line);
    assert.deepEqual(w.calls.filter((c) => c.includes(' send-keys ')), ['TMUX -L rt-trains send-keys -t =train-708: Escape'], 'the No alone: the reason goes by the doorbell');
    assert.match(w.comments[0][1], /a call of the conductor's own ends its turn, as that denial asks, and its doorbell rang \(#1565, pid 4500\): the background command it armed at its start ends now and wakes it with the reason, this path is blocked, find another way\./);
    const held = JSON.parse(fs.readFileSync(doorbellFile(w.c, 708), 'utf8'));
    assert.equal(held.rings.length, 1);
    assert.ok(!/sekret|fix\/1531|--token/.test(JSON.stringify(held)), 'the ring carries no argument');

    let slept = 0;
    const text = doorbell(w.c, 708, { lock: w.f.lock, sleep: () => slept++, waits: 3 });
    assert.equal(slept, 0, 'a ring already there: no wait');
    assert.match(text, /^Your doorbell rang, #708 \(#1565\): the train dispatcher answered No to a permission prompt in your pane \(#1534\)\.\n- at 2026-10-09 18:24 UTC: "Do you want to proceed\?", for "git switch …", the 1st No in this run\n/);
    assert.match(text, /This path is blocked: find another way\. Nobody else will answer, so do not wait for one\./);
    assert.match(text, /If the refused call was yours: do not run it again, in this shape or another/);
    assert.ok(text.endsWith(`keep it armed until #708 reads arrived: ${doorbellCommand(w.c, 708)}`), text);
    assert.match(doorbellCommand(w.c, 708), new RegExp(String.raw`${systemPrefix()}train\/dispatch\.sh --doorbell 708$`));
    assert.ok(!/sekret|fix\/1531|--token/.test(text), text);
    assert.ok(!fs.existsSync(doorbellFile(w.c, 708)), 'taken: the ring is gone');
    assert.equal(doorbell(w.c, 708, { lock: w.f.lock, sleep: () => {}, waits: 2 }), null, 'a ring is said once');

    let looks = 0;
    const later = doorbell(w.c, 708, { lock: w.f.lock,
      sleep: (ms) => {
        assert.equal(ms, DOORBELL_POLL_MS);
        if (++looks === 2) ringDoorbell(w.c, 708, { startedAt: w.lock().startedAt, at: NOW.toISOString(), command: 'pnpm install', question: 'Do you want to proceed?', count: 2 });
      },
      waits: 10,
    });
    assert.equal(looks, 2);
    assert.match(later, /for "pnpm install", the 2nd No in this run/);
  } finally {
    w.done();
  }
});

test('#1565 a doorbell that takes the ring at once is still said to have rung', () => {
  const w = world(runningNo());
  try {
    Object.defineProperty(w, 'ps', { get: () => (fs.existsSync(doorbellFile(w.c, 708)) ? CONDUCTOR_PS : doorbellPs()), configurable: true });
    w.pane = LANE_PROMPT_PANE();
    w.onKeys = (k) => {
      if (k[0] === 'Escape') w.pane = AFTER_NO_PANE;
    };
    const line = w.tick();
    assert.ok(line.endsWith(': nothing typed after it, the doorbell rang (pid 4500)'), line);
    assert.match(w.comments[0][1], /its doorbell rang \(#1565, pid 4500\)/);
    assert.ok(fs.existsSync(doorbellFile(w.c, 708)), 'the ring is written all the same');
  } finally {
    w.done();
  }
});

test('#1565 C1 replayed against the doorbell: the queued prompt gets no key, and the ring still lands', () => {
  for (const armed of [true, false]) {
    const w = world(runningNo());
    try {
      if (armed) w.ps = doorbellPs();
      const second = LANE_PROMPT_PANE('pnpm publish --otp 153412');
      let noAt = -1;
      Object.defineProperty(w, 'pane', {
        get: () => (noAt < 0 ? LANE_PROMPT_PANE() : second),
        configurable: true,
      });
      w.onKeys = (k) => {
        if (noAt < 0 && k[0] === 'Escape') noAt = w.calls.length;
      };
      const line = w.tick();
      assert.deepEqual(w.calls.filter((c) => c.includes(' send-keys ')), ['TMUX -L rt-trains send-keys -t =train-708: Escape'], `${armed}: the No alone, nothing under the queued prompt`);
      assert.ok(line.includes(armed ? 'the doorbell rang (pid 4500), another question already on the pane' : 'no doorbell armed (the ring waits), another question already on the pane'), line);
      if (!armed) assert.match(w.comments[0][1], /no doorbell is armed under its pane \(#1565\), so nothing tells it why yet: the ring waits for the next doorbell it arms/);
      assert.match(doorbell(w.c, 708, { lock: w.f.lock, sleep: () => {}, waits: 1 }), /for "git switch …", the 1st No in this run/);
    } finally {
      w.done();
    }
  }
});

test('#1565 a ring of an earlier run is dropped, and a dry run rings nothing', () => {
  const w = world(runningNo());
  try {
    const now = w.lock().startedAt;
    const ring = (startedAt, command) => ({ startedAt, at: NOW.toISOString(), command, question: 'Do you want to proceed?', count: 1 });
    ringDoorbell(w.c, 708, ring('2026-10-09T10:00:00.000Z', 'git push …'));
    assert.deepEqual(takeRings(w.c, 708, w.f.lock), [], "the lock's run is another: dropped");
    ringDoorbell(w.c, 708, ring('2026-10-09T10:00:00.000Z', 'git push …'));
    ringDoorbell(w.c, 708, ring(now, 'git switch …'));
    assert.deepEqual(JSON.parse(fs.readFileSync(doorbellFile(w.c, 708), 'utf8')).rings.map((r) => r.command), ['git switch …'], 'an earlier run dropped on write');
    ringDoorbell(w.c, 708, ring(now, 'pnpm install'));
    assert.deepEqual(takeRings(w.c, 708, w.f.lock).map((r) => r.command), ['git switch …', 'pnpm install'], 'two Nos, one wake');
    fs.rmSync(w.f.lock);
    ringDoorbell(w.c, 708, ring('2026-10-09T10:00:00.000Z', 'git push …'));
    assert.deepEqual(takeRings(w.c, 708, w.f.lock).map((r) => r.command), ['git push …'], 'no lock: said rather than lost');
    assert.deepEqual(takeRings(w.c, 709, w.f.lock), []);

    const dry = world(runningNo());
    try {
      dry.ps = doorbellPs();
      dry.pane = LANE_PROMPT_PANE();
      dry.tick({ dry: true });
      assert.ok(!fs.existsSync(doorbellFile(dry.c, 708)));
    } finally {
      dry.done();
    }
  } finally {
    w.done();
  }
});

test('#1565 dispatch.sh --doorbell ends with the reason when the No rings it', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'doorbell-'));
  try {
    const env = { PATH: process.env.PATH, HOME: home, DISPATCH_STATE_DIR: path.join(home, 'state') };
    for (const bad of [['--doorbell'], ['--doorbell', 'x'], ['--doorbell', '708', '709']]) {
      const r = spawnSync(DISPATCH, bad, { env, encoding: 'utf8', timeout: 30_000 });
      assert.equal(r.status, 64, bad.join(' '));
    }
    const c = config(env);
    const child = spawn(DISPATCH, ['--doorbell', '708'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    const ended = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(child.exitCode, null, 'no ring: it waits');
    const rungAt = Date.now();
    assert.ok(ringDoorbell(c, 708, { startedAt: null, at: NOW.toISOString(), command: 'git switch …', question: 'Do you want to proceed?', count: 1 }));
    const timer = setTimeout(() => child.kill(), 20_000);
    const code = await ended;
    clearTimeout(timer);
    assert.equal(code, 0, out);
    assert.ok(Date.now() - rungAt < 15_000);
    assert.match(out, /^Your doorbell rang, #708 \(#1565\)/);
    assert.match(out, /This path is blocked: find another way\./);
    assert.ok(out.includes(`--doorbell 708\n`), 'it says how to arm it again');
    assert.ok(!fs.existsSync(doorbellFile(c, 708)));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// protects: a tick that dies, a conductor started without its rules, or a home path posted, where the release origin/main pins cannot be read (integration)
test('#2760 a pinned release that is not installed starts no conductor, and the owner is told what installs it', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-pin-'));
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { stdio: 'ignore' });
  putAll(repo, pinned(unlayable('0.9.7')));
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-qm', 'x');
  git('remote', 'add', 'origin', repo);
  git('fetch', '-q', 'origin');
  const w = world({ env: { DISPATCH_SOURCE: repo } });
  try {
    const at = path.join(w.home, '.local/share/rational-trains/versions/0.9.7');
    putAll(at, { 'manifest.json': '{}' });
    assert.match(w.tick(), /not started: its conductor's rules cannot be read \(the installed release 0\.9\.7 is not the one rational-trains\.pin names, .* remove ~\/\.local\/share\/rational-trains\/versions\/0\.9\.7, then /);
    assert.ok(!w.comments[0][1].includes(w.home), 'the comment names no home path');
    fs.rmSync(at, { recursive: true });
    fs.rmSync(w.f.state);
    w.comments.length = 0;
    assert.match(w.tick(), /not started: its conductor's rules cannot be read \(release 0\.9\.7 is not installed on this machine: .* installs it\); reported/);
    assert.deepEqual([w.started(), w.lock(), w.states[708]], [0, null, 'ready']);
    assert.match(w.comments[0][1], /\*\*The dispatcher did not start #708:\*\* its conductor's rules cannot be read/);
    assert.match(w.tick(), /reported 2026-/, 'said once');
    assert.equal(w.comments.length, 1);
  } finally {
    w.done();
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('#1565 the start prompt asks for the doorbell, with its command', () => {
  const r = { conductorModel: 'm', conductorEffort: 'medium', subagentModel: 's', developerEffort: 'high' };
  const started = conductorCommand({ checkout: '/x', claude: 'claude', roles: r }, 1595, '🟢').at(-1);
  const command = `${path.join(systemRoot(), 'train/dispatch.sh')} --doorbell 1595`;
  assert.ok(started.includes(`The doorbell (#1565): right after the push, run ${command} with run_in_background, and arm it again each time it rings, until #1595 reads arrived; it ends only when the dispatcher has answered a permission prompt in your pane No, and what it prints is the reason (this path is blocked, find another way), never a person to wait for.`), started);
  assert.doesNotMatch(started, /'/);
  assert.equal(doorbellCommand({ env: { DISPATCH_STATE_DIR: '/s/state' } }, 708), `DISPATCH_STATE_DIR=/s/state ${command.replace('1595', '708')}`);
  assert.ok(fs.existsSync(command.split(' ')[0]), 'the command it names is there');
});

test('#1733 refusalAt: the last refused call, its command and whether it states a reason', () => {
  const release = 'node rational-trains/train/train-release.mjs …';
  const bare = refusalAt(refusedPane());
  assert.deepEqual({ ...bare, stand: undefined }, { command: release, reason: null, stand: undefined });
  assert.equal(refusalAt(refusedPane({ width: 72 })).stand, bare.stand, 'the same call at another width');
  assert.deepEqual({ ...refusalAt(refusedPane({ collapsed: true })), stand: undefined }, { command: null, reason: null, stand: undefined }, 'a collapsed call names nothing');
  assert.deepEqual({ ...refusalAt(refusedPane({ result: RESULT_REASON })), stand: undefined }, { command: release, reason: '[Auto-Mode Bypass]', stand: undefined });
  assert.equal(refusalAt(refusedPane({ result: 'Permission for this action has been denied. Reason: whatever' })).reason, 'none shown', 'no reason drawn is no proof of none');
  assert.deepEqual({ ...refusalAt(['● Releasing.', '  Ran 1 shell command', NO_VERDICT_LINE, ...FOOT].join('\n')), stand: undefined }, { command: null, reason: null, stand: undefined }, 'no verdict at all');
  assert.equal(refusalAt(refusedPane({ command: 'pnpm install' })).command, 'pnpm install');
  assert.equal(refusalAt(refusedPane({ command: 'curl -H "Authorization: Bearer sekret-1733" https://x' })).command, 'curl …');
  assert.notEqual(refusalAt(refusedPane({ command: 'pnpm install' })).stand, bare.stand, 'another command, another stop');
  assert.deepEqual(refusalAt([refusedPane(), refusedPane()].join('\n')), bare, 'refused again: the last one, the same stand');
  for (const [pane, why] of [
    [LANE_PROMPT_PANE(), 'a permission dialog'],
    [refusedPane().replace(FOOT.join('\n'), LANE_PROMPT_PANE()), 'a dialog under the refusal'],
    [ERROR_PANE, 'an ordinary error'],
    [AFTER_NO_PANE, "a No's denial"],
    [refusedPane({ after: ['● Retrying.', '● Bash(ls)', '  ⎿  a.txt'] }), 'a call after it'],
    [refusedPane({ after: ['● Retrying.', '  Ran 2 shell commands'] }), 'a collapsed call after it'],
    [['● The log says Denied by auto mode classifier ∙ it gave no explanation, at 01:17.', ...FOOT].join('\n'), 'prose that quotes it'],
    [IDLE_PANE, 'an idle pane'],
  ]) {
    assert.equal(refusalAt(pane), null, why);
  }
});

const refusedWorld = (over = {}) => {
  const w = world(runningNo(over));
  w.ps = doorbellPs();
  w.pane = refusedPane();
  return w;
};

test('#1733 a silent pane ending in a refusal with no reason rings for the identical retry', () => {
  const w = refusedWorld();
  try {
    const release = '"node rational-trains/train/train-release.mjs …"';
    const line = w.tick();
    assert.ok(line.endsWith(`; RANG #708's doorbell to retry ${release} (silent 6 min, ring 1 in this run): the doorbell rang (pid 4500)`), line);
    assert.deepEqual(w.calls.filter((c) => c.includes(' send-keys ')), [], 'no key, ever');
    assert.equal(w.comments.length, 1);
    assert.match(w.comments[0][1], /^🔁 \*\*The dispatcher rang #708's conductor to retry a refused command\*\* at 2026-10-09 18:24 UTC: its pane has been silent for 6 min, its last call refused by auto mode's classifier with no reason given \(`node rational-trains\/train\/train-release\.mjs …`\), which is retried, never a stop: run the identical command again \(#1569\)\. No key was sent into the pane, and its doorbell rang \(#1565, pid 4500\)/);
    assert.match(w.comments[0][1], /The 1st ring for this call in this run of the conductor: no push yet \(one at the 3rd ring\)\./);
    assert.ok(!/MODULE_TYPELESS|--train 1544/.test(w.comments[0][1] + line + fs.readFileSync(w.f.state, 'utf8')), 'no argument recorded');
    assert.deepEqual(w.notices, []);
    const text = doorbell(w.c, 708, { lock: w.f.lock, sleep: () => {}, waits: 1 });
    assert.match(text, /^Your doorbell rang, #708 \(#1733\): the train dispatcher sees that the last call in your pane was refused by auto mode's classifier with no reason given/);
    assert.ok(text.includes(`- at 2026-10-09 18:24 UTC: ${release}, the 1st ring for it in this run\n`), text);
    assert.match(text, /is not a block \(#1569\): run the identical command again\./);
    assert.ok(text.includes(`keep it armed until #708 reads arrived: ${doorbellCommand(w.c, 708)}`));
    assert.doesNotMatch(text, /This path is blocked/);

    assert.match(w.tick(), /ring 2 in this run\): the doorbell rang \(pid 4500\)$/);
    assert.match(w.tick(), /ring 3 in this run\): the doorbell rang \(pid 4500\), pushed the owner$/);
    assert.equal(w.notices.length, 1);
    assert.match(w.notices[0], /^Train dispatcher: #708's conductor's last call \(node rational-trains\/train\/train-release\.mjs …\) was refused by auto mode's classifier with no reason, and the dispatcher has rung it 3 times in this run/);
    assert.match(w.comments[2][1], /The 3rd ring for this call in this run of the conductor: the owner got a push\./);
    assert.match(w.tick(), /ring 4 in this run\): the doorbell rang \(pid 4500\)$/);
    assert.equal(w.notices.length, 1, 'one push a run');
    assert.match(w.comments[3][1], /the owner was pushed at an earlier ring/);
    assert.equal(w.comments.length, 4, 'one comment a ring');

    fs.writeFileSync(w.f.lock, lockOf(708, new Date(NOW.getTime() - 10 * 60_000).toISOString()));
    assert.match(w.tick(), /ring 1 in this run\)/);
    assert.deepEqual(w.calls.filter((c) => c.includes(' send-keys ')), []);
  } finally {
    w.done();
  }

  for (const [over, set, expected, why] of [
    [{}, (x) => (x.pane = refusedPane({ result: RESULT_REASON })), /the lock holds$/, 'a stated reason is a block'],
    [{ attached: ['train-708'] }, () => {}, /: not rung, a person is attached$/, 'a person at the pane'],
    [{ silent: { 'train-708': 4 * 60 } }, () => {}, /the lock holds$/, 'written within the prompt minutes'],
    [{}, (x) => (x.pane = ERROR_PANE), /the lock holds$/, 'an ordinary error'],
  ]) {
    const x = refusedWorld(over);
    try {
      set(x);
      assert.match(x.tick(), expected, why);
      assert.deepEqual(x.comments, [], why);
      assert.ok(!fs.existsSync(doorbellFile(x.c, 708)), why);
    } finally {
      x.done();
    }
  }

  const dry = refusedWorld();
  try {
    assert.match(dry.tick({ dry: true }), /would ring #708's doorbell to retry "node rational-trains\/train\/train-release\.mjs …" \(refused with no reason, silent 6 min\)/);
    assert.ok(!fs.existsSync(doorbellFile(dry.c, 708)));
    assert.deepEqual(dry.comments, []);
  } finally {
    dry.done();
  }
});

test('#1733 a pane without the refusal ends the count, so a later collapsed refusal pushes again', () => {
  const w = refusedWorld();
  try {
    w.pane = refusedPane({ collapsed: true });
    for (let i = 0; i < 3; i++) w.tick();
    assert.equal(w.notices.length, 1);
    w.pane = refusedPane({ collapsed: true, after: ['● Released.', '  Ran 2 shell commands'] });
    assert.match(w.tick(), /the lock holds$/, 'the release went through: nothing to ring');
    assert.equal(JSON.parse(fs.readFileSync(w.f.state, 'utf8')).retry, undefined, 'forgotten');
    w.pane = refusedPane({ collapsed: true });
    assert.match(w.tick(), /RANG #708's doorbell to retry a call whose line is not in the pane \(silent 6 min, ring 1 in this run\)/);
    w.tick();
    assert.match(w.tick(), /ring 3 in this run\): the doorbell rang \(pid 4500\), pushed the owner$/);
    assert.equal(w.notices.length, 2);
  } finally {
    w.done();
  }
});

test('#1962 a retry done as the prompt asks rings again and reaches the push', () => {
  const w = refusedWorld();
  try {
    assert.match(w.tick(), /ring 1 in this run\)/);
    const text = doorbell(w.c, 708, { lock: w.f.lock, sleep: () => {}, waits: 1 });
    const [line, run, end] = ['write one line on #708 for the attempt first', 'only then run the identical command again, as the last call of your turn', 'If it is refused again, end your turn there, with no call after it'].map((words) => text.indexOf(words));
    assert.ok(line >= 0 && run > line && end > run, text);

    w.pane = retriedPane();
    assert.deepEqual(refusalAt(w.pane), refusalAt(refusedPane()), 'the second refusal is the same stand');
    assert.match(w.tick(), /ring 2 in this run\): the doorbell rang \(pid 4500\)$/);
    assert.match(w.tick(), /ring 3 in this run\): the doorbell rang \(pid 4500\), pushed the owner$/);
    assert.equal(w.notices.length, 1);

    w.pane = retriedPane({ lineFirst: false });
    assert.equal(refusalAt(w.pane), null, 'a line after the refusal hides it');
    assert.match(w.tick(), /the lock holds$/);
    assert.equal(JSON.parse(fs.readFileSync(w.f.state, 'utf8')).retry, undefined, 'the count ended');
  } finally {
    w.done();
  }
});

test('#1733 the push follows DISPATCH_REFUSAL_PUSH_AFTER, and a lost push is tried at the next ring', () => {
  const w = refusedWorld({ env: { DISPATCH_REFUSAL_PUSH_AFTER: '2' } });
  try {
    w.notifyOk = false;
    w.tick();
    assert.equal(w.notices.length, 0);
    assert.match(w.tick(), /ring 2 in this run\): the doorbell rang \(pid 4500\), the push went nowhere$/);
    assert.match(w.comments[1][1], /the push to the owner went nowhere, and is tried again at the next ring/);
    w.notifyOk = true;
    assert.match(w.tick(), /ring 3 in this run\): the doorbell rang \(pid 4500\), pushed the owner$/);
    assert.match(w.tick(), /ring 4 in this run\): the doorbell rang \(pid 4500\)$/);
    assert.equal(w.notices.length, 2, 'one try that went nowhere, one that took, none after');

    const held = () => JSON.parse(fs.readFileSync(doorbellFile(w.c, 708), 'utf8')).rings;
    assert.deepEqual(held().map((r) => [r.kind, r.count]), [['retry', 4]], 'the newest retry ring alone');
    ringDoorbell(w.c, 708, { startedAt: w.lock().startedAt, at: NOW.toISOString(), command: 'git switch …', question: 'Do you want to proceed?', count: 1 });
    w.tick();
    assert.deepEqual(held().map((r) => [r.kind ?? 'no', r.count]), [['no', 1], ['retry', 5]], "a No's ring stays");
    const text = doorbell(w.c, 708, { lock: w.f.lock, sleep: () => {}, waits: 1 });
    assert.match(text, /^Your doorbell rang, #708 \(#1565\)[^]*for "git switch …", the 1st No in this run[^]*\n\nYour doorbell rang, #708 \(#1733\)[^]*the 5th ring for it in this run\n/);
    assert.match(text, /If that command has gone through since it was refused, do not run it again/);
  } finally {
    w.done();
  }
});

// protects: #1651 a refusal's push the notifications level held (null) tried again at every ring, a new held row each time, or told as delivered
test('#1651 a refusal push the level holds is said once, never tried again, never told as pushed', () => {
  const w = refusedWorld({ env: { DISPATCH_REFUSAL_PUSH_AFTER: '2' } });
  const was = w.notify;
  const asked = [];
  w.notify = (m, about) => (asked.push(about), was(m));
  try {
    w.notifyOk = null;
    w.tick();
    assert.match(w.tick(), /ring 2 in this run\): the doorbell rang \(pid 4500\), no push channel: off, or held by the notifications level$/);
    assert.match(w.comments[1][1], /not pushed \(no push channel: off, or held by the notifications level\), and not tried again/);
    w.notifyOk = true;
    assert.match(w.tick(), /ring 3 in this run\): the doorbell rang \(pid 4500\)$/);
    assert.match(w.comments[2][1], /not pushed at an earlier ring \(no push channel: off, or held by the notifications level\)/);
    assert.deepEqual([w.notices.length, asked.map(({ pending, ...a }) => ({ ...a, pending: typeof pending }))], [1, [{ kind: 'refused', severity: 'action', pending: 'function' }]], 'one notice a run, action: the owner asked for it (#1569)');
  } finally {
    w.done();
  }
});

const HANDED = 'a'.repeat(16);
const HANDED_ID = `${HANDED}-1`;
const handing = (w) => (m, about) => (w.notices.push(m), receiptFor(w, null), about?.pending?.(HANDED_ID), 0);
function receiptFor(w, outcome, error = null) {
  fs.mkdirSync(path.join(w.c.stateDir, 'push-requests'), { recursive: true });
  fs.writeFileSync(path.join(w.c.stateDir, 'push-requests', `${HANDED}.json`), JSON.stringify({ key: HANDED, id: HANDED_ID, attempt: 1, conductor: 708, row: {}, at: NOW.toISOString(), state: 'put', outcome, error, receipt_at: outcome ? NOW.toISOString() : undefined }));
}

test('[2378-d36a9e] a start notice handed to the conductor reads pending, then completes on its receipt, a failed one included', () => {
  for (const [outcome, error, said] of [['delivered', null, /#708's start notice: pushed by #708's conductor \(its receipt at 2026-10-09T18:24:00\.000Z\)$/], ['failed', 'the app refused it', /#708's start notice: not delivered \(the app refused it\)$/]]) {
    const w = world();
    try {
      w.notify = handing(w);
      const line = w.tick();
      assert.match(line, /; the start notice: handed to the running conductor to push, pending its receipt;/);
      assert.match(w.comments[0][1], /The start notice was handed to the running conductor to push \(#2378\), pending its receipt/);
      assert.doesNotMatch(`${line}\n${w.comments[0][1]}`, /pushed the start notice|reached no push channel|not pushed/, 'pending is neither delivered, failed nor no channel');
      w.signal = RED;
      assert.doesNotMatch(w.tick(), /start notice/, 'still pending: nothing said');
      receiptFor(w, outcome, error);
      assert.match(w.tick(), said);
      assert.doesNotMatch(w.tick(), /start notice/, 'said once');
    } finally {
      w.done();
    }
  }
});

test('[2378-d36a9e] a refusal push handed to the conductor reads pending, is never handed again, and completes on a failed receipt', () => {
  const w = refusedWorld({ env: { DISPATCH_REFUSAL_PUSH_AFTER: '2' } });
  try {
    w.notify = handing(w);
    w.tick();
    assert.match(w.tick(), /ring 2 in this run\): the doorbell rang \(pid 4500\), the push handed to the running conductor, pending its receipt$/);
    assert.match(w.comments[1][1], /its push handed to the running conductor, pending its receipt\./);
    assert.doesNotMatch(w.comments[1][1], /got a push|went nowhere|not pushed/);
    assert.match(w.tick(), /ring 3 in this run\): the doorbell rang \(pid 4500\)$/);
    assert.match(w.comments[2][1], /its push handed to the running conductor at an earlier ring/);
    assert.equal(w.notices.length, 1, 'handed once a run');
    receiptFor(w, 'failed', 'no phone');
    assert.match(w.tick(), /#708's refusal retry push: not delivered \(no phone\)/);
  } finally {
    w.done();
  }
});

test('#882 a tick stopped by an error nobody foresaw leaves its FAILED line in the log', () => {
  const w = world({ signal: RED });
  try {
    const args = { c: w.c, run: w.run, notify: w.notify, sleep: () => {}, now: NOW, repo: () => NO_REPO };
    w.duringSignal = () => {
      throw new Error('a fault nobody foresaw\nat somewhere');
    };
    const failed = runTick(args);
    assert.equal(failed.ok, false);
    assert.equal(failed.line, `2026-10-09T18:24:00Z | - | - | - | FAILED: the tick stopped on an error (a fault nobody foresaw); nothing after it ran, and ${w.c.cronLog} has the stack`);
    assert.match(failed.error.stack, /a fault nobody foresaw/);
    assert.deepEqual(w.log(), [failed.line]);
    assert.equal(runTick({ ...args, dry: true }).ok, false);
    assert.deepEqual(w.log(), [failed.line], 'the dry run writes no line');
    w.duringSignal = null;
    const ran = runTick(args);
    assert.equal(ran.ok, true);
    assert.deepEqual(w.log(), [failed.line, ran.line]);
    assert.equal(TICK_FAILED, 70);
  } finally {
    w.done();
  }
});

// protects: a tick that runs a candidate the controller refused, or keeps the refusal out of its log line
test('#934 in cron’s environment: a failed activation runs the installed release with the note; a good one runs the new release', () => {
  const w = cronWorld();
  try {
    w.setWorld({ signal: RED, states: {}, sessions: [], crontab: `${REAPER}\n` });
    assert.equal(w.script(w.primary, '--install').status, 0);
    const installed = w.git(w.wt, 'rev-parse', 'HEAD');
    const dispatchMjs = path.join(w.primary, 'rational-trains/train/dispatch.mjs');
    fs.writeFileSync(dispatchMjs, 'this is not javascript (\n');
    w.git(w.primary, 'commit', '-qam', 'a release that does not start');
    w.git(w.primary, 'push', '-q', 'origin', 'main');
    fs.writeFileSync(path.join(w.home, 'activation-fails'), 'FAILED  imports rational-trains/train/dispatch.mjs (exit 1)\n');
    const failed = w.script(w.wt, '--tick');
    assert.equal(failed.status, 0, failed.stdout + failed.stderr);
    assert.equal(w.git(w.wt, 'rev-parse', 'HEAD'), installed, 'the installed release ran');
    assert.match(w.log().at(-1), /^\S+ \| #698 \| 🔴 \| red: /);
    assert.ok(w.log().at(-1).endsWith(`; activation: FAILED at the smoke (FAILED  imports rational-trains/train/dispatch.mjs (exit 1)); ${installed.slice(0, 8)} stays installed (exit 1)`), w.log().at(-1));
    assert.match(failed.stdout, /^activation: FAILED at the smoke .*\n\{"ok":false,"state":"failed"\}$/m, "the controller's lines go to the cron log");

    fs.rmSync(path.join(w.home, 'activation-fails'));
    w.git(w.primary, 'checkout', '-q', installed, '--', 'rational-trains/train/dispatch.mjs');
    w.git(w.primary, 'commit', '-qam', 'a release that starts');
    w.git(w.primary, 'push', '-q', 'origin', 'main');
    assert.equal(w.script(w.wt, '--tick').status, 0);
    const good = w.git(w.primary, 'rev-parse', 'HEAD');
    assert.equal(w.git(w.wt, 'rev-parse', 'HEAD'), good);
    assert.ok(w.log().at(-1).endsWith(`; activation: ${good.slice(0, 8)} activated, from ${installed.slice(0, 8)}`), w.log().at(-1));
    assert.equal(w.script(w.wt, '--tick').status, 0);
    assert.doesNotMatch(w.log().at(-1), /activation:/, 'a current release is no note');
    assert.deepEqual(activations(w.home).map((a) => [a.caller, a.wt, a.deployment]), [['install', w.wt, null], ...Array(3).fill(['tick', w.wt, null])]);
  } finally {
    w.done();
  }
});

// protects: a first deployment whose loader refuses a line, its activation stopped before the candidate that knows the line is read
test("#934 the controller's CLI takes the tick's deployment, empty for the first, and refuses --deployment with no name", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'activate-cli-'));
  try {
    const wt = path.join(home, 'unborn');
    execFileSync('git', ['init', '-q', wt]);
    const cli = (...args) => spawnSync(process.execPath, [path.join(systemRoot(), 'train/activate.mjs'), ...args], { env: { ...process.env, HOME: home, DISPATCH_WORKTREE: wt }, encoding: 'utf8' });
    for (const [name, deployment] of [['acme', 'acme'], ['', null]]) {
      const r = cli('--tick', '--deployment', name);
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stdout, /^activation: FAILED at reading origin\/main \(\S+ is on a branch;/m);
      assert.equal(JSON.parse(fs.readFileSync(path.join(stateDir(home, deployment), 'activation.json'), 'utf8')).failed.step, 'fetch', 'recorded in its own state folder');
    }
    for (const args of [['--tick', '--deployment'], ['--check', '--deployment', 'acme'], ['--tick', '--name', 'acme']]) assert.equal(cli(...args).status, 2, args.join(' '));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('#882 --install moves a worktree made before main carried the dispatcher; a tick that cannot load is logged', () => {
  const w = cronWorld();
  try {
    w.setWorld({ signal: RED, states: {}, sessions: [], crontab: `${REAPER}\n` });
    const base = w.git(w.primary, 'rev-parse', 'HEAD');
    const empty = w.git(w.primary, 'commit-tree', w.git(w.primary, 'mktree'), '-m', 'before the dispatcher');
    w.git(w.primary, 'push', '-q', '-f', 'origin', `${empty}:refs/heads/main`);
    const early = w.script(w.primary, '--install');
    assert.equal(early.status, 1, early.stdout);
    assert.match(early.stdout, /has no rational-trains\/train\/dispatch\.sh: origin\/main does not carry the dispatcher yet\. Run --install again once it does: it moves this worktree to origin\/main/);
    assert.equal(w.git(w.wt, 'rev-parse', 'HEAD'), empty);
    assert.equal(w.world().crontab, `${REAPER}\n`, 'no line yet');

    w.git(w.primary, 'push', '-q', '-f', 'origin', 'main');
    const later = w.script(w.primary, '--install');
    assert.equal(later.status, 0, later.stdout + later.stderr);
    assert.ok(later.stdout.includes(`== the dispatcher's worktree is there: ${w.wt}, moved from ${empty.slice(0, 7)}`), later.stdout);
    assert.equal(w.git(w.wt, 'rev-parse', 'HEAD'), base);
    assert.equal(spawnSync('git', ['-C', w.wt, 'symbolic-ref', '-q', 'HEAD']).status, 1, 'still detached');
    assert.match(w.world().crontab, /dispatch\.sh --tick .* # #706 train dispatcher\n$/);
    const line = w.world().crontab.trim().split('\n').at(-1);
    assert.match(w.script(w.primary, '--install').stdout, /is there: \S+\n {3}activation: current, [0-9a-f]{8}\n== the crontab line is already there/);

    fs.writeFileSync(path.join(w.wt, 'stray.txt'), 'x');
    const dirty = w.script(w.primary, '--install');
    assert.equal(dirty.status, 1);
    assert.match(dirty.stdout, /has local changes, or its status could not be read .*: a tick refuses it too; nothing was changed/);
    assert.ok(fs.existsSync(path.join(w.wt, 'stray.txt')));
    fs.rmSync(path.join(w.wt, 'stray.txt'));

    fs.writeFileSync(path.join(w.primary, 'rational-trains/train/dispatch.mjs'), 'this is not javascript (\n');
    w.git(w.primary, 'commit', '-qam', 'broken');
    w.git(w.primary, 'push', '-q', 'origin', 'main');
    const ticked = spawnSync('/bin/sh', ['-c', line.split(' ').slice(5).join(' ')], { env: w.env, encoding: 'utf8', timeout: 60_000 });
    assert.equal(ticked.status, 1);
    assert.match(w.log().at(-1), /\| - \| - \| - \| FAILED: dispatch\.mjs stopped with exit 1 before its log line; \S+\/\.claude\/logs\/dispatcher\.cron\.log has why$/);
    assert.match(fs.readFileSync(path.join(w.home, '.claude/logs/dispatcher.cron.log'), 'utf8'), /SyntaxError/);
  } finally {
    w.done();
  }
});

// protects: #756, --install with no settings file installs no unnamed first deployment; a linked worktree's primary file counts, its own never (#827 L1)
test('#756 --install refuses a checkout with no settings file and names the wizard', () => {
  const w = cronWorld();
  try {
    w.setWorld({ signal: RED, states: {}, sessions: [], crontab: `${REAPER}\n` });
    const linked = path.join(w.tmp, 'solution', 'linked');
    w.git(w.primary, 'worktree', 'add', '-q', '--detach', linked);
    assert.equal(installRefusal(linked), null, "the primary checkout's file counts");
    assert.equal(installRefusal(w.primary), null);

    const settings = fs.readFileSync(path.join(w.primary, 'rational-trains.env'), 'utf8');
    assert.doesNotMatch(settings, /RT_DEPLOYMENT/);
    fs.rmSync(path.join(w.primary, 'rational-trains.env'));
    assert.equal(installRefusal(linked), `no rational-trains.env in ${linked} nor in its primary checkout, ${w.primary}: nothing installed, since the schedule would run an unnamed first deployment. Run the wizard first, from this checkout: node ${systemPrefix()}train/setup/wizard.mjs`);
    fs.writeFileSync(path.join(linked, 'rational-trains.env'), settings);
    assert.equal(installRefusal(linked, w.wt), `rational-trains.env is in ${linked}, a linked worktree, whose file the schedule's tick never reads: nothing installed, since the schedule would run an unnamed first deployment. Move it into the primary checkout, ${w.primary}, then run --install again`);
    assert.equal(installRefusal(linked, linked), null, "the dispatcher's worktree reads its own file");
    fs.rmSync(path.join(linked, 'rational-trains.env'));
    const refused = w.script(w.primary, '--install');
    assert.equal(refused.status, 1, refused.stdout + refused.stderr);
    assert.match(refused.stdout, /^== no rational-trains\.env in \S+: nothing installed, .* Run the wizard first, from this checkout: node \S*train\/setup\/wizard\.mjs\n$/);
    assert.equal(w.world().crontab, `${REAPER}\n`, 'no line');
    assert.equal(fs.existsSync(w.wt), false, 'no worktree');

    fs.writeFileSync(path.join(w.primary, 'rational-trains.env'), settings);
    const first = w.script(w.primary, '--install');
    assert.equal(first.status, 0, first.stdout + first.stderr);
    assert.match(w.world().crontab, /dispatch\.sh --tick .* # #706 train dispatcher\n$/, 'a first deployment with no RT_DEPLOYMENT still installs');
  } finally {
    w.done();
  }
});

test('#1736 the train is read through the wrapper: DISPATCH_GH answers over REST when GraphQL is blocked', () => {
  const w = world();
  try {
    const calls = [];
    const run = (cmd, args) => {
      calls.push([cmd, ...args].join(' '));
      if (args[0] === 'api') return { status: 0, stdout: JSON.stringify({ number: 708, body: '**Short name:** T\n**State:** ready\n', html_url: 'u' }), stderr: '', error: null };
      return { status: 1, stdout: '', stderr: 'GraphQL: API rate limit exceeded for user ID 1.\n', error: null };
    };
    assert.deepEqual(readTrain(w.c, run, 708), { state: 'ready', body: '**Short name:** T\n**State:** ready' });
    assert.deepEqual(calls, [`GH issue view 708 --repo ${REPO} --json body,url`, `GH api repos/${REPO}/issues/708`]);
  } finally {
    w.done();
  }
});

// protects: the reaper runs last from the dispatcher's worktree, --apply only on a tick with the setting on, a failure one line
test('rt#325 the tick runs the worktree reaper last: --apply only with RT_WORKTREE_REAP_HOURS above 0, a failure or a timeout one line', () => {
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-reaper-'));
  const script = path.join(wt, systemPrefix(), 'train/worktree-reaper.mjs');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, '');
  const SAID = 'worktrees: 1 removable, 1 kept: 1 the primary checkout (off: a dry run at 24 h; worktrees 1.2 GB, 31 GB free)';
  const ran = (answer, { env = {}, dry = false } = {}) => {
    const w = world({ signal: RED, env: { DISPATCH_WORKTREE: wt, ...env } });
    const calls = [];
    const run = (cmd, args, opts = {}) => (cmd === process.execPath && args[0] === script ? (calls.push([...args.slice(1), opts.timeout]), { stdout: '', stderr: '', error: null, ...answer }) : w.run(cmd, args, opts));
    try {
      return { ...runTick({ c: w.c, run, notify: w.notify, sleep: () => {}, now: NOW, dry, repo: () => NO_REPO }), calls, log: w.log() };
    } finally {
      w.done();
    }
  };
  try {
    const off = ran({ status: 0, stdout: `kept /repo/primary: the primary checkout\n${SAID}\n` });
    assert.deepEqual(off.calls, [['--checkout', '/repo/primary', '--no-inventory', 120_000]]);
    assert.equal(off.line.split(' | ').at(-1), SAID);
    assert.deepEqual(off.log, [off.line]);
    assert.deepEqual(ran({ status: 0, stdout: `${SAID}\n` }, { env: { RT_WORKTREE_REAP_HOURS: '24' } }).calls, [['--apply', '--checkout', '/repo/primary', '--no-inventory', 120_000]]);
    const dry = ran({ status: 0, stdout: `${SAID}\n` }, { env: { RT_WORKTREE_REAP_HOURS: '24' }, dry: true });
    assert.deepEqual([dry.calls, dry.log], [[['--checkout', '/repo/primary', '--no-inventory', 120_000]], []], 'a dry run never applies, and writes nothing');
    const failed = ran({ status: 3, stderr: 'reaper: boom\n' });
    assert.deepEqual([failed.ok, failed.line.split(' | ').at(-1), failed.log], [true, 'worktree reaper failed (reaper: boom)', [failed.line]]);
    const late = ran({ status: null, stdout: 'kept /repo/primary: the primary checkout\n', error: 'spawnSync /usr/bin/node ETIMEDOUT' });
    assert.deepEqual([late.ok, late.line.split(' | ').at(-1), late.log], [true, 'worktree reaper timed out after 120 s', [late.line]]);
    const refused = ran({ status: 0, stdout: SAID }, { env: { RT_WORKTREE_REAP_HOURS: 'soon' } });
    assert.deepEqual(refused.calls, []);
    assert.match(refused.line, / \| worktree reaper not run \(.*\(RT_WORKTREE_REAP_HOURS\) is not a whole number of hours, 0 \(off\) to 9999: "soon".*\)$/);
    fs.rmSync(script);
    const none = ran({ status: 0, stdout: SAID });
    assert.deepEqual([none.calls, none.line.split(' | ').at(-1)], [[], 'nothing to start'], 'a dispatcher worktree with no reaper: no step');
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

// protects: end to end in cron's environment: a dry run leaves a removable sandbox whole, and a broken reaper costs the tick nothing
test("rt#325 in cron's environment: --dry-run leaves a removable sandbox, its folder and its branch; a broken reaper is one line", () => {
  const w = cronWorld();
  try {
    w.setWorld({ signal: RED, states: { 708: 'ready' }, sessions: [], crontab: `${REAPER}\n` });
    assert.equal(w.script(w.primary, '--install').status, 0);
    w.git(w.origin, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    const id = 'feed0325';
    const sandbox = path.join(w.primary, '.claude', 'worktrees', `agent-${id}`);
    w.git(w.primary, 'worktree', 'add', '-q', '-b', `worktree-agent-${id}`, sandbox, 'main');
    const session = path.join(w.home, '.claude', 'projects', '-solution-primary', 's1');
    fs.mkdirSync(path.join(session, 'subagents'), { recursive: true });
    const old = Date.now() / 1000 - 30 * 3600;
    for (const file of [path.join(session, 'subagents', `agent-${id}.jsonl`), `${session}.jsonl`]) {
      fs.writeFileSync(file, '{}\n');
      fs.utimesSync(file, old, old);
    }
    const state = () => [w.git(w.primary, 'worktree', 'list', '--porcelain'), w.git(w.primary, 'for-each-ref', '--format=%(refname) %(objectname)')];
    const before = state();
    const dry = spawnSync(path.join(w.primary, 'rational-trains/train/dispatch.sh'), ['--dry-run'], { env: { ...w.env, RT_WORKTREE_REAP_HOURS: '24' }, encoding: 'utf8', timeout: 60_000 });
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /; worktrees: 1 removable, 2 kept: 1 the dispatcher's worktree, 1 the primary checkout \(a dry run at 24 h; worktrees \d+(?:\.\d)? [kMG]B, \d+(?:\.\d)? [kMG]B free\)$/m);
    assert.deepEqual(state(), before);
    assert.ok(fs.existsSync(path.join(sandbox, '.git')));

    fs.writeFileSync(path.join(w.primary, 'rational-trains/train/worktree-reaper.mjs'), "process.stderr.write('reaper: boom\\n');\nprocess.exit(3);\n");
    w.git(w.primary, 'commit', '-qam', 'a broken reaper');
    w.git(w.primary, 'push', '-q', 'origin', 'main');
    assert.equal(w.script(w.wt, '--tick').status, 0);
    assert.match(w.log().at(-1), /\| #698 \| 🔴 \| red: .* \| worktree reaper failed \(reaper: boom\); activation: [0-9a-f]{8} activated, from [0-9a-f]{8}$/);
    const snapshot = fs.readFileSync(path.join(w.home, '.rational-trains', 'snapshot.json'), 'utf8');
    assert.ok(snapshot.includes('worktree reaper failed (reaper: boom)'), snapshot.slice(0, 400));
    assert.ok(fs.existsSync(path.join(sandbox, '.git')));
  } finally {
    w.done();
  }
});
