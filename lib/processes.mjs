// @ts-check
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { platformOf, processCwds } from './platform.mjs';

/** @typedef {{ pid: number, cwd: string, args: string }} LiveProcess */
/** @typedef {string | string[]} Argv an exact argument vector, or a line ps flattened, its words split at blanks */

/** @param {boolean} [wide] whole lines, which macOS's ps cuts with no terminal @returns {{ status: number | null, stdout: string }} */
const psRun = (wide = false) => {
  const r = spawnSync('ps', [...(wide ? ['-ww'] : []), '-eo', 'pid=,args='], { encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout ?? '' };
};

/** @param {string} proc @returns {Map<number, Argv> | null} */
function procArgv(proc) {
  let pids;
  try {
    pids = fs.readdirSync(proc).filter((name) => /^\d+$/.test(name));
  } catch {
    return null;
  }
  /** @type {Map<number, Argv>} */
  const found = new Map();
  for (const pid of pids) {
    try {
      const raw = fs.readFileSync(path.join(proc, pid, 'cmdline'), 'utf8');
      if (raw) found.set(Number(pid), raw.replace(/\0$/, '').split('\0'));
    } catch {
      // ended since the listing
    }
  }
  return found;
}

/**
 * Each process's arguments, by pid: Linux's exact vectors, which keep a path's spaces (#727), else ps's lines; null when
 * they could not be read.
 * @param {{ ps?: typeof psRun, proc?: string, platform?: 'linux' | 'darwin', wide?: boolean }} [o] @returns {Map<number, Argv> | null}
 */
export function processArgs({ ps = psRun, proc = '/proc', platform = platformOf(), wide = false } = {}) {
  if (platform === 'linux') return procArgv(proc);
  const r = ps(wide);
  if (r.status !== 0) return null;
  /** @type {Map<number, Argv>} */
  const found = new Map();
  for (const line of r.stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m) found.set(Number(m[1]), m[2]);
  }
  return found;
}

const real = (/** @type {string} */ p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

const inside = (/** @type {string} */ dir, /** @type {string} */ p) => p === dir || p.startsWith(dir + path.sep);

const escaped = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A flattened line naming `dir` or a path in it whole, spaces and all (#727). @param {string} line @param {string} dir */
const mentions = (line, dir) => new RegExp(`(?:^|[\\s='"])${escaped(dir)}(?=$|[\\s/'"])`).test(line);

/**
 * This user's live processes in `dir`: their working directory in it, or an argument naming a path in it (a relative one
 * read against the process's working directory), or, where `cwds` gives its programs (processPlaces), one of them in it.
 * Null when they could not be read, never an empty list then.
 * @param {string} dir
 * @param {{ cwds?: () => { pid: number, cwd: string | null, programs?: string[] }[] | null, args?: () => Map<number, Argv> | null, self?: number }} [o]
 * @returns {LiveProcess[] | null}
 */
export function processesUnder(dir, { cwds = () => processCwds(), args = () => processArgs(), self = process.pid } = {}) {
  let listed;
  let lines;
  try {
    [listed, lines] = [cwds(), args()];
  } catch {
    return null;
  }
  if (!listed || !lines) return null;
  const at = real(dir);
  const dirs = [...new Set([at, path.resolve(dir)])];
  return listed.flatMap(({ pid, cwd: folder, programs }) => {
    const cwd = folder ?? path.sep;
    const argv = lines.get(pid) ?? (programs ? '' : null);
    if (pid === self || argv == null) return [];
    const line = Array.isArray(argv) ? argv.join(' ') : argv;
    const named =
      (Array.isArray(argv) ? argv : argv.split(/\s+/))
        .map((word) => word.replace(/^-[^=/]*=/, ''))
        .some((word) => (word.includes('/') || word === '.' || word === '..') && inside(at, path.resolve(cwd, word))) || dirs.some((d) => mentions(line, d));
    return inside(at, cwd) || named || programs?.some((p) => inside(at, p)) ? [{ pid, cwd, args: line }] : [];
  });
}

/** The doorbell is the process's own program, never a command quoted inside another's prompt (#727). */
const DOORBELL = /^(?:(?:\S*\/)?(?:ba|da|z)?sh\s+|(?:\S*\/)?node\s+)?(?!-)(?:(?!\s-).)*?\bdispatch\.(?:sh|mjs)\s+--doorbell\s+(\d+)\s*$/;

/** The train a dispatcher's doorbell waits for, else null. @param {string} args */
export const doorbellTrain = (args) => {
  const m = DOORBELL.exec(args);
  return m ? Number(m[1]) : null;
};
