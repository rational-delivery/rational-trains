// @ts-check
// #1587: a deadline is a timer of the process that started the group, never a heartbeat (G2); a group is stopped from
// outside only when registered for its owner at its start, never by its working directory (G1).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const TIMED_OUT = 124;
const UNIT_MS = /** @type {Record<string, number>} */ ({ '': 1000, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 });

/** GNU timeout's durations: 90, 90s, 1.5m, 2h, 1d. @param {unknown} text @returns {number | null} milliseconds, null not a duration */
export function durationOf(text) {
  const m = String(text ?? '').match(/^(\d+(?:\.\d*)?|\.\d+)([smhd]?)$/);
  return m ? Number(m[1]) * UNIT_MS[m[2]] : null;
}

/** @param {number} pgid @param {NodeJS.Signals | 0} signal @returns {boolean} delivered */
export function signalGroup(pgid, signal) {
  if (!(Number.isSafeInteger(pgid) && pgid > 1)) return false;
  try {
    process.kill(-pgid, signal);
    return true;
  } catch {
    return false;
  }
}

/** A zombie counts as ended. @param {number} pid */
export function running(pid) {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EPERM') return false;
  }
  if (fs.existsSync(PROC_SELF)) return ![undefined, 'Z'].includes(procRow(String(pid))?.state);
  const ps = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8', timeout: 10_000 });
  return ps.status === 0 && !ps.stdout.trim().startsWith('Z');
}

const PROC_SELF = '/proc/self/stat';

/** One process of /proc, or null when it went; `started` its start in clock ticks after boot. @param {string} name @returns {(Row & { state: string, name: string }) | null} */
function procRow(name) {
  try {
    const stat = fs.readFileSync(`/proc/${name}/stat`, 'utf8');
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return { pid: Number(name), ppid: Number(f[1]), pgid: Number(f[2]), started: f[19], state: f[0], name: stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')')) };
  } catch {
    return null;
  }
}

/**
 * A command in a group of its own under a deadline its own process keeps. `graceMs` null: TERM alone, as GNU timeout
 * without -k. `owner` with `registry`: the group is registered for that owner until it closes; a registration that
 * fails kills the group (PR #1613's S1). `tree`: the deadline reaches the groups its processes started too (C1),
 * read into `state.tree` as it fires.
 * @param {string} command @param {string[]} args
 * @param {import('node:child_process').SpawnOptions & { limitMs?: number, graceMs?: number | null, owner?: string | null, registry?: string | null, tree?: boolean }} [o]
 */
export function superviseGroup(command, args, { limitMs = 0, graceMs = 5000, owner = null, registry = null, tree = false, ...options } = {}) {
  const child = spawn(command, args, { ...options, detached: true });
  const state = { timedOut: false, tree: /** @type {Row[]} */ ([]) };
  const pgid = child.pid ?? 0;
  if (owner && registry && pgid) {
    try {
      registerGroup(registry, { pid: pgid, owner, cwd: String(options.cwd ?? process.cwd()), limitMs });
    } catch (error) {
      signalGroup(pgid, 'SIGKILL');
      throw error;
    }
  }
  const stop = (/** @type {NodeJS.Signals} */ signal) => (tree ? signalTree(pgid, state.tree, signal) : signalGroup(pgid, signal));
  const deadline = limitMs > 0 && pgid ? setTimeout(() => {
    state.timedOut = true;
    if (tree) state.tree = treeOf(pgid);
    stop('SIGTERM');
    if (graceMs != null) setTimeout(() => stop('SIGKILL'), graceMs).unref();
  }, limitMs) : null;
  deadline?.unref();
  child.once('close', () => {
    if (deadline) clearTimeout(deadline);
    if (owner && registry && pgid) fs.rmSync(recordOf(registry, pgid), { force: true });
  });
  return { child, pgid, state };
}

