// protects: an applied 0.8.0 factory-hub key with no service surviving every later machine update (#2374)
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { keepMigrated, keepUpdate, ledgerFile, MIGRATIONS, readLedger, readLeft } from '../../lib/update-migrations.mjs';
import { HUB_UNIT, hubPlaces, hubRecord, hubStep, installHub } from '../../train/machine.mjs';
import { migrateMachine } from '../../train/update-migrate.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-repair-2374-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const bin = path.join(dir, 'bin');
const failWatchdog = path.join(dir, 'fail-watchdog');
fs.mkdirSync(bin);
// installWatchdog has its own runner. It too must never reach the host's systemd.
fs.writeFileSync(path.join(bin, 'systemctl'), `#!/bin/sh
case "$*" in
  *enable*) if [ -e '${failWatchdog}' ]; then echo 'watchdog enable failed' >&2; exit 1; fi ;;
esac
exit 0
`, { mode: 0o755 });
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
process.env.RT_PLATFORM_STANDIN = 'linux';

const OLD = '0.8.0 machine factory-hub';
const REPAIR = '0.8.5 machine factory-hub-repair';
let serial = 0;
const tmp = (name) => {
  const place = path.join(dir, `${name}-${++serial}`);
  fs.mkdirSync(place, { recursive: true });
  return place;
};
const read = (file) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
const ok = (out = '') => ({ status: 0, stdout: `${typeof out === 'string' ? out : JSON.stringify(out)}\n`, stderr: '', error: null });

function worktree(version = '0.8.5') {
  const wt = tmp('dispatcher');
  const sys = path.join(wt, 'rational-trains');
  fs.mkdirSync(path.join(sys, 'train', 'ops'), { recursive: true });
  fs.mkdirSync(path.join(sys, 'train', 'systemd'), { recursive: true });
  fs.writeFileSync(path.join(sys, 'VERSION'), `${version}\n`);
  fs.writeFileSync(path.join(sys, 'train', 'ops', 'hub.mjs'), `// hub ${version}\n`);
  fs.copyFileSync(path.join(systemRoot(), 'train', 'systemd', HUB_UNIT), path.join(sys, 'train', 'systemd', HUB_UNIT));
  return { wt, sys, hub: path.join(sys, 'train', 'ops', 'hub.mjs') };
}

function fixture(version = '0.8.5', deployment = null) {
  const home = tmp('home');
  const w = worktree(version);
  const ledger = ledgerFile(home, deployment);
  fs.mkdirSync(path.dirname(ledger), { recursive: true });
  fs.writeFileSync(ledger, `${JSON.stringify({ migrated: '0.8.4', applied: { [OLD]: '2026-01-01T00:00:00Z' }, history: [] })}\n`);
  const env = { ...process.env, HOME: home, RT_TICKS_HOME: undefined, RT_DEPLOYMENT: deployment ?? '', RT_PRODUCT_ROOT: tmp('product'), DISPATCH_WORKTREE: w.wt, RT_SERVICES_STAND_IN: '' };
  return { home, w, ledger, env, p: hubPlaces(home) };
}

// Same seams as catch-up-hub.test.mjs: all hub discovery, service actions and
// readiness checks are answers in memory; no hub or service is launched.
function machine({ running = null, bus = true, served = true, units = {} } = {}) {
  const calls = [];
  const state = { ...units };
  const run = (cmd, args) => {
    calls.push(cmd === process.execPath ? `${path.basename(args[0])} ${args.slice(1).join(' ')}` : `${cmd} ${args.join(' ')}`);
    if (cmd === 'systemctl') {
      if (!bus) return { status: 1, stdout: '', stderr: 'Failed to connect to bus: No medium found', error: null };
      const [, verb, ...rest] = args;
      const unit = rest.at(-1);
      if (verb === 'is-enabled' || verb === 'is-active') return ok(state[`${verb} ${unit}`] ?? '');
      if (verb === 'enable' || verb === 'disable') state[`is-enabled ${unit}`] = `${verb}d`;
      if (verb === 'stop' || (verb === 'disable' && rest.includes('--now'))) state[`is-active ${unit}`] = 'inactive';
      if (verb === 'restart') state[`is-active ${unit}`] = 'active';
      return ok();
    }
    if (cmd === process.execPath && args[1] === '--running') return ok(running);
    if (cmd === process.execPath && args[1] === '--served') return { ...ok({ ok: served, pid: served ? 4243 : null, why: served ? null : 'replacement hub did not answer' }), status: served ? 0 : 1 };
    return ok('done');
  };
  return { calls, state, run };
}

