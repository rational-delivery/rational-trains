import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config, HAND, tick } from '../../train/dispatch.mjs';
import { CORE } from '../../train/doctor/core.mjs';
import { heartbeatFile } from '../../train/beat-file.mjs';
import { socketOf } from '../../lib/files.mjs';
import { COMMENTED, issueSaid } from './fixtures/issue-gh.mjs';

const STARTED = new Date('2026-12-11T02:00:00Z');
const BACK = new Date('2026-12-11T03:00:00Z');
const NO_REPO = { head: () => 'c0ffee00'.padEnd(40, '0'), files: () => [], resolve: () => null, version: () => null };
const UNIT = 'rt-conductor-detach-708';

/** One machine: tmux, GitHub and the host's launchers stood in; `bus` and `launchctl` say what the host has. */
function machine({ platform = 'linux', bus = true, linger = true, launchctl = true, server = false, more = {} } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'detach-2375-'));
  const checkout = path.join(home, 'primary');
  fs.mkdirSync(checkout);
  const env = { HOME: home, RT_DEPLOYMENT: 'detach', DISPATCH_CHECKOUT: checkout, DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_GATE: 'GATE', DISPATCH_PS: 'PS', DISPATCH_CLAUDE: '/home/x/.local/bin/claude', DISPATCH_START_CHECK_MS: '0', ...more };
  const w = { home, c: Object.assign(config(env), { launchOn: platform }), up: false, server, state: 'ready', calls: /** @type {string[][]} */ ([]), plists: /** @type {string[]} */ ([]) };
  const r = (status, stdout = '', stderr = '') => ({ status, stdout, stderr, error: null });
  const come = () => ((w.up = true), (w.server = true), r(0));
  const tmux = {
    'has-session': () => r(w.up ? 0 : 1, '', w.up ? '' : 'no server running'),
    'new-session': come,
    'list-sessions': () => (w.server ? r(0, '4242\n') : r(1, '', 'no server running on /tmp/tmux-1000/rt-trains\n')),
    'capture-pane': () => r(0, ''),
  };
  const signal = { '--set-state': (args) => ((w.state = args[2]), r(0)), '--weekly-window': () => r(0, 'default\n') };
  const gh = { view: () => r(0, issueSaid(`**Short name:** T\n**State:** ${w.state}\n`)), comment: () => r(0, COMMENTED) };
  const stood = {
    SIGNAL: (args) => signal[args[0]]?.(args) ?? r(4, '#698 🔴 red: 1. #708 (Cart 0.5.3) is running\n'),
    GH: (args) => gh[args[1]]?.(),
    TMUX: (args) => tmux[args[2]]?.(),
    GATE: () => r(0, 'GATE: GO\n'),
    systemctl: () => (bus ? r(0, 'degraded\n') : r(1, '', 'Failed to connect to bus: No medium found\n')),
    loginctl: () => r(0, linger ? 'yes\n' : 'no\n'),
    'systemd-run': come,
    launchctl: (args) => {
      if (!launchctl) return { status: null, stdout: '', stderr: '', error: 'spawnSync launchctl ENOENT' };
      if (args[0] !== 'bootstrap') return r(3, '', 'Boot-out failed: 3: No such process\n');
      w.plists.push(fs.readFileSync(args[2], 'utf8'));
      return come();
    },
  };
  w.run = (cmd, args) => {
    w.calls.push([cmd, ...args]);
    return stood[cmd]?.(args) ?? r(1, '', 'not stood in');
  };
  w.start = () => HAND.start(w.c, w.run, () => true, 708, '🟢', { dry: false, now: STARTED, sleep: () => {}, repo: () => NO_REPO, go: null, boot: 'boot-a' });
  w.of = (cmd) => w.calls.filter((x) => x[0] === cmd);
  w.direct = () => w.calls.filter((x) => x[0] === 'TMUX' && x[3] === 'new-session');
  w.done = () => fs.rmSync(home, { recursive: true, force: true });
  return w;
}

