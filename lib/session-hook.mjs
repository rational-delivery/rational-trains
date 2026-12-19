#!/usr/bin/env node
// @ts-check
// node <state root>/session-hook/lib/session-hook.mjs --session-start: Claude Code's SessionStart hook (#428). It moves the
// primary checkout of the session's own repository to origin/main when that is safe and its deployment activated that very
// commit, where it carries the controller (#935), prints Claude Code's JSON or nothing, and exits 0 whatever happens.
// --prompt, its UserPromptSubmit hook, only reads: it says once per session and pair of versions that the session's status
// MCP runs older code than its copy (#2212). Its imports stay release.mjs, settings.mjs, system-root.mjs and mcp-sessions.mjs:
// session-hook-install.mjs copies them.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isRelease, RELEASE_TAG } from './release.mjs';
import { FACTORY_CLIENT, sessionsFolder, startOf } from '../train/status/mcp-sessions.mjs';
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
export const TOLD = 'mcp-behind-told.json';
const TOLD_KEPT_MS = 30 * 24 * 3_600_000;
const ANCESTORS = 8;
const SHA = /^[0-9a-f]{40}$/;

/**
 * @typedef {{ status: number | null, stdout: string, stderr: string, error?: string | null }} Ran
 * @typedef {(file: string, args: string[], o: { timeout: number, signal?: NodeJS.Signals }) => Ran} Run
 * @typedef {{ command: string, cwd: string, log: string, env: NodeJS.ProcessEnv }} AfterMove
 * @typedef {{ tool: string, cwd: string, account: string, log: string, env: NodeJS.ProcessEnv }} Refresh
 * @typedef {{ systemMessage: string, hookSpecificOutput?: { hookEventName: 'SessionStart', additionalContext: string } }} Said
 * @typedef {{ busyCommand?: string | null, versionFile?: string | null, deployment?: string | null }} MoveSettings
 * @typedef {{ state: 'current' } | { state: 'refused', why: string } | { state: 'moved' | 'would', text: string }} Moved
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
export const isDeploymentRepo = (primary) => fs.existsSync(path.join(primary, PRODUCT_FILE)) || ['settings.defaults.conf', 'train/dispatch.sh'].every((f) => fs.existsSync(path.join(primary, f)));

/** As every tool reads the repository's: its env file, then its deployment's file in ~/.config/rt-train/, as the wizard reads them. Throws ConfigError. @param {string} primary @param {NodeJS.ProcessEnv} env */
const repoSettings = (primary, env) => loadSettings({ env, root: primary, repoRoot: primary });

/** @param {string} primary @param {NodeJS.ProcessEnv} env */
export const followsMain = (primary, env) => repoSettings(primary, env).get('primaryFollowsMain') === 'yes';

