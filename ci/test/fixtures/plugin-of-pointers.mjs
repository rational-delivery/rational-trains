// @ts-check
import fs from 'node:fs';
import path from 'node:path';

import { MARKETPLACE_FILE } from '../../../lib/plugin-settings.mjs';
import { MANIFEST } from '../../../lib/plugin-version.mjs';
import { systemRoot } from '../../../lib/system-root.mjs';

/** A plugin installed at `at`, at `version`: this tree's own entry and pointers (#2866), its other files left out. @param {string} at @param {string} version */
export function pluginOfPointers(at, version) {
  for (const rel of [MARKETPLACE_FILE, MANIFEST, 'plugin/skills']) fs.cpSync(path.join(systemRoot(), rel), path.join(at, rel), { recursive: true });
  const manifest = path.join(at, MANIFEST);
  fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf8')), version }));
  return at;
}
