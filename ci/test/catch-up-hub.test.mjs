// protects: the hub left on old code after an update because nothing brought it by who launched it, a supervised hub's service lost, a hand-made unit's hub killed as a detached one, a newer hub replaced with an older copy, the 0.8.0 hub step recorded applied where it never ran (#2217)
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { ledgerFile, MIGRATIONS, readLedger, readLeft, reopened } from '../../lib/update-migrations.mjs';
import { bringHub } from '../../train/catch-up.mjs';
import { agentFile } from '../../lib/launchd.mjs';
import { HUB_UNIT, hubFiles, hubPlaces, hubRecord, hubStep, hubUnits, installHub } from '../../train/machine.mjs';
import { codeOf } from '../../train/ops/code.mjs';
import { addressFile, ownerOf, runningHub, servedHub, serviceOf, writeAddress } from '../../train/ops/hub-address.mjs';
import { ownService } from '../../train/ops/hub.mjs';
import { migrateMachine } from '../../train/update-migrate.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catch-up-hub-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const BIN = path.join(dir, 'bin');
fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'systemctl'), '#!/bin/sh\necho "Failed to connect to bus: No medium found" >&2\nexit 1\n', { mode: 0o755 });
process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`;

let n = 0;
const tmp = (/** @type {string} */ name) => {
  const d = path.join(dir, `${name}-${++n}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const read = (/** @type {string} */ f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);
const ok = (/** @type {unknown} */ out) => ({ status: 0, stdout: `${typeof out === 'string' ? out : JSON.stringify(out)}\n`, stderr: '', error: null });
const OWN = codeOf(systemRoot());
const deadPid = () => Number(spawnSync(process.execPath, ['-e', '']).pid);

/** A system folder at `version`, as a hub's checkout holds it. @param {string} version */
function checkout(version) {
  const sys = tmp('checkout');
  fs.mkdirSync(path.join(sys, 'train', 'ops'), { recursive: true });
  fs.writeFileSync(path.join(sys, 'VERSION'), `${version}\n`);
  fs.writeFileSync(path.join(sys, 'train', 'ops', 'hub.mjs'), `// ${version}\n`);
  return { sys, script: path.join(sys, 'train', 'ops', 'hub.mjs'), code: codeOf(sys) };
}

/**
 * The hub step's effects as stand-ins, every call kept; `running` answers in turn.
 * @param {{ running?: object[], served?: { ok: boolean, pid: number | null, why: string | null }, handed?: object, installed?: object, restarted?: string | null, source?: string | null }} o  source: a dispatcher worktree's system folder
 */
function ops({ running = [], served = { ok: true, pid: 9, why: null }, handed = { started: true, url: 'http://127.0.0.1:8787/', products: [], why: null }, installed = { ok: true, lines: ['installed'] }, restarted = null, source = null }) {
  const calls = /** @type {unknown[][]} */ ([]);
  const answers = [...running];
  return {
    calls,
    ops: {
      running: async () => (calls.push(['running']), /** @type {any} */ (answers.shift() ?? null)),
      served: async (/** @type {any} */ o) => (calls.push(['served', o]), served),
      handOver: async () => (calls.push(['handOver']), /** @type {any} */ (handed)),
      install: (/** @type {string} */ unit) => (calls.push(['install', unit]), /** @type {any} */ (installed)),
      restart: (/** @type {string} */ service) => (calls.push(['restart', service]), restarted),
      laid: () => false,
      source: () => ({ from: source, release: null, unread: [] }),
    },
  };
}

const HUB = (/** @type {object} */ o = {}) => ({ port: 8799, pid: 4242, products: ['/work/a'], supervised: false, service: null, version: '0.0.1', code: 'old', script: null, ...o });
const bring = (/** @type {ReturnType<typeof ops>} */ o, more = {}) => bringHub({ home: tmp('home'), dryRun: false, inPage: false, primary: systemRoot(), ops: /** @type {any} */ (o.ops), ...more });

