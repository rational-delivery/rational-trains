// @ts-check
// The owner's closes of health findings (#2207): finding_actions rows the station appends, closed-findings.json their projection.
import fs from 'node:fs';
import path from 'node:path';

import { readJson } from '../lib/files.mjs';
import { bqIso } from '../lib/time.mjs';

export const MEMORY_FILE = 'health-memory.json';
export const CLOSED_FILE = 'closed-findings.json';
const DAY = 24 * 3600e3;
const LAPSE_MS = 7 * DAY;
const KEEP_MS = 30 * DAY;
const RANK = Object.freeze({ red: 0, amber: 1, info: 2 });
const WINDOW_MS = 10 * 60e3;
const USAGE_ID = /^(usage:.+:(?:five_hour|weekly):)(.+)$/;

/** @typedef {import('./status/health-view.mjs').Finding} Finding */
/** @typedef {{ finding_id: string, signal: string, severity: string | null, occurrence: string | null, what: string | null, reason: string | null, by: string, login: string | null, at: string, action_id: string }} Close */
/** @typedef {{ action_id: string, action: string, at: string }} Last */
/** @typedef {{ last: Record<string, Last>, closed: Record<string, Close>, ended: Record<string, string> }} Closures  ended: each retired close's action_id, with when */
/** @typedef {{ told?: Record<string, { at: string, follows?: string, occurrences?: string[] }>, cleared?: Record<string, { at: string }> }} Seen  the health memory's told and cleared */

/** A severity's rank, red the highest (0); none is red's. @param {string | null | undefined} severity */
export const rankOf = (severity) => RANK[/** @type {keyof typeof RANK} */ (severity ?? 'red')] ?? 0;

/**
 * #2415: a usage finding's window by its reset to the nearest 10 minutes, as the gate reads a reset moved (gate-row.mjs):
 * the endpoint's reset moves by milliseconds between reads. Any other id as it is. @param {string} id
 */
export function findingKey(id) {
  const m = USAGE_ID.exec(id);
  const ms = m ? Date.parse(m[2]) : NaN;
  return m && Number.isFinite(ms) ? `${m[1]}${new Date(Math.round(ms / WINDOW_MS) * WINDOW_MS).toISOString()}` : id;
}

/** @param {Pick<Last, 'at' | 'action_id'>} a @param {Pick<Last, 'at' | 'action_id'>} b */
const after = (a, b) => a.at > b.at || (a.at === b.at && a.action_id > b.action_id);

/**
 * Pure: the newest action per finding wins, by acted_at then action_id, so the projection is the same in any order and a
 * replayed older action never undoes a later one. @param {Closures} state @param {Record<string, any>} row a finding_actions row @returns {Closures}
 */
export function foldAction(state, row) {
  const id = findingKey(String(row.finding_id));
  const mark = { action_id: String(row.action_id), action: String(row.action), at: String(bqIso(row.acted_at)) };
  if (mark.action === 'retire') return retired(state, id, String(row.ends), mark.at);
  const held = state.last[id];
  if (held && !after(mark, held)) return state;
  const closed = { ...state.closed };
  if (mark.action === 'close' && !Object.hasOwn(state.ended, mark.action_id)) closed[id] = { finding_id: String(row.finding_id), signal: String(row.signal), severity: row.severity ?? null, occurrence: row.occurrence ?? null, what: row.what ?? null, reason: row.reason || null, by: String(row.sender), login: row.sender_login ?? null, at: mark.at, action_id: mark.action_id };
  else delete closed[id];
  return { ...state, last: { ...state.last, [id]: mark }, closed };
}

/** A retirement ends the one close it names, whenever it is folded, and never a newer one. @param {Closures} state @param {string} id @param {string} ends @param {string} at @returns {Closures} */
function retired(state, id, ends, at) {
  const closed = { ...state.closed };
  if (closed[id]?.action_id === ends) delete closed[id];
  return { ...state, closed, ended: { ...state.ended, [ends]: at } };
}

/** The projection from the journal's rows alone. @param {Record<string, any>[]} rows @returns {Closures} */
export function closuresFromRows(rows) {
  /** @type {Closures} */
  let state = { last: {}, closed: {}, ended: {} };
  for (const row of rows) state = foldAction(state, row);
  return state;
}

/** @param {unknown} v */
const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** #2415: a projection written under millisecond ids, keyed by findingKey; a key's newest mark wins, as in foldAction. @param {Closures} state @returns {Closures} */
function keyed(state) {
  /** @type {Closures} */
  const out = { last: {}, closed: {}, ended: state.ended };
  for (const [id, mark] of Object.entries(state.last)) {
    const key = findingKey(id);
    if (out.last[key] && !after(mark, out.last[key])) continue;
    out.last[key] = mark;
    if (state.closed[id]) out.closed[key] = state.closed[id];
    else delete out.closed[key];
  }
  for (const [id, close] of Object.entries(state.closed)) {
    const key = findingKey(id);
    const held = out.closed[key];
    if (!Object.hasOwn(state.last, id) && !out.last[key] && (!held || after(close, held))) out.closed[key] = close;
  }
  return out;
}

