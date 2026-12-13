#!/usr/bin/env node
// @ts-check
// node <state root>/session-hook/lib/session-hook.mjs --session-start: Claude Code's SessionStart hook (#428). It moves the
// primary checkout of the session's own repository to origin/main when that is safe and its deployment activated that very
// commit, where it carries the controller (#935), prints Claude Code's JSON or nothing, and exits 0 whatever happens. Its
// imports stay settings.mjs and system-root.mjs: session-hook-install.mjs copies the three.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ConfigError, DEPLOYMENTS_DIR, isMainModule, loadSettings, NONE, PRODUCT_FILE } from './settings.mjs';
import { SYSTEM_FOLDER, systemRoot } from './system-root.mjs';

const LIMIT_MS = 60_000;
const GIT_MS = 10_000;
const FETCH_MS = 20_000;
const MERGE_MS = 30_000;
const BUSY_MS = 10_000;
/** #1829: the pin's two reads past the hook's 60 s stay under its installed 90 s timeout, after a merge's HEAD re-read. */
const PIN_MS = 5_000;
const AFTER_MS = 15 * 60_000;
export const RULES = Object.freeze(['CLAUDE.md', 'AGENTS.md']);
const RULE_CAP = 40_000;
export const AFTER_LOG = 'primary-after-move.log';
export const REFRESH_LOG = 'plugin-refresh.log';
export const RECORD = 'activation.json';
const SHA = /^[0-9a-f]{40}$/;

/**
 * @typedef {{ status: number | null, stdout: string, stderr: string, error?: string | null }} Ran
 * @typedef {(file: string, args: string[], o: { timeout: number, signal?: NodeJS.Signals }) => Ran} Run
 * @typedef {{ command: string, cwd: string, log: string, env: NodeJS.ProcessEnv }} AfterMove
 * @typedef {{ tool: string, cwd: string, account: string, log: string, env: NodeJS.ProcessEnv }} Refresh
 * @typedef {{ systemMessage: string, hookSpecificOutput?: { hookEventName: 'SessionStart', additionalContext: string } }} Said
 */

/** A hook's own GIT_DIR would point every git call at another repository; a prompt for a password would hang. @param {NodeJS.ProcessEnv} env */
const quiet = (env) => Object.fromEntries(Object.entries({ ...env, GIT_TERMINAL_PROMPT: '0' }).filter(([k]) => !['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE'].includes(k)));