// protects: [2217-2ea0f7] a supervised hub killed or handed over instead of restarted by its service, or a restart said done that never brought its checkout's code
test("[2217-2ea0f7] a supervised hub is restarted through its own service, or its own restart on new code, and counts only once it serves its checkout's code", async () => {
  const c = checkout(String(OWN.version));
  const at = `the hub (pid 4242, port 8799) runs 0.0.1 (old)`;
  const s = ops({ running: [HUB({ supervised: true, service: HUB_UNIT, script: c.script })] });
  assert.deepEqual(await bring(s), { ok: true, line: `${at}: restarted through its service ${HUB_UNIT}, the hub (pid 9) serves its checkout's ${OWN.version} (${c.code.code})` });
  assert.deepEqual(s.calls, [['running'], ['restart', HUB_UNIT], ['served', { port: 8799, products: ['/work/a'], code: c.code, waitMs: 60_000 }]]);

  const self = ops({ running: [HUB({ supervised: true, service: undefined, script: c.script })], served: { ok: false, pid: null, why: 'the supervised hub on port 8799 (pid 4242) runs 0.0.1 (old), not …, after 60 s' } });
  assert.deepEqual(await bring(self), { ok: false, line: `${at}: its restart through its own restart on new code is not verified: the supervised hub on port 8799 (pid 4242) runs 0.0.1 (old), not …, after 60 s` });
  assert.ok(!self.calls.some(([c]) => c === 'restart' || c === 'handOver'), 'no service named: the hub restarts itself');
  const refused = ops({ running: [HUB({ supervised: true, service: HUB_UNIT, script: c.script })], restarted: 'systemctl --user restart rt-factory-center.service failed (Failed to connect to bus)' });
  assert.deepEqual(await bring(refused), { ok: false, line: `${at}: not restarted, systemctl --user restart rt-factory-center.service failed (Failed to connect to bus)` });
  const page = ops({ running: [HUB({ supervised: true, service: HUB_UNIT, script: c.script })] });
  assert.match(String((await bring(page, { inPage: true }))?.line), /it restarts on that code by itself once this page's step ends$/);
  assert.deepEqual(page.calls, [['running']], "the page's own server is never ended under it");

  const hub = http.createServer((req, res) => res.end(JSON.stringify(req.url === '/hub.json' ? { pid: 77, supervised: true, version: '0.0.1', code: 'old' } : { deployments: [{ checkout: '/work/a' }] })));
  await new Promise((resolve) => hub.listen(0, '127.0.0.1', () => resolve(null)));
  try {
    const port = /** @type {import('node:net').AddressInfo} */ (hub.address()).port;
    const v = await servedHub({ port, products: ['/work/a'], code: c.code, waitMs: 0, pollMs: 1 });
    assert.deepEqual(v, { ok: false, pid: null, why: `the supervised hub on port ${port} (pid 77) runs 0.0.1 (old), not ${OWN.version} (${c.code.code}), after 0 s` }, 'the old hub still answering is no replacement');
    assert.equal((await servedHub({ port, products: ['/work/a'], waitMs: 0, pollMs: 1 })).ok, true);
  } finally {
    hub.close();
  }
});

// protects: [2217-fb2ca0] a detached hub left on old code, or a newer hub another project runs replaced with this project's older copy
test('[2217-fb2ca0] a detached hub is handed over to this copy and checked to report its code; a newer hub is kept, supervised or not', async () => {
  const s = ops({ running: [HUB(), HUB({ pid: 5, ...OWN })] });
  const at = 'the hub (pid 4242, port 8799) runs 0.0.1 (old)';
  assert.deepEqual(await bring(s), { ok: true, line: `${at}: handed over to this copy, the hub (pid 5) serves http://127.0.0.1:8787/ with ${OWN.version} (${OWN.code})` });
  assert.deepEqual(s.calls, [['running'], ['handOver'], ['running']]);
  const stale = ops({ running: [HUB(), HUB({ pid: 5 })] });
  assert.equal((await bring(stale))?.ok, false);
  assert.deepEqual((await bring(ops({ running: [HUB()], handed: { started: false, url: null, products: [], why: 'the hub (pid 4242) did not stop in 15 s after SIGTERM' } })))?.line, `${at}: not handed over: the hub (pid 4242) did not stop in 15 s after SIGTERM`);
  assert.match(String((await bring(ops({ running: [HUB()] }), { dryRun: true }))?.line), /: would bring it to .* by a handover to this copy$/);
  assert.deepEqual(await bring(ops({ running: [HUB({ ...OWN })] }), { dryRun: true, pending: '9.9.9' }), { ok: true, line: `the hub (pid 4242, port 8799) runs ${OWN.version} (${OWN.code}): decided once the checkout holds 9.9.9, which this dry run does not move it to` }, 'a dry run with the move still to come never says nothing is to do');

  for (const supervised of [false, true]) {
    const newer = ops({ running: [HUB({ supervised, version: '99.0.0', service: supervised ? HUB_UNIT : null })] });
    assert.deepEqual(await bring(newer), { ok: true, line: `the hub (pid 4242, port 8799) runs 99.0.0 (old), newer than this copy's ${OWN.version}: kept, never replaced with an older copy` });
    assert.deepEqual(newer.calls, [['running']]);
  }
  assert.equal(await bring(ops({ running: [] })), null, 'no hub: the Factory Center line says so');
});

const BEHIND = `; no deployment here runs this copy's ${OWN.version} yet: the hub moves to it once one does`;

// protects: [2217-89bcbe] a restart said to bring new code when the hub's own checkout still holds the old release
test("[2217-89bcbe] a supervised hub whose own checkout is behind this copy is said so, with what moves the hub", async () => {
  const c = checkout('0.0.2');
  const note = BEHIND;
  const current = ops({ running: [HUB({ supervised: true, service: HUB_UNIT, script: c.script, ...c.code })] });
  assert.deepEqual(await bring(current), { ok: true, line: `the hub (pid 4242, port 8799) runs 0.0.2 (${c.code.code}), its checkout's code: nothing to restart${note}` });
  assert.deepEqual(current.calls, [['running']]);
  const moved = ops({ running: [HUB({ supervised: true, service: HUB_UNIT, script: c.script })] });
  assert.ok((await bring(moved))?.line.endsWith(note));
  assert.deepEqual((await bring(ops({ running: [HUB({ supervised: true, script: path.join(tmp('gone'), 'train', 'ops', 'hub.mjs') })] })))?.ok, false, 'a checkout not read is left as it is');
});

/** A dispatcher worktree whose copy ships the hub and its unit. @param {string} wt */
function worktree(wt) {
  const sys = path.join(wt, 'rational-trains');
  fs.mkdirSync(path.join(sys, 'train', 'ops'), { recursive: true });
  fs.mkdirSync(path.join(sys, 'train', 'systemd'), { recursive: true });
  fs.writeFileSync(path.join(sys, 'VERSION'), '0.8.0\n');
  fs.writeFileSync(path.join(sys, 'train', 'ops', 'hub.mjs'), '');
  fs.copyFileSync(path.join(systemRoot(), 'train', 'systemd', HUB_UNIT), path.join(sys, 'train', 'systemd', HUB_UNIT));
  return { wt, sys, hub: path.join(sys, 'train', 'ops', 'hub.mjs') };
}

/** A systemctl --user call's answer, which changes what it answers next. @param {Record<string, string>} state @param {string[]} args */
function systemctl(state, [, verb, ...rest]) {
  const unit = String(rest.at(-1));
  if (verb === 'is-enabled' || verb === 'is-active') return ok(state[`${verb} ${unit}`] ?? '');
  if (verb === 'enable' || verb === 'disable') state[`is-enabled ${unit}`] = `${verb}d`;
  if (verb === 'disable' && rest.includes('--now')) state[`is-active ${unit}`] = 'inactive';
  if (verb === 'restart') state[`is-active ${unit}`] = 'active';
  return ok('');
}

/** systemctl and hub-address.mjs as a machine with a user bus answers them, every call kept. @param {{ running?: object | null, served?: object, units?: Record<string, string>, bus?: boolean }} o */
function machine({ running = null, served = { ok: true, pid: 4243, why: null }, units = {}, bus = true }) {
  const calls = /** @type {string[]} */ ([]);
  const state = { ...units };
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
    const node = cmd === process.execPath;
    calls.push(node ? `${path.basename(args[0])} ${args.slice(1).join(' ')}` : `${cmd} ${args.join(' ')}`);
    if (cmd === 'systemctl') return bus ? systemctl(state, args) : { status: 1, stdout: '', stderr: 'Failed to connect to bus: No medium found', error: null };
    if (node && args[1] === '--running') return ok(running);
    if (node && args[1] === '--served') return { ...ok(served), status: /** @type {any} */ (served).ok ? 0 : 1 };
    return ok('done');
  };
  return { run, calls, state };
}

