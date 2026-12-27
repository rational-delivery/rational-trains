import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { stateRoot } from '../../lib/files.mjs';
import { copyDir } from '../../lib/session-hook-install.mjs';
import { ledgerFile, readLedger, writeLedger } from '../../lib/update-migrations.mjs';
import { activate, activationFile, readActivation } from '../../train/activate.mjs';
import { SCHEDULE } from '../../lib/schedule.mjs';
import { TAG } from '../../train/watch/schedule-line.mjs';
import { runCommand } from '../../train/update-trial.mjs';
import { copySystem } from './fixtures/product.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'activate-ticks-home-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@t' });
const BIN = path.join(dir, 'bin');
fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'systemctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`;

const BLANK = fileURLToPath(new URL('fixtures/blank-product', import.meta.url));
const [V0, V1] = ['0.9.0', '0.9.1'];
const ENV_TEXT = '# this machine runs this deployment\nRT_PRIMARY_FOLLOWS_MAIN=yes\n';
const OWNERS = '{"model":"the owner\'s own"}\n';
const PASSED = { status: 0, stdout: `health: passed\n${JSON.stringify({ verdict: 'health_passed', line: 'health: passed', paused: null })}\n`, stderr: '' };
const NOW = () => new Date('2026-11-21T10:00:00Z');