/**
 * While the group runs, the caller's exit or a stopping signal takes the group with it: KILL, since the caller's own
 * deadline and grace die with it (PR #1612's C1). `tree`: the groups its processes started too, read from the
 * process tree then and from `seen` (the deadline's snapshot: a group whose leader has gone), and `registry`'s
 * record of the group goes with them (#1616). `graceMs`: a stopping signal ends them as lane-stop does, TERM, then KILL
 * after the grace, its tree kept for a second signal, which KILLs it at once; the release waits for that end (#1605,
 * PR #1895's C1). A SIGKILL of the caller is the one stop it cannot see. `group` as a function: tied before the group
 * starts, so no signal between its start and the hooks leaves it running (#2286).
 * @param {number | (() => number)} group @param {{ tree?: boolean, seen?: () => Row[], registry?: string | null, graceMs?: number | null }} [o] @returns {() => void} the release
 */
export function tiedTo(group, { tree = false, seen = () => [], registry = null, graceMs = null } = {}) {
  const leader = typeof group === 'function' ? group : () => group;
  /** @type {Row[]} */
  let held = [];
  const treeNow = () => (tree && leader() > 1 ? [...held, ...seen(), ...treeOf(leader())] : []);
  const atExit = () => {
    const pgid = leader();
    if (!(pgid > 1)) return;
    signalTree(pgid, treeNow(), 'SIGKILL');
    if (registry) fs.rmSync(recordOf(registry, pgid), { force: true });
  };
  let ending = false;
  const stop = (/** @type {NodeJS.Signals} */ signal) => {
    atExit();
    unhook();
    process.kill(process.pid, signal);
  };
  const onSignal = (/** @type {NodeJS.Signals} */ signal) => {
    if (graceMs == null || ending) stop(signal);
    else {
      ending = true;
      held = treeNow();
      void endTree(leader(), held, graceMs).finally(() => stop(signal));
    }
  };
  const SIGNALS = /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP']);
  const unhook = () => {
    process.off('exit', atExit);
    for (const s of SIGNALS) process.off(s, onSignal);
  };
  process.once('exit', atExit);
  for (const s of SIGNALS) process.on(s, onSignal);
  return () => {
    if (!ending) unhook();
  };
}

/** The processes of group `pgid` and every descendant of theirs, whatever group it made. @param {number} pgid @param {Row[] | null} [rows] @returns {Row[]} */
export function treeOf(pgid, rows = processRows()) {
  const children = new Map();
  for (const r of rows ?? []) children.set(r.ppid, [...(children.get(r.ppid) ?? []), r]);
  const seen = new Map();
  const queue = (rows ?? []).filter((r) => r.pgid === pgid);
  while (queue.length) {
    const r = /** @type {Row} */ (queue.shift());
    if (seen.has(r.pid)) continue;
    seen.set(r.pid, r);
    queue.push(...(children.get(r.pid) ?? []));
  }
  return [...seen.values()];
}

/** `pgid` and the groups still holding a process of `tree`, matched by its pid and start, so a reused pid is never one. @param {number} pgid @param {Row[]} tree */
function groupsLeft(pgid, tree) {
  const known = new Set(tree.map((r) => `${r.pid}:${r.started}`));
  const nested = tree.length ? (processRows() ?? []).filter((r) => known.has(`${r.pid}:${r.started}`)).map((r) => r.pgid) : [];
  return [...new Set([pgid, ...nested])];
}

/** @param {number} pgid @param {Row[]} tree @param {NodeJS.Signals | 0} signal @returns {boolean} delivered to one at least */
const signalTree = (pgid, tree, signal) => groupsLeft(pgid, tree).map((g) => signalGroup(g, signal)).includes(true);

/**
 * TERM to `pgid` and the groups of `tree` still there, KILL after `graceMs` to what is left.
 * @param {number} pgid @param {Row[]} tree @param {number} graceMs
 */
