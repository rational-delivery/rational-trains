// @ts-check
// #2378: the deployment's one push channel, and the hand-off to the running conductor where it has no command. It imports
// nothing that imports notify.mjs, which pushes through it; conductor-push.mjs holds the station's and the receipt's half.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { deploymentOf, readJson, stateDir } from '../lib/files.mjs';
import { holdWithin } from '../lib/lock.mjs';
import { notifyCommandOf } from './settings.mjs';
import { pushDeclined } from './watchdog.mjs';

export const SPOOL = 'push-requests';
export const NO_CONDUCTOR = 'not pushed: no push command, and no running conductor to hand it to';
const LOCK_WAIT_MS = 5000;
/** #2378: a receipt no caller read within a day answers no later notice of the same words: that one is pushed again. */
const TOLD_WITHIN_MS = 86_400_000;

/** @typedef {{ supported: boolean | null, via?: string, why?: string }} Capability */
/** @typedef {{ host?: string, state?: string } | null | undefined} Remote */
/**
 * @typedef {{ key: string, id?: string, attempt?: number, conductor?: number | null, session?: { socket: string, session: string }, row?: Record<string, any>, at: string,
 *   notice?: { source: string, kind: string, severity: 'info' | 'warn' | 'action', train: number | null, text: string },
 *   state?: 'spooled' | 'put', outcome?: 'delivered' | 'failed' | null, error?: string | null, told?: boolean, receipt_at?: string, pruned?: boolean }} Entry  `notice` alone: the watchdog's
 */

/** #2378: each conductor host's push, an optional capability of its adapter; a host not named here has none known. @type {ReadonlyMap<string, (r: NonNullable<Remote>) => Capability>} */
const PUSH_HOSTS = new Map([
  ['claude', (/** @type {NonNullable<Remote>} */ r) => (r.state === 'on' ? { supported: true, via: "Claude Code's push notification, through Remote Control" } : { supported: false, why: "runs without Remote Control (an API key's session), so Claude Code's push reaches no phone" })],
]);

/** @param {Remote} remote @returns {Capability} */
export function conductorPush(remote) {
  const host = remote?.host;
  const of = remote && host ? PUSH_HOSTS.get(host) : undefined;
  if (remote && of) return of(remote);
  return { supported: null, why: `runs on a host whose push is not known (${host ?? 'its lock names none'})` };
}

/** watchdog.mjs's requestKey, copied: a test holds the two equal. @param {{ source: string, kind: string, train?: number | null, text: string }} n */
export const requestKey = (n) => createHash('sha256').update(`${n.source}\n${n.kind}\n${n.train ?? '-'}\n${n.text}`).digest('hex').slice(0, 16);

/** @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env */
export const deploymentIn = (env) => {
  try {
    return deploymentOf(env);
  } catch {
    return null;
  }
};

/** The dispatcher's state folder, where its lock, the doorbells and the spool lie; null where it cannot be read. @param {NodeJS.ProcessEnv} env */
export function stateIn(env) {
  try {
    return env.DISPATCH_STATE_DIR || stateDir(env.HOME || os.homedir(), deploymentOf(env));
  } catch {
    return null;
  }
}

/**
 * An explicitly empty WATCHDOG_NOTIFY_CMD, in the environment or as setup's saved No (#726), is the owner's off for every channel;
 * an absent one hands the push to the conductor. @param {NodeJS.ProcessEnv} env @returns {'command' | 'off' | 'conductor'}
 */
export function channelOf(env = process.env, { home = env.HOME || os.homedir(), declined = pushDeclined } = {}) {
  const cmd = notifyCommandOf(env);
  if (cmd === false || (typeof cmd === 'string' && cmd.trim())) return 'command';
  if (Object.hasOwn(env, 'WATCHDOG_NOTIFY_CMD') && !String(env.WATCHDOG_NOTIFY_CMD).trim()) return 'off';
  return declined(deploymentIn(env), home) ? 'off' : 'conductor';
}

export const spoolFile = (/** @type {string} */ dir, /** @type {string} */ key) => path.join(dir, SPOOL, `${key}.json`);

/** @template T @param {string} dir @param {() => T} work @returns {T | null} */
export function underLock(dir, work) {
  fs.mkdirSync(path.join(dir, SPOOL), { recursive: true });
  const fd = holdWithin(path.join(dir, SPOOL, '.lock'), LOCK_WAIT_MS);
  if (fd == null) return null;
  try {
    return work();
  } finally {
    fs.closeSync(fd);
  }
}

