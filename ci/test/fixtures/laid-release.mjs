// @ts-check
// A release installed under a home, as bin/install.sh lays one, and the files a product that pins it commits.
import fs from 'node:fs';
import path from 'node:path';

import { sha256 } from '../../../lib/laid.mjs';
import { IGNORE_LINE, PIN_FILE, pinText } from '../../../lib/pin.mjs';
import { PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER } from '../../../lib/system-root.mjs';

/** @typedef {import('../../../lib/pin.mjs').Pin} Pin */
/** @typedef {Record<string, string>} Files  each path from its root → its text; one ending in .sh is laid executable */

/** @param {string} root @param {Files} files */
export function putAll(root, files) {
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { mode: rel.endsWith('.sh') ? 0o755 : 0o644 });
  }
}

/** @param {string} home @param {string} version @param {Files} [files] from rational-trains/, beside its VERSION and a file no other release has @returns {Pin} */
export function installRelease(home, version, files = {}) {
  const own = { VERSION: `${version}\n`, [`lib/only-${version}.mjs`]: 'export {};\n', ...files };
  const all = Object.fromEntries(Object.entries(own).map(([rel, text]) => [`${SYSTEM_FOLDER}/${rel}`, text]));
  const manifest = `${JSON.stringify({ version, commit: 'c0ffee1', files: Object.fromEntries(Object.entries(all).map(([rel, text]) => [rel, sha256(text)])) })}\n`;
  putAll(path.join(releasesDir(home), version), { ...all, 'manifest.json': manifest });
  return { release: version, manifest: sha256(manifest), source: PUBLIC_SOURCE };
}

/** A pin whose lay fails at once: not installed, and from a source the installer never asks. @param {string} version @returns {Pin} */
export const unlayable = (version) => ({ release: version, manifest: '0'.repeat(64), source: 'example-owner/elsewhere' });

/** @param {Pin} pin @returns {Files} */
export const pinned = (pin) => ({ [PIN_FILE]: pinText(pin), '.gitignore': `${IGNORE_LINE}\nnode_modules/\n` });

/** The release a tree holds, or null. @param {string} root */
export function releaseIn(root) {
  const file = path.join(root, SYSTEM_FOLDER, 'VERSION');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null;
}
