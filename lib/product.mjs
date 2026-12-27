#!/usr/bin/env node
// @ts-check
// node rational-trains/lib/product.mjs NAME | --show | --facts | --fact NAME | --app-env-secret | --system-lanes | --tests | --nightly
// prints what the product hands the system (environment, then rational-trains.product.conf); exit 64 usage, 1 config.
// Never a default for appDir, qaDir, flagRegistry: a default would write the product's path into the system.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ConfigError, isMainModule, loadSettings, NONE, parseEnvLines, PRODUCT_FILE, REGISTRY, REPO_ROOT, ROOT_MARK, testGlobList } from './settings.mjs';
import { PUBLIC_SOURCE, systemPrefix, systemRoot } from './system-root.mjs';

export { NONE, PRODUCT_FILE, REPO_ROOT };

/** @typedef {'appDir' | 'qaDir' | 'flagRegistry'} ProductKey */

const NAMES = /** @type {ProductKey[]} */ (['appDir', 'qaDir', 'flagRegistry']);

/** @type {Readonly<Record<ProductKey, { variable: string, what: string }>>} */
export const PRODUCT_KEYS = Object.freeze(
  /** @type {Record<ProductKey, { variable: string, what: string }>} */ (
    Object.fromEntries(
      NAMES.map((key) => {
        const e = /** @type {import('./settings.mjs').Entry} */ (REGISTRY.find((r) => r.key === key));
        return [key, Object.freeze({ variable: e.variable, what: e.what })];
      }),
    )
  ),
);

/**
 * @param {{ env?: Record<string, string | undefined>, root?: string }} [options]
 * @returns {Record<ProductKey, string> & { sourceOf: (key: ProductKey) => string }}
 */
export function loadProduct({ env = process.env, root = REPO_ROOT } = {}) {
  const settings = loadSettings({ env, repoRoot: root, root: null, localDir: null });
  /** @param {ProductKey} key */
  const resolve = (key) => {
    const found = settings.resolve(key);
    if (found) return found;
    const { variable, what } = PRODUCT_KEYS[key];
    const [file] = settings.filesOf('project');
    const where = settings.read('project').length ? `${file} has no ${variable}` : `there is no ${file}`;
    throw new ConfigError(`${what} (${variable}) is not given: it is not in the environment, and ${where}. The product names it there; nothing is assumed in its place.`);
  };
  const out = /** @type {Record<ProductKey, string> & { sourceOf: (key: ProductKey) => string }} */ ({ sourceOf: (key) => resolve(key).text });
  for (const key of NAMES) {
    Object.defineProperty(out, key, { enumerable: true, get: () => resolve(key).value });
  }
  return out;
}

/**
 * Read from git at the base commit, never a working tree, so a PR cannot rewrite what its own review is told.
 * Only RT_REVIEW_FACTS's line is checked: the Gemini job's image may be older than a key added since.
 * @param {{ repo: string, ref: string, env?: Record<string, string | undefined> }} options
 * @returns {{ file: string, text: string, from: string } | null}  null: the product names no facts at `ref`
 */
