// @ts-check
// GitHub's own checks of a machine: the doctor's (#1506) and the machine step's (#196), each in its own words; and those of the
// App the factory acts as, where there is one (#2965).
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

import { jobEnv, tilde, where } from '../../platform.mjs';
import { ConfigError, NONE, PRODUCT_FILE } from '../../settings.mjs';
import { FACTORY_REPO, systemPrefix } from '../../system-root.mjs';
import { appFile, readApp } from './app/account.mjs';
import { lackingOf, rowsFor } from './app/rights.mjs';
import { HOST } from './web.mjs';
import { ownersOf } from './words.mjs';

/**
 * @typedef {import('../../../train/doctor/core.mjs').Io} Io
 * @typedef {import('../../../train/doctor/core.mjs').Result} Result
 * @typedef {import('../../../train/doctor/core.mjs').Check} Check
 * @typedef {import('../hosts.mjs').AccountLine} Line
 * @typedef {import('./app/check.mjs').Said} Said
 */

/** [macOS, Linux], as the core's INSTALL rows. */
const INSTALL = Object.freeze(['brew install gh', 'sudo apt install gh']);

/** The scopes each operation the doctor checks needs. None of them needs `workflow` or `read:org`, so neither is asked for (#1506). */
const SCOPES = Object.freeze({ repository: ['repo'], board: ['project'] });

/** @param {string} found @returns {Result} */
const ok = (found) => ({ level: 'ok', found });
/** @param {string} found @param {string} fix @returns {Result} */
const fail = (found, fix) => ({ level: 'fail', found, fix });
/** @param {Io} io */
const installOf = (io) => INSTALL[io.platform === 'darwin' ? 0 : 1];

/** The active github.com account's block of `gh auth status`, read by the doctor, the machine step and the deployment's (#1104); its text is never kept. @param {string} text */
export function ghLogin(text) {
  /** @type {{ host: string, ok: boolean, active: boolean, scopes: string[] | null }[]} */
  const blocks = [];
  for (const line of text.split('\n')) {
    const start = /(Failed to log in|Logged in) to (\S+) (?:account|as) /.exec(line);
    if (start) blocks.push({ host: start[2], ok: start[1] === 'Logged in', active: true, scopes: null });
    const block = blocks.at(-1);
    if (start || !block) continue;
    if (/Active account: false/.test(line)) block.active = false;
    const scopes = /Token scopes: (.*)$/.exec(line)?.[1].trim();
    if (scopes != null) block.scopes = scopes === 'none' ? [] : scopes.split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean);
  }
  const found = blocks.find((b) => b.host === 'github.com' && b.ok && b.active);
  return { signedIn: Boolean(found), scopes: found?.scopes ?? null };
}

/** @param {{ stdout: string, stderr: string }} r */
const loginOf = (r) => ghLogin(`${r.stdout}\n${r.stderr}`);

/** The scopes the enabled operations need: the repository always, a board only where one is set (the grill's G6). @param {Io} io */
function needed(io) {
  const board = io.settings()?.get('boardNumber');
  return [...SCOPES.repository, ...(board && board !== NONE ? SCOPES.board : [])];
}

/** @param {Io} io @returns {Result} */
function installed(io) {
  const at = where(io, 'gh');
  if (!at) return fail('not on the PATH', installOf(io));
  if (io.wsl && at.startsWith('/mnt/')) return fail(`Windows' own, at ${tilde(at, io.home)}`, `${installOf(io)}, the distribution's own, never Windows' gh.exe`);
  if (io.platform === 'darwin' && !where(io, 'gh', jobEnv({ home: io.home, platform: 'darwin' }).PATH)) return fail(`on the shell's PATH only, at ${tilde(at, io.home)}, not on the scheduled jobs'`, installOf(io));
  return ok(/\d+\.\d+(?:\.\d+)?/.exec(io.run('gh', ['--version']).stdout.split('\n')[0])?.[0] ?? tilde(at, io.home));
}

/** GH_TOKEN set counts as signed in, its scopes not read. @param {Io} io @returns {Result | null} */
function signedIn(io) {
  if (actsAsApp(io.env, io.settings)) return null;
  if (io.env.GH_TOKEN) return ok('GH_TOKEN set, its scopes not read');
  const r = io.run('gh', ['auth', 'status']);
  if (r.error) return fail(`gh auth status could not run (${r.error.code ?? r.error.message})`, installOf(io));
  const login = loginOf(r);
  if (!login.signedIn) return fail('not signed in to github.com', 'gh auth login');
  if (login.scopes === null) return ok('the token lists no scopes (a fine-grained token?), so none is read');
  const scopes = /** @type {string[]} */ (login.scopes);
  const want = needed(io);
  const missing = want.filter((s) => !scopes.includes(s));
  if (missing.length) return fail(`without the ${missing.join(' and ')} scope${missing.length > 1 ? 's' : ''}`, `gh auth refresh -s ${missing.join(',')}`);
  return ok(`with ${want.join(' and ')}`);
}