const update = (f, m, more = {}) => migrateMachine({ from: '0.8.4', to: '0.8.5', env: f.env, run: m.run, held: true, ...more });
const mutations = (m) => m.calls.filter((c) => /^(?:kill |systemctl --user (?:enable|disable|stop|restart|daemon-reload)\b)/.test(c));
const applied = (f) => readLedger(f.ledger).applied[REPAIR];

test('[2374-1b0ccb] an ordinary machine update repairs the applied 0.8.0 key with no record or unit, once, after installation', () => {
  const f = fixture();
  const m = machine();
  const r = update(f, m);
  assert.equal(r.ok, true, r.why ?? r.lines.join('\n'));
  assert.ok(fs.existsSync(f.p.unit), 'the update must install the missing hub service despite the old applied key');
  assert.equal(hubRecord(f.home)?.hub, f.w.hub);
  assert.equal(typeof applied(f), 'string');
  assert.equal(m.calls.filter((c) => c === `systemctl --user restart ${HUB_UNIT}`).length, 1);
  const firstHub = m.calls.indexOf('hub-address.mjs --running');
  const installer = m.calls.findIndex((c) => c.startsWith('session-hook-install.mjs '));
  assert.ok(installer >= 0 && firstHub > installer, m.calls.join('\n'));
  assert.ok(r.lines.at(-1)?.startsWith(`${REPAIR}: `), r.lines.join('\n'));
  const again = machine();
  assert.equal(update(f, again).ok, true);
  assert.deepEqual(mutations(again), [], 'an applied repair never reinstalls the service');
});

test('[2374-1b0ccb] a failed machine installation leaves the repair unapplied and the hub untouched; a later success repairs it', () => {
  const f = fixture();
  const m = machine();
  fs.writeFileSync(failWatchdog, '');
  try {
    const r = update(f, m);
    assert.equal(r.ok, false, 'the watchdog stand-in must fail the installation');
    assert.match(r.why, /watchdog/);
    assert.deepEqual([read(f.p.unit), read(f.p.record), applied(f)], [null, null, undefined]);
    assert.deepEqual(mutations(m), []);
    assert.ok(!m.calls.includes('hub-address.mjs --running'), 'repair must wait until installation passes');
  } finally {
    fs.rmSync(failWatchdog, { force: true });
  }
  const next = machine();
  const r = update(f, next);
  assert.equal(r.ok, true, r.why);
  assert.ok(fs.existsSync(f.p.unit), 'successful installation must now run the deferred repair');
  assert.equal(typeof applied(f), 'string');
});

