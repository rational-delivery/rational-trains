// @ts-check
// What the health tool finds, said once when it starts and once when it clears (#1273), on the snapshot writer's tick:
// a journal row for the Inbox, and a push where the machine's notifications level lets its severity through (#1651, over #1545).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { repoOf } from '../lib/config.mjs';
import { putResult } from '../lib/inbox.mjs';
import { readJson } from '../lib/files.mjs';
import { ownProvenance } from '../lib/provenance.mjs';
import { findingActionFile } from '../lib/result-file.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { repoStamp } from '../quality/journal.mjs';
import { closuresOf, MEMORY_FILE, memoryKeyed, rankOf } from './finding-closes.mjs';
import { commandPush, levelOf, notify } from './notify.mjs';
import { fileVulnerability } from './vulnerability-issue.mjs';

export { MEMORY_FILE };
/** #1545: a release before it writes this one alone; read once to seed MEMORY_FILE, never written. */
export const LEGACY_FILE = 'health-told.json';
const READ_MS = 60_000;
const HOUR = 3600e3;
const KEEP_MS = 30 * 24 * HOUR;
const MARK = Object.freeze({ red: '🔴', amber: '🟠', info: 'ℹ️' });
const LEVEL = Object.freeze({ red: 'action', amber: 'warn', info: 'info' });
const OF_TRAIN = new Set(['conductor', 'ride_check']);

/** @typedef {import('./status/health-view.mjs').Finding} Finding */
/** @typedef {import('./status/health-view.mjs').Checked} Checked */
/** @typedef {{ findings: Finding[], checked: Checked[] }} Health */
/** @typedef {import('./finding-closes.mjs').Close} Close */
/** @typedef {{ signal: string, severity: string, what: string, train: number | null, link: string | null, at: string, revision?: number, misses?: number, retold_at?: string, follows?: string, occurrences?: string[] }} Told  follows: the clearing it came back after; occurrences: #2415's merged ids' */
/** @typedef {{ revision: number, at: string, retold_at?: string }} Cleared */
/** @typedef {{ told: Record<string, Told>, cleared: Record<string, Cleared>, observed_at: string | null }} Memory */
/** @typedef {{ kind: string, severity: 'info' | 'warn' | 'action', train: number | null, text: string, link: string | null }} Notice */
/** @typedef {{ clearReads: number, retellMs: number }} Rules */
/** @typedef {{ told?: Told | null, cleared?: Cleared, notice?: Notice | null }} Step */

const mapOf = (/** @type {unknown} */ v) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? /** @type {Record<string, any>} */ (v) : {});

/** @param {string} dir @returns {Memory} */
export function memoryOf(dir) {
  /** @type {Record<string, unknown>} */
  const read = readJson(path.join(dir, MEMORY_FILE), null) ?? { told: readJson(path.join(dir, LEGACY_FILE), null)?.told };
  return memoryKeyed({ told: mapOf(read.told), cleared: mapOf(read.cleared), observed_at: typeof read.observed_at === 'string' ? read.observed_at : null });
}

/** @param {Told} t @returns {Notice} */
const started = (t) => {
  const level = /** @type {keyof typeof MARK} */ (t.severity in MARK ? t.severity : 'red');
  return { kind: 'health', severity: /** @type {Notice['severity']} */ (LEVEL[level]), train: t.train, text: `${MARK[level]} health: ${t.what}`, link: t.link };
};
/** @param {Told} t @returns {Notice} */
const ended = (t) => ({ kind: 'recovered', severity: 'info', train: t.train, text: `✅ health, cleared: ${t.what}`, link: t.link });
/** @param {Finding} f */
const trainOf = (f) => (OF_TRAIN.has(f.signal) ? Number(f.id.split(':')[1]) || null : null);
const revisionOf = (/** @type {Checked | undefined} */ c) => (typeof c?.revision === 'number' ? c.revision : null);

/**
 * The revision whose read proves `id` absent now, or null. A signal with `entities` names each one it read, the id's
 * second part: true passed; false or null is no proof, and one it does not name is no longer there (#1545).
 * @param {string} id @param {Checked | undefined} c
 */
function passOf(id, c) {
  if (!c || revisionOf(c) === null) return null;
  if (!c.entities) return c.ok === true ? revisionOf(c) : null;
  const e = id.split(':')[1];
  return !Object.hasOwn(c.entities, e) || c.entities[e] === true ? revisionOf(c) : null;
}

/** @param {string | undefined} iso @param {Rules & { at: string }} r */
const recent = (iso, r) => iso != null && Date.parse(r.at) - Date.parse(iso) < r.retellMs;