/** A user unit made by hand that runs a hub, under `name`. @param {string} home @param {string} name */
const handMade = (home, name) => {
  const file = path.join(hubPlaces(home).unitDir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '[Service]\nExecStart=/usr/bin/node /home/someone/hub-wt/train/ops/hub.mjs --port 8799 --product /work/a\n');
  return file;
};
const MINE = 'my-hub.service';
const RUNS = { [`is-enabled ${MINE}`]: 'enabled', [`is-active ${MINE}`]: 'active' };

// protects: [2217-b5ddb7] a hub a hand-made unit runs handed over as a detached one, its unit left enabled beside the managed one, or a failed switch leaving that unit off
test('[2217-b5ddb7] a hub a hand-made unit runs, under any name, moves by the hub\'s install to the managed unit on its port and checkouts, the hand-made unit stopped, disabled and put back on a failure', async () => {
  const unitHome = tmp('home');
  handMade(unitHome, 'factory-center.service');
  const at = 'the hub (pid 4242, port 8799) runs 0.0.1 (old)';
  const s = ops({ running: [HUB({ service: 'factory-center.service' }), HUB({ ...OWN })] });
  assert.deepEqual(await bring(s, { home: unitHome }), { ok: true, line: `${at}: installed` });
  assert.deepEqual(s.calls, [['running'], ['install', 'factory-center.service'], ['running']], 'never handed over');
  assert.equal((await bring(ops({ running: [HUB({ service: 'factory-center.service' })], installed: { ok: true, left: true, lines: ['not installed here'] } }), { home: unitHome }))?.ok, false, 'an install refused is no step done');
  const lagging = checkout('0.0.3');
  const behind = ops({ running: [HUB({ service: 'factory-center.service' }), HUB({ version: '0.0.3' })], source: lagging.sys });
  assert.deepEqual(await bring(behind, { home: unitHome }), { ok: true, line: `${at}: installed${BEHIND}` });
  const older = ops({ running: [HUB({ service: 'factory-center.service', version: '0.0.4' })], source: lagging.sys });
  assert.deepEqual(await bring(older, { home: unitHome }), { ok: true, line: `the hub (pid 4242, port 8799) runs 0.0.4 (old): kept, the dispatcher's worktree ${lagging.sys} holds 0.0.3, older: never replaced with an older copy` });
  assert.deepEqual(older.calls, [['running']]);
  const inside = ops({ running: [HUB({ service: 'code-server.service' }), HUB({ pid: 5, ...OWN })] });
  assert.equal((await bring(inside, { home: unitHome }))?.ok, true);
  assert.deepEqual(inside.calls, [['running'], ['handOver'], ['running']], "a hub started inside another service's cgroup is a detached one");

  const home = tmp('home');
  const w = worktree(path.join(tmp('base'), 'rt-dispatcher'));
  const file = handMade(home, MINE);
  const m = machine({ running: { port: 8799, pid: deadPid(), products: ['/work/a'], supervised: false, version: '0.0.1' }, units: RUNS });
  const r = hubStep({ home, env: { DISPATCH_WORKTREE: w.wt }, deployment: null, run: /** @type {any} */ (m.run), platform: 'linux', unit: MINE });
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.equal(/^ExecStart=(.*)$/m.exec(String(read(hubPlaces(home).unit)))?.[1], `${process.execPath} ${w.hub} --port 8799 --product /work/a`);
  assert.deepEqual(m.calls.filter((c) => / (disable|enable|restart) /.test(c)), [`systemctl --user disable --now ${MINE}`, `systemctl --user enable ${HUB_UNIT}`, `systemctl --user restart ${HUB_UNIT}`]);
  assert.deepEqual([read(file), fs.existsSync(`${file}.bak`), hubRecord(home)?.legacy], [null, true, null], 'retired once the install passed');

  const back = tmp('home');
  const mine = handMade(back, MINE);
  const was = read(mine);
  const f = machine({ running: { port: 8799, pid: deadPid(), products: ['/work/a'], supervised: false, service: MINE, version: '0.0.1' }, units: RUNS, served: { ok: false, pid: null, why: 'nothing answers' } });
  const failed = installHub({ from: w.sys, home: back, run: /** @type {any} */ (f.run), platform: 'linux' });
  assert.equal(failed.ok, false);
  assert.deepEqual([read(mine), read(hubPlaces(back).unit), f.state[`is-enabled ${MINE}`], f.state[`is-active ${MINE}`]], [was, null, 'enabled', 'active']);
  assert.deepEqual(hubFiles({ home: back, platform: 'linux', unit: MINE }).filter((p) => p.includes(MINE)), [mine, `${mine}.bak`], "an activation's snapshot holds its file");
  assert.deepEqual(hubUnits({ home: back, run: /** @type {any} */ (f.run), platform: 'linux', unit: MINE })[MINE], { file: true, enabled: true, active: true });

  const other = machine({ running: { port: 8799, pid: deadPid(), products: [], supervised: false, service: 'code-server.service', version: '0.0.1' } });
  assert.equal(installHub({ from: w.sys, home: tmp('home'), run: /** @type {any} */ (other.run), platform: 'linux' }).ok, true);
  assert.ok(!other.calls.some((c) => c.includes('code-server')), 'the service a detached hub was started inside is never stopped');
  const agentHome = tmp('home');
  fs.mkdirSync(path.dirname(agentFile(agentHome, 'com.someone.hub')), { recursive: true });
  fs.writeFileSync(agentFile(agentHome, 'com.someone.hub'), '<string>/home/someone/hub-wt/train/ops/hub.mjs</string>');
  const mac = machine({ running: { port: 8799, pid: deadPid(), products: [], supervised: false, service: 'com.someone.hub', version: '0.0.1' } });
  const refused = installHub({ from: w.sys, home: agentHome, run: /** @type {any} */ (mac.run), platform: 'darwin' });
  assert.deepEqual([refused.ok, refused.left, mac.calls.filter((c) => !c.includes('--running'))], [false, true, []], 'a LaunchAgent made by hand that runs the hub is refused before any change');
});

