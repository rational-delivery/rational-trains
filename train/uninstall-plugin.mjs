// @ts-check
// The Claude Code plugin at an uninstall: what the setup wrote into the person's accounts given back, and the plugin's own removal, printed
// and never run (docs/designs/removing.md).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { quote, runner } from '../lib/command-result.mjs';
import { readJson, refuseRealHome } from '../lib/files.mjs';
import { accountsRecorded, real, undoAccount, wordsOf } from '../lib/plugin-accounts.mjs';
import { CLAUDE_SETTINGS, enables, LOCAL_SETTINGS, skillsIn } from '../lib/plugin-settings.mjs';
import { holdsPath, holdWithin, lockOf } from '../lib/plugin-refresh.mjs';
import { listed, listPlugins, servesHere } from '../lib/plugin-version.mjs';
import { linesOf, readSchedule } from '../lib/schedule.mjs';
import { gateAccounts } from './setup/claude-accounts.mjs';
import { defaultAccount } from './usage.mjs';
import { lineDeployment, TAG } from './watch/schedule-line.mjs';

/** @typedef {import('../lib/plugin-settings.mjs').Catalog} Catalog @typedef {{ value?: unknown }} Accounts RT_CLAUDE_ACCOUNTS, as the product's settings name it */

/** A hook's GIT_DIR would make every folder this product's. @type {any} */
const NO_GIT_ENV = Object.freeze({ env: { GIT_DIR: undefined, GIT_WORK_TREE: undefined } });

/** None where the setting does not read. @param {string} home @param {NodeJS.ProcessEnv} env @param {Accounts} accounts @returns {string[]} */
function namedAccounts(home, env, accounts) {
  try {
    return gateAccounts(/** @type {any} */ ({ get: () => accounts.value }), { ...env, HOME: home }).map((a) => path.resolve(a.dir));
  } catch {
    return [];
  }
}

/** The machine's Claude accounts: RT_CLAUDE_ACCOUNTS' folders, ~/.claude and the one this command runs under, each once. @param {{ home: string, env: NodeJS.ProcessEnv, accounts: Accounts }} o @returns {string[]} */
function accountDirs({ home, env, accounts }) {
  const listed = namedAccounts(home, env, accounts);
  return [...new Set([...listed, path.resolve(defaultAccount({ HOME: home }).dir), listedAccount(home, env)])];
}

/** The account `claude plugin list` reads. @param {string} home @param {NodeJS.ProcessEnv} env */
const listedAccount = (home, env) => path.resolve(env.CLAUDE_CONFIG_DIR?.trim() || path.join(env.HOME || home, '.claude'));

/** What an account installed from the marketplace, by its own record. @param {string} dir @param {Catalog} cat @returns {any[]} */
const installsIn = (dir, cat) =>
  Object.entries(readJson(path.join(dir, 'plugins', 'installed_plugins.json'), {})?.plugins ?? {}).filter(([id, list]) => id.endsWith(`@${cat.marketplace}`) && Array.isArray(list)).flatMap(([id, list]) => list.map((/** @type {any} */ e) => ({ ...e, id })));

/** The folders the accounts opened or installed the plugin in whose own settings turn it on; this product's checkouts and an account's own folder are none. @param {{ root: string, home: string, dirs: string[], cat: Catalog }} o @returns {string[]} */
function projectsOn({ root, home, dirs, cat }) {
  const own = real(defaultAccount({ HOME: home }).dir);
  // ~/.claude's own is beside it, in the home folder; run with CLAUDE_CONFIG_DIR on it, inside.
  const opened = dirs.flatMap((dir) => [dir, ...(real(dir) === own ? [home] : [])]).flatMap((at) => Object.keys(readJson(path.join(at, '.claude.json'), {})?.projects ?? {}));
  const installed = dirs.flatMap((dir) => installsIn(dir, cat).flatMap((e) => (typeof e.projectPath === 'string' ? [e.projectPath] : [])));
  const accounts = new Set(dirs.map(real));
  const repository = (/** @type {string} */ dir) => runner('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'], NO_GIT_ENV).stdout.trim() || real(dir);
  const here = repository(root);
  const ours = (/** @type {string} */ dir) => repository(dir) === here;
  const on = (/** @type {string} */ dir) => [CLAUDE_SETTINGS, LOCAL_SETTINGS].some((f) => enables(readJson(path.join(dir, f)), cat));
  return [...new Set([...opened, ...installed].map(real))].filter((dir) => !accounts.has(real(path.join(dir, '.claude'))) && on(dir) && !ours(dir)).sort();
}

