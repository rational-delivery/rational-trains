// @ts-check
// node lib/platform.mjs --name | --path | --lang: this machine's platform (exit 3 refused), or a scheduled job's PATH or LANG.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REFUSED = 3;

export class PlatformError extends Error {
  /** @param {string} platform */
  constructor(platform) {
    super(`Rational Trains runs on Linux (WSL counts) and macOS, not on ${platform}; on Windows, use WSL`);
    this.name = 'PlatformError';
  }
}

/** RT_PLATFORM_STANDIN, for tests only, said on stderr each time it is read. @param {NodeJS.ProcessEnv} [env] @returns {string} */
export function standIn(env = process.env) {
  const value = env.RT_PLATFORM_STANDIN;
  if (!value) return process.platform;
  process.stderr.write(`${value} (RT_PLATFORM_STANDIN: stood in)\n`);
  return value;
}

/** @param {string} [p] @returns {'linux' | 'darwin'} */
export function platformOf(p = standIn()) {
  if (p === 'linux' || p === 'darwin') return p;
  throw new PlatformError(p);
}

/** The real kernel, never stood in: the lock's primitive reads it, so a stood-in darwin runs over Linux's lock, and the status line's mark (#1854). */
export const kernelOf = () => process.platform;

/** @param {{ read?: (file: string) => string }} [o] */
export function isWsl({ read = (file) => fs.readFileSync(file, 'utf8') } = {}) {
  try {
    return /microsoft/i.test(read('/proc/sys/kernel/osrelease'));
  } catch {
    return false;
  }
}

/** @typedef {{ pid: number, cwd: string }} ProcessCwd */
/** @typedef {(args: string[]) => { status: number | null, stdout: string }} Lsof */

/** Null for another user's process, or one that ended. @param {string} link */
const readableLink = (link) => {
  try {
    return fs.readlinkSync(link);
  } catch {
    return null;
  }
};

/** @param {string} cmd @returns {Lsof} */
const listBy = (cmd) => (args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout ?? '' };
};
const lsofRun = listBy('lsof');

/** @param {string} proc @returns {string[] | null} */
const pidsIn = (proc) => {
  try {
    return fs.readdirSync(proc).filter((name) => /^\d+$/.test(name));
  } catch {
    return null;
  }
};

/**
 * This user's processes' working directories (/proc, or lsof on macOS); null unless the read saw its own process too.
 * @param {{ platform?: 'linux' | 'darwin', proc?: string, lsof?: Lsof, self?: number }} [o]
 * @returns {ProcessCwd[] | null}
 */
export function processCwds({ platform = platformOf(), proc = '/proc', lsof = lsofRun, self = process.pid } = {}) {
  /** @type {ProcessCwd[]} */
  const found = [];
  if (platform === 'linux') {
    const pids = pidsIn(proc);
    if (!pids) return null;
    for (const pid of pids) {
      const cwd = readableLink(path.join(proc, pid, 'cwd'));
      if (cwd) found.push({ pid: Number(pid), cwd });
    }
  } else {
    const r = lsof(['-a', '-d', 'cwd', '-Fn']);
    if (r.status !== 0) return null;
    let pid = null;
    for (const line of r.stdout.split('\n')) {
      if (line.startsWith('p')) pid = Number(line.slice(1));
      else if (line.startsWith('n') && pid != null) found.push({ pid, cwd: line.slice(1) });
    }
  }
  return found.some((p) => p.pid === self) ? found : null;
}

/**
 * @typedef {{ pid: number, own: boolean, cwd: string | null, programs: string[] }} ProcessPlace
 *   own: this user's; cwd: null where the system does not let this user read the process; programs: its executable, on macOS its libraries too
 */

/** None for one that ended, a zombie or a kernel thread. @param {string} proc @param {string} pid @param {number | undefined} uid @returns {ProcessPlace[]} */
function placeOf(proc, pid, uid) {
  const dir = path.join(proc, pid);
  let own = false;
  try {
    own = fs.statSync(dir).uid === uid;
    return [{ pid: Number(pid), own, cwd: fs.readlinkSync(path.join(dir, 'cwd')), programs: [fs.readlinkSync(path.join(dir, 'exe'))] }];
  } catch (error) {
    const gone = ['ENOENT', 'ESRCH'].includes(String(/** @type {NodeJS.ErrnoException} */ (error).code));
    return gone ? [] : [{ pid: Number(pid), own, cwd: null, programs: [] }];
  }
}

/** macOS's: each process ps lists, with what lsof says of it. @param {Lsof} lsof @param {Lsof} ps @param {number | undefined} uid @returns {ProcessPlace[] | null} */
function darwinPlaces(lsof, ps, uid) {
  const [listed, files] = [ps(['-A', '-o', 'pid=,uid=,stat=']), lsof(['-d', 'cwd,txt', '-Fpfn'])];
  if (listed.status !== 0 || files.status !== 0) return null;
  /** @type {Map<number, ProcessPlace>} */
  const found = new Map();
  for (const line of listed.stdout.split('\n')) {
    const [, pid, owner, stat] = /^\s*(\d+)\s+(\d+)\s+(\S+)/.exec(line) ?? [];
    if (pid && !stat.startsWith('Z')) found.set(Number(pid), { pid: Number(pid), own: Number(owner) === uid, cwd: null, programs: [] });
  }
  let [pid, kind] = [0, ''];
  for (const line of files.stdout.split('\n')) {
    const text = line.slice(1);
    if (line.startsWith('p')) pid = Number(text);
    else if (line.startsWith('f')) kind = text;
    else if (line.startsWith('n')) {
      const p = found.get(pid) ?? { pid, own: true, cwd: null, programs: [] };
      if (kind === 'cwd') p.cwd = text;
      else p.programs.push(text);
      found.set(pid, p);
    }
  }
  return [...found.values()];
}