/** The repository the settings name, read as train/deployment.mjs reads it; its name is a setting's value, never printed. @param {Io} io @returns {Result | null} */
function repository(io) {
  if (actsAsApp(io.env, io.settings)) return null;
  const settings = io.settings();
  const [owner, name] = [settings?.get('repoOwner'), settings?.get('repoName')];
  if (!owner || !name) return { level: 'warn', found: 'the settings name no repository yet', fix: `the wizard's deployment step names it: node ${systemPrefix()}train/setup/wizard.mjs --only deployment` };
  const repo = `${owner}/${name}`;
  const r = io.run('gh', ['api', `repos/${repo}`, '--jq', '.full_name']);
  if (r.status === 0 && r.stdout.trim().toLowerCase() === repo.toLowerCase()) return ok('read');
  const fix = `gh auth status says whose sign-in it is; RT_REPO_OWNER and RT_REPO_NAME name the repository (node ${systemPrefix()}lib/config.mjs --show)`;
  return fail(r.status === 0 ? 'GitHub answered with another repository (renamed or moved?)' : 'gh api could not read it', fix);
}

const CHECK = fileURLToPath(new URL('app/check.mjs', import.meta.url));
const LINE = Object.freeze({ account: "the factory's own account", file: "the App's key file", app: 'the App, by its key and this clock', installed: 'the App is installed on the repository', permission: "the App's permissions", board: "the board, by the App's reach", owners: 'who gives a go beside the App (RT_OWNERS)', person: "what still uses a person's login" });

const warn = (/** @type {string} */ found, /** @type {string} */ fix) => ({ ...fail(found, fix), level: /** @type {const} */ ('warn') });

/** What is read, or what stands for a setting the loader refuses. @template T, [U=T] @param {() => T} read @param {(refused: ConfigError) => U} instead @returns {T | U} */
function orRefused(read, instead) {
  try {
    return read();
  } catch (error) {
    if (error instanceof ConfigError) return instead(error);
    throw error;
  }
}

/** The end of the loader's words, which say the value and where it is set; before it comes all that the setting is for. @param {ConfigError} error */
const wrongValue = ({ message }) => fail(`its value is refused: ${message.slice(message.lastIndexOf(': ') + 2).replace(/\. Correct it there\.$/, '')}`, 'correct it there');

/** Whether the factory has an App here, working or not: one whose setting is refused is still no reason to ask for a person's login. @param {Record<string, string | undefined>} env @param {() => Pick<import('../../settings.mjs').Settings, 'get'> | null} settings */
function actsAsApp(env, settings) {
  const read = orRefused(settings, () => null);
  return read !== null && orRefused(() => appFile(read, env), () => '') !== null;
}

/** A refusal's words as app/ writes them, what is wrong and then its fix. @param {string} label @param {string} why @param {string} fix where the words name none @returns {Line} */
function refusedAs(label, why, fix) {
  const at = why.lastIndexOf(': ');
  return { label, ...(at < 0 ? fail(why, fix) : fail(why.slice(0, at), why.slice(at + 2))) };
}

