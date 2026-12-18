// @ts-check
// The push that says once when something new waits for the owner, and once when it no longer does: #836
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { readJson } from '../lib/files.mjs';
import { WINDOW_WAIT } from './gate-row.mjs';
import { commandPush, levelOf, notify } from './notify.mjs';
import { PENDING_PUSH } from './push-verdict.mjs';
import { QUESTION } from './question-wait.mjs';

export const MEMORY_FILE = 'waits-told.json';
export const LOCK_FILE = 'snapshot.write.lock';
const LOCK_STALE_MS = 180_000;
const LOCK_WAIT_MS = 200_000;
const LOCK_POLL_MS = 250;
const KIND_OF = Object.freeze({ new: 'waits', cleared: 'cleared' });
export const QUIET_LIMIT_MS = 2 * 3600_000;
/** #1459: the gate's WAIT reasons (train/gate.sh, lease.mjs) the train clears by itself; a reason not named here waits for the owner. */
const CLEARS_ITSELF = Object.freeze([/^load \S+ \S+ above /, new RegExp(WINDOW_WAIT), /^touches: car #\d+ overlaps a car in progress/, /^lane \S+ is held by /, /^lanes: (train #\d+'s cap of \d+ lanes? is full|another gate is admitting)/, /^runs alone: car #\d+ waits for the lanes/]);

/** @typedef {{ kind: string, train: number, car: number | null, what: string, since: string | null }} Wait */
/** @typedef {{ id: string, change: 'new' | 'cleared', first_at: string, tries: number, what?: string, train?: number, handed?: boolean }} Pending  handed: with a conductor, its receipt read at the next send (#2378) */
/** @typedef {{ id: string, what: string, first_at: string, tries: number, train?: number }} Unsent */
/** @typedef {{ told: Record<string, Wait>, pending: Pending[], unsent: Unsent[], quiet: Record<string, { since: string, seen?: string }>, at: string | null, read_at: string | null }} Memory */

/** A go's count of unticked boxes, a gate's reason and a block's words change while the same thing still waits (#1823); a manual step or a refusal is its words. @param {Wait} w */
export const idOf = (w) => (w.kind === 'go' ? `go:${w.train}` : ['gate', 'blocked'].includes(w.kind) ? `${w.kind}:${w.train}:${w.car ?? ''}` : `${w.kind}:${w.train}:${w.car ?? ''}:${w.what}`);

/** @param {string} dir @returns {Memory} */
export function memoryOf(dir) {
  const m = readJson(path.join(dir, MEMORY_FILE), null);
  const kept = m?.told && typeof m.told === 'object' && !Array.isArray(m.told) ? m.told : {};
  // #1823: a block told under its words before is not told again.
  const told = Object.fromEntries(Object.entries(kept).map(([id, w]) => [w && typeof w === 'object' ? idOf(w) : id, w]));
  const when = (/** @type {unknown} */ v) => (typeof v === 'string' ? v : null);
  const quiet = m?.quiet && typeof m.quiet === 'object' && !Array.isArray(m.quiet) ? m.quiet : {};
  return { told, pending: Array.isArray(m?.pending) ? m.pending : [], unsent: Array.isArray(m?.unsent) ? m.unsent : [], quiet, at: when(m?.at), read_at: when(m?.read_at) };
}

/** #2307: a GitHub limit clears by itself too, pushed only once it has lasted; the views show it at once. @param {Wait} w */
export const clearsItself = (w) => w?.kind === 'limit' || (w?.kind === 'gate' && CLEARS_ITSELF.some((re) => re.test(String(w.what ?? ''))));

/** #2265: a gate wait told late, as one that clears by itself, that now waits for the owner: told again, as one. @param {Memory} memory */
const ownsNow = (memory) => (/** @type {Wait} */ w) => w.kind === 'gate' && !clearsItself(w) && /** @type {Wait & { late_ms?: number }} */ (memory.told[idOf(w)])?.late_ms != null;

/**
 * Pure (#1459): a wait the train clears by itself counts only once its episode has lasted `limitMs`, then as a late one;
 * the episode's start is the earliest seen, kept while it waits, so a retry or a writer's restart keeps its age. A start
 * after the wait was last seen is a new episode: a GO came between two writes.
 * @param {Wait[]} waiting @param {Memory} memory @param {{ nowMs: number, limitMs: number }} o
 * @returns {{ shown: (Wait & { late_ms?: number })[], quiet: Memory['quiet'], renewed: string[] }}
 */
function quietOf(waiting, memory, { nowMs, limitMs }) {
  /** @type {Memory['quiet']} */
  const quiet = {};
  const shown = [];
  const renewed = [];
  for (const w of waiting) {
    const id = idOf(w);
    if (!clearsItself(w)) {
      shown.push(w);
      continue;
    }
    const was = memory.quiet[id];
    const fresh = was != null && Date.parse(String(w.since)) > Date.parse(String(was.seen ?? was.since));
    if (fresh) renewed.push(id);
    const starts = [fresh ? null : was?.since, w.since].map((v) => Date.parse(String(v ?? ''))).filter((ms) => Number.isFinite(ms) && ms <= nowMs);
    const since = Math.min(nowMs, ...starts);
    quiet[id] = { since: new Date(since).toISOString(), seen: new Date(nowMs).toISOString() };
    if (nowMs - since >= limitMs) shown.push({ ...w, late_ms: nowMs - since });
    else if (id in memory.told && !fresh) shown.push(w);
  }
  return { shown, quiet, renewed };
}

/** Pure: what is new against what the owner was told, and what was told and is gone. @param {Wait[]} waiting @param {Memory} memory */
export function transitionsOf(waiting, memory) {
  const now = new Map(waiting.map((w) => [idOf(w), w]));
  const fresh = [...now].filter(([id]) => !(id in memory.told)).map(([, w]) => w);
  const cleared = Object.entries(memory.told).filter(([id]) => !now.has(id)).map(([, w]) => w);
  return { fresh, cleared };
}

/** The words a push carries per kind (#994): no command's text, which stays in the journal and on the issue; the rest cut to one short line. */
const WHAT_MAX = 80;
const short = (/** @type {string} */ t) => {
  const points = [...t];
  return points.length > WHAT_MAX ? `${points.slice(0, WHAT_MAX - 1).join('')}…` : t;
};
/** #1545: a push's first words, a block where a car stopped. @param {Wait[]} ws */
const wordOf = (ws) => (ws.some((w) => w.kind === 'blocked' || w.kind === 'refused') ? '⛔ BLOCK' : '⏳ DECIDE');
const ageOf = (/** @type {number} */ ms) => (ms >= 3600_000 ? `${Math.floor(ms / 3600_000)} h` : `${Math.floor(ms / 60_000)} min`);
const lateOf = (/** @type {Wait & { late_ms: number }} */ w) => `⏳ #${w.train}${w.car ? ` car #${w.car}` : ''} has waited ${ageOf(w.late_ms)} on ${short(String(w.what ?? ''))}`;
const lineOf = (/** @type {Wait} */ w) => `#${w.train}${w.car ? ` car #${w.car}` : ''} ${w.kind}${w.kind === 'refused' ? ': a refused command stopped it' : `: ${short(String(w.what ?? ''))}`}`;
/** #2213: a go's upgrade advice is told whole, on its own line, never cut to the short line. @param {Wait & { upgrade?: string }} w */
const toldOf = (w) => `${lineOf(w)}${w.kind === 'go' && w.upgrade ? `\n  the upgrade: ${w.upgrade}` : ''}`;

/**
 * One push per train and change, the train's number first (notify.sh links the first issue named). #994 (the grill's G4): a
 * clearance counts only its own train's waits still left, so one train's push never speaks for another's.
 * @param {(Wait & { late_ms?: number })[]} fresh @param {Wait[]} cleared @param {Wait[]} waiting every wait now, all trains
 */
export function messagesOf(fresh, cleared, waiting) {
  const trains = (/** @type {Wait[]} */ ws) => [...new Set(ws.map((w) => w.train))];
  const out = [];
  for (const t of trains(fresh)) {
    const mine = fresh.filter((w) => w.train === t && w.late_ms == null);
    const late = /** @type {(Wait & { late_ms: number })[]} */ (fresh.filter((w) => w.train === t && w.late_ms != null));
    if (mine.length) out.push({ change: /** @type {const} */ ('new'), items: mine, text: [`${wordOf(mine)} #${t} waits for you (${mine.length} new):`, ...mine.map(toldOf)].join('\n') });
    if (late.length) out.push({ change: /** @type {const} */ ('new'), items: late, text: late.map(lateOf).join('\n') });
  }
  // #994: what cleared was told in its own push; this one says only that, and what is left of this train, in one line.
  for (const t of trains(cleared)) {
    const mine = cleared.filter((w) => w.train === t);
    const left = waiting.filter((w) => w.train === t).length;
    out.push({ change: /** @type {const} */ ('cleared'), items: mine, text: `✅ #${t}: ${mine.length} no longer ${mine.length === 1 ? 'waits' : 'wait'} for you; ${left ? `${left} still ${left === 1 ? 'waits' : 'wait'}.` : 'nothing waits for you now.'}` });
  }
  return out;
}

/**
 * True sent, false failed, null no channel (no command, or notify.sh's no topic) or held by the level (#1651): #597, never retried; the journal's row first (#1272).
 * Only what newly waits reaches the phone, urgent; a clearance is its row alone (#1545). One source, whichever process sends it: one hand-off (#2519).
 * @param {string} message @param {{ env?: NodeJS.ProcessEnv, spawn?: typeof spawnSync, kind?: string }} [o] @returns {ReturnType<typeof notify>}
 */
export function sendPush(message, { env = process.env, spawn = spawnSync, kind = 'waits' } = {}) {
  return notify({ source: 'notify-decisions', kind, text: message }, { push: kind === KIND_OF.new ? commandPush(message, { env, spawn, noTopic: true, urgent: true }) : null, level: levelOf(env) });
}

/** @param {Record<string, any> | undefined} status */
function undecided(status) {
  const journal = status?.sources?.journal;
  if (!journal?.ok || !Array.isArray(status?.waiting)) return { sent: [], failed: [], decided: false };
  // #1336: a stale local copy is old evidence: what it shows new or cleared waits for a fresh pull.
  return journal.stale === true ? { sent: [], failed: [], decided: false, stale: journal.synced_at ?? true } : null;
}

/** @param {Memory} memory @param {Wait} w @param {{ change: 'new' | 'cleared', at: string, handed?: boolean }} o @returns {Pending} */
function retryOf(memory, w, { change, at, handed = false }) {
  const id = idOf(w);
  const was = memory.pending.find((p) => p.id === id && p.change === change);
  return { id, change, first_at: was?.first_at ?? at, tries: (was?.tries ?? 0) + 1, what: lineOf(w), train: w.train, ...(handed ? { handed } : {}) };
}

/**
 * #2195: a new wait told to no channel, never retried (#836), stays unsent while it waits, until a later send succeeds.
 * @param {Unsent[]} was @param {Record<string, Wait>} told @param {[ReturnType<typeof notify>, { change: string, items: Wait[] }][]} said @param {string} at @returns {Unsent[]}
 */
function unsentOf(was, told, said, at) {
  const kept = said.some(([ok]) => ok === true) ? [] : was.filter((u) => u.id in told);
  const missed = said.filter(([ok, m]) => ok === null && m.change === 'new').flatMap(([, m]) => m.items);
  return [...kept, ...missed.map((w) => ({ id: idOf(w), what: lineOf(w), first_at: at, tries: 1, train: w.train }))];
}

/**
 * Only a snapshot whose journal was read, and is not stale, decides: a carried or empty `waiting` is no clearance. A failed send stays pending
 * and is sent again at the next write, the waiting unchanged or not; only a sent (or channel-less) one is remembered as told.
 * @param {Record<string, any>} snapshot @param {{ dir: string, send?: (message: string, o?: { kind?: string }) => ReturnType<typeof notify>, now?: () => Date, hold?: () => void, quietMs?: number }} o
 */
export function decide(snapshot, { dir, send = sendPush, now = () => new Date(), hold = () => {}, quietMs = QUIET_LIMIT_MS }) {
  const status = snapshot?.status;
  const unread = undecided(status);
  if (unread) return unread;
  const memory = memoryOf(dir);
  const readAt = typeof status.sources.journal.read_at === 'string' ? status.sources.journal.read_at : null;
  // A writer that read the journal before the last decision's reader, and waited for the lock, would undo that decision.
  if (readAt && memory.read_at && readAt < memory.read_at) return { sent: [], failed: [], decided: false };
  // #1857: the dispatcher pushes its own question once (#832), so it is no transition here; it still counts among what is left.
  const { shown, quiet, renewed } = quietOf(status.waiting.filter((/** @type {Wait} */ w) => w?.kind !== QUESTION), memory, { nowMs: now().getTime(), limitMs: quietMs });
  memory.told = Object.fromEntries(Object.entries(memory.told).filter(([id]) => !renewed.includes(id)));
  const { fresh: unseen, cleared: gone } = transitionsOf(shown, memory);
  // #2265: kept in told until its push goes, so a failed one is retried and its clearance still said.
  const fresh = [...unseen, ...shown.filter(ownsNow(memory))];
  // An inbox not read hides a refusal only it holds: that is no clearance (#907 C16).
  const cleared = status.sources.inbox?.ok === false ? gone.filter((w) => w.kind !== 'refused' && w.kind !== 'blocked') : gone;
  const at = now().toISOString();
  const told = { ...memory.told };
  /** @type {Memory['pending']} */
  const pending = [];
  const [sent, failed] = [/** @type {string[]} */ ([]), /** @type {string[]} */ ([])];
  /** @type {[ReturnType<typeof notify>, { change: string, items: Wait[] }][]} */
  const said = [];
  for (const m of messagesOf(fresh, cleared, [...shown, ...status.waiting.filter((/** @type {Wait} */ w) => w?.kind === QUESTION)])) {
    hold();
    const ok = send(m.text, { kind: KIND_OF[m.change] });
    said.push([ok, m]);
    for (const w of m.items) {
      const id = idOf(w);
      if (ok === false || ok === PENDING_PUSH) pending.push(retryOf(memory, w, { change: /** @type {'new' | 'cleared'} */ (m.change), at, handed: ok === PENDING_PUSH }));
      else if (m.change === 'new') told[id] = w;
      else delete told[id];
    }
    if (ok !== PENDING_PUSH) (ok === false ? failed : sent).push(m.text);
  }
  const unsent = unsentOf(memory.unsent, told, said, at);
  const quietMoved = Object.keys(quiet).length + Object.keys(memory.quiet).length > 0;
  if (sent.length || failed.length || pending.length || quietMoved || memory.pending.length + memory.unsent.length || readAt !== memory.read_at || !fs.existsSync(path.join(dir, MEMORY_FILE))) {
    const file = path.join(dir, MEMORY_FILE);
    fs.writeFileSync(`${file}.tmp`, `${JSON.stringify({ told, pending, unsent, quiet, at, read_at: readAt ?? memory.read_at }, null, 1)}\n`);
    fs.renameSync(`${file}.tmp`, file);
  }
  return { sent, failed, decided: true };
}

/** #2265: an entry written before its `train` was kept reads it from its id, `kind:train:…`. @param {Pending | Unsent} p */
export const trainOfEntry = (p) => (Number.isInteger(p.train) ? p.train : Number(String(p.id).split(':')[1]));

/**
 * #2195: the heartbeat's `!!` lines, one per push not delivered, until a send succeeds; #2265: only `train`'s, where it is named.
 * @param {string} dir @param {number | null} [train]
 */
export function undeliveredOf(dir, train = null) {
  const { pending, unsent } = memoryOf(dir);
  return [...pending.filter((p) => !('handed' in p && p.handed)), ...unsent].filter((p) => train == null || trainOfEntry(p) === train).map((p) => `!! push not delivered: ${p.what ?? p.id} (${p.tries} tries)`);
}

const pause = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const soft = (/** @type {() => unknown} */ act) => {
  try {
    act();
  } catch {
    // the lock is gone or not this writer's: nothing to renew or remove
  }
};

/** @typedef {(() => void) & { hold: () => void }} WriteLock */

/**
 * One writer of the deployment's snapshot and its pushes at a time; a lock older than LOCK_STALE_MS is a crashed writer's.
 * Its holder renews it before each push (`hold`) and removes it only while its token is in it (#1000 C5).
 * Not the reader's `snapshot.json.lock` (#835), which it holds around this one.
 * @returns {Promise<WriteLock | null>} null: not taken, held too long or not writable, and no write may count as the holder's (#1414)
 */
export async function takeWriteLock(dir, { waitMs = LOCK_WAIT_MS, staleMs = LOCK_STALE_MS, clock = Date.now } = {}) {
  const lock = path.join(dir, LOCK_FILE);
  const until = clock() + waitMs;
  const token = `${process.pid}:${crypto.randomBytes(8).toString('hex')}`;
  const mine = () => fs.readFileSync(lock, 'utf8') === token;
  /** @type {WriteLock} */
  const held = Object.assign(() => soft(() => mine() && fs.rmSync(lock, { force: true })), {
    hold: () => soft(() => mine() && fs.utimesSync(lock, new Date(clock()), new Date(clock()))),
  });
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    return null;
  }
  for (;;) {
    try {
      fs.writeFileSync(lock, token, { flag: 'wx' });
      return held;
    } catch (error) {
      if (/** @type {any} */ (error)?.code !== 'EEXIST') return null;
      try {
        if (clock() - fs.statSync(lock).mtimeMs >= staleMs) {
          fs.rmSync(lock, { force: true });
          continue;
        }
      } catch {
        continue;
      }
    }
    if (clock() >= until) return null;
    await pause(LOCK_POLL_MS);
  }
}
