// @ts-check
// node rational-trains/lib/files.mjs --deployment: this deployment's name (empty for the first); exit 3 refused, 4 unreadable.
// node rational-trains/lib/files.mjs --cache <what>: this deployment's cache folder (cloud-test, cloud-e2e, quality, reviews).
// node rational-trains/lib/files.mjs --install-id: this install's id (empty for none), handed to a cloud build.
// node rational-trains/lib/files.mjs --move-state: the machine's state from ~/.gstack to ~/.rational-trains, once; exit 1 refused.
// node rational-trains/lib/files.mjs --what-runs: a line per tick, train or release running here; exit 1 when one runs or it is not known.
// train/watchdog.mjs keeps its own stateDir on purpose: an installed copy must import nothing (a test holds it).
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { readSwitch } from './env-names.mjs';
import { letGo, markHeld, noteOf, tryHold } from './lock.mjs';
import { platformOf } from './platform.mjs';
import { ConfigError, DEPLOYMENTS_DIR, isDeployment, isMainModule, isNewer, LEGACY_HOME, LEGACY_MARKS, loadSettings, MACHINE_NAMES, noticesToStderr, OLD_MACHINE_NAMES, PENDING_NAMES, STATE_HOME, stateFolder, stateRoot, SYSTEM_NAME } from './settings.mjs';

export { DEPLOYMENTS_DIR, LEGACY_HOME, LEGACY_MARKS, STATE_HOME, stateRoot };

/** An error's code (ENOTFOUND, ECONNREFUSED), never its message: a message can carry a URL or a header. @param {any} error @returns {string} */
export const errorCode = (error) => [error?.cause?.code, error?.code].find((c) => typeof c === 'string' && /^[A-Z_]{3,40}$/.test(c)) ?? 'no code';

/** A JSON file's value, or `fallback` when missing or not JSON; never throws. @template T @param {string} file @param {T} [fallback] @returns {any} */
export function readJson(file, fallback = /** @type {T} */ (/** @type {unknown} */ (null))) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/**
 * A file's last `bytes`, from its first whole line; with `until`, read on backwards `bytes` at a time until a whole line
 * matches it or the file begins (#1487). Throws as fs does.
 * @param {string} file @param {number} bytes @param {RegExp | null} [until] a whole line's pattern, its `m` flag set
 */
export function tailOf(file, bytes, until = null) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = until ? backTo(fd, size, bytes, until) : Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString('utf8');
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } finally {
    fs.closeSync(fd);
  }
}

/** Where the backward read stops: a chunk whose whole lines match `until`, or 0. @param {number} fd @param {number} size @param {number} bytes @param {RegExp} until */
function backTo(fd, size, bytes, until) {
  let start = size;
  let head = Buffer.alloc(0);
  while (start > 0) {
    const buf = Buffer.alloc(Math.min(start, bytes));
    start -= buf.length;
    fs.readSync(fd, buf, 0, buf.length, start);
    const seen = Buffer.concat([buf, head]);
    const cut = start > 0 ? seen.indexOf(10) : -1;
    const whole = start > 0 && cut < 0 ? '' : seen.subarray(cut + 1).toString('utf8');
    if (until.test(whole)) return start;
    head = cut < 0 ? seen : seen.subarray(0, cut);
  }
  return 0;
}

// With RT_DEPLOYMENT unset every name built here must stay byte for byte the first deployment's.

export const REFUSED = 3;
// Another line refused, not the name: dispatch.sh then keeps the first deployment's names.
export const UNREADABLE = 4;

/**
 * RT_DEPLOYMENT, or null for the first; a refused value throws, never falls back (it would read another's lock).
 * @param {NodeJS.ProcessEnv} [env] @param {string} [root] whose deployment, else this code's own product's @returns {string | null}
 */
export const deploymentOf = (env = process.env, root = undefined) => loadSettings({ env, ...(root === undefined ? {} : { root, repoRoot: root }) }).get('deployment');

/**
 * What a view calls a named deployment (#658): `<display name> (<deployment>)` when the two differ, else the deployment's.
 * The first deployment's views keep no name, as every name built here.
 * @param {{ name?: string | null, deployment?: string | null }} [names] @returns {string | null}
 */