/** @param {string} file @param {Entry} entry */
export function keep(file, entry) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * Whether the lock's conductor session is open on its own socket: null where tmux could not be asked; a lock that names
 * neither is none. @param {Record<string, any> | null} lock @param {{ env: NodeJS.ProcessEnv, spawn: typeof spawnSync }} o @returns {boolean | null}
 */
export function conductorUp(lock, { env, spawn }) {
  if (typeof lock?.socket !== 'string' || typeof lock?.session !== 'string') return false;
  const status = spawn(env.DISPATCH_TMUX || 'tmux', ['-L', lock.socket, 'has-session', '-t', `=${lock.session}`], { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] })?.status;
  return typeof status === 'number' ? status === 0 : null;
}

/**
 * The dispatcher's running conductor that can push, or why none: liveness alone is no push (#2378). `notTo`, the train a report is
 * about, never pushes it: a start held at a dialog, failed or stale cannot (#2519).
 * @param {{ dir: string, env: NodeJS.ProcessEnv, spawn: typeof spawnSync, notTo?: number | null }} o @returns {{ train: number, session: { socket: string, session: string } } | { why: string }}
 */
export function pushingConductor({ dir, env, spawn, notTo = null }) {
  const lock = readJson(path.join(dir, 'dispatch-lock.json'));
  const n = Number(lock?.train);
  if (!Number.isInteger(n) || n <= 0 || conductorUp(lock, { env, spawn }) !== true) return { why: NO_CONDUCTOR };
  if (n === Number(notTo)) return { why: `not pushed: the report is about #${n}'s own conductor, which cannot push it` };
  const can = conductorPush(lock.remote);
  return can.supported === true ? { train: n, session: { socket: lock.socket, session: lock.session } } : { why: `not pushed: #${n}'s conductor ${can.why}` };
}

/**
 * The conductor channel's push for one notice: retry-stable, its key the notice's, so a notice said again reads the hand-off's
 * state and never hands it twice. Pending until the receipt; a receipt is told once, then the next notice starts a new attempt.
 * @param {Record<string, any>} row notificationRow's @param {{ env?: NodeJS.ProcessEnv, spawn?: typeof spawnSync, now?: Date, dir?: string | null, notTo?: number | null }} [o]
 * @returns {{ pushed: boolean | null, error?: string, pending?: string, again?: boolean }}
 */
export function handOff(row, { env = process.env, spawn = spawnSync, now = new Date(), dir = stateIn(env), notTo = null } = {}) {
  if (!dir) return { pushed: false, error: NO_CONDUCTOR };
  const key = requestKey({ source: row.source, kind: row.kind, train: row.train_issue, text: row.text });
  const file = spoolFile(dir, key);
  if (!fs.existsSync(file)) {
    const to = pushingConductor({ dir, env, spawn, notTo });
    if ('why' in to) return { pushed: false, error: to.why };
  }
  const done = underLock(dir, () => {
    const had = /** @type {Entry | null} */ (readJson(file));
    if (had && !had.outcome && had.id) return { pushed: false, pending: had.id, again: true };
    if (had?.outcome && !had.told && Date.now() - Date.parse(had.receipt_at ?? had.at) < TOLD_WITHIN_MS) {
      keep(file, { ...had, told: true });
      return had.outcome === 'delivered' ? { pushed: true } : { pushed: false, error: had.error ?? 'not delivered' };
    }
    const to = pushingConductor({ dir, env, spawn, notTo });
    if ('why' in to) return { pushed: false, error: to.why };
    const attempt = (had?.attempt ?? 0) + 1;
    const id = `${key}-${attempt}`;
    keep(file, { key, id, attempt, conductor: to.train, session: to.session, row: { ...row, pushed: false, push_error: `handed to #${to.train}'s conductor, pending its receipt (${id})` }, at: now.toISOString(), state: 'spooled', outcome: null });
    return { pushed: false, pending: id };
  });
  return done ?? { pushed: false, error: 'the hand-off was not written: its spool is locked' };
}

/** A hand-off's entry by its request id. @param {string | null} dir @param {string} id @returns {Entry | null} */
export const entryOf = (dir, id) => {
  const entry = dir ? /** @type {Entry | null} */ (readJson(spoolFile(dir, String(id).split('-')[0]))) : null;
  return entry?.id === id ? entry : null;
};