/** The settings a move reads, opted in or not. Throws ConfigError. @param {string} primary @param {NodeJS.ProcessEnv} env @returns {MoveSettings & { follows: boolean }} */
export function moveSettings(primary, env) {
  const settings = repoSettings(primary, env);
  const [busyCommand, versionFile, deployment] = ['primaryBusyCommand', 'versionFile', 'deployment'].map((k) => settings.get(k));
  return { follows: settings.get('primaryFollowsMain') === 'yes', busyCommand, versionFile, deployment };
}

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
    return { version: isRelease(v) ? v : null, recover: dir ? `node ${dir}train/update.mjs --machine` : 'node train/activate.mjs --check', controlled: system === null || has(`${dir}train/activate.mjs`) !== false };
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
export function startAfterMove({ command, cwd, log, env }) {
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
    return typeof ref === 'string' && RELEASE_TAG.test(ref) ? ref : null;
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

/** The command's words, no shell, its output and its end in the log; its product the checkout it runs in (#2399). @param {{ command: string, cwd: string, log: string }} o */
export function afterMove({ command, cwd, log }) {
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const fd = fs.openSync(log, 'a');
  try {
    fs.writeSync(fd, `${new Date().toISOString()} ${command} in ${cwd}\n`);
    const [file, ...args] = command.split(' ');
    const r = spawnSync(file, args, { cwd, env: { ...process.env, RT_PRODUCT_ROOT: cwd }, stdio: ['ignore', fd, fd], timeout: AFTER_MS, killSignal: 'SIGKILL' });
    fs.writeSync(fd, `${new Date().toISOString()} ${r.error ? `did not finish: ${r.error.message}` : `exit ${r.status}`}\n`);
  } finally {
    fs.closeSync(fd);
  }
}

/** @typedef {(args: string[], ms?: number, signal?: NodeJS.Signals) => Ran} Git */

/** Where the primary stands against origin/main: why it may not move, current, or the commit to take. @param {Git} git @param {boolean} dryRun @returns {{ why: string } | { current: true } | { target: string, behind: number }} */
function standing(git, dryRun) {
  const fetched = dryRun ? null : git(['fetch', '-q', 'origin', 'main'], FETCH_MS);
  if (fetched && fetched.status !== 0) return { why: `the fetch failed (${firstOf(fetched)})` };
  const branch = git(['symbolic-ref', '-q', '--short', 'HEAD']).stdout.trim();
  if (branch !== 'main') return { why: branch ? `it is on ${branch}, not main` : 'its HEAD is detached, not on main' };
  const resolved = git(['rev-parse', '--verify', '-q', 'origin/main^{commit}']);
  const target = resolved.stdout.trim();
  if (!SHA.test(target)) return { why: `origin/main cannot be resolved (${firstOf(resolved)})` };
  const count = git(['rev-list', '--left-right', '--count', `HEAD...${target}`]);
  const [ahead, behind] = count.stdout.trim().split(/\s+/).map(Number);
  if (count.status !== 0 || !Number.isInteger(ahead) || !Number.isInteger(behind)) return { why: `its commits against origin/main cannot be counted (${firstOf(count)})` };
  if (behind === 0) return { current: true };
  return ahead > 0 ? { why: `it diverged from origin/main: ${ahead} commit(s) of its own that origin/main lacks, ${behind} of origin/main's it lacks` } : { target, behind };
}

/**
 * Why the move waits, or null: the target not activated here, a tracked change, the checkout in use.
 * @param {{ git: Git, primary: string, folder: string, target: string, busyCommand?: string | null, busy: (command: string, cwd: string, timeout: number) => Ran, timeout: number }} o
 */
function waitsFor({ git, primary, folder, target, busyCommand, busy, timeout }) {
  /** @type {ReturnType<typeof releaseAt> | undefined} */
  let release;
  const at = () => (release ??= releaseAt(git, target));
  // #961 L4: the machine's one copy is the newest deployment's; a target with no controller moves as before 0.7.24.
  const held = unactivated(path.join(folder, RECORD), target, at);
  if (held && at().controlled) return held;
  const status = git(['status', '--porcelain', '--untracked-files=no']);
  if (status.status !== 0) return `git status failed (${firstOf(status)})`;
  if (status.stdout.trim()) return 'a tracked file there is changed or staged';
  if (!busyCommand || busyCommand === NONE) return null;
  const b = busy(busyCommand, primary, timeout);
  if (b.status === 0) return `it is in use (${busyCommand} exited 0)`;
  return b.status === null ? `whether it is in use is not known (${busyCommand} did not finish: ${firstOf(b)})` : null;
}

/** The moved checkout's after-move command started, or what a dry run would start, as the line's tail. @param {{ primary: string, env: NodeJS.ProcessEnv, folder: string, start: (o: AfterMove) => void, dryRun: boolean }} o */
function afterOf({ primary, env, folder, start, dryRun }) {
  let command;
  try {
    command = repoSettings(primary, env).get('primaryAfterMoveCommand');
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return `; no after-move command started: the moved checkout's settings cannot be read (${error.message.split('\n')[0].slice(0, 160)})`;
  }
  if (!command || command === NONE) return '';
  if (dryRun) return `; then ${command} would run in the background`;
  const log = path.join(folder, AFTER_LOG);
  try {
    start({ command, cwd: primary, log, env });
    return `; ${command} runs in the background, its log ${log}`;
  } catch (error) {
    return `; ${command} did not start (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)})`;
  }
}

/**
 * #2211: the primary checkout's move to origin/main, as the hook and catch-up.mjs both take it: fast-forward only, to a commit
 * this deployment activated where the commit carries the controller, never while it is changed, in use, off main or diverged.
 * Every refusal skips, never forces: no stash, no reset, no checkout. A dry run fetches nothing and moves nothing.
 * @param {{ primary: string, env: NodeJS.ProcessEnv, state: string, settings: MoveSettings, run: Run, busy: (command: string, cwd: string, timeout: number) => Ran, start: (o: AfterMove) => void, refresh: (o: Refresh) => void, now?: () => number, deadline?: number, dryRun?: boolean }} o
 * @returns {Moved}
 */
export function moveCheckout({ primary, env, state, settings: { busyCommand, versionFile, deployment }, run, busy, start, refresh, now = Date.now, deadline = Infinity, dryRun = false }) {
  const left = (/** @type {number} */ ms) => Math.max(1, Math.min(ms, deadline - now()));
  /** @type {Git} */
  const git = (args, ms = GIT_MS, signal = undefined) => run('git', ['-C', primary, ...args], { timeout: left(ms), signal });
  const stand = standing(git, dryRun);
  if ('why' in stand) return { state: 'refused', why: stand.why };
  if ('current' in stand) return { state: 'current' };
  const { target, behind } = stand;
  const folder = path.join(state, ...(deployment ? [DEPLOYMENTS_DIR, deployment] : []));
  const waits = waitsFor({ git, primary, folder, target, busyCommand, busy, timeout: left(BUSY_MS) });
  if (waits) return { state: 'refused', why: waits };
  const versionAt = (/** @type {string} */ rev) => {
    const v = versionFile && versionFile !== NONE ? git(['show', `${rev}:${versionFile}`]) : null;
    return v?.status === 0 && v.stdout.trim() ? v.stdout.trim().split('\n')[0] : rev.slice(0, 7);
  };
  const before = git(['rev-parse', 'HEAD']).stdout.trim();
  if (dryRun) return { state: 'would', text: `would move to origin/main as last fetched: ${behind} commit(s), ${versionAt(before)} → ${versionAt(target)}${afterOf({ primary, env, folder, start, dryRun })}` };
  const spare = deadline - now();
  if (spare < MERGE_MS) return { state: 'refused', why: `${Math.floor(spare / 1000)}s of the hook's ${LIMIT_MS / 1000}s were left, and its merge needs ${MERGE_MS / 1000}s` };
  // #539: SIGTERM, never SIGKILL, so a stopped merge removes its index.lock; HEAD read again, with no deadline of the hook's, is a move only at the merge's target.
  const merged = git(['merge', '--ff-only', '-q', target], MERGE_MS, 'SIGTERM');
  const head = merged.status === 0 ? null : run('git', ['-C', primary, 'rev-parse', 'HEAD'], { timeout: GIT_MS });
  if (head && (head.status !== 0 || head.stdout.trim() !== target)) return { state: 'refused', why: `git merge --ff-only refused (${firstOf(merged)})` };
  const ended = head ? ` (git merge ended with: ${firstOf(merged)})` : '';
  const after = afterOf({ primary, env, folder, start, dryRun });
  // #1829: the pin's reads keep their own budget, as the HEAD read after a merge does: a slow merge may have spent the hook's.
  const pinGit = (/** @type {string[]} */ args) => run('git', ['-C', primary, ...args], { timeout: PIN_MS });
  const plugin = followPin({ git: pinGit, primary, before, env, state: folder, refresh });
  return { state: 'moved', text: `moved to origin/main: ${behind} commit(s), ${versionAt(before)} → ${versionAt('HEAD')}${ended}${after}${plugin}` };
}

/**
 * The hook's work: null says nothing.
 * @param {{ env: NodeJS.ProcessEnv, cwd: string, state?: string, run?: Run, busy?: (command: string, cwd: string, timeout: number) => Ran, start?: (o: AfterMove) => void, refresh?: (o: Refresh) => void, now?: () => number }} o
 * @returns {Said | null}
 */
export function sessionStart({ env, cwd, state = path.dirname(systemRoot()), run = gitRunner(env), busy = busyRunner(env), start = startAfterMove, refresh = startRefresh, now = Date.now }) {
  const deadline = now() + LIMIT_MS;
  const left = (/** @type {number} */ ms) => Math.max(1, Math.min(ms, deadline - now()));
  const dir = env.CLAUDE_PROJECT_DIR || cwd;
  const primary = primaryOf(dir, run);
  if (!primary || !isDeploymentRepo(primary)) return null;
  const git = (/** @type {string[]} */ args) => run('git', ['-C', primary, ...args], { timeout: left(GIT_MS) });
  const top = run('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { timeout: left(GIT_MS) });
  const inPrimary = top.status === 0 && real(top.stdout.trim()) === real(primary);
  /** @param {string} text @param {string | null} [context] @returns {Said} */
  const said = (text, context = null) => ({ systemMessage: `Rational Trains: the primary checkout ${primary} ${text}`, ...(context ? { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context } } : {}) });
  let settings;
  try {
    settings = moveSettings(primary, env);
    if (!settings.follows) return null;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return said(`was not moved: its settings cannot be read (${error.message.split('\n')[0].slice(0, 200)})`);
  }
  const moved = moveCheckout({ primary, env, state, settings, run, busy, start, refresh, now, deadline });
  if (moved.state === 'current') return null;
  if (moved.state !== 'refused') return said(moved.text);
  const context = inPrimary ? rulesContext(git, primary, moved.why) : null;
  return said(`was not moved to origin/main: ${moved.why}${context ? ". origin/main's CLAUDE.md and AGENTS.md are in this session's context, and they win" : ''}`, context);
}

/** A process's parent, as the system tells it; null for none read. @param {number} pid */
function parentOf(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]) || null;
  } catch {
    const r = spawnSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 });
    return (r.status === 0 && Number(r.stdout.trim())) || null;
  }
}