// protects: [2217-157a55] a hub under systemd read as started by hand, or a terminal's or cron's process read as a hub service
test('[2217-157a55] /hub.json names the unit that runs the hub from its cgroup, and supervised only under RT_HUB_SUPERVISED=1; a hub older than that word is read by its pid', async () => {
  assert.equal(serviceOf('0::/user.slice/user-1000.slice/user@1000.service/app.slice/factory-center.service\n'), 'factory-center.service');
  assert.equal(serviceOf('0::/user.slice/user-1000.slice/user@1000.service/app.slice/rt-factory-center.service'), HUB_UNIT);
  for (const none of ['0::/user.slice/user-1000.slice/session-3.scope', '0::/system.slice/cron.service', '0::/user.slice/user-1000.slice/user@1000.service/init.scope', '0::/']) assert.equal(serviceOf(none), null, none);
  assert.equal(ownerOf(process.pid, 'darwin'), undefined, 'not read is unknown, never detached');
  assert.deepEqual([ownService({ XPC_SERVICE_NAME: 'com.someone.hub' }, 'darwin'), ownService({ XPC_SERVICE_NAME: 'application.com.apple.Terminal.1' }, 'darwin'), ownService({ XPC_SERVICE_NAME: '0' }, 'darwin')], ['com.someone.hub', null, null]);

  const home = tmp('home');
  const said = /** @type {any[]} */ ([]);
  for (const supervised of ['', '1']) {
    const child = spawn(process.execPath, [path.join(systemRoot(), 'train', 'ops', 'hub.mjs'), '--port', '0'], { env: { ...process.env, HOME: home, DISPATCH_CRONTAB: 'false', RT_HUB_SUPERVISED: supervised }, stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      const port = await new Promise((resolve, reject) => {
        child.stdout.on('data', (d) => /127\.0\.0\.1:(\d+)\//.test(String(d)) && resolve(Number(/127\.0\.0\.1:(\d+)\//.exec(String(d))?.[1])));
        child.on('exit', (code) => reject(new Error(`the hub exited ${code}`)));
      });
      said.push(await (await fetch(`http://127.0.0.1:${port}/hub.json`)).json());
    } finally {
      child.kill('SIGTERM');
    }
  }
  const own = process.platform === 'linux' ? (ownerOf(process.pid) ?? null) : said[0].service;
  assert.deepEqual(said.map((h) => [h.supervised, h.service]), [[false, own], [true, own]]);

  const old = http.createServer((req, res) => res.end(JSON.stringify({ pid: process.pid, supervised: false, version: '0.8.4', code: 'old' })));
  await new Promise((resolve) => old.listen(0, '127.0.0.1', () => resolve(null)));
  try {
    const pre = tmp('home');
    writeAddress(addressFile(pre), { port: /** @type {import('node:net').AddressInfo} */ (old.address()).port, pid: process.pid });
    const r = await runningHub({ home: pre });
    assert.deepEqual([r?.service, r?.version], [ownerOf(process.pid), '0.8.4'], "a hub older than /hub.json's service is read by its pid's cgroup");
  } finally {
    old.close();
  }
  const unknown = ops({ running: [HUB({ service: undefined })] });
  assert.deepEqual(await bring(unknown), { ok: false, line: 'the hub (pid 4242, port 8799) runs 0.0.1 (old), and what started it is not read here: left running; restart it where it was started' });
  assert.deepEqual(unknown.calls, [['running']]);
});

// protects: [2217-2b303a] the 0.8.0 hub step recorded applied by a tick from cron that could not reach the user bus, so no later run ever installs the hub
test('[2217-2b303a] with no user bus the 0.8.0 hub step is left, not applied, and the range closes; the next run to 0.8.0 or past takes it once', () => {
  const range = (/** @type {string} */ from, /** @type {string} */ to) => ({ from, to });
  const wasLeft = { '0.8.0 machine factory-hub': 'x' };
  assert.deepEqual(reopened(range('0.8.0', '0.8.4'), wasLeft).map((e) => [e.version, e.machine]), [['0.8.0', ['factory-hub']]]);
  assert.deepEqual([reopened(range('0.8.0', '0.8.4'), {}), reopened(range('0.7.47', '0.8.0'), wasLeft), reopened(range('0.8.4', '0.8.0'), wasLeft)], [[], [], []], 'never left, due by its range, or a range down: not again');

  const home = tmp('home');
  const w = worktree(path.join(tmp('base'), 'rt-dispatcher'));
  const env = { ...process.env, HOME: home, RT_DEPLOYMENT: '', RT_PRODUCT_ROOT: tmp('product'), DISPATCH_WORKTREE: w.wt };
  const applied = () => readLedger(ledgerFile(home, null)).applied['0.8.0 machine factory-hub'];
  const open = () => readLeft(ledgerFile(home, null))['0.8.0 machine factory-hub'];
  const list = MIGRATIONS.filter((e) => e.machine.includes('factory-hub'));
  const cron = machine({ bus: false });
  const left = migrateMachine({ from: '0.7.47', to: '0.8.0', env, run: /** @type {any} */ (cron.run), held: true, list });
  assert.equal(left.ok, true, left.why);
  assert.deepEqual([left.left.filter((l) => l.startsWith('0.8.0 machine factory-hub: ')).length, applied(), typeof open()], [1, undefined, 'string']);
  assert.match(String(left.left[0]), /^0\.8\.0 machine factory-hub: the hub's unit's state could not be read here \(systemctl --user cannot run: Failed to connect to bus: No medium found\); what is left is: node .*machine\.mjs --hub$/);

  fs.writeFileSync(ledgerFile(home, null), `${JSON.stringify({ migrated: '0.8.0', applied: {}, history: [] })}\n`);
  assert.equal(typeof open(), 'string', "an older controller's ledger write, which knows no left steps, keeps the retry");
  const m = machine({ running: { port: 8787, pid: deadPid(), products: [], supervised: false, version: '0.0.1' } });
  const again = migrateMachine({ from: '0.8.0', to: '0.8.0', env, run: /** @type {any} */ (m.run), held: true, list });
  assert.equal(again.ok, true, again.why);
  assert.equal(m.calls.filter((c) => c === `systemctl --user restart ${HUB_UNIT}`).length, 1, m.calls.join('\n'));
  assert.deepEqual([typeof applied(), open()], ['string', undefined], 'installed on the same-version rerun with the bus, no longer left');
  assert.ok(fs.existsSync(hubPlaces(home).unit));
});
