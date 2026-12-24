import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { stateDir } from '../../lib/files.mjs';
import { labelOf } from '../../lib/launchd.mjs';
import { pollUntil } from '../../lib/supervise.mjs';
import { releasesDir, systemRoot } from '../../lib/system-root.mjs';
import { bringHub, catchUp } from '../../train/catch-up.mjs';
import { runner } from '../../train/command-result.mjs';
import { HUB_UNIT, hubLaid, hubPlaces, hubRecord, hubStep, installHub, relaunchHub } from '../../train/machine.mjs';
import { PLATFORMS } from '../../train/node-release.mjs';
import { ownService } from '../../train/ops/hub.mjs';
import { hubSide } from '../../train/uninstall.mjs';
import { beginUpgrade, readUpgrade } from '../../train/upgrade-record.mjs';
import { startUpgrade } from '../../train/upgrade-start.mjs';
import { copySystem } from './fixtures/product.mjs';

const ROOT = systemRoot();
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-release-2676-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const [N, N1, N2] = ['9.0.0', '9.1.0', '9.2.0'];

const write = (file, text, mode) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, mode ? { mode } : undefined);
};
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
const scratch = (name) => fs.mkdtempSync(path.join(dir, `${name}-`));
const hubIn = (system) => path.join(system, 'train/ops/hub.mjs');
const releaseAt = (home, version) => path.join(releasesDir(home), version, 'rational-trains');

/** A system folder that ships a hub and its unit; version null: one that says none. */
function system(at, version) {
  if (version) write(path.join(at, 'VERSION'), `${version}\n`);
  write(hubIn(at), `// ${version}\n`);
  write(path.join(at, 'train/systemd', HUB_UNIT), read(path.join(ROOT, 'train/systemd', HUB_UNIT)));
  return at;
}

/**
 * A machine whose schedule names a dispatcher worktree per entry, `installed` releases laid beside, and what systemctl, the
 * schedule and hub-address.mjs answer. `hub`: what runs, `serves`: whether the hub laid next answers.
 */
function machine(copies, { installed = [], hub = null, serves = true } = {}) {
  const home = scratch('home');
  const systems = Object.fromEntries(Object.entries(copies).map(([id, v]) => [id, system(path.join(home, `dispatcher-${id}`, 'rational-trains'), v)]));
  const lay = (v) => (system(releaseAt(home, v), v), write(path.join(releasesDir(home), v, 'manifest.json'), '{}\n'));
  installed.forEach(lay);
  const schedule = Object.keys(copies).map((id) => `4-59/20 * * * * ${systems[id]}/train/dispatch.sh --tick >> /dev/null 2>&1  # #706 train dispatcher${id === 'first' ? '' : `, deployment ${id}`}\n`).join('');
  const m = { home, systems, schedule, hub, serves, calls: [], units: { [`is-enabled ${HUB_UNIT}`]: 'enabled', [`is-active ${HUB_UNIT}`]: 'active' }, lay };
  const ok = (out) => ({ status: 0, stdout: `${typeof out === 'string' ? out : JSON.stringify(out)}\n`, stderr: '', error: null });
  m.run = (cmd, args) => {
    if (cmd === 'crontab') return ok(schedule);
    if (cmd === 'systemctl') {
      const [, verb, ...rest] = args;
      if (verb.startsWith('is-')) return ok(m.units[`${verb} ${rest[0]}`] ?? '');
      if (verb !== 'show') m.calls.push([verb, ...rest].join(' '));
      return ok('');
    }
    if (args[1] === '--running') return ok(m.hub);
    if (args[1] === '--served') return ok(m.serves ? { ok: true, pid: 7 } : { ok: false, why: 'nothing answers' });
    return { status: 1, stdout: '', stderr: 'no such stand-in', error: null };
  };
  m.step = (deployment, more = {}) => hubStep({ home, env: { DISPATCH_WORKTREE: path.join(home, `dispatcher-${deployment ?? 'first'}`) }, deployment, run: m.run, platform: 'linux', ...more });
  m.exec = () => /^ExecStart=\S+ (.*)$/m.exec(read(hubPlaces(home).unit) ?? '')?.[1];
  m.serving = (from, version) => (m.hub = { port: 8799, pid: 2 ** 30, products: ['/work/a'], supervised: true, service: HUB_UNIT, script: hubIn(from), version });
  return m;
}