export const viewName = ({ name = null, deployment = null } = {}) => {
  if (deployment == null) return null;
  const shown = typeof name === 'string' && SYSTEM_NAME.test(name.trim()) ? name.trim() : '';
  return shown && shown !== deployment ? `${shown} (${deployment})` : deployment;
};

/** RT_SYSTEM_NAME as a view shows it; an unreadable one is none, never a stop. @param {NodeJS.ProcessEnv} [env] @returns {string | null} */
export const systemNameOf = (env = process.env) => {
  try {
    return loadSettings({ env }).get('systemName') ?? null;
  } catch {
    return null;
  }
};

/** @param {string | null | undefined} deployment @returns {string | null} */
const checked = (deployment) => {
  if (deployment == null) return null;
  if (!isDeployment(deployment)) throw new ConfigError(`a deployment is a short name (rational-delivery), not ${JSON.stringify(String(deployment).slice(0, 80))}`);
  return deployment;
};

/** `name` for the first deployment, `<name>-<deployment>` otherwise. @param {string} name @param {string | null} [deployment] */
export const named = (name, deployment = null) => {
  const d = checked(deployment);
  return d == null ? name : `${name}-${d}`;
};

/** The conductors' own tmux server, as claude-rc has its own. */
export const SOCKET = MACHINE_NAMES.socket;
/** The socket a new conductor starts on. @param {string | null} [deployment] */
export const socketOf = (deployment = null) => named(SOCKET, deployment);

// #453: the caches' names before rt-<what>, kept while a machine has only the old folder; #496 retires them.
export const OLD_CACHES = Object.freeze({ 'cloud-test': 'ratio-cloud-test', 'cloud-e2e': 'ratio-cloud-e2e', quality: 'ratio-quality', reviews: 'ratio-reviews' });

/** The dispatcher's worktree beside the primary checkout under both its names, the new one first. @param {string} checkout @param {string | null} [deployment] */
export const dispatcherWorktrees = (checkout, deployment = null) => [MACHINE_NAMES, OLD_MACHINE_NAMES].map((n) => path.join(path.dirname(checkout), named(n.dispatcher, deployment)));

/** The dispatcher's worktree, or its old name's while only that one is there. @param {string} checkout @param {string | null} [deployment] */
export function dispatcherWorktree(checkout, deployment = null) {
  const [now, was] = dispatcherWorktrees(checkout, deployment);
  return !fs.existsSync(now) && fs.existsSync(was) ? was : now;
}

/** @param {NodeJS.ProcessEnv} [env] */
export const cacheRoot = (env = process.env) => env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');

/**
 * `<cache>/rt-<what>[-<deployment>][.<install>]`, or the old name's folder while only it is there, so a run in flight keeps its files.
 * @param {keyof typeof OLD_CACHES} what
 * @param {{ env?: NodeJS.ProcessEnv, deployment?: string | null, install?: string | null }} [o]
 */
export function cacheDir(what, { env = process.env, deployment = deploymentOf(env), install = installId({ env, deployment }) } = {}) {
  if (!Object.hasOwn(OLD_CACHES, what)) throw new Error(`no cache is named ${JSON.stringify(what)}: ${Object.keys(OLD_CACHES).join(', ')}`);
  const now = path.join(cacheRoot(env), keyed(named(`rt-${what}`, deployment), install));
  const was = path.join(cacheRoot(env), named(OLD_CACHES[what], deployment));
  return install == null && !fs.existsSync(now) && fs.existsSync(was) ? was : now;
}

/**
 * The trains' state folder; DISPATCH_STATE_DIR moves only the dispatcher's own files, never this.
 * @param {string} [home]
 * @param {string | null} [deployment]  null the first deployment's
 */
export const stateDir = (home = os.homedir(), deployment = deploymentOf()) => stateFolder(home, checked(deployment));

/** node --test's NODE_TEST_CONTEXT, or lib/test-names.mjs's TEST_REAL_HOME, which a `node <file>.test.mjs` run carries (#1348). @param {NodeJS.ProcessEnv} [env] */
export const underTest = (env = process.env) => Boolean(env.NODE_TEST_CONTEXT || readSwitch('TEST_REAL_HOME', env));

