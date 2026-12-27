// @ts-check
// A product's laid rational-trains/ against the manifest it carries (docs/designs/binary-install.md). It only reads that folder: never
// git, which ignores it, nor the installed releases, nor the network.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { SYSTEM_FOLDER } from './system-root.mjs';

/** The release's manifest.json as the laid folder holds it, byte for byte: the pin's digest is this file's. */
export const LAID_MANIFEST = `${SYSTEM_FOLDER}/manifest.json`;

/** What cloud-test.sh adds to the upload under rational-trains/, which no copy carries. */
export const LAUNCHER_FILES = Object.freeze(['flag-context.json', 'static-context.json', 'typing-context.json', 'gitleaks-commits.json', 'changed-lines.json', 'test-selection.json', 'test-durations.json', 'public-paths-previous.json', 'static-adapters.json'].map((f) => `${SYSTEM_FOLDER}/ci/${f}`));

/** The product's static adapters as the merge base has them, which cloud-test.sh copies beside its record (#461). */
const LAUNCHER_DIR = `${SYSTEM_FOLDER}/ci/static-adapters/`;

/** In a cloud run's tree, the files the record of the static adapters' copy names: a file a branch put beside them counts. @param {string} root @returns {Set<string>} */
export function copiedAdapters(root) {
  try {
    const files = JSON.parse(fs.readFileSync(path.join(root, `${SYSTEM_FOLDER}/ci/static-adapters.json`), 'utf8')).files;
    return new Set(Array.isArray(files) ? files.map((f) => `${LAUNCHER_DIR}${f}`) : []);
  } catch {
    return new Set();
  }
}

/** Whether a file under rational-trains/ is the release's to answer for. @param {string} rel */
export const counted = (rel) => !rel.split('/').includes('node_modules') && !LAUNCHER_FILES.includes(rel);

/** @typedef {{ version: string, commit: string, files: Record<string, string> }} Manifest  files: each path from the product's root → its sha256 */
/** @typedef {{ changed: string[], added: string[], missing: string[] }} Difference  paths from the product's root, sorted */
/** @typedef {{ state: 'ok' | 'missing' | 'differs', manifest: Manifest | null } & Difference} LaidCheck  manifest: the folder's own where it is the pin's; without it no file is compared */

/** @param {Buffer | string} bytes */
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** null for what is not there, or is of another kind by now: another process may lay the folder between two reads. @template T @param {() => T} read @returns {T | null} */
function there(read) {
  try {
    return read();
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(/** @type {NodeJS.ErrnoException} */ (error).code ?? '')) return null;
    throw error;
  }
}

/** A regular file's bytes; null for none, and for a link, which is never followed. @param {string} file @returns {Buffer | null} */
export const fileAt = (file) => there(() => (fs.lstatSync(file).isFile() ? fs.readFileSync(file) : null));

/** @param {Buffer | null} bytes @returns {Manifest | null} null for what is no manifest */
export function manifestOf(bytes) {
  try {
    const read = JSON.parse(String(bytes));
    return read?.files && typeof read.files === 'object' ? read : null;
  } catch {
    return null;
  }
}

/** Every counted entry under the folder but its folders: a file's sha256, null for a link or anything else. @param {string} root @returns {Map<string, string | null>} */
export function contentsOf(root) {
  /** @type {Map<string, string | null>} */
  const found = new Map();
  // No checkout holds the copied adapters: with a .git such files are somebody's own.
  const copied = fs.existsSync(path.join(root, '.git')) ? new Set() : copiedAdapters(root);
  const walk = (/** @type {string} */ dir) => {
    for (const e of there(() => fs.readdirSync(path.join(root, dir), { withFileTypes: true })) ?? []) {
      const rel = `${dir}/${e.name}`;
      if (!counted(rel) || copied.has(rel)) continue;
      if (e.isDirectory()) walk(rel);
      else found.set(rel, e.isFile() ? there(() => sha256(fs.readFileSync(path.join(root, rel)))) : null);
    }
  };
  walk(SYSTEM_FOLDER);
  return found;
}

/** The manifest's own place is never a difference. @param {Record<string, string>} files @param {Map<string, string | null>} found @returns {Difference} */
export function difference(files, found) {
  const names = Object.keys(files).sort();
  return {
    changed: names.filter((rel) => found.has(rel) && found.get(rel) !== files[rel]),
    added: [...found.keys()].filter((rel) => rel !== LAID_MANIFEST && !Object.hasOwn(files, rel)).sort(),
    missing: names.filter((rel) => !found.has(rel)),
  };
}

/** Whether `root`'s rational-trains/ is the pin's release, file by file; a manifest that is absent, another's or of another version is `differs`. @param {string} root @param {import('./pin.mjs').Pin} pin @returns {LaidCheck} */
export function laidCheck(root, pin) {
  const none = { manifest: null, changed: [], added: [], missing: [] };
  const folder = fs.lstatSync(path.join(root, SYSTEM_FOLDER), { throwIfNoEntry: false });
  if (!folder) return { state: 'missing', ...none };
  const bytes = folder.isDirectory() ? fileAt(path.join(root, LAID_MANIFEST)) : null;
  const manifest = bytes && sha256(bytes) === pin.manifest ? manifestOf(bytes) : null;
  if (manifest?.version !== pin.release) return { state: 'differs', ...none };
  const d = difference(manifest.files, contentsOf(root));
  return { state: d.changed.length + d.added.length + d.missing.length ? 'differs' : 'ok', manifest, ...d };
}
