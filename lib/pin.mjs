// Not @ts-check: the app's type check takes this file in through system-root.mjs, and it has no Node types.
// It imports Node's own modules and release.mjs alone: the session hook's copy (lib/session-hook-install.mjs) carries both.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { RELEASE_TAG } from './release.mjs';

/** At the product's root: the release its laid rational-trains/ is, by digest and source (docs/designs/binary-install.md). */
export const PIN_FILE = 'rational-trains.pin';
/** The first release whose every tool reads a pin: an older one takes a commit that holds only a pin for one with no system. */
export const PIN_SINCE = '0.8.11';
/** The first release whose setup takes a pinned product for a product: an older one's takes it for the system's own checkout (#2830). */
export const PINNED_START_SINCE = '0.8.13';
/** @public What .gitignore holds for a laid folder: lib/lay.mjs's (#2749). */
export const IGNORE_LINE = '/rational-trains/';

/** @typedef {{ release: string, manifest: string, source: string }} Pin  release without its v, manifest 64 hex, source owner/name */

/** @type {ReadonlyArray<{ key: string, field: keyof Pin, before: string, shape: RegExp, wanted: string }>} in the file's order */
const KEYS = Object.freeze([
  { key: 'RT_PIN_RELEASE', field: 'release', before: 'v', shape: RELEASE_TAG, wanted: 'v<x.y.z> or v<x.y.z.w>' },
  { key: 'RT_PIN_MANIFEST', field: 'manifest', before: 'sha256:', shape: /^sha256:([0-9a-f]{64})$/, wanted: 'sha256:<64 lowercase hex digits>' },
  { key: 'RT_PIN_SOURCE', field: 'source', before: '', shape: /^([A-Za-z0-9-]{1,39}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100})$/, wanted: 'owner/name' },
]);

/** Strict, KEY=value with no space, quote or note after it, as bin/rt's sed reads the same file; no refusal shows a value. @param {string} text @returns {Pin} */
export function parsePin(text) {
  /** @type {Partial<Pin>} */
  const pin = {};
  for (const [i, line] of text.split('\n').entries()) {
    if (!line.trim() || line.startsWith('#')) continue;
    const [, name, value] = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line) ?? [];
    if (!name) throw new Error(`${PIN_FILE}, line ${i + 1}: not a KEY=value line`);
    const known = KEYS.find((k) => k.key === name);
    if (!known) throw new Error(`${PIN_FILE}, line ${i + 1}: ${name} is not one of its keys, ${KEYS.map((k) => k.key).join(', ')}`);
    if (pin[known.field] !== undefined) throw new Error(`${PIN_FILE}, line ${i + 1}: ${name} is there twice`);
    const read = known.shape.exec(value);
    if (!read) throw new Error(`${PIN_FILE}, line ${i + 1}: ${name} is not ${known.wanted}`);
    pin[known.field] = read[1];
  }
  const missing = KEYS.find((k) => pin[k.field] === undefined);
  if (missing) throw new Error(`${PIN_FILE}: ${missing.key} is missing: ${missing.key}=${missing.wanted}`);
  return /** @type {Pin} */ (pin);
}

/** @public The file's text, which parsePin reads back as `pin`; a pin it would refuse throws here too: the writers' (#2767). @param {Pin} pin */
export function pinText(pin) {
  const text = KEYS.map((k) => `${k.key}=${k.before}${pin[k.field]}\n`).join('');
  parsePin(text);
  return text;
}

/** @param {string} root @param {string[]} args */
function git(root, args) {
  // A hook's GIT_DIR would answer for another repository, as in system-root.mjs's productRoot.
  const env = { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined };
  return execFileSync('git', ['-C', root, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000 });
}

/** The blob is read by its own id, so a branch that moves between the two reads gives no mixed answer. @param {string} root @param {string} ref @returns {string | null} */
function pinAt(root, ref) {
  try {
    const entry = git(root, ['ls-tree', '--end-of-options', ref, '--', PIN_FILE]);
    return entry ? git(root, ['show', entry.split(/\s/)[2]]) : null;
  } catch (error) {
    const { stderr, message } = /** @type {any} */ (error);
    const said = String(stderr || message).trim().split('\n')[0];
    throw new Error(`${PIN_FILE} at ${ref} cannot be read: ${said}`);
  }
}

/** @param {string} root @returns {string | null} */
function pinHere(root) {
  try {
    return fs.readFileSync(path.join(root, PIN_FILE), 'utf8');
  } catch (error) {
    if (/** @type {any} */ (error).code === 'ENOENT') return null;
    throw error;
  }
}

/** The checkout's pin, or the commit's; null only where the file is not there, a throw where it is unread or malformed. @param {string} root @param {{ ref?: string }} [options] @returns {Pin | null} */
export function readPin(root, { ref } = {}) {
  const text = ref === undefined ? pinHere(root) : pinAt(root, ref);
  return text === null ? null : parsePin(text);
}
