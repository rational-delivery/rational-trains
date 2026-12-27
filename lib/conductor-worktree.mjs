// @ts-check
import fs from 'node:fs';
import path from 'node:path';

import { conductorsDir, readJson, trainLock } from './files.mjs';
import { layWorktree } from './lay-worktree.mjs';
import { readIfThere } from './settings.mjs';
import { systemPrefix } from './system-root.mjs';
import { firstLine } from '../train/command-result.mjs';
import { moveWorktree } from '../train/dispatch-cron.mjs';
import { accountSettings, acceptsInbound, ANNOUNCE_TOOLS, CLAUDE_SETTINGS, INBOUND_LINE } from '../train/setup/claude-settings.mjs';
import { defaultAccount } from '../train/usage.mjs';
import { productVersionFile } from '../train/watch/rt-version.mjs';

/**
 * @typedef {{ name: string, dir: string }} Account
 * @typedef {(cmd: string, args: string[], opts?: { timeout?: number }) => { status: number | null, stdout: string, stderr: string, error: string | null }} Run
 * @typedef {{ stop?: string, cause?: string, dir: string, flags: string[], context: string, steps: string[] }} Place
 */

/** Only hasTrustDialogAccepted is read, of the folder and each one above it, as Claude Code reads it. @param {string | null} text @param {string} folder */
export function trustedIn(text, folder) {
  let projects;
  try {
    projects = JSON.parse(text ?? '')?.projects;
  } catch {
    return false;
  }
  if (!projects || typeof projects !== 'object') return false;
  for (let dir = path.resolve(folder); ; dir = path.dirname(dir)) {
    if (Object.hasOwn(projects, dir) && projects[dir]?.hasTrustDialogAccepted === true) return true;
    if (path.dirname(dir) === dir) return false;
  }
}

/** @param {string} home @param {string} dir */
const isHome = (home, dir) => path.resolve(dir) === path.resolve(defaultAccount({ HOME: home }).dir);

/**
 * Claude Code reads $CLAUDE_CONFIG_DIR/.claude.json whenever that names the folder, ~/.claude itself too (#1098).
 * @param {string} home @param {string} dir @param {string} [configDir] the CLAUDE_CONFIG_DIR the session starts with
 */
const profileOf = (home, dir, configDir = undefined) => {
  const named = Boolean(configDir?.trim()) && path.resolve(String(configDir)) === path.resolve(dir);
  return path.join(isHome(home, dir) && !named ? home : dir, '.claude.json');
};

/** Throws ConfigError. @param {string} home @param {string} dir @param {string} folder @param {string} [configDir] */
export function trusts(home, dir, folder, configDir = undefined) {
  const text = readIfThere(profileOf(home, dir, configDir));
  return trustedIn(text, folder) || (fs.existsSync(folder) && trustedIn(text, fs.realpathSync(folder)));
}

/** proper-lockfile's, as Claude Code 2.1.333 takes it on its profile: a folder at `${file}.lock` (realpath false), stale past 10 s. */
const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 2_000;
const pause = (/** @type {number} */ ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * #1857 C1: under Claude Code's own lock on the profile, so neither another deployment's start nor a session's write is lost. Throws
 * when it stays held. @template T @param {string} file @param {() => T} act @returns {T}
 */
function underProfileLock(file, act) {
  const lock = `${file}.lock`;
  for (const until = Date.now() + LOCK_WAIT_MS; ; pause(100)) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error)?.code !== 'EEXIST') throw error;
      if (Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? 0) > LOCK_STALE_MS) fs.rmSync(lock, { recursive: true, force: true });
      else if (Date.now() > until) throw new Error(`${lock} is held`);
    }
  }
  try {
    return act();
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

/**
 * #1857, #2308: one change to a profile under its lock, written whole beside it and renamed over a symlink's target, never the link.
 * `change` gets the profile (null when there is none yet) and returns the keys it sets and the profile to write, or null; a dry run
 * reads only. Throws when the profile cannot be read or written.
 * @param {string} file the profile, profileOf's @param {(was: Record<string, any> | null) => { keys: string[], next: object | null }} change
 * @param {boolean} dry @returns {string[]} the keys written, or that a dry run would write
 */
function mergeProfile(file, change, dry) {
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  const read = () => {
    if (!fs.existsSync(target)) return null;
    const was = JSON.parse(fs.readFileSync(target, 'utf8'));
    if (!was || typeof was !== 'object' || Array.isArray(was)) throw new Error(`${target} holds no JSON object`);
    return was;
  };
  if (dry) return change(read()).keys;
  return underProfileLock(file, () => {
    const { keys, next } = change(read());
    if (!next) return keys;
    const tmp = `${target}.rt-${process.pid}`;
    try {
      fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, target);
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error)?.code !== 'EEXIST') fs.rmSync(tmp, { force: true });
      throw error;
    }
    return keys;
  });
}