/** Who still uses the plugin of the accounts here: each deployment `schedule` has, then each other project that turns it on. @param {{ root: string, home: string, dirs: string[], cat: Catalog, schedule: string }} o @returns {string[]} */
function pluginUsers({ schedule, ...o }) {
  const names = linesOf(schedule).filter((l) => l.includes(TAG)).map(lineDeployment);
  return [...new Set(names.map((name) => (name ? `the deployment ${name}` : 'the first deployment')))].concat(projectsOn(o));
}

/**
 * #2870: what the setup wrote into the accounts for the plugin, by its record alone, given back once nothing here uses it; what is
 * the person's stays, said. @param {{ root: string, home: string, env: NodeJS.ProcessEnv, dry: boolean, schedule: string, say: (line: string) => void, accounts: Accounts, cat: Catalog | string, system: string, waitMs?: number }} o cat: a string says why the plugin has no name here; waitMs: for a refresh of the account that runs @returns {boolean} failed
 */
export function giveBackAccounts({ root, home, env, dry, schedule, say, accounts, cat, system, waitMs = 60_000 }) {
  if (typeof cat === 'string') return false;
  let recorded;
  try {
    recorded = Object.keys(accountsRecorded(home));
  } catch (error) {
    say(`FAILED: what the setup wrote into the Claude accounts for the plugin is not read (${wordsOf(error)}), so it stays: fix it, then run the uninstall again`);
    return true;
  }
  const dirs = [...new Set([...accountDirs({ home, env, accounts }).map(real), ...recorded])];
  const users = pluginUsers({ root, home, dirs, cat, schedule });
  if (users.length) {
    if (recorded.length) say(`kept: the plugin's entries the setup wrote into ${recorded.map((dir) => path.join(dir, 'settings.json')).join(', ')}, still used by ${users.join(', ')}`);
    return false;
  }
  return dirs.map((folder) => giveBack({ home, folder, skills: skillsIn(system), cat, dry, say, waitMs: recorded.includes(folder) ? waitMs : null })).includes(true);
}

/** With no refresh of the account running, which would put back the settings it saved (#957's lock, gone again after). @template T @param {{ home: string, folder: string, waitMs: number }} o @param {() => T} change @returns {T} */
function betweenRefreshes({ home, folder, waitMs }, change) {
  const file = refuseRealHome(lockOf(home, folder));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = holdWithin(file, waitMs);
  if (fd == null) throw new Error(`an update of the plugin runs in ${folder}, it holds ${file}`);
  try {
    return change();
  } finally {
    if (holdsPath(fd, file)) fs.rmSync(file, { force: true });
    fs.closeSync(fd);
    if (!fs.readdirSync(path.dirname(file)).length) fs.rmdirSync(path.dirname(file));
  }
}

