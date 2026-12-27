// Not @ts-check: the app's type check takes this file in through ci/flag-context.mjs, and it has no Node types.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { PIN_FILE, readPin } from './pin.mjs';
import { isRelease } from './release.mjs';

export const SYSTEM_FOLDER = 'rational-trains';
export const COPY_FILE = 'rational-trains.copy';
/** The factory: the system's own trains, issues and known issues, cited by name in every product, never a deployment's leak (#734, #1969). */
export const FACTORY_REPO = 'omicron-soft/rational-trains';
/** The public source: the releases and their artifacts, the plugin's marketplace, the docs a person follows, the star, a new installation's system items (#1969). */
export const PUBLIC_SOURCE = 'rational-delivery/rational-trains';
/** The public source's earlier names, which GitHub redirects for now: an installation made at one still refreshes, and an update moves it (#2197). */
export const OLD_PUBLIC_SOURCES = Object.freeze(['omicron-soft/rational-trains-adlc']);
/** @deprecated #1969: FACTORY_REPO under its old name, which no code reads; a test of #1975's lane still imports it. */
export const SYSTEM_REPO = FACTORY_REPO;

const here = path.dirname(fileURLToPath(import.meta.url));
const SYSTEM = path.resolve(here, '..');

/** Whether `dir` is `root` or a folder inside it. @param {string} root @param {string} dir */
const holds = (root, dir) => {
  const rel = path.relative(root, dir);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

/** @type {string | null | undefined} git's top level at the system's root, asked once */
let top;

export const systemRoot = () => SYSTEM;

/** Real, as import.meta.url makes SYSTEM (#380); as named when it is not there. @param {string} dir */
const real = (dir) => {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
};

/** @public Where bin/install.sh lays each release, as `<v>/rational-trains/`, and bin/rt finds it, whose test holds the two equal (#2668). @param {string} [home] */
export const releasesDir = (home = os.homedir()) => path.join(home, '.local', 'share', 'rational-trains', 'versions');

const VERSIONS = path.resolve(SYSTEM, '..', '..');
/** @param {string} [home] */
const laidUnder = (home) => real(releasesDir(home)) === VERSIONS;
// By the home the folder is in too: a child runs under another HOME (RT_TICKS_HOME, #1484).
const INSTALLED = path.basename(SYSTEM) === SYSTEM_FOLDER && path.basename(VERSIONS) === 'versions' && (laidUnder(path.resolve(VERSIONS, '..', '..', '..', '..')) || laidUnder());

/** Whether this code is an installed release: it lives in no product, and acts on the one it is given (#2668). */
export const installedRelease = () => INSTALLED;

/** Whether a product is known here: an installed release's only once it is given. @param {Record<string, string | undefined>} [env] */
export const productGiven = (env = process.env) => !INSTALLED || Boolean(env.RT_PRODUCT_ROOT?.trim());

/** Why an installed release given no product does nothing. @param {string} [flag] the tool's own flag for the checkout */
export const noProduct = (flag = '--root') => `this is an installed release (${SYSTEM}), which lives in no product: name the product's checkout with ${flag} DIR, or in RT_PRODUCT_ROOT`;

// The tool's --root goes into the environment before any reader loads, so every module here and every child reads the one product.
const asked = INSTALLED ? parseArgs({ options: { root: { type: 'string' } }, strict: false }).values.root : null;
if (typeof asked === 'string' && fs.existsSync(asked)) process.env.RT_PRODUCT_ROOT = real(asked);

/**
 * RT_PRODUCT_ROOT, else git's top level, else (no .git in a cloud run) the system's parent or itself. An installed release has
 * only the product it is given: RT_PRODUCT_ROOT, or the tool's --root. @param {Record<string, string | undefined>} [env]
 */
export function productRoot(env = process.env) {
  const named = env.RT_PRODUCT_ROOT?.trim();
  if (named) return real(named);
  if (INSTALLED) throw new Error(noProduct());
  if (top === undefined) {
    try {
      // A hook's GIT_DIR would make the working directory the top level, whatever repository holds it.
      const gitEnv = { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined };
      const out = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: SYSTEM, env: gitEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim();
      // A stand-in git (a test's) may answer anything: only a folder that holds the system is a top level.
      top = path.isAbsolute(out) && holds(out, SYSTEM) ? out : null;
    } catch {
      top = null;
    }
  }
  return top ?? (path.basename(SYSTEM) === SYSTEM_FOLDER ? path.dirname(SYSTEM) : SYSTEM);
}

/** The file only the system's root holds, in a product's copy under rational-trains/. */
const ROOT_MARK = path.join('lib', 'system-root.mjs');

/** Where `root` holds the system: `rational-trains` in a product's copy, '' at the system's own root (#933). @param {string} root */
export const systemFolderOf = (root) => (!fs.existsSync(path.join(root, SYSTEM_FOLDER, ROOT_MARK)) && fs.existsSync(path.join(root, ROOT_MARK)) ? '' : SYSTEM_FOLDER);

/** The system's folder in a command for a person: this code's, or, for an installed release, the copy its product holds (#2668). @param {string} [root] the product */
export const commandRoot = (root = INSTALLED ? productRoot() : SYSTEM) => (INSTALLED ? path.join(root, systemFolderOf(root)) : SYSTEM);

/**
 * `rational-trains/` while the system is a product folder, '' at the repo root; an installed release's is where its product
 * holds its own copy, `rational-trains/` while none is given. @param {Record<string, string | undefined>} [env]
 */
export function systemPrefix(env = process.env) {
  if (INSTALLED) return productGiven(env) && !systemFolderOf(productRoot(env)) ? '' : `${SYSTEM_FOLDER}/`;
  const root = productRoot(env);
  if (!holds(root, SYSTEM)) throw new Error(`the system (${SYSTEM}) is not inside the product's root (${root}): RT_PRODUCT_ROOT names the checkout that holds it`);
  const rel = path.relative(root, SYSTEM);
  return rel ? `${rel.split(path.sep).join('/')}/` : '';
}

/**
 * `rational-trains/` where the product's root holds PIN_FILE or COPY_FILE: the system is a release there, laid or a copy, which no
 * tool of the product measures (rt#404). By presence alone, since it runs as modules load and a malformed pin must stop none.
 * @param {{ env?: Record<string, string | undefined>, root?: string, prefix?: string }} [options] @returns {string | null} null where the system is the root, or neither file is there
 */
export function copyPrefix({ env = process.env, root = productRoot(env), prefix = systemPrefix(env) } = {}) {
  return prefix && [PIN_FILE, COPY_FILE].some((f) => fs.existsSync(path.join(root, f))) ? prefix : null;
}

/** @param {string} dir @returns {string | null} */
function releaseIn(dir) {
  try {
    const text = fs.readFileSync(path.join(dir, 'VERSION'), 'utf8').trim();
    return isRelease(text) ? text : null;
  } catch {
    return null;
  }
}

/**
 * @public What `root` holds: the system's own tree, a pinned release, laid yet or not, or a recorded copy; null for none (#2747). The
 * pin wins over a record left beside it, and a malformed pin throws. @param {string} root
 * @returns {{ kind: 'own' | 'copy', release: string | null } | { kind: 'pin', release: string, pin: import('./pin.mjs').Pin } | null}
 */
export function installationOf(root) {
  if (systemFolderOf(root) === '') return { kind: 'own', release: releaseIn(root) };
  const pin = readPin(root);
  if (pin) return { kind: 'pin', release: pin.release, pin };
  return fs.existsSync(path.join(root, COPY_FILE)) ? { kind: 'copy', release: releaseIn(path.join(root, SYSTEM_FOLDER)) } : null;
}

/** Where `root`'s release comes from, owner/name: the pin's source, else the copy record's; null for neither, a throw for a malformed pin. @param {string} root @returns {string | null} */
export function sourceOf(root) {
  const pin = readPin(root);
  if (pin) return pin.source;
  const record = path.join(root, COPY_FILE);
  return fs.existsSync(record) ? (/^source (\S+)$/m.exec(fs.readFileSync(record, 'utf8'))?.[1] ?? null) : null;
}

/** Whether `rel`, a path from the product's root, is the copy or inside it. @param {string} rel @param {string | null} [prefix] */
export const inCopy = (rel, prefix = copyPrefix()) => prefix !== null && `${path.posix.normalize(String(rel).split(path.sep).join('/'))}/`.startsWith(prefix);

/**
 * The first directory upwards with a `.git` (dir or file); null outside a checkout. With no `start` an installed release's is the
 * product it is given, never one above it, since a home may be a repository too; null with none (#2668). @param {string} [start] @returns {string | null}
 */
export function checkoutRoot(start) {
  if (start === undefined && INSTALLED) return productGiven() ? productRoot() : null;
  for (let dir = path.resolve(start ?? here); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    if (path.dirname(dir) === dir) return null;
  }
}
