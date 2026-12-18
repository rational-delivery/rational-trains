#!/usr/bin/env node
// @ts-check
// node rational-trains/train/conductor-push.mjs --receipt <request> --delivered | --failed "<why>"   the conductor's receipt for a push its doorbell handed it
// echo "<text>" | node rational-trains/train/conductor-push.mjs --send   a conductor's push through the deployment's one channel: exit 0 pushed, 1 not, 2 off, 3 push it yourself
// #2378: the station's half of a hand-off (push-handoff.mjs), its receipt, and how the dispatcher and the conductor say a push.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { repoOf } from '../lib/config.mjs';
import { readJson } from '../lib/files.mjs';
import { openInbox } from '../lib/inbox.mjs';
import { ownProvenance } from '../lib/provenance.mjs';
import { pushRequestFile } from '../lib/result-file.mjs';
import { PUSH_OFF } from './arrival.mjs';
import { commandPush, levelOf, notificationRow, notify, repoEnv } from './notify.mjs';
import { channelOf, conductorUp, entryOf, keep, pushingConductor, spoolFile, SPOOL, stateIn, underLock } from './push-handoff.mjs';
import { PENDING_PUSH } from './push-verdict.mjs';

const KEEP_MS = 7 * 86_400_000;

/** @typedef {import('./push-handoff.mjs').Entry} Entry */
/** @typedef {(file: unknown) => Promise<import('../lib/inbox.mjs').Put>} Put */

/**
 * The station's half, before it ingests: each spooled hand-off put in the inbox, the watchdog's given its row and conductor first,
 * and one whose conductor ended before its receipt failed. Never throws; a line, or null with nothing done.
 * @param {{ env?: NodeJS.ProcessEnv, put?: Put, spawn?: typeof spawnSync, now?: Date, dir?: string | null }} [o]
 */
export async function spoolLine({ env = process.env, put, spawn = spawnSync, now = new Date(), dir = stateIn(env) } = {}) {
  const into = put ?? ((/** @type {unknown} */ f) => openInbox({ env }).put(f));
  const said = [];
  let names = [];
  try {
    names = dir ? fs.readdirSync(path.join(dir, SPOOL)).filter((f) => /^[0-9a-f]{16}\.json$/.test(f)) : [];
  } catch {
    return null;
  }
  for (const name of names) {
    try {
      said.push(...(await settle(/** @type {string} */ (dir), name, { env, put: into, spawn, now })));
    } catch (error) {
      said.push(`${name} not settled (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)})`);
    }
  }
  return said.length ? `pushes handed off: ${said.join(', ')}` : null;
}

/** @param {string} dir @param {string} name @param {{ env: NodeJS.ProcessEnv, put: Put, spawn: typeof spawnSync, now: Date }} o @returns {Promise<string[]>} */
async function settle(dir, name, { env, put, spawn, now }) {
  const file = path.join(dir, SPOOL, name);
  const e = /** @type {Entry | null} */ (readJson(file));
  if (!e || e.pruned) return [];
  if (e.outcome) {
    // #2519: pruned to its key and last attempt, told, so no consumed request id is issued again.
    const still = () => /** @type {Entry | null} */ (readJson(file))?.id === e.id;
    if (now.getTime() - Date.parse(e.receipt_at ?? e.at) > KEEP_MS) underLock(dir, () => still() && keep(file, { key: e.key, attempt: e.attempt ?? 1, at: e.at, outcome: e.outcome, told: true, receipt_at: e.receipt_at, pruned: true }));
    return [];
  }
  const repo = repoOf(env);
  if (!e.row && e.notice) {
    const to = pushingConductor({ dir, env, spawn });
    const row = notificationRow(e.notice, { now, repo: repoEnv() });
    const attempt = e.attempt ?? 1;
    const id = `${e.key}-${attempt}`;
    if ('why' in to) return [await receive(dir, { ...e, id, attempt, row }, { delivered: false, why: to.why, put, now, repo })];
    underLock(dir, () => keep(file, { ...e, id, attempt, conductor: to.train, session: to.session, row: { ...row, pushed: false, push_error: `handed to #${to.train}'s conductor, pending its receipt (${id})` }, state: 'spooled', outcome: null }));
    return settle(dir, name, { env, put, spawn, now });
  }
  if (!e.id || !e.row || !e.conductor) return [];
  if (conductorUp(e.session ?? null, { env, spawn }) === false) return [await receive(dir, e, { delivered: false, why: `#${e.conductor}'s conductor ended before its receipt`, put, now, repo })];
  if (e.state !== 'spooled') return [];
  const r = await put(pushRequestFile({ repo, request: e.id, conductor: e.conductor, row: { ...e.row, recorded_at: now.toISOString() }, producer: 'conductor-push.mjs', now, provenance: ownProvenance() }));
  if ('error' in r) return [`${e.id} not put (${r.error})`];
  underLock(dir, () => keep(file, { ...e, state: 'put' }));
  return [`${e.id} put for #${e.conductor}'s conductor`];
}

