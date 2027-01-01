#!/usr/bin/env node
// @ts-check
// node rational-trains/train/car-result.mjs --car N --pr N --status ready|blocked [--block "why"] [--refused "words"]...
//   [--running <reviewer>]... [--head SHA] [--branch B]   |   read --car N --pr N [--head SHA]
// A put exits 0 whatever the inbox does; read exits 1 with no hand-back at that head, 3 when the inbox cannot be read.
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { withCarIssue } from '../lib/car-issue.mjs';
import { repoOf } from '../lib/config.mjs';
import { newestResult, openInbox, putResult } from '../lib/inbox.mjs';
import { ownProvenance } from '../lib/provenance.mjs';
import { envelope, fileName } from '../lib/result-file.mjs';
import { REVIEWER_KEYS } from '../lib/reviewers.mjs';
import { isMainModule, primaryCheckout, REPO_ROOT } from '../lib/settings.mjs';
import { productRoot, systemPrefix } from '../lib/system-root.mjs';
import { qualityOff } from '../quality/record.mjs';
import { eventRow, text } from '../quality/reviews.mjs';
import { placesOf } from './dispatch-cron.mjs';
import { hostHere } from './gh-bounded.mjs';

const KIND = 'car-result';
export const STAGE = 'handed_back';
const STATUSES = Object.freeze(['ready', 'blocked']);
const SOURCE = 'car-result';
const PRODUCER = 'car-result.mjs';
const HEAD = /^[0-9a-f]{40}$/;

/** @typedef {import('../lib/result-file.mjs').Envelope} Envelope */
/** @typedef {import('../lib/inbox.mjs').Inbox} Inbox */
/**
 * @typedef {{ car: number, pr: number, head: string, hand_back: string, status: string, block: string | null,
 *   refused: string[], running: string[], produced_at: string, file: string }} HandBack
 */

/**
 * As the rows keep them, so a hand-back read back compares equal to the same words put again.
 * @param {{ status: string, block: string | null, refused: string[], running: string[] }} o
 */
const said = ({ status, block, refused, running }) => JSON.stringify([text(block ? `blocked: ${block}` : status, 200), refused.map((w) => text(w, 200)), [...running].sort()]);

/**
 * Same words as the newest at that head keep its key; changed words chain a new event to it.
 * @param {{ status: string, block: string | null, refused: string[], running: string[] }} o
 * @param {{ hand_back: string } & Parameters<typeof said>[0] | null} previous
 */
function fingerprint({ status, block, refused, running }, previous) {
  if (previous && said(previous) === said({ status, block, refused, running })) return previous.hand_back;
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([status, block, refused, [...running].sort(), ...(previous ? [previous.hand_back] : [])]))
    .digest('hex')
    .slice(0, 12);
}
/** @param {number} pr @param {string} head @param {string} handBack */
const baseId = (pr, head, handBack) => `${pr}:${STAGE}:${head}:${handBack}`;

/**
 * @param {{ car: number, pr: number, head: string, branch?: string | null, status: string, block?: string | null,
 *   refused?: string[], running?: string[], repo: string, now?: Date, version?: string | null,
 *   previous?: HandBack | null, provenance?: NonNullable<Parameters<typeof envelope>[0]['provenance']> }} o
 * @returns {Envelope}
 */
export function carResult({ car, pr, head, branch = null, status, block = null, refused = [], running = [], repo, now = new Date(), version, previous = null, provenance = ownProvenance({ withContext: true }) }) {
  if (!STATUSES.includes(status)) throw new Error(`status ${JSON.stringify(status)} is not one of ${STATUSES.join(', ')}`);
  if (!HEAD.test(head)) throw new Error(`head ${JSON.stringify(head)} is not a full commit`);
  const reviewers = [...new Set(running)];
  const unknown = reviewers.filter((key) => !REVIEWER_KEYS.includes(key));
  if (unknown.length) throw new Error(`running ${unknown.join(', ')}: not a reviewer's key (${REVIEWER_KEYS.join(', ')})`);
  const words = refused.filter((w) => w.trim());
  const why = status === 'blocked' && block?.trim() ? block : null;
  const handBack = fingerprint({ status, block: why, refused: words, running: reviewers }, previous);
  const base = baseId(pr, head, handBack);
  /** @param {string} id @param {{ detail?: string | null, reviewer?: string | null, link?: string | null }} o */
  const row = (id, o) => /** @type {Record<string, unknown>} */ (eventRow({ id, stage: STAGE, ts: now, pr, branch, head, source: SOURCE, recordedAt: now.toISOString(), ...o }));
  const rows = [
    row(base, { detail: why ? `blocked: ${why}` : status, link: hostHere().web(repo).pr(pr) }),
    ...words.map((w, i) => row(`${base}:refused:${i + 1}`, { detail: w })),
    ...reviewers.map((key) => row(`${base}:running:${key}`, { reviewer: key, detail: 'running' })),
  ];
  return envelope({ kind: KIND, repo, subject: { car, pr, head, hand_back: handBack }, rows: { car_events: withCarIssue('car_events', rows, car) }, producer: PRODUCER, now, provenance, ...(version === undefined ? {} : { version }) });
}