/** The unit and the record a release before this one laid for a hub that runs from a deployment's dispatcher worktree. */
function laidBefore(m, id) {
  const p = hubPlaces(m.home);
  write(p.unit, `[Service]\nExecStart=/usr/bin/node ${hubIn(m.systems[id])} --port 8799 --product /work/a\nRestart=always\n`);
  write(p.record, `${JSON.stringify({ deployment: id === 'first' ? null : id, hub: hubIn(m.systems[id]), port: 8799, products: ['/work/a'], legacy: null, detached: null, at: '2026-12-01T00:00:00Z' })}\n`);
  m.serving(m.systems[id], read(path.join(m.systems[id], 'VERSION')).trim());
  return [p.unit, p.record].map(read);
}

// protects: [2676-2eaa64] the page moved by a release that was only fetched, or by the caller's own older one (integration)
test('the hub runs from the newest release a deployment runs, never the newest installed, and a second run changes nothing', () => {
  const m = machine({ first: N, blog: N1 }, { installed: [N, N1, N2] });
  laidBefore(m, 'first');
  assert.equal(m.step(null).ok, true);
  const at = `${hubIn(releaseAt(m.home, N1))} --port 8799 --product /work/a`;
  assert.equal(m.exec(), at);
  const { at: _at, ...record } = hubRecord(m.home);
  assert.deepEqual(record, { release: N1, hub: hubIn(releaseAt(m.home, N1)), port: 8799, products: ['/work/a'], legacy: null, detached: null });

  m.serving(releaseAt(m.home, N1), N1);
  m.calls = [];
  for (const caller of [null, 'blog', undefined]) assert.match(m.step(caller).lines.join('\n'), /: unchanged, the supervised hub serves /);
  assert.deepEqual([m.exec(), m.calls], [at, []]);
});

// protects: [2676-e337a0] a machine from before this train whose hub stays on a worktree, or is lost when the release's does not answer (integration)
test('a record and a unit from before are moved, and put back byte for byte when the new hub does not answer', () => {
  const m = machine({ shop: N1 }, { installed: [N1], serves: false });
  const before = laidBefore(m, 'shop');
  const failed = m.step('shop');
  assert.deepEqual([failed.ok, failed.lines.at(-1)], [false, 'the hub is put back as it was: nothing answers']);
  assert.deepEqual([hubPlaces(m.home).unit, hubPlaces(m.home).record].map(read), before);
  assert.equal(m.calls.at(-1), `restart ${HUB_UNIT}`, 'the hub that ran is started again');

  m.serves = true;
  assert.equal(m.step('shop').ok, true, 'the same release is no reason to stay on the worktree');
  assert.deepEqual([hubRecord(m.home).release, m.exec()], [N1, `${hubIn(releaseAt(m.home, N1))} --port 8799 --product /work/a`]);

  const down = machine({ shop: N1 }, { installed: [N1] });
  laidBefore(down, 'shop');
  down.hub = null;
  assert.equal(down.step('shop').ok, true);
  assert.match(down.exec(), / --port 8799 --product \/work\/a$/, 'a hub that is down keeps the address on its record');
});

