#!/usr/bin/env node
// @ts-check
// node rational-trains/train/wait-for.mjs (--pid <n> [--result <record> --run-id <id>] | --file <path> [--grows] | --line <text> --in <log> | --pr <n> --check <name> [--repo <owner/name>]) (--timeout <duration> [--every <duration>] [--train <T>] | --train <T> --answered)
// node rational-trains/train/wait-for.mjs --launch <record> -- <command> [args]
// Exit 0 its event, 2 the check ended failing, 5 the check was not run, 3 nothing to wait on, 124 its timeout or RT_WAIT_CEILING_MIN, 64 usage, 1 an error;
// with --result, the run's recorded status, or 4 when its record is missing, incomplete or another run's (#2198).
// With --train, the wait is kept in the deployment's waits.json until its event, nothing to wait on or --answered (#2106).
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { parseArgs } from 'node:util';

import { current } from '../ci/ci-status.mjs';
import { chosenHost, portsAt, portsOf, productRepo, valueOf } from '../lib/code-host/hosts.mjs';
import { isMain, runMain } from '../lib/main.mjs';
import { deploymentOf, stateDir } from '../lib/files.mjs';
import { hold } from '../lib/lock.mjs';
import { loadSettings, parseRemote } from '../lib/settings.mjs';
import { durationOf, pollUntil, running, TIMED_OUT } from '../lib/supervise.mjs';
import { ghWithin } from './gh-bounded.mjs';

export const EXIT = Object.freeze({ event: 0, error: 1, failed: 2, missing: 3, unknown: 4, notRun: 5, usage: 64, timeout: TIMED_OUT });
const EVERY_MS = Object.freeze({ pid: 2000, file: 2000, line: 2000, pr: 30_000 });
const PASSED = new Set(['neutral', 'skipped']);
const NOT_RUN = 'not run';

/** @typedef {{ kind: 'pid', pid: number, result?: string, runId?: string } | { kind: 'file', file: string, grows: boolean } | { kind: 'line', text: string, log: string } | { kind: 'pr', pr: number, check: string, repo?: string }} Target */
/** @typedef {import('../ci/ci-status.mjs').HostCheck} HostCheck */

/** @param {Target} t */
const whatOf = (t) => (t.kind === 'pid' ? `pid ${t.pid}${t.runId ? ` (run ${t.runId})` : ''}` : t.kind === 'file' ? `file ${t.file}${t.grows ? ' to grow' : ''}` : t.kind === 'line' ? `the line ${JSON.stringify(t.text.slice(0, 80))} in ${t.log}` : `check ${JSON.stringify(t.check)} on PR #${t.pr}`);