test('[2374-836d56] a bus-unavailable repair closes its successful range but stays unapplied with its reason, then runs once on the same version', () => {
  const f = fixture();
  const range = { from: '0.8.4', to: '0.8.5' };
  keepUpdate(f.ledger, range);
  const r = update(f, machine({ bus: false }));
  assert.equal(r.ok, true, r.why);
  // The controller closes successful ranges even when a machine step was left.
  if (r.ok) keepMigrated(f.ledger, range.to);
  assert.deepEqual([readLedger(f.ledger).migrated, readLedger(f.ledger).update, applied(f)], ['0.8.5', undefined, undefined]);
  const left = r.left.filter((line) => line.startsWith(`${REPAIR}: `));
  assert.equal(left.length, 1, 'the missing service must be reported as a deferred repair');
  assert.match(left[0], /systemctl --user cannot run: Failed to connect to bus: No medium found/);
  assert.equal(typeof readLeft(f.ledger)[REPAIR], 'string');
  assert.deepEqual([read(f.p.unit), read(f.p.record)], [null, null]);
  const m = machine();
  const again = update(f, m, { from: readLedger(f.ledger).migrated });
  assert.equal(again.ok, true, again.why);
  assert.equal(typeof applied(f), 'string');
  assert.equal(readLeft(f.ledger)[REPAIR], undefined);
  assert.equal(m.calls.filter((c) => c === `systemctl --user restart ${HUB_UNIT}`).length, 1, m.calls.join('\n'));
  assert.ok(fs.existsSync(f.p.unit));
});

test('[2374-836d56] an unapplied repair is selected above the migration lower bound even without a saved retry marker', () => {
  for (const to of ['0.8.5', '0.8.6']) {
    const f = fixture();
    keepMigrated(f.ledger, to);
    assert.equal(readLeft(f.ledger)[REPAIR], undefined);
    const m = machine();
    const r = update(f, m, { from: to, to });
    assert.equal(r.ok, true, r.why);
    assert.ok(fs.existsSync(f.p.unit), `an unapplied repair must run on a same-version ${to} update`);
    assert.equal(typeof applied(f), 'string');
    assert.equal(m.calls.filter((c) => c === `systemctl --user restart ${HUB_UNIT}`).length, 1);
  }
});

test('[2374-bdb5cc] another deployment supplies the running hub: repair records its key and leaves ownership and service untouched', () => {
  const f = fixture('0.8.5', 'second');
  const first = worktree();
  const installed = installHub({ from: first.sys, home: f.home, deployment: 'first', run: machine().run, platform: 'linux' });
  assert.equal(installed.ok, true, installed.lines.join('\n'));
  const before = [read(f.p.unit), read(f.p.record)];
  const m = machine({ running: { port: 8787, pid: 4242, products: ['/work/first'], supervised: true, service: HUB_UNIT, script: first.hub, version: '0.8.5', code: 'first' } });
  const r = update(f, m);
  assert.equal(r.ok, true, r.why);
  assert.deepEqual([read(f.p.unit), read(f.p.record)], before);
  assert.deepEqual(mutations(m), []);
  assert.equal(typeof applied(f), 'string', 'lawful ownership is a completed repair, not a forever pending step');
  assert.equal(hubRecord(f.home)?.deployment, 'first');
});

test('[2374-1b0ccb] repair requires both a missing hub record and a missing managed unit', () => {
  for (const kept of ['record', 'unit']) {
    const f = fixture();
    const installed = installHub({ from: f.w.sys, home: f.home, run: machine().run, platform: 'linux' });
    assert.equal(installed.ok, true, installed.lines.join('\n'));
    fs.rmSync(kept === 'record' ? f.p.unit : f.p.record);
    const before = [read(f.p.unit), read(f.p.record)];
    const m = machine();
    const r = update(f, m);
    assert.equal(r.ok, true, r.why);
    assert.deepEqual([read(f.p.unit), read(f.p.record)], before, `a surviving ${kept} excludes repair`);
    assert.deepEqual(mutations(m), []);
    assert.equal(typeof applied(f), 'string');
  }
});

function legacyFixture() {
  const f = fixture();
  fs.mkdirSync(f.p.unitDir, { recursive: true });
  fs.writeFileSync(f.p.legacy, '[Service]\nExecStart=/usr/bin/node /work/old/train/ops/hub.mjs\n');
  const unit = path.basename(f.p.legacy);
  const running = { port: 8799, pid: 4242, products: ['/work/a'], supervised: true, service: unit, version: '0.8.4', code: 'old' };
  const units = { [`is-enabled ${unit}`]: 'enabled', [`is-active ${unit}`]: 'active' };
  return { ...f, running, units, unit };
}