/** @param {{ home: string, folder: string, skills: string[], cat: Catalog, dry: boolean, say: (line: string) => void, waitMs: number | null }} o waitMs: null where the setup wrote nothing there @returns {boolean} failed */
function giveBack({ home, folder, skills, cat, dry, say, waitMs }) {
  try {
    const undo = () => undoAccount({ home, folder, skills, cat, dryRun: dry, writer: 'train/uninstall.mjs' });
    const { file, lines, edited, unrecorded } = dry || waitMs == null ? undo() : betweenRefreshes({ home, folder, waitMs }, undo);
    if (lines.length) say(`${dry ? 'would take' : 'took'} the plugin's entries the setup wrote out of ${file}, every other key kept:`);
    lines.forEach((line) => say(`  ${line}`));
    if (edited.length) say(`kept in ${file}, changed since the setup wrote it: ${edited.join(', ')}`);
    if (unrecorded.length) say(`kept in ${file}, which the setup did not write: ${unrecorded.join(', ')}`);
    return false;
  } catch (error) {
    if (waitMs == null) return say(`kept: the plugin's entries in ${folder}, if any, which the setup did not write (${wordsOf(error)})`), false;
    say(`FAILED: the plugin's entries the setup wrote stay (${wordsOf(error)}): fix it, then run the uninstall again`);
    return true;
  }
}

/** An account's own installation, which serves every project. @param {any} e @param {Catalog} cat */
const forUser = (e, cat) => e.id === cat.key && (e.scope ?? 'user') === 'user';
/** @param {any} e @param {Catalog} cat @param {string} root */
const forProduct = (e, cat, root) => e.id === cat.key && (e.scope === 'project' || e.scope === 'local') && servesHere(e, root);

/**
 * One account's installations of the plugin that go with this product, each by its own scope's command: the user's only once nothing else
 * here uses it. @param {{ from: any[], root: string, cat: Catalog, as: string, dir: string, users: string[] }} o as: what names the account to `claude`
 * @returns {{ lines: string[], others: any[] }} others: the installations that keep the marketplace
 */
function uninstallLines({ from, root, cat, as, dir, users }) {
  const scopes = [...new Set(from.filter((e) => forProduct(e, cat, root)).map((e) => String(e.scope)))];
  const user = from.some((e) => forUser(e, cat));
  return {
    lines: [
      ...scopes.map((scope) => `  cd ${quote(root)} && ${as}claude plugin uninstall ${cat.key} --scope ${scope}`),
      ...(user && !users.length ? [`  ${as}claude plugin uninstall ${cat.key} --scope user`] : []),
      ...(user && users.length ? [`  Kept: the plugin installed at user scope in ${dir}, still used by ${users.join(', ')}.`] : []),
    ],
    others: from.filter((e) => !forProduct(e, cat, root) && !(forUser(e, cat) && !users.length)),
  };
}

/** @param {any[]} others */
const namesOf = (others) => others.map((e) => `${e.id}, ${e.scope}${e.projectPath ? ` in ${e.projectPath}` : ''}`).join('; ');

/**
 * #778: the plugin's own removal, printed and never run: at each scope the account `claude plugin list` reads has it, then the
 * marketplace only where no other installation of this account takes a plugin from it.
 * @param {{ root: string, cat: Catalog, env?: Record<string, string | undefined>, home?: string, list?: import('../lib/plugin-version.mjs').List, users?: string[] }} o users: who else here uses the plugin
 */
export function pluginLines({ root, cat, env = process.env, home = env.HOME || os.homedir(), list = listPlugins, users = [] }) {
  const entries = listed(list(root, env));
  const read = Array.isArray(entries);
  const from = read ? entries.filter((e) => typeof e?.id === 'string' && e.id.endsWith(`@${cat.marketplace}`)) : [];
  const dir = listedAccount(home, env);
  const as = env.CLAUDE_CONFIG_DIR?.trim() ? `CLAUDE_CONFIG_DIR=${quote(dir)} ` : '';
  const { lines: commands, others } = uninstallLines({ from, root, cat, as, dir, users });
  const none = read ? `  ${dir} has no installation of it for this product.` : `  The scope it is installed at in ${dir} could not be read: \`claude plugin list\` shows it, and \`claude plugin uninstall ${cat.key} --scope <that scope>\` from ${root} removes it.`;
  const lines = [
    `Then the plugin in the Claude account ${dir}, which this command never removes (from your own terminal):`,
    ...(commands.length ? commands : [none]),
    ...(commands.some((l) => l.includes(' plugin uninstall ')) ? ['  Its saved data goes only with its last installed scope (Claude keeps some by its own rules); add --keep-data to keep it.'] : []),
  ];
  if (!read) lines.push(`Optional, shared: the marketplace ${cat.marketplace}; whether another installation needs it could not be read (${entries}): run \`claude plugin list\` first.`);
  else if (others.length) return [...lines, `Kept: the marketplace ${cat.marketplace}, which ${others.length} other installation${others.length === 1 ? '' : 's'} still use${others.length === 1 ? 's' : ''} (${namesOf(others)}).`];
  else lines.push(`Optional, shared: the marketplace ${cat.marketplace}, which no other installation uses:`);
  return [
    ...lines,
    `  ${as}claude plugin marketplace remove ${cat.marketplace}`,
    '  Without --scope it leaves every scope: every plugin installed from it is uninstalled, and their saved data can go with them.',
  ];
}

