#!/usr/bin/env node
// @ts-check
// node ci/pack-release.mjs --root <dir> --list <file>: the files git leaves out of a checkout's test bundle, NUL-separated, for
// ci/lib.sh's pack_source: a pinned product's release, laid and checked first; none for a committed copy or the system's own tree.
// 0 the list is written; 1 the pinned release cannot be packed; 2 usage.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { LAID_MANIFEST, laidCheck } from '../lib/laid.mjs';
import { lay } from '../lib/lay.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { installationOf } from '../lib/system-root.mjs';

/** @param {string} root @returns {string[]} paths from `root` */
function releaseFiles(root) {
  const here = installationOf(root);
  if (here?.kind !== 'pin') return [];
  try {
    lay(root, here.pin, { log: console.error });
    // Read again: what goes up is what is there now, not what the lay found.
    const { state, manifest } = laidCheck(root, here.pin);
    if (state !== 'ok' || !manifest) throw new Error('its folder changed while it was packed: run this again');
    return [LAID_MANIFEST, ...Object.keys(manifest.files)];
  } catch (error) {
    throw new Error(`release ${here.release}, which ${PIN_FILE} names, is not packed: ${/** @type {Error} */ (error).message}`, { cause: error });
  }
}

const { root, list } = parseArgs({ options: { root: { type: 'string' }, list: { type: 'string' } }, strict: false }).values;
if (typeof root !== 'string' || typeof list !== 'string') {
  console.error('usage: node ci/pack-release.mjs --root <dir> --list <file>');
  process.exit(2);
}
try {
  fs.writeFileSync(list, releaseFiles(path.resolve(root)).join('\0'));
} catch (error) {
  console.error(`!! ${/** @type {Error} */ (error).message}`);
  process.exitCode = 1;
}