const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const read = (/** @type {string} */ file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
/** Each entry under `at`, by its bytes or its link. @param {string} at */
const tree = (at) =>
  fs.readdirSync(at, { recursive: true, withFileTypes: true }).map((e) => {
    const f = path.join(e.parentPath, e.name);
    return `${path.relative(at, f)} ${e.isSymbolicLink() ? fs.readlinkSync(f) : e.isFile() ? crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') : 'a folder'}`;
  }).sort();

const REPO = path.join(dir, 'product');
fs.cpSync(BLANK, REPO, { recursive: true });
fs.cpSync(copySystem(path.join(dir, 'system'), { tests: false }), path.join(REPO, 'rational-trains'), { recursive: true });
git(dir, 'init', '-q', '-b', 'main', REPO);
fs.writeFileSync(path.join(REPO, 'rational-trains', 'VERSION'), `${V0}\n`);
git(REPO, 'add', '-A');
git(REPO, 'commit', '-qm', V0);
fs.appendFileSync(path.join(REPO, 'rational-trains', 'train', 'watchdog.sh'), `# ${V1}\n`);
fs.writeFileSync(path.join(REPO, 'rational-trains', 'VERSION'), `${V1}\n`);
git(REPO, 'add', '-A');
git(REPO, 'commit', '-qm', V1);
const [C0, C1] = ['HEAD~1', 'HEAD'].map((r) => git(REPO, 'rev-parse', r));

let cases = 0;
/**
 * A deployment whose ticks run on `ticks` and whose update runs in a profile: `installed` in its worktree, origin/main at
 * `at`, the installed release's session hook laid in the profile, and the owner's own Claude files on the ticks' HOME.
 */
function deployed({ at = C1, installed = C0, migrated = V0 } = {}) {
  const base = path.join(dir, `case-${++cases}`);
  const [origin, primary, wt, ticks, profile] = ['origin.git', 'primary', 'rt-dispatcher', 'ticks', 'profile'].map((n) => path.join(base, n));
  git(dir, 'clone', '-q', '--bare', REPO, origin);
  git(origin, 'update-ref', 'refs/heads/main', at);
  git(dir, 'clone', '-q', origin, primary);
  fs.writeFileSync(path.join(primary, 'rational-trains.env'), ENV_TEXT);
  fs.appendFileSync(path.join(primary, '.git', 'info', 'exclude'), 'rational-trains.env\n');
  git(primary, 'worktree', 'add', '-q', '--detach', wt, installed);
  fs.mkdirSync(path.join(ticks, '.config', 'rt-train'), { recursive: true });
  fs.writeFileSync(path.join(ticks, '.config', 'rt-train', 'dispatch.env'), "# the machine's own\n");
  writeLedger(ledgerFile(ticks, null), (x) => Object.assign(x, { migrated }));
  fs.mkdirSync(path.join(ticks, '.claude', 'skills'), { recursive: true });
  fs.writeFileSync(path.join(ticks, '.claude', 'settings.json'), OWNERS);
  fs.mkdirSync(path.join(profile, '.claude'), { recursive: true });
  const crontab = path.join(base, 'crontab');
  fs.writeFileSync(crontab, `#!/bin/sh\necho "${SCHEDULE} '${path.join(wt, 'rational-trains', 'train', 'dispatch.sh')}' --tick  ${TAG}"\n`, { mode: 0o755 });
  const env = { ...process.env, HOME: profile, RT_TICKS_HOME: ticks, DISPATCH_CHECKOUT: primary, DISPATCH_WORKTREE: wt, DISPATCH_CRONTAB: crontab };
  for (const k of ['DISPATCH_STATE_DIR', 'RT_DEPLOYMENT']) delete env[k];
  const laid = runCommand(process.execPath, [path.join(wt, 'rational-trains', 'lib', 'session-hook-install.mjs'), '--install', '--held'], { env: { ...env, RT_PRODUCT_ROOT: wt } });
  assert.match(laid.stdout, /^session hook: on, /m, `${laid.stdout}${laid.stderr}`);
  return { primary, wt, ticks, profile, env, owners: tree(path.join(ticks, '.claude')), head: () => git(wt, 'rev-parse', 'HEAD') };
}

/** The activation an update runs, its checks, smoke, health and refresh stood in; each child's HOME and RT_TICKS_HOME kept. @param {ReturnType<typeof deployed>} m @param {(cmd: string, args: string[], o: any) => any} [intercept] */
function go(m, intercept) {
  /** @type {{ tool: string, args: string[], home: string, ticks: string | undefined }[]} */
  const ran = [];
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ o = {}) => {
    const tool = String(args[0] ?? '');
    if (tool.endsWith('.mjs')) ran.push({ tool: tool.split(path.sep).slice(-2).join('/'), args: args.slice(1), home: o.env?.HOME, ticks: o.env?.RT_TICKS_HOME });
    if (tool.endsWith('train/deployment.mjs')) return { status: 0, stdout: '  ✅ the settings load\n', stderr: '' };
    if (tool.endsWith('ci/system-smoke.mjs')) return { status: 0, stdout: 'system smoke: ok, 7 checks\n', stderr: '' };
    if (tool.endsWith('train/update-health.mjs')) return PASSED;
    if (tool.endsWith('lib/plugin-refresh.mjs')) return { status: 0, stdout: "the plugin's refresh: a stand-in\n", stderr: '' };
    return intercept?.(cmd, args, o) ?? runCommand(cmd, args, o);
  };
  const r = activate({ caller: 'update', run, env: m.env, home: m.ticks, deployment: null, now: NOW });
  /** @param {string} tool */
  const homes = (tool) => ran.filter((x) => x.tool === tool).map((x) => [x.home, x.ticks]);
  return { ...r, text: r.lines.join('\n'), homes };
}

/** The machine's items on the ticks' HOME alone, Claude's in the profile alone, the owner's files as they were; the hook keeps a newer copy. @param {ReturnType<typeof deployed>} m @param {string} version @param {string} hook */
function apart(m, version, hook = version) {
  assert.equal(readActivation(m.ticks, null)?.version, version);
  assert.deepEqual(fs.readdirSync(stateRoot(m.profile)), ['session-hook'], "nothing of the machine's in the profile, the session hook's copy alone");
  assert.ok(fs.existsSync(activationFile(m.ticks, null)) && fs.existsSync(ledgerFile(m.ticks, null)));
  assert.equal(read(path.join(m.ticks, '.local', 'lib', 'rt-train', 'watchdog.sh')), read(path.join(m.wt, 'rational-trains', 'train', 'watchdog.sh')), "the watchdog's copies on the ticks' HOME");
  assert.equal(fs.existsSync(path.join(m.profile, '.local', 'lib', 'rt-train')), false);
  assert.equal(read(path.join(copyDir(m.profile), 'VERSION'))?.trim(), hook, "the session hook's copy in the profile");
  assert.equal(fs.existsSync(copyDir(m.ticks)), false);
  assert.match(String(read(path.join(m.profile, '.claude', 'settings.json'))), /session-hook\.mjs/, "the hook's entry in the profile's account");
  assert.deepEqual(tree(path.join(m.ticks, '.claude')), m.owners, "the owner's Claude files byte-identical");
}

