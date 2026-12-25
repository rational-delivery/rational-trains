import fs from 'node:fs';
import { systemPrefix } from '../../lib/system-root.mjs';

/** Where the cloud run's context lands in the uploaded tree (rational-trains/ci/cloud-test.sh); gitignored. */
export const CONTEXT_FILE = `${systemPrefix()}ci/static-context.json`;

export const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const count = (v) => Number.isInteger(v) && v >= 0;
/** A map with no prototype: a rule named "constructor" or "__proto__" is a key like any other. @param {Iterable<[string, any]>} [entries] @returns {Record<string, any>} */
export const dict = (entries = []) => {
  const map = Object.create(null);
  for (const [key, value] of entries) map[key] = value;
  return map;
};

const strings = (list) => list.filter((f) => typeof f === 'string');
const names = (out) => out.split('\0').filter(Boolean);

/**
 * The files the branch removed and added against the merge base, with no renames: a rename's old name is removed (a tool's
 * FROM_ROOT file among them did not run), its new name added, as an untracked file is (#1504).
 */
export function addedAndRemoved({ mergeBase, git }) {
  const diff = (filter) => names(git(['diff', '--name-only', '-z', '--no-renames', `--diff-filter=${filter}`, mergeBase, '--']));
  const untracked = names(git(['ls-files', '-z', '--others', '--exclude-standard']));
  return { removed: diff('D').sort(), added: [...new Set([...diff('A'), ...untracked])].sort() };
}

/** The tools whose baselines are in `dir`; none where it cannot be read. @param {string} dir @returns {string[]} */
export function toolsIn(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -'.json'.length));
  } catch {
    return [];
  }
}

/** A baseline's raise is in counts, a class's (#2603) in words. @param {any} r */
const isRaise = (r) => {
  if (!isObject(r) || typeof r.tool !== 'string' || typeof r.rule !== 'string') return false;
  if (typeof r.before === 'string') return typeof r.after === 'string';
  return count(r.before) && (count(r.after) || (r.after === null && typeof r.unheld === 'string'));
};

/** A count the branch lowers below its merge base's (lowered.mjs, #2341). @param {any} l */
const isLowering = (l) => isObject(l) && [l.file, l.tool, l.rule, l.mode].every((s) => typeof s === 'string') && count(l.before) && count(l.after) && l.after < l.before && (l.sample === null || typeof l.sample === 'string');

/** A list of the context's that is there, each entry of its shape; nothing where it is not. @param {any} data @param {string} key @param {(v: any) => boolean} shaped */
const shapedList = (data, key, shaped) => (Array.isArray(data?.[key]) ? { [key]: data[key].filter(shaped) } : {});

export function readContextFile(file) {
  let data = null;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // None, or not JSON: the changed files are not known, and it is no release.
  }
  const lists = Object.fromEntries(['lockfile', 'removed', 'added'].filter((k) => Array.isArray(data?.[k])).map((k) => [k, strings(data[k])]));
  return {
    changed: Array.isArray(data?.files) ? { files: strings(data.files), base: data.base ?? null, ...shapedList(data, 'raises', isRaise), ...shapedList(data, 'lowers', isLowering), ...lists } : null,
    release: data?.release === true,
  };
}