// protects: a conductor whose tmux server sits in the chat's cgroup and dies when the chat is evicted
test('[2375-46f03e] a start that creates the server does it through systemd-run, in a unit named for the deployment and the train', () => {
  const w = machine();
  try {
    const line = String(w.start());
    assert.match(line, /^STARTED #708/);
    assert.match(line, new RegExp(`its tmux server in its own unit ${UNIT} \\(#2375\\)`));
    const [run] = w.of('systemd-run');
    const tmuxAt = run.indexOf('--') + 1;
    assert.deepEqual(run.slice(1, 11), ['--user', `--unit=${UNIT}`, '--collect', '--quiet', '-p', 'Type=forking', '-p', 'OOMPolicy=continue', '-p', 'KillMode=process']);
    assert.deepEqual(run.slice(tmuxAt, tmuxAt + 4), ['TMUX', '-L', w.c.socket, 'new-session']);
    const named = run.slice(11, tmuxAt - 1);
    assert.ok(named.includes('--setenv=PATH'), 'the caller environment is carried');
    assert.ok(named.every((a) => /^--setenv=[A-Za-z_]\w*$/.test(a)), 'by name only: no value in an argument');
    assert.deepEqual(w.direct(), [], 'tmux is not started from the caller');
  } finally {
    w.done();
  }
});

// protects: a second train's start moving or doubling a server that already runs
test('[2375-46f03e] a server already on the socket is reused as before: no launcher, no unit', () => {
  const w = machine({ server: true });
  try {
    const line = String(w.start());
    assert.match(line, /^STARTED #708/);
    assert.deepEqual([w.of('systemd-run').length, w.of('systemctl').length, w.direct().length], [0, 0, 1]);
    assert.doesNotMatch(line, /#2375/);
  } finally {
    w.done();
  }
});

// protects: a test's tick that makes a real systemd unit around a stand-in tmux
test('[2375-46f03e] a stood-in tmux (DISPATCH_TMUX) never reaches a real launcher', () => {
  const w = machine();
  try {
    delete w.c.launchOn;
    assert.match(String(w.start()), /^STARTED #708/);
    assert.deepEqual([w.of('systemctl').length, w.of('systemd-run').length, w.of('launchctl').length, w.direct().length], [0, 0, 0, 1]);
  } finally {
    w.done();
  }
});

// protects: a macOS conductor left in the caller's process group
test('[2375-46f03e] on macOS the start loads a launchd job that abandons the server it forks, and leaves no plist behind', () => {
  const w = machine({ platform: 'darwin' });
  try {
    assert.match(String(w.start()), new RegExp(`its tmux server in its own unit ${UNIT}`));
    const [boot] = w.of('launchctl').filter((x) => x[1] === 'bootstrap');
    assert.equal(boot[2], `gui/${process.getuid?.()}`);
    assert.equal(fs.existsSync(boot[3]), false, 'the plist with the environment is gone');
    const [plist] = w.plists;
    assert.match(plist, new RegExp(`<key>Label</key><string>${UNIT}</string>`));
    assert.match(plist, /<key>AbandonProcessGroup<\/key><true\/>/);
    assert.match(plist, /<key>ProcessType<\/key><string>Interactive<\/string>/, "unthrottled, as the dispatcher's own agent");
    assert.match(plist, /<string>-L<\/string><string>[^<]+<\/string><string>new-session<\/string>/);
    assert.deepEqual(w.direct(), []);
  } finally {
    w.done();
  }
});

// protects: a host without a launcher whose conductor never starts, or starts attached without a word
test('[2375-e95673] with no user bus, or no launchctl, the start runs tmux as before and says once that it is not detached', () => {
  for (const host of [{ bus: false }, { platform: 'darwin', launchctl: false }]) {
    const w = machine(host);
    try {
      const line = String(w.start());
      assert.match(line, /^STARTED #708/);
      assert.equal(w.direct().length, 1, 'tmux started from the caller, as before');
      assert.equal(line.match(/not detached/g)?.length, 1, line);
      assert.equal(w.of('systemd-run').length, 0);
    } finally {
      w.done();
    }
  }
});

// protects: a conductor put in a user unit that the last logout stops, while its start line calls it safe
test('[2375-e95673] a user who does not linger gets no unit: tmux starts as before and the line says why', () => {
  const w = machine({ linger: false });
  try {
    const line = String(w.start());
    assert.match(line, /^STARTED #708/);
    assert.deepEqual([w.of('systemd-run').length, w.direct().length], [0, 1]);
    assert.match(line, /not detached from its caller \(this user does not linger, so a unit would end at the last logout/);
  } finally {
    w.done();
  }
});

// protects: a conductor resumed after a host restart back inside the caller's cgroup
test('[2375-46f03e] the resume after a host restart goes through the launcher too, without the profile it unsets', () => {
  const w = machine({ bus: false });
  try {
    w.start();
    Object.assign(w, { up: false, server: false });
    fs.mkdirSync(w.c.beatDir, { recursive: true });
    fs.writeFileSync(heartbeatFile(708, w.c.beatDir), JSON.stringify({ train: 708, at: '2026-12-11T02:40:00.000Z', line: '1 of 3 done' }));
    w.run = ((inner) => (cmd, args) => (cmd === 'systemctl' ? (w.calls.push([cmd, ...args]), { status: 0, stdout: 'running\n', stderr: '', error: null }) : inner(cmd, args)))(w.run);
    const line = tick({ c: w.c, run: w.run, notify: () => true, sleep: () => {}, now: BACK, repo: () => NO_REPO, journal: () => {}, boot: 'boot-b' });
    assert.match(line, new RegExp(`RESUMED #708's conductor.*its tmux server in its own unit ${UNIT}`));
    const [run] = w.of('systemd-run');
    assert.ok(run.includes('--resume'));
    assert.ok(!run.includes('--setenv=CLAUDE_CONFIG_DIR'), "the start's unset profile stays unset");
    assert.equal(run[run.indexOf('UnsetEnvironment=CLAUDE_CONFIG_DIR') - 1], '-p', "and the user manager's own is unset too");
  } finally {
    w.done();
  }
});

/** The doctor on a stand-in machine whose conductor server, pid 4242, sits in `group`. */
const doctorRow = (group) => {
  const io = {
    env: { RT_DEPLOYMENT: 'detach', DISPATCH_TMUX: 'TMUX' },
    run: (cmd, args) => (cmd === 'TMUX' && args[1] === socketOf('detach') ? { status: 0, stdout: '4242\n', stderr: '' } : { status: 1, stdout: '', stderr: 'no server running' }),
    read: (file) => (file === '/proc/4242/cgroup' && group ? `0::${group}\n` : null),
  };
  const check = CORE.find((c) => c.id === 'conductor.detached');
  return check?.run(/** @type {any} */ (io));
};

// protects: a doctor that calls a conductor safe while its server dies with the next evicted chat
test('[2375-217f18] the doctor names the scope a conductor server sits in, and is quiet for one in its own unit', () => {
  const [inChat] = doctorRow('/user.slice/user-1000.slice/user@1000.service/app.slice/orca-serve.service');
  assert.equal(inChat.level, 'warn');
  assert.match(inChat.found, /sits in orca-serve\.service/);
  assert.equal(doctorRow('/user.slice/user-1000.slice/session-4.scope')[0].level, 'warn');
  const [own] = doctorRow(`/user.slice/user-1000.slice/user@1000.service/app.slice/${UNIT}.service`);
  assert.deepEqual([own.level, own.found], ['ok', `${socketOf('detach')}'s server in ${UNIT}.service`]);
  assert.equal(doctorRow(null), null, 'nothing said where no cgroup is read');
});
