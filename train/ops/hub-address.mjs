#!/usr/bin/env node
// @ts-check
// node train/ops/hub-address.mjs [--deployment NAME]   this project's Factory Center link on the hub, one JSON line (#1643)
//   {"state":"ready"|"no-hub"|"unknown-project"|"unavailable","url":…,"why":…,"hub":…}; NAME defaults to RT_DEPLOYMENT, empty is `first`
// node train/ops/hub-address.mjs --start DIR   starts the hub for the checkout DIR, detached, its log factory-hub.log in the state root;
//   one JSON line {"started":…,"code":…,"why":…}, why the log's last line when the hub exited at once
// node train/ops/hub-address.mjs --hand-over   once, after the update that brings #1862: the running hub stopped and this copy's
//   hub started on its address with its --product checkouts; one JSON line {"started":…,"url":…,"products":[…],"why":…}
// node train/ops/hub-address.mjs --running   the hub the address file names, one JSON line {"port":…,"pid":…,"products":[…],"supervised":…,"service":…} or null (#2011)
// node train/ops/hub-address.mjs --served --port N [--product DIR]...   waits for a supervised hub on N listing each DIR; {"ok":…,"pid":…,"why":…}, exit 0 or 1
// node train/ops/hub-address.mjs --relaunch HUB [hub's arguments]   a hub stopped for a failed install, started detached again as --start does
// The plugin's band and pane read it at each draw, so it imports no lib/settings.mjs, whose import asks git: #766
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMain } from '../../cloud-reviewer/lib/main.mjs';
import { kernelOf } from '../../lib/platform.mjs';
import { machineRoot } from '../watch/trains-line.mjs';
import { codeLabel } from './code.mjs';

export const ADDRESS_FILE = 'factory-hub-address.json';
/** #2011: set by the hub's unit or LaunchAgent alone; only a hub its service manager starts again exits on new code. */
export const SUPERVISED = 'RT_HUB_SUPERVISED';
const HUB_LOG = 'factory-hub.log';
/** The first deployment's key on the hub. */
export const FIRST = 'first';

export const addressFile = (home = os.homedir()) => path.join(machineRoot(home), ADDRESS_FILE);