// protects: [2676-09bfc6] the page taken back by an older deployment, by one whose release is not read, or while the hub is down (integration)
test('no older deployment takes the hub back, running or down, and a release that is not read is named and moves nothing', () => {
  const m = machine({ shop: N, blog: N1 }, { installed: [N, N1] });
  laidBefore(m, 'shop');
  m.step('blog');
  const laid = [m.exec(), read(hubPlaces(m.home).record)];
  const same = (why) => assert.deepEqual([m.exec(), read(hubPlaces(m.home).record), m.calls], [...laid, []], why);
  m.serving(releaseAt(m.home, N1), N1);
  m.calls = [];
  m.step('shop');
  same('the older deployment, activated last');

  fs.rmSync(path.join(m.systems.blog, 'VERSION'));
  const unread = `blog's release is not read (${path.join(m.systems.blog, 'VERSION')}), so it does not move the hub`;
  assert.deepEqual(m.step('shop').lines, [unread, `the hub runs ${N1}, newer than ${N} in ${releaseAt(m.home, N)}: kept, never replaced with an older copy`]);
  same('the only release that is read is older');
  m.hub = null;
  assert.match(m.step('shop').lines[1], new RegExp(`^the hub, which is down, was laid from ${N1}, newer than ${N} `));
  same('and with the hub down');

  const quiet = machine({ shop: null });
  quiet.serving('/work/elsewhere', N);
  assert.match(quiet.step('shop').lines.at(-1), new RegExp(`^the hub runs ${N}, and .* says no release: kept`));
  assert.deepEqual(quiet.calls, []);
});

// protects: [2676-14d57c] a machine with no installed release left with no hub, or on the worktree of a deployment that is behind (integration)
test('with no installed release the dispatcher\'s worktree supplies the hub, the newest one\'s where there are two', () => {
  const m = machine({ first: N, blog: N });
  assert.equal(m.step(null).ok, true);
  assert.deepEqual([hubRecord(m.home).deployment, hubRecord(m.home).hub, m.exec()], [null, hubIn(m.systems.first), `${hubIn(m.systems.first)} --port 8787`]);
  assert.deepEqual(m.step('blog').lines, [`the hub: kept, the first deployment's dispatcher worktree supplies it (${hubIn(m.systems.first)})`]);

  write(path.join(m.systems.blog, 'VERSION'), `${N1}\n`);
  m.lay(N2);
  assert.equal(m.step(null).ok, true, 'whichever calls last');
  assert.deepEqual([hubRecord(m.home).deployment, hubRecord(m.home).hub], ['blog', hubIn(m.systems.blog)]);

  m.lay(N1);
  m.step(null);
  assert.equal(hubRecord(m.home).release, N1, 'installed since');
  write(path.join(m.systems.first, 'VERSION'), '9.3.0\n');
  m.step(null);
  assert.deepEqual([hubRecord(m.home).release, hubRecord(m.home).deployment, m.exec()], [undefined, null, `${hubIn(m.systems.first)} --port 8787`], 'a newer one that is not installed takes it from the release');
});

// protects: a move that ends the very process that makes it half way, where a page or the hub started it (integration)
test('a process of the hub\'s own service never moves it: the command for a terminal is said', () => {
  const m = machine({ shop: N1 }, { installed: [N1] });
  const was = process.env.XPC_SERVICE_NAME;
  process.env.XPC_SERVICE_NAME = labelOf('hub');
  try {
    const r = m.step('shop', { platform: 'darwin' });
    assert.deepEqual([r.ok, r.left, hubRecord(m.home)], [true, true, null]);
    assert.match(r.lines[0], new RegExp(`would end: from a terminal, node ${m.systems.shop}/train/machine\\.mjs --hub$`), "the deployment's own copy, which knows its product");
  } finally {
    if (was === undefined) delete process.env.XPC_SERVICE_NAME;
    else process.env.XPC_SERVICE_NAME = was;
  }
});

// protects: on macOS, an upgrade the hub resumed taken for a part of the hub, so its end never moves the hub (process)
test('an upgrade that a LaunchAgent starts is no part of that service', async () => {
  const home = scratch('home');
  write(path.join(releaseAt(home, N1), 'bin/rt'), `exec '${process.execPath}' --input-type=module -e "import { ownService } from '${path.join(ROOT, 'train/ops/hub.mjs')}'; console.log('its service: ' + ownService(process.env, 'darwin'))"\n`);
  const env = { ...process.env, HOME: home, XPC_SERVICE_NAME: labelOf('hub') };
  assert.equal(ownService(env, 'darwin'), labelOf('hub'));
  const { log } = await startUpgrade({ home, env, to: N1, args: ['--all'], run: () => ({ status: 1, stdout: '', stderr: '', error: null }) });
  const said = await pollUntil(async () => /^its service: .*$/m.exec(read(log))?.[0] ?? null, { timeoutMs: 30_000, everyMs: 50 });
  assert.equal(said.value, 'its service: null');
});