const passwdHome = () => {
  try {
    return os.userInfo().homedir || null;
  } catch {
    return null;
  }
};
/** @param {string} p */
const realOr = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};
/** @param {string} p @param {string} dir */
const within = (p, dir) => p === dir || p.startsWith(`${dir}${path.sep}`);

/**
 * #1348: under a test no removal reaches the account's own home (the passwd file's, which no test's HOME moves), but a temp
 * folder inside it; a target is judged where it leads too (#1457), a link the caller removes as a link only by its own folder.
 * @param {string} target @param {NodeJS.ProcessEnv} [env] @param {{ link?: boolean }} [o] @returns {string} target
 */
export function refuseRealHome(target, env = process.env, { link = false } = {}) {
  const home = underTest(env) ? passwdHome() : null;
  if (!home || path.dirname(path.resolve(home)) === path.resolve(home)) return target;
  const homes = [path.resolve(home), realOr(path.resolve(home))];
  const temps = [path.resolve(os.tmpdir()), realOr(path.resolve(os.tmpdir()))].filter((t) => homes.some((h) => t !== h && within(t, h)));
  const at = path.resolve(target);
  const places = [at, path.join(realOr(path.dirname(at)), path.basename(at)), ...(link ? [] : [realOr(at)])];
  if (!places.some((p) => homes.some((h) => within(p, h))) || places.every((p) => temps.some((t) => within(p, t)))) return target;
  throw new Error(`under a test, ${target} is in ${home}, this account's own home (#1348): a test removes only under its own HOME, which lib/test-names.mjs gives it`);
}

/** #674: a named deployment's install, in its state folder; an install id keys its caches, inbox and journal rows. */
export const INSTALL_FILE = 'install.json';
const INSTALL_ID = /^[0-9a-f]{8}$/;

/** @typedef {{ id: string | null, repo: string | null, at: string | null, removed: string | null, keep: boolean }} Install keep: removed for a reinstall that keeps its records (#1982) */

/** null: none recorded, as for every install before #674. @param {string} home @param {string | null} deployment @returns {Install | null} */
export function installOf(home, deployment) {
  if (deployment == null) return null;
  const v = readJson(path.join(stateDir(home, deployment), INSTALL_FILE));
  if (v == null || typeof v !== 'object') return null;
  const text = (/** @type {unknown} */ x) => (typeof x === 'string' && x ? x : null);
  return { id: INSTALL_ID.test(v.id) ? v.id : null, repo: text(v.repo), at: text(v.at), removed: text(v.removed), keep: v.keep === true };
}

/**
 * null keeps every name as it was before #674; RT_INSTALL_ID carries the id into a cloud build, which has no state folder.
 * @param {{ env?: NodeJS.ProcessEnv, home?: string, deployment?: string | null }} [o] @returns {string | null}
 */
export function installId({ env = process.env, home = env.HOME?.trim() || os.homedir(), deployment = deploymentOf(env) } = {}) {
  if (deployment == null) return null;
  const given = env.RT_INSTALL_ID?.trim();
  if (!given) return installOf(home, deployment)?.id ?? null;
  if (!INSTALL_ID.test(given)) throw new ConfigError(`RT_INSTALL_ID is 8 hex digits, not ${JSON.stringify(given.slice(0, 40))}`, 'RT_INSTALL_ID');
  return given;
}

/** The journal rows' `repo` stamp: an install with an id never reads another's rows. @param {string} repo @param {string | null} install */
export const journalRepo = (repo, install) => (install == null ? repo : `${repo}@${install}`);

/** @param {string} name @param {string | null} install */
export const keyed = (name, install) => (install == null ? name : `${name}.${install}`);