/** Atomic, so a reader never sees half a file. @param {string} file @param {{ port: number, pid: number }} hub */
export function writeAddress(file, { port, pid }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.${pid}.part`;
  fs.writeFileSync(part, `${JSON.stringify({ url: `http://127.0.0.1:${port}/`, port, pid, started_at: new Date().toISOString() })}\n`);
  fs.renameSync(part, file);
}

/** Only the hub the file names removes it: a second hub's exit leaves the first's. @param {string} file @param {number} pid */
export function removeAddress(file, pid) {
  if (readFile(file)?.pid === pid) fs.rmSync(file, { force: true });
}

/** @param {string} file @returns {{ port: number, pid: number, started_at: string | null } | null} */
function readFile(file) {
  try {
    const a = JSON.parse(fs.readFileSync(file, 'utf8'));
    const ok = Number.isInteger(a?.pid) && a.pid > 0 && Number.isInteger(a.port) && a.port > 0 && a.port <= 65535;
    return ok ? { port: a.port, pid: a.pid, started_at: typeof a.started_at === 'string' ? a.started_at : null } : null;
  } catch {
    return null;
  }
}

/** EPERM: alive under another user. @param {number} pid */
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM';
  }
};

/** @param {number} port @param {string} at @param {number} ms */
async function bodyAt(port, at, ms) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}${at}`, { signal: AbortSignal.timeout(ms) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

/**
 * The address when the file names a live pid that answers as that hub on its port: /hub.json, never the project list,
 * whose names can take a child's 15 s (#1643). A stale file is null.
 * @param {{ home?: string, file?: string }} [o] @returns {Promise<{ url: string, port: number, pid: number, started_at: string | null } | null>}
 */
export async function hubAddress({ home = os.homedir(), file = addressFile(home) } = {}) {
  const a = readFile(file);
  if (!a || !alive(a.pid)) return null;
  return (await bodyAt(a.port, '/hub.json', 3000))?.pid === a.pid ? { url: `http://127.0.0.1:${a.port}/`, ...a } : null;
}

/** @param {string} lock */
const holderOf = (lock) => {
  try {
    return fs.readFileSync(lock, 'utf8');
  } catch {
    return '';
  }
};
/** A lock still being written names no one yet, and is waited for. @param {string} holder */
const gone = (holder) => holder !== '' && !alive(Number(holder));

/** Two hubs starting at once never both claim (#1643). @template T @param {string} file @param {number} pid @param {() => Promise<T>} claim */
async function locked(file, pid, claim) {
  const lock = `${file}.lock`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (const end = Date.now() + 10_000; ; await new Promise((r) => setTimeout(r, 50))) {
    try {
      fs.writeFileSync(lock, String(pid), { flag: 'wx' });
      break;
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
      if (gone(holderOf(lock)) || Date.now() > end) fs.rmSync(lock, { force: true });
    }
  }
  try {
    return await claim();
  } finally {
    if (holderOf(lock) === String(pid)) fs.rmSync(lock, { force: true });
  }
}

/**
 * The first live hub keeps the file: this hub writes it only when no other answers as its holder.
 * @param {string} file @param {{ port: number, pid: number }} hub @returns {Promise<{ url: string, pid: number } | null>} the holder left in place
 */
export const claimAddress = (file, { port, pid }) =>
  locked(file, pid, async () => {
    const held = await hubAddress({ file });
    if (held && held.pid !== pid) return held;
    writeAddress(file, { port, pid });
    return null;
  });

/**
 * This project's link: only a `ready` row with a url is one; otherwise the reason, never a dead link.
 * @param {{ home?: string, file?: string, deployment?: string | null }} [o]
 * @returns {Promise<{ state: 'ready' | 'no-hub' | 'unknown-project' | 'unavailable', url: string | null, why: string | null, hub: string | null }>}
 */
export async function linkOf({ home = os.homedir(), file = addressFile(home), deployment = null } = {}) {
  const key = deployment || FIRST;
  const hub = await hubAddress({ file });
  if (!hub) return { state: 'no-hub', url: null, why: 'no Factory Center hub runs on this machine', hub: null };
  const rows = (await bodyAt(hub.port, '/deployments.json', 20_000))?.deployments;
  if (!Array.isArray(rows)) return { state: 'unavailable', url: null, why: `the hub on ${hub.url} did not list its projects in 20 s`, hub: hub.url };
  const row = rows.find((r) => r?.id === key);
  if (!row) return { state: 'unknown-project', url: null, why: `the hub lists no project ${key}: it lists the checkouts the dispatcher's schedule names and each --product it was started with`, hub: hub.url };
  if (row.state !== 'ready' || typeof row.url !== 'string' || !row.url) return { state: 'unavailable', url: null, why: row.why ?? `its state is ${row.state}`, hub: hub.url };
  return { state: 'ready', url: new URL(row.url, hub.url).href, why: null, hub: hub.url };
}

/** The lines the log gained since `from`. @param {string} file @param {number} from */
function linesSince(file, from) {
  try {
    const all = fs.readFileSync(file);
    return all.subarray(Math.min(from, all.length)).toString('utf8').split('\n').map((l) => l.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

/** The hub's own line once it listens and its address is written, or known not to be (hub.mjs main). */
const LISTENING = 'Factory Center hub on http://';

/**
 * The band's Start Factory Center (#1646): detached, so the hub outlives the session that pressed it. It waits for the
 * hub's listening line or its exit, up to `waitMs`: a hub that exits (its port held, #1731) is reported with its log's
 * last line, never left to the log alone.
 * @param {string} product @param {Launch} [o]
 */
export const startHub = (product, o = {}) => launch(['--product', path.resolve(product)], product, o);

/** @typedef {{ home?: string, script?: string, waitMs?: number, pollMs?: number, env?: NodeJS.ProcessEnv }} Launch */
/** @param {string[]} args @param {string} cwd @param {Launch} [o] @returns {Promise<{ started: boolean, code: number | null, why: string | null }>} */
function launch(args, cwd, { home = os.homedir(), script = fileURLToPath(new URL('hub.mjs', import.meta.url)), waitMs = 20_000, pollMs = 200, env = process.env } = {}) {
  fs.mkdirSync(machineRoot(home), { recursive: true });
  const file = path.join(machineRoot(home), HUB_LOG);
  const from = fs.existsSync(file) ? fs.statSync(file).size : 0;
  const log = fs.openSync(file, 'a');
  const child = spawn(process.execPath, [script, ...args], { cwd, env, detached: true, stdio: ['ignore', log, log] });
  fs.closeSync(log);
  return new Promise((resolve) => {
    let done = false;
    const end = (/** @type {{ started: boolean, code: number | null, why: string | null }} */ r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(poll);
      if (r.started) child.unref();
      resolve(r);
    };
    const timer = setTimeout(() => end({ started: true, code: null, why: null }), waitMs);
    const poll = setInterval(() => {
      if (linesSince(file, from).some((l) => l.includes(LISTENING))) end({ started: true, code: null, why: null });
    }, pollMs);
    child.on('exit', (code) => end({ started: false, code, why: linesSince(file, from).at(-1) ?? `the hub exited (${code}) and wrote nothing to ${file}` }));
    child.on('error', (error) => end({ started: false, code: null, why: error.message }));
  });
}

/** A process's arguments and folder: /proc on Linux, ps and lsof elsewhere, where an argument with a space splits. @param {number} pid */
function processOf(pid) {
  try {
    return { argv: fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean), cwd: fs.readlinkSync(`/proc/${pid}/cwd`) };
  } catch {
    const argv = execFileSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8' }).trim().split(/\s+/);
    const cwd = /^n(.+)$/m.exec(execFileSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8' }))?.[1] ?? null;
    return { argv, cwd };
  }
}

/** The --product checkouts a hub was started with, resolved from its folder. @param {string[]} argv @param {string | null} cwd */
export function productsOf(argv, cwd) {
  const after = argv.slice(argv.findIndex((a) => a.endsWith('hub.mjs')) + 1);
  const named = after.flatMap((a, i) => (a === '--product' && after[i + 1] ? [after[i + 1]] : []));
  if (named.some((p) => !path.isAbsolute(p)) && !cwd) throw new Error(`its folder is not readable, and it names a --product by a relative path: ${named.join(' ')}`);
  return named.map((p) => path.resolve(cwd ?? '/', p));
}

/**
 * #1862: the one handover after the update that brings the stale-server restart. The hub the address file names is
 * stopped (its servers end with it), and this copy's hub starts on that port with the same --product checkouts.
 * @param {Launch & { stopMs?: number }} [o]
 */
export async function handOver({ home = os.homedir(), stopMs = 15_000, ...o } = {}) {
  const old = await hubAddress({ home });
  if (!old) return { started: false, url: null, products: [], why: 'no hub answers at the address file: start one with --start, nothing to hand over' };
  let products;
  let cwd;
  try {
    const seen = processOf(old.pid);
    products = productsOf(seen.argv, seen.cwd);
    cwd = seen.cwd ?? products[0] ?? home;
    process.kill(old.pid, 'SIGTERM');
  } catch (error) {
    return { started: false, url: old.url, products: [], why: `the hub (pid ${old.pid}) was left running: ${error instanceof Error ? error.message : error}` };
  }
  for (const end = Date.now() + stopMs; alive(old.pid); await new Promise((r) => setTimeout(r, 100))) {
    if (Date.now() > end) return { started: false, url: old.url, products, why: `the hub (pid ${old.pid}) did not stop in ${stopMs / 1000} s after SIGTERM` };
  }
  const got = await launch([...products.flatMap((p) => ['--product', p]), '--port', String(old.port)], cwd, { home, ...o });
  return { started: got.started, url: old.url, products, why: got.why };
}

/** #2217: the user unit whose cgroup holds a process, `…/user@1000.service/app.slice/<unit>.service`; null under none. @param {string} cgroup */
export const serviceOf = (cgroup) => cgroup.split('\n').map((l) => /\/user@\d+\.service\/(?:.+\/)?([^/]+\.service)$/.exec(l.trim())?.[1]).find(Boolean) ?? null;

/** #2217: the unit that runs a pid, null where none does; undefined where it is not read, which is never a detached launch. @param {number} pid @param {NodeJS.Platform} [platform] */
export function ownerOf(pid, platform = kernelOf()) {
  if (platform !== 'linux') return undefined;
  try {
    return serviceOf(fs.readFileSync(`/proc/${pid}/cgroup`, 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * #2011: the hub its replacement keeps the address and the checkouts of, as the handover reads them; #2217: the service that runs
 * it, its own /hub.json's word or, from a hub older than that word, its pid's, and the code it reports.
 * @param {{ home?: string }} [o]
 * @returns {Promise<{ port: number, pid: number, products: string[], supervised: boolean, service: string | null | undefined, version: string | null, code: string | null, script: string | null } | null>}
 */
export async function runningHub({ home = os.homedir() } = {}) {
  const at = await hubAddress({ home });
  if (!at) return null;
  const seen = processOf(at.pid);
  const script = seen.argv.find((a) => a.endsWith('hub.mjs'));
  const said = await bodyAt(at.port, '/hub.json', 3000);
  const service = said && 'service' in said ? said.service : ownerOf(at.pid);
  return { port: at.port, pid: at.pid, products: productsOf(seen.argv, seen.cwd), supervised: said?.supervised === true, service, version: said?.version ?? null, code: said?.code ?? null, script: script ? path.resolve(seen.cwd ?? '/', script) : null };
}

/** @typedef {import('./code.mjs').Code} Code */
/** One look at the port; null where nothing answers. @param {number} port @param {string[]} products @param {Code | null} code @returns {Promise<{ pid: number, why: null } | { pid: null, why: string } | null>} */
async function servedNow(port, products, code) {
  const hub = await bodyAt(port, '/hub.json', 3000);
  if (!hub) return null;
  if (hub.supervised !== true) return { pid: null, why: `the hub on port ${port} (pid ${hub.pid}) is not the supervised one` };
  if (code && (hub.version !== code.version || hub.code !== code.code)) return { pid: null, why: `the supervised hub on port ${port} (pid ${hub.pid}) runs ${codeLabel(hub)}, not ${codeLabel(code)}` };
  const rows = (await bodyAt(port, '/deployments.json', 20_000))?.deployments;
  const missing = Array.isArray(rows) ? products.filter((p) => !rows.some((/** @type {any} */ r) => r?.checkout === p)) : products;
  if (Array.isArray(rows) && !missing.length) return { pid: hub.pid, why: null };
  return { pid: null, why: `the supervised hub on port ${port} does not list ${missing.join(', ') || 'its projects'}` };
}

/**
 * #2011: a supervised hub answers on the port and lists every checkout, within `waitMs`: no other hub holds the address; #2217:
 * with `code`, one that reports that code and version.
 * @param {{ port: number, products: string[], code?: Code | null, waitMs?: number, pollMs?: number }} o @returns {Promise<{ ok: boolean, pid: number | null, why: string | null }>}
 */
export async function servedHub({ port, products, code = null, waitMs = 30_000, pollMs = 500 }) {
  let why = `nothing answers on http://127.0.0.1:${port}/`;
  const end = Date.now() + waitMs;
  do {
    const now = await servedNow(port, products, code);
    if (now?.why === null) return { ok: true, pid: now.pid, why: null };
    why = now?.why ?? why;
    await new Promise((r) => setTimeout(r, pollMs));
  } while (Date.now() <= end);
  return { ok: false, pid: null, why: `${why}, after ${waitMs / 1000} s` };
}

/** @param {string[]} argv */
export function servedArgs(argv) {
  const port = Number(argv[argv.indexOf('--port') + 1]);
  const products = argv.flatMap((a, i) => (a === '--product' && argv[i + 1] ? [argv[i + 1]] : []));
  if (!argv.includes('--port') || !Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('usage: node train/ops/hub-address.mjs --served --port N [--product DIR]...');
  return { port, products };
}

/** @param {string[]} argv @param {NodeJS.ProcessEnv} env */
export function deploymentArg(argv, env) {
  if (argv.length === 0) return env.RT_DEPLOYMENT?.trim() ?? null;
  if (argv.length === 2 && argv[0] === '--deployment') return argv[1].trim();
  throw new Error('usage: node train/ops/hub-address.mjs [--deployment NAME]');
}

if (isMain(import.meta.url) && process.argv[2] === '--start' && process.argv[3]) {
  console.log(JSON.stringify(await startHub(process.argv[3])));
  process.exit(0);
} else if (isMain(import.meta.url) && process.argv[2] === '--running') {
  console.log(JSON.stringify(await runningHub()));
} else if (isMain(import.meta.url) && process.argv[2] === '--served') {
  const r = await servedHub(servedArgs(process.argv.slice(3)));
  console.log(JSON.stringify(r));
  process.exit(r.ok ? 0 : 1);
} else if (isMain(import.meta.url) && process.argv[2] === '--relaunch' && process.argv[3]) {
  const r = await launch(process.argv.slice(4), os.homedir(), { script: process.argv[3] });
  console.log(JSON.stringify(r));
  process.exit(r.started ? 0 : 1);
} else if (isMain(import.meta.url) && process.argv[2] === '--hand-over') {
  const r = await handOver();
  console.log(JSON.stringify(r));
  process.exit(r.started ? 0 : 1);
} else if (isMain(import.meta.url)) {
  try {
    const deployment = deploymentArg(process.argv.slice(2), process.env);
    console.log(JSON.stringify(await linkOf({ deployment })));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(2);
  }
}
