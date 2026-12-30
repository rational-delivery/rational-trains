// The fixture product: a product's facts for the system's tests, which never read the checkout's own.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { boundaryPaths } from '../../../move/paths.mjs';
import { SYSTEM_TEST_DIRS } from '../../../lib/product.mjs';
import { ENV_FILE, loadSettings, PRODUCT_FILE } from '../../../lib/settings.mjs';
import { limitedArgv, limitedSync } from '../../../lib/supervise.mjs';
import { productRoot, SYSTEM_FOLDER, systemPrefix, systemRoot } from '../../../lib/system-root.mjs';
import { LAUNCHER_FILES, SYSTEM_DIR } from '../../copy-integrity.mjs';
import { alias, quiet } from '../../reach-trace.mjs';

export const PRODUCT = fileURLToPath(new URL('product', import.meta.url));

/** @param {string} rel */
export const readProduct = (rel) => fs.readFileSync(path.join(PRODUCT, rel), 'utf8');

/** The fixture's committed file alone: no environment, no rational-trains.env, no ~/.config. @param {Record<string, string>} [env] */
export const productSettings = (env = {}) => loadSettings({ env, root: null, localDir: null, repoRoot: PRODUCT });

/** The fixture's release text check (RT_RELEASE_TEXT_CHECK), as train-release.mjs hands one to trainRelease. */
export async function productTextCheck() {
  const { loadReleaseTextCheck } = await import('../../../train/train-release.mjs');
  return loadReleaseTextCheck({ fact: (key) => productSettings().get(key) ?? null, root: PRODUCT });
}

/**
 * A skip reason where the checkout lacks one of `files`, else false: for a test whose subject is the checkout's own
 * file (its rule files, its tree, the first product's way back until its issue 1581), which the system's own repository does not hold.
 * @param {...string} files
 */
export function notHeld(...files) {
  const missing = files.filter((f) => !fs.existsSync(path.join(productRoot(), f)));
  return missing.length ? `the checkout holds no ${missing.join(', ')}` : false;
}

/**
 * A skip reason where the system is the repository's root, else false: for a test of a product beside the system, whose
 * notes folder and VERSION the root makes the system's own (rt#2189).
 */
export const oneSide = () => (systemPrefix() === '' ? "the system is the repository's root: its notes and VERSION are the product's, so there is no second side" : false);

/**
 * The loader and `files` of the system under `<dir>/rational-trains/`, a product whose file names nothing, where this
 * repository's names its trains (#1415). @param {string} dir @param {string[]} files @returns {string} the copy's folder
 */
export function unnamedCopy(dir, files) {
  for (const rel of ['lib/release.mjs', 'lib/settings.mjs', 'lib/env-names.mjs', 'lib/pin.mjs', 'lib/system-root.mjs', 'settings.defaults.conf', ...files]) {
    const to = path.join(dir, SYSTEM_FOLDER, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(systemRoot(), rel), to);
  }
  return path.join(dir, SYSTEM_FOLDER);
}

/** At the repository's root the system shares its folder with the repository's own entries, which no product's copy holds. */
const REPOSITORY_OWN = new Set(['.git', ENV_FILE, PRODUCT_FILE, ...boundaryPaths().flatMap((p) => (p.path.startsWith(`${SYSTEM_FOLDER}/`) ? [] : [p.path.split('/')[0]]))]);

/** One run's inputs the cloud wrapper lays in the tree, not the system: a copy that read one could lose it mid-copy (#2425). */
const LAUNCHER = new Set(LAUNCHER_FILES.map((f) => f.slice(`${SYSTEM_DIR}/`.length)));

/**
 * The system copied to `to` as a product's `rational-trains/` holds it: never node_modules, LAUNCHER_FILES, nor the
 * repository's own entries when the system is the root (rt#2189); `tests: false` leaves out SYSTEM_TEST_DIRS.
 * @param {string} to @param {{ tests?: boolean, skip?: (rel: string) => boolean }} [options] `skip` takes a path relative to the system
 */
export function copySystem(to, { tests = true, skip = () => false } = {}) {
  const from = systemRoot();
  const atRoot = systemPrefix() === '';
  // The test reach trace (#1511) reads the copy as the system: what runs there counts, the copying itself does not.
  alias(to);
  quiet(() =>
    fs.cpSync(from, to, {
      recursive: true,
      filter: (src) => {
        const rel = path.relative(from, src).split(path.sep).join('/');
        if (rel.split('/').includes('node_modules')) return false;
        if (atRoot && REPOSITORY_OWN.has(rel)) return false;
        if (!tests && SYSTEM_TEST_DIRS.includes(rel)) return false;
        return !skip(rel) && !LAUNCHER.has(rel);
      },
    }),
  );
  return to;
}

const quoted = (/** @type {string} */ word) => `'${word.replaceAll("'", "'\\''")}'`;

/**
 * The tools a test file and the code it calls start, each under a limit however it is started (#2854): a stand-in in `bin`
 * runs the real one under lib/supervise.mjs. The caller puts `PATH` in the environment, and reads `reached` at its end,
 * for a limit its code took for another failure.
 * @param {string} bin @param {{ limitMs?: number, graceMs?: number, real?: Record<string, string> }} [options] `real` stands for a tool of the PATH
 */
export function limitTools(bin, { limitMs = 300_000, graceMs, real = {} } = {}) {
  const log = path.join(bin, 'reached.jsonl');
  const folders = (process.env.PATH ?? '').split(path.delimiter);
  const tools = Object.fromEntries(['git', 'tar', 'gzip'].map((tool) => [tool, real[tool] ?? folders.map((d) => path.join(d, tool)).find((f) => fs.existsSync(f)) ?? tool]));
  fs.mkdirSync(bin, { recursive: true });
  for (const [tool, file] of Object.entries(tools)) fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\nexec ${[...limitedArgv({ limitMs, graceMs, report: log }), file].map(quoted).join(' ')} "$@"\n`, { mode: 0o755 });
  return {
    PATH: [bin, ...folders].join(path.delimiter),
    tools,
    /** @returns {string[]} */
    reached: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line).failure.message) : []),
  };
}

/** A node program of a test under its limit, above limitTools' own so the tool that hangs is the one named. @param {string[]} args @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} [options] @param {number} [limitMs] */
export function runNode(args, options = {}, limitMs = 900_000) {
  const r = limitedSync(process.execPath, args, { encoding: 'utf8', ...options }, { limitMs });
  if (r.error) throw r.error;
  return r;
}

/** `run` with `PATH` in this process's environment. @template T @param {string} PATH @param {() => T | Promise<T>} run @returns {Promise<T>} */
export async function withPath(PATH, run) {
  const was = process.env.PATH;
  process.env.PATH = PATH;
  try {
    return await run();
  } finally {
    process.env.PATH = was;
  }
}