/** @param {{ file: string, repo: string | null, branches: import('./app/check.mjs').Branch[] }} ask @param {Record<string, string | undefined>} env @returns {Said} */
function askedOf(ask, env) {
  const r = spawnSync(process.execPath, [CHECK, JSON.stringify(ask)], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'], timeout: 120_000 });
  try {
    return JSON.parse(r.stdout);
  } catch {
    return { refused: 'the process that asks GitHub about the App gave no answer' };
  }
}

/** Each permission of the table against what the installation has. @param {Said} said @param {NonNullable<Said['at']>} at @param {boolean} board @returns {Line[]} */
function permissionLines({ asks = {}, page }, at, board) {
  const rows = rowsFor({ board, ownedBy: at.ownedBy });
  const lacks = (/** @type {typeof rows[number]} */ r, /** @type {Record<string, string>} */ given) => lackingOf({ [r.permission]: r.level }, given).length > 0;
  const lacking = rows.filter((r) => lacks(r, at.permissions));
  const lines = lacking.map((r) => {
    const waits = !lacks(r, asks);
    const found = `${r.permission}: ${r.level} ${waits ? 'waits for a person to accept it' : 'is not given'}; it ${r.why}${r.without ? `, and without it ${r.without}` : ''}`;
    const fix = `${waits ? '' : `add it at ${page}/permissions, then `}accept it at ${at.page}`;
    return { label: LINE.permission, ...(r.without ? warn : fail)(found, fix) };
  });
  return lacking.some((r) => !r.without) ? lines : [{ label: LINE.permission, ...ok(`all ${rows.filter((r) => !r.without).length} the trains need`) }, ...lines];
}

/** @param {NonNullable<Said['rules']>[number]} rules @returns {Line[]} */
function ruleLines({ name, held, unread }) {
  const label = `the rules of ${name.startsWith('train/') ? "a train's branch" : name}`;
  // No hand of a person's gets a merge commit, or a release commit with no checks yet, past these two.
  const byHand = !held.some((h) => /^(?:a linear history|required checks)$/.test(h.rule));
  const lines = [
    ...(held.length ? [warn(`the App may not pass by itself: ${held.map((h) => `${h.rule} (${h.where})`).join(', ')}`, `in the repository's settings a person adds the App to the bypass list there, or ${byHand ? 'approves and merges by hand each time' : 'takes the rule off where there is no such list'}`)] : []),
    ...(unread.length ? [warn(`not read: ${unread.join(', ')}`, "a person reads them in the repository's settings: where they ask for an approval or for signed commits, or say who may push, the App has to be let past")] : []),
  ];
  return (lines.length ? lines : [ok('none that stops the App')]).map((line) => ({ label, ...line }));
}

/** What is read of an App whose key file is good. @param {{ env: Record<string, string | undefined>, file: string, repo: string | null, board: boolean, version: string }} o @returns {Line[]} */
function appLines({ env, file, repo, board, version }) {
  const said = askedOf({ file, repo, branches: [{ name: 'main', train: false }, { name: `train/${version}.0`, train: true }] }, env);
  const again = 'run this again once GitHub answers';
  if (said.refused) return [refusedAs(LINE.app, said.refused, again)];
  const app = { label: LINE.app, ...ok('GitHub takes them') };
  if (!repo) return [app, { label: LINE.installed, ...warn('the settings name no repository yet', `the wizard's deployment step names it: node ${systemPrefix()}train/setup/wizard.mjs --only deployment`) }];
  const { at, rules = [] } = said;
  if (!at) return [app, refusedAs(LINE.installed, String(said.away), again)];
  const persons = board && at.ownedBy === 'person';
  const uses = [...(persons ? ['the board'] : []), ...(repo.toLowerCase() === FACTORY_REPO ? ["the system's public release", "a rehearsal's repositories"] : []), "a star for Rational Trains' source", 'registering the App and accepting a permission'];
  return [
    app,
    { label: LINE.installed, ...ok('read') },
    ...permissionLines(said, at, board),
    ...(persons ? [{ label: LINE.board, ...warn("a person owns it, which no App can reach: it is read and written with that person's gh login", 'gh auth login -s project on this machine, or RT_BOARD_NUMBER=none') }] : []),
    ...rules.flatMap(ruleLines),
    { label: LINE.person, ...ok(`${uses.join(', ')}; the trains ask for none`) },
  ];
}

/** @param {string | null} owners */
const ownersResult = (owners) => (ownersOf(owners)?.some(Boolean) ? ok('named') : fail('it names nobody, and an App never gives a go', `name in RT_OWNERS, in ${PRODUCT_FILE}, the GitHub logins whose go a train accepts`));

/** The key file's line, then the App's where the file is good; null where there is no App. @param {import('../hosts.mjs').AccountAsk} ask @returns {Line[] | null} */
function keyAndApp({ env, settings, repo, file: candidate }) {
  const value = (/** @type {string} */ key) => orRefused(() => settings.get(key), () => null) ?? NONE;
  const version = value('versionLine');
  const file = candidate ?? orRefused(() => appFile(settings, env), (error) => error);
  if (file instanceof ConfigError) return [{ label: LINE.file, ...wrongValue(file) }];
  if (!file) return null;
  return orRefused(
    () => {
      readApp(file);
      return [{ label: LINE.file, ...ok('mode 600, outside every checkout') }, ...appLines({ env, file, repo, board: value('boardNumber') !== NONE, version: version === NONE ? '0.0' : version })];
    },
    (error) => [refusedAs(LINE.file, error.message, "put the App's client_id, slug and pem there as JSON, mode 600")],
  );
}

/** @type {NonNullable<import('../hosts.mjs').Setup['account']>} */
export function account(ask) {
  const { env, settings, repo, owners } = ask;
  const lines = keyAndApp(ask);
  if (!lines) return { connected: false, lines: [{ label: LINE.account, ...ok(`none, so a person's login is used; a GitHub App can be connected (${systemPrefix()}docs/designs/code-host/github-app.md)`) }] };
  const named = orRefused(() => ownersResult(owners === undefined ? settings.get('owners') : owners), wrongValue);
  const said = (/** @type {string} */ text) => (repo ? text.replaceAll(repo, 'the repository') : text).replaceAll(`${env.HOME || os.homedir()}/`, '~/');
  return { connected: true, lines: [...lines, { label: LINE.owners, ...named }].map((line) => ({ ...line, found: said(line.found), ...(line.fix && { fix: said(line.fix) }) })) };
}

/** @param {Io} io @returns {Result[] | null} */
function ownAccount(io) {
  const settings = io.settings();
  if (!settings) return null;
  const [owner, name] = [settings.get('repoOwner'), settings.get('repoName')];
  return account({ env: io.env, settings, repo: owner && name ? `${owner}/${name}` : null }).lines;
}

/** The code host's checks, in the doctor's shape: its list joins the core's (#1506). @type {readonly Check[]} */
export const CHECKS = Object.freeze([
  { id: 'github.gh', label: 'gh installed', required: true, platforms: ['any'], run: installed },
  { id: 'github.login', label: 'gh signed in to github.com', required: true, platforms: ['any'], run: signedIn },
  { id: 'github.repository', label: 'the repository can be read on GitHub', required: true, platforms: ['any'], run: repository },
  { id: 'github.account', label: LINE.account, required: true, platforms: ['any'], run: ownAccount },
]);

const CREDENTIALS = `https://${HOST}`;

/** The sign-in's lines and facts. @param {ReturnType<typeof ghLogin>} login @param {import('../hosts.mjs').Say} say @param {string} again */
function loginSaid({ signedIn: yes, scopes }, say, again) {
  const [repo, project] = ['repo', 'project'].map((scope) => Boolean(scopes?.includes(scope)));
  if (!yes) {
    say(false, `gh: not signed in to github.com: gh auth login, ${again}`);
    return { signedIn: yes, repo, project };
  }
  if (scopes === null) say(null, 'gh: the token lists no scopes (a fine-grained token?), so `repo` is not confirmed');
  else say(repo, repo ? 'gh: signed in, with the `repo` scope' : `gh: signed in, without the \`repo\` scope: gh auth refresh -s repo, ${again}`);
  say(project || null, project ? 'gh: with `project` scope' : `gh: no \`project\` scope, which a board needs: gh auth refresh -s project, ${again}`);
  return { signedIn: yes, repo, project };
}

/** @type {import('../hosts.mjs').Setup['machine']} */
export function machine({ run, tool, git, say, again, env = {}, settings = () => null }) {
  const app = actsAsApp(env, settings);
  const installed = tool('gh', INSTALL);
  if (app) say(true, 'gh: the factory signs in as its own GitHub App, so your login is not asked for');
  // Whose login there is stays a fact: the owners and a board of a person's are asked with it.
  const login = installed ? loginSaid(loginOf(run('gh', ['auth', 'status'])), app ? () => {} : say, again) : { signedIn: false, repo: false, project: false };
  const gitCredential = git && run('git', ['config', '--get-urlmatch', 'credential.helper', CREDENTIALS]).status === 0;
  if (git && !(app && !gitCredential)) say(gitCredential, gitCredential ? `git: a credential helper for ${CREDENTIALS}` : `git: no credential helper for ${CREDENTIALS}, which the first copy of Rational Trains needs: gh auth setup-git, ${again}`);
  return { gh: { installed, ...login, gitCredential } };
}

/** @type {import('../hosts.mjs').Setup['signIn']} */
export function signIn(io, facts) {
  if (facts) return { signedIn: Boolean(facts.gh?.signedIn), board: Boolean(facts.gh?.project) };
  const { signedIn: yes, scopes } = loginOf(io.run('gh', ['auth', 'status']));
  return { signedIn: yes, board: Boolean(scopes?.includes('project')) };
}
