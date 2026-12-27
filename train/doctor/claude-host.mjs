// @ts-check
// Claude Code as the doctor's conductor host: its announcement permissions (#2377), and whether it loads the plugin (#2549).
import path from 'node:path';

import { CLAUDE_ANNOUNCE } from '../../lib/conductor-worktree.mjs';
import { claudeCli } from '../../lib/config.mjs';
import { interfaceOf } from '../../lib/plugin-interface.mjs';
import { PIN_FILE } from '../../lib/pin.mjs';
import { copyVersion, discover, pluginVersion } from '../../lib/plugin-version.mjs';
import { compareReleases } from '../../lib/release.mjs';
import { COPY_FILE, productRoot, SYSTEM_FOLDER, systemPrefix } from '../../lib/system-root.mjs';
import { shellWord } from '../ops/core/components.mjs';
import { catalog, pinnedSource, readClaudeSettings, registered, teammateSteps } from '../setup/plugin-settings.mjs';

/**
 * @typedef {Pick<import('./core.mjs').Io, 'env' | 'home' | 'platform' | 'run' | 'list' | 'exists'> & { root: string, where: (name: string) => string, tilde: (file: string) => string }} Asked
 * @typedef {{ state: 'loads' | 'refused' | 'unread', found: string, fix?: string }} Interface
 */

const TIMEOUT_MS = 60_000;

/** The wizard's own words for the checkout the doctor read, where it is not the one the wizard finds. @param {string} root @param {Asked['tilde']} tilde */
function rootWords(root, tilde) {
  if (path.resolve(root) === productRoot()) return '';
  const shown = tilde(root);
  // A masked Windows user's name makes a path no command can open.
  if (shown.includes('<user>')) return ' --root <the folder you gave the doctor>';
  // The tilde outside the quotes, or it names no home.
  return ` --root ${shown.startsWith('~/') ? `~/${shellWord(shown.slice(2))}` : shellWord(shown)}`;
}

/** @param {string} root @param {import('../setup/plugin-settings.mjs').Catalog} cat @param {Asked['tilde']} tilde */
function installCure(root, cat, tilde) {
  let source = null;
  try {
    const settings = readClaudeSettings(root);
    source = registered(settings, cat) ? pinnedSource(settings, cat) : null;
  } catch {
    // The wizard's step names the file that does not parse.
  }
  return source ? `${teammateSteps(cat, source).map((argv) => argv.join(' ')).join(' && ')} from this checkout` : `node ${systemPrefix()}train/setup/wizard.mjs --only plugin${rootWords(root, tilde)}`;
}

/** @param {string} root @param {{ root: string, scope: string }} at @param {import('../setup/plugin-settings.mjs').Catalog} cat @param {{ copied: boolean, pinned: boolean, account: string }} o  copied: a pin too; account: the refresh's words for the profile asked */
function updateCure(root, at, { key, marketplace }, { copied, pinned, account }) {
  if (!copied) return `claude plugin marketplace update ${marketplace} && claude plugin update ${key} --scope ${at.scope}`;
  const [copy, plugin] = [copyVersion(root)?.version, pluginVersion(at.root).version];
  // --to: where the product pins no plugin, the refresh has nothing else to follow (#2417).
  // A pinned release may not be laid yet, and the refresh is one of its files.
  if (copy && plugin && compareReleases(plugin, copy) < 0) return `${pinned ? 'rt lay && ' : ''}node ${SYSTEM_FOLDER}/lib/plugin-refresh.mjs --refresh --to ${copy}${account}`;
  return pinned ? 'rt upgrade' : `node ${SYSTEM_FOLDER}/train/update.mjs`;
}

/** The installed plugin under this machine's own CLI, never the one package.json pins. @param {Asked} o @returns {Interface} */
function pluginInterface({ root, env, home, platform, run, list, exists, where, tilde }) {
  const cat = catalog();
  const { key } = cat;
  const homeless = (/** @type {string} */ text) => (path.dirname(home) === home ? text : text.replaceAll(home, '~'));
  /** @param {string} why @param {string} fix @returns {Interface} */
  const unread = (why, fix) => ({ state: 'unread', found: `not read: ${homeless(why)}`, fix });
  const cli = claudeCli({ env, home, platform, onPath: () => where('claude'), list, isFile: exists });
  if (!cli) return unread('no Claude Code here to ask', 'install Claude Code (the row "claude installed" says how), then run the doctor again');
  const claude = (/** @type {string[]} */ args) => {
    const { error, ...r } = run(cli.path, args, { cwd: root, timeoutMs: TIMEOUT_MS });
    // Node's message holds the CLI's full path.
    return error ? { ...r, error: error.code ?? 'it could not start' } : r;
  };
  const at = discover({ root, env, key, list: () => {
    const r = claude(['plugin', 'list', '--json']);
    // Before the listing's cause is cut short, perhaps inside the path.
    return { ...r, stderr: homeless(r.stderr) };
  } });
  if (at.state === 'absent') return unread(`${key} is not installed and enabled here`, `${installCure(root, cat, tilde)}, then run the doctor again`);
  if (at.state === 'failed') return unread(at.cause, 'run claude plugin list from this checkout to see why, then the doctor again');
  const seen = interfaceOf(claude, at.root);
  if (seen.state === 'loads') return { state: 'loads', found: `${key} (${at.scope})` };
  if (seen.state === 'unread') return unread(`claude plugin validate gave no verdict (${seen.words})`, 'update Claude Code (claude update), then run the doctor again');
  const place = seen.file ? ` at ${seen.file}${seen.line ? `:${seen.line}` : ''}` : '';
  // The refresh visits only the accounts the settings name, never the shell's own profile.
  const account = env.CLAUDE_CONFIG_DIR?.trim() ? ' --config-dir "$CLAUDE_CONFIG_DIR"' : '';
  const pinned = exists(path.join(root, PIN_FILE));
  const update = updateCure(root, at, cat, { copied: pinned || exists(path.join(root, COPY_FILE)), pinned, account });
  return { state: 'refused', found: homeless(`Claude Code refuses ${key}${place}, so no session draws its status line, band or pane: ${seen.words}`), fix: `${update}, then start a new session; if the newest release is refused too, report this line to the factory` };
}

export const CLAUDE_HOST = Object.freeze({ announce: CLAUDE_ANNOUNCE.announce, pluginInterface });
