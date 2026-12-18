import '../../lib/test-names.mjs';
import { after, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadSettings } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { hubOps } from '../../train/catch-up.mjs';
import { runner, userBus, withUserBus } from '../../train/command-result.mjs';
import { HUB_UNIT, installWatchdog, watchdogPlaces } from '../../train/machine.mjs';
import { machineStep } from '../../train/setup/steps/10-machine.mjs';
import { wizardIo } from '../../train/setup/wizard.mjs';
import { main as uninstall } from '../../train/uninstall.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'user-bus-2419-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const BIN = path.join(dir, 'bin');
const OUT = path.join(dir, 'systemctl.out');
fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'systemctl'), '#!/bin/sh\nprintf \'%s|%s|%s\\n\' "$*" "$XDG_RUNTIME_DIR" "$DBUS_SESSION_BUS_ADDRESS" >> "$BUS_OUT"\necho running\n', { mode: 0o755 });
for (const name of ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']) delete process.env[name];
Object.assign(process.env, { PATH: `${BIN}${path.delimiter}${process.env.PATH}`, BUS_OUT: OUT });

const UID = /** @type {number} */ (process.getuid?.());
const RUNTIME = `/run/user/${UID}`;
const FOUND = { XDG_RUNTIME_DIR: RUNTIME, DBUS_SESSION_BUS_ADDRESS: `unix:path=${RUNTIME}/bus` };
const real = fs.existsSync.bind(fs);
/** The stand-in socket at the user bus's place, or none. @param {boolean} there */
const socket = (there) => mock.method(fs, 'existsSync', (/** @type {string} */ p) => (p === `${RUNTIME}/bus` ? there : real(p)));
const stood = () => (fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8').trim().split('\n') : []);
beforeEach(() => {
  mock.restoreAll();
  fs.rmSync(OUT, { force: true });
});

let n = 0;
const home = () => fs.mkdtempSync(path.join(dir, `home-${++n}-`));

/** systemctl answered as a machine with a user bus, each --user call's environment kept. @param {boolean} [bus] */
function recorder(bus = true) {
  const calls = /** @type {{ args: string[], env: Record<string, string | undefined> }[]} */ ([]);
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {{ env?: Record<string, string> }} */ o = {}) => {
    if (cmd === 'systemctl') calls.push({ args, env: { XDG_RUNTIME_DIR: o.env?.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: o.env?.DBUS_SESSION_BUS_ADDRESS } });
    return bus ? { status: 0, stdout: '', stderr: '', error: null } : { status: 1, stdout: '', stderr: 'Failed to connect to bus: No medium found', error: null };
  };
  return { run, calls };
}

// protects: [2419-6e1080] an update from a Claude Code session that calls systemctl --user with no bus while /run/user/<uid>/bus answers
test('[2419-6e1080] with the bus variables unset and the user bus socket present, every systemctl --user call runs with both set to it', () => {
  socket(true);
  const r = recorder();
  const w = installWatchdog({ from: systemRoot(), home: home(), deployment: 'demo', run: r.run, platform: 'linux' });
  assert.equal(w.ok, true, w.lines.join('\n'));
  assert.deepEqual(r.calls.map((c) => c.args.slice(0, 2)), [['--user', 'show'], ['--user', 'daemon-reload'], ['--user', 'enable']]);
  for (const c of r.calls) assert.deepEqual(c.env, FOUND, c.args.join(' '));
  assert.equal(withUserBus(runner)('systemctl', ['--user', 'show']).status, 0);
  assert.deepEqual(stood(), [`--user show|${RUNTIME}|unix:path=${RUNTIME}/bus`], "the spawned systemctl's own environment");
  assert.deepEqual(userBus({ XDG_RUNTIME_DIR: '/elsewhere' }, UID), {}, 'a bus the environment names is kept');
  assert.deepEqual(userBus({}, UID), FOUND);
});

// protects: [2419-6e1080] an uninstall from a Claude Code session that leaves the watchdog's timer enabled, its files gone
test('[2419-6e1080] the uninstall disables the watchdog timer with the user bus found', () => {
  socket(true);
  const h = home();
  const root = path.join(h, 'product');
  fs.mkdirSync(root);
  const git = (/** @type {string[]} */ ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, stdio: 'ignore' });
  fs.writeFileSync(path.join(root, '.gitignore'), 'rational-trains.env\n');
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-qm', 'product');
  fs.writeFileSync(path.join(root, 'rational-trains.env'), 'RT_DEPLOYMENT=shop\n');
  const p = watchdogPlaces({ home: h, deployment: 'shop' });
  fs.mkdirSync(path.join(p.unitDir, 'timers.target.wants'), { recursive: true });
  fs.symlinkSync(path.join(p.unitDir, p.units[1]), path.join(p.unitDir, 'timers.target.wants', p.timer));
  const disables = /** @type {(Record<string, string | undefined> | undefined)[]} */ ([]);
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ o = {}) => {
    if (cmd === 'git') return runner(cmd, args, o);
    if (cmd === 'systemctl' && args[1] === 'disable' && args.includes(p.timer)) disables.push(o.env);
    return { status: cmd === 'crontab' ? 0 : 1, stdout: '', stderr: 'a stand-in', error: null };
  };
  uninstall(['--root', root], { env: { PATH: String(process.env.PATH), HOME: h, TMUX_TMPDIR: path.join(h, 'tmux') }, home: h, run, say: () => {} });
  assert.deepEqual(disables.map((e) => ({ XDG_RUNTIME_DIR: e?.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: e?.DBUS_SESSION_BUS_ADDRESS })), [FOUND]);
});

