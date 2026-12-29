// @ts-check
// What an update or a rollback of a pinned product lays: the target release installed on this machine, named by the product's own
// pin and laid from there; its rational-trains/ is never committed (docs/designs/updating.md).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Refused } from '../ci/copy-refresh.mjs';
import { fileAt, sha256 } from '../lib/laid.mjs';
import { installed, lay } from '../lib/lay.mjs';
import { PIN_FILE, pinText, readPin } from '../lib/pin.mjs';
import { PUBLIC_SOURCE, releasesDir } from '../lib/system-root.mjs';

/** @typedef {import('../lib/pin.mjs').Pin} Pin */

/** @public The pin of a release installed under `home`: the update's, the move's to a pin (#2829) and a new product's (#2830). @param {string} release @param {string} source owner/name @param {string} [home] @returns {Pin} */
export function pinFor(release, source, home = os.homedir()) {
  const file = path.join(releasesDir(home), release, 'manifest.json');
  const bytes = fileAt(file);
  if (!bytes) throw new Error(`release ${release} is not installed on this machine (${file} is not there), so no pin is made of it`);
  return { release, manifest: sha256(bytes), source };
}

/** The release fetched where it is not installed; refused where the installer does not read the pin's source. @param {Pick<Pin, 'release' | 'source'>} target @param {{ home: string, env: NodeJS.ProcessEnv, log: (line: string) => void }} o */
function install(target, o) {
  try {
    installed(target, { ...o, fetch: true });
  } catch (error) {
    throw target.source === PUBLIC_SOURCE ? error : new Refused(/** @type {Error} */ (error).message);
  }
}

/**
 * `version` in `root` in place of the release its pin names, the pin's source kept: refresh()'s part for a pinned product.
 * @param {{ root: string, version: string, env?: NodeJS.ProcessEnv, log: (line: string) => void }} o env: over this process's own @returns {{ version: string, before: string }}
 */
export function layPin({ root, version, env = {}, log }) {
  const was = readPin(root);
  if (!was) throw new Error(`${root} has no ${PIN_FILE}`);
  const o = { home: env.HOME || os.homedir(), env: { ...process.env, ...env }, log };
  install({ release: version, source: was.source }, o);
  const pin = pinFor(version, was.source, o.home);
  fs.writeFileSync(path.join(root, PIN_FILE), pinText(pin));
  log(`${PIN_FILE}: ${was.release} → ${version} (${pin.source}, manifest sha256:${pin.manifest})`);
  lay(root, undefined, o);
  return { version, before: was.release };
}