/**
 * The checkout whose copy a status server started in `dir` serves, its own else its primary checkout's (#2103), and that copy's
 * version; null where neither holds one. @param {string} dir @param {Run} run @returns {{ root: string, version: string | null } | null}
 */
export function servedCopy(dir, run) {
  const top = run('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { timeout: GIT_MS });
  const own = top.status === 0 && top.stdout.trim() ? top.stdout.trim() : dir;
  const primary = primaryOf(own, run);
  for (const root of [own, ...(primary && real(primary) !== real(own) ? [primary] : [])]) {
    for (const system of [path.join(root, SYSTEM_FOLDER), root]) {
      if (!fs.existsSync(path.join(system, 'train', 'status', 'mcp-server.mjs'))) continue;
      try {
        return { root, version: fs.readFileSync(path.join(system, 'VERSION'), 'utf8').trim() || null };
      } catch {
        return { root, version: null };
      }
    }
  }
  return null;
}

/** @param {string} dir @param {Run} run */
const copyVersion = (dir, run) => servedCopy(dir, run)?.version ?? null;

/**
 * The versions this hook's own client's status MCPs run, the Factory Center's left out: a record whose process is gone, or whose
 * pid another process now holds, is not one. @param {string} folder @param {(pid: number) => number | null} parent @param {(pid: number) => string | null} start @param {number} self
 */
function runningVersions(folder, parent, start, self) {
  const mine = new Set();
  for (let pid = parent(self); pid && pid > 1 && mine.size < ANCESTORS; pid = parent(pid)) mine.add(pid);
  let names = [];
  try {
    names = fs.readdirSync(folder).filter((n) => /^\d+\.json$/.test(n));
  } catch {
    return [];
  }
  return [...new Set(names.flatMap((name) => {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
      const live = Number.isInteger(s?.pid) && s.start != null && start(s.pid) === s.start;
      return live && s.client !== FACTORY_CLIENT && typeof s.version === 'string' && mine.has(parent(s.pid)) ? [s.version] : [];
    } catch {
      return [];
    }
  }))];
}