export async function endTree(pgid, tree, graceMs) {
  if (!signalTree(pgid, tree, 'SIGTERM')) return;
  const r = await pollUntil(() => (signalTree(pgid, tree, 0) ? null : true), { timeoutMs: graceMs, everyMs: 200 });
  if (r.timedOut) signalTree(pgid, tree, 'SIGKILL');
}

/** @param {string} registry @param {number} pid */
const recordOf = (registry, pid) => path.join(registry, `${pid}.json`);

/** @typedef {{ pid: number, ppid: number, pgid: number, started: string }} Row */
/** Every process with its group and start: /proc on Linux, else ps under the C locale. @returns {Row[] | null} */
export function processRows() {
  if (fs.existsSync(PROC_SELF)) {
    try {
      return fs
        .readdirSync('/proc')
        .filter((n) => /^\d+$/.test(n))
        .flatMap((n) => procRow(n) ?? [])
        .map(({ state: _, name: _name, ...row }) => row);
    } catch {
      return null;
    }
  }
  const ps = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,pgid=,lstart='], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, LC_ALL: 'C' } });
  if (ps.status !== 0) return null;
  return ps.stdout.split('\n').flatMap((line) => {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S.*\S)\s*$/);
    return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), started: m[4] }] : [];
  });
}

/** @typedef {{ pid: number, ppid: number, age: number, state: string, command: string }} Seen `age` in seconds; `command` its arguments, its name in brackets where it has none, never its environment */
const TICKS_A_SECOND = 100;

/** ps's [[days-]hours:]minutes:seconds. @param {string} text */
const secondsOf = (text) => text.split(/[-:]/).reverse().reduce((sum, n, i) => sum + Number(n) * [1, 60, 3600, 86_400][i], 0);

/** Those of `rows` still there, as a person reads them; what is not read within `limitMs` is left out. @param {Row[]} rows @param {{ limitMs?: number }} [o] @returns {Seen[]} */
export function seenRows(rows, { limitMs = 1000 } = {}) {
  if (!fs.existsSync(PROC_SELF)) {
    const ps = spawnSync('ps', ['-ww', '-o', 'pid=,ppid=,etime=,stat=,args=', '-p', rows.map((r) => r.pid).join(',')], { encoding: 'utf8', timeout: limitMs, killSignal: 'SIGKILL' });
    return (ps.stdout ?? '').split('\n').flatMap((line) => {
      const m = line.match(/^\s*(\d+)\s+(\d+)\s+([\d:-]+)\s+(\S+)\s+(.*)$/);
      return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), age: secondsOf(m[3]), state: m[4], command: m[5] }] : [];
    });
  }
  const until = Date.now() + limitMs;
  const uptime = Number(fs.readFileSync('/proc/uptime', 'utf8').split(' ')[0]);
  return rows.flatMap(({ pid, started }) => {
    const now = Date.now() < until ? procRow(String(pid)) : null;
    if (now?.started !== started) return [];
    let args = '';
    try {
      args = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ').trim();
    } catch {
      args = '';
    }
    return [{ pid, ppid: now.ppid, age: Math.max(0, Math.round(uptime - Number(started) / TICKS_A_SECOND)), state: now.state, command: args || `[${now.name}]` }];
  });
}

/** @param {string} registry @param {{ pid: number, owner: string, cwd: string, limitMs: number }} o */
function registerGroup(registry, { pid, owner, cwd, limitMs }) {
  const started = processRows()?.find((r) => r.pid === pid)?.started ?? null;
  fs.mkdirSync(registry, { recursive: true });
  const at = new Date();
  fs.writeFileSync(recordOf(registry, pid), `${JSON.stringify({ pid, owner, cwd, started, at: at.toISOString(), deadline: limitMs > 0 ? new Date(at.getTime() + limitMs).toISOString() : null })}\n`);
}

/**
 * The leader of the nearest group registered at its start that holds `pid` or a process above it, whoever owns it; null for none.
 * @param {string} registry @param {number} pid @param {Row[] | null} [rows] @returns {number | null}
 */
