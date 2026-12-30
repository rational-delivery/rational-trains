// @ts-check
// Whose plugin an update or a rollback still asks a person to move (#2418, #2867), said by update.mjs. docs/designs/updating.md
import path from 'node:path';

import { compareVersions } from '../ci/copy-refresh.mjs';
import { systemFolderOf } from '../ci/system-smoke.mjs';
import { refreshPlan, scopesOutside } from '../lib/plugin-refresh.mjs';
import { catalog, CLAUDE_SETTINGS, enables, hasPointers, readClaudeSettings, userInstalls } from '../lib/plugin-settings.mjs';
import { POINTER_READERS_SINCE } from '../lib/plugin-version.mjs';
import { ownVersion } from '../lib/settings.mjs';
import { copyText } from './ops/core/components.mjs';

/** @typedef {Pick<import('./update-run.mjs').Here, 'root' | 'env' | 'stand'>} Here */

/** @param {Here} u @param {string} trialTree @param {{ scope: string, file: string }[]} at */
const scopesPlan = (u, trialTree, at) => (at.length ? refreshPlan({ root: u.root, to: u.stand.to, pinFrom: trialTree }) : null);

/** @param {any} stand @param {{ scope: string, file: string }[]} at @param {string[]} argv */
function scopesLine(stand, at, argv) {
  const command = copyText(['node', ...argv, ...(stand.down ? ['--rollback'] : [])]);
  return `the plugin, on at ${[...new Set(at.map((a) => a.scope))].join(' and ')} scope only (${at.map((a) => a.file).join(', ')}): ${CLAUDE_SETTINGS} registers it nowhere, so no session hook moves it to v${stand.to}; ${stand.down ? 'now, before main is pulled here (the older copy has no --to)' : 'once main is pulled here'}: ${command}, then a restart of the session`;
}

/** @param {string} v */
const lineOf = (v) => v.split('.').slice(0, 2).join('.');

/**
 * #2867: a teammate's plugin, at the release this checkout leaves, holds pointers, and the target lets it be: its own reader knows
 * them, or, older, it admits a plugin ahead on its minor line (#950). A checkout already on the target, its merge made and pulled before
 * this run, no longer holds the release left. @param {Here} u
 */
export function servesTeammates({ root, stand: { from, to } }) {
  const system = path.join(root, systemFolderOf(root));
  if (from === to || ownVersion(path.join(system, 'VERSION')) !== from || !hasPointers(system)) return false;
  return compareVersions(to, POINTER_READERS_SINCE) >= 0 || lineOf(to) === lineOf(from);
}

/** #2867: an account's own plugin of pointers, which no refresh moves down; one not read is not taken for it. @param {{ scope: string, file: string }} at */
const staysUp = ({ scope, file }) => {
  const installs = scope === 'user' ? userInstalls(path.dirname(file), catalog().key) : [];
  return installs.length > 0 && installs.every(hasPointers);
};

/** #2418: the plugin on at user or local scope only, which no project pin moves, with #2417's refresh to the target. @param {Here} u @param {string} trialTree @returns {string[]} */
export function outsideScopes(u, trialTree) {
  try {
    if (enables(readClaudeSettings(trialTree), catalog())) return [];
    const at = scopesOutside({ root: u.root, env: u.env }).filter((a) => !u.stand.down || !staysUp(a));
    const plan = scopesPlan(u, trialTree, at);
    if (!plan?.argv) return [];
    return [scopesLine(u.stand, at, plan.argv)];
  } catch {
    return [];
  }
}