/** @param {number} ms */
const spoken = (ms) => (ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60_000)}m${Math.round((ms % 60_000) / 1000)}s`);

/** A run's end, null while it runs; NEUTRAL and SKIPPED pass. @param {HostCheck} c @returns {'passed' | 'failed' | 'not run' | null} */
const endOf = (c) => (c.state === 'pending' ? null : c.state === NOT_RUN ? NOT_RUN : c.state === 'passed' || PASSED.has(c.conclusion) ? 'passed' : 'failed');

/**
 * The named check's end, or null while it has not reported or one of its runs that stand still runs; one not run says
 * why, as the shared reader gives it (#2155).
 * @param {HostCheck[] | null} checks @param {string} name @returns {string | null}
 */
export function checkState(checks, name) {
  const runs = current((checks ?? []).filter((c) => c.name === name));
  if (!runs.length) return null;
  const ends = runs.map(endOf);
  if (ends.includes(null)) return null;
  if (ends.includes('failed')) return 'failed';
  const unrun = runs.filter((c) => endOf(c) === NOT_RUN).map((c) => c.conclusion);
  return unrun.length ? `${NOT_RUN} (${[...new Set(unrun)].join(', ')})` : 'passed';
}

/** @param {unknown} end */
const exitOf = (end) => (end === 'failed' ? EXIT.failed : String(end).startsWith(NOT_RUN) ? EXIT.notRun : EXIT.event);

const OUT_OF_TIME = Symbol('out of time');

/** The product's ports, or those of another repository of its host. @param {string | undefined} repo owner/name @param {import('../lib/code-host/hosts.mjs').Runners} runners */
const portsFor = (repo, runners) => (repo ? portsAt(chosenHost(loadSettings()), repo, runners) : portsOf(productRepo(), runners));

/**
 * The PR head's checks with their run, attempt and job (#1823), or null once the time left runs out: every read is
 * bounded by it, and none starts past it (PR #1612's C2, PR #1891's C1).
 * @param {{ pr: number, repo?: string }} t @param {number} leftMs @param {ReturnType<typeof ghWithin>} [text] @returns {HostCheck[] | null}
 */
export function checksOf({ pr, repo }, leftMs, text) {
  const until = Date.now() + leftMs;
  const bounded = ghWithin(leftMs, { gh: text });
  const { codeHost, ci } = portsFor(repo, {
    gh: (args, input, opts) => {
      const left = Math.min(60_000, until - Date.now());
      if (left <= 0) throw OUT_OF_TIME;
      return bounded(args, input, { ...opts, waits: [], timeout: left });
    },
  });
  try {
    return valueOf(ci.checks(valueOf(codeHost.field(pr, 'head'))));
  } catch (error) {
    if (error === OUT_OF_TIME) return null;
    throw error;
  }
}

/**
 * The check's end; a PR the first read cannot read is nothing to wait on, a later failed read is waited past.
 * @param {{ pr: number, repo?: string, check: string }} t @param {typeof checksOf} checks
 * @returns {(leftMs: number) => string | { unreadable: string } | null}
 */
function checkOn(t, checks) {
  let read = false;
  return (leftMs) => {
    try {
      const state = checkState(checks(t, leftMs), t.check);
      read = true;
      return state;
    } catch (error) {
      const why = /** @type {any} */ (error)?.stderr || /** @type {any} */ (error)?.message || error;
      return read ? null : { unreadable: `PR #${t.pr} cannot be read (${String(why).split('\n')[0].slice(0, 160)})` };
    }
  };
}

/** @param {string} log @param {string} text @returns {() => 'printed' | null} */
function lineIn(log, text) {
  let offset = 0;
  let carry = '';
  let decoder = new StringDecoder('utf8');
  return () => {
    let fd;
    try {
      fd = fs.openSync(log, 'r');
    } catch {
      return null;
    }
    try {
      const size = fs.fstatSync(fd).size;
      if (size < offset) [offset, carry, decoder] = [0, '', new StringDecoder('utf8')];
      const buf = Buffer.alloc(Math.min(1 << 20, Math.max(0, size - offset)));
      while (offset < size) {
        const n = fs.readSync(fd, buf, 0, Math.min(buf.length, size - offset), offset);
        if (n <= 0) break;
        offset += n;
        const seen = carry + decoder.write(buf.subarray(0, n));
        if (seen.includes(text)) return 'printed';
        carry = text.length > 1 ? seen.slice(1 - text.length) : '';
      }
      return null;
    } finally {
      fs.closeSync(fd);
    }
  };
}

const KEPT_CHARS = 64 * 1024;
const QUOTED_LINES = 3;