export function leaderOver(registry, pid, rows = processRows()) {
  const byPid = new Map((rows ?? []).map((r) => [r.pid, r]));
  const seen = new Set();
  for (let r = byPid.get(pid); r && !seen.has(r.pid); r = byPid.get(r.ppid)) {
    if (fs.existsSync(recordOf(registry, r.pgid))) return r.pgid;
    seen.add(r.pid);
  }
  return null;
}

/**
 * Null when `pid` leads a group registered for `owner` that holds neither the caller nor an ancestor of it; else why not.
 * @param {string} registry @param {{ pid: number, owner: string, self?: number, rows?: Row[] | null }} o
 */
export function refusalOf(registry, { pid, owner, self = process.pid, rows = processRows() }) {
  let record = null;
  try {
    record = JSON.parse(fs.readFileSync(recordOf(registry, pid), 'utf8'));
  } catch {
    return `pid ${pid} leads no group registered at its start`;
  }
  if (record?.owner !== owner) return `pid ${pid}'s group is registered for another owner`;
  if (!rows) return 'the process list cannot be read';
  const leader = rows.find((r) => r.pid === pid);
  if (!leader) return `pid ${pid} is not running`;
  if (!record.started || leader.started !== record.started) return `pid ${pid} is another process than the one registered`;
  if (leader.pgid !== pid) return `pid ${pid} does not lead a group of its own`;
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const ancestors = new Set();
  for (let r = byPid.get(self); r && !ancestors.has(r.pid); r = byPid.get(r.ppid)) ancestors.add(r.pid);
  if (rows.some((r) => r.pgid === pid && ancestors.has(r.pid))) return `pid ${pid}'s group holds the caller or one of its parents`;
  return null;
}

/**
 * TERM to a registered group, KILL after `graceMs` to what is left. Refused, it signals nothing.
 * @param {string} registry @param {{ pid: number, owner: string, graceMs?: number, self?: number }} o
 * @returns {Promise<{ stopped: boolean, killed?: boolean, refused?: string }>}
 */
export async function stopOwned(registry, { pid, owner, graceMs = 5000, self = process.pid }) {
  const refused = refusalOf(registry, { pid, owner, self });
  if (refused) return { stopped: false, refused };
  signalGroup(pid, 'SIGTERM');
  const ended = await pollUntil(() => (signalGroup(pid, 0) ? null : true), { timeoutMs: graceMs, everyMs: 100 });
  const killed = ended.timedOut && signalGroup(pid, 'SIGKILL');
  fs.rmSync(recordOf(registry, pid), { force: true });
  return { stopped: true, killed };
}

/**
 * `probe`, given the time left, until it gives a value, or the deadline: a timer of this process alone. A value seen
 * after the deadline is the deadline's (PR #1612's C2).
 * @template T @param {(leftMs: number) => T | null | undefined | Promise<T | null | undefined>} probe
 * @param {{ timeoutMs: number, everyMs: number, now?: () => number }} o
 * @returns {Promise<{ value: T | null, ms: number, timedOut: boolean }>} value null at the deadline
 */
export async function pollUntil(probe, { timeoutMs, everyMs, now = Date.now }) {
  const start = now();
  for (;;) {
    const value = await probe(timeoutMs - (now() - start));
    const ms = now() - start;
    if (ms > timeoutMs || (value == null && ms >= timeoutMs)) return { value: null, ms, timedOut: true };
    if (value != null) return { value, ms, timedOut: false };
    await new Promise((resolve) => setTimeout(resolve, Math.min(everyMs, timeoutMs - ms)));
  }
}

const OUTPUT_KEPT = 2000;
/** Run by `node -e`, so this file needs no command line of its own. */
const LIMITED = 'await (await import(process.argv[1])).limitedMain()';

