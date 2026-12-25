// The runner image's installed node_modules in a run's workspace (#746, rt#823 C13), and a car's in another checkout (#1913).
//   node ci/link-modules.mjs <installed root> <workspace>
// pnpm's workspace links are relative: a node_modules goes in as its own links, only the .pnpm store stays the image's.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { JS, lockfilesHeld, selection } from '../lib/seams/product-adapter.mjs';

/** The managers whose install makes node_modules. */
const MAKES_MODULES = ['npm', 'pnpm', 'yarn'];
// The lane's own folder holds a driver's turn logs, the developer's diff (#1825): it never goes into another tree.
const LANE = '.lane';

/** A folder, or a link to one, that can be read. @param {string} p */
function isFolder(p) {
  try {
    return fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;
  } catch {
    return false;
  }
}

/** Every node_modules under `root`, a linked one too, none inside another. @param {string} root @returns {string[]} */
function modulesDirs(root, rel = '.') {
  return fs.readdirSync(path.join(root, rel), { withFileTypes: true }).flatMap((e) => {
    const next = path.join(rel, e.name);
    if (e.name === 'node_modules') return e.isDirectory() || (e.isSymbolicLink() && isFolder(path.join(root, next))) ? [next] : [];
    return e.isDirectory() && e.name !== '.git' ? modulesDirs(root, next) : [];
  });
}

/** Each node_modules `from` has in a folder of the checkout `to`, which `to` lacks: the walk reads `to`, never `from`'s untracked folders (#1913 S1). @param {string} from @param {string} to @returns {string[]} */
function checkoutDirs(from, to, rel = '.') {
  const here = path.join(rel, 'node_modules');
  const own = isFolder(path.join(from, here)) && !fs.existsSync(path.join(to, here)) ? [here] : [];
  const below = fs.readdirSync(path.join(to, rel), { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== '.git' && e.name !== 'node_modules');
  return [...own, ...below.flatMap((e) => checkoutDirs(from, to, path.join(rel, e.name)))];
}

/** Where `src` really is in `real`, the root's real path, when outside every node_modules (a workspace package); else null. @param {string} real @param {string} src */
function workspacePath(real, src) {
  let rel;
  try {
    rel = path.relative(real, fs.realpathSync(src));
  } catch {
    return null;
  }
  return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) || rel.split(path.sep).includes('node_modules') ? null : rel;
}

/**
 * One entry of a node_modules linked into `to`, a scope folder and `.bin` entry by entry: a workspace package's link
 * points at the same path in `to`, or is left out where `to` has none, so `to` resolves its own workspace code (#1913).
 * @param {string} from @param {string} real @param {string} to @param {string} rel
 */
function linkEntry(from, real, to, rel) {
  const [src, dst] = [path.join(from, rel), path.join(to, rel)];
  const folder = path.basename(rel);
  if ((folder.startsWith('@') || folder === '.bin') && fs.lstatSync(src).isDirectory()) {
    fs.mkdirSync(dst);
    for (const name of fs.readdirSync(src)) linkEntry(from, real, to, path.join(rel, name));
    return;
  }
  const own = workspacePath(real, src);
  if (own == null) fs.symlinkSync(src, dst);
  else if (fs.existsSync(path.join(to, own))) fs.symlinkSync(path.join(to, own), dst);
}

/**
 * Why the product's declared adapter makes no node_modules tree (#1936): the manager of its installing lockfile at the
 * root makes none, or it holds none and is not JS. Null for JS, and for none or no adapter, whose image installs as JS's
 * does: what `from` holds is linked as before (review S2, C1).
 * @param {string} root the product's root, where a declaration is read @param {string | null} [value] RT_PRODUCT_ADAPTER;
 * null: unset, left out: the facts' @returns {string | null}
 */
function noModules(root, value = undefined) {
  const { adapter, value: named } = selection(root, value);
  if (!adapter || adapter.id === JS.id) return null;
  const lock = lockfilesHeld(adapter, (file) => fs.existsSync(path.join(root, file))).find((l) => l.installs);
  return !lock || !MAKES_MODULES.includes(lock.manager) ? `the product adapter ${adapter.id} (${named}) is not JS, whose install makes node_modules` : null;
}

/**
 * @param {string} from the installed root @param {string} to the workspace
 * @param {{ checkout?: boolean, adapter?: string | null, root?: string }} [o] `checkout`: `to` is another checkout of
 * `from`'s repository, so npm's node_modules go in entry by entry too, and only into a folder `to` has; `adapter` and
 * `root` (`from` unless given): as noModules
 * @returns {string[]} the node_modules placed: none where noModules says why
 */
export function linkModules(from, to, { checkout = false, adapter = undefined, root = from } = {}) {
  if (noModules(root, adapter) != null) return [];
  const pnpm = fs.existsSync(path.join(from, 'node_modules/.pnpm'));
  const real = fs.realpathSync(from);
  const dirs = checkout ? checkoutDirs(from, to) : modulesDirs(from);
  for (const rel of dirs) {
    const [src, dst] = [path.join(from, rel), path.join(to, rel)];
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (!pnpm && !checkout) {
      fs.symlinkSync(src, dst);
      continue;
    }
    fs.mkdirSync(dst);
    for (const name of fs.readdirSync(src).filter((n) => n !== LANE)) {
      if (!pnpm) linkEntry(from, real, to, path.join(rel, name));
      else if (name === '.pnpm') fs.symlinkSync(path.join(src, name), path.join(dst, name));
      else fs.cpSync(path.join(src, name), path.join(dst, name), { recursive: true, verbatimSymlinks: true });
    }
  }
  return dirs;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [from, to] = process.argv.slice(2);
  if (!from || !to) {
    console.error('usage: node ci/link-modules.mjs <installed root> <workspace>');
    process.exitCode = 64;
  } else {
    // The product's root is where it is started (local-run.sh: the unpacked source): the image's root holds its install's inputs alone.
    const why = noModules(process.cwd());
    if (why) console.error(`link-modules: ${why}: nothing linked`);
    else linkModules(path.resolve(from), path.resolve(to), { root: process.cwd() });
  }
}
