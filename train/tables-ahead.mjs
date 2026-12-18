// @ts-check
import fs from 'node:fs';
import path from 'node:path';

import { systemRoot } from '../lib/system-root.mjs';

/** activate.mjs's CANDIDATE, its folder in the deployment's state folder. */
const CANDIDATE = 'candidate';
const INSTALLER = 'quality/journal-install.mjs';

/** @param {string} dir */
const real = (dir) => (fs.existsSync(dir) ? fs.realpathSync(dir) : path.resolve(dir));

/**
 * #2414: a release checked before its machine step (the update's trial, the activation's candidate) reads each table the
 * journal lacks and its own installer makes as that step's work; a table there without repo, or one no installer makes, stays red.
 * @param {{ missing: readonly string[], all: Set<string>, root: string, trial: boolean, state: string, system?: string }} o
 * @returns {string | null} the note; null where the item is red as before
 */
export function tablesAhead({ missing, all, root, trial, state, system = systemRoot() }) {
  if (!trial && real(root) !== real(path.join(state, CANDIDATE))) return null;
  const made = (/** @type {string} */ table) => !all.has(table) && fs.existsSync(path.join(system, 'quality', 'schema', `${table}.json`));
  if (!fs.existsSync(path.join(system, INSTALLER)) || !missing.every(made)) return null;
  return `${missing.join(', ')} not made yet: the activation's machine step makes ${missing.length === 1 ? 'it' : 'them'} (${INSTALLER} --tables) before this deployment's first write`;
}