/** @param {NodeJS.ProcessEnv} env @returns {Run} */
export const gitRunner = (env) => (file, args, { timeout, signal = 'SIGKILL' }) => {
  const r = spawnSync(file, args, { encoding: 'utf8', timeout, killSignal: signal, env: quiet(env), stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: r.error ? null : r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error ? r.error.message : null };
};

/** @param {Ran} r */
const firstOf = (r) => String(r.error || r.stderr || r.stdout || `exit ${r.status}`).trim().split('\n')[0].slice(0, 160);

/** The repository's primary checkout, from it or any of its linked worktrees; null outside a repository, or a bare one. @param {string} dir @param {Run} run */
export function primaryOf(dir, run) {
  const r = run('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { timeout: GIT_MS });
  const common = r.status === 0 ? r.stdout.trim() : '';
  return common && path.basename(common) === '.git' ? path.dirname(common) : null;
}

/** A deployment's repository carries the product's file; the system's own carries the system at its root. @param {string} primary */
const isDeploymentRepo = (primary) => fs.existsSync(path.join(primary, PRODUCT_FILE)) || ['settings.defaults.conf', 'train/dispatch.sh'].every((f) => fs.existsSync(path.join(primary, f)));

/** As every tool reads the repository's: its env file, then its deployment's file in ~/.config/rt-train/, as the wizard reads them. Throws ConfigError. @param {string} primary @param {NodeJS.ProcessEnv} env */
const repoSettings = (primary, env) => loadSettings({ env, root: primary, repoRoot: primary });

/** @param {string} primary @param {NodeJS.ProcessEnv} env */
export const followsMain = (primary, env) => repoSettings(primary, env).get('primaryFollowsMain') === 'yes';

/** @param {string} dir */
const real = (dir) => {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
};

/** origin/main's rules where they differ from the folder's, under the line that says they win; null when none differs. @param {(args: string[]) => Ran} git @param {string} primary @param {string} why */
function rulesContext(git, primary, why) {
  const parts = RULES.flatMap((file) => {
    const main = git(['show', `origin/main:${file}`]);
    if (main.status !== 0) return [];
    let here = null;
    try {
      here = fs.readFileSync(path.join(primary, file), 'utf8');
    } catch {
      here = null;
    }
    return here === main.stdout ? [] : [{ file, text: main.stdout }];
  });
  return rulesText(primary, why, parts);
}

/** The hook's context as it hands it, each file cut at RULE_CAP; null with no file (#2159 measures it). @param {string} primary @param {string} why @param {{ file: string, text: string }[]} parts */
export function rulesText(primary, why, parts) {
  if (!parts.length) return null;
  const cut = parts.map(({ file, text }) => `## ${file}, as origin/main has it\n\n${text.length > RULE_CAP ? `${text.slice(0, RULE_CAP)}\n\n[… cut at ${RULE_CAP} characters: git -C ${primary} show origin/main:${file} has the rest]` : text}`);
  return [`This session started in the primary checkout ${primary}, which was not moved to origin/main (${why}). The files below are origin/main's; they win over the copies of the same name loaded from this folder.`, ...cut].join('\n\n');
}

/**
 * The system's version at a commit, the product's copy first, as the controller reads it (#933); the command that runs the
 * controller there; and whether the commit carries it, as dispatch-cron.mjs's controlled() reads HEAD. A git that does not
 * answer is read as a controller there, so the record still gates the move. @param {(args: string[]) => Ran} git @param {string} sha
 */
function releaseAt(git, sha) {
  const has = (/** @type {string} */ file) => {
    const { status } = git(['cat-file', '-e', `${sha}:${file}`]);
    return status === null ? null : status === 0;
  };
  for (const dir of [`${SYSTEM_FOLDER}/`, '']) {
    const system = has(`${dir}lib/system-root.mjs`);
    if (system === false) continue;
    const v = git(['show', `${sha}:${dir}VERSION`]).stdout.trim();
    return { version: /^\d+\.\d+\.\d+$/.test(v) ? v : null, recover: dir ? `node ${dir}train/update.mjs --machine` : 'node train/activate.mjs --check', controlled: system === null || has(`${dir}train/activate.mjs`) !== false };
  }
  return { version: null, recover: `node ${SYSTEM_FOLDER}/train/update.mjs --machine`, controlled: false };
}

/**
 * Why the primary may not move to `sha`, or null when the deployment's activation record names it as its last good release.
 * @param {string} file @param {string} sha @param {() => { version: string | null, recover: string }} at
 */
function unactivated(file, sha, at) {
  /** @type {any} */
  let record;
  try {
    // #935: one read of a file the controller renames into place; a later activation or rollback only adds to what it said.
    record = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code;
    const what = code === 'ENOENT' ? 'is not there' : code ? `cannot be read (${code})` : 'is not JSON';
    return `no release is recorded as activated on this machine (${file} ${what}): ${at().recover} records it`;
  }
  const good = typeof record?.sha === 'string' && SHA.test(record.sha) ? record.sha : null;
  if (good === sha) return null;
  const { version, recover } = at();
  const brings = `origin/main brings Rational Trains ${version ?? 'of no known version'} at ${sha.slice(0, 8)}`;
  const failed = record?.failed;
  if (typeof failed?.sha === 'string' && failed.sha === sha) return `${brings}, whose activation failed at its step ${failed.step} (${String(failed.why ?? '').split('\n')[0].slice(0, 160)}): ${recover}`;
  if (!good) return `${file} names no activated release: ${recover} records it`;
  return `${brings}, not activated on this machine yet: the dispatcher's next tick activates it`;
}

/** Detached, through this file's --after-move, so the session never waits for it. @param {AfterMove} o */
function startAfterMove({ command, cwd, log, env }) {
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--after-move', cwd, log, command], { detached: true, stdio: 'ignore', env });
  child.on('error', () => fs.appendFileSync(log, `${new Date().toISOString()} ${command} did not start\n`));
  child.unref();
}

/** Detached, so the session never waits for the plugin's refresh (#950). @param {Refresh} o */
export function startRefresh({ tool, cwd, account, log, env }) {
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const child = spawn(process.execPath, [tool, '--refresh', '--config-dir', account, '--log', log], { cwd, detached: true, stdio: 'ignore', env });
  child.on('error', () => fs.appendFileSync(log, `${new Date().toISOString()} ${tool} did not start\n`));
  child.unref();
}

/**
 * The plugin's pin in a commit's .claude/settings.json, as the moved checkout's copy names its marketplace; null: none.
 * Throws when the read did not finish. @param {(args: string[]) => Ran} git @param {string} rev @param {string | null} marketplace
 */
function pinAt(git, rev, marketplace) {
  if (!marketplace) return null;
  const shown = git(['show', `${rev}:.claude/settings.json`]);
  if (shown.status === null) throw new Error(firstOf(shown));
  try {
    const ref = JSON.parse(shown.stdout)?.extraKnownMarketplaces?.[marketplace]?.source?.ref;
    return typeof ref === 'string' && /^v\d+\.\d+\.\d+$/.test(ref) ? ref : null;
  } catch {
    return null;
  }
}

/** @param {string} primary */
function marketplaceOf(primary) {
  try {
    const name = JSON.parse(fs.readFileSync(path.join(primary, SYSTEM_FOLDER, '.claude-plugin', 'marketplace.json'), 'utf8'))?.name;
    return typeof name === 'string' && name ? name : null;
  } catch {
    return null;
  }
}

/**
 * After a move, the moved copy's refresh for this session's account, when the checkout pins the plugin; the restart is said
 * when the move changed the pin. @param {{ git: (args: string[]) => Ran, primary: string, before: string, env: NodeJS.ProcessEnv, state: string, refresh: (o: Refresh) => void }} o
 */
function followPin({ git, primary, before, env, state, refresh }) {
  const tool = path.join(primary, SYSTEM_FOLDER, 'lib', 'plugin-refresh.mjs');
  const marketplace = marketplaceOf(primary);
  let pin;
  try {
    pin = fs.existsSync(tool) ? pinAt(git, 'HEAD', marketplace) : null;
  } catch (error) {
    return `; the plugin's pin was not read, so no refresh started (${/** @type {Error} */ (error).message})`;
  }
  if (!pin) return '';
  const log = path.join(state, REFRESH_LOG);
  const account = env.CLAUDE_CONFIG_DIR?.trim() || path.join(env.HOME || os.homedir(), '.claude');
  try {
    refresh({ tool, cwd: primary, account, log, env });
  } catch (error) {
    return `; the plugin's refresh did not start (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)})`;
  }
  let was = null;
  try {
    was = pinAt(git, before, marketplace);
  } catch {
    // Unread, the pin may have moved: the restart is said.
  }
  return was === pin ? `; the plugin's refresh to its pin ${pin} runs in the background, its log ${log}` : `; the plugin follows its pin ${pin} in the background, its log ${log}: restart the session to load ${pin}`;
}

/** The command's words, no shell, its output and its end in the log. @param {{ command: string, cwd: string, log: string }} o */
export function afterMove({ command, cwd, log }) {
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const fd = fs.openSync(log, 'a');
  try {
    fs.writeSync(fd, `${new Date().toISOString()} ${command} in ${cwd}\n`);
    const [file, ...args] = command.split(' ');
    const r = spawnSync(file, args, { cwd, stdio: ['ignore', fd, fd], timeout: AFTER_MS, killSignal: 'SIGKILL' });
    fs.writeSync(fd, `${new Date().toISOString()} ${r.error ? `did not finish: ${r.error.message}` : `exit ${r.status}`}\n`);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * The hook's work: null says nothing. Every refusal skips, never forces: no stash, no reset, no checkout.
 * @param {{ env: NodeJS.ProcessEnv, cwd: string, state?: string, run?: Run, busy?: (command: string, cwd: string, timeout: number) => Ran, start?: (o: AfterMove) => void, refresh?: (o: Refresh) => void, now?: () => number }} o
 * @returns {Said | null}
 */
export function sessionStart({ env, cwd, state = path.dirname(systemRoot()), run = gitRunner(env), busy = busyRunner(env), start = startAfterMove, refresh = startRefresh, now = Date.now }) {
  const deadline = now() + LIMIT_MS;
  const left = (/** @type {number} */ ms) => Math.max(1, Math.min(ms, deadline - now()));
  const dir = env.CLAUDE_PROJECT_DIR || cwd;
  const primary = primaryOf(dir, run);
  if (!primary || !isDeploymentRepo(primary)) return null;
  const git = (/** @type {string[]} */ args, ms = GIT_MS, /** @type {NodeJS.Signals | undefined} */ signal = undefined) => run('git', ['-C', primary, ...args], { timeout: left(ms), signal });
  const top = run('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { timeout: left(GIT_MS) });
  const inPrimary = top.status === 0 && real(top.stdout.trim()) === real(primary);
  /** @param {string} text @param {string | null} [context] @returns {Said} */
  const said = (text, context = null) => ({ systemMessage: `Rational Trains: the primary checkout ${primary} ${text}`, ...(context ? { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context } } : {}) });
  let busyCommand, versionFile, deployment;
  try {
    const settings = repoSettings(primary, env);
    if (settings.get('primaryFollowsMain') !== 'yes') return null;
    [busyCommand, versionFile, deployment] = ['primaryBusyCommand', 'versionFile', 'deployment'].map((k) => settings.get(k));
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return said(`was not moved: its settings cannot be read (${error.message.split('\n')[0].slice(0, 200)})`);
  }
  const skip = (/** @type {string} */ why) => {
    const context = inPrimary ? rulesContext(git, primary, why) : null;
    return said(`was not moved to origin/main: ${why}${context ? ". origin/main's CLAUDE.md and AGENTS.md are in this session's context, and they win" : ''}`, context);
  };

  const fetched = git(['fetch', '-q', 'origin', 'main'], FETCH_MS);
  if (fetched.status !== 0) return skip(`the fetch failed (${firstOf(fetched)})`);
  const branch = git(['symbolic-ref', '-q', '--short', 'HEAD']).stdout.trim();
  if (branch !== 'main') return skip(branch ? `it is on ${branch}, not main` : 'its HEAD is detached, not on main');
  const resolved = git(['rev-parse', '--verify', '-q', 'origin/main^{commit}']);
  const target = resolved.stdout.trim();
  if (!SHA.test(target)) return skip(`origin/main cannot be resolved (${firstOf(resolved)})`);
  const count = git(['rev-list', '--count', `HEAD..${target}`]);
  if (count.status !== 0) return skip(`its commits against origin/main cannot be counted (${firstOf(count)})`);
  const behind = Number(count.stdout.trim());
  if (behind === 0) return null;
  const folder = path.join(state, ...(deployment ? [DEPLOYMENTS_DIR, deployment] : []));
  /** @type {ReturnType<typeof releaseAt> | undefined} */
  let release;
  const at = () => (release ??= releaseAt(git, target));
  // #961 L4: the machine's one copy is the newest deployment's; a target with no controller moves as before 0.7.24.
  const held = unactivated(path.join(folder, RECORD), target, at);
  if (held && at().controlled) return skip(held);
  const status = git(['status', '--porcelain', '--untracked-files=no']);
  if (status.status !== 0) return skip(`git status failed (${firstOf(status)})`);
  if (status.stdout.trim()) return skip('a tracked file there is changed or staged');
  if (busyCommand && busyCommand !== NONE) {
    const b = busy(busyCommand, primary, left(BUSY_MS));
    if (b.status === 0) return skip(`it is in use (${busyCommand} exited 0)`);
    if (b.status === null) return skip(`whether it is in use is not known (${busyCommand} did not finish: ${firstOf(b)})`);
  }
  const before = git(['rev-parse', 'HEAD']).stdout.trim();
  const spare = deadline - now();
  if (spare < MERGE_MS) return skip(`${Math.floor(spare / 1000)}s of the hook's ${LIMIT_MS / 1000}s were left, and its merge needs ${MERGE_MS / 1000}s`);
  // #539: SIGTERM, never SIGKILL, so a stopped merge removes its index.lock; HEAD read again, with no deadline of the hook's, is a move only at the merge's target.
  const merged = git(['merge', '--ff-only', '-q', target], MERGE_MS, 'SIGTERM');
  const head = merged.status === 0 ? null : run('git', ['-C', primary, 'rev-parse', 'HEAD'], { timeout: GIT_MS });
  if (head && (head.status !== 0 || head.stdout.trim() !== target)) return skip(`git merge --ff-only refused (${firstOf(merged)})`);
  const ended = head ? ` (git merge ended with: ${firstOf(merged)})` : '';
  const versionAt = (/** @type {string} */ rev) => {
    const v = versionFile && versionFile !== NONE ? git(['show', `${rev}:${versionFile}`]) : null;
    return v?.status === 0 && v.stdout.trim() ? v.stdout.trim().split('\n')[0] : rev.slice(0, 7);
  };
  let after = '';
  /** @type {string | null} */
  let afterCommand = NONE;
  try {
    afterCommand = repoSettings(primary, env).get('primaryAfterMoveCommand');
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    after = `; no after-move command started: the moved checkout's settings cannot be read (${error.message.split('\n')[0].slice(0, 160)})`;
  }
  if (afterCommand && afterCommand !== NONE) {
    const log = path.join(folder, AFTER_LOG);
    try {
      start({ command: afterCommand, cwd: primary, log, env });
      after = `; ${afterCommand} runs in the background, its log ${log}`;
    } catch (error) {
      after = `; ${afterCommand} did not start (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)})`;
    }
  }
  // #1829: the pin's reads keep their own budget, as the HEAD read after a merge does: a slow merge may have spent the hook's.
  const pinGit = (/** @type {string[]} */ args) => run('git', ['-C', primary, ...args], { timeout: PIN_MS });
  const plugin = followPin({ git: pinGit, primary, before, env, state: folder, refresh });
  return said(`moved to origin/main: ${behind} commit(s), ${versionAt(before)} → ${versionAt('HEAD')}${ended}${after}${plugin}`);
}

/** @param {NodeJS.ProcessEnv} env @returns {(command: string, cwd: string, timeout: number) => Ran} */
const busyRunner = (env) => (command, cwd, timeout) => {
  const [file, ...args] = command.split(' ');
  const r = spawnSync(file, args, { cwd, timeout, killSignal: 'SIGKILL', env, stdio: 'ignore' });
  return { status: r.error || r.signal ? null : r.status, stdout: '', stderr: '', error: r.error ? r.error.message : r.signal ? `stopped by ${r.signal}` : null };
};

if (isMainModule(import.meta.url)) {
  const [mode, ...rest] = process.argv.slice(2);
  try {
    if (mode === '--session-start') {
      const out = sessionStart({ env: process.env, cwd: process.cwd() });
      if (out) process.stdout.write(`${JSON.stringify(out)}\n`);
    } else if (mode === '--after-move' && rest.length === 3) afterMove({ cwd: rest[0], log: rest[1], command: rest[2] });
  } catch (error) {
    if (mode === '--session-start') process.stdout.write(`${JSON.stringify({ systemMessage: `Rational Trains: the session hook failed (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 200)})` })}\n`);
  }
  process.exitCode = 0;
}