/** @param {Envelope} file @returns {HandBack} */
export function handBackOf(file) {
  const { car, pr, head, hand_back } = /** @type {{ car: number, pr: number, head: string, hand_back: string }} */ (/** @type {unknown} */ (file.subject));
  const base = baseId(pr, head, hand_back);
  const rows = file.rows.car_events ?? [];
  const main = rows.find((r) => r.event_id === base);
  const detail = String(main?.detail ?? '');
  const [status, ...why] = detail.split(': ');
  const tail = (/** @type {string} */ kind) => rows.filter((r) => String(r.event_id).startsWith(`${base}:${kind}:`));
  const order = (/** @type {Record<string, unknown>} */ r) => Number(String(r.event_id).slice(`${base}:refused:`.length));
  return {
    car,
    pr,
    head,
    hand_back,
    status,
    block: why.length ? why.join(': ') : null,
    refused: tail('refused')
      .sort((a, b) => order(a) - order(b))
      .map((r) => String(r.detail ?? '')),
    running: tail('running').map((r) => String(r.reviewer)),
    produced_at: file.produced_at,
    file: fileName(file),
  };
}

/**
 * Null when there is none; a non-JSON file is passed over, an unreadable one throws.
 * @param {{ car: number, pr: number, head: string, repo: string, box?: Inbox }} o
 * @returns {Promise<HandBack | null>}
 */
export async function readResult({ car, pr, head, repo, box = openInbox() }) {
  const newest = await newestResult({ box, kind: KIND, match: (f) => f.repo === repo && f.subject?.car === car && f.subject?.pr === pr && f.subject?.head === head });
  return newest && handBackOf(newest);
}

