// @ts-check
// What a make-up is judged by in the repository's own files (#2659): the checks off, the owner's decisions and the
// autopilot mode as main's commit has them, with one line for a checkout that reads otherwise.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { autopilotState } from './autopilot.mjs';
import { settingsNamed } from './one-test-run.mjs';
import { githubApprovals } from '../lib/code-host/github/owners.mjs';
import { layWorktree } from '../lib/lay-worktree.mjs';
import { checksHere, decidedSaid, heldSaid } from '../lib/seams/check-decisions.mjs';
import { loadSettings, REPO_ROOT, SYSTEM_FILE } from '../lib/settings.mjs';
import { manifestsIn } from '../lib/stack.mjs';
import { systemPrefix } from '../lib/system-root.mjs';

/** @typedef {import('../lib/seams/check-decisions.mjs').Where} Where */
/** @typedef {import('../lib/settings.mjs').Settings} Settings */
/** @typedef {{ root?: string, load?: (at: { repoRoot: string, systemFile: string }) => Settings, host?: () => import('../lib/code-host/port.mjs').Approvals } & Pick<Where, 'has' | 'now'>} At */
/** @typedef {{ checksOff: import('../lib/seams/check-decisions.mjs').Judged[], autopilotState: import('./autopilot.mjs').AutopilotState }} Reading */

/** @param {string} root @param {string[]} args */
function git(root, ...args) {
  const r = spawnSync('git', ['-C', root, '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8', timeout: 120_000 });
  if (r.status !== 0) throw new Error(`git ${args[0]} ${args[1]} failed: ${String(r.error?.message ?? r.stderr).trim().split('\n').at(-1)}`);
}

/** A package the app installs and does not declare is found in its node_modules alone, which no commit holds. @param {string} root @param {string} tree @param {string} app */
function linkModules(root, tree, app) {
  const [from, to] = [root, tree].map((dir) => path.join(dir, app, 'node_modules'));
  if (fs.existsSync(from) && fs.existsSync(path.dirname(to)) && !fs.existsSync(to)) fs.symlinkSync(from, to);
}

/** `use` on the files of `head` alone, in a worktree of its own: a product's adapters are read only where git is. @template T @param {string} root @param {string} head @param {(tree: string) => Promise<T>} use */
async function atCommit(root, head, use) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'rt-make-up-'));
  const tree = path.join(dir, 'tree');
  try {
    git(root, 'worktree', 'add', '--quiet', '--detach', tree, head);
    layWorktree(tree);
    return await use(tree);
  } finally {
    spawnSync('git', ['-C', root, 'worktree', 'remove', '--force', tree], { stdio: 'ignore', timeout: 60_000 });
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** One answer for a link, whichever reading asks first. @param {() => import('../lib/code-host/port.mjs').Approvals} host @returns {() => import('../lib/code-host/port.mjs').Approvals} */
function askedOnce(host) {
  /** @type {Map<string, ReturnType<import('../lib/code-host/port.mjs').Approvals['approval']>>} */
  const kept = new Map();
  return () => ({
    approval: (link) => {
      const said = kept.get(link) ?? host().approval(link);
      kept.set(link, said);
      return said;
    },
  });
}

/** @param {Reading} r */
const checksSaid = ({ checksOff }) => [['no owner decision', heldSaid(checksOff)], ["by the owner's decision", decidedSaid(checksOff)]].flatMap(([how, said]) => (said ? [`${how}: ${said}`] : [])).join('; ') || 'none';
/** @param {Reading} r */
const modeSaid = ({ autopilotState: s }) => `${s.mode}, ${s.decided ? `recorded as ${s.decided}` : 'no choice of it recorded'}`;

/** What `here` reads otherwise than main; null where it reads the same. @param {Reading} main @param {Reading} here */
function otherwise(main, here) {
  const parts = [['checks off', checksSaid], ['autopilot', modeSaid]].flatMap(([what, say]) => {
    const said = /** @type {(r: Reading) => string} */ (say)(here);
    return said === /** @type {(r: Reading) => string} */ (say)(main) ? [] : [`${what}: ${said}`];
  });
  return parts.length ? `not on main yet, so not counted: this checkout reads ${parts.join('; ')} (a change to merge first, or a checkout behind main)` : null;
}

/**
 * Throws where main's settings cannot be read: nothing said of them is no clean make-up. `settings`: main's, for the parts read later.
 * @param {{ head: string, files: string[] }} main the commit judged against and its files @param {At} [at]
 * @returns {Promise<Reading & { settings: Settings, notOnMain: string | null }>}
 */
export async function readAtMain({ head, files }, { root = REPO_ROOT, load = loadSettings, host = githubApprovals, has, now } = {}) {
  const asked = askedOnce(host);
  /** @param {string} dir @param {Settings} settings @param {Where['stack']} [stack] @returns {Promise<Reading>} */
  const reading = async (dir, settings, stack) => ({ checksOff: await checksHere({ root: dir, settings, stack, host: asked, has, now }), autopilotState: autopilotState(settings) });
  const main = await atCommit(root, head, async (tree) => {
    const defaults = path.join(tree, systemPrefix(), path.basename(SYSTEM_FILE));
    const settings = load({ repoRoot: tree, systemFile: fs.existsSync(defaults) ? defaults : SYSTEM_FILE });
    try {
      for (const level of /** @type {const} */ (['project', 'system'])) settings.read(level);
    } catch (error) {
      throw new Error(`main's settings cannot be read by this checkout (${settingsNamed(/** @type {Error} */ (error).message)})`, { cause: error });
    }
    linkModules(root, tree, settings.get('appDir') ?? '.');
    return { settings, ...(await reading(tree, settings, () => manifestsIn(files, settings.get('installInputs')))) };
  });
  const here = await reading(root, load({ repoRoot: root, systemFile: SYSTEM_FILE }));
  return { ...main, notOnMain: otherwise(main, here) };
}
