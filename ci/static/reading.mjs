// A baseline's reading (#2603): the commit, date, tool version, configuration and scope its counts were taken at, and what a
// run with another version, configuration or scope says of it.
import { isObject } from './context.mjs';

/**
 * @typedef {{ mode: string, paths?: string[], source?: string | null, extensions?: string | null }} Scope
 * @typedef {{ version?: string | null, config?: string | null, scope?: Scope | null }} Taken
 * @typedef {{ commit: string | null, date: string, version: string | null, config: string | null, scope: Scope | null }} Reading
 */

const said = (/** @type {unknown} */ v) => v === null || (typeof v === 'string' && v !== '');
/** Each key and what it holds. @type {readonly [string, (v: any) => boolean][]} */
const KEYS = [
  ['commit', said],
  ['date', (v) => /^\d{4}-\d{2}-\d{2}$/.test(v)],
  ['version', said],
  ['config', (v) => v === null || /^sha256:[0-9a-f]{64}$/.test(v)],
  ['scope', (v) => v === null || (isObject(v) && typeof v.mode === 'string')],
];

/** A baseline file's `reading`, null where it has none; throws on one that is not whole. @param {any} reading @returns {Reading | null} */
export function parseReading(reading) {
  if (reading === undefined) return null;
  const names = KEYS.map(([name]) => name);
  const wrong = isObject(reading) ? [...KEYS.filter(([name, holds]) => !holds(reading[name])).map(([name]) => name), ...Object.keys(reading).filter((k) => !names.includes(k))] : names;
  if (wrong.length) throw new Error(`"reading" is not { ${names.join(', ')} } (where the counts came from): ${wrong.join(', ')}`);
  return reading;
}

/** A scope without its paths, which every car changes: an affected reading is compared with another (#2604). @param {Scope | null | undefined} scope */
const kindOf = (scope) => scope && /** @type {Scope} */ (Object.fromEntries(Object.entries(scope).filter(([k]) => k !== 'paths')));

/** @param {{ commit: string | null, date: string }} at @param {Taken} result a tool's result @returns {Reading} */
export const readingOf = ({ commit, date }, { version = null, config = null, scope = null }) => ({ commit, date, version, config, scope: kindOf(scope) ?? null });

const flat = (/** @type {Scope | null | undefined} */ scope) => scope && JSON.stringify(Object.entries(kindOf(scope) ?? {}).sort());

/** What moved since the reading, in words; null where nothing did. A side that does not know is not compared. @param {Reading | null} reading @param {Taken} result */
export function notComparable(reading, result) {
  if (!reading) return null;
  const moved = (/** @type {any} */ was, /** @type {any} */ now) => was != null && now != null && was !== now;
  const changes = [
    moved(reading.version, result.version) && `version ${reading.version} → ${result.version}`,
    moved(reading.config, result.config) && 'its configuration changed',
    moved(flat(reading.scope), flat(result.scope)) && 'its scope changed',
  ].filter(Boolean);
  return changes.length ? `not comparable since the reading of ${reading.commit ?? reading.date}: ${changes.join(', ')}` : null;
}
