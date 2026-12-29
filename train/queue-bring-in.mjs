// @ts-check
// The release queue's merge of the target into the car. The queue runs the car's own code, and the merge puts the target's
// settings files under it (#2702).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { clearLaid, layWorktree } from '../lib/lay-worktree.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { loadSettings, ownSettings, PRODUCT_FILE, REGISTRY, useRegistry } from '../lib/settings.mjs';
import { SYSTEM_FOLDER, systemPrefix, systemRoot } from '../lib/system-root.mjs';

/** @typedef {(cmd: string, args: string[]) => string} Sh */

/**
 * In diff3 style, whatever the machine's git says, so each block carries its base side. Every level of this process's own
 * settings is read first, while the files are still the ones its code came with.
 * @param {Sh} sh @param {string} target
 */
export function mergeTarget(sh, target) {
  ownSettings().check();
  try {
    sh('git', ['-c', 'merge.conflictStyle=diff3', 'merge', '--no-edit', `origin/${target}`]);
    return { ok: true, conflicts: [] };
  } catch (/** @type {any} */ error) {
    const conflicts = sh('git', ['diff', '--name-only', '--diff-filter=U']).split('\n').filter(Boolean);
    const said = String(error?.stderr ?? error?.message ?? '').split('\n').map((l) => l.trim()).find(Boolean);
    if (!conflicts.length) throw new Error(`the merge failed without a conflict${said ? ` (${said.slice(0, 160)})` : ''}`);
    return { ok: false, conflicts };
  }
}

/**
 * From a copy, since node keeps the modules it has loaded by their paths. A product root given to this process is not the
 * copy's, which loads only outside one. @param {string} root @returns {Promise<Pick<typeof import('../lib/settings.mjs'), 'REGISTRY' | 'RETIRED'>>}
 */
async function settingsCodeOf(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-settings-'));
  const given = process.env.RT_PRODUCT_ROOT;
  try {
    fs.cpSync(path.join(root, 'lib'), path.join(dir, 'lib'), { recursive: true });
    delete process.env.RT_PRODUCT_ROOT;
    return await import(pathToFileURL(path.join(dir, 'lib/settings.mjs')).href);
  } finally {
    if (given !== undefined) process.env.RT_PRODUCT_ROOT = given;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The merged tree's own code judges its settings files, throwing on a name it does not know, and every loader made from then
 * on reads by its registry, beside the entries only this older code asks for. A pin the merge moved is laid first: git holds
 * none of its files; and where the merge took the pin out, what the lay left beside the copy goes (#2828). Nothing is read when the
 * merge moved none of it.
 * @param {{ sh: Sh, from: string, root?: string, repoRoot?: string }} o @returns {Promise<boolean>} whether it moved
 */
export async function readMergedSettings({ sh, from, root = systemRoot(), repoRoot = process.cwd() }) {
  const paths = [`${systemPrefix()}lib`, `${systemPrefix()}settings.defaults.conf`, PRODUCT_FILE, PIN_FILE];
  const moved = sh('git', ['diff', '--name-only', from, 'HEAD', '--', ...paths]).split('\n').filter(Boolean);
  if (!moved.length) return false;
  if (moved.includes(PIN_FILE)) clearLaid(repoRoot);
  const system = moved.includes(PIN_FILE) && layWorktree(repoRoot) ? path.join(repoRoot, SYSTEM_FOLDER) : root;
  const merged = await settingsCodeOf(system);
  loadSettings({ registry: merged.REGISTRY, retired: merged.RETIRED, systemFile: path.join(system, 'settings.defaults.conf'), repoRoot }).check();
  const keys = new Set(merged.REGISTRY.map((e) => e.key));
  useRegistry([...REGISTRY.filter((e) => !keys.has(e.key)), ...merged.REGISTRY]);
  return true;
}
