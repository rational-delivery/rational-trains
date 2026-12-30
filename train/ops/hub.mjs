#!/usr/bin/env node
// @ts-check
// node train/ops/hub.mjs [--product DIR]... [--port 8787]   every project of this machine on http://127.0.0.1:<port>/d/<deployment>/, each served by its own copy (#1416)
//   RT_HUB_SUPERVISED=1, set by its unit or LaunchAgent alone: on its checkout's new code it exits NEW_CODE, to be started again (#2011)
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { kernelOf } from '../../lib/platform.mjs';
import { installOf } from '../../lib/files.mjs';
import { DEPLOYMENTS_DIR, ENV_FILE, isDeployment, isMainModule, machinePath, primaryCheckout, REGISTRY, settingsHash, stateFolder, stateRoot } from '../../lib/settings.mjs';
import { loadSqlite } from '../../lib/sqlite.mjs';
import { hubWhy, obsoleteOf } from '../../lib/deployment-obsolete.mjs';
import { SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { runner } from '../../lib/command-result.mjs';
import { linesOf, readSchedule } from '../../lib/schedule.mjs';
import { INSTALL_LAUNCHER, missingOf, readScheduleLine, TAG } from '../watch/schedule-line.mjs';
import { codeLabel, codeOf } from './code.mjs';
import { redOf } from './core/model.mjs';
import { fetcher, LOOK_MS } from './hub-fetch.mjs';
import { resumer } from './hub-upgrade.mjs';
import { addressFile, claimAddress, FIRST, ownerOf, removeAddress, SUPERVISED } from './hub-address.mjs';
import { viewerOf } from './viewer.mjs';

const ADDRESS = /Factory Center on http:\/\/127\.0\.0\.1:(\d+)\//;
const ABSOLUTE_URL = /(['"`])\/(?:core\/|events|refresh|train-quality|view\.json|can-post|refused-posts)/;
const MOVES_IDENTITY = ['RT_PRODUCT_ROOT', 'RT_LOCAL_SETTINGS_DIR', 'RT_INSTALL_ID', 'DISPATCH_STATE_DIR', 'TRAIN_WATCH_STATE_DIR', 'DISPATCH_CHECKOUT', 'DISPATCH_WORKTREE'];
const SETTINGS = new Set([...REGISTRY.flatMap((e) => [e.variable, ...(e.was ? [String(e.was)] : [])]), ...MOVES_IDENTITY, SUPERVISED]);
/** The dispatcher rewrites the snapshot every tick, 20 minutes apart; a page open reads health at least every 10. */
const SNAPSHOT_FRESH_MS = 60 * 60_000;
const HUB_RECORD = 'factory-hub.json';
/** A port's owner is kept from a conflict to the next hub's start on that port, a day at most: never a later server's. */
const RECORD_FRESH_MS = 24 * 3600_000;
/** #1865: the hub's own code as it loaded it, for the Components line. */
const HUB_CODE = codeOf(systemRoot());
/** #2011: a supervised hub's exit on its checkout's new code, EX_TEMPFAIL, which no other exit of the hub uses. */
export const NEW_CODE = 75;
/** #2011: within a minute of an update, its probes' few seconds included. */
export const SELF_CHECK_MS = 20_000;
/** #2092: a server is restarted again for the same cause only this long after the last, so a copy that stays broken is not restarted every minute. */
const CAUSE_HELD_MS = 10 * 60_000;
const HELD_CAUSES = ['folder', 'broken', 'settings'];
const ORDINAL = ['', 'first', 'second', 'third'];

/** @typedef {{ id: string, deployment: string | null, checkout: string | null, from: string, system?: string | null, runs?: Runs | null }} Project  system: the folder its schedule line runs; runs: what that line needs there */
/** @typedef {import('../watch/schedule-line.mjs').Runs} Runs */
/** @typedef {Project & { server: string | null, state: 'ready' | 'no-checkout' | 'no-worktree' | 'no-factory-center' | 'older' | 'obsolete', why: string | null }} Listed */

/** DNS rebinding and cross-site POSTs (#1371): this machine's own names for the bound port, a POST only from the page. @param {http.IncomingMessage} req @param {number} port */
export const ours = (req, port) => {
  const names = [`127.0.0.1:${port}`, `localhost:${port}`];
  const origin = req.headers.origin?.toLowerCase();
  return names.includes(req.headers.host?.toLowerCase() ?? '') && (req.method !== 'POST' || origin === undefined || names.some((n) => origin === `http://${n}`));
};

/** A child's settings are its own files': every setting and every path that moves them is dropped, the platform's names kept. @param {NodeJS.ProcessEnv} env */
export const childEnv = (env) => Object.fromEntries(Object.entries(env).filter(([name]) => !SETTINGS.has(name)));

/** The checkout a dispatcher runs from, at `origin/main`: its copy is the project's released one, its settings the primary's. @param {string} system @param {typeof runner} run */
function checkoutOf(system, run) {
  const r = run('git', ['-C', system, 'rev-parse', '--show-toplevel'], { timeout: 20_000 });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** What a schedule line runs, its environment left out: the hub's projects are printed. @param {string} line @returns {Runs | null} */
function runsOf(line) {
  const read = readScheduleLine(line);
  return read && 'script' in read ? { launcher: read.launcher, checkout: read.checkout, system: read.system, script: read.script } : null;
}

/** The checkout git reads where a line runs: a launcher's folder may not be laid yet. @param {Runs | null} runs @param {typeof runner} run */
const topOf = (runs, run) => runs && checkoutOf(runs.launcher === null ? runs.system : runs.checkout, run);

/** @param {string} file */
function hasTables(file) {
  if (!fs.existsSync(file)) return false;
  try {
    const db = new (loadSqlite().DatabaseSync)(file, { readOnly: true });
    try {
      return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' LIMIT 1").get() !== undefined;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

/** #2421: a folder under deployments/ is a deployment by its settings, its install record or a journal with tables, never by its name alone. @param {string} home @param {string} name */
function isDeploymentFolder(home, name) {
  const install = installOf(home, name);
  const installed = install != null && install.removed == null && (install.id != null || install.repo != null);
  return fs.existsSync(machinePath(home, `dispatch-${name}.env`)) || installed || hasTables(path.join(stateFolder(home, name), 'journal.db'));
}

/**
 * The state root and its deployments, each checkout from the dispatcher's schedule line; no remote is read (#1416).
 * @param {{ home: string, env: NodeJS.ProcessEnv, run?: typeof runner }} o @returns {{ projects: Project[], unread: string[] }}
 */
export function discover({ home, env, run = runner }) {
  /** @type {Map<string, Project>} */
  const found = new Map();
  const unread = [];
  const add = (/** @type {string | null} */ deployment, /** @type {string | null} */ checkout, /** @type {string} */ from, /** @type {Runs | null} */ runs = null) => {
    const id = deployment ?? FIRST;
    const had = found.get(id);
    if (!had) found.set(id, { id, deployment, checkout, from, system: runs?.system ?? null, runs });
    else if (!had.checkout && checkout) Object.assign(had, { checkout, from });
  };
  let schedule = '';
  try {
    schedule = readSchedule({ home, crontab: env.DISPATCH_CRONTAB || 'crontab' }, run);
  } catch (error) {
    unread.push(`the schedule: ${error instanceof Error ? error.message : error}`);
  }
  for (const line of linesOf(schedule).filter((l) => l.includes(TAG))) {
    const deployment = /^, deployment ([a-z0-9-]+)/.exec(line.slice(line.indexOf(TAG) + TAG.length))?.[1] ?? null;
    const runs = runsOf(line);
    if (deployment === null || isDeployment(deployment)) add(deployment, topOf(runs, run), 'schedule', runs);
  }
  const root = stateRoot(home);
  if (fs.existsSync(path.join(root, 'snapshot.json'))) add(null, null, 'state');
  const named = path.join(root, DEPLOYMENTS_DIR);
  for (const name of fs.existsSync(named) ? fs.readdirSync(named) : []) if (isDeployment(name) && isDeploymentFolder(home, name)) add(name, null, 'state');
  return { projects: [...found.values()], unread };
}

/** #2092: the cure for a worktree removed under its schedule is its install, never --product. @param {Runs} runs @param {string} missing */
const goneWhy = (runs, missing) => {
  if (missing === runs.launcher) return `the launcher its schedule runs is not there: ${missing} is gone, so every tick fails. Install it again, in manual mode: ${INSTALL_LAUNCHER}`;
  const prefix = path.basename(runs.system) === SYSTEM_FOLDER ? `${SYSTEM_FOLDER}/` : '';
  return `its dispatcher's worktree is not there: the schedule runs ${missing === runs.checkout ? 'in ' : ''}${missing}, which is gone, so every tick fails. Run ${prefix}train/dispatch.sh --install from its primary checkout, in manual mode; this list finds it again within a minute`;
};

/** Why every tick of this project fails, or null; a script gone from a folder that is there, or that git reads, is not told here. @param {Project} p @returns {string | null} */
function goneOf({ checkout, runs }) {
  const missing = runs ? missingOf(runs, fs.existsSync) : null;
  if (!runs || missing === null || (runs.launcher === null && (checkout || fs.existsSync(runs.system)))) return null;
  return goneWhy(runs, missing);
}

/** @param {Project} p */
const noCenterWhy = ({ runs }) => (runs?.launcher && !fs.existsSync(runs.system) ? `its release is not laid in ${runs.system} yet: the next tick lays it` : 'its copy has no Factory Center (train/ops/server.mjs): update its copy');

/** @param {Project} p @param {string | null} [folder] its state folder, whose obsolete mark (#2420) starts no server @returns {Listed} */
export function listed(p, folder = null) {
  const mark = folder ? obsoleteOf(folder) : null;
  if (mark) return { ...p, server: null, state: 'obsolete', why: hubWhy(/** @type {string} */ (folder), mark) };
  const gone = goneOf(p);
  if (!p.checkout && gone) return { ...p, server: null, state: 'no-worktree', why: gone };
  if (!p.checkout) return { ...p, server: null, state: 'no-checkout', why: 'its checkout is not known (no dispatcher line names one git reads): start the hub with --product <its checkout>' };
  const server = [path.join(p.checkout, 'rational-trains', 'train', 'ops', 'server.mjs'), path.join(p.checkout, 'train', 'ops', 'server.mjs')].find((f) => fs.existsSync(f)) ?? null;
  if (!server) return { ...p, server, state: 'no-factory-center', why: gone ?? noCenterWhy(p) };
  let page = '';
  try {
    page = fs.readFileSync(path.join(path.dirname(server), 'index.html'), 'utf8');
  } catch {
    page = '';
  }
  if (!page || ABSOLUTE_URL.test(page)) return { ...p, server, state: 'older', why: 'its copy is older than the hub: its page asks for its files at the root, so it opens on its own server only' };
  return { ...p, server, state: 'ready', why: gone };
}

const ageOf = (/** @type {unknown} */ at, /** @type {number} */ now) => now - Date.parse(String(at));

/** @param {any} snapshot @param {number} now @returns {string | null} */
function snapshotUnread(snapshot, now) {
  if (!snapshot) return 'no snapshot';
  if (!(ageOf(snapshot.at, now) <= SNAPSHOT_FRESH_MS)) return `the snapshot is older than an hour (${snapshot.at ?? 'no time'})`;
  return Array.isArray(snapshot.status?.trains) ? null : 'the snapshot lists no trains';
}

/**
 * A project's trains running and red health findings from the files its own processes wrote: no child, no MCP call (#1424).
 * Each is null with its reason when missing, failed or stale.
 * @param {{ snapshot: any, record: any }} files @param {number} [now]
 * @returns {{ running: number | null, running_why: string | null, red: number | null, red_why: string | null, health_at: string | null }}
 */
export function countsOf({ snapshot, record }, now = Date.now()) {
  const running_why = snapshotUnread(snapshot, now);
  const { red, why: red_why, at } = redOf(record, now);
  return {
    running: running_why ? null : snapshot.status.trains.filter((/** @type {any} */ t) => t?.state === 'running').length,
    running_why,
    red,
    red_why,
    health_at: red_why ? null : at,
  };
}

const json = (/** @type {string} */ file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

/** @param {string | null} folder */
const countsIn = (folder) => countsOf(folder ? { snapshot: json(path.join(folder, 'snapshot.json')), record: json(path.join(folder, 'ops-center.json')) } : { snapshot: null, record: null });

/** @param {Project} p @param {string} home */
const folderOf = (p, home) => (p.id === FIRST ? stateRoot(home) : p.deployment ? stateFolder(home, p.deployment) : null);

/**
 * What already listens on the port: a hub, a Factory Center started on its own before the hub, or anything else (#1424).
 * @param {number} port @returns {Promise<{ kind: 'hub' } | { kind: 'factory-center', repo: string | null } | { kind: 'unknown' }>}
 */
export async function holderOf(port) {
  const get = async (/** @type {string} */ at) => {
    try {
      const r = await fetch(`http://127.0.0.1:${port}${at}`, { signal: AbortSignal.timeout(3000) });
      return { status: r.status, body: await r.json().catch(() => null) };
    } catch {
      return null;
    }
  };
  if (Array.isArray((await get('/deployments.json'))?.body?.deployments)) return { kind: 'hub' };
  const view = await get('/view.json');
  if (view?.status === 200 && view.body?.views?.line?.meta) return { kind: 'factory-center', repo: view.body.views.line.meta.repo ?? null };
  if (view?.status === 503 && view.body?.error === 'no data yet') return { kind: 'factory-center', repo: null };
  return { kind: 'unknown' };
}

/** @param {Listed} p */
const systemOf = (p) => path.resolve(/** @type {string} */ (p.server), '..', '..', '..');

/** #2092: a folder removed and made again at its path is another folder: its inode may be reused, its birth time is not. @param {string} dir */
const identityOf = (dir) => {
  const s = fs.statSync(dir, { throwIfNoEntry: false });
  return s ? `${s.dev}:${s.ino}:${s.birthtimeMs}` : null;
};

/** What a copy prints, run from its checkout with its own settings; null when it fails. @param {Listed} p @param {string} script @param {string[]} args @returns {Promise<string | null>} */
const ask = (p, script, args) => new Promise((resolve) => {
  execFile(process.execPath, [path.join(systemOf(p), script), ...args], { cwd: p.checkout ?? undefined, env: childEnv(process.env), timeout: 15_000 }, (error, stdout) => resolve(error ? null : stdout.trim()));
});

/** The names a project goes by, as its own copy reports them (#1415: never read from its files). @param {Listed} p */
async function namesOf(p) {
  if (!p.server) return { name: null, repo: null };
  const [name, repo] = await Promise.all([ask(p, 'lib/config.mjs', ['systemName']), ask(p, 'lib/config.mjs', ['repo'])]);
  return { name: name || null, repo: repo || null };
}

export function argsOf(/** @type {string[]} */ argv) {
  const products = [];
  let port = 8787;
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if (flag === '--product' && value) products.push(path.resolve(value));
    else if (flag === '--port' && /^\d{1,5}$/.test(value ?? '') && Number(value) <= 65535) port = Number(value);
    else throw new Error(`usage: node train/ops/hub.mjs [--product DIR]... [--port N]; not ${JSON.stringify(flag)}`);
  }
  return { products, port };
}

const LIST_PAGE = fs.readFileSync(new URL('./hub.html', import.meta.url), 'utf8');

const log = (/** @type {string} */ line) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`);
const reply = (/** @type {http.ServerResponse} */ res, /** @type {number} */ code, /** @type {string} */ type, /** @type {string} */ body) => {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
};

/**
 * The port held: another hub is reused, a Factory Center on its own is named with its project, kept for the move of
 * the browser's state on that address, and anything else is reported; nothing is ever stopped (#1424).
 * @param {number} port @param {() => Promise<{ id: string, repo: string | null }[]>} rows @param {string} record
 */
export async function conflict(port, rows, record) {
  const held = await holderOf(port);
  if (held.kind === 'hub') return { code: 0, line: `a hub already serves http://127.0.0.1:${port}/: open that` };
  if (held.kind === 'unknown') return { code: 1, line: `port ${port} is held by a program that is not a Factory Center, and nothing was stopped: free the port, or start the hub on another with --port N (0 takes a free one)` };
  const repo = held.repo;
  const ids = repo ? (await rows()).filter((r) => r.repo === repo).map((r) => r.id) : [];
  const owner = ids.length === 1 ? ids[0] : null;
  let kept = false;
  try {
    fs.mkdirSync(path.dirname(record), { recursive: true });
    fs.writeFileSync(record, JSON.stringify({ ...json(record), [port]: owner ? { owner, repo, at: new Date().toISOString() } : undefined }));
    kept = Boolean(owner);
  } catch (error) {
    log(`${record} not written: ${error instanceof Error ? error.message : error}`);
  }
  const moves = kept ? `; this browser's state on that address then moves into /d/${owner}/` : '';
  return { code: 3, line: `port ${port} is held by ${repo ? `${repo}'s` : 'a'} Factory Center started on its own, before the hub, and nothing was stopped: stop it (Ctrl+C where it runs, or kill the pid its start gave), then start the hub again${moves}` };
}

/** The port's owner, once: read and removed, and only when the conflict that kept it is recent. @param {string} record @param {number} port */
export function taken(record, port) {
  const all = json(record);
  const had = all?.[port] ?? null;
  if (!had) return null;
  try {
    fs.writeFileSync(record, JSON.stringify({ ...all, [port]: undefined }));
  } catch (error) {
    log(`${record} not written: ${error instanceof Error ? error.message : error}`);
  }
  return Date.now() - Date.parse(had.at) <= RECORD_FRESH_MS ? had : null;
}

/** `open` counts the page's requests in flight, event streams excluded; `started`, `folder`, `settings` and `timed` are the copy, its folder, its settingsHash and its settings file's time as read at the spawn; `at` its port once it listens. @typedef {{ proc: import('node:child_process').ChildProcess, port: Promise<number>, open: number, started: import('./code.mjs').Code, folder: string | null, settings: string | null, timed: string | null, at?: number }} Kid */

/** #2285: the rational-trains.env the loader reads for a checkout, with its time and size, what a guard older than #2093 took for its settings; null where none is read. @param {string | null} checkout @returns {string | null} */
const timedOf = (checkout) => {
  for (const dir of checkout ? [checkout, primaryCheckout(checkout)] : []) {
    const file = dir && path.join(dir, ENV_FILE);
    let st;
    try {
      st = file ? fs.statSync(file, { throwIfNoEntry: false }) : undefined;
    } catch {
      return null;
    }
    if (st) return st.isFile() ? `${file}:${st.mtimeMs}:${st.size}` : null;
  }
  return null;
};

/** #2093 shipped in 0.8.1: a copy before it takes a settings file's new time for a change. @param {string | null} version */
const timesSettings = (version) => {
  const v = /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? '')?.slice(1).map(Number);
  return v ? v[0] === 0 && (v[1] < 8 || (v[1] === 8 && v[2] < 1)) : false;
};
/** @typedef {{ at: string, why: string }} Restarted */
/**
 * @typedef {{ home: string, env: NodeJS.ProcessEnv, run: typeof runner, asked: Listed[], startMs: number, record: string,
 *   kids: Map<string, Kid>, known: Map<string, Listed>, found: Map<string, Listed>, foundAt: number, told: Set<string>, asking: Promise<void> | null,
 *   restarted: Map<string, Restarted>, causes: Map<string, { at: number, n: number }>,
 *   names: Map<string, { at: number, names: Promise<{ name: string | null, repo: string | null }> }>,
 *   legacy: { owner: string | null, repo: string, at: string } | null,
 *   supervised: boolean, service: string | null, root: string, code: import('./code.mjs').Code, open: number, leaving: boolean }} Hub  open: the hub's own requests in flight; root and code: its checkout and the code it started with
 */

/** @param {{ home: string, env: NodeJS.ProcessEnv, run?: typeof runner, asked?: Listed[], startMs?: number, supervised?: boolean, service?: string | null, root?: string, code?: import('./code.mjs').Code }} o @returns {Hub} */
export function hubOf({ home, env, run = runner, asked = [], startMs = 60_000, supervised = false, service = null, root = systemRoot(), code = HUB_CODE }) {
  return { home, env, run, asked, startMs, record: path.join(stateRoot(home), HUB_RECORD), kids: new Map(), restarted: new Map(), causes: new Map(), known: new Map(), found: new Map(), foundAt: 0, told: new Set(), asking: null, names: new Map(), legacy: null, supervised, service, root, code, open: 0, leaving: false };
}

/** #2217: the systemd unit or LaunchAgent that runs this hub, null where none does: a terminal's own XPC name is none. @param {NodeJS.ProcessEnv} [env] @param {NodeJS.Platform} [platform] */
export function ownService(env = process.env, platform = kernelOf()) {
  if (platform !== 'darwin') return ownerOf(process.pid, platform) ?? null;
  const label = env.XPC_SERVICE_NAME ?? '';
  return label && label !== '0' && !label.startsWith('application.') ? label : null;
}

/** A copy that did not answer keeps the name it had (#1457), never its folder's. @param {string} checkout @param {Listed | null} [had] @returns {Promise<Listed>} */
export async function productOf(checkout, had = null) {
  const p = listed({ id: '', deployment: null, checkout, from: '--product' });
  const deployment = p.server ? await ask(p, 'lib/files.mjs', ['--deployment']) : null;
  if (deployment === null && had?.id) return { ...p, id: had.id, deployment: had.deployment };
  const id = deployment === '' ? FIRST : deployment && isDeployment(deployment) ? deployment : path.basename(checkout).toLowerCase().replace(/[^a-z0-9-]+/g, '-');
  return { ...p, id, deployment: deployment || null };
}

/** The discovered projects, each --product copy over them, its state folder's obsolete mark (#2420) read as theirs. @param {Hub} hub */
const merged = (hub) => new Map([...hub.found, ...hub.asked.map((p) => /** @type {[string, Listed]} */ ([p.id, listed(p, folderOf(p, hub.home))]))]);

/** @param {Hub} hub @param {number} [now] */
function projectsOf(hub, now = Date.now()) {
  if (now - hub.foundAt < 30_000) return hub.known;
  const { projects: seen, unread } = discover({ home: hub.home, env: hub.env, run: hub.run });
  for (const line of unread.filter((l) => !hub.told.has(l))) log(`unread: ${line}`);
  hub.told = new Set(unread);
  hub.found = new Map(seen.map((p) => [p.id, listed(p, folderOf(p, hub.home))]));
  const again = hub.foundAt > 0;
  hub.asked = hub.asked.map((p) => listed(p));
  hub.known = merged(hub);
  hub.foundAt = now;
  if (again) askAgain(hub);
  return hub.known;
}

/** #1457: a --product copy updated since may name another deployment; its answer replaces the entry once in. @param {Hub} hub */
function askAgain(hub) {
  if (hub.asking || !hub.asked.length) return;
  hub.asking = Promise.all(hub.asked.map((p) => productOf(/** @type {string} */ (p.checkout), p)))
    .then((fresh) => {
      const gone = hub.asked.filter((p) => !fresh.some((f) => f.id === p.id) && !hub.found.has(p.id));
      hub.asked = fresh;
      hub.known = merged(hub);
      for (const p of gone) hub.kids.get(p.id)?.proc.kill('SIGTERM');
    })
    .catch((error) => log(`the --product copies not asked again: ${error instanceof Error ? error.message : error}`))
    .finally(() => {
      hub.asking = null;
    });
}

/** @param {Hub} hub @param {Listed} p */
function namedOf(hub, p) {
  const had = hub.names.get(p.id);
  if (had && Date.now() - had.at < 60_000) return had.names;
  const next = { at: Date.now(), names: namesOf(p) };
  hub.names.set(p.id, next);
  return next.names;
}

/** @param {Hub} hub @param {Listed} p */
async function rowOf(hub, p) {
  const { name, repo } = await namedOf(hub, p);
  const url = p.state === 'ready' ? `/d/${p.id}/` : null;
  return { id: p.id, deployment: p.deployment, name: name ?? p.deployment ?? repo?.split('/').pop() ?? p.id, repo, checkout: p.checkout, state: p.state, why: p.why, open: hub.kids.has(p.id), restarted: hub.restarted.get(p.id) ?? null, url, ...countsIn(folderOf(p, hub.home)) };
}

/** @param {Hub} hub */
const rowsOf = (hub) => Promise.all([...projectsOf(hub).values()].map((p) => rowOf(hub, p)));

/** @param {(line: string) => void} onLine */
function linesFrom(onLine) {
  let part = '';
  return (/** @type {Buffer} */ chunk) => {
    const got = (part + chunk).split('\n');
    part = got.pop() ?? '';
    for (const line of got.filter(Boolean)) onLine(line);
  };
}

/** @param {import('node:child_process').ChildProcess} proc @param {string} id @param {number} ms @param {() => void} gone @returns {Promise<number>} */
function addressOf(proc, id, ms, gone) {
  return new Promise((resolve, reject) => {
    let last = '';
    const timer = setTimeout(() => {
      reject(new Error(`no address in ${ms / 1000} s: ${last}`));
      proc.kill();
    }, ms);
    const onLine = linesFrom((line) => {
      last = line;
      log(`${id}: ${line}`);
      const m = ADDRESS.exec(line);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    });
    proc.stdout?.on('data', onLine);
    proc.stderr?.on('data', onLine);
    proc.on('exit', (code) => {
      clearTimeout(timer);
      gone();
      log(`${id}: its Factory Center exited (${code})`);
      reject(new Error(`exited ${code}: ${last}`));
    });
    proc.on('error', (error) => {
      clearTimeout(timer);
      gone();
      log(`${id}: its Factory Center could not start: ${error.message}`);
      reject(error);
    });
  });
}

/** A child that died is forgotten, so the next request starts it again. @param {Hub} hub @param {Listed} p */
function childOf(hub, p) {
  const had = hub.kids.get(p.id);
  if (had) return had.port;
  const settings = settingsHash(p.checkout);
  const timed = timedOf(p.checkout);
  const proc = spawn(process.execPath, [/** @type {string} */ (p.server), '--product', /** @type {string} */ (p.checkout), '--port', '0', '--hub', String(process.pid)], { cwd: p.checkout ?? undefined, env: childEnv(process.env), stdio: ['ignore', 'pipe', 'pipe'] });
  log(`${p.id}: starting its Factory Center (${p.server})`);
  /** @type {Kid} */
  const kid = { proc, port: addressOf(proc, p.id, hub.startMs, () => void (hub.kids.get(p.id) === kid && hub.kids.delete(p.id))), open: 0, started: codeOf(systemOf(p)), folder: identityOf(systemOf(p)), settings, timed };
  kid.port.then((at) => (kid.at = at), () => {});
  hub.kids.set(p.id, kid);
  return kid.port;
}

/** An answer cut short upstream is cut short to the browser, so its EventSource reconnects (#1495). @param {http.IncomingMessage} r @param {http.ServerResponse} res */
function relay(r, res) {
  res.writeHead(r.statusCode ?? 502, r.headers);
  r.on('error', () => res.destroy());
  r.on('close', () => {
    if (!r.complete) res.destroy();
  });
  r.pipe(res);
}

/** @param {Hub} hub @param {Listed} p @param {string} rest @param {{ req: http.IncomingMessage, res: http.ServerResponse }} pair */
async function proxy(hub, p, rest, { req, res }) {
  const port = childOf(hub, p);
  const kid = /** @type {Kid} */ (hub.kids.get(p.id));
  let counted = true;
  kid.open += 1;
  const done = () => {
    if (counted) kid.open -= 1;
    counted = false;
  };
  res.on('close', done);
  let to;
  try {
    to = await port;
  } catch (error) {
    return reply(res, 502, 'text/plain; charset=utf-8', `${p.id}: its Factory Center did not start: ${error instanceof Error ? error.message : error}\n`);
  }
  const host = `127.0.0.1:${to}`;
  const headers = { ...req.headers, host, ...(req.headers.origin === undefined ? {} : { origin: `http://${host}` }) };
  delete headers.referer;
  const up = http.request({ host: '127.0.0.1', port: to, method: req.method, path: rest, headers }, (r) => {
    if (String(r.headers['content-type']).startsWith('text/event-stream')) done();
    relay(r, res);
  });
  up.on('error', (error) => {
    if (res.headersSent) return void res.destroy();
    reply(res, 502, 'text/plain; charset=utf-8', `${p.id}: ${error.message}\n`);
  });
  res.on('close', () => {
    if (!res.writableFinished) up.destroy();
  });
  req.pipe(up);
}

/** @param {string | undefined} raw */
function urlOf(raw) {
  try {
    return new URL(raw ?? '/', 'http://127.0.0.1');
  } catch {
    return null;
  }
}

/** Ids are `[a-z0-9-]`: the path's own text is looked up, never decoded (#1495). @param {Hub} hub @param {URL} url @param {http.IncomingMessage} req @param {http.ServerResponse} res */
function toProject(hub, url, req, res) {
  const m = /^\/d\/([^/]+)(\/.*)?$/.exec(url.pathname);
  if (m && !/^[a-z0-9-]+$/.test(m[1])) return reply(res, 400, 'text/plain; charset=utf-8', 'not a project id: / lists them\n');
  const p = m ? projectsOf(hub).get(m[1]) : undefined;
  if (!m || !p) return reply(res, 404, 'text/plain; charset=utf-8', 'no such project here: / lists them\n');
  if (!m[2]) {
    res.writeHead(301, { location: `/d/${m[1]}/${url.search}` });
    return res.end();
  }
  if (p.state !== 'ready') return reply(res, 404, 'text/plain; charset=utf-8', `${p.id}: ${p.why}\n`);
  if (m[2] === '/restart' && req.method === 'POST') return reply(res, 202, 'application/json; charset=utf-8', JSON.stringify({ restarted: restartOne(hub, p.id) }));
  return void proxy(hub, p, `${m[2]}${url.search}`, { req, res });
}

/** #2091: the one project of this machine opens at once, when it can; `/?list` shows the list always. @param {Map<string, Listed>} known */
const soleReady = (known) => {
  const [p, ...more] = known.values();
  return p?.state === 'ready' && !more.length ? p.id : null;
};

/** The hub's own answers, for which no project's server is started. @param {Hub} hub @param {string} pathname */
function ownAnswer(hub, pathname) {
  if (pathname === '/hub.json') return { pid: process.pid, ...hub.code, supervised: hub.supervised, service: hub.service, servers: Object.fromEntries([...hub.kids].map(([id, kid]) => [id, kid.started])), restarted: Object.fromEntries(hub.restarted) };
  if (pathname === '/viewer.json') return viewerOf({ home: hub.home, version: hub.code.version, rows: [...projectsOf(hub).values()].map((p) => ({ ...p, folder: folderOf(p, hub.home) })) });
  return null;
}

/** @param {Hub} hub @param {http.IncomingMessage} req @param {http.ServerResponse} res */
function handle(hub, req, res) {
  if (!ours(req, req.socket.localPort ?? 0)) {
    res.writeHead(403);
    return res.end();
  }
  const url = urlOf(req.url);
  if (!url) return reply(res, 400, 'text/plain; charset=utf-8', 'not an address this hub reads: / lists the projects\n');
  const pick = url.searchParams.get('d');
  if (url.pathname === '/' && pick) {
    res.writeHead(302, { location: `/d/${encodeURIComponent(pick)}/` });
    return res.end();
  }
  if (req.method === 'GET' && url.pathname === '/') {
    const only = url.searchParams.has('list') ? null : soleReady(projectsOf(hub));
    if (!only) return reply(res, 200, 'text/html; charset=utf-8', LIST_PAGE);
    res.writeHead(302, { location: `/d/${only}/`, 'cache-control': 'no-store' });
    return res.end();
  }
  const own = req.method === 'GET' ? ownAnswer(hub, url.pathname) : null;
  if (own) return reply(res, 200, 'application/json; charset=utf-8', JSON.stringify(own));
  if (req.method === 'GET' && url.pathname === '/deployments.json') {
    hub.open += 1;
    res.on('close', () => (hub.open -= 1));
    return void rowsOf(hub).then((r) => reply(res, 200, 'application/json; charset=utf-8', JSON.stringify({ deployments: r, legacy: hub.legacy })));
  }
  return toProject(hub, url, req, res);
}

/** @param {Hub} hub @param {number} port @returns {Promise<{ server: http.Server, port: number } | { code: number, line: string }>} */
export function serve(hub, port) {
  const server = http.createServer((req, res) => handle(hub, req, res));
  return new Promise((resolve) => {
    server.on('error', (/** @type {NodeJS.ErrnoException} */ error) => resolve(error.code === 'EADDRINUSE' ? conflict(port, () => rowsOf(hub), hub.record) : { code: 1, line: error.message }));
    server.listen(port, '127.0.0.1', () => {
      const at = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
      hub.legacy = taken(hub.record, at);
      resolve({ server, port: at });
    });
  });
}

/** #2011: where a hub its service runs holds the port already, EX_CONFIG: the unit's RestartPreventExitStatus starts it no more. */
export const HELD = 78;

/** The hub on the port's /hub.json; null where none answers it. @param {number} port @returns {Promise<{ pid?: number, supervised?: boolean } | null>} */
async function hubAt(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/hub.json`, { signal: AbortSignal.timeout(3000) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

/**
 * #2011: a supervised hub takes its port from a hub started by hand, which never restarts on new code: that one is stopped, then
 * the port listened on again. Another supervised hub keeps it, and this one exits HELD rather than restart every few seconds.
 * @param {Hub} hub @param {number} port @returns {ReturnType<typeof serve>}
 */
export async function serveOwn(hub, port, stopMs = 15_000) {
  const first = await serve(hub, port);
  if (!hub.supervised || !('code' in first) || first.code !== 0) return first;
  const held = await hubAt(port);
  if (held?.supervised) return { code: HELD, line: `${first.line}: its service runs it, so this one ends and is not started again` };
  if (Number.isInteger(held?.pid)) {
    const pid = /** @type {number} */ (held?.pid);
    log(`the hub on port ${port} (pid ${pid}) was started by hand and never restarts on new code: stopped, so the service's serves there`);
    process.kill(pid, 'SIGTERM');
    // The port itself, not the hub's answer or its process state: an ending hub holds the port a while after it stops answering.
    for (const end = Date.now() + stopMs; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
      const taken = await serve(hub, port);
      if (!('code' in taken)) return taken;
    }
    return { code: 1, line: `the hub started by hand (pid ${pid}) did not free port ${port} in ${stopMs / 1000} s` };
  }
  const again = await serve(hub, port);
  return 'code' in again && again.code === 0 ? { code: HELD, line: `${again.line}: it tells no pid to stop, so this one ends and is not started again` } : again;
}

/** What a running server says it loaded; null from a copy older than its /code.json. @param {number} port @returns {Promise<(import('./code.mjs').Code & { busy: boolean, broken?: string | null }) | null>} */
async function codeAt(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/code.json`, { signal: AbortSignal.timeout(3000) });
    const body = r.ok ? await r.json() : null;
    return typeof body?.code === 'string' ? body : null;
  } catch {
    return null;
  }
}

/** @param {Hub} hub @param {string} id @param {string} key */
const held = (hub, id, key) => Date.now() - (hub.causes.get(`${id} ${key}`)?.at ?? -Infinity) < CAUSE_HELD_MS;

/**
 * Why a server is restarted, if it is: its copy moved (#1862), its folder was made again, its MCP fails to import (#2092), or its settings changed (#2093).
 * @param {Hub} hub @param {string} id @param {Kid} kid @param {{ ran: Awaited<ReturnType<typeof codeAt>>, system: string, folder: string, copy: import('./code.mjs').Code, settings: string | null, timed: string | null }} now
 * @returns {{ key: string, why: string } | null}
 */
function causeOf(hub, id, kid, { ran, system, folder, copy, settings, timed }) {
  const loaded = ran ?? kid.started;
  if (loaded.version !== copy.version || loaded.code !== copy.code) return { key: 'code', why: `it runs ${codeLabel(loaded)}, its copy is ${codeLabel(copy)}` };
  const causes = [
    kid.folder !== null && folder !== kid.folder ? { key: 'folder', why: `its code folder was removed and made again (${system})` } : null,
    typeof ran?.broken === 'string' && ran.broken ? { key: 'broken', why: `its status MCP fails to import its tools (${ran.broken})` } : null,
    settings !== null && settings !== kid.settings ? { key: 'settings', why: `its settings changed (${settings.slice(0, settings.lastIndexOf(':'))})` } : null,
    timesSettings(copy.version) && settings !== null && timed !== null && kid.timed !== null && timed !== kid.timed
      ? { key: 'settings', why: `its settings file's time moved (${timed.split(':').slice(0, -2).join(':')}); its copy ${copy.version} takes a settings file's time for a change: update the copy to 0.8.1 or newer` }
      : null,
  ];
  return causes.find((c) => c && !held(hub, id, c.key)) ?? null;
}

/** The server ended, its next request starts it again; its cause kept for its page. @param {Hub} hub @param {string} id @param {Kid} kid @param {{ key: string, why: string }} cause */
function restart(hub, id, kid, { key, why }) {
  const now = Date.now();
  const n = HELD_CAUSES.includes(key) ? (hub.causes.get(`${id} ${key}`)?.n ?? 0) + 1 : 1;
  if (HELD_CAUSES.includes(key)) hub.causes.set(`${id} ${key}`, { at: now, n });
  hub.restarted.set(id, { at: new Date(now).toISOString(), why });
  const line = `${id}: restarting its Factory Center: ${why}${n > 1 ? `; the ${ORDINAL[n] ?? `${n}th`} restart for this cause since the hub started` : ''}`;
  log(line);
  hub.kids.delete(id);
  kid.proc.kill('SIGTERM');
  return line;
}

/**
 * #1862, #2092, #2093: a project's server whose loaded code is not its checkout's copy, whose code folder was made again, whose
 * status MCP fails to import, or whose settings changed, is ended while nothing of its page is in flight; the next request starts it again. Nothing is
 * restarted while its folder is not there or its copy cannot be read, which the next server could not start from, settings that cannot be read are no cause, and a folder, import or settings cause waits CAUSE_HELD_MS after its last
 * restart. Returns the lines it logged.
 * @param {Hub} hub
 */
export async function restartStale(hub) {
  const said = [];
  for (const [id, kid] of [...hub.kids]) {
    const p = hub.known.get(id);
    const at = await kid.port.catch(() => null);
    if (!p?.server || at === null || kid.open > 0) continue;
    const ran = await codeAt(at);
    const system = systemOf(p);
    const folder = identityOf(system);
    const copy = codeOf(system);
    if (ran?.busy || kid.open > 0 || hub.kids.get(id) !== kid || folder === null || copy.code === null) continue;
    const cause = causeOf(hub, id, kid, { ran, system, folder, copy, settings: settingsHash(p.checkout), timed: timedOf(p.checkout) });
    if (cause) said.push(restart(hub, id, kid, cause));
  }
  return said;
}

/** #1865: the Restart its page asks for ends that project's server alone; its next request starts the copy's code. @param {Hub} hub @param {string} id */
function restartOne(hub, id) {
  const kid = hub.kids.get(id);
  if (!kid) return false;
  restart(hub, id, kid, { key: 'asked', why: `asked from its page: it ran ${codeLabel(kid.started)}` });
  return true;
}

/**
 * #2011: a supervised hub whose checkout's code is not the code it started with ends its servers and exits NEW_CODE, for its
 * service manager to start the new code; only while nothing of a page loads (no request in flight, no server starting, none
 * busy with work it answered before it ended), as read again after the probes, and once. Returns the line it logged.
 * @param {Hub} hub @param {(code: number) => void} [exit]
 */
export async function restartSelf(hub, exit = (code) => process.exit(code)) {
  if (!hub.supervised || hub.leaving) return null;
  const now = codeOf(hub.root);
  if (now.code === null || (now.version === hub.code.version && now.code === hub.code.code)) return null;
  const kids = [...hub.kids];
  const quiet = () => hub.open === 0 && hub.kids.size === kids.length && kids.every(([id, kid]) => hub.kids.get(id) === kid && kid.open === 0 && kid.at !== undefined);
  if (!quiet()) return null;
  const busy = await Promise.all(kids.map(([, kid]) => codeAt(/** @type {number} */ (kid.at)).then((c) => c?.busy === true)));
  if (busy.some(Boolean) || !quiet() || hub.leaving) return null;
  hub.leaving = true;
  const line = `restarting the hub: it runs ${codeLabel(hub.code)}, its checkout is ${codeLabel(now)}`;
  log(line);
  endChildren(hub);
  exit(NEW_CODE);
  return line;
}

/** @param {Hub} hub */
export function endChildren(hub) {
  for (const { proc } of hub.kids.values()) proc.kill('SIGTERM');
}

/** Every live deployment's checkout here, found again: one scheduled since has its say too (#2674). @param {Hub} hub @param {number} [now] */
export const checkoutsOf = (hub, now) => [...projectsOf(hub, now).values()].flatMap((p) => (p.state === 'obsolete' || !p.checkout ? [] : [p.checkout]));

/** What the hub does by itself every LOOK_MS, each with the words for a look that failed. @param {ReturnType<typeof hubOf>} hub @returns {[() => Promise<void>, string][]} */
export function looksOf(hub) {
  const bare = childEnv(hub.env);
  // As discovered: a --product of the same name stands in its place among the pages, and is on the schedule all the same.
  const known = () => (projectsOf(hub), [...hub.found.values()].flatMap((p) => (p.state !== 'obsolete' && p.from === 'schedule' ? [p.id] : [])));
  return [
    [fetcher({ home: hub.home, env: hub.env, bare, checkouts: () => checkoutsOf(hub), log }), 'the next release not checked'],
    [resumer({ home: hub.home, bare, known, log }), 'an upgrade that waited is not started'],
  ];
}

async function main() {
  const { products, port } = argsOf(process.argv.slice(2));
  const hub = hubOf({ home: os.homedir(), env: process.env, asked: await Promise.all(products.map((p) => productOf(p))), supervised: process.env[SUPERVISED] === '1', service: ownService() });
  const served = await serveOwn(hub, port);
  if ('code' in served) {
    (served.code ? console.error : console.log)(`hub: ${served.line}`);
    process.exit(served.code);
  }
  process.on('exit', () => endChildren(hub));
  setInterval(() => void restartStale(hub).catch((error) => log(`stale servers not checked: ${error instanceof Error ? error.message : error}`)), 60_000).unref();
  if (hub.supervised) setInterval(() => void restartSelf(hub).catch((error) => log(`the hub's own code not checked: ${error instanceof Error ? error.message : error}`)), SELF_CHECK_MS).unref();
  for (const [look, not] of looksOf(hub)) setInterval(() => void look().catch((error) => log(`${not}: ${error instanceof Error ? error.message : error}`)), LOOK_MS).unref();
  for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM'])) process.on(signal, () => process.exit(0));
  const not = await advertise(addressFile(hub.home), served.port);
  // hub-address.mjs's launch() takes this line as started, and what it returns to reads the address: #2680
  log(`Factory Center hub on http://127.0.0.1:${served.port}/ (${[...projectsOf(hub).keys()].join(', ') || 'no project'})`);
  if (not) log(not);
}

/** The first live hub keeps the file: its port's browser state is the person's (#1643). @param {string} file @param {number} port @returns {Promise<string | null>} why the file does not name this hub */
async function advertise(file, port, pid = process.pid) {
  try {
    const held = await claimAddress(file, { port, pid });
    if (held) return `${file} names the hub on ${held.url} (pid ${held.pid}), which answers: left as it is`;
    process.on('exit', () => removeAddress(file, pid));
    return null;
  } catch (error) {
    return `${file} not written: ${error instanceof Error ? error.message : error}`;
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(2);
  });
}

