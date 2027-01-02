// @ts-check
// The App's key file on this machine (#2966): where the setup keeps one, and the Apps the machine has already.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { appFile, CLIENT_ID, inCheckout, readApp, rsaKey, SLUG } from '../../../lib/code-host/github/app/account.mjs';
import { errorCode } from '../../../lib/files.mjs';
import { ConfigError, loadSettings, MACHINE_DIR, primaryCheckout } from '../../../lib/settings.mjs';
import { childEnv, discover } from '../../ops/hub.mjs';
import { appAt } from './github.mjs';

/** @typedef {{ client_id: string, slug: string, pem: string }} Held the three names the file has, and no other */
/** @typedef {{ home: string, env: Record<string, string | undefined> }} Machine */
/** @typedef {{ file: string, slug: string }} Known an App this machine holds */

/** @param {string} home */
export const folderOf = (home) => path.join(home, '.config', MACHINE_DIR, 'github-apps');

/** As a setting names it, the home folder by `~`. @param {string} home @param {string} file */
export const named = (home, file) => (file.startsWith(`${home}/`) ? `~/${file.slice(home.length + 1)}` : file);

/** The folder, made where it is not there; throws why no key can be kept in it, which is known before GitHub gives one. @param {string} home */
export function readyFolder(home) {
  const folder = folderOf(home);
  try {
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    fs.accessSync(folder, fs.constants.W_OK);
  } catch (error) {
    throw new ConfigError(`${named(home, folder)} cannot be written (${errorCode(error)}), and the App's key is kept there`);
  }
  if (inCheckout(folder)) throw new ConfigError(`${named(home, folder)} is inside a git checkout, where a key may be committed, so none is kept there`);
  return folder;
}

/** @param {any} held what GitHub, or the person's own file, gave @returns {Held} */
export function heldOf(held) {
  const { client_id, slug, pem } = held ?? {};
  if (!CLIENT_ID.test(client_id ?? '') || !SLUG.test(slug ?? '') || !rsaKey(pem)) throw new ConfigError("GitHub's answer does not hold the App's client ID, its name and its key");
  return { client_id, slug, pem };
}

/** @param {Held} held */
const written = (held) => `${JSON.stringify(held, null, 2)}\n`;
/** A new file, never one that is there. @param {string} file @param {Held} held */
const write = (file, held) => (fs.writeFileSync(file, written(held), { mode: 0o600, flag: 'wx' }), file);

/** A key GitHub gives once, under the first name that is free. @param {string} folder @param {Held} held @returns {string} */
export function keepNew(folder, held) {
  for (let n = 1; ; n += 1) {
    try {
      return write(path.join(folder, `${held.slug}${n === 1 ? '' : `-${n}`}.json`), held);
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error;
    }
  }
}

/**
 * A key the person brought, for its place: `lay` puts it beside that, under a hidden name, to be read by the checks; `keep` moves it there, `drop` leaves nothing.
 * @param {string} folder @param {Held} held @returns {{ place: string, there: 'none' | 'same' | 'other', lay: () => string, keep: () => void, drop: () => void }}
 */
export function candidate(folder, held) {
  const place = path.join(folder, `${held.slug}.json`);
  const file = path.join(folder, `.${held.slug}.${crypto.randomBytes(6).toString('hex')}.json`);
  const was = fs.existsSync(place) ? textOf(place) : null;
  return { place, there: was === null ? 'none' : was === written(held) ? 'same' : 'other', lay: () => write(file, held), keep: () => fs.renameSync(file, place), drop: () => fs.rmSync(file, { force: true }) };
}

/** @param {string} file */
function textOf(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/** The key of the file the person names; a refusal never holds a byte of it. @param {string} home @param {string} given */
export function keyIn(home, given) {
  const file = given.startsWith('~/') ? path.join(home, given.slice(2)) : given;
  let pem;
  try {
    pem = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new ConfigError(`the key file ${given} cannot be read (${errorCode(error)})`);
  }
  if (!rsaKey(pem)) throw new ConfigError(`${given} holds no RSA private key: download one from the App's page, a file that ends in .pem`);
  return pem;
}

/** The checkouts of the machine's other installations, by their schedule. @param {Machine} machine @returns {string[]} */
const checkoutsOn = ({ home, env }) => discover({ home, env: /** @type {NodeJS.ProcessEnv} */ (env) }).projects.flatMap(({ checkout }) => (checkout ? [primaryCheckout(checkout) ?? checkout] : []));

/** The file a checkout's own settings name. @param {string} root @param {Machine} machine */
function namedBy(root, { env }) {
  const own = childEnv(/** @type {NodeJS.ProcessEnv} */ (env));
  try {
    return appFile(loadSettings({ env: own, root, repoRoot: root }), own);
  } catch {
    return null;
  }
}

/** The newest first: the App just made. @param {string} folder */
function keptIn(folder) {
  const files = fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => /^[^.].*\.json$/.test(name)).map((name) => path.join(folder, name)) : [];
  return files.map((file) => ({ file, at: fs.statSync(file).mtimeMs })).sort((a, b) => b.at - a.at).map(({ file }) => file);
}

/** The first that is an App of `owner`: GitHub says whose each is, so one it does not know is none. @param {Iterable<string>} files @param {string} owner @returns {Promise<Known | null>} */
async function firstOf(files, owner) {
  for (const file of files) {
    try {
      const app = readApp(file);
      const { owner: whose } = await appAt(app);
      if (whose.toLowerCase() === owner.toLowerCase()) return { file, slug: app.slug };
    } catch {
      // A file that is no App's, or an App that is gone: nothing to offer.
    }
  }
  return null;
}

/**
 * The Apps of `owner` this machine holds: `reuse`, one another checkout's settings name, and `kept`, one a setup kept and no checkout uses.
 * @param {Machine & { owner: string, but: string | null, checkouts?: (machine: Machine) => string[] }} o but: the file in use here already
 */
export async function appsOf({ owner, but, checkouts = checkoutsOn, ...machine }) {
  const used = new Set(checkouts(machine).flatMap((root) => namedBy(root, machine) ?? []));
  return {
    reuse: await firstOf([...used].filter((file) => file !== but), owner),
    kept: await firstOf(keptIn(folderOf(machine.home)).filter((file) => file !== but && !used.has(file)), owner),
  };
}
