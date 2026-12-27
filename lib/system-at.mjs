// @ts-check
// The system as a commit has it, for whoever reads it with git: git holds no file of a pinned release, so its text comes from the
// installed one (docs/designs/binary-install.md).
import os from 'node:os';
import path from 'node:path';

import { fileAt, manifestOf, sha256 } from './laid.mjs';
import { parsePin, PIN_FILE } from './pin.mjs';
import { isRelease } from './release.mjs';
import { releasesDir, SYSTEM_FOLDER, systemRoot } from './system-root.mjs';

/** @typedef {import('./pin.mjs').Pin} Pin */
/** @typedef {(rev: string, file: string) => string | null} Show  the caller's own git read; null: the commit has no such file */
/**
 * @typedef {{ kind: 'pin' | 'copy' | 'own', release: string | null, pin: Pin | null, text: (rel: string) => string | null }} SystemAt
 * text: a file of the system by its path in it, null where that release has none
 */

/** What installs a release beside the others, as a person runs it. @param {string} release */
const install = (release) => `RT_VERSION=${release} sh ${path.join(systemRoot(), 'bin', 'install.sh')} --release-only`;

/**
 * The manifest of the installed release `pin` names, its bytes held to the pin's digest; a throw, never null, where it is not here.
 * @param {Pin} pin @param {string} [home] @returns {import('./laid.mjs').Manifest}
 */
export function installedManifest({ release, manifest }, home = os.homedir()) {
  const dir = path.join(releasesDir(home), release);
  const bytes = fileAt(path.join(dir, 'manifest.json'));
  if (!bytes) throw new Error(`release ${release} is not installed on this machine: ${install(release)} installs it`);
  const read = sha256(bytes) === manifest ? manifestOf(bytes) : null;
  if (!read) throw new Error(`the installed release ${release} is not the one ${PIN_FILE} names, by its manifest.json's digest: where the pin is right, remove ${dir}, then ${install(release)} installs it anew`);
  return read;
}

/** @param {Pin} pin @param {string} home @returns {SystemAt['text']} */
function installedText(pin, home) {
  /** @type {Record<string, string> | undefined} */
  let files;
  return (rel) => {
    files ??= installedManifest(pin, home).files;
    const file = `${SYSTEM_FOLDER}/${rel}`;
    if (!Object.hasOwn(files, file)) return null;
    const dir = path.join(releasesDir(home), pin.release);
    const from = path.join(dir, file);
    const bytes = fileAt(from);
    if (!bytes || sha256(bytes) !== files[file]) throw new Error(`${from} is ${bytes ? 'not as its release has it' : 'not there'}, so the installed release is damaged: remove ${dir}, then ${install(pin.release)} installs it anew`);
    return bytes.toString('utf8');
  };
}

/**
 * The pin first, then a product's copy, then the system's own tree: a product's own VERSION is never the system's. Null: the commit
 * holds none. A malformed pin throws, and so does `text` where the pinned release is not installed.
 * @param {Show} show @param {string} rev @param {{ home?: string }} [o] @returns {SystemAt | null}
 */
export function systemAt(show, rev, { home = os.homedir() } = {}) {
  const pinned = show(rev, PIN_FILE);
  if (pinned !== null) {
    const pin = parsePin(pinned);
    return { kind: 'pin', release: pin.release, pin, text: installedText(pin, home) };
  }
  const inTree = (/** @type {'copy' | 'own'} */ kind, /** @type {string} */ prefix) => {
    const version = show(rev, `${prefix}VERSION`)?.trim();
    if (version === undefined) return null;
    return { kind, release: isRelease(version) ? version : null, pin: null, text: (/** @type {string} */ rel) => show(rev, `${prefix}${rel}`) };
  };
  return inTree('copy', `${SYSTEM_FOLDER}/`) ?? (show(rev, 'lib/system-root.mjs') === null ? null : inTree('own', ''));
}

/** The release alone, for a line that reports it: null for none, and where the pin does not read. @param {Show} show @param {string} rev @returns {string | null} */
export function releaseAt(show, rev) {
  try {
    return systemAt(show, rev)?.release ?? null;
  } catch {
    return null;
  }
}
