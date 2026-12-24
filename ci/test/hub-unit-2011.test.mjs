// protects: the Factory Center hub left on old code because nothing installs, moves or restarts it; its address or checkouts lost on the switch; a failed switch leaving no hub; an uninstall breaking it (#2011)
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { agentFile, guiDomain, labelOf, readAgent } from '../../lib/launchd.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { ledgerFile, MIGRATIONS, readLedger } from '../../lib/update-migrations.mjs';
import { HUB_UNIT, hubAgent, hubPlaces, hubRecord, hubStep, hubUnit, installHub, LEGACY_HUB_UNIT, retireLegacy } from '../../train/machine.mjs';
import { hubSide } from '../../train/uninstall.mjs';
import { LAST, MACHINE, migrateMachine } from '../../train/update-migrate.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-unit-2011-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const BIN = path.join(dir, 'bin');
const ENABLE_FAILS = path.join(dir, 'enable-fails');
fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'systemctl'), `#!/bin/sh\ncase "$*" in *enable*) [ -e '${ENABLE_FAILS}' ] && exit 1 ;; esac\nexit 0\n`, { mode: 0o755 });
process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`;

let n = 0;
const tmp = (/** @type {string} */ name) => {
  const d = path.join(dir, `${name}-${++n}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const read = (/** @type {string} */ f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);
const ok = (/** @type {unknown} */ out) => ({ status: 0, stdout: `${typeof out === 'string' ? out : JSON.stringify(out)}\n`, stderr: '', error: null });

/** A dispatcher worktree whose copy, at 0.8.0, ships the hub and its unit. @param {string} wt */
function worktree(wt) {
  const sys = path.join(wt, 'rational-trains');
  fs.mkdirSync(path.join(sys, 'train', 'ops'), { recursive: true });
  fs.mkdirSync(path.join(sys, 'train', 'systemd'), { recursive: true });
  fs.writeFileSync(path.join(sys, 'VERSION'), '0.8.0\n');
  fs.writeFileSync(path.join(sys, 'train', 'ops', 'hub.mjs'), '');
  fs.copyFileSync(path.join(systemRoot(), 'train', 'systemd', HUB_UNIT), path.join(sys, 'train', 'systemd', HUB_UNIT));
  return { wt, sys, hub: path.join(sys, 'train', 'ops', 'hub.mjs') };
}

/** @param {Record<string, string>} units @param {string[]} args a systemctl --user call's, which changes what it answers next */
function systemctl(units, [, verb, ...rest]) {
  const unit = String(rest.at(-1));
  if (verb === 'is-enabled' || verb === 'is-active') return units[`${verb} ${unit}`] ?? '';
  if (verb === 'enable' || verb === 'disable') units[`is-enabled ${unit}`] = `${verb}d`;
  if ((verb === 'disable' && rest.includes('--now')) || verb === 'stop') units[`is-active ${unit}`] = 'inactive';
  if (verb === 'restart') units[`is-active ${unit}`] = 'active';
  return '';
}

/**
 * systemctl, launchctl, kill and hub-address.mjs as a machine would answer them, every call kept.
 * @param {{ running?: object | null, served?: object, units?: Record<string, string> }} [o]
 */
function machine({ running = null, served = { ok: true, pid: 4242, why: null }, units = {} } = {}) {
  const calls = /** @type {string[]} */ ([]);
  const homes = /** @type {(string | undefined)[]} */ ([]);
  const state = { ...units };
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {{ env?: Record<string, string> }} */ options = {}) => {
    const node = cmd === process.execPath;
    calls.push(node ? `${path.basename(args[0])} ${args.slice(1).join(' ')}` : `${cmd} ${args.join(' ')}`);
    if (node) homes.push(options.env?.HOME);
    if (cmd === 'systemctl') return ok(systemctl(state, args));
    if (cmd === 'launchctl' || cmd === 'crontab') return ok('');
    if (cmd === 'kill') return (process.kill(Number(args[1]), 'SIGTERM'), ok(''));
    if (node && args[1] === '--running') return ok(running);
    if (node && args[1] === '--served') return { ...ok(served), status: served.ok ? 0 : 1 };
    if (node && args[1] === '--relaunch') return ok({ started: true, code: null, why: null });
    return { status: 127, stdout: '', stderr: `no ${cmd} here`, error: null };
  };
  return { run, calls, homes };
}

