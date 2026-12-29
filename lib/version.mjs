#!/usr/bin/env node
// @ts-check
// node rational-trains/lib/version.mjs: prints rational-trains/VERSION (semver); exit 1, empty stdout, when unreadable.
// Read beside this file, never the cwd; train/watch/rt-version.mjs reads origin/main's on purpose: keep them apart.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PINNED_START_SINCE } from './pin.mjs';
import { isRelease } from './release.mjs';
import { isMainModule } from './settings.mjs';
import { SYSTEM_FOLDER } from './system-root.mjs';

export const VERSION_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'VERSION');

/** #1982: the first release that declares how far back an update to it reaches; an older target declares nothing. */
const RANGE_SINCE = '0.8.0';
/** #1982: one-time bridges, a target line and the oldest release it updates from besides the rule; each leaves with the next line. */
const BRIDGES = Object.freeze({ '0.8': '0.7.17' });

/** @typedef {{ line: string, prior: string | null, last: string | null, bridge: string | null }} Range */

/** Numeric order of dotted versions, any number of parts. @param {string} a @param {string} b @returns {number} */
export const order = (a, b) => a.localeCompare(b, 'en', { numeric: true });

/** @param {string} v */
const lineOf = (v) => v.split('.').slice(0, 2).join('.');

/**
 * #1982, the Kubernetes-like rule: an update to a release of x.N goes from any release of x.N, from the last release of the line
 * before it, and from its line's bridge on. `releases`: every release known, the line before included; null before the rule.
 * @param {string} to @param {string[]} releases @returns {Range | null}
 */
export function supportedRange(to, releases) {
  if (order(to, RANGE_SINCE) < 0) return null;
  const [major, minor] = to.split('.').map(Number);
  const older = releases.filter((v) => order(v, `${major}.${minor}`) < 0).sort(order);
  const prior = minor > 0 ? `${major}.${minor - 1}` : older.length ? lineOf(/** @type {string} */ (older.at(-1))) : null;
  return { line: lineOf(to), prior, last: older.filter((v) => lineOf(v) === prior).at(-1) ?? null, bridge: BRIDGES[/** @type {keyof typeof BRIDGES} */ (lineOf(to))] ?? null };
}

/** A last release of the line before that is not known admits none of that line. @param {string} from @param {Range | null} r */
export const inRange = (from, r) => r == null || lineOf(from) === r.line || (lineOf(from) === r.prior && r.last != null && order(from, r.last) >= 0) || (r.bridge != null && order(from, r.bridge) >= 0);

/** @param {Range} r */
const rangeText = (r) => [`any ${r.line} release`, ...(r.last && !(r.bridge && order(r.last, r.bridge) >= 0) ? [`${r.last}, the last of ${r.prior}`] : []), ...(r.bridge ? [`${r.bridge} or later, the bridge to ${r.line}`] : [])].join(', or ');

/** @param {string} from @param {string} to @param {Range} r */
export const outsideLine = (from, to, r) => `${from} → ${to} is outside the releases ${to} updates from (${rangeText(r)})`;

/** What asks a bootstrap of release `to`, null for the newest, for a committed copy; an older one makes nothing else and does not know it (#2830). @param {string | null} to */
export const copyWord = (to) => (to === null || order(to, PINNED_START_SINCE) >= 0 ? ' --copy' : '');

/**
 * #1982: the one remedy, run from a checkout of the system (`system`, else a clone of `source` at the target), since the copy's
 * own uninstall may predate --keep-journal; the bootstrap names the source and the release, which it would otherwise take as
 * the public one's latest. The journal, the install id and the settings carry on, and so does a committed copy (`copy`), which
 * `rt upgrade --pin` alone moves to a pin (#2830).
 * @param {{ to: string, root?: string, source?: string | null, system?: string | null, copy?: boolean }} o
 */
export function reinstallLine({ to, root = '<your product>', source = null, system = null, copy = false }) {
  const sys = system ?? (source ? path.join(path.dirname(root), `${SYSTEM_FOLDER}-v${to}`) : '<a checkout of the system at v{to}>'.replace('{to}', to));
  const clone = !system && source ? `git clone -q --branch v${to} https://github.com/${source}.git ${sys}, then ` : '';
  const bootstrap = `node ${path.join(sys, 'train/setup/bootstrap.mjs')} --root ${root}${source ? ` --source ${source}` : ''} --to v${to}${copy ? copyWord(to) : ''}`;
  return `reinstall, keeping the journal: ${clone}node ${path.join(sys, 'train/uninstall.mjs')} --root ${root} --keep-journal, then ${bootstrap}, then /rt-setup, whose start question then keeps this installation's records`;
}

/** The system's version, or null when missing or not semver: never a guess. @param {string} [file] @returns {string | null} */
export function rtVersion(file = VERSION_FILE) {
  try {
    const text = fs.readFileSync(file, 'utf8').trim();
    return isRelease(text) ? text : null;
  } catch {
    return null;
  }
}

if (isMainModule(import.meta.url)) {
  const v = rtVersion();
  if (v) process.stdout.write(`${v}\n`);
  else {
    process.stderr.write(`version.mjs: ${VERSION_FILE} is missing or not <major>.<minor>.<patch>[.<hotfix>]\n`);
    process.exitCode = 1;
  }
}
