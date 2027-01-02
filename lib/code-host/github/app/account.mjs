// @ts-check
// The factory's own account on GitHub is an App (#2959): the host's optional part, from RT_GITHUB_APP_FILE alone. This file is all
// a caller loads: the App's key file, and the tokens kept from it. What signs and asks is token.mjs's process.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { errorCode } from '../../../files.mjs';
import { checkoutRoot, ConfigError, ENV_FILE, loadSettings, MACHINE_NAMES, NONE, OLD_MACHINE_NAMES, primaryCheckout, readIfThere } from '../../../settings.mjs';

/** @typedef {{ clientId: string, slug: string, key: crypto.KeyObject }} App */
/** `ownedBy` is what the repository's owner is, and so its board's. @typedef {{ token: string, expiresAt: number, ownedBy: 'person' | 'organization' }} Minted */
/** @typedef {import('../../hosts.mjs').Ask} Ask */
/** @typedef {Record<string, string | undefined>} Env */

const VARIABLE = 'RT_GITHUB_APP_FILE';
export const CLIENT_ID = /^[A-Za-z0-9._-]{1,100}$/;
export const SLUG = /^[A-Za-z0-9][A-Za-z0-9-]{0,98}$/;
const NAMED = /^\s*(?:export\s+)?RT_GITHUB_APP_FILE\s*=\s*(?!none\s*(?:#|$))[^\s#]/m;

/** @param {string} dir */
const envFilesIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith('.env')).map((name) => path.join(dir, name)) : []);

/** Whether a local file names the App, whatever line of it the loader refuses. @param {Env} env */
function namedInText(env) {
  const root = checkoutRoot();
  const own = [root, primaryCheckout(root)].flatMap((dir) => (dir ? [path.join(dir, ENV_FILE)] : []));
  const given = env.RT_LOCAL_SETTINGS_DIR?.trim();
  const dirs = given ? [given] : [MACHINE_NAMES, OLD_MACHINE_NAMES].map((names) => path.join(env.HOME || os.homedir(), '.config', names.dir));
  return [...own, ...dirs.flatMap(envFilesIn)].some((file) => NAMED.test(readIfThere(file) ?? ''));
}

/**
 * The file the setting names, null where it is unset or `none`. Settings that do not read name no App unless their text does (#2960): a
 * deployment with none goes on as it did, and one with an App never falls back to the person's login.
 * @param {{ get: (key: string) => string | null }} settings @param {Record<string, string | undefined>} env
 */
export function appFile(settings, env) {
  let value;
  try {
    value = settings.get('githubAppFile');
  } catch (error) {
    const { variable } = /** @type {ConfigError} */ (error);
    if (variable === VARIABLE || (variable !== 'RT_PRODUCT_ROOT' && env[VARIABLE]?.trim() !== NONE && namedInText(env))) throw error;
    return null;
  }
  if (value === NONE) return null;
  return value?.startsWith('~/') ? path.join(env.HOME || os.homedir(), value.slice(2)) : value;
}

/** As git knows one: a `.git` folder with its HEAD, or the file a worktree has in its place. @param {string} dir */
const isCheckout = (dir) => fs.existsSync(path.join(dir, '.git', 'HEAD')) || fs.statSync(path.join(dir, '.git'), { throwIfNoEntry: false })?.isFile() === true;

/** Whether a folder is of a git checkout. @param {string} folder */
export function inCheckout(folder) {
  let dir = fs.realpathSync(folder);
  while (!isCheckout(dir)) {
    if (dir === path.dirname(dir)) return false;
    dir = path.dirname(dir);
  }
  return true;
}

