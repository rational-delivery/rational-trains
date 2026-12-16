#!/usr/bin/env node
// @ts-check
// node rational-trains/train/analysers.mjs [--root DIR]   the commands that install this machine's missing analysers, and the
//   app's collectors with their configs, printed, never run (#1105, #2304)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { PlatformError, platformOf, standIn } from '../lib/platform.mjs';
import { checkoutRoot, ConfigError, isMainModule, loadSettings, parseEnvLines, PRODUCT_FILE, REPO_ROOT } from '../lib/settings.mjs';
import { SYSTEM_FOLDER } from '../lib/system-root.mjs';
import { chosenExecutor } from '../lib/test-executor/select.mjs';
import { defaultIo, localAnalysers } from './deployment.mjs';

/** The collectors a JavaScript app installs in its own tree: their packages are each adapter's FROM_APP. */
const APP_COLLECTORS = Object.freeze(['eslint', 'knip', 'depcruise', 'jscpd']);
/** ESLint finds its config by its own lookup, so its adapter names no FROM_ROOT. */
const ESLINT_CONFIGS = Object.freeze(['eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs']);
const LOCKS = Object.freeze([['pnpm-lock.yaml', 'pnpm add -D'], ['yarn.lock', 'yarn add -D'], ['package-lock.json', 'npm install --save-dev']]);

/** @param {string} file @returns {any} */
const json = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);

/** The versions the system's own lanes run these collectors at, so they are known to work together. */
const systemPins = () => /** @type {Record<string, string>} */ (json(fileURLToPath(new URL('../package.json', import.meta.url)))?.devDependencies ?? {});

/** Each config a collector needs, as the names any one of which will do, from the app's folder. @param {string} tool @param {any} adapter @param {string | null} eslintConfig @returns {string[][]} */
const configsOf = (tool, adapter, eslintConfig) =>
  tool === 'eslint' ? [eslintConfig ? [eslintConfig] : [...ESLINT_CONFIGS]] : (adapter.FROM_ROOT ?? []).map((/** @type {string | string[]} */ f) => [f].flat().map((p) => path.posix.basename(p)));

/** What the app lacks of the collectors: their packages, and their configs as `a or b (tool)`. @param {string} app @param {string} appDir @param {string | null} eslintConfig @param {Importer} importer */
async function missingOf(app, appDir, eslintConfig, importer) {
  const pkg = json(path.join(app, 'package.json'));
  const declared = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies };
  const has = (/** @type {string} */ name) => Object.hasOwn(declared, name) || fs.existsSync(path.join(app, 'node_modules', name, 'package.json'));
  const there = (/** @type {string[]} */ any) => any.some((f) => fs.existsSync(path.join(app, f)));
  /** @type {Set<string>} */
  const packages = new Set();
  /** @type {string[]} */
  const configs = [];
  /** @type {string[]} */
  const unread = [];
  for (const tool of APP_COLLECTORS) {
    const adapter = await adapterOf(tool, importer);
    if (typeof adapter === 'string') {
      unread.push(`# ${tool}'s needs could not be read here (${adapter.slice(0, 160)}): run the system's copy inside the product's checkout, ${SYSTEM_FOLDER}/train/analysers.mjs there`);
      continue;
    }
    for (const name of (adapter.FROM_APP ?? []).filter((/** @type {string} */ n) => !has(n))) packages.add(name);
    for (const any of configsOf(tool, adapter, eslintConfig).filter((a) => !there(a))) configs.push(`${any.map((f) => path.posix.join(appDir, f)).join(' or ')} (${tool})`);
  }
  return { packages: [...packages], configs, unread };
}

/** @typedef {(tool: string) => Promise<any>} Importer */

/** An adapter reads the product of this checkout as it loads, not --root's: one that cannot is its reason. @param {string} tool @param {Importer} importer @returns {Promise<any>} */
async function adapterOf(tool, importer) {
  try {
    return await importer(tool);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return error.message.split('\n')[0];
  }
}