/**
 * A receipt: the hand-off's outcome kept, once, and the notice's row again into the inbox, pushed as it says. A second
 * receipt for the same request changes nothing.
 * @param {string} dir @param {Entry} e @param {{ delivered: boolean, why?: string | null, put: Put, now: Date, repo: string }} o @returns {Promise<string>}
 */
async function receive(dir, e, { delivered, why, put, now, repo }) {
  const file = spoolFile(dir, e.key);
  const at = now.toISOString();
  const error = delivered ? null : String(why || 'not delivered').slice(0, 300);
  const kept = underLock(dir, () => {
    const had = /** @type {Entry | null} */ (readJson(file));
    if (had?.outcome && had.id === e.id) return false;
    keep(file, { ...e, outcome: delivered ? 'delivered' : 'failed', error, receipt_at: at });
    return true;
  });
  if (!kept) return `${e.id}: ${kept === false ? 'its receipt was already kept' : 'its spool is locked, so its receipt was not kept'}`;
  const row = { ...e.row, recorded_at: at, pushed: delivered, push_error: error };
  const r = await put(pushRequestFile({ repo, request: /** @type {string} */ (e.id), receipt: delivered ? 'delivered' : 'failed', row, producer: 'conductor-push.mjs', now, provenance: ownProvenance() }));
  return `${e.id} ${delivered ? 'delivered' : `not delivered (${error})`}${'error' in r ? `, its journal row not put (${r.error})` : ''}`;
}

/**
 * The conductor's receipt for request `id`. @param {{ id: string, delivered: boolean, why?: string | null, env?: NodeJS.ProcessEnv, put?: Put, now?: Date, dir?: string | null }} o
 * @returns {Promise<{ ok: boolean, line: string }>}
 */
export async function receipt({ id, delivered, why = null, env = process.env, put, now = new Date(), dir = stateIn(env) }) {
  const e = entryOf(dir, id);
  if (!e || !dir) return { ok: false, line: `no push request ${id} is waiting here: answer the id the doorbell printed` };
  return { ok: true, line: await receive(dir, e, { delivered, why, put: put ?? ((f) => openInbox({ env }).put(f)), now, repo: repoOf(env) }) };
}

/**
 * The dispatcher's memory of its pushes still handed off (#2378): `what` said again once the receipt comes, delivered or not.
 * @param {string} stateFile @param {string} id @param {{ what: string, train: number }} about
 */
export function rememberPush(stateFile, id, about) {
  try {
    const saved = readJson(stateFile) ?? {};
    fs.writeFileSync(stateFile, JSON.stringify({ ...saved, pushes: { ...saved.pushes, [id]: about } }));
    return true;
  } catch {
    return false;
  }
}