// protects: a hub a person switched off, in systemd or in Login Items, started again by the next activation, or one left behind with no word where no service manager answers (unit)
test('a hub that is switched off counts as none laid, on Linux and on macOS, where its plist stays, and an unread one as neither', () => {
  const m = machine({ shop: N1 });
  laidBefore(m, 'shop');
  assert.equal(hubLaid({ home: m.home, run: m.run, platform: 'linux' }), true);
  m.units[`is-enabled ${HUB_UNIT}`] = 'disabled';
  assert.equal(hubLaid({ home: m.home, run: m.run, platform: 'linux' }), false);
  const noBus = () => ({ status: 1, stdout: '', stderr: 'Failed to connect to bus: No medium found', error: null });
  assert.throws(() => hubLaid({ home: m.home, run: noBus, platform: 'linux' }), /is not read: .*No medium found/);
  assert.equal(hubLaid({ home: scratch('home'), run: noBus, platform: 'linux' }), false, 'none was laid, so nobody is asked');

  const launchd = (disabled, status = 0) => (_cmd, [verb]) => (verb === 'print-disabled' ? { status, stdout: `disabled services = {\n${disabled}}\n`, stderr: '', error: null } : { status: 113, stdout: '', stderr: '', error: null });
  const laid = (run) => hubLaid({ home: m.home, run, platform: 'darwin' });
  assert.equal(laid(launchd('')), false, 'no LaunchAgent');
  write(hubPlaces(m.home).agent, '<plist/>\n');
  assert.deepEqual([laid(launchd('')), laid(launchd(`\t"${labelOf('hub')}" => enabled\n`)), laid(launchd(`\t"${labelOf('hub')}" => disabled\n`)), laid(launchd(`\t"${labelOf('hub')}" => true\n`))], [true, true, false, false]);
  assert.throws(() => laid(launchd('', 1)), /print-disabled/, 'not read is no yes');
});

/** The catch-up's hub step over stand-in effects, and which it had. */
async function bring({ was, source, laid = true, ...o }) {
  const did = [];
  const ops = { running: async () => was, laid: () => laid, source: () => ({ from: null, release: null, unread: [], ...source }), install: () => (did.push('install'), { ok: true, lines: ['moved'] }), restart: () => (did.push('restart'), null), served: async () => ({ ok: true, pid: 9 }), handOver: async ({ script }) => (did.push(script), { started: false, why: 'a stand-in' }) };
  return { step: await bringHub({ home: scratch('home'), dryRun: false, inPage: false, primary: ROOT, ops, ...o }), did };
}