/** @param {string} home @param {string} deployment @param {{ repo: string, id?: string | null, now?: Date }} o @returns {string | null} the id */
export function recordInstall(home, deployment, { repo, id = crypto.randomBytes(4).toString('hex'), now = new Date() }) {
  const file = path.join(stateDir(home, deployment), INSTALL_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ id, repo, at: now.toISOString() })}\n`, { mode: 0o600 });
  return id;
}

/**
 * The uninstall's mark, so the next install under the name starts clean (#674), or, `keep`, offers to carry on with its records
 * (#1982), bound to the repository an install from before #674 never recorded.
 * @param {string} home @param {string} deployment @param {Date} [now] @param {{ repo: string | null } | null} [keep]
 */
export function markRemoved(home, deployment, now = new Date(), keep = null) {
  const file = path.join(stateDir(home, deployment), INSTALL_FILE);
  if (!fs.existsSync(path.dirname(file))) return;
  const was = installOf(home, deployment);
  fs.writeFileSync(file, `${JSON.stringify({ id: was?.id ?? null, repo: was?.repo ?? keep?.repo ?? null, at: was?.at ?? null, removed: now.toISOString(), ...(keep ? { keep: true } : {}) })}\n`, { mode: 0o600 });
}

/**
 * Why the state under the name is another install's, or null: none there, or this install's own.
 * @param {string} home @param {string} deployment @param {{ repo: string, named: boolean }} o  named: the checkout's settings name this deployment already
 * @returns {string | null}
 */
export function otherInstall(home, deployment, { repo, named: own }) {
  const dir = stateDir(home, deployment);
  if (!fs.existsSync(dir) || !fs.readdirSync(dir).length) return null;
  const was = installOf(home, deployment);
  if (was?.removed) return `an installation removed on ${was.removed.slice(0, 10)}`;
  if (was?.repo && was.repo.toLowerCase() !== repo.toLowerCase()) return `an installation of ${was.repo}`;
  return own ? null : 'an installation this checkout does not name';
}

/** @typedef {{ version: string, names: string[], was: string[] }} Pending what the target's `settings.mjs --names` printed */

/** @param {string} home @param {string | null} deployment @param {Pending} pending */
export function writePendingNames(home, deployment, pending) {
  const file = path.join(stateDir(home, deployment), PENDING_NAMES);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(pending)}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return file;
}

/** Removes the pending file, or with `reached` only once that version is its own or later. @param {string} home @param {string | null} deployment @param {string | null} [reached] @returns {boolean} */
export function clearPendingNames(home, deployment, reached = null) {
  const file = path.join(stateDir(home, deployment), PENDING_NAMES);
  const version = readJson(file)?.version;
  if (!fs.existsSync(file) || (reached != null && typeof version === 'string' && isNewer(version, reached))) return false;
  fs.rmSync(refuseRealHome(file), { force: true });
  return true;
}

/** Each train's conductor worktree is `<this>/<train>`, on origin/main: #432 @param {string} [home] @param {string | null} [deployment] */
export const conductorsDir = (home = os.homedir(), deployment = deploymentOf()) => path.join(stateDir(home, deployment), 'conductors');

/** The system's names in the old root; every other name there is gstack's own. */
export const OWN_STATE = /^(?:(?:heartbeat|lanes|doorbell)-\d+\.json|doorbell-\d+\.(?:owner|read)\.json|dispatch-(?:lock|paused|state)\.json|dispatch-(?:tick|pause)\.lock|health\.json|activation\.(?:lock|json)|host-clock\.json|host-sleeps\.jsonl|train-(?:signal|inputs)\.json|snapshot\.json|session-hook-held\.json|pending-names\.json|update-migrations(?:\.left)?\.json|journal-pull\.json|obsolete\.json|usage-cache\.json|release\.lock\.json|release-[a-z0-9._-]+-[0-9a-f]{16}\.lock(?:\.json)?|release-fetch\.json|upgrade\.lock|upgrade(?:-run)?\.log|(?:journal|state|leases)\.db(?:-wal|-shm)?|gate-waits|lane-briefs|conductors|deployments)$/;

/**
 * The installed code that writes the state: each dispatch.sh the crontab runs, each watchdog copy.
 * @param {string} home @param {string} crontab @returns {string[]}
 */
export function stateWriters(home, crontab) {
  // Loaded here, not imported: the reviewer's image copies lib/ alone, and this file loads there (#2127).
  /** @type {typeof import('../train/watch/schedule-line.mjs')} */
  const { readScheduleLine } = createRequire(import.meta.url)('../train/watch/schedule-line.mjs');
  const dispatchers = crontab.split('\n').flatMap((line) => {
    const r = readScheduleLine(line);
    return r && 'script' in r ? [r.script] : [];
  });
  // The old folder too while it is no link to the new one (#494).
  const libs = [MACHINE_NAMES, OLD_MACHINE_NAMES].map((n) => path.join(home, '.local', 'lib', n.dir)).filter((lib, i) => fs.existsSync(lib) && !(i && fs.lstatSync(lib).isSymbolicLink()));
  const copies = libs.flatMap((lib) => [lib, ...fs.readdirSync(lib, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(lib, e.name))]);
  return [...dispatchers, ...copies.map((dir) => path.join(dir, 'watchdog.mjs'))].filter((f) => fs.existsSync(f));
}

const DISPATCH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'train', 'dispatch.mjs');
/** @param {string} home */
function crontabOf(home) {
  if (platformOf() !== 'darwin') return String(spawnSync('crontab', ['-l'], { encoding: 'utf8' }).stdout ?? '');
  const r = spawnSync(process.execPath, [DISPATCH, '--schedule'], { encoding: 'utf8', env: { ...process.env, HOME: home } });
  if (r.status !== 0) throw new Error(`the dispatcher's LaunchAgents could not be read (${String(r.stdout || r.stderr).trim().split('\n')[0]})`);
  return r.stdout;
}