/** Each remembered hand-off its receipt completed, said and forgotten; one still pending stays. @param {{ stateFile: string, dir: string | null, dry?: boolean }} o @returns {string[]} */
export function pushesStep({ stateFile, dir, dry = false }) {
  const saved = readJson(stateFile);
  const held = Object.entries(saved?.pushes ?? {});
  if (!held.length) return [];
  const lines = [];
  /** @type {Record<string, unknown>} */
  const left = {};
  for (const [id, about] of held) {
    const e = entryOf(dir, id);
    if (e && !e.outcome) left[id] = about;
    else if (e && dir && !dry) underLock(dir, () => keep(spoolFile(dir, e.key), { ...e, told: true }));
    if (!e || e.outcome) lines.push(`#${about.train}'s ${about.what}: ${!e ? 'its hand-off is gone, so its receipt never came' : e.outcome === 'delivered' ? `pushed by #${e.conductor}'s conductor (its receipt at ${e.receipt_at})` : `not delivered (${e.error})`}`);
  }
  if (lines.length && !dry) fs.writeFileSync(stateFile, JSON.stringify({ ...saved, pushes: left }));
  return lines;
}

/** #2519: a notify whose reports about train `t` never go to t's own conductor. @template R @param {(m: string, about?: any) => R} notify @param {number} t @returns {(m: string, about?: any) => R} */
export const reportsNotTo = (notify, t) => (m, about) => notify(m, about?.kind === 'report' ? { ...about, notTo: t } : about);

/** A consumer's words for a push's outcome. @param {unknown} pushed */
const pushWords = (pushed) => (pushed === true ? 'pushed' : pushed === null ? 'not pushed (no push channel: off, or held by the notifications level)' : pushed === PENDING_PUSH ? 'handed to the running conductor to push, pending its receipt' : 'not delivered');

/** What a report said nowhere adds of its push. @param {unknown} pushed */
export const offSaid = (pushed) => (pushed === null ? `, ${PUSH_OFF}` : pushed === PENDING_PUSH ? `, ${pushWords(pushed)}` : '');

/** The dispatcher's start notice as its tick line and its start comment say it. @param {unknown} pushed */
export function startNotice(pushed) {
  if (pushed === true) return { note: null, notice: "The dispatcher pushed the start notice to the owner (#732); the conductor's own push, which its prompt asks for, is the second try." };
  if (pushed === PENDING_PUSH) return { note: `the start notice: ${pushWords(pushed)}`, notice: "The start notice was handed to the running conductor to push (#2378), pending its receipt, which the dispatcher's tick log says when it comes; the conductor's own push, which its prompt asks for, is the first try." };
  if (pushed === null) return { note: `the start notice: ${PUSH_OFF}`, notice: `The start notice was not pushed: ${PUSH_OFF} (#597).` };
  return { note: "the start notice reached no push channel (the conductor's own push is the only try)", notice: "The start notice reached no push channel (#732): the conductor's own push, which its prompt asks for, is the only try." };
}

/** A No's push, as its comment and its tick line say it. @param {unknown} pushed */
export function escalationSaid(pushed) {
  if (pushed === null) return { said: `: no push (${PUSH_OFF})`, note: PUSH_OFF };
  if (pushed === PENDING_PUSH) return { said: `: its push ${pushWords(pushed)}`, note: `the push ${pushWords(pushed)}` };
  return pushed === true ? { said: ': the owner got a push', note: 'the owner pushed' } : { said: ': the owner got a push (no channel took it)', note: 'the push went nowhere' };
}

/** The conductor's prompt on its pushes, by the deployment's channel. @param {NodeJS.ProcessEnv} env @param {string} rt */
export function channelSaid(env, rt) {
  const channel = channelOf(env);
  if (channel === 'off') return 'the owner turned pushes off on this deployment (an empty WATCHDOG_NOTIFY_CMD, the saved No): send no push notification at all, not even the start one above, and say on the train issue what you would have pushed.';
  if (channel === 'conductor') return 'this deployment has no push command, so you are its push channel: send every push of yours as your own push notification, and send each push the dispatcher, the watchdog or the arrival hands you through your doorbell, then give its receipt as the doorbell says.';
  return `the push channel of this deployment is its push command: send every push of yours after the start one above through it, the message on stdin: node ${rt}train/conductor-push.mjs --send (exit 0 sent, 1 not delivered, 2 off: send none, 3: send it as your own push notification).`;
}

/** The conductor's own push through the deployment's channel. @param {string} text @param {{ env?: NodeJS.ProcessEnv }} [o] @returns {{ code: number, line: string }} */
export function send(text, { env = process.env } = {}) {
  const channel = channelOf(env);
  if (channel === 'off') return { code: 2, line: 'pushes are off on this deployment (an empty WATCHDOG_NOTIFY_CMD, the saved No): send no push' };
  if (channel === 'conductor') return { code: 3, line: 'this deployment has no push command: send it as your own push notification' };
  const pushed = notify({ source: 'conductor', kind: 'conductor', severity: 'action', text }, { push: commandPush(text, { env, noTopic: true }), level: levelOf(env) });
  return pushed === true ? { code: 0, line: 'pushed through the deployment\'s push command' } : pushed === null ? { code: 2, line: 'not pushed: held by the notifications level, or no topic' } : { code: 1, line: 'the deployment\'s push command did not deliver it' };
}

const USAGE = 'usage: conductor-push.mjs --receipt <request> --delivered | --failed "<why>"   |   echo "<text>" | conductor-push.mjs --send';

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { receipt: { type: 'string' }, delivered: { type: 'boolean' }, failed: { type: 'string' }, send: { type: 'boolean' } } });
  if (a.send) {
    const r = send(fs.readFileSync(0, 'utf8').trim());
    console.log(r.line);
    process.exitCode = r.code;
  } else if (a.receipt && Boolean(a.delivered) !== (a.failed !== undefined)) {
    const r = await receipt({ id: a.receipt, delivered: Boolean(a.delivered), why: a.failed ?? null });
    console.log(r.line);
    process.exitCode = r.ok ? 0 : 1;
  } else {
    console.error(USAGE);
    process.exitCode = 64;
  }
}