/** #2304: the lockfile the app keeps, else its workspace's at the root, which a workspace member's install updates. @param {string} root @param {string} appDir */
function addCommand(root, appDir) {
  const cd = appDir === '.' ? '' : `cd ${appDir} && `;
  const [own, top] = [appDir, '.'].map((dir) => LOCKS.find(([lock]) => fs.existsSync(path.join(root, dir, lock))));
  if (own || !top) return `${cd}${(own ?? LOCKS[2])[1]}`;
  return top[0] === 'package-lock.json' ? `npm install --save-dev --workspace ${appDir}` : `${cd}${top[1]}`;
}

/**
 * #2304: the app's collectors whose packages or config it lacks, as one install line and the configs to write; none
 * for an app with no package.json, which no JavaScript collector reads.
 * @param {{ root: string, appDir: string, eslintConfig?: string | null, pins?: Record<string, string>, importer?: Importer }} o @returns {Promise<string[]>}
 */
export async function appCollectors({ root, appDir, eslintConfig = null, pins = systemPins(), importer = (tool) => import(`../ci/static/${tool}.mjs`) }) {
  const app = path.join(root, appDir);
  if (!fs.existsSync(path.join(app, 'package.json'))) return [];
  const { packages, configs, unread } = await missingOf(app, appDir, eslintConfig, importer);
  if (!packages.length && !configs.length && !unread.length) return [];
  const specs = packages.map((name) => (pins[name] ? `"${name}@${pins[name]}"` : name));
  return [
    `# The app's collectors, at the versions the system's own lanes run together; commit package.json, its lockfile and the configs before the survey (train-groom's break-in car):`,
    ...unread,
    ...(specs.length ? [`${addCommand(root, appDir)} ${specs.join(' ')}`] : []),
    ...(configs.length ? [`# The configs to write, each collector's: ${configs.join(', ')}`] : []),
  ];
}

/** The check's analysers item names this, so its own line stays one line. @param {ReturnType<typeof defaultIo>} io @returns {Promise<{ lines: string[], status: number }>} */
export async function analyserCommands(io) {
  let settings;
  let platform;
  let executor;
  try {
    settings = loadSettings({ env: io.env, root: io.root, repoRoot: io.root ?? REPO_ROOT });
    executor = chosenExecutor(settings).choice;
    platform = platformOf(standIn(io.env));
  } catch (error) {
    if (!(error instanceof ConfigError || error instanceof PlatformError)) throw error;
    return { lines: [`not read: ${error.message.split('\n')[0]}`], status: 1 };
  }
  const v = await localAnalysers(io, platform, executor);
  const root = io.root ?? REPO_ROOT;
  const where = appOf(settings, root);
  const app = await appCollectors({ root, ...where });
  if (!v.commands && !app.length) return { lines: [`Nothing to install: ${v.note}.`], status: 0 };
  const unread = where.unread ? [`# ${PRODUCT_FILE} is refused (${where.unread.slice(0, 160)}): the app is read from its RT_APP_DIR line alone`] : [];
  return { lines: ['# Run by a person; nothing here has run.', ...(v.commands ?? [`# This machine: ${v.note}.`]), ...unread, ...app], status: 0 };
}

/**
 * The app's folder and ESLint config; a product file the loader refuses for another line (the break-in car is editing
 * it) still names its app by its own lines.
 * @param {ReturnType<typeof loadSettings>} settings @param {string} root @returns {{ appDir: string, eslintConfig: string | null, unread?: string }}
 */
function appOf(settings, root) {
  try {
    return { appDir: settings.get('appDir') ?? '.', eslintConfig: settings.get('eslintConfig') };
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    const file = path.join(root, PRODUCT_FILE);
    const own = new Map(parseEnvLines(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '', PRODUCT_FILE).map((l) => [l.name, l.value]));
    return { appDir: own.get('RT_APP_DIR') || '.', eslintConfig: own.get('RT_ESLINT_CONFIG') || null, unread: error.message.split('\n')[0] };
  }
}

if (isMainModule(import.meta.url)) {
  const { values } = parseArgs({ options: { root: { type: 'string' } } });
  const { lines, status } = await analyserCommands(defaultIo({ root: path.resolve(values.root ?? checkoutRoot()) }));
  console.log(lines.join('\n'));
  process.exitCode = status;
}
