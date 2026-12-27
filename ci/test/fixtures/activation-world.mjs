// The machine an activation runs on, made up: a product and the system's own repository at two releases, a deployment of either
// with its dispatcher's worktree and HOME, and one activation of it with the deployment check, smoke and health check stood in.
import { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { activationLock, stateDir, tickLock } from '../../../lib/files.mjs';
import { probe } from '../../../lib/lock.mjs';
import { PENDING_NAMES } from '../../../lib/settings.mjs';
import { ledgerFile, readLedger, writeLedger } from '../../../lib/update-migrations.mjs';
import { activate, readActivation } from '../../../train/activate.mjs';
import { runCommand } from '../../../train/update-trial.mjs';
import { copySystem } from './product.mjs';

export const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'activation-world-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@t' });
export const BIN = path.join(dir, 'bin');
const SYSTEMCTL_LOG = path.join(dir, 'systemctl.log');
fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'systemctl'), `#!/bin/sh\necho "$@" >> '${SYSTEMCTL_LOG}'\n`, { mode: 0o755 });
for (const tool of ['crontab', 'loginctl', 'launchctl']) fs.writeFileSync(path.join(BIN, tool), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`;

const BLANK = fileURLToPath(new URL('blank-product', import.meta.url));
export const [V0, V1] = ['0.9.0', '0.9.1'];
export const [OLD, NEW] = ['RT_CODEX_PLAN_USD', 'RT_CODEX_PLAN_DOLLARS'];
const GONE = 'POSTHOG_HOST';
export const ENV_TEXT = `# this machine runs this deployment\n${OLD}=100\n${GONE}=https://eu.posthog.com\n`;
export const MIGRATED = `# this machine runs this deployment\n${NEW}=100\n`;
const SMOKE_OK = { status: 0, stdout: 'system smoke: ok, 7 checks\n', stderr: '' };
const HEALTH_OK = { status: 0, stdout: `health: passed after v0.9.1\n${JSON.stringify({ verdict: 'health_passed', line: 'health: passed after v0.9.1', paused: null })}\n`, stderr: '' };
export const NOW = () => new Date('2026-11-11T10:00:00Z');

export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
export const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
export const edit = (file, change) => fs.writeFileSync(file, change(fs.readFileSync(file, 'utf8')));
export const commit = (repo, message) => {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', message);
};
export const SYSTEM = copySystem(path.join(dir, 'system'), { tests: false });

/** V0, V1 with a migration, then V1 with only the product's file changed; `sys` is rational-trains or '' (the factory's root). */
export function layout(name, sys) {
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

let cases = 0;
export function deployed(l, { at = l.c1, installed = l.c0, name = null, home = null, envText = ENV_TEXT, migrated = V0, applied = {} } = {}) {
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
export function go(m, { caller = 'check', inTick = false, red, smoke = SMOKE_OK, during, intercept, keepNames, tag } = {}) {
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
export function kept(m, r, step, envText = ENV_TEXT) {
  assert.equal(r.code, 1, r.text);
  assert.equal(r.step, step, r.text);
  assert.equal(m.head(), m.installed, 'the installed worktree never moves on a failure');
  assert.deepEqual(readActivation(m.home, m.name), { version: V0, sha: m.installed, at: NOW().toISOString(), caller: 'check', failed: { version: V1, sha: m.c1, step, why: r.why, at: NOW().toISOString() } });
  assert.deepEqual([read(m.envFile), readLedger(ledgerFile(m.home, m.name)).migrated, fs.existsSync(path.join(m.state, PENDING_NAMES))], [envText, V0, false]);
  assert.equal(fs.existsSync(path.join(m.state, 'candidate')), false, 'the candidate goes either way');
  assert.equal(git(m.primary, 'worktree', 'list').split('\n').length, 2, 'the primary and the dispatcher worktree only');
}

export const failing = (why) => (cmd, args, options) => {
  if (!args.includes('--machine')) return null;
  const real = runCommand(cmd, args, options);
  return { status: 1, stdout: `${real.stdout}${JSON.stringify({ ok: false, why })}\n`, stderr: '' };
};
