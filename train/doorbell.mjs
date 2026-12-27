// How a conductor is told why the dispatcher answered its prompt No, to retry a bare refusal, or what the owner wrote
// it (#1939), with no key sent into its pane: a background command that ends wakes the session with what it printed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { repoOf } from '../lib/config.mjs';
import { deploymentOf, readJson, stateDir } from '../lib/files.mjs';
import { putResult } from '../lib/inbox.mjs';
import { holdWithin } from '../lib/lock.mjs';
import { ownProvenance } from '../lib/provenance.mjs';
import { prompt, promptText } from '../lib/prompts.mjs';
import { ownerMessageFile } from '../lib/result-file.mjs';
import { utcMinute } from '../lib/time.mjs';
import { PUSH_OFF, sessionOf } from './arrival.mjs';
import { rememberPush } from './conductor-push.mjs';
import { PENDING_PUSH } from './push-verdict.mjs';
import { quote } from '../lib/command-result.mjs';
import { doorbellOf, refusalAt, silenceOf, socketFor } from './conductor-pane.mjs';
import { settingsOf } from './settings.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleepMs = (ms) => ms > 0 && Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export const ordinal = (k) => `${k}${k % 100 >= 11 && k % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][k % 10] ?? 'th'}`;

export const doorbellFile = (c, n) => path.join(c.stateDir, `doorbell-${Number(n)}.json`);
/** The owner's rings alone, in a file a doorbell armed before #1939 never reads, so it never drops them (#1939, close-out L3). */
export const ownerBellFile = (c, n) => path.join(c.stateDir, `doorbell-${Number(n)}.owner.json`);
export const DOORBELL_POLL_MS = 1000;

export function doorbellCommand(c, n) {
  const dir = c.env?.DISPATCH_STATE_DIR;
  return `${dir ? `DISPATCH_STATE_DIR=${quote(dir)} ` : ''}${quote(path.join(HERE, 'dispatch.sh'))} --doorbell ${Number(n)}`;
}

/** #2378: the conductor's receipt for a push its doorbell handed it. */
const receiptCommand = (c) => {
  const dir = c.env?.DISPATCH_STATE_DIR;
  return `${dir ? `DISPATCH_STATE_DIR=${quote(dir)} ` : ''}node ${quote(path.join(HERE, 'conductor-push.mjs'))} --receipt`;
};

const RETRY = 'retry';
/** #1651: the retry's push the level held, or with no channel: said, never tried again. */
const HELD = 'held';
/** #2378: handed to the running conductor: never tried again, its receipt said by the tick. */
const HANDED = 'handed';
const pushSaid = Object.freeze({ true: 'the owner got a push', false: 'the push to the owner went nowhere, and is tried again at the next ring', [HELD]: `not pushed (${PUSH_OFF}), and not tried again`, [HANDED]: 'its push handed to the running conductor, pending its receipt' });
const tickSaid = Object.freeze({ true: 'pushed the owner', false: 'the push went nowhere', [HELD]: PUSH_OFF, [HANDED]: 'the push handed to the running conductor, pending its receipt' });
/** @param {boolean | string} pushed @param {number} after */
const earlierSaid = (pushed, after) => (pushed === HELD ? `not pushed at an earlier ring (${PUSH_OFF})` : pushed === HANDED ? 'its push handed to the running conductor at an earlier ring' : pushed ? 'the owner was pushed at an earlier ring' : `no push yet (one at the ${ordinal(after)} ring)`);

/** #1651: the owner asked for this push (#1569), so it is action; held or with no channel it is said, never tried again. */
function retryPush(notify, n, what, { count, pending }) {
  const answer = notify(`Train dispatcher: #${n}'s conductor's last call (${what.replace(/"/g, '')}) was refused by auto mode's classifier with no reason, and the dispatcher has rung it ${count} times in this run to run the identical command again (#1569). The rings go on.`, { kind: 'refused', severity: 'action', pending });
  return answer === null ? HELD : answer === PENDING_PUSH ? HANDED : answer === true;
}

const OWNER = 'owner';
/** #2378: a push handed to the conductor; kept and taken as an owner's ring is, by its request id. */
const PUSH = 'push';
const KEPT = new Set([OWNER, PUSH]);
const LOCK_WAIT_MS = 5000;
const READ_KEPT = 500;

/** The doorbell's place as the dispatcher's config gives it, for a writer with no config of its own (the station). @param {NodeJS.ProcessEnv} [env] */
export const bellOf = (env = process.env) => ({ env, stateDir: env.DISPATCH_STATE_DIR || stateDir(env.HOME || os.homedir(), deploymentOf(env)) });

