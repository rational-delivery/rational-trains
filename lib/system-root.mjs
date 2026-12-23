// Not @ts-check: the app's type check takes this file in through ci/flag-context.mjs, and it has no Node types.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

/** RT_PRODUCT_ROOT, else git's top level, else (no .git in a cloud run) the system's parent or itself. @param {Record<string, string | undefined>} [env] */
export function productRoot(env = process.env) {
  const named = env.RT_PRODUCT_ROOT?.trim();
  if (named) return real(named);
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

/** `rational-trains/` while the system is a product folder, '' at the repo root. @param {Record<string, string | undefined>} [env] */
export function systemPrefix(env = process.env) {
  const root = productRoot(env);
  if (!holds(root, SYSTEM)) throw new Error(`the system (${SYSTEM}) is not inside the product's root (${root}): RT_PRODUCT_ROOT names the checkout that holds it`);
  const rel = path.relative(root, SYSTEM);
  return rel ? `${rel.split(path.sep).join('/')}/` : '';
}

/**
 * `rational-trains/` where COPY_FILE at the product's root records the system as a copy, which no tool of the product measures: rt#404
 * @param {{ env?: Record<string, string | undefined>, root?: string, prefix?: string }} [options] @returns {string | null} null where the system is the root, or no record
 */
export function copyPrefix({ env = process.env, root = productRoot(env), prefix = systemPrefix(env) } = {}) {
  return prefix && fs.existsSync(path.join(root, COPY_FILE)) ? prefix : null;
}

/** Whether `rel`, a path from the product's root, is the copy or inside it. @param {string} rel @param {string | null} [prefix] */
export const inCopy = (rel, prefix = copyPrefix()) => prefix !== null && `${path.posix.normalize(String(rel).split(path.sep).join('/'))}/`.startsWith(prefix);

/** The first directory upwards with a `.git` (dir or file); null outside a checkout. @param {string} [start] @returns {string | null} */
export function checkoutRoot(start = here) {
  for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    if (path.dirname(dir) === dir) return null;
  }
}