/** What a JSON text holds, null where it is none: the parser's own message would quote the text. @param {string} text */
function jsonIn(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** @param {unknown} pem @returns {crypto.KeyObject | null} */
export function rsaKey(pem) {
  try {
    const key = crypto.createPrivateKey(String(pem));
    return key.asymmetricKeyType === 'rsa' ? key : null;
  } catch {
    return null;
  }
}

/** The App as its file names it, by the names of GitHub's own answer. A refusal names the file and never a byte of it. @param {string} file @returns {App} */
export function readApp(file) {
  const refused = (/** @type {string} */ why) => new ConfigError(`the GitHub App's file ${file} (${VARIABLE}) ${why}`, VARIABLE);
  let stat;
  let text = '';
  try {
    stat = fs.statSync(file);
    if (stat.isFile()) text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw refused(`cannot be read (${errorCode(error)}): put the App's client_id, slug and pem there, mode 600`);
  }
  if (!stat.isFile()) throw refused('is not a file');
  if ((stat.mode & 0o077) !== 0) throw refused(`is readable by others (mode ${(stat.mode & 0o777).toString(8)}): it is used only at mode 600, so chmod 600 it`);
  if (inCheckout(path.dirname(fs.realpathSync(file)))) throw refused('is inside a git checkout: move it out of every checkout, and name its new place');
  const held = jsonIn(text);
  if (!CLIENT_ID.test(held?.client_id ?? '') || !SLUG.test(held?.slug ?? '')) throw refused("does not hold JSON with the App's client_id, slug and pem");
  const key = rsaKey(held.pem);
  if (!key) throw refused("holds no RSA private key in its pem: take a new one on the App's page");
  return { clientId: String(held.client_id), slug: String(held.slug), key };
}

const ASKS = fileURLToPath(new URL('token.mjs', import.meta.url));
const MARGIN_MS = 5 * 60_000;
/** The longest one request to GitHub may take; a token's process may wait for the lock, then make two. */
export const TIMEOUT_MS = 15_000;
/** Its length and its characters are GitHub's to change: one printable line is all a header and git need. @param {unknown} v */
export const isToken = (v) => typeof v === 'string' && /^[!-~]{1,4096}$/.test(v);

/**
 * No token, and so nothing sent with one. `stderr` and `code` are where a `gh` error says it, so the runner that reads a rate
 * limit or a lost answer there reads this one too. @param {string} why @param {string} [code]
 */
export const noToken = (why, code) => Object.assign(new Error(why), { stderr: why, noToken: true, ...(code && { code }) });

/** The machine's folder of kept tokens. @param {Env} env */
export const tokensIn = (env) => path.join(env.XDG_CACHE_HOME?.trim() || path.join(env.HOME?.trim() || os.homedir(), '.cache'), 'rt-github-app-tokens');

/** One file per App, repository and set of rights. @param {App} app @param {Ask} ask @param {Env} env */
export function placeOf({ clientId }, { repo, rights }, env) {
  const key = JSON.stringify([clientId, repo.toLowerCase(), Object.entries(rights).sort()]);
  return path.join(tokensIn(env), `${crypto.createHash('sha256').update(key).digest('hex').slice(0, 32)}.json`);
}

/** @param {string} file @returns {Minted | null} */
function kept(file) {
  try {
    if (fs.statSync(file).mode & 0o077) return null;
    const held = JSON.parse(fs.readFileSync(file, 'utf8'));
    const expiresAt = Date.parse(held.expires_at);
    return isToken(held.token) && expiresAt ? { token: held.token, expiresAt, ownedBy: held.owned_by } : null;
  } catch {
    return null;
  }
}

/** With more than five minutes left, null where none is. @param {string} file */
export function usable(file) {
  const held = kept(file);
  return held && held.expiresAt - MARGIN_MS > Date.now() ? held : null;
}

/** The cache's token, else one that token.mjs asks for, run as a process since a caller cannot wait for a promise. @param {App} app @param {Ask} ask @param {{ file: string, env: Env }} o @returns {Minted} */
function tokenFor(app, ask, { file, env }) {
  const held = usable(placeOf(app, ask, env));
  if (held) return held;
  let said;
  try {
    said = JSON.parse(execFileSync(process.execPath, [ASKS], { input: JSON.stringify({ file, ask }), encoding: 'utf8', env, stdio: ['pipe', 'pipe', 'inherit'], timeout: 5 * TIMEOUT_MS }));
  } catch (error) {
    // Its own message and its `stdout` may hold the token.
    throw noToken(`the process that asks GitHub for the App's token gave none (${errorCode(error)})`, /** @type {NodeJS.ErrnoException} */ (error).code);
  }
  if (said.refused) throw noToken(said.refused, said.code);
  return said;
}

/** GitHub answered 401 to this token: no process is given it again. One kept since is another's, and stays. @param {App} app @param {Ask} ask @param {string} token @param {Env} env */
function refuse(app, ask, token, env) {
  const file = placeOf(app, ask, env);
  if (kept(file)?.token === token) fs.rmSync(file, { force: true });
}

/** @param {Parameters<NonNullable<import('../../hosts.mjs').Adapter['own']>>[0]} [o] @returns {(Omit<import('../../hosts.mjs').Own, 'token'> & { token: (ask: Ask) => Minted & { narrowed: boolean } }) | null} */
export function ownAccount({ env = process.env, settings = loadSettings({ env }) } = {}) {
  const file = appFile(settings, env);
  if (!file) return null;
  const app = readApp(file);
  return Object.freeze({
    login: `${app.slug}[bot]`,
    token: (ask) => ({ ...tokenFor(app, ask, { file, env }), narrowed: true }),
    refused: (ask, token) => refuse(app, ask, token, env),
  });
}