/**
 * #1857: the folder's own hasTrustDialogAccepted in the account's profile, an ancestor's trust never standing in for it; every other
 * field kept. @param {string} file the profile, profileOf's @param {string} folder @param {boolean} dry
 */
function trustFolder(file, folder, dry) {
  return mergeProfile(
    file,
    (was) => {
      if (!was) throw new Error(`${file} is not there`);
      const projects = was.projects && typeof was.projects === 'object' && !Array.isArray(was.projects) ? was.projects : {};
      const keys = [...new Set([path.resolve(folder), ...(fs.existsSync(folder) ? [fs.realpathSync(folder)] : [])])].filter((k) => projects[k]?.hasTrustDialogAccepted !== true);
      return { keys, next: keys.length ? { ...was, projects: { ...projects, ...Object.fromEntries(keys.map((k) => [k, { ...projects[k], hasTrustDialogAccepted: true }])) } } : null };
    },
    dry,
  );
}

/** The account a conductor started with no account chosen runs on: the tick's own CLAUDE_CONFIG_DIR, else ~/.claude. @param {NodeJS.ProcessEnv} env @param {string} home @returns {Account} */
const inheritedAccount = (env, home) => (env.CLAUDE_CONFIG_DIR ? { name: env.CLAUDE_CONFIG_DIR, dir: env.CLAUDE_CONFIG_DIR } : defaultAccount({ HOME: home }));

/**
 * #2377: the accounts whose profiles the conductors run on: the listed ones where the start chooses among two or more, else the one
 * it inherits (chooseAccount in conductor-start.mjs). @param {Account[]} accounts @param {NodeJS.ProcessEnv} env @param {string} home
 * @returns {Account[]}
 */
export const conductorAccounts = (accounts, env, home) => (accounts.length >= 2 ? accounts : [inheritedAccount(env, home)]);

/**
 * The profile Claude Code reads for a conductor started on `account`, or with none on the tick's own CLAUDE_CONFIG_DIR, else ~/.claude.
 * @param {{ home: string, env: NodeJS.ProcessEnv }} c @param {Account | null} account
 */
function profileFor(c, account) {
  const own = account ?? inheritedAccount(c.env, c.home);
  // An account given starts with configDirOf's CLAUDE_CONFIG_DIR, unset for ~/.claude; the tick's own keeps the tick's.
  const configDir = account ? undefined : c.env.CLAUDE_CONFIG_DIR;
  return { own, configDir, file: profileOf(c.home, own.dir, configDir) };
}

/**
 * #2308: each of `fields` the conductor's profile lacks (absent, or false) set to its value, nothing else changed; a profile not
 * there yet is made. Throws when it cannot be read or written, or its lock stays held.
 * @param {{ home: string, env: NodeJS.ProcessEnv }} c @param {Account | null} account @param {Record<string, unknown>} fields @param {boolean} dry
 * @returns {string[]} the fields written, or that a dry run would write
 */
export function fillProfile(c, account, fields, dry) {
  return mergeProfile(
    profileFor(c, account).file,
    (was) => {
      const keys = Object.keys(fields).filter((k) => !was?.[k]);
      return { keys, next: keys.length ? { ...was, ...Object.fromEntries(keys.map((k) => [k, fields[k]])) } : null };
    },
    dry,
  );
}

/** @param {string} file the profile @param {Account} own @param {string} dir @param {boolean} dry @returns {{ note: string, steps: string[] }} note: for the start comment's context */
function trustSaid(file, own, dir, dry) {
  try {
    const keys = trustFolder(file, dir, dry);
    return { note: '', steps: keys.length ? [`${dry ? 'would write' : 'wrote'} Claude Code's trust of ${dir} for ${own.name}`] : [] };
  } catch (error) {
    const failed = `Claude Code's trust of ${dir} not written for ${own.name} (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)}): its "trust this folder?" may stand in the pane`;
    return { note: ` (${failed})`, steps: [failed] };
  }
}

/** A path under the home as ~/…, in a line that may be posted: the comment names no home path. @param {string} home @param {string} text */
const tilde = (home, text) => text.replace(new RegExp(`(^|[\\s'"\`(])${home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`, 'g'), '$1~/');

/** @param {string} home @param {string} dir */
export const claudeOn = (home, dir) => (isHome(home, dir) ? 'claude' : `CLAUDE_CONFIG_DIR=${tilde(home, dir)} claude`);

