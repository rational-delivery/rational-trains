// @ts-check
import fs from 'node:fs';
import path from 'node:path';

import { managedFiles } from './managed-settings.mjs';
import { kernelOf } from './platform.mjs';

/** @typedef {{ source: string, repo?: string, ref?: string, path?: string, url?: string }} Source a marketplace's, as the settings and known_marketplaces.json write it */

/** @typedef {{ read?: (file: string) => string | null, list?: (dir: string) => string[], platform?: string | null }} From another reader's files, the doctor's */

/** @param {string} file */
const textAt = (file) => fs.readFileSync(file, 'utf8');

/** @param {string} account @param {string} name @param {From} [from] @returns {any} */
export function sourceIn(account, name, { read = textAt } = {}) {
  try {
    return JSON.parse(read(path.join(account, 'plugins', 'known_marketplaces.json')) ?? 'null')?.[name]?.source ?? null;
  } catch {
    return null;
  }
}

/** @type {(keyof Source)[]} */
const SOURCE_KEYS = ['source', 'repo', 'ref', 'path', 'url'];
/** @param {Source} a @param {Source} b */
export const sameSource = (a, b) => SOURCE_KEYS.every((k) => a[k] === b[k]);
/** @param {Source} s */
export const sourceText = (s) => (s.source === 'github' ? `${s.repo}${s.ref ? `@${s.ref}` : ' at no ref'}` : JSON.stringify(s).slice(0, 120));

/** @param {string} account */
export const userSettings = (account) => path.join(account, 'settings.json');

/** The source a settings file declares the marketplace on; null: none, or a file not read, which Claude Code skips. @param {string} file @param {string} name @param {From} [from] @returns {Source | null} */
export function declaredIn(file, name, { read = textAt } = {}) {
  try {
    return JSON.parse(read(file) ?? 'null')?.extraKnownMarketplaces?.[name]?.source ?? null;
  } catch {
    return null;
  }
}

/** @param {string} dir */
const namesAt = (dir) => {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
};

/** #2592: where Claude Code reads the source a registration must equal: the account's user settings, and the last managed file that names it. @param {string} account @param {string} name @param {From} [from] @returns {{ file: string, source: Source, managed: boolean }[]} */
export function declarationsOf(account, name, { read = textAt, list = namesAt, platform = kernelOf() } = {}) {
  const at = (/** @type {string} */ file, /** @type {boolean} */ managed) => {
    const source = declaredIn(file, name, { read });
    return source ? [{ file, source, managed }] : [];
  };
  return [...at(userSettings(account), false), ...managedFiles({ platform, list }).flatMap((f) => at(f, true)).slice(-1)];
}

/** #2592: Claude Code ignores a marketplace registered from another source than its declaration's. @param {string} account @param {string} name @param {From} [from] @returns {string | null} */
export function mismatchOf(account, name, from) {
  const source = sourceIn(account, name, from);
  const other = source && declarationsOf(account, name, from).find((d) => !sameSource(d.source, source));
  return other ? `${other.file} declares extraKnownMarketplaces.${name} on ${sourceText(other.source)}, and it is registered on ${sourceText(source)}, which Claude Code then ignores` : null;
}