/** The launcher's record of this run, or why it is none: only a record of this pid and run id, with a whole status, is its result. @param {{ pid: number, result: string, runId: string }} t @returns {{ exitCode: number, signal: string | null, stdout: string, stderr: string } | { none: string }} */
function recordOf({ pid, result, runId }) {
  let r;
  try {
    r = JSON.parse(fs.readFileSync(result, 'utf8'));
  } catch (error) {
    return { none: /** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT' ? `no completion record at ${result}` : `its completion record ${result} is unreadable` };
  }
  if (r?.pid !== pid || r?.runId !== runId) return { none: `its completion record ${result} is another run's (a mismatch)` };
  if (!Number.isInteger(r.exitCode) || typeof r.stdout !== 'string' || typeof r.stderr !== 'string') return { none: `its completion record ${result} is incomplete` };
  return r;
}

/** The last lines each stream printed, so the result is read in its own words. @param {{ stdout: string, stderr: string }} r */
const quoteOf = (r) =>
  [r.stderr, r.stdout]
    .flatMap((text) => text.split('\n').map((l) => l.trim()).filter(Boolean).slice(-QUOTED_LINES))
    .map((l) => l.slice(0, 300))
    .join(' | ') || '(it printed nothing)';

/**
 * A launched run to its recorded end: the record, never the pid's absence, is its result; a pid that ended with no
 * record of its own after a few polls is an unknown result, never a success (#2198).
 * @param {{ kind: 'pid', pid: number, result: string, runId: string }} t @param {{ timeoutMs: number, everyMs: number, capped: boolean }} o
 * @returns {Promise<{ exit: number, line: string, ended?: boolean }>}
 */
async function recordedEnd(t, { timeoutMs, everyMs, capped }) {
  const settleMs = Math.max(500, 3 * everyMs);
  let endedAt = 0;
  /** @type {string} */
  let why = '';
  const r = await pollUntil(() => {
    const rec = recordOf(t);
    if (!('none' in rec)) return rec;
    why = rec.none;
    if (running(t.pid)) return null;
    endedAt ||= Date.now();
    return Date.now() - endedAt >= settleMs ? rec : null;
  }, { timeoutMs, everyMs });
  const what = whatOf(t);
  if (r.timedOut) return { exit: EXIT.timeout, line: `wait-for: timed out after ${spoken(r.ms)}${capped ? ' (RT_WAIT_CEILING_MIN)' : ''} waiting for ${what}${endedAt ? `, which ended: ${why}` : ''}` };
  const rec = /** @type {ReturnType<typeof recordOf>} */ (r.value);
  if ('none' in rec) return { exit: EXIT.unknown, ended: true, line: `wait-for: ${what}: ended, its result unknown: ${rec.none}` };
  return { exit: rec.exitCode, ended: true, line: `wait-for: ${what}: exited ${rec.exitCode}${rec.signal ? ` (${rec.signal})` : ''} after ${spoken(r.ms)}: ${quoteOf(rec)}` };
}

/**
 * One wait to its end: its event, its timeout, or a target that cannot be.
 * @param {Target} t @param {{ timeoutMs: number, everyMs?: number, capped?: boolean, checks?: (t: { pr: number, repo?: string }, leftMs: number) => HostCheck[] | null }} o
 * @returns {Promise<{ exit: number, line: string, ended?: boolean }>}
 */
export async function waitFor(t, { timeoutMs, everyMs = EVERY_MS[t.kind], capped = false, checks = checksOf }) {
  const what = whatOf(t);
  /** @type {(leftMs: number) => string | { unreadable: string } | null} */
  let probe;
  if (t.kind === 'pid' && t.result && t.runId) return recordedEnd({ ...t, result: t.result, runId: t.runId }, { timeoutMs, everyMs, capped });
  if (t.kind === 'pid') {
    if (!running(t.pid)) return { exit: EXIT.missing, line: `wait-for: nothing to wait on: pid ${t.pid} is not running` };
    probe = () => (running(t.pid) ? null : 'ended');
  } else if (t.kind === 'file') {
    const sizeOf = () => fs.statSync(t.file, { throwIfNoEntry: false })?.size;
    const from = sizeOf() ?? 0;
    probe = () => {
      const size = sizeOf();
      return size == null ? null : !t.grows ? 'exists' : size > from ? 'grew' : null;
    };
  } else if (t.kind === 'line') {
    probe = lineIn(t.log, t.text);
  } else {
    probe = checkOn(t, checks);
  }
  const r = await pollUntil(probe, { timeoutMs, everyMs });
  if (typeof r.value === 'object' && r.value) return { exit: EXIT.missing, line: `wait-for: nothing to wait on: ${r.value.unreadable}` };
  if (r.timedOut) return { exit: EXIT.timeout, line: `wait-for: timed out after ${spoken(r.ms)}${capped ? ' (RT_WAIT_CEILING_MIN)' : ''} waiting for ${what}` };
  return { exit: exitOf(r.value), line: `wait-for: ${what}: ${String(r.value)} after ${spoken(r.ms)}` };
}

/** @typedef {{ stdout: NodeJS.WritableStream, stderr: NodeJS.WritableStream }} Streams */

/** @typedef {import('node:child_process').ChildProcessByStdio<null, import('node:stream').Readable, import('node:stream').Readable>} Run */

/** The child's output passed through to `streams`, the tail of each stream kept. @param {Run} child @param {Streams} streams */
function passThrough(child, streams) {
  const tail = { stdout: '', stderr: '' };
  for (const name of /** @type {const} */ (['stdout', 'stderr'])) {
    let open = true;
    // A reader that closed (EPIPE) ends the pass-through, never the record (#2198 C1).
    streams[name].on('error', () => {
      open = false;
    });
    child[name].setEncoding('utf8').on('data', (text) => {
      if (open) streams[name].write(text);
      tail[name] = (tail[name] + text).slice(-KEPT_CHARS);
    });
  }
  return tail;
}

/** The run's status and signal at its close, or 127 when it never started. @param {Run} child @param {{ stderr: string }} tail @returns {Promise<[number, NodeJS.Signals | null]>} */
const endOfRun = (child, tail) =>
  new Promise((resolve) => {
    child.on('error', (error) => {
      tail.stderr += `${error.message}\n`;
      resolve([127, null]);
    });
    child.on('close', (c, s) => resolve([c ?? 128 + (s ? os.constants.signals[s] : 0), s]));
  });

/**
 * The launcher (#2198): it owns the run, passes its output through, and on the run's close writes its record, its
 * status and the tail of each stream, by an atomic rename; a record left by an earlier run is removed first.
 * @param {string} given @param {string[]} command @param {{ print?: (line: string) => void, streams?: Streams }} [o] @returns {Promise<number>} the run's status
 */
export async function launch(given, [file, ...args], { print = (line) => void process.stderr.write(`${line}\n`), streams = process } = {}) {
  const record = path.resolve(given);
  fs.mkdirSync(path.dirname(record), { recursive: true });
  fs.rmSync(record, { force: true });
  const runId = crypto.randomUUID();
  const child = spawn(file, args, { stdio: ['inherit', 'pipe', 'pipe'] });
  const tail = passThrough(child, streams);
  if (child.pid) print(`wait-for: run ${runId} launched as pid ${child.pid}, its record ${record}`);
  const [exitCode, signal] = await endOfRun(child, tail);
  fs.writeFileSync(`${record}.tmp`, JSON.stringify({ runId, pid: child.pid ?? null, exitCode, signal, ...tail }));
  fs.renameSync(`${record}.tmp`, record);
  return exitCode;
}

export const ledgerFile = (dir = stateDir()) => path.join(dir, 'waits.json');
const LOCK_WAIT_S = 10;
const ENDED_KEPT_MS = 24 * 60 * 60_000;

/** @typedef {{ id: string, what: string, since: string, last: string, timeouts: number, train: number }} Open */
/** @typedef {{ waits: Record<string, Open>, ended: Record<string, string> }} Ledger */

/** The checkout's repository from its own config, never the network, so no key depends on a read that can fail (#2106 C1). @param {string} cwd */
function repoHere(cwd) {
  const git = (/** @type {string[]} */ args) => String(spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 10_000 }).stdout ?? '').trim();
  const origin = parseRemote(git(['remote', 'get-url', 'origin']));
  return origin ? `${origin.owner}/${origin.name}` : `the repository of ${git(['rev-parse', '--show-toplevel']) || cwd}`;
}

/** The deepest folder there is made real, the rest appended, so the key holds before and after its folder appears (#2162). @param {string} cwd @param {string} p */
function realPath(cwd, p) {
  const abs = path.resolve(cwd, p);
  const rest = [path.basename(abs)];
  for (let dir = path.dirname(abs); ; dir = path.dirname(dir)) {
    try {
      return path.join(fs.realpathSync(dir), ...rest);
    } catch {
      if (path.dirname(dir) === dir) return abs;
      rest.unshift(path.basename(dir));
    }
  }
}

/** The target with every path real and absolute and its PR's repository named, so one thing waited on is one key. @param {Target} t @param {{ cwd: string, repoOf: (cwd: string) => string }} o @returns {Target} */
function wholeTarget(t, { cwd, repoOf }) {
  if (t.kind === 'file') return { ...t, file: realPath(cwd, t.file) };
  if (t.kind === 'line') return { ...t, log: realPath(cwd, t.log) };
  if (t.kind === 'pr') return { ...t, repo: (t.repo ?? repoOf(cwd)).toLowerCase() };
  return t;
}

/** @param {Target} t @param {number} train */
const keyOf = (t, train) => JSON.stringify([train, t.kind, ...(t.kind === 'pid' ? [t.pid, ...(t.runId ? [t.runId] : [])] : t.kind === 'file' ? [t.file, t.grows] : t.kind === 'line' ? [t.log, t.text] : [t.repo, t.pr, t.check])]);

/** One read-modify-write of the ledger under its lock, so no concurrent wait's update is lost. @param {string} dir @param {(ledger: Ledger) => void} change */
async function amend(dir, change) {
  fs.mkdirSync(dir, { recursive: true });
  const fd = await hold(`${ledgerFile(dir)}.lock`, { waitS: LOCK_WAIT_S });
  if (fd == null) throw new Error(`its lock was held past ${LOCK_WAIT_S}s`);
  try {
    let read;
    try {
      read = JSON.parse(fs.readFileSync(ledgerFile(dir), 'utf8'));
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
    const part = (/** @type {any} */ v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    /** @type {Ledger} */
    const ledger = { waits: part(read?.waits), ended: part(read?.ended) };
    change(ledger);
    for (const [key, at] of Object.entries(ledger.ended)) if (!(Date.now() - Date.parse(at) < ENDED_KEPT_MS)) delete ledger.ended[key];
    const tmp = `${ledgerFile(dir)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(ledger));
    fs.renameSync(tmp, ledgerFile(dir));
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * A train's wait into the ledger: a timeout opens or extends its episode; its event, nothing to wait on or --answered
 * closes it. A timeout of a run begun before the target's last close belongs to the closed episode, and is dropped (#2106 C2).
 * @param {{ target: Target, train: number, exit: number, started: Date, now?: Date, dir: string }} w
 */
async function keep({ target, train, exit, started, now = new Date(), dir }) {
  const key = keyOf(target, train);
  if (exit === EXIT.timeout) {
    await amend(dir, ({ waits, ended }) => {
      if (Date.parse(ended[key]) >= started.getTime()) return;
      const was = waits[key];
      waits[key] = { id: was?.id ?? crypto.randomUUID(), what: whatOf(target), since: was?.since ?? started.toISOString(), last: now.toISOString(), timeouts: (Number(was?.timeouts) || 0) + 1, train };
    });
  } else if (exit === EXIT.event || exit === EXIT.failed || exit === EXIT.notRun || exit === EXIT.missing) {
    await amend(dir, ({ waits, ended }) => {
      delete waits[key];
      ended[key] = now.toISOString();
    });
  }
}

const OPTIONS = /** @type {const} */ ({ pid: { type: 'string' }, result: { type: 'string' }, 'run-id': { type: 'string' }, launch: { type: 'string' }, file: { type: 'string' }, grows: { type: 'boolean' }, line: { type: 'string' }, in: { type: 'string' }, pr: { type: 'string' }, check: { type: 'string' }, repo: { type: 'string' }, timeout: { type: 'string' }, every: { type: 'string' }, train: { type: 'string' }, answered: { type: 'boolean' } });
/** @typedef {{ [K in keyof typeof OPTIONS]?: (typeof OPTIONS)[K]['type'] extends 'boolean' ? boolean : string }} Values */
/** An option that is no wait without the other. */
const NEEDS = Object.freeze({ in: 'line', line: 'in', check: 'pr', pr: 'check', grows: 'file', repo: 'pr', result: 'run-id', 'run-id': 'pid' });
/** @param {string | undefined} v */
const whole = (v) => (/^[1-9][0-9]{0,9}$/.test(v ?? '') ? Number(v) : 0);
/** @type {[Target['kind'], (a: Values) => Target | null][]} */
const TARGETS = [
  ['pid', (a) => (whole(a.pid) && a.result !== '' && a['run-id'] !== '' ? { kind: 'pid', pid: whole(a.pid), ...(a.result ? { result: a.result, runId: a['run-id'] } : {}) } : null)],
  ['file', (a) => (a.file ? { kind: 'file', file: a.file, grows: Boolean(a.grows) } : null)],
  ['line', (a) => (a.line && a.in ? { kind: 'line', text: a.line, log: a.in } : null)],
  ['pr', (a) => (whole(a.pr) && a.check ? { kind: 'pr', pr: whole(a.pr), check: a.check, ...(a.repo ? { repo: a.repo } : {}) } : null)],
];

const NO_TARGET = 'a pid or PR is a whole number, and a file, line, log or check is not empty';

/** @param {Values} a @param {Target | null} target */
function answered(a, target) {
  if (!whole(a.train) || a.timeout != null || a.every != null) return "--answered closes a train's wait: it takes --train and no --timeout or --every";
  return target ? { target, timeoutMs: 0, train: whole(a.train), answered: true } : NO_TARGET;
}

/** @param {string[]} argv @returns {{ target: Target, timeoutMs: number, everyMs?: number, train?: number, answered?: boolean } | string} the wait, or why it is no wait */
export function parseWait(argv) {
  const a = /** @type {Values} */ (parseArgs({ args: argv, options: OPTIONS, strict: true }).values);
  if (a.launch != null) return '--launch <record> -- <command> launches a run, and takes nothing else';
  const given = TARGETS.filter(([k]) => a[k] != null);
  if (given.length !== 1) return 'one of --pid, --file, --line or --pr, and only one';
  if (Object.entries(NEEDS).some(([k, other]) => a[/** @type {keyof Values} */ (k)] != null && a[/** @type {keyof Values} */ (other)] == null) || (a['run-id'] != null && a.result == null)) return '--line takes --in, --pr takes --check, --grows goes with --file, --repo with --pr, and --result and --run-id go together with --pid';
  if (a.answered) return answered(a, given[0][1](a));
  const timeoutMs = durationOf(a.timeout);
  if (!timeoutMs) return '--timeout is required, a duration above 0 (90s, 10m, 1h): every wait ends';
  const everyMs = a.every == null ? undefined : durationOf(a.every);
  if (everyMs === null || everyMs === 0) return '--every is a duration above 0';
  if (a.train != null && !whole(a.train)) return '--train is the train issue, a whole number';
  const target = given[0][1](a);
  return target ? { target, timeoutMs, ...(everyMs ? { everyMs } : {}), ...(a.train != null ? { train: whole(a.train) } : {}) } : NO_TARGET;
}

/** @param {string[]} argv @param {{ env?: NodeJS.ProcessEnv, wait?: typeof waitFor, cwd?: string, repoOf?: (cwd: string) => string, print?: (line: string) => void }} [o] */
export async function main(argv, { env = process.env, wait: run = waitFor, cwd = process.cwd(), repoOf = repoHere, print = (line) => void process.stdout.write(`${line}\n`) } = {}) {
  if (argv[0] === '--launch' && argv[1] && argv[2] === '--' && argv.length > 3) return launch(argv[1], argv.slice(3));
  let wait;
  try {
    wait = parseWait(argv);
  } catch (error) {
    wait = /** @type {Error} */ (error).message;
  }
  if (typeof wait === 'string') {
    process.stderr.write(`wait-for: ${wait}\n`);
    return EXIT.usage;
  }
  if (wait.answered) return answer(wait.target, wait.train ?? 0, { env, cwd, repoOf, print });
  const ceilingMs = Number(loadSettings({ env }).get('waitCeilingMinutes')) * 60_000;
  if (!(ceilingMs > 0)) throw new Error('RT_WAIT_CEILING_MIN is not set: settings.defaults.conf carries it');
  const capped = wait.timeoutMs > ceilingMs;
  const started = new Date();
  const r = await run(wait.target, { timeoutMs: capped ? ceilingMs : wait.timeoutMs, ...(wait.everyMs ? { everyMs: wait.everyMs } : {}), capped });
  print(r.line);
  if (wait.train) await kept({ target: wait.target, train: wait.train, exit: r.ended ? EXIT.event : r.exit, started }, { env, cwd, repoOf });
  return r.exit;
}

/** @param {{ target: Target, train: number, exit: number, started: Date }} w @param {{ env: NodeJS.ProcessEnv, cwd: string, repoOf: (cwd: string) => string }} o @returns {Promise<boolean>} */
async function kept({ target, train, exit, started }, { env, cwd, repoOf }) {
  try {
    await keep({ target: wholeTarget(target, { cwd, repoOf }), train, exit, started, dir: stateDir(env.HOME?.trim() || os.homedir(), deploymentOf(env)) });
    return true;
  } catch (error) {
    process.stderr.write(`wait-for: the wait ledger was not written (${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0]})\n`);
    return false;
  }
}

/** The conductor's close of a train's wait it has answered (#2106 S1): no wait runs. @param {Target} target @param {number} train @param {{ env: NodeJS.ProcessEnv, cwd: string, repoOf: (cwd: string) => string, print: (line: string) => void }} o */
async function answer(target, train, o) {
  if (!(await kept({ target, train, exit: EXIT.event, started: new Date() }, o))) return EXIT.error;
  o.print(`wait-for: ${whatOf(target)}: answered, its wait closed for train #${train}`);
  return EXIT.event;
}

if (isMain(import.meta.url)) {
  runMain('wait-for', async () => {
    process.exitCode = await main(process.argv.slice(2));
  }, { what: 'the wait did not run' });
}
