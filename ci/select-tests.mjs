#!/usr/bin/env node
// @ts-check
// node rational-trains/ci/select-tests.mjs [--flag-context <file> | --base <ref>] [--scope affected|full] [--always <globs>]
//   [--triggers <globs>] [--label <run label>] [--out <file> | --dry], or --full <reason>: the tests a car's cloud run needs,
//   chosen where git is. Affected hands `changed` and `always` to ONE `vitest related`, and a car's system lanes their
//   covering tests (#1229); any doubt is full.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../lib/main.mjs';
import { stateDir } from '../lib/files.mjs';
import { loadProduct, testTiers } from '../lib/product.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { fromApp, globTest, guardedModules, laneSelection, READS_FILES, TEST_FILE } from './covering-tests.mjs';
import { readReach } from './reach-map.mjs';

/** Where the selection lands in the uploaded tree, from the repository's root. */
export const SELECTION_FILE = `${systemPrefix()}ci/test-selection.json`;
const USAGE = `node ${systemPrefix()}ci/select-tests.mjs [--flag-context <file> | --base <ref> | --full <reason>] [--out <file> | --dry] [--scope affected|full] [--always <globs>] [--triggers <globs>] [--label <run label>]`;
/** A car's run, as report.mjs's labelOf names it: the release queue's, a train's or a coverage build's run its lanes whole. */
const CAR_LABEL = /^car-\d+$/;
const STAND_INS = Object.freeze({ scope: 'RT_TEST_SCOPE', always: 'RT_TEST_ALWAYS', triggers: 'RT_TEST_FULL_TRIGGERS' });
export { globTest, READS_FILES };

/** @typedef {{ commit: string, ref: string | null, from: string | null }} Base */
/** @typedef {{ version: 1, scope: 'affected' | 'full', reason: string, base: Base | null, changed: string[], always: string[], testFiles?: number, lanes?: import('./covering-tests.mjs').LaneSelection }} Selection */
/** @typedef {(args: string[]) => string} Git */

const why = (/** @type {any} */ error) => String(error?.stderr || error?.message || error).trim().split('\n')[0].slice(0, 300);

/** @param {string} root @returns {Git} */
export const gitIn = (root) => (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });

/**
 * What the working tree changed against `commit`, uncommitted and untracked files included, as [status, path].
 * @param {Git} git @param {string} commit @returns {[string, string][]}
 */
export function changesSince(git, commit) {
  const diff = git(['diff', '--name-status', '--no-renames', '-z', commit, '--']).split('\0');
  /** @type {[string, string][]} */
  const out = [];
  for (let i = 0; i + 1 < diff.length; i += 2) out.push([diff[i], diff[i + 1]]);
  for (const file of git(['ls-files', '-z', '--others', '--exclude-standard']).split('\0')) if (file) out.push(['A', file]);
  return out;
}

/**
 * Besides the change, what every affected run hands over: the app's modules the always globs name, and each module that reads files.
 * @param {{ root: string, appDir: string, globs: string[], git: Git }} options
 */
function alwaysFiles({ root, appDir, globs, git }) {
  return guardedModules({ files: treeOf(git), read: readIn(root), appDir, globs });
}

/** @param {Git} git */
const treeOf = (git) => git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean);
/** @param {string} root */
const readIn = (root) => (/** @type {string} */ f) => (fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f), 'utf8') : null);

/** RT_TEST_SCOPE's source as a reason: `RT_TEST_SCOPE=<scope> in <where>`. @param {string} reason @param {string} scope @param {string} root */
const sayScope = (reason, scope, root) => reason.replace(/^RT_TEST_SCOPE in /, `RT_TEST_SCOPE=${scope} in `).replaceAll(`${root}/`, '');

/** Why a run's system lanes run whole whatever changed, null when they may narrow; undefined for tiers that ask nothing of them. */
function lanesHeld(/** @type {{ lanes?: { scope: string, reason: string } }} */ tiers, /** @type {string} */ label, /** @type {string} */ root) {
  if (!tiers.lanes) return undefined;
  if (tiers.lanes.scope !== 'affected') return sayScope(tiers.lanes.reason, tiers.lanes.scope, root);
  return CAR_LABEL.test(label) ? null : `the run is labelled ${label ? `"${label}"` : 'with no car'}: only a car's run narrows the system's lanes`;
}