/**
 * A finding read now. An evaluator older than the memory's, or of no revision, decides nothing: it neither changes a
 * told one nor tells again one a newer one cleared. Seen again within retellMs of its clearing, it is told once.
 * @param {Finding} f @param {number | null} rev @param {Memory} m @param {Rules & { at: string }} r @returns {Step}
 */
function seen(f, rev, m, r) {
  const t = m.told[f.id];
  if (t) {
    if (rev === null || rev < (t.revision ?? 0)) return { told: t };
    const now = { ...t, severity: f.severity, revision: rev, misses: 0 };
    return { told: now, notice: f.severity === t.severity ? null : started(now) };
  }
  const c = m.cleared[f.id];
  if (c && (rev === null || rev < c.revision)) return {};
  const quiet = c != null && recent(c.at, r) && recent(c.retold_at, r);
  const retold = c != null && recent(c.at, r) ? { retold_at: quiet ? c.retold_at : r.at } : {};
  const told = { signal: f.signal, severity: f.severity, what: f.what, train: trainOf(f), link: f.link, at: r.at, revision: rev ?? 0, misses: 0, ...retold, ...(c ? { follows: c.at } : {}) };
  return { told, notice: quiet ? null : started(told) };
}

/** A told finding not read now: cleared after clearReads passes in a row, each by its revision or a newer one. @param {Told} t @param {number | null} pass @param {Rules & { at: string }} r @returns {Step} */
function unseen(t, pass, r) {
  if (pass === null || pass < (t.revision ?? 0)) return { told: t };
  const misses = (t.misses ?? 0) + 1;
  if (misses < r.clearReads) return { told: { ...t, revision: pass, misses } };
  return { cleared: { revision: pass, at: r.at, ...(t.retold_at ? { retold_at: t.retold_at } : {}) }, notice: ended(t) };
}

/**
 * Pure: the memory after this read, and what it tells.
 * @param {Health} health @param {Memory} memory @param {Rules & { at: string }} rules @param {Record<string, Close>} [closed]
 */
export function changesOf(health, memory, rules, closed = {}) {
  const checks = new Map(health.checked.map((c) => [c.signal, c]));
  // #2207: a closed finding is still observed, so only a recovery the signal read retires its close.
  const now = new Map(observedOf(health).map((f) => [f.id, f]));
  /** @type {Memory['told']} */
  const told = {};
  const cleared = Object.fromEntries(Object.entries(memory.cleared).filter(([, c]) => Date.parse(rules.at) - Date.parse(c.at) < KEEP_MS));
  /** @type {Notice[]} */
  const notices = [];
  const take = (/** @type {string} */ id, /** @type {Step} */ s) => {
    if (s.told) {
      told[id] = s.told;
      delete cleared[id];
    }
    if (s.cleared) cleared[id] = s.cleared;
    if (s.notice) notices.push(s.notice);
  };
  const read = (/** @type {Finding} */ f) => take(f.id, seen(f, revisionOf(checks.get(f.signal)), memory, rules));
  for (const [id, t] of Object.entries(memory.told)) {
    const f = now.get(id);
    if (f) read(f);
    else take(id, unseen(t, passOf(id, checks.get(t.signal)), rules));
  }
  for (const f of now.values()) if (!Object.hasOwn(memory.told, f.id)) read(f);
  // #2401: a closed finding never told, read absent after its close, has recovered, so its next occurrence is another.
  for (const [id, close] of Object.entries(closed)) {
    const pass = told[id] || now.has(id) || (cleared[id]?.at ?? '') > close.at || rules.at <= close.at ? null : passOf(id, checks.get(close.signal));
    if (pass !== null) cleared[id] = { revision: pass, at: rules.at };
  }
  return { told, cleared, notices };
}

/** RT_HEALTH_CLEAR_READS and RT_HEALTH_RETELL_HOURS, their defaults where the settings cannot be read. @returns {Rules} */
export function rulesNow(read = () => loadSettings()) {
  const s = (() => {
    try {
      return read();
    } catch {
      return null;
    }
  })();
  const whole = (/** @type {string} */ key, /** @type {number} */ fallback) => {
    const v = Number(s?.get(key));
    return Number.isInteger(v) && v > 0 ? v : fallback;
  };
  return { clearReads: whole('healthClearReads', 2), retellMs: whole('healthRetellHours', 6) * HOUR };
}

/**
 * Its row always; its push through the configured command, red as action, amber as warn, the rest as info, held by the level (#1651).
 * @param {Notice} n @param {{ journal?: import('./notify.mjs').Journal, repo?: Record<string, string | undefined>, env?: NodeJS.ProcessEnv, spawn?: typeof import('node:child_process').spawnSync }} [o] @returns {ReturnType<typeof notify>}
 */
