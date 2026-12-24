import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { activationHolder, activationLock, holdActivation, readJson, stateDir, tickLock, trainLock, writePendingNames } from '../../lib/files.mjs';
import { probe, tryHold } from '../../lib/lock.mjs';
import { COPIED, copyDir } from '../../lib/session-hook-install.mjs';
import { PENDING_NAMES } from '../../lib/settings.mjs';
import { releasesDir, systemRoot } from '../../lib/system-root.mjs';
import { inversesOf, ledgerFile, readLedger, updateId, writeLedger } from '../../lib/update-migrations.mjs';
import { activate, activationFile, readActivation } from '../../train/activate.mjs';
import { HUB_UNIT, hubPlaces, hubRecord, main as machineMain } from '../../train/machine.mjs';
import { SCHEDULE, TAG } from '../../train/dispatch-cron.mjs';
import { adoptInstalled, installMachine, TICK_READER } from '../../train/update-migrate.mjs';
import { runCommand } from '../../train/update-trial.mjs';
import { beginUpgrade } from '../../train/upgrade-record.mjs';
import { formatLine, waitsOf } from '../../train/watch/rt-version.mjs';
import { copySystem } from './fixtures/product.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-activation-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@t' });
const BIN = path.join(dir, 'bin');
const SYSTEMCTL_LOG = path.join(dir, 'systemctl.log');
fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'systemctl'), `#!/bin/sh\necho "$@" >> '${SYSTEMCTL_LOG}'\n`, { mode: 0o755 });
fs.writeFileSync(path.join(BIN, 'crontab'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`;

const BLANK = fileURLToPath(new URL('fixtures/blank-product', import.meta.url));
const [V0, V1] = ['0.9.0', '0.9.1'];
const [OLD, NEW, GONE] = ['RT_CODEX_PLAN_USD', 'RT_CODEX_PLAN_DOLLARS', 'POSTHOG_HOST'];
const ENV_TEXT = `# this machine runs this deployment\n${OLD}=100\n${GONE}=https://eu.posthog.com\n`;
const MIGRATED = `# this machine runs this deployment\n${NEW}=100\n`;
const SMOKE_OK = { status: 0, stdout: 'system smoke: ok, 7 checks\n', stderr: '' };
const HEALTH_OK = { status: 0, stdout: `health: passed after v0.9.1\n${JSON.stringify({ verdict: 'health_passed', line: 'health: passed after v0.9.1', paused: null })}\n`, stderr: '' };
const NOW = () => new Date('2026-11-11T10:00:00Z');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
const edit = (file, change) => fs.writeFileSync(file, change(fs.readFileSync(file, 'utf8')));
const commit = (repo, message) => {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', message);
};
const SYSTEM = copySystem(path.join(dir, 'system'), { tests: false });

/** V0, V1 with a migration, then V1 with only the product's file changed; `sys` is rational-trains or '' (the factory's root). */
function layout(name, sys) {
  const repo = path.join(dir, name);
  fs.cpSync(sys ? BLANK : SYSTEM, repo, { recursive: true });
  if (sys) fs.cpSync(SYSTEM, path.join(repo, sys), { recursive: true });
  else fs.writeFileSync(path.join(repo, 'rational-trains.product.conf'), 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\n');
  const at = (/** @type {string} */ f) => path.join(repo, sys, f);
  const migrations = (/** @type {object[]} */ list) => edit(at('lib/update-migrations.mjs'), (t) => t.replace(/^export const MIGRATIONS = .*$/m, `export const MIGRATIONS = Object.freeze(${JSON.stringify(list)});`));
  git(dir, 'init', '-q', '-b', 'main', repo);
  migrations([]);
  fs.writeFileSync(at('VERSION'), `${V0}\n`);
  commit(repo, V0);
  migrations([{ version: V1, settings: { renamed: [[OLD, NEW]], removed: [GONE] }, machine: [] }]);
  edit(at('lib/settings.mjs'), (t) => t.replace(`variable: '${OLD}',`, `variable: '${NEW}', was: '${OLD}',`).split('\n').filter((l) => !l.includes(`variable: '${GONE}'`)).join('\n'));
  fs.appendFileSync(at('train/watchdog.sh'), `# ${V1}\n`);
  fs.writeFileSync(at('VERSION'), `${V1}\n`);
  commit(repo, V1);
  fs.appendFileSync(path.join(repo, 'rational-trains.product.conf'), '# a product setting, the system unchanged\n');
  commit(repo, `${V1}, the product's file`);
  const [c0, c1, c2] = ['HEAD~2', 'HEAD~1', 'HEAD'].map((r) => git(repo, 'rev-parse', r));
  return { repo, sys, c0, c1, c2 };
}
const PRODUCT = layout('product', 'rational-trains');
const FACTORY = layout('factory', '');

let cases = 0;
function deployed(l, { at = l.c1, installed = l.c0, name = null, home = null, envText = ENV_TEXT, migrated = V0, applied = {} } = {}) {
  const base = path.join(dir, `case-${++cases}`);
  const [origin, primary, wt] = ['origin.git', 'primary', 'rt-dispatcher'].map((n) => path.join(base, n));
  git(dir, 'clone', '-q', '--bare', l.repo, origin);
  git(origin, 'update-ref', 'refs/heads/main', at);
  git(dir, 'clone', '-q', origin, primary);
  fs.writeFileSync(path.join(primary, 'rational-trains.env'), envText);
  fs.appendFileSync(path.join(primary, '.git', 'info', 'exclude'), 'rational-trains.env\n');
  git(primary, 'worktree', 'add', '-q', '--detach', wt, installed);
  const h = home ?? path.join(base, 'home');
  fs.mkdirSync(path.join(h, '.config', 'rt-train'), { recursive: true });
  fs.writeFileSync(path.join(h, '.config', 'rt-train', name ? `dispatch-${name}.env` : 'dispatch.env'), "# the machine's own\n");
  if (migrated) writeLedger(ledgerFile(h, name), (x) => Object.assign(x, { migrated, applied }));
  const env = { ...process.env, HOME: h, DISPATCH_CHECKOUT: primary, DISPATCH_WORKTREE: wt, DISPATCH_CRONTAB: path.join(BIN, 'crontab') };
  for (const k of ['DISPATCH_STATE_DIR', 'RT_DEPLOYMENT']) delete env[k];
  return { ...l, installed, primary, wt, home: h, name, env, envFile: path.join(primary, 'rational-trains.env'), state: stateDir(h, name), head: () => git(wt, 'rev-parse', 'HEAD') };
}

/**
 * The deployment check stood in by each checkout's own loader, `red` one more ❌ on the candidate.
 * @param {ReturnType<typeof deployed>} m
 * @param {{ caller?: 'tick' | 'update' | 'install' | 'check', inTick?: boolean, red?: string, smoke?: object | null, during?: () => void, intercept?: (cmd: string, args: string[], o: any) => any, keepNames?: boolean, tag?: string }} [o]
 */
function go(m, { caller = 'check', inTick = false, red, smoke = SMOKE_OK, during, intercept, keepNames, tag } = {}) {
  const seen = [];
  /** @type {[string, string | null][]} */
  const checked = [];
  /** @type {{ machine: boolean, tick: boolean }[]} free at the health check */
  const locks = [];
  const run = (cmd, args, options = {}) => {
    const tool = String(args[0] ?? '');
    if (tool.endsWith('train/deployment.mjs')) {
      const root = String(args.at(-1));
      if (root !== m.wt) during?.();
      const loads = runCommand(process.execPath, [path.join(root, m.sys, 'lib/settings.mjs'), '--show'], options);
      seen.push({ root, view: options.env?.RT_LOCAL_SETTINGS_DIR ?? null, loads: loads.status === 0 });
      const marks = [loads.status === 0 ? '  ✅ the settings load' : `  ❌ the settings load: ${loads.stderr.trim().split('\n')[0]}`, ...(red && root !== m.wt ? [`  ❌ ${red}`] : [])];
      return { status: marks.some((l) => l.includes('❌')) ? 1 : 0, stdout: `${marks.join('\n')}\n`, stderr: '' };
    }
    if (smoke && tool.endsWith('ci/system-smoke.mjs')) return smoke;
    if (tool.endsWith('train/update-health.mjs')) {
      locks.push({ machine: probe(activationLock(m.home)), tick: probe(tickLock(m.state)) });
      return (checked.push([String(args[2]), options.env?.RT_PRODUCT_ROOT ?? null]), HEALTH_OK);
    }
    return intercept?.(cmd, args, options) ?? runCommand(cmd, args, options);
  };
  const r = activate({ caller, inTick, run, env: m.env, home: m.home, deployment: m.name, now: NOW, keepNames, ...(tag ? { tag } : {}) });
  return { ...r, text: r.lines.join('\n'), seen, checked, locks };
}

/** @param {ReturnType<typeof deployed>} m @param {ReturnType<typeof go>} r @param {string} step @param {string} [envText] */
function kept(m, r, step, envText = ENV_TEXT) {
  assert.equal(r.code, 1, r.text);
  assert.equal(r.step, step, r.text);
  assert.equal(m.head(), m.installed, 'the installed worktree never moves on a failure');
  assert.deepEqual(readActivation(m.home, m.name), { version: V0, sha: m.installed, at: NOW().toISOString(), caller: 'check', failed: { version: V1, sha: m.c1, step, why: r.why, at: NOW().toISOString() } });
  assert.deepEqual([read(m.envFile), readLedger(ledgerFile(m.home, m.name)).migrated, fs.existsSync(path.join(m.state, PENDING_NAMES))], [envText, V0, false]);
  assert.equal(fs.existsSync(path.join(m.state, 'candidate')), false, 'the candidate goes either way');
  assert.equal(git(m.primary, 'worktree', 'list').split('\n').length, 2, 'the primary and the dispatcher worktree only');
}

const failing = (why) => (cmd, args, options) => {
  if (!args.includes('--machine')) return null;
  const real = runCommand(cmd, args, options);
  return { status: 1, stdout: `${real.stdout}${JSON.stringify({ ok: false, why })}\n`, stderr: '' };
};

// protects: an activation whose own check reads the tick minute, its machine step never told, the minute never moved
test('#2537 the activation tells the machine step it starts that its check reads the tick minute', () => {
  const told = [];
  const r = go(deployed(PRODUCT), { smoke: null, intercept: (_cmd, args, options) => (args.includes('--machine') && told.push(options?.env?.[TICK_READER]), null) });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(told, ['1']);
});

// protects: [2676-09bfc6] a tick's activation leaving the hub on the release before, taking it back from a newer one, moving it in the middle of an rt upgrade, or undone by the hub's failure (integration)
test("#2676 an activation moves the machine's hub to its installed release once it is on record, never back, and never under a live rt upgrade", () => {
  const activated = ({ runs = V0, serves = true, live = false, bus = true } = {}) => {
    const m = deployed(PRODUCT);
    const p = hubPlaces(m.home);
    const hub = path.join(m.wt, m.sys, 'train/ops/hub.mjs');
    const release = path.join(releasesDir(m.home), V1);
    fs.cpSync(path.join(m.wt, m.sys, 'train'), path.join(release, 'rational-trains/train'), { recursive: true });
    fs.writeFileSync(path.join(release, 'rational-trains/VERSION'), `${V1}\n`);
    fs.writeFileSync(path.join(release, 'manifest.json'), '{}\n');
    for (const f of [p.unit, p.record]) fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(p.unit, `[Service]\nExecStart=node ${hub} --port 8799\n`);
    const was = { deployment: null, hub, port: 8799, products: [], legacy: null };
    fs.writeFileSync(p.record, JSON.stringify(was));
    if (live) beginUpgrade(m.home, { to: V1, by: 'person', queued: {}, kept: [] });
    const says = (out) => ({ status: 0, stdout: `${typeof out === 'string' ? out : JSON.stringify(out)}\n`, stderr: '' });
    const answers = { '--running': { port: 8799, pid: 2 ** 30, products: [], supervised: true, service: HUB_UNIT, script: hub, version: runs }, '--served': serves ? { ok: true, pid: 7 } : { ok: false, why: 'nothing answers' } };
    const intercept = (cmd, args) => (cmd === 'systemctl' && !bus ? { status: 1, stdout: '', stderr: 'Failed to connect to bus: No medium found' } : cmd === 'systemctl' ? says(args[1] === 'is-enabled' ? 'enabled' : '') : String(args[0]).endsWith('hub-address.mjs') ? says(answers[args[1]]) : null);
    const r = go(m, { smoke: null, intercept });
    assert.deepEqual([r.state, m.head()], ['activated', m.c1], r.text);
    return { text: r.text, left: r.left.filter((l) => l.startsWith('the hub: ')), release: hubRecord(m.home).release, stays: JSON.stringify(hubRecord(m.home)) === JSON.stringify(was) };
  };
  const moved = activated();
  assert.deepEqual([moved.release, moved.left], [V1, []], moved.text);
  const newer = activated({ runs: '9.9.9' });
  assert.deepEqual([newer.stays, newer.left], [true, []]);
  assert.match(newer.text, /^the hub: the hub runs 9\.9\.9, newer than 0\.9\.1 in .*: kept/m);
  const later = activated({ live: true });
  assert.deepEqual([later.stays, later.left], [true, []]);
  assert.match(later.text, /^the hub: left to the rt upgrade that runs/m);
  const failed = activated({ serves: false });
  assert.deepEqual([failed.stays, failed.left], [true, ['the hub: the hub is put back as it was: nothing answers']]);
  const loggedOut = activated({ bus: false });
  assert.deepEqual([loggedOut.stays, loggedOut.left.length], [true, 1]);
  assert.match(loggedOut.left[0], /^the hub: not moved \(.*is not read: .*No medium found/);
});

// protects: a release switched to before its migration and check passed, or a candidate checkout left behind
test('#933 a good candidate: staged, checked against its migrated view, switched, installed and recorded, its checkout gone', () => {
  const m = deployed(PRODUCT);
  const r = go(m, { smoke: null });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual([r.state, r.version, r.sha, m.head()], ['activated', V1, m.c1, m.c1]);
  assert.deepEqual(readActivation(m.home, null), { version: V1, sha: m.c1, at: NOW().toISOString(), caller: 'check' });
  assert.deepEqual(r.seen.map((s) => [s.root === m.wt, s.view === null, s.loads]), [[true, true, true], [false, false, true]], 'the old release reads the live files, the candidate its staged view');
  assert.match(r.text, /^system smoke: ok, \d+ checks$/m);
  assert.deepEqual([r.checked, r.health?.verdict, r.text.split('\n').at(-1)], [[[m.wt, m.wt]], 'health_passed', 'health: passed after v0.9.1'], "#948: the activated worktree's own check, once, after the record");
  assert.deepEqual([read(m.envFile), fs.existsSync(path.join(m.state, 'candidate')), fs.existsSync(path.join(m.state, PENDING_NAMES))], [MIGRATED, false, false]);
  assert.ok(r.text.includes(`the migrations ${V0} → ${V1}: none applied; 1 already applied`), 'the staged settings are not applied twice');
  assert.equal(readLedger(ledgerFile(m.home, null)).migrated, V1);
  assert.equal(read(path.join(m.home, '.local', 'lib', 'rt-train', 'watchdog.sh')), read(path.join(m.wt, m.sys, 'train', 'watchdog.sh')));
});

// protects: [2548-e3ff96] a hotfix on main read as no system, so no tick ever activates it or leaves it
test('a hotfix is activated from its release, and the next release from the hotfix', () => {
  const repo = path.join(dir, 'hotfix');
  git(dir, 'clone', '-q', FACTORY.repo, repo);
  const commits = ['0.9.1.1', '0.9.2'].map((v) => {
    fs.writeFileSync(path.join(repo, 'VERSION'), `${v}\n`);
    commit(repo, v);
    return { version: v, sha: git(repo, 'rev-parse', 'HEAD') };
  });
  let from = { version: V1, sha: FACTORY.c1 };
  for (const to of commits) {
    const m = deployed({ ...FACTORY, repo }, { at: to.sha, installed: from.sha, envText: MIGRATED, migrated: from.version });
    const r = go(m);
    assert.deepEqual([r.code, r.state, r.version, m.head(), readLedger(ledgerFile(m.home, null)).migrated], [0, 'activated', to.version, to.sha, to.version], r.text);
    from = to;
  }
});

// protects: [2548-e3ff96] a machine that cannot leave a hotfix: the older release's own tool refuses its number, and its ledger reader the whole ledger
test('a hotfix is rolled back to the release it mends, whose own code reads three parts', () => {
  const repo = path.join(dir, 'hotfix-back');
  git(dir, 'clone', '-q', FACTORY.repo, repo);
  git(repo, 'checkout', '-q', '-b', 'older', FACTORY.c0);
  const words = path.join(repo, 'lib/release.mjs');
  const now = fs.readFileSync(words, 'utf8');
  const release = (/** @type {string} */ version, /** @type {string} */ text) => {
    fs.writeFileSync(words, text);
    fs.writeFileSync(path.join(repo, 'VERSION'), `${version}\n`);
    commit(repo, version);
    git(repo, 'tag', `v${version}`);
    return git(repo, 'rev-parse', 'HEAD');
  };
  const three = now.replace('(?:\\\\.[1-9]\\\\d*)?`', '`');
  assert.notEqual(three, now);
  const older = release('0.8.7', three);
  const hotfix = release('0.8.7.1', now);
  const m = deployed({ ...FACTORY, repo }, { at: hotfix, installed: hotfix, migrated: '0.8.7.1' });
  const [record] = inversesOf({ update: updateId({ from: '0.8.6', to: '0.8.7.1' }), entry: '0.8.7', file: m.envFile, edits: [{ names: ['RT_X'], line: 1, before: ['RT_X=1'], after: ['RT_X=2'], above: null, below: null, kept: 0 }] });
  writeLedger(ledgerFile(m.home, null), (l) => l.history.push(record));
  const r = go(m, { tag: 'v0.8.7' });
  const ledger = readLedger(ledgerFile(m.home, null));
  assert.deepEqual([r.code, r.state, r.version, m.head(), ledger.migrated, ledger.history.length], [0, 'activated', '0.8.7', older, '0.8.7', 1], r.text);
});

// protects: #1041 the activation dropping the names its updater's older loader still reads after it returns
test("#1041 an updater's activation keeps the activated release's pending names for the updater to clear", () => {
  const m = deployed(PRODUCT);
  const r = go(m, { caller: 'update', smoke: null, keepNames: true });
  assert.deepEqual([r.code, r.state, JSON.parse(String(read(path.join(m.state, PENDING_NAMES)))).version], [0, 'activated', V1], r.text);
});

// protects: a migration that cannot apply, or a check turned red, moving the worktree or leaving its half-written machine
test('#933 a failing migration, a newly red check, a failed smoke and a refused switch each keep the installed release, the record naming the step', () => {
  const both = `${ENV_TEXT}${NEW}=200\n`;
  const a = deployed(PRODUCT, { envText: both });
  const migration = go(a);
  assert.match(migration.why, new RegExp(`${NEW} and ${OLD}, its old name, are both set, to different values`));
  kept(a, migration, 'prepare', both);

  const b = deployed(PRODUCT);
  const red = go(b, { red: 'the journal: not reachable' });
  assert.match(red.why, /❌ the journal: not reachable/);
  kept(b, red, 'check');

  const c = deployed(PRODUCT);
  kept(c, go(c, { smoke: { status: 1, stdout: 'FAILED  imports rational-trains/train/dispatch.mjs (exit 1)\n', stderr: '' } }), 'smoke');

  const d = deployed(PRODUCT);
  const refused = (cmd, args) => (cmd === 'git' && args.includes('checkout') && args.includes(d.c1) ? { status: 1, stdout: '', stderr: 'error: a stand-in refusal\n' } : null);
  kept(d, go(d, { intercept: refused }), 'switch');

  const e = deployed(PRODUCT);
  const edited = `${ENV_TEXT}# the owner's edit, made while the checks ran\n`;
  const stale = go(e, { during: () => fs.writeFileSync(e.envFile, edited) });
  assert.match(stale.why, /^changed while the activation ran, so its staged copy is stale: .*rational-trains\.env; run it again$/);
  kept(e, stale, 'switch', edited);
});

// protects: an edit made after the staging read a live file and before the controller looked, written over by its stale staged copy
test('#998 an edit to a live file while the staging runs stops the switch, and the edit stays', () => {
  const m = deployed(PRODUCT);
  const edited = `${ENV_TEXT}# the owner's edit, made while the staging ran\n`;
  const intercept = (cmd, args, options) => {
    if (!args.includes('--prepare')) return null;
    const staged = runCommand(cmd, args, options);
    fs.writeFileSync(m.envFile, edited);
    return staged;
  };
  const r = go(m, { intercept });
  assert.match(String(r.why), /^changed while the activation ran, so its staged copy is stale: .*rational-trains\.env; run it again$/, r.text);
  kept(m, r, 'switch', edited);
});

// protects: a machine step that fails after it installed, leaving the new release's files, units or ledger under the old worktree
test('#933 a failure at the install or the record restores the worktree, the local files, the ledger and the units, and the old release still runs', () => {
  const m = deployed(PRODUCT);
  const r = go(m, { intercept: failing('the watchdog: a stand-in failure after the install') });
  kept(m, r, 'install');
  assert.ok(!Object.hasOwn(readLedger(ledgerFile(m.home, null)).applied, `${V1} settings`), 'the private ledger is not left in place');
  assert.equal(read(path.join(m.home, '.local', 'lib', 'rt-train', 'watchdog.sh')), read(path.join(m.wt, m.sys, 'train', 'watchdog.sh')), "the installed release's watchdog, laid again");
  assert.match(r.text, /laid again by rational-trains\/train\/machine\.mjs --watchdog/);
  const runs = runCommand(process.execPath, [path.join(m.wt, m.sys, 'lib/settings.mjs'), '--show'], { env: { HOME: m.home, RT_PRODUCT_ROOT: m.wt } });
  assert.equal(runs.status, 0, runs.stderr);

  const n = deployed(PRODUCT);
  fs.mkdirSync(activationFile(n.home, null), { recursive: true });
  const pending = writePendingNames(n.home, null, { version: V0, names: [OLD], was: [] });
  const before = read(pending);
  const record = go(n);
  assert.deepEqual([record.code, record.step, n.head(), read(n.envFile), readLedger(ledgerFile(n.home, null)).migrated, read(pending)], [1, 'record', n.c0, ENV_TEXT, V0, before], record.text);
  assert.match(record.text, /the record is not written/);
});

/**
 * The release's machine step as one that switched the hub (#2011): its unit laid and enabled, the hand-made one disabled.
 * @param {ReturnType<typeof deployed>} m @param {{ fail?: boolean }} [o]
 */
function hubSwitch(m, { fail = false, detached = /** @type {object | null} */ (null) } = {}) {
  const p = hubPlaces(m.home);
  fs.mkdirSync(p.unitDir, { recursive: true });
  fs.writeFileSync(p.legacy, '[Service]\nExecStart=/usr/bin/node /srv/factory-center/train/ops/hub.mjs --port 8799\n');
  const units = /** @type {Record<string, string>} */ ({ 'is-enabled factory-center.service': 'enabled', 'is-active factory-center.service': 'active' });
  const calls = /** @type {string[]} */ ([]);
  const intercept = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ options) => {
    if (cmd === 'systemctl') {
      calls.push(args.slice(1).join(' '));
      return { status: 0, stdout: `${units[args.slice(1).join(' ')] ?? ''}\n`, stderr: '' };
    }
    if (args.includes('--relaunch')) {
      calls.push(`relaunch ${args.slice(args.indexOf('--relaunch') + 1).join(' ')} HOME=${options?.env?.HOME}`);
      return { status: 0, stdout: '{"started":true,"code":null,"why":null}\n', stderr: '' };
    }
    if (!args.includes('--machine')) return null;
    const real = runCommand(cmd, args, options);
    fs.writeFileSync(p.unit, '[Service]\nExecStart=node hub.mjs\nRestart=always\n');
    fs.writeFileSync(p.record, `${JSON.stringify({ deployment: null, hub: path.join(m.wt, m.sys, 'train/ops/hub.mjs'), port: 8799, products: [], legacy: p.legacy, detached, at: new Date().toISOString() })}\n`);
    Object.assign(units, { 'is-enabled factory-center.service': 'disabled', 'is-active factory-center.service': 'inactive', 'is-enabled rt-factory-center.service': 'enabled', 'is-active rt-factory-center.service': 'active' });
    return fail ? { status: 1, stdout: `${real.stdout}${JSON.stringify({ ok: false, why: 'the hub: a stand-in failure' })}\n`, stderr: '' } : real;
  };
  return { p, calls, intercept };
}

// protects: [2011-2a370b] a failed activation, under the machine step or after it, leaving the new hub's unit running under the old worktree and the hand-made one off; its file retired before the record
test('[2011-2a370b] a failure during or after the machine step that switched the hub puts its files and units back; a good one retires the hand-made unit after its record', () => {
  const restored = ['daemon-reload', 'stop rt-factory-center.service', 'enable factory-center.service', 'restart factory-center.service'];
  const m = deployed(PRODUCT);
  const during = hubSwitch(m, { fail: true });
  kept(m, go(m, { intercept: during.intercept }), 'install');
  assert.deepEqual([read(during.p.unit), read(during.p.record), fs.existsSync(during.p.legacy)], [null, null, true]);
  assert.deepEqual(during.calls.slice(-restored.length), restored);

  const n = deployed(PRODUCT);
  fs.mkdirSync(activationFile(n.home, null), { recursive: true });
  const afterIt = hubSwitch(n);
  const record = go(n, { intercept: afterIt.intercept });
  assert.deepEqual([record.code, record.step, read(afterIt.p.unit), read(afterIt.p.record), fs.existsSync(afterIt.p.legacy)], [1, 'record', null, null, true], record.text);
  assert.deepEqual(afterIt.calls.slice(-restored.length), restored);
  assert.equal(afterIt.calls.some((c) => c.startsWith('relaunch')), false, 'no hub started by hand was stopped');

  const o = deployed(PRODUCT);
  fs.mkdirSync(activationFile(o.home, null), { recursive: true });
  const stopped = hubSwitch(o, { detached: { script: '/srv/by-hand/train/ops/hub.mjs', port: 8799, products: ['/work/a'] } });
  assert.equal(go(o, { intercept: stopped.intercept }).step, 'record');
  assert.equal(stopped.calls.at(-1), `relaunch /srv/by-hand/train/ops/hub.mjs --port 8799 --product /work/a HOME=${o.home}`, stopped.calls.join('\n'));

  const k = deployed(PRODUCT);
  const good = hubSwitch(k);
  const r = go(k, { intercept: good.intercept });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual([fs.existsSync(good.p.legacy), fs.existsSync(`${good.p.legacy}.bak`), readJson(good.p.record)?.legacy], [false, true, null]);
  assert.ok(r.did.includes(`${good.p.legacy}: kept as ${good.p.legacy}.bak, rt-factory-center.service replaces it`), r.did.join('\n'));
});

// protects: #950 a refresh inside the rollback window, which restores only settings.json, or killed between its removal and restore
test("#950 the plugin's refresh runs after the record, from the activated worktree; a failed activation never runs it", () => {
  const m = deployed(PRODUCT);
  const refreshes = [];
  const refreshed = (cmd, args, o) => (String(args[0]).endsWith('lib/plugin-refresh.mjs') ? (refreshes.push({ args: args.slice(1), root: o.env.RT_PRODUCT_ROOT, recorded: readActivation(m.home, null)?.sha ?? null, timeout: o.timeout }), { status: 1, stdout: "the plugin's refresh to v0.9.1: a stand-in failure\n", stderr: '' }) : null);
  const r = go(m, { smoke: null, intercept: refreshed });
  assert.deepEqual([r.code, r.state], [0, 'activated'], r.text);
  assert.deepEqual(refreshes, [{ args: ['--refresh', '--root', m.wt], root: m.wt, recorded: m.c1, timeout: 0 }], 'once, unkilled, with the record of the release it follows already written');
  assert.ok(r.left.includes(`the plugin's refresh to v0.9.1: a stand-in failure: node ${path.join(m.wt, m.sys, 'lib/plugin-refresh.mjs')} --refresh, once it is fixed`), r.left.join('\n'));
  assert.match(r.text, /^the plugin's refresh: after the activation's record \(train\/activate\.mjs\), outside its rollback$/m, 'the machine step under the lock leaves it');

  const n = deployed(PRODUCT);
  refreshes.length = 0;
  const failed = go(n, { intercept: (cmd, args, o) => refreshed(cmd, args, o) ?? failing('a stand-in failure after the install')(cmd, args, o) });
  kept(n, failed, 'install');
  assert.deepEqual(refreshes, [], 'nothing for the rollback to undo');
});

// protects: #1033 a rehearsal deployment's tick on the owner's HOME refreshing every account of the machine to the rehearsal's pin
test("#1033 a rehearsal deployment's activation refreshes no account outside its isolated profile; the factory's own still refreshes", () => {
  const name = 'rt-rehearsal-2026-11-12-1';
  const refreshes = [];
  const intercept = (cmd, args) => (String(args[0]).endsWith('lib/plugin-refresh.mjs') ? (refreshes.push(args.slice(1)), { status: 0, stdout: "the plugin's refresh to v0.9.1: a stand-in\n", stderr: '' }) : null);
  const tick = deployed(PRODUCT, { name });
  const r = go(tick, { caller: 'tick', smoke: null, intercept });
  assert.deepEqual([r.code, r.state, refreshes], [0, 'activated', []], r.text);
  assert.match(r.text, new RegExp(`^the plugin's refresh: not run, ${name} is a rehearsal deployment and this activation runs outside its isolated profile, so no account of this machine follows its pin \\(#1033\\)$`, 'm'));

  const stranger = deployed(PRODUCT, { name });
  stranger.env.CLAUDE_CONFIG_DIR = path.join(stranger.home, '.claude-work');
  go(stranger, { smoke: null, intercept });
  assert.deepEqual(refreshes, [], 'an account of the owner named by CLAUDE_CONFIG_DIR is no profile of the rehearsal');

  const profile = deployed(PRODUCT, { name });
  const account = path.join(dir, `${name}.profiles`, 'profile', '.claude');
  profile.env.CLAUDE_CONFIG_DIR = account;
  go(profile, { smoke: null, intercept });
  assert.deepEqual(refreshes, [['--refresh', '--root', profile.wt, '--config-dir', account]], 'its own isolated profile alone');

  refreshes.length = 0;
  const own = deployed(FACTORY, { name: 'sys' });
  const factory = go(own, { smoke: null, intercept });
  assert.equal(factory.code, 0, factory.text);
  assert.deepEqual(refreshes, [['--refresh', '--root', own.wt]], "every account of the machine, as #950's refresh reads them");
});

const FOLLOWS = `${ENV_TEXT}RT_PRIMARY_FOLLOWS_MAIN=yes\n`;
/** A deployment whose primary follows main, the installed release's hook laid by its schedule's line. */
function hooked() {
  const m = deployed(PRODUCT, { envText: FOLLOWS });
  const crontab = path.join(m.home, 'crontab');
  fs.writeFileSync(crontab, `#!/bin/sh\necho "${SCHEDULE} '${path.join(m.wt, m.sys, 'train', 'dispatch.sh')}' --tick  ${TAG}"\n`, { mode: 0o755 });
  m.env.DISPATCH_CRONTAB = crontab;
  fs.mkdirSync(path.join(m.home, '.claude'));
  const laid = runCommand(process.execPath, [path.join(m.wt, m.sys, 'lib/session-hook-install.mjs'), '--install'], { env: { ...m.env, RT_PRODUCT_ROOT: m.wt } });
  assert.match(laid.stdout, new RegExp(`^session hook: on, .*its copy ${V0.replaceAll('.', '\\.')} in .*: 1 written$`, 'm'), `${laid.stdout}${laid.stderr}`);
  return { ...m, settings: path.join(m.home, '.claude', 'settings.json') };
}

// protects: a rollback that keeps the failed release's newer session hook copy, which the installed release's installer never replaces
test('#998 a failure after the install puts the older session hook copy and its settings back byte for byte', () => {
  const m = hooked();
  const files = [...COPIED.map((f) => path.join(copyDir(m.home), f)), m.settings];
  const before = files.map(read);
  const r = go(m, { intercept: failing('a stand-in failure after the hook was laid') });
  kept(m, r, 'install', FOLLOWS);
  assert.deepEqual(files.map(read), before);
  assert.ok(r.text.includes(path.join(copyDir(m.home), 'VERSION')), r.text);

  const n = hooked();
  const edited = (cmd, args, options) => {
    const r2 = failing('a stand-in failure')(cmd, args, options);
    if (r2) edit(n.settings, (t) => JSON.stringify({ ...JSON.parse(t), model: 'opus' }));
    return r2;
  };
  const kept2 = go(n, { intercept: edited });
  kept(n, kept2, 'install', FOLLOWS);
  assert.equal(JSON.parse(String(read(n.settings))).model, 'opus', "the operator's own edit is never rolled back");
  assert.ok(kept2.text.includes(`NOT put back: ${n.settings} (changed beside the session hook's entry`), kept2.text);
});

// protects: an activation that runs beside another, inside a running train, or beside a tick
test('#933 a held activation.lock, a train in dispatch-lock.json and a tick each activate nothing and say why', () => {
  const m = deployed(PRODUCT);
  const fd = tryHold(activationLock(m.home));
  try {
    const r = go(m);
    assert.deepEqual([r.code, r.state, m.head()], [3, 'busy', m.c0]);
    assert.match(r.text, /^activation: nothing activated, an activation runs: it holds /m);
  } finally {
    fs.closeSync(Number(fd));
  }
  fs.writeFileSync(trainLock(m.state), JSON.stringify({ train: 12, startedAt: '2026-11-11T08:00:00Z' }));
  const train = go(m, { caller: 'update' });
  assert.deepEqual([train.code, m.head(), fs.existsSync(activationFile(m.home, null))], [3, m.c0, false]);
  assert.match(train.why, /^train #12 runs .*a train keeps the versions it started on/);
  fs.rmSync(trainLock(m.state));
  const tick = tryHold(tickLock(m.state));
  try {
    for (const caller of /** @type {const} */ (['update', 'check'])) assert.match(go(m, { caller }).why, /^a dispatcher's tick runs: it holds /, caller);
    const inTick = go(m, { caller: 'tick', inTick: true });
    assert.deepEqual([inTick.code, inTick.state, m.head(), readActivation(m.home, null)?.caller], [0, 'activated', m.c1, 'tick'], inTick.text);
  } finally {
    fs.closeSync(Number(tick));
  }
});

// protects: a tick or a started train moving the worktree, or starting, while an activation prepares beside it
test('#933 while a standalone or updater-driven activation runs, a tick skips and dispatch.sh --start is refused', () => {
  for (const caller of /** @type {const} */ (['check', 'update'])) {
    const m = deployed(PRODUCT);
    /** @type {any[]} */
    const raced = [];
    const during = () => {
      raced.push(spawnSync('flock', ['-n', '-o', '-E', '75', tickLock(m.state), 'true']).status);
      const start = spawnSync('bash', [path.join(systemRoot(), 'train/dispatch.sh'), '--start', '7'], { encoding: 'utf8', env: { ...m.env, DISPATCH_STATE_DIR: m.state, DISPATCH_TMUX: 'false', DISPATCH_GH: 'false' } });
      raced.push(start.status, start.stdout.trim());
    };
    const r = go(m, { caller, during });
    assert.equal(r.code, 0, r.text);
    assert.deepEqual(raced, [75, 75, `not started: a tick holds ${tickLock(m.state)}; run --start again once it ends`], caller);
  }
});

// protects: a product-settings commit left unactivated because the system's VERSION did not change, or its migrations run twice
test('#933 a new commit with the same system version still prepares, validates and switches, migrating nothing again', () => {
  const m = deployed(PRODUCT, { installed: PRODUCT.c1, at: PRODUCT.c2, envText: MIGRATED, migrated: V1, applied: { [`${V1} settings`]: '2026-11-10T00:00:00.000Z' } });
  const r = go(m);
  assert.equal(r.code, 0, r.text);
  assert.deepEqual([r.state, m.head(), readActivation(m.home, null)?.sha, read(m.envFile)], ['activated', m.c2, m.c2, MIGRATED]);
  assert.ok(r.text.includes(`the migrations ${V1} → ${V1}: none due`), r.text);
  assert.ok(!r.text.includes('the staged migration:'), r.text);
});

// protects: a tick's same-version pass erasing the names an open update recorded for a newer release, so the loader refuses its key
test('#998 a same-version pass keeps the pending names an open update recorded for a newer release', () => {
  const m = deployed(PRODUCT, { installed: PRODUCT.c1, at: PRODUCT.c2, envText: MIGRATED, migrated: V1, applied: { [`${V1} settings`]: '2026-11-10T00:00:00.000Z' } });
  const pending = writePendingNames(m.home, null, { version: '0.9.2', names: ['RT_ADDED_IN_092'], was: [] });
  const before = read(pending);
  const r = go(m);
  assert.deepEqual([r.code, r.state, m.head()], [0, 'activated', m.c2], r.text);
  assert.equal(read(pending), before);
});

// protects: a baseline taken from the fetched target, or from a release whose machine step never passed
test('#933 an unchanged commit is current: the baseline adopted from the installed release its ledger migrated, and never without it', () => {
  const m = deployed(PRODUCT, { at: PRODUCT.c0 });
  const r = go(m);
  assert.deepEqual([r.code, r.state, readActivation(m.home, null)], [0, 'current', { version: V0, sha: m.c0, at: NOW().toISOString(), caller: 'check' }], r.text);
  const n = deployed(PRODUCT, { at: PRODUCT.c0, migrated: null });
  assert.deepEqual([go(n).state, readActivation(n.home, null)], ['current', null]);
});

// protects: #2210 a failed activation left standing once a tick finds the head current, so every view says "activation failed" for nothing
test('#2210 a current tick ends a failure the head already runs past, its rollback hold kept, and a record with none is left as it was', () => {
  const m = deployed(PRODUCT, { at: PRODUCT.c0 });
  const good = { version: V0, sha: m.c0, at: '2026-11-10T10:00:00.000Z', caller: 'tick' };
  fs.mkdirSync(path.dirname(activationFile(m.home, null)), { recursive: true });
  fs.writeFileSync(activationFile(m.home, null), `${JSON.stringify({ ...good, rolledBack: V1, failed: { version: null, sha: null, step: 'fetch', why: 'git fetch failed (no route)', at: good.at } })}\n`);
  const r = go(m);
  assert.deepEqual([r.code, r.state, readActivation(m.home, null)], [0, 'current', { ...good, rolledBack: V1 }], r.text);
  const before = fs.readFileSync(activationFile(m.home, null), 'utf8');
  go(m);
  assert.equal(fs.readFileSync(activationFile(m.home, null), 'utf8'), before, 'a good record is not rewritten');
});

// protects: the factory validated as a blank product with a nested copy, or its tools looked for under rational-trains/
test("#933 the factory's own root: activated with its smoke run in place, and a red check keeps it", () => {
  const m = deployed(FACTORY, { name: 'sys' });
  const r = go(m, { smoke: null });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual([m.head(), readActivation(m.home, 'sys')?.sha, read(m.envFile)], [m.c1, m.c1, MIGRATED]);
  assert.match(r.text, /^system smoke: ok, 7 checks$/m);
  assert.ok(!r.text.includes('the facts this product had to give'), 'no blank product');
  const n = deployed(FACTORY, { name: 'sys' });
  kept(n, go(n, { red: 'the factory: a stand-in item' }), 'check');
});

// protects: #1045 L15 dispatch.sh --install refused for as long as the factory holds the release it rolled back to
test("#1045 L15 under the factory's hold an install keeps the held release as current, where a tick activates nothing", () => {
  const m = deployed(FACTORY, { name: 'sys' });
  const record = activationFile(m.home, 'sys');
  fs.mkdirSync(path.dirname(record), { recursive: true });
  fs.writeFileSync(record, `${JSON.stringify({ version: V0, sha: m.c0, at: NOW().toISOString(), caller: 'update', rolledBack: V1 })}\n`);
  const tick = go(m, { caller: 'tick', inTick: true });
  assert.deepEqual([tick.code, tick.state, m.head()], [0, 'none', m.c0], tick.text);
  const install = go(m, { caller: 'install', inTick: true });
  assert.deepEqual([install.code, install.state, install.version, install.sha, m.head()], [0, 'current', V0, m.c0, m.c0], install.text);
  assert.match(install.text, /^activation: current, 0\.9\.0 \([0-9a-f]{8}\) is held, rolled back from v0\.9\.1, until a release later than v0\.9\.1 \(#953\)$/m);
});

// protects: two deployments on one HOME installing the machine's shared units at once, one of them rolling back over the other
test('#933 two deployments share HOME: while one activation fails, the other is refused, and its installer too', () => {
  const a = deployed(PRODUCT);
  const b = deployed(PRODUCT, { name: 'shop', home: a.home });
  /** @type {any[]} */
  const other = [];
  const intercept = (cmd, args, options) => {
    if (!args.includes('--machine')) return null;
    other.push(go(b).why);
    const own = runCommand(process.execPath, [path.join(b.wt, b.sys, 'train/update-migrate.mjs'), '--machine', '--from', V0, '--to', V0], { env: { ...b.env, RT_DEPLOYMENT: 'shop', RT_PRODUCT_ROOT: b.wt } });
    other.push(own.status, JSON.parse(own.stdout.trim().split('\n').at(-1) ?? '{}').why);
    return failing('a stand-in failure')(cmd, args, options);
  };
  kept(a, go(a, { intercept }), 'install');
  assert.match(String(other[0]), /^an activation runs: it holds /);
  assert.equal(other[1], 1);
  assert.match(String(other[2]), /^an activation runs \(it holds .*activation\.lock; held by .+ \(pid \d+\) since .+\): run the machine step again once it ends$/, '[1825-6de986] the refusal names the holder');
  assert.equal(b.head(), b.c0);
  const later = go(b);
  assert.deepEqual([later.code, b.head(), a.head()], [0, b.c1, a.c0], later.text);
});

const TICK = fileURLToPath(new URL('fixtures/tick-activation.mjs', import.meta.url));
/** @param {ReturnType<typeof deployed>} m @param {number} waitMs @returns {Promise<{ state: string, why: string | null, text: string }>} */
const ticked = (m, waitMs) =>
  new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [TICK, JSON.stringify({ env: m.env, home: m.home, deployment: m.name, sys: m.sys, waitMs })], { env: m.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('error', reject);
    p.on('close', () => {
      try {
        resolve(JSON.parse(out.trim().split('\n').at(-1) ?? ''));
      } catch {
        reject(new Error(out));
      }
    });
  });

// protects: the deployments of one machine ticking in the same second, all but the lock's first holder starved of their activation
test('#1101 three deployments tick at once: each waits for the machine lock and reaches its origin/main within two ticks', async () => {
  const a = deployed(PRODUCT);
  const all = [a, deployed(PRODUCT, { name: 'shop', home: a.home }), deployed(PRODUCT, { name: 'books', home: a.home })];
  const ticks = [];
  for (let n = 0; n < 2; n++) ticks.push(await Promise.all(all.map((m) => ticked(m, 120_000))));
  assert.deepEqual(all.map((m) => m.head()), all.map((m) => m.c1), JSON.stringify(ticks, null, 1));
  assert.deepEqual(ticks.flat().filter((t) => t.state === 'failed' || t.state === 'busy'), []);
  assert.equal(fs.readFileSync(activationLock(a.home), 'utf8'), '', "#1163: each holder's note goes with its hold");
});

const stamp = '2026-11-15T12:06:22Z';

// protects: an installer refused the machine's lock that cannot say who holds it
test("[1825-6de986] the installers' refusals name the activation lock's holder", () => {
  const m = deployed(PRODUCT);
  const hold = holdActivation({ home: m.home, caller: 'a stand-in step' });
  assert.ok(hold);
  const said = [];
  const error = console.error;
  try {
    console.error = (line) => said.push(String(line));
    assert.equal(machineMain(['--watchdog'], { home: m.home, env: m.env }), 1);
    console.error = error;
    const hook = spawnSync(process.execPath, [path.join(systemRoot(), 'lib/session-hook-install.mjs'), '--install'], { encoding: 'utf8', env: { ...m.env, HOME: m.home } });
    said.push(hook.stdout.trim());
  } finally {
    console.error = error;
    hold.release();
  }
  const held = `held by a stand-in step (pid ${process.pid}) since `;
  assert.match(said[0], /^machine: an activation runs \(it holds .*activation\.lock; held by .+\): run it again once it ends$/);
  assert.match(said[1], /^session hook not installed: an activation runs \(it holds .*activation\.lock; held by .+\); run it again once it ends$/);
  assert.ok(said[0].includes(held) && said[1].includes('held by a stand-in step (pid '), said.join('\n'));
});

// protects: #1163 a tick refused the machine's lock that cannot say who holds it, or names one that let it go
test('#1163 the holder writes its note into activation.lock, a refused tick names it, and a note whose holder ended names nobody', () => {
  const m = deployed(PRODUCT);
  const hold = holdActivation({ home: m.home, caller: 'a stand-in step' });
  assert.ok(hold);
  let busy, note;
  try {
    note = activationHolder(m.home);
    assert.deepEqual({ ...note, since: Number.isFinite(Date.parse(String(note?.since))), deployment: null }, { caller: 'a stand-in step', deployment: null, pid: process.pid, since: true, gone: false });
    busy = activate({ caller: 'tick', inTick: true, env: m.env, home: m.home, deployment: null, waitMs: 600 });
  } finally {
    hold.release();
  }
  const who = `a stand-in step${note?.deployment ? ` of ${note.deployment}` : ''} (pid ${process.pid})`;
  assert.ok(String(busy.why).startsWith(`an activation runs: it holds ${activationLock(m.home)}, still after 1 s of waiting; held by ${who} since ${note?.since}`), busy.why);
  assert.deepEqual([busy.state, fs.readFileSync(activationLock(m.home), 'utf8'), activationHolder(m.home)], ['busy', '', null], 'let go, the note is empty');
  const line = `2026-11-15T11:46:30Z | - | idle | idle: no ready train | worktrees: 0 removed; ${busy.lines.at(-1)} (exit 3)`;
  assert.equal(waitsOf(line), `activation.lock, held by ${who}`);
  const v = { rt: null, main: { version: V1, sha: 'abcdef12' }, dispatcher: { installed: true, version: V0, behind: 2 }, train: null };
  assert.equal(formatLine(v, false, { waits: waitsOf(line) }), `main ${V1} @abcdef12 · dispatcher ${V0} ✗ 2 behind, ⏳ ${V1} waits: activation.lock, held by ${who} · no train running`);
  assert.equal(formatLine({ ...v, main: { version: V0, sha: 'abcdef12' } }, false, { waits: waitsOf(line) }), `main ${V0} @abcdef12 · dispatcher ${V0} ✗ 2 behind · no train running`, 'a commit of the same release is no release that waits');
  process.env.DISPATCH_LOG = path.join(m.home, 'dispatcher.log');
  try {
    fs.writeFileSync(process.env.DISPATCH_LOG, `${line}\nnot a tick\n`);
    assert.match(formatLine(v, false), /✗ 2 behind, ⏳ 0\.9\.1 waits: activation\.lock, held by a stand-in step/, "the snapshot's line, which passes no why, reads this deployment's last tick");
  } finally {
    delete process.env.DISPATCH_LOG;
  }

  const ended = spawnSync(process.execPath, ['-e', '']).pid;
  const fd = tryHold(activationLock(m.home));
  try {
    fs.writeFileSync(activationLock(m.home), `${JSON.stringify({ caller: 'the activation (tick)', deployment: 'shop', pid: ended, since: NOW().toISOString() })}\n`);
    const stale = go(m);
    assert.match(String(stale.why), new RegExp(`; its note names the activation \\(tick\\) of shop \\(pid ${ended}\\), which has ended: its holder is unnamed$`));
    assert.equal(waitsOf(`${stamp} | - | - | - | ${stale.lines.at(-1)} (exit 3)`), 'activation.lock, its holder unnamed');
  } finally {
    fs.closeSync(Number(fd));
  }
  assert.equal(waitsOf(`${stamp} | - | idle | idle | activation: FAILED at the deployment check (❌ the journal: x); 0.9.0 (c0ffee00) stays installed (exit 1)`), 'its activation FAILED at the deployment check');
  assert.equal(waitsOf(`${stamp} | - | idle | idle | activation: nothing activated, train #12 runs (/s/dispatch-lock.json): a train keeps the versions it started on (exit 3)`), 'train #12 runs');
  assert.equal(waitsOf(`${stamp} | - | idle | idle | worktrees: 0 removed`), null);
});

// protects: #1163 the release's health check (minutes, longer while the usage endpoint answers 429) holding every other deployment's tick off the machine's lock
test("#1163 the plugin's refresh runs under the machine's lock; the health check after it is let go, under the tick's", () => {
  const m = deployed(PRODUCT);
  /** @type {boolean[]} */
  const refresh = [];
  const intercept = (cmd, args) => {
    if (!String(args[0]).endsWith('lib/plugin-refresh.mjs')) return null;
    refresh.push(probe(activationLock(m.home)));
    return { status: 0, stdout: "the plugin's refresh to v0.9.1: a stand-in\n", stderr: '' };
  };
  const r = go(m, { smoke: null, intercept });
  assert.deepEqual([r.code, r.state, r.health?.verdict], [0, 'activated', 'health_passed'], r.text);
  assert.deepEqual([refresh, r.locks], [[false], [{ machine: true, tick: false }]]);
});

// protects: a tick that waits for a holder that never lets go, or a person's check that waits at all
test('#1101 a tick waits for the machine lock a bounded time, then says it waited; a check never waits', () => {
  const m = deployed(PRODUCT);
  const fd = tryHold(activationLock(m.home));
  try {
    const started = performance.now();
    const r = go(m, { caller: 'check' });
    assert.ok(performance.now() - started < 5_000);
    assert.equal(r.state, 'busy');
    const t = activate({ caller: 'tick', inTick: true, env: m.env, home: m.home, deployment: null, waitMs: 1_200 });
    assert.deepEqual([t.code, t.state, m.head()], [3, 'busy', m.c0]);
    assert.match(String(t.why), /^an activation runs: it holds .*activation\.lock, still after 1 s of waiting; its holder left no note \(/);
    fs.writeFileSync(trainLock(m.state), JSON.stringify({ train: 12 }));
    const train = activate({ caller: 'tick', inTick: true, env: m.env, home: m.home, deployment: null, waitMs: 60_000 });
    assert.ok(performance.now() - started < 30_000, 'a deployment whose train runs neither waits for the machine lock nor takes it');
    assert.match(String(train.why), /^train #12 runs /);
  } finally {
    fs.closeSync(Number(fd));
  }
});

// protects: a bridge whose controller-aware hook arrives with no record, or a baseline taken from an origin/main nothing validated
test('#935 a machine step outside any activation records the release it installed before it lays the hook, never origin/main, never over a good record', () => {
  const m = deployed(PRODUCT, { at: PRODUCT.c1, installed: PRODUCT.c0 });
  git(m.wt, 'fetch', '-q', 'origin');
  const source = path.join(m.wt, m.sys);
  /** @type {(object | null)[]} */
  const atHook = [];
  const run = (cmd, args, options = {}) => {
    if (!String(args[0] ?? '').endsWith('.mjs')) return runCommand(cmd, args, options);
    if (String(args[0]).endsWith('session-hook-install.mjs')) atHook.push(readActivation(m.home, null));
    return { status: 0, stdout: `${path.basename(String(args[0]))}: a stand-in\n`, stderr: '' };
  };
  const machine = (adopt) => installMachine({ source, home: m.home, deployment: null, env: m.env, run, adopt });
  machine(false);
  assert.deepEqual(atHook, [null], 'without adopt, as an activation runs it, no record');
  const baseline = { version: V0, sha: m.c0, caller: 'machine' };
  const r = machine(true);
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.deepEqual({ ...atHook[1], at: undefined }, { ...baseline, at: undefined }, 'written before the hook, from the worktree, not origin/main');
  assert.ok(r.did.includes(`the activation record: ${V0} (${m.c0.slice(0, 8)}), the release this machine step installed, in ${activationFile(m.home, null)}`), r.did.join('\n'));
  const before = read(activationFile(m.home, null));
  assert.match(adoptInstalled({ source, home: m.home, deployment: null, run: runCommand }), /^the activation record keeps /);
  assert.equal(read(activationFile(m.home, null)), before);

  const failed = { version: V1, sha: m.c1, step: 'smoke', why: 'a stand-in', at: NOW().toISOString() };
  fs.writeFileSync(activationFile(m.home, null), `${JSON.stringify({ failed })}\n`);
  adoptInstalled({ source, home: m.home, deployment: null, run: runCommand, now: NOW });
  assert.deepEqual(readActivation(m.home, null), { ...baseline, at: NOW().toISOString(), failed });
});
