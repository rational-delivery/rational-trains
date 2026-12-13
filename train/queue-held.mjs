// @ts-check
// #1873: the cars the release queue stopped, nothing merged; a beat after the mark frees the lane, a new lease clears it.
import fs from 'node:fs';
import path from 'node:path';

import { readJson, stateDir } from '../lib/files.mjs';

/** @typedef {{ since: string, lane: string | null, pr: number | null }} Mark */

/** @param {number} train @param {string} [dir] */
const heldFile =(train, dir = stateDir()) => path.join(dir, `queue-held-${Number(train)}.json`);

/** @param {number} train @param {string} dir @returns {Record<string, Mark>} */
const marksOf = (train, dir) => {
  const v = readJson(heldFile(train, dir), {});
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
};

/** @param {number} train @param {string} dir @param {Record<string, Mark>} marks */
function writeMarks(train, dir, marks) {
  const file = heldFile(train, dir);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(marks));
  fs.renameSync(tmp, file);
}

/** @param {{ train: number, car: number, lane?: string | null, pr?: number | null, since?: string, dir?: string }} o */
export function markHeld({ train, car, lane = null, pr = null, since = new Date().toISOString(), dir = stateDir() }) {
  writeMarks(train, dir, { ...marksOf(train, dir), [String(car)]: { since, lane, pr } });
}

/** @param {{ train: number, car: number, dir?: string }} o @returns {Mark | null} */
export const heldMark = ({ train, car, dir = stateDir() }) => marksOf(train, dir)[String(car)] ?? null;

/** @param {{ train: number, car: number, dir?: string }} o @returns {Mark | null} */
export function clearHeld({ train, car, dir = stateDir() }) {
  const marks = marksOf(train, dir);
  const mark = marks[String(car)] ?? null;
  if (!mark) return null;
  delete marks[String(car)];
  writeMarks(train, dir, marks);
  return mark;
}

/**
 * Held since before the last beat is held past one heartbeat.
 * @param {number} train @param {string | null | undefined} beatAt @param {{ dir?: string }} [o] @returns {Map<number, string>}
 */
export function heldPast(train, beatAt, { dir = stateDir() } = {}) {
  const last = Date.parse(String(beatAt ?? ''));
  if (!Number.isFinite(last)) return new Map();
  return new Map(Object.entries(marksOf(train, dir)).filter(([, m]) => Date.parse(m?.since) <= last).map(([car, m]) => [Number(car), m.since]));
}