/** @param {string} command @param {string} folder */
export const openOnce = (command, folder) => `open ${command} in ${folder} once and accept "trust this folder?"`;

/** Read from the folder itself, never typed. @param {Run} run @param {string} dir @param {string} what */
function contextOf(run, dir, what) {
  let sha = '';
  let version = null;
  try {
    const r = run('git', ['-C', dir, 'rev-parse', '--short', 'HEAD'], { timeout: 30_000 });
    sha = r.status === 0 ? r.stdout.trim() : '';
    const file = productVersionFile();
    version = file ? readIfThere(path.join(dir, file))?.trim() : null;
  } catch {
    // Unread, and said so below: the start never waits on its own comment.
  }
  return { sha: sha || '(its commit unread)', line: `Context: ${what} ${sha || '(its commit unread)'}${version ? ` (v${version})` : ''}, in \`${dir}\`` };
}

/** @param {Run} run @param {{ home: string, env: NodeJS.ProcessEnv, repo: string }} c @param {string} dir */
function madeOrMoved(run, { home, env, repo }, dir) {
  if (fs.existsSync(dir)) {
    const moved = moveWorktree({ repo, worktree: dir, home, env }, run);
    if (moved.fetchFailed) throw new Error(`git fetch failed (${moved.fetchFailed})`);
    return;
  }
  // -f re-adds only this path when deleted by hand but still registered, never a prune; a lock still refuses. #538
  for (const args of [['fetch', '-q', 'origin', 'main'], ['worktree', 'add', '-q', '-f', '--detach', dir, 'origin/main']]) {
    const r = run('git', ['-C', repo, ...args], { timeout: 120_000 });
    if (r.status !== 0) throw new Error(`git ${args[0] === 'fetch' ? 'fetch' : 'worktree add'} failed (${firstLine(r)})`);
  }
  try {
    layWorktree(dir, { home, env });
  } catch (error) {
    run('git', ['-C', repo, 'worktree', 'remove', '--force', dir], { timeout: 120_000 });
    throw error;
  }
}

/**
 * Where #n's conductor starts, made or moved here unless dry, its own trust written in the starting account's profile. A stop starts nothing.
 * @param {{ home: string, env: NodeJS.ProcessEnv, deployment: string | null, checkout: string, repo: string }} c  the tick's config
 * @param {Run} run @param {number} n @param {Account | null} account  null: the tick's own
 * @param {{ dry: boolean, keyed: boolean }} o  keyed: the API key's helper is claude's one --settings
 * @returns {Place}
 */
export function conductorPlace(c, run, n, account, { dry, keyed }) {
  const folder = conductorsDir(c.home, c.deployment);
  const dir = path.join(folder, String(n));
  const { own, configDir, file: profile } = profileFor(c, account);
  const local = path.join(c.checkout, '.claude', 'settings.local.json');
  const flags = fs.existsSync(local) ? ['--settings', local] : [];
  let why;
  try {
    why = !trusts(c.home, own.dir, folder, configDir) ? `conductors' folder not trusted for ${own.name}: ${openOnce(claudeOn(c.home, own.dir), folder)}` : keyed && flags.length ? `the API key's helper is claude's one --settings, and the primary loads ${local} itself` : null;
  } catch (error) {
    why = `the trust of ${own.name} unread: ${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)}`;
  }
  if (why) return { dir: c.checkout, flags: [], context: dry ? '' : tilde(c.home, `${contextOf(run, c.checkout, 'the primary checkout').line} (${why})`), steps: dry ? [tilde(c.home, `would start its conductor in the primary checkout (${why})`)] : [] };
  if (dry) return { dir, flags, context: '', steps: [`would ${fs.existsSync(dir) ? 'move' : 'make'} its worktree ${dir} at origin/main`, ...trustSaid(profile, own, dir, true).steps].map((s) => tilde(c.home, s)) };
  try {
    madeOrMoved(run, c, dir);
  } catch (error) {
    const why = tilde(c.home, String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 600));
    // The cause keys the notice: digits (a timeout's ms) vary between ticks, a cause does not. #538
    return { stop: `its worktree ${tilde(c.home, dir)} was neither made nor moved to origin/main, and nothing in it was changed (${why})`, cause: why.replace(/\d+/g, '#'), dir, flags: [], context: '', steps: [] };
  }
  const trust = trustSaid(profile, own, dir, false);
  const { sha, line } = contextOf(run, dir, 'origin/main');
  return { dir, flags, context: tilde(c.home, `${line}${trust.note}`), steps: [...trust.steps, `its conductor in ${dir} at origin/main ${sha}`].map((s) => tilde(c.home, s)) };
}

