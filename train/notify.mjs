#!/usr/bin/env node
// @ts-check
// node rational-trains/train/notify.mjs --record     the rows on stdin, as JSON: the bounded write notify() waits for
// The notifications table's one writer (#1272): a notice is its journal row before any push, its push's outcome a second row.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMain } from '../lib/main.mjs';
import { scrub } from '../cloud-reviewer/lib/scrub.mjs';
import { config } from '../lib/config.mjs';
import { namesOf } from '../lib/settings.mjs';
import { qualityOff, record } from '../quality/record.mjs';
import { hostHere } from './gh-bounded.mjs';
import { channelOf, handOff } from './push-handoff.mjs';
import { PENDING_PUSH } from './push-verdict.mjs';
import { notifyCommandOf } from './settings.mjs';
import { letsThrough, readUi } from './watch/ui-settings.mjs';

export const PENDING = 'not pushed yet';
export { PENDING_PUSH };
const RECORD_MS = 25_000;
const SELF = fileURLToPath(import.meta.url);
export const NO_TOPIC = 2;
/** @type {Readonly<Record<string, 'action' | 'warn'>>} a kind not named here is info */
const SEVERITY = Object.freeze({ report: 'action', question: 'action', waits: 'action', billing: 'action', health: 'action', stall: 'warn', refused: 'warn', pause: 'warn', unreadable: 'warn' });

/** @typedef {{ source?: string, kind?: string, severity?: 'info' | 'warn' | 'action', train?: number | null, car?: number | null, text: string, link?: string | null, finding_id?: string | null }} Notice */
/** @typedef {{ pushed: boolean | null, error?: string | null, pending?: string, again?: boolean }} Outcome */
/** @typedef {(rows: Record<string, unknown>[]) => unknown} Journal */
/** @typedef {(severity: 'info' | 'warn' | 'action', row: Record<string, any>) => Outcome | boolean | null} Push */

/** #1651: the machine's notifications level, from the HOME the push runs under. @param {NodeJS.ProcessEnv} [env] */
export const levelOf = (env = process.env) => readUi(env.HOME || os.homedir()).notifications;
/** #1651: a held push's row, never a failure, so nothing retries it. @param {string} level */
export const heldBy = (level) => `held: notifications are ${level}`;

/** Nothing when the config has none: the push still goes, without a link and under the repository's title. An installed notify.sh reads its names from here alone (#470). */
export function repoEnv(cfg = config) {
  try {
    const c = cfg();
    const { name } = namesOf(() => c);
    return { RT_REPO_OWNER: c.repoOwner, RT_REPO_NAME: c.repoName, ...(c.deployment ? { RT_DEPLOYMENT: c.deployment } : {}), ...(name ? { RT_SYSTEM_NAME: name } : {}) };
  } catch {
    return {};
  }
}

/** The addresses of the repository a push's environment names, on the deployment's host; null where it names none. @param {Record<string, string | undefined>} env */
const urlsOf = ({ RT_REPO_OWNER: owner, RT_REPO_NAME: name }) => (owner && name ? hostHere().templates(`${owner}/${name}`) : null);

/** What a push command is run with: notify.sh writes no address, so it is handed an issue's (#2914). @param {Record<string, string | undefined>} env @returns {NodeJS.ProcessEnv} */
export function pushEnv(env) {
  const urls = urlsOf(env);
  return { ...env, ...(urls ? { RT_ISSUE_URL: urls.issue } : {}) };
}

