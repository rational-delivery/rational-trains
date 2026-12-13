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

/** @typedef {import('./status/health-view.mjs').Finding} Finding */
/** @typedef {{ finding_id: string, signal: string, severity: string | null, occurrence: string | null, what: string | null, reason: string | null, by: string, login: string | null, at: string, action_id: string }} Close */
/** @typedef {{ action_id: string, action: string, at: string }} Last */
/** @typedef {{ last: Record<string, Last>, closed: Record<string, Close>, ended: Record<string, string> }} Closures  ended: each retired close's action_id, with when */
/** @typedef {{ told?: Record<string, { at: string, follows?: string }>, cleared?: Record<string, { at: string }> }} Seen  the health memory's told and cleared */

/** A severity's rank, red the highest (0); none is red's. @param {string | null | undefined} severity */
export const rankOf = (severity) => RANK[/** @type {keyof typeof RANK} */ (severity ?? 'red')] ?? 0;

/** @param {Last} a @param {Last} b */
const after = (a, b) => a.at > b.at || (a.at === b.at && a.action_id > b.action_id);

/**
 * Pure: the newest action per finding wins, by acted_at then action_id, so the projection is the same in any order and a
 * replayed older action never undoes a later one. @param {Closures} state @param {Record<string, any>} row a finding_actions row @returns {Closures}
 */
export function foldAction(state, row) {
  const id = String(row.finding_id);
  const mark = { action_id: String(row.action_id), action: String(row.action), at: String(bqIso(row.acted_at)) };
  if (mark.action === 'retire') return retired(state, id, String(row.ends), mark.at);
  const held = state.last[id];
  if (held && !after(mark, held)) return state;
  const closed = { ...state.closed };
  if (mark.action === 'close' && !Object.hasOwn(state.ended, mark.action_id)) closed[id] = { finding_id: id, signal: String(row.signal), severity: row.severity ?? null, occurrence: row.occurrence ?? null, what: row.what ?? null, reason: row.reason || null, by: String(row.sender), login: row.sender_login ?? null, at: mark.at, action_id: mark.action_id };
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

/** The projection, null where it is missing or not one. @param {string} dir @returns {Closures | null} */
export function closuresOf(dir) {
  const read = readJson(path.join(dir, CLOSED_FILE), null);
  return isMap(read) && isMap(read.last) && isMap(read.closed) ? { last: read.last, closed: read.closed, ended: isMap(read.ended) ? read.ended : {} } : null;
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
  const other = close.occurrence ? told.at !== close.occurrence : (told.follows ?? '') > close.at;
  return other ? `it came back at ${told.at}` : null;
}