export function reviewFactsAt({ repo, ref, env = process.env }) {
  /** @param {string[]} args */
  const git = (...args) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const commit = git('rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`);
  if (commit.status !== 0) throw new ConfigError(`${JSON.stringify(String(ref).slice(0, 80))} is not a commit in ${repo}: the reviewers' facts are read at the review's base commit`);
  const sha = commit.stdout.trim();
  const at = `${PRODUCT_FILE} at ${sha.slice(0, 7)}`;
  /** @param {string} file */
  const has = (file) => git('cat-file', '-e', `${sha}:${file}`).status === 0;
  const entry = /** @type {import('./settings.mjs').Entry} */ (REGISTRY.find((e) => e.key === 'reviewFacts'));
  /** @type {{ value: string, text: string } | null} */
  let found = null;
  const fromEnv = env[entry.variable]?.trim();
  if (fromEnv) found = { value: fromEnv, text: `${entry.variable} in the environment` };
  else if (has(PRODUCT_FILE)) {
    const shown = git('show', `${sha}:${PRODUCT_FILE}`);
    if (shown.status !== 0) throw new ConfigError(`${at} cannot be read: ${shown.stderr.trim().slice(0, 200)}`);
    const line = parseEnvLines(shown.stdout, at)
      .filter((l) => l.name === entry.variable && l.value !== '')
      .at(-1);
    if (line) found = { value: line.value, text: `${entry.variable} in ${at}, line ${line.line}` };
  }
  if (!found) return null;
  const valid = typeof entry.valid === 'function' ? entry.valid(found.value) : entry.valid.test(found.value);
  if (!valid) throw new ConfigError(`${entry.what} (${entry.variable}) ${entry.invalid ?? 'is not valid'}: ${JSON.stringify(found.value.slice(0, 80))}, from ${found.text}. Correct it there.`);
  const from = `${found.value} at ${sha.slice(0, 7)}`;
  if (!has(found.value)) throw new ConfigError(`${entry.what} is ${found.value} (${found.text}), and ${sha.slice(0, 7)} has no such file: the review stops rather than run without the facts the product names. Add the file, or take the line out.`);
  const facts = git('show', `${sha}:${found.value}`);
  if (facts.status !== 0) throw new ConfigError(`${from} cannot be read: ${facts.stderr.trim().slice(0, 200)}`);
  return { file: found.value, text: facts.stdout, from };
}

// The product's facts: an unset one keeps its reader's old path until the move is done. This is their one
// accessor, so RT_PRODUCT_FACTS=off (every fact null but the identity, the calibration at its old place) reaches every reader.
export const FACT_KEYS = Object.freeze(REGISTRY.filter((e) => e.productFact).map((e) => e.key));

// #796: every train, close-out and known issue is found by the label, so no switch moves it.
export const IDENTITY_KEYS = Object.freeze(['productLabel']);

/** Read under RT_PRODUCT_FACTS=off. @type {Readonly<Record<'hotFiles' | 'staticBaselines', string>>} */
export const OLD_PLACES = Object.freeze({ hotFiles: `${systemPrefix()}train/hot-files.json`, staticBaselines: `${systemPrefix()}ci/static/baseline` });

/** @param {{ env?: Record<string, string | undefined>, settings?: import('./settings.mjs').Settings }} [options] */
export function loadFacts({ env = process.env, settings = loadSettings({ env }) } = {}) {
  const on = settings.get('productFacts') !== 'off';
  /** @param {string} key */
  const known = (key) => {
    const entry = settings.entry(key);
    if (!entry.productFact) throw new ConfigError(`${entry.variable} is not one of the product's facts (${FACT_KEYS.join(', ')})`);
    return entry;
  };
  /** @param {string} key */
  const calibrationKey = (key) => {
    if (!Object.hasOwn(OLD_PLACES, key)) throw new ConfigError(`${String(key).slice(0, 80)} is not the calibration's (${Object.keys(OLD_PLACES).join(', ')})`);
  };
  return {
    on,
    // Not a fact, so the switch leaves it; a getter, so a refused name stops only what needs it.
    get deployment() {
      return settings.get('deployment') ?? null;
    },
    switchSource: () => settings.sourceOf('productFacts')?.text ?? 'RT_PRODUCT_FACTS unset (on)',
    /** Null means: take the old path. @param {string} key */
    get: (key) => {
      known(key);
      return on || IDENTITY_KEYS.includes(key) ? settings.get(key) : null;
    },
    /** @param {'hotFiles' | 'staticBaselines'} key */
    calibrationPlace: (key) => {
      calibrationKey(key);
      const value = on ? settings.get(key) : OLD_PLACES[key];
      return value === NONE ? null : value;
    },
    /** Unset is not none: it is the old path. @param {'hotFiles' | 'staticBaselines'} key */
    calibrationNone: (key) => {
      calibrationKey(key);
      return on && settings.get(key) === NONE;
    },
  };
}

/** @type {ReturnType<typeof loadFacts> | null} */
let facts = null;
export const productFacts = () => (facts ??= loadFacts());
/** Null is the old path. @param {string} key */
export const productFact = (key) => productFacts().get(key);

/** Null for `none`; `old` when unset. @param {string} key @param {string} old @param {(key: string) => string | null} [fact] @returns {string | null} */
export function placeOf(key, old, fact = productFact) {
  const value = fact(key);
  if (value == null) return old;
  return value === NONE ? null : value;
}

/** [] for `none`; `old` when unset. @param {string} key @param {readonly string[]} old @param {(key: string) => string | null} [fact] @returns {string[]} */
export function placesOf(key, old, fact = productFact) {
  const value = fact(key);
  if (value == null) return [...old];
  return value === NONE ? [] : value.split(' ');
}

/** @typedef {{ folders: readonly string[], extensions: readonly string[] | null }} StaticScope  extensions null: no restriction */

/** Whether `folder` is `dir` or under it, both from the repository's root. @param {string} dir @param {string} folder */
export const holds = (dir, folder) => dir === '.' || `${folder}/`.startsWith(`${dir}/`);

/** Each entry from the repository's root; a `:/` one that meets the app's folder or another entry throws: its files would be read twice. @param {readonly string[]} entries @param {string} appDir */
function fromRoot(entries, appDir) {
  const folders = entries.map((entry) => (entry.startsWith(ROOT_MARK) ? entry.slice(ROOT_MARK.length) : inApp(entry, appDir)));
  entries.forEach((entry, i) => {
    if (!entry.startsWith(ROOT_MARK)) return;
    const met = holds(folders[i], appDir) ? appDir : folders.find((other, j) => j !== i && (holds(folders[i], other) || holds(other, folders[i])));
    if (met) throw new ConfigError(`RT_STATIC_SOURCE's ${entry} and ${met} hold the same files: name folders that do not hold each other, nor the app`);
  });
  return folders;
}

/**
 * The folders, from the repository's root, and the extensions a static tool reads: RT_STATIC_SOURCE, RT_STATIC_EXTENSIONS; each unset, `old`'s.
 * @param {StaticScope} old @param {(key: string) => string | null} [fact] @param {string} [appDir] @returns {{ folders: string[], extensions: string[] | null }}
 */
export function staticScope(old, fact = productFact, appDir = product().appDir) {
  const [folders, extensions] = [fact('staticSource'), fact('staticExtensions')];
  return { folders: fromRoot(folders == null ? old.folders : folders.split(' '), appDir), extensions: extensions == null ? old.extensions && [...old.extensions] : extensions.split(',') };
}

// The old path: what RT_PRODUCTION_URL and RT_PREVIEW_PROJECT mean unset, or under RT_PRODUCT_FACTS=off.
export const OLD_PRODUCTION = Object.freeze({ url: 'https://app.ratio.software/', proof: 'bundle', project: 'ratio-app' });
export const NO_PRODUCTION = 'no production';
export const NO_PREVIEW = 'no preview';
// Must match views/v_cars.sql and v_trains.sql. The first deployment's app is never marked, so its rows stay as they were.
export const PRODUCTION_MARK = ' (production)';

/** @typedef {{ url: string, proof: 'bundle' | 'page' }} Production */

/** Null for `none`. @param {(key: string) => string | null} [fact] @returns {Production | null} */
export function production(fact = productFact) {
  const value = fact('productionUrl');
  if (value == null) return { url: OLD_PRODUCTION.url, proof: /** @type {'bundle'} */ (OLD_PRODUCTION.proof) };
  if (value === NONE) return null;
  const at = value.lastIndexOf(' ');
  return { url: value.slice(0, at), proof: /** @type {'bundle' | 'page'} */ (value.slice(at + 1)) };
}

/** The product's Pages project, or null for `none`. @param {(key: string) => string | null} [fact] */
export const previewProject = (fact = productFact) => placeOf('previewProject', OLD_PRODUCTION.project, fact);

/** @param {string} project @param {{ fact?: (key: string) => string | null, deployment?: string | null }} [options] */
export function liveDetail(project, { fact = productFact, deployment = productFacts().deployment } = {}) {
  if (project !== previewProject(fact)) return project;
  return deployment == null && project === OLD_PRODUCTION.project ? project : `${project}${PRODUCTION_MARK}`;
}

/** Null: no Pages project, so readers take any live. @param {{ fact?: (key: string) => string | null, deployment?: string | null }} [options] */
export function productLiveDetail(options = {}) {
  const project = previewProject(options.fact);
  return project == null ? null : liveDetail(project, options);
}

/** @type {string | null | undefined} */
let mineProject;
/**
 * Marked or not, as the views read it: a row written before the mark is the product's own all the same.
 * @param {{ stage?: string, detail?: string | null } | null | undefined} event
 * @param {string | null} [project]
 */
export function isProductLive(event, project = mineProject === undefined ? (mineProject = previewProject()) : mineProject) {
  return event?.stage === 'live' && project != null && (event.detail === project || event.detail === `${project}${PRODUCTION_MARK}`);
}

// What RT_MIGRATIONS_DIR / RT_FUNCTIONS_DIR read under RT_PRODUCT_FACTS=off; unset with the facts on reads none (#592).
export const OLD_DATABASE = Object.freeze({ migrationsDir: 'supabase/migrations', functionsDir: 'supabase/functions' });

// The repository quality/railgun-baseline.mjs was measured on, owner/name lowercased, as its sha256: the shipped core names no product. #842
const MEASURED_ON = '46f4ebcfd3218b5623ce8ea9332ca3565641cc42779977be8ee27864ee01232f';

/** @param {string | null | undefined} repo owner/name */
export const measuredOn = (repo) => Boolean(repo) && crypto.createHash('sha256').update(String(repo).toLowerCase()).digest('hex') === MEASURED_ON;

export const OLD_PRODUCT_LABEL = 'ratio';
/** Every unnamed installation's worktree prefix before 0.8.0, which its update pins as RT_WORKTREE_PREFIX (#2001, #1973). */
export const OLD_WORKTREE_PREFIX = `${OLD_PRODUCT_LABEL}-wt-`;

/** @param {(key: string) => string | null} [fact] @returns {string} */
export const productLabel = (fact = productFact) => fact('productLabel') ?? OLD_PRODUCT_LABEL;

export const OLD_APP_ENV_SECRET = 'ci-app-env';

/** A named deployment never reads the first's. @param {(key: string) => string | null} [fact] @param {string | null} [deployment] */
export const appEnvSecret = (fact = productFact, deployment = productFacts().deployment) => fact('appEnvSecret') ?? (deployment == null ? OLD_APP_ENV_SECRET : NONE);

/** RT_TEST_COMMAND's, and a lane's, prefix for a command the shell runs with no package manager (#458). */
export const CMD = 'cmd:';

/** @param {string | null} value @returns {{ name: string, script: string }[]} */
export const testLanesOf = (value) =>
  value
    ? value.split(' ').map((pair) => {
        const at = pair.indexOf('=');
        return { name: pair.slice(0, at), script: pair.slice(at + 1) };
      })
    : [];

// The plugin's archive carries neither (rational-trains/.gitattributes).
export const SYSTEM_TEST_DIRS = Object.freeze(['cloud-reviewer/test', 'ci/test']);

/**
 * Unset: skip for a named deployment or no test folder; one folder of two is a broken copy, so it runs and fails.
 * @param {{ settings?: Pick<import('./settings.mjs').Settings, 'get'>, deployment?: string | null, root?: string }} [options]
 * @returns {'run' | 'skip'}
 */
export function systemLanes({ settings = loadSettings(), deployment = settings.get('deployment') ?? null, root = systemRoot() } = {}) {
  const value = settings.get('systemLanes');
  if (value === 'run' || value === 'skip') return value;
  if (deployment != null) return 'skip';
  return SYSTEM_TEST_DIRS.some((dir) => fs.existsSync(path.join(root, dir))) ? 'run' : 'skip';
}

export const NO_NIGHTLY = 'no tests: no nightly builds (RT_TEST_COMMAND=none, the system lanes skipped)';
/**
 * #872: null when the nightly builds have a suite to run, the product's or the system's own lanes.
 * @param {{ settings?: import('./settings.mjs').Settings }} [options]
 */
export const noNightly = ({ settings = loadSettings() } = {}) => (loadFacts({ settings }).get('testCommand') === NONE && systemLanes({ settings }) === 'skip' ? NO_NIGHTLY : null);

/**
 * Null: none, every item stays in the product; unset is the public source, a new installation's, since the 0.8.0 update writes
 * none where an existing one left it unset (#1969, #2001). @param {{ settings?: Pick<import('./settings.mjs').Settings, 'get'> }} [options] @returns {string | null}
 */
export function systemRepo({ settings = loadSettings() } = {}) {
  const value = settings.get('systemRepo');
  return value === NONE ? null : value || PUBLIC_SOURCE;
}

/** @param {{ settings?: Pick<import('./settings.mjs').Settings, 'get'> }} [options] @returns {Map<string, string>} */
export const repoCodes = ({ settings = loadSettings() } = {}) =>
  new Map(
    (settings.get('repoCodes') ?? '')
      .split(' ')
      .filter(Boolean)
      .map((pair) => /** @type {[string, string]} */ (pair.split('='))),
  );

/**
 * Triggers join every level's, so one never hides another's; a product that cannot select its tests runs full.
 * @param {{ settings?: import('./settings.mjs').Settings }} [options]
 * @returns {{ scope: 'affected' | 'full', reason: string, always: string[], triggers: string[], lanes: { scope: 'affected' | 'full', reason: string } }}
 */
export function testTiers({ settings = loadSettings() } = {}) {
  const facts = loadFacts({ settings });
  const globs = (/** @type {string | null} */ value) => (value == null ? [] : (testGlobList(value) ?? []));
  const always = globs(settings.get('testAlways'));
  const triggers = [...new Set([...globs(settings.atLevel('testFullTriggers', 'system')), ...globs(settings.atLevel('testFullTriggers', 'project')), ...globs(settings.get('testFullTriggers'))])];
  // #458: a cmd: suite is handed the selection whatever its report (ci/run-scope.mjs).
  const none = (String(facts.get('testCommand') ?? '').startsWith(CMD) ? [] : ['testCommand', 'testReport']).find((k) => facts.get(k) === NONE);
  const cannot = !facts.on ? 'RT_PRODUCT_FACTS=off' : none ? `${settings.entry(none).variable}=none` : null;
  const chosen = /** @type {'affected' | 'full' | null} */ (settings.get('testScope')) ?? 'full';
  const said = settings.sourceOf('testScope')?.text ?? 'RT_TEST_SCOPE unset';
  const scope = cannot ? 'full' : chosen;
  const reason = cannot ? `${cannot}: the product cannot select its tests` : said;
  // #1229: the system's lanes narrow whatever the product's suite can; only the setting, or facts off, holds them.
  const lanes = facts.on ? { scope: chosen, reason: said } : { scope: /** @type {const} */ ('full'), reason: 'RT_PRODUCT_FACTS=off' };
  return { scope, reason, always, triggers, lanes };
}

/** @type {ReturnType<typeof loadProduct> | null} */
let mine = null;
export const product = () => (mine ??= loadProduct());

/**
 * `/app/<the app's folder>/src/a.js` is `src/a.js`; an app at `.` loses the workspace run-tests.sh copied the tree into.
 * @param {string} name @param {string} [appDir] @param {string} [workspace]
 */
export function appRelative(name, appDir = product().appDir, workspace = process.env.RUN_WORKSPACE || '/app') {
  const text = String(name);
  if (appDir === '.') return text.startsWith(`${workspace}/`) ? text.slice(workspace.length + 1) : text;
  const at = text.indexOf(`/${appDir}/`);
  return at < 0 ? text : text.slice(at + appDir.length + 2);
}

/** @param {string} rel @param {string} [appDir] */
export const inApp = (rel, appDir = product().appDir) => (appDir === '.' ? rel : `${appDir}/${rel}`);

/** @param {string[]} argv */
export function main(argv) {
  const [first, second] = argv;
  try {
    // No fact is required, so nothing before product() may ask for the app's folder.
    if (first === '--facts') {
      process.stdout.write(`${productFacts().on ? 'on' : 'off'}\n`);
      return 0;
    }
    if (first === '--fact') {
      if (!second || !FACT_KEYS.includes(second)) {
        console.error(`usage: node ${systemPrefix()}lib/product.mjs --fact NAME (NAME: ${FACT_KEYS.join(', ')})`);
        return 64;
      }
      const value = productFact(second);
      if (value != null) process.stdout.write(`${value}\n`);
      return 0;
    }
    if (first === '--system-lanes') {
      process.stdout.write(`${systemLanes()}\n`);
      return 0;
    }
    if (first === '--nightly') {
      const why = noNightly();
      if (why) console.error(`product: ${why}`);
      return why ? 1 : 0;
    }
    if (first === '--tests') {
      process.stdout.write(`${JSON.stringify(testTiers())}\n`);
      return 0;
    }
    if (first === '--app-env-secret') {
      process.stdout.write(`${appEnvSecret()}\n`);
      return 0;
    }
    const p = product();
    if (first === '--show') {
      for (const key of /** @type {ProductKey[]} */ (Object.keys(PRODUCT_KEYS))) {
        console.log(`${PRODUCT_KEYS[key].variable.padEnd(17)} ${p[key].padEnd(32)} from ${p.sourceOf(key)}`);
      }
      const settings = loadSettings();
      const f = loadFacts({ settings });
      console.log(`RT_PRODUCT_FACTS  ${(f.on ? 'on' : 'off').padEnd(32)} from ${f.switchSource()}`);
      for (const key of [...FACT_KEYS, ...Object.keys(OLD_PLACES)]) {
        const calibration = Object.hasOwn(OLD_PLACES, key);
        const cal = /** @type {'hotFiles' | 'staticBaselines'} */ (key);
        const value = calibration ? (f.calibrationNone(cal) ? NONE : f.calibrationPlace(cal)) : f.get(key);
        const hidden = !f.on && !IDENTITY_KEYS.includes(key);
        const from = hidden ? (calibration ? 'its old place (RT_PRODUCT_FACTS=off)' : 'nowhere: RT_PRODUCT_FACTS=off, the old path') : (settings.sourceOf(key)?.text ?? 'unset: the old path');
        console.log(`${settings.entry(key).variable.padEnd(25)} ${(value ?? '-').padEnd(48)} from ${from}`);
      }
      return 0;
    }
    if (!first || !Object.hasOwn(PRODUCT_KEYS, first)) {
      console.error(`usage: node ${systemPrefix()}lib/product.mjs NAME | --show (NAME: ${Object.keys(PRODUCT_KEYS).join(', ')})`);
      return 64;
    }
    process.stdout.write(`${p[/** @type {ProductKey} */ (first)]}\n`);
    return 0;
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`product: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