/**
 * Never ❌: an untrusted account's conductors start in the primary checkout, and an update's trial refuses a newly red item. #532
 * @param {{ home: string, deployment: string | null, accounts: Account[], stateDir: string, git: (args: string[]) => string | null, install: string }} o
 * @returns {{ ok: true, note: string, warn?: true }}
 */
export function conductorsVerdict({ home, deployment, accounts, stateDir, git, install }) {
  const folder = conductorsDir(home, deployment);
  const untrusted = accounts.filter((a) => !trusts(home, a.dir, folder));
  const train = Number(readJson(trainLock(stateDir))?.train);
  const dir = path.join(folder, String(train));
  const head = train > 0 && fs.existsSync(dir) ? git(['-C', dir, 'rev-parse', '--short', 'HEAD'])?.trim() : null;
  const behind = head ? git(['-C', dir, 'rev-list', '--count', 'HEAD..origin/main'])?.trim() : null;
  const running = train > 0 ? `; #${train}'s conductor runs ${head ? `in its worktree at ${head}, ${behind ?? '?'} commit(s) behind origin/main as last fetched` : 'in the primary checkout'}` : '';
  const where = fs.existsSync(folder) ? folder : `${folder} (not made yet: the wizard's machine-install step makes it, ${install})`;
  if (!untrusted.length) return { ok: true, note: `${where}, trusted in every account (${accounts.map((a) => a.name).join(', ')})${running}` };
  return { ok: true, warn: true, note: `${where}: ${untrusted.map((a) => `${a.name} does not trust it (${openOnce(claudeOn(home, a.dir), folder)})`).join('; ')}, so its conductors start in the primary checkout${running}` };
}

/** @param {(file: string) => string | null} read @param {string} file @returns {Record<string, any> | null} */
const settingsAt = (read, file) => {
  try {
    const v = JSON.parse(read(file) ?? 'null');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
};

/** @param {Record<string, any> | null} v @returns {unknown[]} */
const allowIn = (v) => (Array.isArray(v?.permissions?.allow) ? v.permissions.allow : []);

/**
 * #2377: Claude's announcement permissions as host-neutral rows the doctor renders, read only: the project's allow rules once (an
 * account's own rule stands in; none for the system's own root), then `crossSessionInbound` in each conductor account's own settings.
 * @param {{ home: string, env: NodeJS.ProcessEnv, root: string | null, system: string, accounts: Account[], read: (file: string) => string | null }} o
 * @returns {{ applicable: true, rows: { ok: boolean, found: string, fix?: string }[] }}
 */
export function announceSettings({ home, env, root, system, accounts, read }) {
  const shown = (/** @type {string} */ file) => tilde(home, file);
  const profiles = conductorAccounts(accounts, env, home).map((a) => ({ name: a.name, file: accountSettings(a.dir), value: settingsAt(read, accountSettings(a.dir)) }));
  const rows = [];
  if (root && path.resolve(root) !== path.resolve(system)) {
    const project = allowIn(settingsAt(read, path.join(root, CLAUDE_SETTINGS)));
    const missing = ANNOUNCE_TOOLS.filter((t) => !project.includes(t) && !(profiles.length && profiles.every((p) => allowIn(p.value).includes(t))));
    rows.push(missing.length ? { ok: false, found: `${CLAUDE_SETTINGS} does not allow ${missing.join(', ')}, so auto mode refuses the conductor's announcements as unsanctioned communication`, fix: `node ${systemPrefix()}train/setup/wizard.mjs --only machine-install writes them, then commit ${CLAUDE_SETTINGS}; an update adds them too` } : { ok: true, found: `${ANNOUNCE_TOOLS.join(', ')} allowed` });
  }
  const lacking = profiles.filter((p) => !acceptsInbound(p.value));
  if (!lacking.length) return { applicable: true, rows: profiles.length ? [...rows, { ok: true, found: `${INBOUND_LINE} in ${profiles.map((p) => shown(p.file)).join(', ')}` }] : rows };
  return { applicable: true, rows: [...rows, ...lacking.map((p) => ({ ok: false, found: `${shown(p.file)} (${shown(p.name)}) has no ${INBOUND_LINE}, so an announcement to a conductor of that account expires unread after 5 minutes`, fix: `add the line ${INBOUND_LINE} to ${shown(p.file)}: your own step, which no session takes` }))] };
}

/** #2377: the host's announcement contract beside #2308's launch one; a host without it answers { applicable: false }. */
export const CLAUDE_ANNOUNCE = Object.freeze({ announce: announceSettings });