export const recordNotice = (n, o = {}) => notify({ source: 'health-told', ...n }, { push: commandPush(n.text, { env: o.env, spawn: o.spawn, repo: o.repo, noTopic: true }), journal: o.journal, repo: o.repo, level: levelOf(o.env) });
/** @returns {Promise<Health>} */
const healthNow = async () => /** @type {Health} */ (await (await import('./status/mcp-server.mjs')).healthNow());

/** @template T @param {Promise<T>} read @param {number} ms @returns {Promise<T>} */
function within(read, ms) {
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  const late = new Promise((_, fail) => {
    timer = setTimeout(() => fail(new Error(`the health read gave no answer in ${ms / 1000} s`)), ms);
  });
  return /** @type {Promise<T>} */ (Promise.race([read, late])).finally(() => clearTimeout(timer));
}

/**
 * Under the snapshot writer's lock: the health read first, then the memory. A read observed before the memory's last one
 * decides nothing, so a writer that outlived a stale lock never undoes a newer writer's decision.
 * A closed finding that recovered, or whose severity rose, has its close retired through the inbox, after the memory is written (#2207).
 * Last, a vulnerability streak told for the first time files its issue (#2608): a create that fails changes nothing told.
 * @param {{ dir: string, file?: typeof fileVulnerability, log?: (line: string) => void, health?: () => Promise<Health>, notice?: (n: Notice) => unknown, now?: () => Date, hold?: () => void, readMs?: number, rules?: () => Rules, retire?: (file: unknown) => Promise<unknown> }} o
 */
export async function tellHealth({ dir, health = healthNow, notice = recordNotice, now = () => new Date(), hold = () => {}, readMs = READ_MS, rules = rulesNow, retire = putResult, file = fileVulnerability, log = (line) => process.stderr.write(`${line}\n`) }) {
  hold();
  const observed = now().toISOString();
  const got = await within(health(), readMs);
  const memory = memoryOf(dir);
  if (memory.observed_at && observed < memory.observed_at) return { said: [], decided: false };
  const closed = closuresOf(dir)?.closed ?? {};
  const next = changesOf(got, memory, { ...rules(), at: observed }, closed);
  for (const n of next.notices) {
    hold();
    notice(n);
  }
  const kept = path.join(dir, MEMORY_FILE);
  fs.writeFileSync(`${kept}.tmp`, `${JSON.stringify({ told: next.told, cleared: next.cleared, observed_at: observed }, null, 1)}\n`);
  fs.renameSync(`${kept}.tmp`, kept);
  const ended = endedCloses(closed, memory, next);
  for (const [close, told] of ended) await retire(retireFile(close, told, observed));
  for (const f of got.findings.filter((x) => x.vulnerability && !Object.hasOwn(memory.told, x.id) && !Object.hasOwn(memory.cleared, x.id))) {
    const line = await file(f, { hold });
    if (line) log(line);
  }
  return { said: next.notices.map((n) => n.text), decided: true, retired: ended.map(([close]) => close.finding_id) };
}

/**
 * The closes this read ends: their finding recovered, or its severity rose. @param {Record<string, Close>} closed @param {Memory} memory
 * @param {{ told: Memory['told'], cleared: Memory['cleared'] }} next @returns {[Close, Told][]}
 */
function endedCloses(closed, memory, next) {
  const recovered = Object.keys(memory.told).filter((id) => closed[id] && !next.told[id] && next.cleared[id]);
  const risen = Object.keys(next.told).filter((id) => closed[id] && rankOf(next.told[id].severity) < rankOf(closed[id].severity));
  return [...recovered.map((id) => /** @type {[Close, Told]} */ ([closed[id], memory.told[id]])), ...risen.map((id) => /** @type {[Close, Told]} */ ([closed[id], next.told[id]]))];
}

/** The findings the read observed, closed ones included. @param {Health} health @returns {Finding[]} */
const observedOf = (health) => [...health.findings, ...health.checked.flatMap((c) => c.closed ?? [])];

/** One retirement per close it ends, however often it is told. @param {Close} close @param {Told} told @param {string} at @returns {unknown} */
function retireFile(close, told, at) {
  const occurrence = told.at ?? close.occurrence;
  const row = { action_id: crypto.createHash('sha256').update(`retire\n${close.action_id}`).digest('hex').slice(0, 24), ends: close.action_id, action: 'retire', finding_id: close.finding_id, signal: close.signal, severity: close.severity, occurrence, what: close.what, reason: null, install: String(repoStamp()), sender: 'health-told', sender_login: null, acted_at: at, recorded_at: at, source: 'health-told' };
  return findingActionFile({ repo: repoOf(), row, producer: 'health-told.mjs', now: new Date(at), provenance: ownProvenance() });
}