const LEGACY_RUNS = { 'is-enabled factory-center.service': 'enabled', 'is-active factory-center.service': 'active' };
const deadPid = () => Number(spawnSync(process.execPath, ['-e', '']).pid);
/** @param {string} home */
const handMade = (home, exec = '/usr/bin/node /home/someone/factory-center/train/ops/hub.mjs --port 8799 --product /work/a') => {
  const p = hubPlaces(home);
  fs.mkdirSync(p.unitDir, { recursive: true });
  fs.writeFileSync(p.legacy, `[Unit]\nDescription=the hub, by hand\n[Service]\nExecStart=${exec}\nRestart=on-failure\n`);
  return p;
};
const LIVE = (/** @type {object} */ o = {}) => ({ port: 8799, pid: deadPid(), products: ['/work/a', '/work/b'], supervised: false, script: '/home/someone/factory-center/train/ops/hub.mjs', version: '0.7.0', ...o });

// protects: [2011-2a370b] the unit not from the dispatcher worktree or not restarting, a non-default port or a --product the schedule does not name lost, a hand-made unit left running beside it
test('[2011-2a370b] machine.mjs --hub lays the unit from the dispatcher worktree with Restart=always, on the running hub\'s port and checkouts, and retires the hand-made unit to .bak', () => {
  const home = tmp('home');
  const w = worktree(path.join(tmp('base'), 'rt-dispatcher'));
  const p = handMade(home);
  const m = machine({ running: LIVE(), units: LEGACY_RUNS });
  const r = hubStep({ home, env: { DISPATCH_WORKTREE: w.wt }, deployment: null, run: m.run, platform: 'linux' });
  assert.equal(r.ok, true, r.lines.join('\n'));
  const unit = String(read(p.unit));
  assert.match(unit, /^Restart=always$/m);
  assert.deepEqual([...new Set(m.homes)], [home], 'each hub-address.mjs child reads the machine home the step chose, not the profile\'s');
  assert.match(unit, /^Environment=RT_HUB_SUPERVISED=1$/m);
  assert.equal(/^ExecStart=(.*)$/m.exec(unit)?.[1], `${process.execPath} ${w.hub} --port 8799 --product /work/a --product /work/b`);
  const changed = m.calls.filter((c) => !/ (show|is-enabled|is-active|-l)( |$)/.test(c));
  assert.deepEqual(changed, [
    'hub-address.mjs --running',
    'systemctl --user disable --now factory-center.service',
    'systemctl --user daemon-reload',
    'systemctl --user enable rt-factory-center.service',
    'systemctl --user restart rt-factory-center.service',
    'hub-address.mjs --served --port 8799 --product /work/a --product /work/b',
    'systemctl --user daemon-reload',
  ], 'the hub the hand-made unit ran is stopped with it, never killed');
  assert.deepEqual([read(p.legacy), fs.existsSync(`${p.legacy}.bak`)], [null, true]);
  assert.deepEqual({ ...hubRecord(home), at: null }, { deployment: null, hub: w.hub, port: 8799, products: ['/work/a', '/work/b'], legacy: null, detached: null, at: null });

  const again = machine({ running: LIVE({ supervised: true }) });
  assert.deepEqual(hubStep({ home, env: { DISPATCH_WORKTREE: w.wt }, deployment: null, run: again.run, platform: 'linux' }).lines, [`${p.unit}: unchanged, the supervised hub serves http://127.0.0.1:8799/ with /work/a, /work/b`]);
  assert.throws(() => hubUnit({ from: w.sys, port: 1, products: ['/a b'] }), /no path with a space/);
});