test('[2374-1b0ccb] repair under the activation lock keeps the replaced hand-made unit for activation rollback', () => {
  const f = legacyFixture();
  const before = read(f.p.legacy);
  const m = machine({ running: f.running, units: f.units });
  const r = update(f, m);
  assert.equal(r.ok, true, r.why);
  assert.ok(fs.existsSync(f.p.unit), 'repair must switch to the managed service');
  assert.equal(typeof applied(f), 'string');
  assert.deepEqual([read(f.p.legacy), fs.existsSync(`${f.p.legacy}.bak`), hubRecord(f.home)?.legacy], [before, false, f.p.legacy], 'held must reach hubStep: retirement waits for the activation record');
  assert.equal(m.state[`is-active ${f.unit}`], 'inactive');
  assert.equal(m.state[`is-active ${HUB_UNIT}`], 'active');
});

test('[2374-1b0ccb] a repair whose replacement fails readiness restores the hand-made service and stays unapplied', () => {
  const f = legacyFixture();
  const before = read(f.p.legacy);
  const m = machine({ running: f.running, units: f.units, served: false });
  const r = update(f, m);
  assert.equal(r.ok, false, 'a failed repair must fail the machine step');
  assert.match(r.why, /replacement hub did not answer/);
  assert.deepEqual([read(f.p.legacy), read(f.p.unit), read(f.p.record), applied(f)], [before, null, null, undefined]);
  assert.equal(m.state[`is-enabled ${f.unit}`], 'enabled');
  assert.equal(m.state[`is-active ${f.unit}`], 'active');
  assert.equal(m.state[`is-active ${HUB_UNIT}`], 'inactive');
});

test('[2374-3e4607] hubStep on the catch-up installation path refuses an older dispatcher copy and names both versions', () => {
  const f = fixture('0.8.4');
  const legacy = f.p.legacy;
  fs.mkdirSync(f.p.unitDir, { recursive: true });
  fs.writeFileSync(legacy, '[Service]\nExecStart=/usr/bin/node /work/old/train/ops/hub.mjs\n');
  const before = read(legacy);
  const m = machine({ running: { port: 8799, pid: 4242, products: ['/work/a'], supervised: true, service: path.basename(legacy), version: '0.8.6', code: 'newer' } });
  const r = hubStep({ home: f.home, env: f.env, deployment: null, run: m.run, platform: 'linux', unit: path.basename(legacy) });
  assert.deepEqual(mutations(m), [], 'the newer hub must be refused before any service change');
  assert.deepEqual([read(legacy), read(f.p.unit), read(f.p.record)], [before, null, null]);
  assert.equal(r.lines.length, 1);
  assert.match(r.lines[0], /0\.8\.4/);
  assert.match(r.lines[0], /0\.8\.6/);
  assert.match(r.lines[0], /older|newer|downgrad/i);
});

test('[2374-3e4607] the ordinary update hub step also refuses to replace a newer running hub with its older dispatcher copy', () => {
  const f = fixture('0.8.4');
  // Exercise the existing update caller too, independently of the new repair.
  fs.writeFileSync(f.ledger, `${JSON.stringify({ applied: {}, history: [] })}\n`);
  const m = machine({ running: { port: 8799, pid: 4242, products: ['/work/a'], supervised: true, service: HUB_UNIT, version: '0.8.6', code: 'newer' } });
  const r = update(f, m, { from: '0.7.47', to: '0.8.0', list: MIGRATIONS.filter((e) => e.machine.includes('factory-hub')) });
  assert.deepEqual(mutations(m), [], 'the update must preserve the newer hub');
  assert.deepEqual([read(f.p.unit), read(f.p.record)], [null, null]);
  const lines = [...r.lines, ...r.left].filter((line) => /0\.8\.4/.test(line) && /0\.8\.6/.test(line));
  assert.equal(lines.length, 1, 'one line must explain both versions');
  assert.match(lines[0], /older|newer|downgrad/i);
});