/**
 * The argv of a supervisor that runs a command in a group of its own, its input and output passed on, and stops the whole
 * group at `limitMs`: exit 124, the step and its output so far said first on stderr. `report`: a file that gets one JSON line
 * at the limit, or the open descriptor that gets one however the command ends.
 * @param {{ limitMs: number, graceMs?: number, maxBuffer?: number, report: string | number, step?: string, nodeOptions?: string, supervisor?: string }} o `nodeOptions`: the command's NODE_OPTIONS where the supervisor runs without them; `maxBuffer`: the bytes of either output past which it is stopped too; `step`: its name in the failure, the command's own words by default; `supervisor`: this file, or a copy of it
 */
export const limitedArgv = ({ limitMs, graceMs = 5000, maxBuffer = Infinity, report, step = '', nodeOptions = '', supervisor = fileURLToPath(import.meta.url) }) =>
  [process.execPath, '--input-type=module', '-e', LIMITED, '--', pathToFileURL(supervisor).href, String(report), step, nodeOptions, String(limitMs), String(graceMs), String(maxBuffer)];

/** @param {string} step @param {number} limitMs @param {Buffer[]} outputs its stdout's end and its stderr; bytes that are no text are left out */
function lateLine(step, limitMs, outputs) {
  const said = outputs.filter((bytes) => !bytes.includes(0)).map((bytes) => bytes.toString().trim().slice(-OUTPUT_KEPT)).filter(Boolean).join('\n');
  const named = step.length > 200 ? `${step.slice(0, 200)}…` : step;
  return `${named} did not end within ${Math.round(limitMs / 1000)} s, so it was stopped; ${said ? `its output so far:\n${said}` : 'it had written nothing'}`;
}

/** @typedef {{ status: number | null, signal: NodeJS.Signals | null, timedOut: boolean, failure: { code: string, message: string } | null }} Ended */

/** limitedArgv's supervisor. @param {string[]} [argv] */
export async function limitedMain(argv = process.argv.slice(2)) {
  const [report, named, nodeOptions, limit, grace, most, command, ...args] = argv;
  const [limitMs, graceMs, maxBuffer] = [limit, grace, most].map(Number);
  /** @type {ReturnType<typeof superviseGroup> | undefined} */
  let group;
  const release = tiedTo(() => group?.pgid ?? 0, { tree: true, seen: () => group?.state.tree ?? [] });
  group = superviseGroup(command, args, { env: { ...process.env, ...(nodeOptions ? { NODE_OPTIONS: nodeOptions } : {}) }, stdio: ['inherit', 'pipe', 'pipe'], limitMs, graceMs, tree: true });
  const { child, pgid, state } = group;
  const [out, err] = [/** @type {import('node:stream').Readable} */ (child.stdout), /** @type {import('node:stream').Readable} */ (child.stderr)];
  /** @type {Buffer[]} */
  const errors = [];
  let tail = Buffer.alloc(0);
  out.on('data', (chunk) => (tail = Buffer.concat([tail, chunk]).subarray(-OUTPUT_KEPT)));
  out.pipe(process.stdout, { end: false });
  err.on('data', (chunk) => errors.push(chunk));
  let flooded = false;
  // Left to the caller's spawnSync, its KILL would end this supervisor and leave the group.
  for (const stream of [out, err]) {
    let bytes = 0;
    stream.on('data', (chunk) => {
      bytes += chunk.length;
      if (flooded || bytes <= maxBuffer) return;
      flooded = true;
      out.unpipe(process.stdout).resume();
      err.removeAllListeners('data').resume();
      state.tree = treeOf(pgid);
      void endTree(pgid, state.tree, graceMs);
    });
  }
  /** @type {Ended} */
  let ended = await new Promise((resolve) => {
    child.once('error', (/** @type {NodeJS.ErrnoException} */ e) => resolve({ status: null, signal: null, timedOut: false, failure: { code: e.code ?? '', message: e.message } }));
    child.once('close', (status, signal) => resolve({ status, signal, timedOut: false, failure: null }));
    // A holder of the output outside the group and its tree is let go, never waited for.
    setTimeout(() => resolve({ status: null, signal: 'SIGKILL', timedOut: true, failure: null }), limitMs + 2 * graceMs).unref();
  });
  if (state.timedOut || flooded) {
    await endTree(pgid, state.tree, graceMs);
    await pollUntil(() => ([...state.tree, ...treeOf(pgid)].some((r) => running(r.pid)) ? null : true), { timeoutMs: graceMs, everyMs: 20 });
    const step = named || [path.basename(command), ...args].join(' ');
    const failure = flooded ? { code: 'ENOBUFS', message: `${step.slice(0, 200)} wrote more than ${maxBuffer} bytes, so it was stopped` } : { code: 'ETIMEDOUT', message: lateLine(step, limitMs, [tail, Buffer.concat(errors)]) };
    ended = { status: null, signal: ended.signal, timedOut: !flooded, failure };
  }
  release();
  out.destroy();
  err.destroy();
  // One that KILL could not end yet is not waited for either.
  child.unref();
  if (ended.failure) process.stderr.write(`${ended.failure.message}\n`);
  if (!ended.timedOut) process.stderr.write(Buffer.concat(errors));
  if (report === '3' || ended.timedOut) fs.appendFileSync(report === '3' ? 3 : report, `${JSON.stringify(ended)}\n`);
  process.exitCode = exitOf(ended);
}

