// @ts-check
// #1873: two Ready cars sharing a file go in the order the queue runs them, never by a flag or the owner; docs pages
// and the static-analysis baselines are info; a car still In Progress holds, and --allow-overlap stays for it.
import path from 'node:path';

import { BASELINE_DIRS, ROOT } from '../ci/static/ratchet.mjs';
import { systemPrefix } from '../lib/system-root.mjs';

/** @typedef {{ car: number, status: string, source?: string, shared: string[] }} Overlap */

const READY = 'Ready for Deployment';
// Their `.md` files are read as code: skills, templates, prompts.
const CODE_DIRS = Object.freeze(['.github', '.claude', 'skills', 'prompts', 'train', 'lib', 'ci', 'cloud-reviewer', 'quality', 'hooks', 'src', 'supabase', 'apps']);

export const baselinePlaces = (dirs = BASELINE_DIRS, root = ROOT) => dirs.map((d) => `${path.relative(root, d).split(path.sep).join('/')}/`).filter((d) => d !== '/' && !d.startsWith('../'));

/** @param {string} file @param {string} [prefix] */
function isDocsPath(file, prefix = systemPrefix()) {
  const own = prefix && file.startsWith(prefix) ? file.slice(prefix.length) : file;
  if (own.startsWith('docs/')) return true;
  if (!/\.md$/i.test(own)) return false;
  return !own.split('/').slice(0, -1).some((dir) => CODE_DIRS.includes(dir));
}

/** A planned overlap's `a ~ b` is info only when both are. @param {string} item @param {{ baselines?: string[], prefix?: string }} [o] */
export function isInfoPath(item, { baselines = baselinePlaces(), prefix = systemPrefix() } = {}) {
  const one = (/** @type {string} */ f) => isDocsPath(f, prefix) || (f.endsWith('.json') && baselines.some((b) => f.startsWith(b) && !f.slice(b.length).includes('/')));
  return String(item).split(' ~ ').every(one);
}

/** @param {string[]} shared @param {{ baselines?: string[], prefix?: string }} [o] */
export const holdingOf = (shared, o) => shared.filter((f) => !isInfoPath(f, o));

/** @param {Overlap} m @param {number[]} allow */
const kindOf = (m, allow) => (allow.includes(m.car) ? 'allowed' : m.status === READY ? 'readyFirst' : 'held');

/** @param {Overlap[]} found @param {number[]} allow @param {{ baselines?: string[], prefix?: string }} o @param {(line: string) => void} log */
function sorted(found, allow, o, log) {
  /** @type {Record<'info' | 'allowed' | 'readyFirst' | 'held', Overlap[]>} */
  const by = { info: [], allowed: [], readyFirst: [], held: [] };
  for (const m of found) {
    const holding = holdingOf(m.shared, o);
    const light = m.shared.filter((f) => !holding.includes(f));
    if (light.length) log(`== touches: info: shares ${light.join(', ')} with #${m.car} (${m.status}): docs or a static-analysis baseline, which the merge brings in; no hold`);
    if (holding.length) by[kindOf(m, allow)].push({ ...m, shared: holding });
    else by.info.push(m);
  }
  return by;
}

/** @param {number} pr @param {Overlap[]} held @param {(m: Overlap) => string} named */
function holdOf(pr, held, named) {
  const [some, are] = held.length === 1 ? ['a car', 'that car is'] : ['cars', 'they are'];
  const cars = held.map((m) => m.car).join(',');
  return Object.assign(new Error(`the touches check holds PR #${pr}: it shares files with ${held.map(named).join('; ')}, ${some} still in progress. It goes once ${are} Ready or Done, or --allow-overlap ${cars} releases it first, and the other brings it in at its own release (train-lanes.md §2)`), { step: 'start', overlaps: held });
}

/**
 * Throws, step "start", when a car neither Ready nor allowed shares a file that is not info.
 * @param {{ pr: number, found: Overlap[], allow?: number[], named: (m: Overlap) => string, log?: (line: string) => void, count: number, baselines?: string[], prefix?: string }} o
 */
export function orderOverlaps({ pr, found, allow = [], named, log = () => {}, count, baselines, prefix }) {
  const by = sorted(found, allow, { baselines, prefix }, log);
  for (const m of by.allowed) log(`== touches: shares files with ${named(m)}; allowed by --allow-overlap, released first`);
  if (by.held.length) throw holdOf(pr, by.held, named);
  for (const m of by.readyFirst) log(`== touches: shares ${m.shared.join(', ')} with #${m.car} (Ready): released first, #${m.car} brings it in at its own release`);
  log(`== touches: ${count} file(s); no car in progress holds it`);
  return { overlaps: found, allowed: by.allowed, readyFirst: by.readyFirst, info: by.info };
}

const PAGE = /(?:^|[\s`(*[])((?:[\w.-]+\/)*[\w.-]+\.md)(?=$|[\s`),;:*\]])/gm;

/** @param {string} text @param {string[]} touches @param {string} [prefix] */
export function docsPages(text, touches = [], prefix = systemPrefix()) {
  const named = [...String(text ?? '').matchAll(PAGE)].map((m) => m[1]);
  return [...new Set([...named, ...touches].filter((p) => !/[*?]/.test(p) && p.includes('/') && !/^changelog\.d\//.test(p) && isDocsPath(p, prefix)))].sort();
}