/** The machine's reach map (#1511), `<state folder>/test-reach.json`; null where the state folder cannot be named. */
function machineMap() {
  try {
    return path.join(stateDir(), 'test-reach.json');
  } catch {
    return null;
  }
}

/**
 * The reach map for a car's `changes` (#1512), the car's added files among its `added`; `{ none }` saying why there is none.
 * @param {string | null | undefined} file undefined for the machine's @param {Git} git @param {[string, string][]} changes
 * @returns {import('./covering-tests.mjs').Reach | { none: string }}
 */
function reachOf(file, git, changes) {
  const named = file === undefined ? machineMap() : file;
  if (!named) return { none: 'the state folder cannot be named' };
  const map = readReach({ file: named, git });
  if ('none' in map) return map;
  for (const [status, f] of changes) if (status === 'A') map.added.add(f);
  return map;
}

/**
 * The selection for the checkout at `root`. `context`: the flag context, its `base` and `head`; `tiers`: testTiers(); `label`:
 * the run's, which narrows the system's lanes only on a car's run; `reachFile`: the reach map a car's lanes read, the machine's by default.
 * @param {{ context: any, tiers: { scope: string, reason: string, always: string[], triggers: string[], lanes?: { scope: string, reason: string } }, appDir: string, root: string, git?: Git, label?: string, reachFile?: string | null }} options
 * @returns {Selection}
 */
export function select({ context, tiers, appDir, root, git = gitIn(root), label = '', reachFile }) {
  const b = context?.base;
  /** @type {Base | null} */
  const base = b?.mergeBase ? { commit: String(b.mergeBase), ref: b.ref ?? null, from: b.from ?? null } : null;
  const held = lanesHeld(tiers, label, root);
  const fullLanes = (/** @type {string} */ reason) => (held === undefined ? {} : { lanes: /** @type {const} */ ({ scope: 'full', reason: held ?? reason }) });
  const full = (/** @type {string} */ reason) => /** @type {Selection} */ ({ version: 1, scope: 'full', reason, base, changed: [], always: [], ...fullLanes(reason) });
  const said = sayScope(tiers.reason, tiers.scope, root);
  const suiteHeld = tiers.scope === 'affected' ? null : said;
  if (suiteHeld && held !== null) return full(said);
  if (!base) return full(`the base cannot be read${b?.error ? `: ${b.error}` : ''}`);
  /** @type {[string, string][]} */
  let changes;
  try {
    const head = git(['rev-parse', 'HEAD']).trim();
    if (context.head && context.head !== head) return full(`the flag context is for ${String(context.head).slice(0, 8)}, and HEAD is ${head.slice(0, 8)}`);
    changes = changesSince(git, base.commit);
  } catch (error) {
    return full(`the base cannot be read: ${why(error)}`);
  }
  const changed = changedFiles(changes, tiers.triggers, appDir);
  if (typeof changed === 'string') return full(changed);
  const lanes = held === null ? { lanes: laneSelection({ changed, files: treeOf(git), read: readIn(root), reach: reachOf(reachFile, git, changes) }) } : fullLanes('');
  if (suiteHeld) return { ...full(suiteHeld), ...lanes };
  const testFiles = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', appDir])
    .split('\0')
    .filter((f) => TEST_FILE.test(f)).length;
  return { version: 1, scope: 'affected', reason: said, base, changed, always: alwaysFiles({ root, appDir, globs: tiers.always, git }), testFiles, ...lanes };
}

/**
 * The changed files, or why the run is full: a deletion, a status other than added or modified, a trigger, nothing changed.
 * @param {[string, string][]} changes @param {string[]} globs @param {string} appDir @returns {string[] | string}
 */
function changedFiles(changes, globs, appDir) {
  const triggers = globs.map(globTest);
  const changed = [];
  for (const [status, file] of changes) {
    if (status === 'D') return `${file} is deleted: vitest related cannot find the tests that imported it`;
    if (!/^[AMT]$/.test(status)) return `git reports ${status} for ${file}`;
    const hit = triggers.find((t) => t.test(file, fromApp(appDir, file)));
    if (hit) return `${file} changed, and ${hit.glob} makes a run full`;
    changed.push(file);
  }
  return changed.length ? changed : 'nothing changed against the base';
}