export const holdLock = tryHold;

/** @param {string} home */
export const activationLock = (home) => path.join(stateRoot(home), 'activation.lock');
/** The machine's one `rt upgrade` at a time (#2675). @param {string} home */
export const upgradeLock = (home) => path.join(stateRoot(home), 'upgrade.lock');
/** The activation controller's record (#933): the release this deployment activated last. @param {string} home @param {string | null} deployment */
export const activationFile = (home, deployment) => path.join(stateDir(home, deployment), 'activation.json');

/** @typedef {{ caller: string, deployment: string | null, pid: number, since: string, gone: boolean }} Holder */

/** The script and its first flag, the caller a holder's note names where it gives none. @param {string[]} [argv] */
const commandOf = (argv = process.argv) => [path.basename(argv[1] ?? 'node'), ...argv.slice(2, 3)].join(' ');

/** @returns {string | null} */
const ownDeployment = () => {
  try {
    return deploymentOf();
  } catch {
    return null;
  }
};

/** #1163: who holds activation.lock, by the note its holder wrote into it; null where none is there. @param {string} home @param {(pid: number) => boolean} [alive] @returns {Holder | null} */
export function activationHolder(home, alive) {
  const n = noteOf(activationLock(home), alive);
  if (!n) return null;
  const text = (/** @type {unknown} */ v, /** @type {string | null} */ or) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : or);
  return { caller: String(text(n.caller, 'a holder')), deployment: text(n.deployment, null), pid: n.pid, since: String(text(n.since, 'an unknown time')), gone: n.gone };
}

/** The words a caller refused the lock adds; rt-version.mjs's waitsOf reads them back from a tick's line. @param {Holder | null} h */
export function heldBy(h) {
  if (!h) return 'its holder left no note (a release before #1163, or one taking the lock this instant)';
  const who = `${h.caller}${h.deployment ? ` of ${h.deployment}` : ''} (pid ${h.pid})`;
  return h.gone ? `its note names ${who}, which has ended: its holder is unnamed` : `held by ${who} since ${h.since}`;
}

/** @param {number} fd @param {{ caller: string, deployment?: string | null, now?: Date }} o */
export const markActivation = (fd, { caller, deployment = null, now = new Date() }) => markHeld(fd, { caller, deployment, since: now.toISOString() });

/**
 * #933: the machine's one activation at a time, which every installer of the shared units, hook and pointers holds too;
 * `held`: its caller owns it already, so nothing is taken twice. Null while another holds it. Where flock cannot run no
 * activation can either, so the installer goes on as before. Its note names `caller` (#1163).
 * @param {{ home: string, held?: boolean, caller?: string }} o @returns {{ release: () => void } | null}
 */