// protects: a catch-up that only restarts a hub another folder supplies now, ends its own page, or drops a hub that is down (unit)
test('the catch-up moves a supervised hub to the installed release, and restarts it only where it stays', async () => {
  const [old, release] = [system(scratch('old'), N), system(scratch('release'), N1)];
  const was = { port: 1, pid: 1, products: [], supervised: true, service: HUB_UNIT, script: hubIn(old), version: N, code: 'before' };
  const source = { from: release, release: N1, unread: ["blog's release is not read"] };
  const moved = await bring({ was, source });
  assert.deepEqual([moved.did, moved.step.ok], [['install'], true]);
  assert.match(moved.step.line, /; blog's release is not read$/);
  assert.deepEqual((await bring({ was, source, dryRun: true })).did, []);
  const page = await bring({ was, source, inPage: true });
  assert.deepEqual([page.did, page.step.ok], [[], false]);
  assert.match(page.step.line, /ends this page's server, so it runs from a terminal: node /);
  assert.deepEqual((await bring({ was: { ...was, script: hubIn(release), version: N1 }, source })).did, ['restart']);
  const behind = system(scratch('worktree'), '0.0.2');
  assert.deepEqual((await bring({ was: { ...was, script: hubIn(behind), version: '0.0.1' }, source: { from: behind } })).did, ['restart'], 'its own worktree, whose code moved');
  assert.deepEqual((await bring({ was: { ...was, version: N2 }, source })).did, [], 'newer');
  assert.deepEqual((await bring({ was: null, source })).did, ['install']);
  assert.equal((await bring({ was: null, source, laid: false })).step, null);
});

// protects: with no installed release, a catch-up from a deployment that is behind keeping the hub from the newest worktree, or handing it to its own older copy (unit)
test('a catch-up from an older deployment brings the hub to the newer dispatcher\'s worktree it chose', async () => {
  const [caller, between, newest] = [system(path.join(scratch('caller'), 'rational-trains'), N), system(scratch('between'), N1), system(scratch('newest'), N2)];
  const was = { port: 1, pid: 1, products: [], supervised: true, service: HUB_UNIT, script: hubIn(between), version: N1, code: 'before' };
  const from = { primary: path.dirname(caller), source: { from: newest } };
  assert.deepEqual((await bring({ was, ...from })).did, ['install']);
  assert.deepEqual((await bring({ was: { ...was, supervised: false, service: null }, ...from })).did, [hubIn(newest)], 'a detached one too');
  const kept = await bring({ was: { ...was, version: '9.3.0' }, ...from });
  assert.deepEqual([kept.did, kept.step.ok], [[], true]);
  assert.ok(kept.step.line.endsWith(`newer than the dispatcher's worktree ${newest}'s ${N2}: kept, never replaced with an older copy`), kept.step.line);
});

/** A product's primary checkout whose copy is at a version, merged and pushed, and not for the catch-up to move. */
function product(root, version, settings = '') {
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-C', root, ...args], { stdio: 'pipe' });
  write(path.join(root, 'rational-trains/VERSION'), `${version}\n`);
  write(path.join(root, 'rational-trains.product.conf'), 'RT_VERSION_FILE=VERSION\n');
  git('init', '-q', '-b', 'main');
  git('init', '-q', '--bare', '-b', 'main', `${root}.git`);
  git('add', '-A');
  git('commit', '-qm', 'the update, merged');
  git('remote', 'add', 'origin', `${root}.git`);
  git('push', '-q', 'origin', 'main');
  write(path.join(root, 'rational-trains.env'), `RT_GCP_PROJECT=none\nRT_PRIMARY_FOLLOWS_MAIN=no\n${settings}`);
  return git;
}

// protects: the hub moved once for each deployment of an upgrade, which its end does once (integration)
test('a catch-up beside a live rt upgrade leaves the hub to that run\'s end', async () => {
  const base = scratch('live');
  const [primary, home] = ['product', 'home'].map((n) => path.join(base, n));
  product(primary, N);
  const env = { PATH: process.env.PATH, HOME: home, XDG_CACHE_HOME: path.join(base, 'cache'), RT_PRODUCT_ROOT: primary, GIT_CEILING_DIRECTORIES: base };
  beginUpgrade(home, { to: N, by: 'person', queued: {}, kept: [] });
  const { lines } = await catchUp({ env, cwd: primary, hub: async () => null, ops: { running: () => assert.fail('the hub is not looked at') } });
  assert.ok(lines.includes('the Factory Center hub: left to the rt upgrade that runs, which moves it at its end'), lines.join('\n'));
});

// protects: the first deployment's uninstall taking a hub that an installed release supplies away from the others (integration)
test('an uninstall leaves a hub on an installed release to the other deployments, and the last one removes its service', () => {
  const m = machine({ first: N1, blog: N1 }, { installed: [N1] });
  m.step(null);
  const record = read(hubPlaces(m.home).record);
  const uninstall = (deployment, schedule) => hubSide({ deployment, home: m.home, schedule, run: m.run, dry: false, say: () => {}, platform: 'linux' });
  m.calls = [];
  assert.deepEqual([uninstall(null, m.schedule), read(hubPlaces(m.home).record), m.calls], [false, record, []]);
  uninstall('blog', m.schedule.split('\n')[1]);
  assert.deepEqual([hubRecord(m.home), m.exec()], [null, undefined]);
});

// protects: #2668 a hub started again taking the product of the process that started it for its own (process)
test('a hub started again is given no product', () => {
  const home = scratch('home');
  const script = path.join(home, 'hub.mjs');
  write(script, `console.log('its product: ' + (process.env.RT_PRODUCT_ROOT ?? 'none'));\nprocess.exitCode = 1;\n`);
  const was = process.env.RT_PRODUCT_ROOT;
  process.env.RT_PRODUCT_ROOT = home;
  try {
    assert.equal(relaunchHub({ home, hub: { script, port: 1, products: [] } }), 'the hub running detached before is NOT started again (its product: none)');
  } finally {
    if (was === undefined) delete process.env.RT_PRODUCT_ROOT;
    else process.env.RT_PRODUCT_ROOT = was;
  }
});

/** systemctl --user for one unit, which starts what its file says, and notes each start with whether an upgrade is live. */
const SYSTEMCTL = `#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { readUpgrade } from '${path.join(ROOT, 'train/upgrade-record.mjs')}';
const home = process.env.HOME;
const at = home + '/service.json';
const s = fs.existsSync(at) ? JSON.parse(fs.readFileSync(at, 'utf8')) : { enabled: false, pid: 0, starts: [] };
const [, verb, ...rest] = process.argv.slice(2);
const ours = rest.at(-1) === '${HUB_UNIT}';
const alive = () => {
  try {
    return s.pid > 0 && !/^\\d+ \\(.*\\) Z/.test(fs.readFileSync('/proc/' + s.pid + '/stat', 'utf8'));
  } catch {
    return false;
  }
};
if (verb === 'is-enabled') console.log(ours && s.enabled ? 'enabled' : 'disabled');
if (verb === 'is-active') console.log(ours && alive() ? 'active' : 'inactive');
if (verb === 'enable' && ours) s.enabled = true;
if ((verb === 'restart' || verb === 'stop') && ours) {
  if (alive()) process.kill(s.pid, 'SIGTERM');
  while (alive()) await new Promise((r) => setTimeout(r, 20));
  s.pid = 0;
}
if (verb === 'restart' && ours) {
  const [cmd, ...args] = /^ExecStart=(.*)$/m.exec(fs.readFileSync(home + '/.config/systemd/user/${HUB_UNIT}', 'utf8'))[1].split(' ');
  const log = fs.openSync(home + '/hub.log', 'a');
  const child = spawn(cmd, args, { cwd: home, detached: true, env: { ...process.env, RT_HUB_SUPERVISED: '1' }, stdio: ['ignore', log, log] });
  child.unref();
  s.pid = child.pid;
  s.starts.push({ script: args[0], live: readUpgrade(home)?.live ?? null });
}
fs.writeFileSync(at, JSON.stringify(s));
`;

/** The release's updater for this machine: it activates the release in the dispatcher's worktree. */
const UPDATER = `import fs from 'node:fs';
const root = process.argv[process.argv.indexOf('--root') + 1];
fs.writeFileSync(root.replace('product-', 'dispatcher-') + '/rational-trains/VERSION', '${N1}\\n');
console.log('stage: activation');
console.log(JSON.stringify({ state: 'updated', stage: 'activation', pr: null, why: null, command: null }));
`;

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});
const json = (port, at) => new Promise((resolve) => {
  http.get({ host: '127.0.0.1', port, path: at, agent: false }, (res) => {
    let body = '';
    res.on('data', (d) => (body += d)).on('end', () => resolve(JSON.parse(body)));
  }).on('error', () => resolve(null));
});