/** The system lanes' part of the line, empty where they are full for the suite's reason or not named. @param {Selection} s */
const lanesLine = ({ lanes: l, reason }) =>
  !l || (l.scope === 'full' && l.reason === reason) ? '' : l.scope === 'affected' ? `; system lanes: affected (${l.reviewer.length + l.ci.length} of ${l.total} files${l.reach ? `, ${l.reach.skipped} unbounded skipped by reach` : ''})` : `; system lanes: full (${l.reason})`;

/** The one line a run prints. @param {Selection} s */
export const lineOf = (s) =>
  (s.scope === 'affected' && s.base ? `tests: affected (${s.changed.length} changed, ${s.always.length} always) against ${s.base.ref ?? 'the base'} at ${s.base.commit.slice(0, 8)}` : `tests: full (${s.reason})`) + lanesLine(s);

/**
 * The flag context: the file's, else HEAD's merge base with `ref`, else flag-context.mjs's own; `{ base: { error } }` without one.
 * @param {{ file?: string, ref?: string, root: string, git: Git }} options
 */
export async function contextOf({ file, ref, root, git }) {
  try {
    if (file) return JSON.parse(fs.readFileSync(file, 'utf8'));
    if (ref) return { head: git(['rev-parse', 'HEAD']).trim(), base: { ref, from: '--base', mergeBase: git(['merge-base', 'HEAD', ref]).trim() } };
    const { collect } = await import('./flag-context.mjs');
    return collect({ cwd: root, withApprovals: false, fetchMissing: true });
  } catch (error) {
    return { base: { error: why(error) } };
  }
}

/** `--full <reason>`'s tiers, the lanes' too, else the settings'. @param {unknown} full @param {Record<string, string | undefined>} env */
function tiersOf(full, env) {
  if (typeof full !== 'string') return testTiers({ settings: loadSettings({ env }) });
  const forced = { scope: 'full', reason: full };
  return { ...forced, always: [], triggers: [], lanes: forced };
}

/**
 * @param {string[]} argv
 * @param {{ cwd?: string, env?: Record<string, string | undefined>, print?: (s: string) => void, warn?: (s: string) => void }} [io]
 */
export async function main(argv, { cwd = process.cwd(), env = process.env, print = (s) => process.stdout.write(`${s}\n`), warn = (s) => process.stderr.write(`${s}\n`) } = {}) {
  /** @type {Record<string, string | boolean | undefined>} */
  let values;
  try {
    const text = { type: /** @type {const} */ ('string') };
    ({ values } = parseArgs({ args: argv, options: { 'flag-context': text, base: text, out: text, dry: { type: 'boolean' }, scope: text, always: text, triggers: text, full: text, label: text } }));
    if (values['flag-context'] && values.base) throw new Error('--flag-context and --base both name the base');
    if (values.full !== undefined && !String(values.full).trim()) throw new Error('--full takes its reason');
    if (values.dry && values.out) throw new Error('--dry writes nothing, so it takes no --out');
  } catch (error) {
    warn(`${why(error)}\nusage: ${USAGE}`);
    return 2;
  }
  let root = cwd;
  try {
    root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch {}
  const git = gitIn(root);
  /** @type {Selection} */
  let selection;
  try {
    const stood = { ...env };
    for (const [flag, variable] of Object.entries(STAND_INS)) if (typeof values[flag] === 'string') stood[variable] = /** @type {string} */ (values[flag]);
    const tiers = tiersOf(values.full, stood);
    const affected = [tiers.scope, tiers.lanes.scope].includes('affected');
    const context = affected ? await contextOf({ file: /** @type {string | undefined} */ (values['flag-context']), ref: /** @type {string | undefined} */ (values.base), root, git }) : null;
    selection = select({ context, tiers, appDir: affected ? loadProduct({ env: stood }).appDir : '.', root, git, label: /** @type {string | undefined} */ (values.label) });
  } catch (error) {
    const reason = `the selection could not be made: ${why(error)}`;
    selection = { version: 1, scope: 'full', reason, base: null, changed: [], always: [], lanes: { scope: 'full', reason } };
  }
  if (values.dry) {
    print(JSON.stringify(selection, null, 2));
    warn(lineOf(selection));
    return 0;
  }
  const file = path.resolve(cwd, /** @type {string | undefined} */ (values.out) ?? path.join(root, SELECTION_FILE));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(selection, null, 2)}\n`);
  print(lineOf(selection));
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