// protects: [2011-2a370b] an existing machine updated to 0.8.0 keeping its hand-made hub, or retiring it before the activation's record
test('[2011-2a370b] the 0.8.0 machine step installs the hub after every other part, stops the hand-made unit and keeps its file for the record; another deployment\'s hub stays', () => {
  assert.deepEqual(MIGRATIONS.filter((e) => e.machine.includes('factory-hub')).map((e) => e.version), ['0.8.0']);
  assert.deepEqual(LAST, ['factory-hub', 'factory-hub-repair', 'journal-pull']);
  const home = tmp('home');
  const w = worktree(path.join(tmp('base'), 'rt-dispatcher'));
  const p = handMade(home);
  const m = machine({ running: LIVE(), units: LEGACY_RUNS });
  const said = MACHINE['factory-hub']({ home, deployment: null, env: { DISPATCH_WORKTREE: w.wt }, run: /** @type {any} */ (m.run), held: true });
  assert.match(said, /factory-center\.service runs a hub, made by hand: stopped and disabled, its file kept until the activation's record, then as \.bak/);
  assert.ok(m.calls.includes('systemctl --user disable --now factory-center.service'));
  assert.deepEqual([fs.existsSync(p.legacy), hubRecord(home)?.legacy], [true, p.legacy]);
  assert.deepEqual(retireLegacy({ home, run: machine({ units: { 'is-enabled factory-center.service': 'disabled' } }).run, platform: 'linux' }), [`${p.legacy}: kept as ${p.legacy}.bak, ${HUB_UNIT} replaces it`]);
  assert.deepEqual([fs.existsSync(p.legacy), fs.existsSync(`${p.legacy}.bak`), hubRecord(home)?.legacy], [false, true, null]);

  const other = tmp('home');
  const notHub = handMade(other, '/usr/bin/python3 -m http.server 8000');
  const second = worktree(path.join(tmp('base'), 'rt-dispatcher-second'));
  const kept = machine();
  const own = installHub({ from: w.sys, home: other, deployment: null, run: kept.run, platform: 'linux' });
  assert.equal(own.ok, true, own.lines.join('\n'));
  assert.equal(kept.calls.includes(`systemctl --user disable --now ${LEGACY_HUB_UNIT}`), false, 'a hand-made unit that runs no hub is not ours');
  assert.ok(fs.existsSync(notHub.legacy));
  const theirs = machine();
  assert.deepEqual(installHub({ from: second.sys, home: other, deployment: 'second', run: theirs.run, platform: 'linux' }).lines, [`the hub: kept, the first deployment's dispatcher worktree supplies it (${w.hub})`]);
  assert.deepEqual(theirs.calls, []);
});

// protects: [2011-2a370b] a failure before the hub's step that still switches it, or a hub step whose failure is recorded as applied
test('[2011-2a370b] in the machine step the hub waits for the rest: a failed watchdog leaves it untouched and unrecorded, a passing one installs it', () => {
  const home = tmp('home');
  const product = tmp('product');
  const w = worktree(path.join(tmp('base'), 'rt-dispatcher'));
  const p = handMade(home);
  const env = { ...process.env, HOME: home, RT_DEPLOYMENT: '', RT_PRODUCT_ROOT: product, DISPATCH_WORKTREE: w.wt };
  const list = MIGRATIONS.filter((e) => e.machine.includes('factory-hub'));
  const m = machine({ running: LIVE(), units: LEGACY_RUNS });
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args) => (cmd === 'systemctl' || String(args?.[0]).endsWith('hub-address.mjs') ? m.run(cmd, args) : ok('done'));
  fs.writeFileSync(ENABLE_FAILS, '');
  try {
    const failed = migrateMachine({ from: '0.7.47', to: '0.8.0', env, run: /** @type {any} */ (run), list, held: true });
    assert.equal(failed.ok, false, failed.lines.join('\n'));
    assert.deepEqual([m.calls, read(p.unit), readLedger(ledgerFile(home, null)).applied['0.8.0 machine factory-hub']], [[], null, undefined]);
  } finally {
    fs.rmSync(ENABLE_FAILS);
  }
  const passed = migrateMachine({ from: '0.7.47', to: '0.8.0', env, run: /** @type {any} */ (run), list, held: true });
  assert.equal(passed.ok, true, passed.why ?? passed.lines.join('\n'));
  assert.ok(passed.lines.at(-1)?.startsWith('0.8.0 machine factory-hub: '), passed.lines.at(-1));
  assert.deepEqual([fs.existsSync(p.unit), fs.existsSync(p.legacy), Boolean(readLedger(ledgerFile(home, null)).applied['0.8.0 machine factory-hub'])], [true, true, true]);
});

// protects: [2011-2a370b] a replacement that does not serve leaving the machine with no hub, the hand-made unit off or a detached hub killed for good
test('[2011-2a370b] a hub that does not serve after the switch puts back the units, the files and a detached hub as they were', () => {
  const home = tmp('home');
  const w = worktree(path.join(tmp('base'), 'rt-dispatcher'));
  const p = handMade(home);
  const before = read(p.legacy);
  const m = machine({ running: LIVE(), units: LEGACY_RUNS, served: { ok: false, pid: null, why: 'the hub on port 8799 (pid 7) is not the supervised one, after 30 s' } });
  const r = installHub({ from: w.sys, home, run: m.run, platform: 'linux' });
  assert.equal(r.ok, false);
  assert.equal(r.lines.at(-1), 'the hub is put back as it was: the hub on port 8799 (pid 7) is not the supervised one, after 30 s');
  assert.deepEqual([read(p.unit), read(p.record), read(p.legacy)], [null, null, before]);
  const after = m.calls.slice(m.calls.findIndex((c) => c.startsWith('hub-address.mjs --served')) + 1);
  assert.deepEqual(after, ['systemctl --user daemon-reload', 'systemctl --user stop rt-factory-center.service', 'systemctl --user enable factory-center.service', 'systemctl --user restart factory-center.service']);

  const loose = tmp('home');
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' });
  try {
    const d = machine({ running: LIVE({ pid: child.pid, port: 8800, products: [] }), served: { ok: false, pid: null, why: 'nothing answers' } });
    const back = installHub({ from: w.sys, home: loose, run: d.run, platform: 'linux' });
    assert.equal(back.ok, false);
    assert.ok(d.calls.includes(`kill -TERM ${child.pid}`), d.calls.join('\n'));
    assert.ok(d.calls.includes('hub-address.mjs --relaunch /home/someone/factory-center/train/ops/hub.mjs --port 8800'), d.calls.join('\n'));
    assert.ok(back.lines.includes('the hub running detached before is started again on port 8800'), back.lines.join('\n'));
  } finally {
    child.kill('SIGKILL');
  }

  const kept = tmp('home');
  const stays = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' });
  try {
    const g = machine({ running: LIVE({ pid: stays.pid, port: 8801, products: ['/work/a'] }) });
    assert.equal(installHub({ from: w.sys, home: kept, run: g.run, platform: 'linux' }).ok, true);
    assert.deepEqual(hubRecord(kept)?.detached, { script: '/home/someone/factory-center/train/ops/hub.mjs', port: 8801, products: ['/work/a'] }, 'the stopped hub, for an activation\'s rollback to start again');
  } finally {
    stays.kill('SIGKILL');
  }
});