/**
 * #1189: every other account of this machine, which `claude plugin list` above never reads: the plugin at the scope it is installed at
 * there, then the marketplace and cache that trusting the product's folder adds, where no other installation there takes a plugin from it.
 * @param {{ root: string, home: string, env: NodeJS.ProcessEnv, accounts: Accounts, cat: Catalog, users: string[] }} o @returns {string[]}
 */
function accountMarketplaces({ root, home, env, accounts, cat, users }) {
  const own = path.resolve(defaultAccount({ HOME: home }).dir);
  return accountDirs({ home, env, accounts }).filter((dir) => dir !== listedAccount(home, env)).flatMap((dir) => {
    const as = dir === own ? 'env -u CLAUDE_CONFIG_DIR ' : `CLAUDE_CONFIG_DIR=${quote(dir)} `;
    const { lines: commands, others } = uninstallLines({ from: installsIn(dir, cat), root, cat, as, dir, users });
    const plugin = commands.length ? [`The plugin in the Claude account ${dir} too:`, ...commands] : [];
    if (!readJson(path.join(dir, 'plugins', 'known_marketplaces.json'), {})?.[cat.marketplace]) return plugin;
    if (others.length) return [...plugin, `Kept: the marketplace ${cat.marketplace} in ${dir}, which ${others.length} other installation(s) there still use (${namesOf(others)}).`];
    const cache = path.join(dir, 'plugins', 'cache', cat.marketplace);
    return [
      ...plugin,
      `Optional: the marketplace ${cat.marketplace} in ${dir} too (Claude Code adds it where the product's folder is trusted), which no other installation there uses:`,
      `  ${as}claude plugin marketplace remove ${cat.marketplace}${fs.existsSync(cache) ? ` && rm -rf ${quote(cache)}` : ''}`,
    ];
  });
}

/** Who uses the plugin once the machine side is done; a schedule not read may name a deployment, so it counts as one. @param {{ root: string, home: string, env: NodeJS.ProcessEnv, run: typeof runner, accounts: Accounts, cat: Catalog }} o */
function usersNow({ root, home, env, run, accounts, cat }) {
  const dirs = accountDirs({ home, env, accounts });
  try {
    return pluginUsers({ root, home, dirs, cat, schedule: readSchedule({ home, crontab: env.DISPATCH_CRONTAB || 'crontab' }, run) });
  } catch {
    return ["what this machine's schedule names, which is not read", ...projectsOn({ root, home, dirs, cat })];
  }
}

/** The plugin's removal in each account of this machine, once the machine side is done. @param {{ root: string, home: string, env: NodeJS.ProcessEnv, run: typeof runner, accounts: Accounts, cat: Catalog, list: import('../lib/plugin-version.mjs').List }} o @returns {string[]} */
export function removalLines({ root, home, env, run, accounts, cat, list }) {
  const users = usersNow({ root, home, env, run, accounts, cat });
  return [...pluginLines({ root, cat, env, home, list, users }), ...accountMarketplaces({ root, home, env, accounts, cat, users })];
}
