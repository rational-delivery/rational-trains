// @ts-check
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { scrubPosted } from '../cloud-reviewer/lib/scrub.mjs';

/** @param {import('node:child_process').SpawnSyncReturns<string>} r */
export const resultOf = (r) => ({ status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error ? r.error.message : null });

/** A command's result, never thrown: { status, stdout, stderr, error }. @param {string} cmd @param {string[]} args @param {{ input?: string, timeout?: number, env?: Record<string, string> }} [options] */
export function runner(cmd, args, { input, timeout = 120_000, env } = {}) {
  return resultOf(spawnSync(cmd, args, { encoding: 'utf8', input, timeout, ...(env ? { env: { ...process.env, ...env } } : {}), stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 }));
}

/** #2419: /run/user/<uid>/bus where the environment names no bus; {} where none is there. @param {Record<string, string | undefined>} [env] @param {number | undefined} [uid] */
export function userBus(env = process.env, uid = process.getuid?.()) {
  if (env.XDG_RUNTIME_DIR || env.DBUS_SESSION_BUS_ADDRESS || uid == null) return {};
  const dir = `/run/user/${uid}`;
  const bus = `${dir}/bus`;
  return fs.existsSync(bus) ? { XDG_RUNTIME_DIR: dir, DBUS_SESSION_BUS_ADDRESS: `unix:path=${bus}` } : {};
}

/**
 * @template {(cmd: string, args: string[], options?: any) => any} R @param {R} run @param {Record<string, string | undefined>} [env] @returns {R}
 */
export const withUserBus = (run, env = process.env) =>
  /** @type {R} */ ((cmd, args, options = {}) => (cmd === 'systemctl' && args[0] === '--user' ? run(cmd, args, { ...options, env: { ...options.env, ...userBus({ ...env, ...options.env }) } }) : run(cmd, args, options)));

/** @param {{ status?: unknown, stdout?: unknown, stderr?: unknown, error?: unknown }} r */
export const firstLine = (r) => String(r.error || r.stderr || r.stdout || `exit ${r.status}`).trim().split('\n')[0].slice(0, 160) || `exit ${r.status}`;
/** @typedef {{ exit: number | null, signal: string | null, seconds: number, log: string | null, report: string | null, tail: string }} Evidence */

const TAIL_LINES = 40;
const TAIL_CHARS = 6000;

/**
 * A failed check as one shape (#2115): its tail the output's last lines, scrubbed as a posted text is, or why there is none;
 * never empty.
 * @param {{ exit?: number | null, signal?: string | null, seconds: number, log?: string | null, report?: string | null, output?: string | null, timedOut?: boolean, error?: string | null }} o
 * @returns {Evidence}
 */
export function evidenceOf({ exit = null, signal = null, seconds, log = null, report = null, output = '', timedOut = false, error = null }) {
  const lines = scrubPosted(output).trimEnd().split('\n').slice(-TAIL_LINES).join('\n').slice(-TAIL_CHARS);
  const why = error ? `not started: ${error}` : timedOut ? `killed by the time limit after ${seconds} s, no output` : signal ? `killed by ${signal}, no output` : 'no output';
  return { exit: timedOut ? null : exit, signal: timedOut ? null : signal, seconds, log, report, tail: !error && lines.trim() ? lines : why };
}

/** `exit 1 after 312 s; report <url>; log <path>`; a started check with neither exit nor signal was killed by its time limit. @param {Evidence} e */
export function evidenceLine(e) {
  const ended = e.tail.startsWith('not started: ') ? e.tail.split('\n')[0] : e.signal ? `killed by ${e.signal} after ${e.seconds} s` : e.exit == null ? `killed by the time limit after ${e.seconds} s` : `exit ${e.exit} after ${e.seconds} s`;
  return [ended, e.report && `report ${e.report}`, e.log && `log ${e.log}`].filter(Boolean).join('; ');
}

/** @param {unknown} s */
export const quote = (s) => (/^[\w@%+=:,./-]+$/.test(String(s)) ? String(s) : `'${String(s).replace(/'/g, `'\\''`)}'`);

/** @param {string} file */
const sizeOf = (file) => {
  try {
    return fs.statSync(file).size;
  } catch {
    return -1;
  }
};

/** The log once its tee has written its last lines, which it may do just after the command it reads has ended. @param {string} file @param {(ms: number) => void} sleep */
function settledText(file, sleep, tries = 20) {
  for (let i = 0, size = sizeOf(file); i < tries; i += 1) {
    sleep(50);
    const now = sizeOf(file);
    if (now === size) break;
    size = now;
  }
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/**
 * The output on the terminal and in `log` (#2115), exec'd so a time limit's kill lands on the command itself; '' on exit 0,
 * else it throws with its evidence: `killed()`'s error at the time limit.
 * @param {string} cmd @param {string[]} args
 * @param {{ log: string, timeout: number, killSignal: NodeJS.Signals, sleep: (ms: number) => void, killed: () => Error, spawn?: typeof spawnSync }} o
 */
export function teed(cmd, args, { log, timeout, killSignal, sleep, killed, spawn = spawnSync }) {
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.rmSync(log, { force: true });
  const started = Date.now();
  const r = spawn('bash', ['-c', 'exec > >(exec tee -- "$0") 2>&1; exec "$@"', log, cmd, ...args], { stdio: 'inherit', timeout, killSignal });
  if (!r.error && r.status === 0) return '';
  const late = /** @type {NodeJS.ErrnoException | undefined} */ (r.error)?.code === 'ETIMEDOUT';
  const unstarted = r.error && !late ? r.error.message : null;
  const evidence = evidenceOf({ exit: r.status, signal: r.signal, seconds: Math.round((Date.now() - started) / 1000), log, output: unstarted ? '' : settledText(log, sleep), timedOut: late, error: unstarted });
  throw Object.assign(late ? killed() : r.error ?? new Error(`${cmd} exited ${r.status ?? r.signal}`), { evidence });
}