// protects: [2419-14b025] an enabled timer reported "not installed" when systemctl --user only could not reach a bus
test('[2419-14b025] with no bus to reach, the line says the timer state could not be read, never that it is not installed', () => {
  socket(false);
  const r = recorder(false);
  const w = installWatchdog({ from: systemRoot(), home: home(), deployment: 'demo', run: r.run, platform: 'linux' });
  const line = String(w.lines.at(-1));
  assert.equal(line, "the timer rt-train-watchdog@demo.timer's state could not be read here (systemctl --user cannot run: Failed to connect to bus: No medium found); the copies are installed, and what is left is: systemctl --user daemon-reload && systemctl --user enable --now rt-train-watchdog@demo.timer");
  assert.doesNotMatch(line, /not installed/);
  assert.deepEqual(r.calls[0].env, { XDG_RUNTIME_DIR: undefined, DBUS_SESSION_BUS_ADDRESS: undefined }, 'no bus made up');
});

// protects: [2419-7427fb] the catch-up's hub restart and setup's user-manager probe failing from a session with no bus in its environment
test("[2419-7427fb] the catch-up's hub restart and setup's user-manager probe run with the user bus found", async () => {
  socket(true);
  const h = home();
  const env = { ...process.env };
  assert.equal(hubOps({ home: h, env, primary: h, deployment: null }).restart(HUB_UNIT), null);
  assert.deepEqual(stood(), [`--user restart ${HUB_UNIT}|${RUNTIME}|unix:path=${RUNTIME}/bus`]);

  const io = wizardIo({ root: null });
  assert.equal(withUserBus(io.run, io.env)('systemctl', ['--user', 'is-system-running']).stdout.trim(), 'running', "the wizard's own runner");
  assert.equal(stood()[1], `--user is-system-running|${RUNTIME}|unix:path=${RUNTIME}/bus`);

  const probes = /** @type {(Record<string, string | undefined> | undefined)[]} */ ([]);
  const stub = {
    ...io,
    env: { HOME: h, USER: 'u', PATH: '/usr/bin:/bin', RT_PLATFORM_STANDIN: 'linux' },
    run: (/** @type {string} */ file, /** @type {string[]} */ args, /** @type {{ env?: Record<string, string | undefined> }} */ o = {}) => {
      if (file === 'systemctl' && args[0] === '--user') probes.push(o.env);
      return { status: file === 'systemctl' ? 0 : 1, stdout: file === 'systemctl' ? 'running\n' : '', stderr: '' };
    },
    settings: () => loadSettings({ env: stub.env, root: null, localDir: null }),
  };
  const facts = /** @type {any} */ (await machineStep({ wsl: () => false, node: '24.11.0', cores: () => 8, memory: () => 32 * 1024 ** 3 }).detect(/** @type {any} */ (stub), { facts: {}, steps: [] }));
  assert.equal(facts.serviceManager, true);
  assert.deepEqual(probes.map((e) => ({ XDG_RUNTIME_DIR: e?.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: e?.DBUS_SESSION_BUS_ADDRESS })), [FOUND]);
});