const bellLock = (c, n) => path.join(c.stateDir, `doorbell-${Number(n)}.lock`);
const readFile = (c, n) => path.join(c.stateDir, `doorbell-${Number(n)}.read.json`);
const ringsIn = (file) => {
  const rings = readJson(file)?.rings;
  return Array.isArray(rings) ? rings.filter((r) => r && typeof r === 'object') : [];
};
const readIds = (c, n) => {
  const ids = readJson(readFile(c, n))?.read;
  return Array.isArray(ids) ? ids : [];
};

/** Written whole, a temporary file then a rename, so a read without the lock never sees half a file. */
function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** #1939 (grill G2): every writer and the taker hold one kernel lock per train, so no ring is lost or taken twice; null when it is not had. */
function underLock(c, n, work) {
  fs.mkdirSync(c.stateDir, { recursive: true });
  const fd = holdWithin(bellLock(c, n), LOCK_WAIT_MS);
  if (fd == null) return null;
  try {
    return work();
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * A RETRY ring replaces the RETRY rings still waiting, and a dispatcher's ring drops another run's; an owner's ring is
 * the train's, kept in its own file until taken, and one whose id waits or was taken already is not written again (#1939).
 * An owner's ring answers its time, the waiting one's where its id waits already (#2332); any other true; false: not written.
 * @returns {boolean | string}
 */
export function ringDoorbell(c, n, ring) {
  const file = KEPT.has(ring.kind) ? ownerBellFile(c, n) : doorbellFile(c, n);
  try {
    const done = underLock(c, n, () => {
      const held = ringsIn(file);
      if (KEPT.has(ring.kind)) {
        const waiting = held.find((r) => r.id === ring.id);
        if (!waiting && !readIds(c, n).includes(ring.id)) writeJson(file, { train: Number(n), rings: [...held, ring] });
        return ring.kind === OWNER ? (waiting?.at ?? ring.at) : true;
      }
      const kept = held.filter((r) => KEPT.has(r.kind) || (r.startedAt === ring.startedAt && !(ring.kind === RETRY && r.kind === RETRY)));
      writeJson(file, { train: Number(n), rings: [...kept, ring] });
      return true;
    });
    return done ?? false;
  } catch {
    return false;
  }
}

const BLOCKED_WHY = 'the reason, this path is blocked, find another way';

function bellSaid(rang, bell, why = BLOCKED_WHY) {
  if (!rang) return { told: 'the ring could not be written, so nothing tells it why, and it then waits at its input box', note: 'the doorbell not rung (its file could not be written)' };
  if (bell) return { told: `its doorbell rang (#1565, pid ${bell.pid}): the background command it armed at its start ends now and wakes it with ${why}`, note: `the doorbell rang (pid ${bell.pid})` };
  if (bell === false) return { told: 'no doorbell is armed under its pane (#1565), so nothing tells it why yet: the ring waits for the next doorbell it arms, and until then it waits at its input box', note: 'no doorbell armed (the ring waits)' };
  return { told: 'its doorbell could not be looked for (tmux or ps could not be read); the ring is written, and wakes it if one is armed (#1565)', note: 'the doorbell rung, not seen (tmux or ps unreadable)' };
}

/** `look` runs BEFORE the ring is written: an armed doorbell takes a ring within its poll and exits. */
export function ringAndSay(c, n, ring, look, why = BLOCKED_WHY) {
  const bell = look();
  const rang = ringDoorbell(c, n, ring);
  return bellSaid(rang, rang ? bell : null, why);
}

/**
 * Looked at without the lock each poll, both files taken under it: the owner's rings taken are remembered before the files
 * go, so a ring of the same id written later is never served again (#1939). A dispatcher's ring of another run is dropped.
 */
export function takeRings(c, n, lock) {
  const file = doorbellFile(c, n);
  const ownersFile = ownerBellFile(c, n);
  if (!fs.existsSync(file) && !fs.existsSync(ownersFile)) return [];
  let rings;
  try {
    rings = underLock(c, n, () => {
      const held = [...ringsIn(ownersFile), ...ringsIn(file)];
      const owners = held.filter((r) => KEPT.has(r.kind)).map((r) => r.id);
      if (owners.length) writeJson(readFile(c, n), { train: Number(n), read: [...readIds(c, n), ...owners].slice(-READ_KEPT) });
      fs.rmSync(ownersFile, { force: true });
      fs.rmSync(file, { force: true });
      return held;
    });
  } catch {
    return [];
  }
  const held = readJson(lock);
  const run = Number(held?.train) === Number(n) ? held.startedAt : undefined;
  return (rings ?? []).filter((r) => KEPT.has(r.kind) || run === undefined || r.startedAt === run);
}

const minuteOf = (iso) => (Number.isFinite(Date.parse(iso)) ? utcMinute(new Date(iso)) : 'an unknown time');

/** The owner's words, each line after "> ", so no line of theirs reads as one of the prompt's. */
function ownerLines(rings) {
  return rings.map((r) => {
    const who = `${r.sender}${r.login ? ` (GitHub ${r.login})` : ''}`;
    const quoted = String(r.text).split('\n').map((line) => `  > ${line}`);
    return [`- message ${r.id}, from ${who}, sent at ${minuteOf(r.sent_at)}:`, ...quoted].join('\n');
  });
}

function doorbellText(c, n, rings) {
  const at = (r) => minuteOf(r.at);
  const what = (r, none) => (r.command ? `"${String(r.command).replace(/"/g, "'")}"` : none);
  const owners = rings.filter((r) => r.kind === OWNER);
  const pushes = rings.filter((r) => r.kind === PUSH).map((r) => [`- request ${r.id} (${r.severity ?? 'info'}), handed at ${at(r)}:`, ...String(r.text).split('\n').map((line) => `  > ${line}`)].join('\n'));
  const retries = rings.filter((r) => r.kind === RETRY);
  const nos = rings.filter((r) => r.kind !== RETRY && !KEPT.has(r.kind)).map((r) => `- at ${at(r)}: "${String(r.question ?? 'a permission prompt').replace(/"/g, "'")}", for ${what(r, 'a command it does not name')}, the ${ordinal(Number(r.count) || 1)} No in this run`);
  const again = retries.map((r) => `- at ${at(r)}: ${what(r, 'your last call (its line is not in the pane)')}, the ${ordinal(Number(r.count) || 1)} ring for it in this run`);
  const slots = (lines) => ({ n: String(Number(n)), rings: lines.join('\n'), again: doorbellCommand(c, n) });
  return [
    ...(owners.length ? [prompt('conductor/owner-message', { n: String(Number(n)), messages: ownerLines(owners).join('\n'), again: doorbellCommand(c, n) })] : []),
    ...(pushes.length ? [prompt('conductor/push', { n: String(Number(n)), pushes: pushes.join('\n'), receipt: receiptCommand(c), again: doorbellCommand(c, n) })] : []),
    ...(nos.length ? [prompt('conductor/blocked', slots(nos))] : []),
    ...(again.length ? [prompt('conductor/retry', slots(again))] : []),
  ].join('\n\n');
}

/** The station's ring for a push it hands train `n`'s conductor (#2378). @param {string} id @param {Record<string, any>} row @param {string} at */
export const pushRing = (id, row, at) => ({ kind: PUSH, id, text: row.text, severity: row.severity ?? null, at });

/** The station's ring for a message row it is about to append (#1939). @param {Record<string, any>} row @param {string} at */
export const ownerRing = (row, at) => ({ kind: OWNER, id: row.message_id, train: row.train_issue, car: row.car_issue ?? null, sender: row.sender, login: row.sender_login ?? null, text: row.text, sent_at: row.sent_at, at });

/**
 * Once the doorbell printed them, a read receipt per owner's ring into the inbox, for the station to append (#1939):
 * the message's row again, with read_at and the run its lock names. Never throws; one Put per ring.
 * @param {{ env?: NodeJS.ProcessEnv }} c @param {number} n @param {Record<string, any>[]} rings
 * @param {{ lock: string, now?: Date, put?: (file: unknown) => Promise<import('../lib/inbox.mjs').Put> }} o
 */
export async function putReceipts(c, n, rings, { lock, now = new Date(), put = (file) => putResult(file, { env: c.env }) }) {
  const held = readJson(lock);
  const run = Number(held?.train) === Number(n) && held.startedAt ? String(held.startedAt) : null;
  /** @type {import('../lib/inbox.mjs').Put[]} */
  const out = [];
  for (const r of rings) {
    try {
      const row = { message_id: r.id, train_issue: Number(n), car_issue: r.car ?? null, sender: r.sender, sender_login: r.login ?? null, text: r.text, sent_at: r.sent_at, recorded_at: now.toISOString(), source: 'doorbell', rung_at: r.at ?? null, read_at: now.toISOString(), read_run: run };
      out.push(await put(ownerMessageFile({ repo: repoOf(c.env ?? process.env), row, producer: 'doorbell.mjs', now, provenance: ownProvenance() })));
    } catch (error) {
      out.push({ ok: false, error: String(error?.message ?? error).split('\n')[0] });
    }
  }
  return out;
}

/** Never throws; null when there is nothing to do; the count is forgotten at any tick with no bare refusal. */
export function ringForRetry(c, run, notify, n, { dry, now, startedAt, files, say }) {
  try {
    const shown = run(c.tmux, ['-L', socketFor(c, n), 'capture-pane', '-p', '-t', `=${sessionOf(n)}:`], { timeout: 30_000 });
    if (shown.status !== 0) return null;
    const r = refusalAt(shown.stdout);
    if (!r || r.reason != null) {
      // A pane read without a bare refusal ends the count: a later one, even with the same lines, starts at one.
      const saved = readJson(files.state);
      if (!dry && saved?.retry?.train === n) {
        delete saved.retry;
        fs.writeFileSync(files.state, JSON.stringify(saved));
      }
      return null;
    }
    const s = silenceOf(c, run, n, now);
    if (s.why || s.seconds < c.promptMinutes * 60) return null;
    const what = r.command ? `"${r.command}"` : 'a call whose line is not in the pane';
    const minutes = Math.floor(s.seconds / 60);
    if (s.attached) return `#${n}'s last call was refused with no reason (${what}): not rung, a person is attached`;
    if (dry) return `would ring #${n}'s doorbell to retry ${what} (refused with no reason, silent ${minutes} min)`;
    if (fs.existsSync(files.paused)) return `#${n}'s retry not rung: paused during this tick`;
    const saved = readJson(files.state) ?? {};
    const held = saved.retry?.train === n && saved.retry.startedAt === startedAt && saved.retry.stand === r.stand ? saved.retry : null;
    const count = (Number(held?.count) || 0) + 1;
    const after = Number(settingsOf(c.env ?? process.env).get('refusalPushAfter'));
    const due = count >= after && !held?.pushed;
    const pushed = due ? retryPush(notify, n, what, { count, pending: (/** @type {string} */ id) => rememberPush(files.state, id, { what: 'refusal retry push', train: n }) }) : (held?.pushed ?? false);
    try {
      fs.mkdirSync(c.stateDir, { recursive: true });
      fs.writeFileSync(files.state, JSON.stringify({ ...(readJson(files.state) ?? saved), retry: { train: n, startedAt, stand: r.stand, count, pushed, at: now.toISOString() } }));
    } catch {
      // Unremembered, the next ring counts as a first: a push later, never a ring fewer.
    }
    const { told, note } = ringAndSay(c, n, { kind: RETRY, startedAt, at: now.toISOString(), command: r.command, count }, () => doorbellOf(c, run, n), 'the refused command and the ask to run the identical command again (#1569)');
    const push = due ? pushSaid[String(pushed)] : earlierSaid(pushed, after);
    const posted = say(`🔁 **The dispatcher rang #${n}'s conductor to retry a refused command** at ${utcMinute(now)}: its pane has been silent for ${minutes} min, its last call refused by auto mode's classifier with no reason given (${what.replace(/"/g, '`')}), which is retried, never a stop: run the identical command again (#1569). No key was sent into the pane, and ${told}.\n\nThe ${ordinal(count)} ring for this call in this run of the conductor: ${push}. The command's arguments are not repeated here, since they may carry credentials.`);
    return `RANG #${n}'s doorbell to retry ${what} (silent ${minutes} min, ring ${count} in this run): ${[note, ...(posted ? [] : ['the comment was not posted']), ...(due ? [tickSaid[String(pushed)]] : [])].join(', ')}`;
  } catch (error) {
    return `no refusal check: ${String(error?.message ?? error).split('\n')[0].slice(0, 160)}`;
  }
}

/**
 * The prompts are read before the wait: a tick moves this checkout to origin/main meanwhile. `onOwner` gets the owner's rings it prints.
 * @param {{ stateDir: string, env?: NodeJS.ProcessEnv } | any} c @param {number} n @param {{ lock: string, sleep?: (ms: number) => unknown, waits?: number, onOwner?: (rings: Record<string, any>[]) => void }} o
 */
export function doorbell(c, n, { lock, sleep = sleepMs, waits = Infinity, onOwner = () => {} }) {
  promptText('conductor/blocked');
  promptText('conductor/retry');
  promptText('conductor/owner-message');
  promptText('conductor/push');
  for (let i = 0; i < waits; i++) {
    const rings = takeRings(c, n, lock);
    if (rings.length) {
      const text = doorbellText(c, n, rings);
      onOwner(rings.filter((r) => r.kind === OWNER));
      return text;
    }
    sleep(DOORBELL_POLL_MS);
  }
  return null;
}