// protects: the hub's LaunchAgent not started at load or not again after an exit, or one launchd's reader cannot take back (#2011 G3)
test('[2011-2a370b] on macOS the hub is a LaunchAgent run at load and kept alive, read back byte for byte and loaded through launchctl', () => {
  const home = tmp('home');
  const w = worktree(path.join(tmp('base'), 'rt-dispatcher'));
  const text = hubAgent({ from: w.sys, port: 8799, products: ['/work/a'], home });
  const agent = readAgent(text);
  assert.deepEqual([agent?.label, agent?.runAtLoad, agent?.keepAlive, agent?.env?.RT_HUB_SUPERVISED, agent?.interval, agent?.minutes], [labelOf('hub'), true, true, '1', undefined, undefined]);
  assert.deepEqual(agent?.program, [process.execPath, w.hub, '--port', '8799', '--product', '/work/a']);
  const m = machine({ running: LIVE({ products: ['/work/a'] }) });
  const r = installHub({ from: w.sys, home, run: m.run, platform: 'darwin' });
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.equal(read(agentFile(home, labelOf("hub"))), text);
  const target = `${guiDomain()}/${labelOf('hub')}`;
  assert.deepEqual(m.calls.filter((c) => c.startsWith('launchctl') && !c.includes(' print ')), [`launchctl bootout ${target}`, `launchctl enable ${target}`, `launchctl bootstrap ${guiDomain()} ${agentFile(home, labelOf('hub'))}`]);
});

// protects: an uninstall removing the worktree that runs the machine's hub, or leaving the hub's service after the last deployment
test('[2011-2a370b] an uninstall moves the hub to a surviving deployment\'s worktree on the same address, and the last one removes its service', () => {
  const home = tmp('home');
  const first = worktree(path.join(tmp('base'), 'rt-dispatcher'));
  const second = worktree(path.join(tmp('base'), 'rt-dispatcher-second'));
  const line = (/** @type {string} */ sys, /** @type {string} */ tag) => `4-59/20 * * * * ${sys}/train/dispatch.sh --tick >> /tmp/d.log 2>&1  # #706 train dispatcher${tag}`;
  const schedule = `${line(first.sys, '')}\n${line(second.sys, ', deployment second')}\n`;
  const m = machine({ running: LIVE({ products: ['/work/b'] }) });
  assert.equal(installHub({ from: first.sys, home, run: m.run, platform: 'linux' }).ok, true);
  const said = /** @type {string[]} */ ([]);
  const moved = machine();
  assert.equal(hubSide({ deployment: null, home, schedule, run: /** @type {any} */ (moved.run), dry: false, say: (l) => said.push(l), platform: 'linux' }), false, said.join('\n'));
  assert.equal(said.at(-1), "moved the Factory Center hub to second's dispatcher worktree");
  assert.equal(/^ExecStart=(.*)$/m.exec(String(read(hubPlaces(home).unit)))?.[1], `${process.execPath} ${second.hub} --port 8799 --product /work/b`);
  assert.deepEqual([hubRecord(home)?.deployment, moved.calls.includes('hub-address.mjs --running')], ['second', false]);

  const gone = /** @type {string[]} */ ([]);
  const last = machine();
  assert.equal(hubSide({ deployment: 'second', home, schedule: `${line(second.sys, ', deployment second')}\n`, run: /** @type {any} */ (last.run), dry: false, say: (l) => gone.push(l), platform: 'linux' }), false);
  assert.deepEqual(last.calls, ['systemctl --user disable --now rt-factory-center.service', 'systemctl --user daemon-reload']);
  assert.deepEqual([read(hubPlaces(home).unit), hubRecord(home)], [null, null]);
});