const words = (/** @type {unknown} */ v, /** @type {number} */ max) => (v == null || String(v).trim() === '' ? null : String(v).trim().slice(0, max));
const issueOf = (/** @type {unknown} */ v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

/** @param {Notice} n @param {{ now?: Date, repo?: Record<string, string | undefined> }} [o] */
export function notificationRow(n, { now = new Date(), repo = repoEnv() } = {}) {
  const text = scrub(n.text).slice(0, 4000);
  const source = words(n.source, 40) ?? path.basename(process.argv[1] ?? 'node', '.mjs');
  const kind = words(n.kind, 40) ?? 'notice';
  const train = n.train === undefined ? issueOf(/#(\d+)/.exec(text)?.[1]) : issueOf(n.train);
  const link = words(n.link, 500) ?? (train ? (urlsOf(repo)?.issue.replace('{n}', String(train)) ?? null) : null);
  const digest = createHash('sha256').update(text).digest('hex').slice(0, 16);
  return { notification_id: `${source}:${kind}:${train ?? '-'}:${digest}`, recorded_at: now.toISOString(), source, kind, severity: n.severity ?? SEVERITY[kind] ?? 'info', train_issue: train, car_issue: issueOf(n.car), text, link, finding_id: words(n.finding_id, 100), pushed: null, push_error: null };
}

/** @param {() => unknown} push @returns {Outcome} */
function outcomeOf(push) {
  try {
    const r = push();
    const o = /** @type {Outcome} */ (typeof r === 'boolean' || r === null ? { pushed: r } : r);
    return o && [true, false, null].includes(o.pushed) && (o.pending == null || (o.pushed === false && typeof o.pending === 'string')) ? o : { pushed: false, error: 'the push gave no answer, and a promise is no delivery' };
  } catch (error) {
    return { pushed: false, error: String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0] };
  }
}

/**
 * The notice's row is written, or its bounded write given up, before the push goes. True delivered, false not, null no
 * channel or a push the level holds (#1651), PENDING_PUSH handed to a conductor (#2378), its id to `pending`: anything else a
 * push returns is no delivery, so a caller's memory moves only on a real boolean.
 * @param {Notice} notice @param {{ push: Push | null, journal?: Journal, now?: () => Date, repo?: Record<string, string | undefined>, level?: string, pending?: (id: string) => unknown }} o
 * @returns {boolean | null | typeof PENDING_PUSH}
 */
export function notify(notice, { push, journal = journalWrite, now = () => new Date(), repo = repoEnv(), level = levelOf(), pending }) {
  const row = notificationRow(notice, { now: now(), repo });
  const write = (/** @type {Record<string, unknown>} */ r) => {
    try {
      journal([r]);
    } catch (error) {
      process.stderr.write(`== notifications: not written (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0]}); the push goes all the same\n`);
    }
  };
  if (!push || !letsThrough(level, row.severity)) {
    write(push ? { ...row, push_error: heldBy(level) } : row);
    return null;
  }
  write({ ...row, pushed: false, push_error: PENDING });
  const out = outcomeOf(() => push(/** @type {'info' | 'warn' | 'action'} */ (row.severity), row));
  const after = new Date(Math.max(now().getTime(), Date.parse(row.recorded_at) + 1)).toISOString();
  if (out.pending) {
    if (!out.again) write({ ...row, recorded_at: after, pushed: false, push_error: `handed to the running conductor, pending its receipt (${out.pending})` });
    pending?.(out.pending);
    return PENDING_PUSH;
  }
  write({ ...row, recorded_at: after, pushed: out.pushed, push_error: out.pushed === false ? (words(out.error, 300) ?? 'not delivered') : null });
  return out.pushed;
}

/**
 * Synchronous and bounded, so a caller's answer stays a boolean: record() runs in a child cut off after `timeoutMs`, and
 * a write that fails or is cut off costs the push nothing. The journal is the process's own, never a push's test env.
 * @param {Record<string, unknown>[]} rows @param {{ timeoutMs?: number, spawn?: typeof spawnSync }} [o] @returns {boolean}
 */
export function journalWrite(rows, { timeoutMs = RECORD_MS, spawn = spawnSync } = {}) {
  if (qualityOff()) return false;
  const r = spawn(process.execPath, [SELF, '--record'], { input: JSON.stringify(rows), stdio: ['pipe', 'ignore', 'inherit'], timeout: timeoutMs, killSignal: 'SIGKILL' });
  if (r.error) process.stderr.write(`== notifications: not written (${/** @type {NodeJS.ErrnoException} */ (r.error).code === 'ETIMEDOUT' ? `no answer in ${timeoutMs / 1000} s` : r.error.message}); the push goes all the same\n`);
  return r.status === 0;
}

/**
 * The deployment's one channel as a push (#597, #2378): its command; with none, the hand-off to the running conductor; null where
 * the owner said no (an empty WATCHDOG_NOTIFY_CMD), never retried; a setting that cannot be read, a failed try.
 * `noTopic` reads notify.sh's own exit 2 as no channel too; `urgent`, what waits for the owner, reaches the command as RT_NOTIFY_URGENT=1 (#1545),
 * and the notice's severity as RT_NOTICE_SEVERITY (#1651); `notTo`, the train whose own conductor is never handed it (#2519).
 * @param {string} message @param {{ env?: NodeJS.ProcessEnv, spawn?: typeof spawnSync, repo?: Record<string, string | undefined>, noTopic?: boolean, urgent?: boolean, notTo?: number | null }} [o]
 * @returns {Push | null}
 */
export function commandPush(message, { env = process.env, spawn = spawnSync, repo = repoEnv(), noTopic = false, urgent = false, notTo = null } = {}) {
  const channel = channelOf(env);
  if (channel === 'off') return null;
  if (channel === 'conductor') return (_severity, row) => handOff(row, { env, spawn, notTo });
  const cmd = notifyCommandOf(env);
  return (severity) => {
    if (!cmd) return { pushed: false, error: 'the push command setting could not be read' };
    const r = spawn('sh', ['-c', String(cmd)], { input: message, env: { ...pushEnv({ ...repo, ...env }), ...(urgent ? { RT_NOTIFY_URGENT: '1' } : {}), ...(severity ? { RT_NOTICE_SEVERITY: severity } : {}) }, stdio: ['pipe', 'ignore', 'ignore'], timeout: 60_000 });
    if (r.status === 0) return { pushed: true };
    return noTopic && r.status === NO_TOPIC ? { pushed: null } : { pushed: false, error: r.status == null && r.error ? String(r.error.message) : `exit ${r.status ?? r.signal}` };
  };
}

/**
 * Null: no push channel, by choice, never retried (#597); false: a channel that failed. Runs in `env`: a test's HOME must never reach the real phone.
 * @param {string} message @param {{ env?: NodeJS.ProcessEnv, spawn?: typeof spawnSync, repo?: Record<string, string | undefined>, kind?: string, severity?: Notice['severity'], journal?: Journal, pending?: (id: string) => unknown, notTo?: number | null }} [o]
 * @returns {boolean | null | typeof PENDING_PUSH}
 */
export function notifyCmd(message, { env = process.env, spawn = spawnSync, repo = repoEnv(), kind, severity, journal, pending, notTo = null } = {}) {
  return notify({ kind, severity, text: message }, { push: commandPush(message, { env, spawn, repo, notTo }), journal, repo, level: levelOf(env), pending });
}

if (isMain(import.meta.url)) {
  if (process.argv.slice(2).join(' ') !== '--record') {
    console.error('usage: node rational-trains/train/notify.mjs --record   (the rows on stdin, as JSON)');
    process.exitCode = 64;
  } else process.exitCode = (await record({ notifications: JSON.parse(fs.readFileSync(0, 'utf8')) })).ok ? 0 : 1;
}