// protects: [2676-90df5a] the page left on the old release after an upgrade, on another port or without its projects, or its move cut into the run's record (process)
test('rt upgrade over two deployments, one of them waiting, moves the real hub once at its end, on its port and with its projects', { skip: process.platform !== 'linux' && 'the stand-in systemctl reads /proc', timeout: 300_000 }, async () => {
  const [home, bin] = [scratch('home'), scratch('bin')];
  for (const id of ['shop', 'blog']) {
    const copy = path.join(home, `dispatcher-${id}`);
    product(path.join(home, `product-${id}`), N1, `RT_DEPLOYMENT=${id}\n`)('worktree', 'add', '-q', '--detach', copy);
    copySystem(path.join(copy, 'rational-trains'), { tests: false });
    write(path.join(copy, 'rational-trains/VERSION'), `${N}\n`);
  }
  write(path.join(stateDir(home, 'blog'), 'dispatch-lock.json'), JSON.stringify({ train: 12, startedAt: '2026-12-24T08:00:00Z' }));
  const release = copySystem(releaseAt(home, N1), { tests: false });
  write(path.join(release, 'VERSION'), `${N1}\n`);
  write(path.join(release, 'train/update.mjs'), UPDATER);
  const node = { version: '24.2.0', archives: Object.fromEntries(PLATFORMS.map((p) => [`node-v24.2.0-${p}.tar.gz`, 'aa'])) };
  write(path.join(releasesDir(home), N1, 'manifest.json'), `${JSON.stringify({ name: 'rational-trains', version: N1, node }, null, 2)}\n`);
  write(path.join(releasesDir(home), '../runtimes/node-24.2.0/bin/node'), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`, 0o755);
  const cron = ['shop', 'blog'].map((id) => `4-59/20 * * * * ${home}/dispatcher-${id}/rational-trains/train/dispatch.sh --tick >> /dev/null 2>&1  # #706 train dispatcher, deployment ${id}\n`).join('');
  write(path.join(bin, 'crontab'), `#!/bin/sh\ncat <<'EOF'\n${cron}EOF\n`, 0o755);
  write(path.join(bin, 'systemctl'), SYSTEMCTL, 0o755);

  const env = { ...process.env, HOME: home, XDG_CACHE_HOME: path.join(home, 'cache'), DISPATCH_CRONTAB: path.join(bin, 'crontab'), RT_RELEASE_FETCH: 'off', PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const port = await freePort();
  const kiosk = path.join(home, 'kiosk');
  fs.mkdirSync(kiosk);
  const service = () => JSON.parse(read(path.join(home, 'service.json')));
  try {
    const old = path.join(home, 'dispatcher-shop/rational-trains');
    const before = installHub({ from: old, home, deployment: 'shop', platform: 'linux', keep: { port, products: [kiosk] }, run: (cmd, args, o) => runner(cmd, args, { ...o, env: { ...env, ...o?.env } }) });
    assert.equal(before.ok, true, `${before.lines.join('\n')}\n${read(path.join(home, 'hub.log'))}`);
    const [was, projects] = [await json(port, '/hub.json'), (await json(port, '/deployments.json')).deployments.map((p) => p.id)];
    assert.deepEqual([was.version, projects], [N, ['shop', 'blog', 'kiosk']]);

    const r = spawnSync(process.execPath, [path.join(release, 'train/upgrade.mjs'), '--all', '--to', `v${N1}`], { cwd: home, env: { ...env, RT_VERSION: N1 }, encoding: 'utf8', timeout: 240_000 });
    const said = `${r.stdout}${r.stderr}${read(path.join(stateDir(home, 'shop'), 'upgrade.log'))}${read(path.join(home, 'hub.log'))}`;
    assert.equal(r.status, 0, said);
    assert.match(r.stdout, new RegExp(`^the Factory Center hub: .*the supervised hub \\(pid \\d+\\) serves http://127\\.0\\.0\\.1:${port}/ with ${kiosk}`, 'm'));
    const now = await json(port, '/hub.json');
    assert.deepEqual([now.version, now.supervised, (await json(port, '/deployments.json')).deployments.map((p) => p.id)], [N1, true, projects]);
    assert.deepEqual(service().starts, [{ script: hubIn(old), live: null }, { script: hubIn(release), live: true }], 'once, while the run is on record as live, so the hub it starts resumes none');
    assert.deepEqual([hubRecord(home).release, hubRecord(home).port, hubRecord(home).products], [N1, port, [kiosk]]);
    const { live, endedAt, deployments } = readUpgrade(home);
    assert.deepEqual([live, Boolean(endedAt), deployments.shop.state, deployments.blog.state, deployments.blog.waits?.train], [false, true, 'updated', 'waiting', 12]);
  } finally {
    const { pid } = service();
    if (pid) process.kill(pid, 'SIGTERM');
    await pollUntil(async () => ((await json(port, '/hub.json')) ? null : true), { timeoutMs: 30_000, everyMs: 50 });
  }
});