/**
 * Every process with its working directory and its program (#2679), the ones this user may not read among them; null unless the
 * read saw its own process too. A script's path is in its arguments: lib/processes.mjs.
 * @param {{ platform?: 'linux' | 'darwin', proc?: string, lsof?: Lsof, ps?: Lsof, self?: number, uid?: number }} [o]
 * @returns {ProcessPlace[] | null}
 */
export function processPlaces({ platform = platformOf(), proc = '/proc', lsof = lsofRun, ps = listBy('ps'), self = process.pid, uid = process.getuid?.() } = {}) {
  const found = platform === 'linux' ? (pidsIn(proc)?.flatMap((pid) => placeOf(proc, pid, uid)) ?? null) : darwinPlaces(lsof, ps, uid);
  return found?.some((p) => p.pid === self && p.cwd !== null) ? found : null;
}

/** A runtime bin/install.sh laid, beside its link to the newest installed release's (#2671): its bin folder, or the node in it. */
const RUNTIME = /^(.*\/rational-trains)\/runtimes\/node-[^/]+(\/bin(?:\/node)?)$/;

/** The folder of the Node the installer's link names, null where none is laid (#2671). @param {string} [home] @param {(file: string) => boolean} [exists] */
export function linkedNodeDir(home = os.homedir(), exists = fs.existsSync) {
  const dir = path.join(home, '.local', 'share', 'rational-trains', 'node', 'bin');
  return exists(path.join(dir, 'node')) ? dir : null;
}

/** A place in an installed runtime by the link's name, which outlives that runtime; any other place, or one with no link beside it, as it is. @param {string} place */
function lasting(place) {
  const [, data, rest] = RUNTIME.exec(place) ?? [];
  return data && fs.existsSync(path.join(data, 'node', 'bin', 'node')) ? path.join(data, 'node', rest) : place;
}

/** The Node that a file which outlives this run names (#2671). @param {string} [node] */
export const nodeCommand = (node = process.execPath) => lasting(node);

/** A PATH written into such a file. @param {string} PATH */
export const lastingPath = (PATH) => PATH.split(':').map(lasting).join(':');

const HOMEBREW = '/opt/homebrew/bin';

/**
 * A scheduled job's PATH and LANG, as train/dispatch.sh builds its own; with no installed Node, Linux's are byte for byte the dispatcher's before macOS.
 * @param {{ home?: string, platform?: 'linux' | 'darwin', node?: string, exists?: (file: string) => boolean, linked?: string | null }} [o]  linked: the installed Node's folder
 */
export function jobEnv({ home = os.homedir(), platform = platformOf(), node = nodeCommand(), exists = fs.existsSync, linked = linkedNodeDir(home, exists) } = {}) {
  const own = [path.join(home, '.local', 'bin'), ...(linked ? [linked] : [])];
  if (platform === 'linux') return { PATH: [...own, '/usr/local/bin', '/usr/bin', '/bin'].join(':'), LANG: 'C.UTF-8' };
  const dirs = [...own, path.dirname(node), ...(exists(HOMEBREW) ? [HOMEBREW] : []), '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  return { PATH: [...new Set(dirs)].join(':'), LANG: 'en_US.UTF-8' };
}

/** A path under the home as `~/…`, a Windows user's folder as `<user>`, so no user name is printed. @param {string} file @param {string} home */
export const tilde = (file, home) => (file === home || file.startsWith(`${home}/`) ? `~${file.slice(home.length)}` : file).replace(/^(\/mnt\/[a-z]\/Users\/)[^/]+/i, '$1<user>');

/** Where the shell's PATH, or `dirs`, finds a command; '' for nowhere. @param {{ run: (cmd: string, args: string[]) => { stdout: string } }} io @param {string} name @param {string} [dirs] */
export const where = (io, name, dirs) => (dirs ? io.run('sh', ['-c', 'PATH=$1; command -v "$2"', 'sh', dirs, name]) : io.run('sh', ['-c', 'command -v "$1"', 'sh', name])).stdout.trim();

/** @param {string[]} argv @returns {number} */
function main(argv) {
  const asked = argv.length === 1 ? argv[0] : '';
  if (!['--name', '--path', '--lang'].includes(asked)) {
    console.error('usage: node lib/platform.mjs --name | --path | --lang');
    return 64;
  }
  let platform;
  try {
    platform = platformOf();
  } catch (error) {
    if (!(error instanceof PlatformError)) throw error;
    console.error(`platform: ${error.message}`);
    return REFUSED;
  }
  if (asked === '--name') console.log(platform);
  else console.log(jobEnv({ platform })[asked === '--path' ? 'PATH' : 'LANG']);
  return 0;
}

/** Not lib/settings.mjs's isMainModule: the status line imports this file, and lib/settings.mjs asks git on load (#766, #1854). */
const entry = process.argv[1] && fs.existsSync(process.argv[1]) ? fs.realpathSync(process.argv[1]) : null;
if (entry === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