// protects: #1484 an update's activation run with RT_TICKS_HOME writing its record, ledger or watchdog into the profile, or Claude's hook and refresh onto the ticks' HOME
test("#1484 an update's activation keeps the machine on the ticks' HOME and Claude's installers in the profile", () => {
  const m = deployed();
  const r = go(m);
  assert.deepEqual([r.code, r.state, m.head()], [0, 'activated', C1], r.text);
  assert.equal(readLedger(ledgerFile(m.ticks, null)).migrated, V1);
  apart(m, V1);
  assert.deepEqual(r.homes('train/update-migrate.mjs').at(-1), [m.profile, m.ticks], "the machine step: Claude's HOME, the ticks' apart");
  assert.deepEqual(r.homes('lib/plugin-refresh.mjs'), [[m.profile, m.ticks]], "the plugin's refresh, its locks and log, in the profile");
  assert.deepEqual(r.homes('train/update-health.mjs'), [[m.ticks, m.ticks]], "the health check where the ticks read health.json");
});

// protects: #1484 a rollback's activation run with RT_TICKS_HOME restoring or recording on the profile, or moving the profile's plugin from the ticks' HOME
test("#1484 a rollback's activation keeps the machine on the ticks' HOME and Claude's installers in the profile", () => {
  const m = deployed({ at: C0, installed: C1, migrated: V1 });
  const r = go(m);
  assert.deepEqual([r.code, r.state, m.head()], [0, 'activated', C0], r.text);
  assert.equal(readLedger(ledgerFile(m.ticks, null)).migrated, V0);
  apart(m, V0, V1);
  assert.deepEqual(r.homes('train/update-migrate.mjs').at(-1), [m.profile, m.ticks], "the target's machine step: Claude's HOME, the ticks' apart");
  const refresh = r.homes('lib/plugin-refresh.mjs');
  assert.deepEqual(refresh, [[m.profile, m.ticks]], "the rollback's refresh in the profile");
});

// protects: #1484 a failed activation run with RT_TICKS_HOME putting the profile's hook back on the ticks' HOME, or laying Claude's installers again there
test("#1484 a failed activation puts the profile's hook back and lays the installed release's installers again on their own HOMEs", () => {
  const m = deployed();
  const hook = [path.join(m.profile, '.claude', 'settings.json'), path.join(copyDir(m.profile), 'VERSION')];
  const before = hook.map(read);
  const failing = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ o) => {
    if (!args.includes('--machine')) return null;
    const real = runCommand(cmd, args, o);
    return { status: 1, stdout: `${real.stdout}${JSON.stringify({ ok: false, why: 'a stand-in failure after the install' })}\n`, stderr: '' };
  };
  const r = go(m, failing);
  assert.deepEqual([r.code, r.step, m.head()], [1, 'install', C0], r.text);
  assert.equal(readActivation(m.ticks, null)?.failed?.step, 'install');
  assert.deepEqual(hook.map(read), before, "the profile's hook copy and settings put back");
  apart(m, V0);
  assert.deepEqual(['train/machine.mjs', 'lib/skills.mjs', 'lib/session-hook-install.mjs'].map((t) => r.homes(t).at(-1)), [[m.ticks, m.ticks], [m.profile, m.ticks], [m.profile, m.ticks]], 'the watchdog on the ticks\' HOME, the pointers and the hook in the profile');
});