/** @param {...string} args @returns {string | null} */
function gitOf(...args) {
  try {
    return execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

// `multiple: false` is parseArgs' default, written out: without it @types/node types the value string | string[] (#1169).
const OPTIONS = /** @type {const} */ ({
  car: { type: 'string', multiple: false },
  pr: { type: 'string', multiple: false },
  status: { type: 'string', multiple: false },
  block: { type: 'string', multiple: false },
  refused: { type: 'string', multiple: true },
  running: { type: 'string', multiple: true },
  head: { type: 'string', multiple: false },
  branch: { type: 'string', multiple: false },
});
const USAGE = 'usage: car-result.mjs --car N --pr N --status ready|blocked [--block why] [--refused words]... [--running reviewer]... [--head SHA] [--branch B] | read --car N --pr N [--head SHA]';
const WHOLE = /^[1-9]\d*$/;

/**
 * The station's `snapshot.mjs`, the dispatcher worktree's as the tick runs it, never this copy's: a lane runs a car
 * worktree's unreviewed code (#1000 L6). Null where none is installed.
 * @param {NodeJS.ProcessEnv} env @returns {string | null}
 */
export function stationSnapshot(env, home = env.HOME || os.homedir()) {
  try {
    const worktree = placesOf({ env, home, checkout: () => env.DISPATCH_CHECKOUT || primaryCheckout(productRoot(env)) || productRoot(env) }).worktree;
    const file = path.join(worktree, `${systemPrefix(env)}train/snapshot.mjs`);
    return fs.existsSync(file) ? file : null;
  } catch {
    return null;
  }
}

/**
 * #994 (the grill's G3): every hand-back put refreshes the snapshot at once, so a car it stops is pushed now and a block it
 * clears is said now, not at the next tick or heartbeat (an unchanged wait pushes nothing). Detached: the lane's hand-back
 * never waits on the journal's read, and `snapshot.mjs --now` takes the shared write lock and the push memory as every
 * other writer does. No station copy: the next tick writes it.
 * @param {NodeJS.ProcessEnv} env @param {{ start?: typeof spawn, script?: string | null }} [o]
 */
export function refreshNow(env, { start = spawn, script = stationSnapshot(env) } = {}) {
  if (!script) return;
  try {
    start(process.execPath, [script, '--now'], { env, cwd: path.dirname(script), detached: true, stdio: 'ignore' }).unref();
  } catch {
    // the next tick or heartbeat writes the snapshot and decides the push all the same
  }
}

/** @param {string[]} argv @param {{ env?: NodeJS.ProcessEnv, now?: Date, box?: Inbox, refresh?: (env: NodeJS.ProcessEnv) => void }} [o] @returns {Promise<{ code: number, out?: string, err?: string }>} */
export async function run(argv, { env = process.env, now = new Date(), box, refresh = box ? () => {} : refreshNow } = {}) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  } catch (error) {
    return { code: 2, err: `car-result: ${/** @type {Error} */ (error).message}\n${USAGE}` };
  }
  const { values: a, positionals } = parsed;
  const reading = positionals[0] === 'read';
  if (positionals.length > (reading ? 1 : 0) || !WHOLE.test(a.car ?? '') || !WHOLE.test(a.pr ?? '')) return { code: 2, err: USAGE };
  const car = Number(a.car);
  const pr = Number(a.pr);
  const head = a.head ?? gitOf('HEAD');
  if (!head || !HEAD.test(head)) return { code: 2, err: `car-result: the head ${JSON.stringify(head)} is not a full commit; pass --head` };
  const repo = repoOf(env);
  if (reading) {
    let found;
    try {
      found = await readResult({ car, pr, head, repo, box: box ?? openInbox({ env }) });
    } catch (error) {
      return { code: 3, err: `car-result: the hand-backs at ${head.slice(0, 7)} could not be read (${/** @type {Error} */ (error).message})` };
    }
    return found ? { code: 0, out: JSON.stringify(found) } : { code: 1, err: `car-result: no hand-back for car ${car}, PR #${pr} at ${head.slice(0, 7)}` };
  }
  if (!STATUSES.includes(a.status ?? '')) return { code: 2, err: `car-result: --status is one of ${STATUSES.join(', ')}\n${USAGE}` };
  if (qualityOff(env) && !env.RT_INBOX) return { code: 0, out: JSON.stringify({ ok: false, skipped: true }) };
  let previous;
  try {
    previous = await readResult({ car, pr, head, repo, box: box ?? openInbox({ env }) });
  } catch (error) {
    const why = `the newest hand-back at ${head.slice(0, 7)} could not be read (${/** @type {Error} */ (error).message}), so nothing was put: an unchained key could repeat an older one`;
    return { code: 0, out: JSON.stringify({ ok: false, error: why }) };
  }
  let file;
  try {
    file = carResult({ car, pr, head, branch: a.branch ?? (a.head ? null : gitOf('--abbrev-ref', 'HEAD')), status: String(a.status), block: a.block ?? null, refused: a.refused ?? [], running: a.running ?? [], repo, now, previous });
  } catch (error) {
    return { code: 2, err: `car-result: ${/** @type {Error} */ (error).message}` };
  }
  const put = box ? await box.put(file) : await putResult(file, { env });
  // Never from a test: `node --test` marks its files' processes, and a refresh there would write and push from a fixture.
  if (put.ok && !env.NODE_TEST_CONTEXT) refresh(env);
  return { code: 0, out: JSON.stringify(put.ok ? { ok: true, file: put.where.endsWith('/') ? `${put.where}${put.name}` : path.join(put.where, put.name), existed: put.existed, status: a.status } : put) };
}

if (isMainModule(import.meta.url)) {
  const r = await run(process.argv.slice(2));
  if (r.out) process.stdout.write(`${r.out}\n`);
  if (r.err) process.stderr.write(`${r.err}\n`);
  process.exitCode = r.code;
}