/** @param {Ended} ended */
function exitOf({ status, signal, timedOut, failure }) {
  if (timedOut) return TIMED_OUT;
  if (failure) return failure.code === 'ENOENT' ? 127 : 126;
  return status ?? 128 + (signal ? os.constants.signals[signal] : 0);
}

/**
 * spawnSync under limitedArgv's supervisor: spawnSync's own timeout ends the command alone, never what it started, and its
 * caller cannot stop a group while it waits (#2854). At the limit `error` has the code ETIMEDOUT, the step and its output; past `maxBuffer`, ENOBUFS.
 * @template {'utf8' | 'buffer'} E
 * @param {string} command @param {string[]} args
 * @param {{ encoding: E, cwd?: string, env?: NodeJS.ProcessEnv, input?: string | Buffer, maxBuffer?: number }} options
 * @param {{ limitMs: number, graceMs?: number, step?: string, supervisor?: string }} limits
 * @returns {{ status: number | null, signal: NodeJS.Signals | null, stdout: E extends 'utf8' ? string : Buffer, stderr: E extends 'utf8' ? string : Buffer, error?: Error & { code?: string } }}
 */
export function limitedSync(command, args, options, limits) {
  // A caller's preload may change the very streams the supervisor passes the output through.
  const { NODE_OPTIONS: nodeOptions, ...env } = options.env ?? process.env;
  const [node, ...argv] = limitedArgv({ ...limits, nodeOptions, report: 3, maxBuffer: options.maxBuffer ?? 1024 * 1024 });
  const backstop = limits.limitMs + 4 * (limits.graceMs ?? 5000) + 60_000;
  const r = /** @type {any} */ (spawnSync)(node, [...argv, command, ...args], { ...options, env, stdio: ['pipe', 'pipe', 'pipe', 'pipe'], maxBuffer: Infinity, timeout: backstop, killSignal: 'SIGKILL' });
  /** @type {Ended | null} */
  let ended = null;
  try {
    ended = JSON.parse(String(r.output?.[3] ?? ''));
  } catch {
    ended = null;
  }
  const { stdout, stderr } = r;
  if (!ended) return { status: null, signal: r.signal, stdout, stderr, error: r.error ?? new Error(`the supervisor of ${command} ended with ${r.signal ?? r.status} and no report: ${String(stderr ?? '').trim()}`) };
  const { status, signal, failure } = ended;
  /** @type {(Error & { code?: string }) | undefined} */
  const error = failure ? new Error(failure.message) : undefined;
  if (error) error.code = failure?.code;
  return { status, signal, stdout, stderr, error };
}