/** The keys not told yet, recorded as told now; a key older than TOLD_KEPT_MS is forgotten. @param {string} file @param {string[]} keys @param {number} at */
function tellOnce(file, keys, at) {
  /** @type {Record<string, number>} */
  let told = {};
  try {
    told = JSON.parse(fs.readFileSync(file, 'utf8')) ?? {};
  } catch {
    told = {};
  }
  const fresh = keys.filter((k) => !(k in told));
  if (!fresh.length) return fresh;
  const kept = Object.fromEntries(Object.entries(told).filter(([, t]) => at - Number(t) < TOLD_KEPT_MS));
  for (const k of fresh) kept[k] = at;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.${process.pid}.part`;
  fs.writeFileSync(part, JSON.stringify(kept));
  fs.renameSync(part, file);
  return fresh;
}

/**
 * #2212: this session's status MCP, a child of the client this hook's ancestors lead to, running other code than its copy:
 * said once per session and pair of versions; null says nothing. It reads, and writes only what it told.
 * @param {{ input: { session_id?: unknown, cwd?: unknown }, env: NodeJS.ProcessEnv, state?: string, run?: Run, parent?: (pid: number) => number | null, start?: (pid: number) => string | null, self?: number, now?: () => number }} o
 * @returns {{ systemMessage: string, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: string } } | null}
 */
export function promptNotice({ input, env, state = path.dirname(systemRoot()), run = gitRunner(env), parent = parentOf, start = startOf, self = process.pid, now = Date.now }) {
  const session = typeof input?.session_id === 'string' && input.session_id ? input.session_id : null;
  const dir = env.CLAUDE_PROJECT_DIR || (typeof input?.cwd === 'string' ? input.cwd : null);
  const copy = session && dir ? copyVersion(dir, run) : null;
  if (!copy) return null;
  const pairs = new Map(runningVersions(sessionsFolder(env.HOME || os.homedir(), env), parent, start, self).filter((v) => v !== copy).map((v) => [`${session} ${v}>${copy}`, v]));
  const fresh = pairs.size ? tellOnce(path.join(state, TOLD), [...pairs.keys()], now()) : [];
  if (!fresh.length) return null;
  const text = `Rational Trains: this session's status MCP runs ${fresh.map((k) => pairs.get(k)).join(' and ')}, its copy is ${copy}: reconnect it to load ${copy} (/mcp, then plugin:rational-trains:trains, Reconnect); the conversation stays as it is.`;
  return { systemMessage: text, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text } };
}

/** @param {NodeJS.ProcessEnv} env @returns {(command: string, cwd: string, timeout: number) => Ran} */
export const busyRunner = (env) => (command, cwd, timeout) => {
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
    } else if (mode === '--prompt') {
      const out = promptNotice({ input: JSON.parse(fs.readFileSync(0, 'utf8') || '{}'), env: process.env });
      if (out) process.stdout.write(`${JSON.stringify(out)}\n`);
    } else if (mode === '--after-move' && rest.length === 3) afterMove({ cwd: rest[0], log: rest[1], command: rest[2] });
  } catch (error) {
    if (mode === '--session-start') process.stdout.write(`${JSON.stringify({ systemMessage: `Rational Trains: the session hook failed (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 200)})` })}\n`);
  }
  process.exitCode = 0;
}
