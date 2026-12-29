// @ts-check
// node lib/lock.mjs [-n | -w <seconds>] [-s] [-o] [-E <code>] <file> <command> [args...]: flock(1)'s subset, on Linux and macOS.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

import { kernelOf, platformOf } from './platform.mjs';
import { isMainModule } from './settings.mjs';

/** Darwin's fcntl.h values; Node exports neither. */
export const O_SHLOCK = 0x10;
export const O_EXLOCK = 0x20;
const POLL_MS = 200;
/** Each try spawns flock(1) on Linux. */
const SYNC_POLL_MS = 500;
const SIGNALS = /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP']);

/** flock(1) locks the open file it inherits, so the lock stays with `fd` here until it is closed. @param {string} file @param {boolean} shared */
function linuxHold(file, shared) {
  const fd = fs.openSync(file, 'a');
  const r = spawnSync('flock', [...(shared ? ['-s'] : []), '-n', '3'], { stdio: ['ignore', 'ignore', 'pipe', fd] });
  if (r.status === 0) return fd;
  fs.closeSync(fd);
  if (r.error) throw new Error(`flock could not run (${r.error.message}), so whether ${file} is held is not known`);
  return null;
}

/** @param {string} file @param {boolean} shared @param {typeof fs.openSync} open */
function darwinHold(file, shared, open) {
  const { O_CREAT, O_NONBLOCK, O_RDWR } = fs.constants;
  try {
    return open(file, (shared ? O_SHLOCK : O_EXLOCK) | O_NONBLOCK | O_CREAT | O_RDWR, 0o644);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'EAGAIN') return null;
    throw error;
  }
}

/**
 * The fd that holds `file` until it is closed, or null while another holds it; libuv opens it O_CLOEXEC, so no child inherits it.
 * `shared`: beside every other shared holder, never beside an exclusive one (#2824).
 * @param {string} file @param {{ shared?: boolean, kernel?: string, open?: typeof fs.openSync }} [o] @returns {number | null}
 */
export function tryHold(file, { shared = false, kernel = kernelOf(), open = fs.openSync } = {}) {
  return kernel === 'darwin' ? darwinHold(file, shared, open) : linuxHold(file, shared);
}

/** Waits on the event loop, so a signal still reaches its handler. @param {string} file @param {{ waitS?: number, shared?: boolean }} [o] 0 tries once, Infinity waits for ever @returns {Promise<number | null>} */
export async function hold(file, { waitS = 0, shared = false } = {}) {
  const deadline = performance.now() + waitS * 1000; // #1070: the monotonic clock; a wall clock's jump ended the wait early
  for (;;) {
    const fd = tryHold(file, { shared });
    if (fd != null) return fd;
    const left = deadline - performance.now();
    if (left <= 0) return null;
    await new Promise((r) => setTimeout(r, Math.min(POLL_MS, left)));
  }
}

/** hold()'s wait for a caller that cannot await: the thread sleeps between tries. @param {string} file @param {number} waitMs @returns {number | null} */
export function holdWithin(file, waitMs) {
  const deadline = performance.now() + waitMs;
  const nap = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    const fd = tryHold(file);
    if (fd != null) return fd;
    const left = deadline - performance.now();
    if (left <= 0) return null;
    Atomics.wait(nap, 0, 0, Math.min(SYNC_POLL_MS, left));
  }
}

/** @param {string} file @returns {boolean} true: it was free */
export function probe(file) {
  const fd = tryHold(file);
  if (fd == null) return false;
  fs.closeSync(fd);
  return true;
}

/**
 * #1163: the holder's note, written into the held file itself, so a caller refused the lock can name it; no other file
 * to move or remove. Linux's fd appends, which after the truncate is at 0 too. @param {number} fd from tryHold @param {Record<string, unknown>} note
 */
export function markHeld(fd, note) {
  try {
    fs.ftruncateSync(fd, 0);
    fs.writeSync(fd, `${JSON.stringify({ ...note, pid: process.pid })}\n`, 0);
  } catch {
    // A note not written names no holder; the lock holds all the same.
  }
}

/** The note emptied while the lock is still held, so no later holder is read as this one. @param {number} fd */
export function letGo(fd) {
  try {
    fs.ftruncateSync(fd, 0);
  } catch {
    // Its pid ends with it, and a reader then calls the note stale.
  }
  fs.closeSync(fd);
}

/** EPERM is a process another user runs. @param {number} pid */
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM';
  }
}

/** The note in `file`, `gone` once its pid has ended (a SIGKILL empties nothing); null where none is there. @param {string} file @param {(pid: number) => boolean} [alive] @returns {Record<string, unknown> & { pid: number, gone: boolean } | null} */
export function noteOf(file, alive = isRunning) {
  let note;
  try {
    note = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  if (note === null || typeof note !== 'object' || !Number.isInteger(note.pid) || note.pid <= 0) return null;
  return { ...note, gone: !alive(note.pid) };
}

/** @param {'linux' | 'darwin'} [platform] @returns {string[]} */
export const lockCommand = (platform = platformOf()) => (platform === 'darwin' ? [process.execPath, fileURLToPath(import.meta.url)] : ['flock']);

const USAGE = 'usage: node lib/lock.mjs [-n | -w <seconds>] [-s] [-o] [-E <code>] <file> <command> [args...]';

/** @param {string[]} argv @returns {{ waitS: number, shared: boolean, code: number, file: string, command: string, args: string[] } | null} */
function parse(argv) {
  let [waitS, shared, code, i] = [Infinity, false, 1, 0];
  for (; i < argv.length && argv[i].startsWith('-'); i++) {
    const flag = argv[i];
    if (flag === '-n') waitS = 0;
    else if (flag === '-s') shared = true;
    else if (flag === '-o') continue;
    else if (flag === '-w' && /^\d+(?:\.\d+)?$/.test(argv[i + 1] ?? '')) waitS = Number(argv[++i]);
    else if (flag === '-E' && /^\d{1,3}$/.test(argv[i + 1] ?? '') && Number(argv[i + 1]) <= 255) code = Number(argv[++i]);
    else return null;
  }
  const [file, command, ...args] = argv.slice(i);
  return file && command ? { waitS, shared, code, file, command, args } : null;
}

/** flock(1)'s exits: the command's status, 128+n on its signal n, `-E` when not held, 64 usage, 66 no lock file, 69 no command. @param {string[]} argv @returns {Promise<number>} */
async function run(argv) {
  const a = parse(argv);
  if (!a) {
    console.error(USAGE);
    return 64;
  }
  /** @type {import('node:child_process').ChildProcess | null} */
  let child = null;
  for (const signal of SIGNALS) process.on(signal, () => (child ? child.kill(signal) : process.exit(128 + os.constants.signals[signal])));
  let fd;
  try {
    fd = await hold(a.file, { waitS: a.waitS, shared: a.shared });
  } catch (error) {
    console.error(`lock: cannot open lock file ${a.file}: ${error instanceof Error ? error.message : error}`);
    return 66;
  }
  if (fd == null) return a.code;
  return new Promise((resolve) => {
    child = spawn(a.command, a.args, { stdio: 'inherit' });
    child.on('error', (error) => {
      console.error(`lock: failed to execute ${a.command}: ${error.message}`);
      resolve(69);
    });
    child.on('exit', (status, signal) => resolve(status ?? 128 + (signal ? os.constants.signals[signal] : 0)));
  });
}

// No top-level await: lib/gcloud.mjs requires this file (#2258).
if (isMainModule(import.meta.url)) run(process.argv.slice(2)).then((code) => process.exit(code));
