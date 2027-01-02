// @ts-check
// The primary checkout of a folder, and whether it follows main: a leaf, so the session hook's installer reads it without the hook (#2961).
import path from 'node:path';

import { loadSettings } from './settings.mjs';

const GIT_MS = 10_000;

/** The repository's primary checkout, from it or any of its linked worktrees; null outside a repository, or a bare one. @param {string} dir @param {import('./session-hook.mjs').Run} run @returns {string | null} */
export function primaryOf(dir, run) {
  const r = run('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { timeout: GIT_MS });
  const common = r.status === 0 ? r.stdout.trim() : '';
  return common && path.basename(common) === '.git' ? path.dirname(common) : null;
}

/** As every tool reads the repository's: its env file, then its deployment's file in ~/.config/rt-train/, as the wizard reads them. Throws ConfigError. @param {string} primary @param {NodeJS.ProcessEnv} env */
export const repoSettings = (primary, env) => loadSettings({ env, root: primary, repoRoot: primary });

/** @param {string} primary @param {NodeJS.ProcessEnv} env */
export const followsMain = (primary, env) => repoSettings(primary, env).get('primaryFollowsMain') === 'yes';