/** A projection as read, keyed by findingKey; null where it is not one. @param {any} read @returns {Closures | null} */
export const closuresIn = (read) => (isMap(read) && isMap(read.last) && isMap(read.closed) ? keyed({ last: read.last, closed: read.closed, ended: isMap(read.ended) ? read.ended : {} }) : null);

/** The projection, null where it is missing or not one. @param {string} dir @returns {Closures | null} */
export const closuresOf = (dir) => closuresIn(readJson(path.join(dir, CLOSED_FILE), null));

/**
 * #2415: the health memory keyed by findingKey. A window told under several ids is one told: its first `at` and `follows`,
 * each id's `at` as its `occurrences`, its newest state; a key still told has no clearing, which only its ids' jitter made;
 * one not told keeps its newest.
 * @template {Seen} M @param {M} memory @returns {M}
 */
export function memoryKeyed(memory) {
  /** @type {Record<string, any[]>} */
  const told = {};
  for (const [id, t] of Object.entries(isMap(memory.told) ? memory.told : {})) (told[findingKey(id)] ??= []).push(t);
  /** @type {Record<string, any>} */
  const cleared = {};
  for (const [id, c] of Object.entries(isMap(memory.cleared) ? memory.cleared : {})) {
    const key = findingKey(id);
    if (!told[key] && !(cleared[key]?.at > c.at)) cleared[key] = c;
  }
  const merged = Object.fromEntries(
    Object.entries(told).map(([key, all]) => {
      const [first, ...rest] = all.sort((a, b) => String(a.at).localeCompare(String(b.at)));
      const { follows, ...newest } = rest.at(-1) ?? first;
      const occurrences = rest.length ? { occurrences: [...new Set(all.flatMap((t) => [t.at, ...(t.occurrences ?? [])]))] } : {};
      return [key, { ...newest, at: first.at, ...occurrences, ...(first.follows ? { follows: first.follows } : {}) }];
    }),
  );
  return /** @type {M} */ ({ ...memory, told: merged, cleared });
}

/**
 * The station's one write of the projection: a missing or broken one rebuilt from the journal's rows first, then the action
 * folded in; marks older than KEEP_MS dropped, their closes long lapsed. @param {string} dir @param {Record<string, any>} row
 * @param {{ rebuild: () => Promise<Record<string, any>[]>, now?: Date }} o @returns {Promise<Closures>}
 */
export async function applyAction(dir, row, { rebuild, now = new Date() }) {
  const next = foldAction(closuresOf(dir) ?? closuresFromRows(await rebuild()), row);
  const recent = (/** @type {string} */ at) => now.getTime() - Date.parse(at) < KEEP_MS;
  const last = Object.fromEntries(Object.entries(next.last).filter(([, m]) => recent(m.at)));
  const kept = { last, closed: Object.fromEntries(Object.entries(next.closed).filter(([id]) => Object.hasOwn(last, id))), ended: Object.fromEntries(Object.entries(next.ended).filter(([, at]) => recent(at))) };
  const file = path.join(dir, CLOSED_FILE);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(kept, null, 1)}\n`);
  fs.renameSync(`${file}.tmp`, file);
  return kept;
}

/**
 * Why a close no longer holds the finding read now, or null while it does: past 7 days, a severity risen, a recovery the
 * station saw since, or another occurrence of the id than the one closed. @param {Finding} f @param {Close} close @param {Seen | null} memory @param {number} now
 * @returns {string | null}
 */
export function closeLapse(f, close, memory, now) {
  if (!(now - Date.parse(close.at) < LAPSE_MS)) return 'closed over 7 days ago';
  if (rankOf(f.severity) < rankOf(close.severity)) return `its severity rose from ${close.severity} to ${f.severity}`;
  const cleared = memory?.cleared?.[f.id];
  if (cleared && cleared.at > close.at) return `it recovered at ${cleared.at}`;
  const told = memory?.told?.[f.id];
  if (!told) return null;
  // #2401: with no occurrence, the station's first record is the one closed; a later one follows a clearing after the close.
  // #2415: a close under a millisecond id of the key names an occurrence of the key only where the merge kept it.
  const known = [told.at, ...(told.occurrences ?? [])];
  const named = close.occurrence && (close.finding_id === f.id || known.includes(close.occurrence));
  const other = named ? !known.includes(close.occurrence) : (told.follows ?? '') > close.at;
  return other ? `it came back at ${told.at}` : null;
}