export function holdActivation({ home, held = false, caller = commandOf() }) {
  const none = { release: () => {} };
  if (held) return none;
  const file = activationLock(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let fd;
  try {
    fd = holdLock(file);
  } catch {
    return none;
  }
  if (fd == null) return null;
  markActivation(fd, { caller, deployment: ownDeployment() });
  return { release: () => letGo(fd) };
}

/** @param {string} dir */
export const tickLock = (dir) => path.join(dir, 'dispatch-tick.lock');
/** @param {string} dir */
export const trainLock = (dir) => path.join(dir, 'dispatch-lock.json');
/** Held shared by each release, exclusively by one older than #2824. @param {string} root */
export const releaseLock = (root) => path.join(root, 'release.lock');

export const NOT_KNOWN = 'whether a tick or a release runs is not known (flock could not run)';

/** Never makes the file: a new mark in ~/.gstack would move the root. @param {string} file @returns {boolean | null} null: flock could not run */
function isHeld(file) {
  if (!fs.existsSync(file)) return false;
  let fd;
  try {
    fd = holdLock(file);
  } catch {
    return null;
  }
  if (fd == null) return true;
  fs.closeSync(fd);
  return false;
}

/** This deployment's tick and train, where dispatch.sh keeps them, and the machine's release. @param {{ home?: string, deployment?: string | null, env?: NodeJS.ProcessEnv }} [o] @returns {string[]} empty: nothing runs */
export function whatRuns({ home = os.homedir(), env = process.env, deployment = deploymentOf(env) } = {}) {
  const dir = env.DISPATCH_STATE_DIR || stateDir(home, deployment);
  const release = releaseLock(stateRoot(home));
  const [tick, released] = [isHeld(tickLock(dir)), isHeld(release)];
  const reasons = [];
  if (tick) reasons.push(`a dispatcher's tick runs: it holds ${tickLock(dir)}`);
  if (fs.existsSync(trainLock(dir))) {
    const lock = readJson(trainLock(dir));
    reasons.push(`train #${lock?.train ?? '?'} runs, since ${lock?.startedAt ?? 'an unknown time'} (${trainLock(dir)}; dispatch.sh --status shows whether it is stale)`);
  }
  if (released) reasons.push(`a release runs: it holds ${release}`);
  if (tick === null || released === null) reasons.push(NOT_KNOWN);
  return reasons;
}

/**
 * Leaves a link at each old name, so an older checkout finds the same files; the lock moves last, as one inode: rt#110
 * @param {string} [home]
 * @param {{ crontab?: string }} [o]
 * @returns {string[]} the names moved
 */
export function moveState(home = os.homedir(), { crontab = undefined } = {}) {
  const [from, to] = [path.join(home, LEGACY_HOME), path.join(home, STATE_HOME)];
  const lock = releaseLock(from);
  if (stateRoot(home) !== from) return [];
  refuseRealHome(from);
  // A write by rename or unlink replaces a link left at an old name, so no older writer may run after the move: rt#163
  const older = stateWriters(home, crontab ?? crontabOf(home)).filter((f) => !fs.readFileSync(f, 'utf8').includes(STATE_HOME));
  if (older.length) throw new Error(`older than the move, its writes would split the state: ${older.join(', ')}; move each deployment's main to a system that has --move-state (its dispatcher's worktree follows) and reinstall each watchdog from it, then run --move-state again`);
  const deployments = path.join(from, DEPLOYMENTS_DIR);
  const theirs = fs.existsSync(deployments) ? fs.readdirSync(deployments, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(deployments, e.name)) : [];
  /** @type {number[]} */
  const held = [];
  try {
    for (const tick of [from, ...theirs].map(tickLock)) {
      const fd = holdLock(tick);
      if (fd == null) throw new Error(`a dispatcher's tick holds ${tick}: move the state when it ends`);
      held.push(fd);
    }
    const running = [from, ...theirs].map(trainLock).find((f) => fs.existsSync(f));
    if (running) throw new Error(`a train is running (${running}): move the state when no deployment on this machine runs one`);
    const fd = holdLock(lock);
    if (fd == null) throw new Error(`a release holds ${lock}: move the state when none runs`);
    held.push(fd);
    return moveHeld(from, to, lock);
  } finally {
    for (const fd of held) fs.closeSync(fd);
  }
}

/** @param {string} from @param {string} to @param {string} lock */
function moveHeld(from, to, lock) {
  const target = path.join(to, 'release.lock');
  if (fs.existsSync(target) && fs.statSync(target).ino !== fs.statSync(lock).ino) throw new Error(`two release locks, ${lock} and ${target}: with no release running, remove ${target}, then run --move-state again`);
  const moved = fs.readdirSync(from).filter((n) => OWN_STATE.test(n) && !fs.lstatSync(path.join(from, n)).isSymbolicLink()).sort();
  const both = moved.find((n) => fs.existsSync(path.join(to, n)));
  if (both) throw new Error(`both ${path.join(from, both)} and ${path.join(to, both)} are there: keep one, then run --move-state again`);
  fs.mkdirSync(to, { recursive: true });
  const dirs = moved.filter((n) => fs.lstatSync(path.join(from, n)).isDirectory());
  for (const name of moved.filter((n) => !dirs.includes(n))) {
    fs.linkSync(path.join(from, name), path.join(to, name));
    relink(path.join(from, name), path.join(to, name));
  }
  if (!fs.existsSync(target)) fs.linkSync(lock, target);
  relink(lock, target);
  // A folder's name is missing between its rename and its link; deployments/ last, so in its gap the root is the new one: rt#163
  for (const name of dirs.sort((a, b) => Number(a === DEPLOYMENTS_DIR) - Number(b === DEPLOYMENTS_DIR))) {
    fs.renameSync(path.join(from, name), path.join(to, name));
    fs.symlinkSync(path.join(to, name), path.join(from, name));
  }
  return [...moved, 'release.lock'];
}

/** @param {string} file @param {string} target */
function relink(file, target) {
  const link = `${file}.${process.pid}`;
  fs.symlinkSync(target, link);
  fs.renameSync(link, file);
}

const USAGE = 'usage: node rational-trains/lib/files.mjs --deployment | --view-name | --install-id | --cache <what> | --move-state | --what-runs';

/** Tells REFUSED from UNREADABLE by `error.variable`, never its words (a hint may name RT_DEPLOYMENT). @param {string[]} argv @param {string} [home] @param {{ crontab?: string }} [o] */
export function main(argv, home = os.homedir(), o = {}) {
  if (argv.length === 1 && argv[0] === '--move-state') {
    try {
      const moved = moveState(home, o);
      console.log(moved.length ? `moved to ${path.join(home, STATE_HOME)}, a link left at each old name: ${moved.join(', ')}` : `nothing to move: the state is in ${stateRoot(home)}`);
      return 0;
    } catch (error) {
      console.error(`files: ${error instanceof Error ? error.message : error}`);
      return 1;
    }
  }
  if (argv.length === 1 && argv[0] === '--what-runs') {
    try {
      const reasons = whatRuns({ home });
      console.log(reasons.length ? reasons.join('\n') : 'nothing runs here: no tick, no train, no release');
      return reasons.length ? 1 : 0;
    } catch (error) {
      console.error(`files: ${error instanceof Error ? error.message.split('\n')[0] : error}`);
      return 1;
    }
  }
  if (argv.length === 2 && argv[0] === '--cache') {
    noticesToStderr();
    try {
      process.stdout.write(`${cacheDir(/** @type {keyof typeof OLD_CACHES} */ (argv[1]))}\n`);
      return 0;
    } catch (error) {
      console.error(`files: ${error instanceof Error ? error.message.split('\n')[0] : error}`);
      return error instanceof ConfigError && error.variable === 'RT_DEPLOYMENT' ? REFUSED : UNREADABLE;
    }
  }
  if (argv.length !== 1 || !['--deployment', '--view-name', '--install-id'].includes(argv[0])) {
    console.error(USAGE);
    return 64;
  }
  noticesToStderr();
  try {
    const deployment = deploymentOf();
    const said = argv[0] === '--view-name' ? viewName({ name: systemNameOf(), deployment }) : argv[0] === '--install-id' ? installId({ home, deployment }) : deployment;
    process.stdout.write(`${said ?? ''}\n`);
    return 0;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    console.error(`files: ${error.message.split('\n')[0]}`);
    return error.variable === 'RT_DEPLOYMENT' ? REFUSED : UNREADABLE;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
