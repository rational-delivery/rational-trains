#!/usr/bin/env node
// node rational-trains/train/versions.mjs next --train [--phase 5] | next --manual | write --version <version>
// `0.<phase>.<train>.<y>` from the product's RT_VERSION_LINE on; an older line below it is `M.m.NN.0`, shown as three
// parts. Sorting is numeric, part by part, so the two lines order correctly.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isMain } from '../lib/main.mjs';
import { isRelease } from '../lib/release.mjs';
import { ConfigError, loadSettings, PRODUCT_FILE, REPO_ROOT } from '../lib/settings.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { manifestVersions, noVersionFile, releaseFiles, withManifestVersion, withOrca } from './release-files.mjs';
import { CHANGE_KINDS, compare, parse, versionToken } from './version-words.mjs';

export { compare, parse, versionToken };

/** @typedef {[number, number]} Line */

/** RT_VERSION_LINE=none: every version is of the three-part line, below any train line, and a train takes the next third part: rt#2208 */
export const NO_LINE = /** @type {Line} */ (Object.freeze([Infinity, Infinity]));
/** `none` in the system's own repository (#2548): the third part is a train's, the fourth, from 1, a hotfix's or a cart's. */
export const SYSTEM_LINE = /** @type {Line} */ (Object.freeze([Infinity, Infinity]));
/** @param {Line} line */
export const hasNoLine = (line) => line === NO_LINE || line === SYSTEM_LINE;

/** @type {Line | null} */
let productLine = null;

/** Never a default: unset is a ConfigError naming the file and the key. @param {(key: string) => string | null} [get] @returns {Line} */
export function trainLine(get) {
  if (!get && productLine) return productLine;
  const value = (get ?? ((key) => loadSettings().get(key)))('versionLine');
  if (value == null) {
    throw new ConfigError(
      `the product's version line (RT_VERSION_LINE) is not given: it is not in the environment, and ${PRODUCT_FILE} has no RT_VERSION_LINE. The product names the first version of its train line there, as RT_VERSION_LINE=major.phase (1.0: its first train is 1.0.0.0); no version is worked out without it.`,
      'RT_VERSION_LINE',
    );
  }
  const line = value === 'none' ? (systemPrefix() === '' ? SYSTEM_LINE : NO_LINE) : /** @type {Line} */ (value.split('.').map(Number));
  if (!get) productLine = line;
  return line;
}

/** @param {string | number[]} v @param {Line} [line] */
export const isTrainLine = (v, line) => {
  const p = Array.isArray(v) ? v : parse(v);
  if (!p) return false;
  const [major, phase] = line ?? trainLine();
  return p[0] > major || (p[0] === major && p[1] >= phase);
};

export const full = (v) => (Array.isArray(v) ? v : parse(v)).join('.');

/** A hotfix's or a cart's version in the system's own repository. @param {number[]} p @param {Line} [line] */
const isHotfix = (p, line) => p[3] > 0 && (line ?? trainLine()) === SYSTEM_LINE;

/** @param {string | number[]} v @param {Line} [line] */
export const display = (v, line) => {
  const p = Array.isArray(v) ? v : parse(v);
  return isTrainLine(p, line) || isHotfix(p, line) ? p.join('.') : p.slice(0, 3).join('.');
};

export const manifest = (v) => (Array.isArray(v) ? v : parse(v)).slice(0, 3).join('.');

/** What the version file, a title and the announcement carry: the four parts, or the three where there is no train line and no hotfix. @param {string | number[]} v @param {Line} [line] */
export const written = (v, line) => {
  const p = Array.isArray(v) ? v : parse(v);
  return hasNoLine(line ?? trainLine()) && !isHotfix(p, line) ? manifest(p) : full(p);
};

/** The manifest beside the version file: the version's three parts, the system's own with a hotfix's fourth. @param {string | number[]} v @param {Line} [line] */
export const manifestOf = (v, line) => {
  const p = Array.isArray(v) ? v : parse(v);
  return isHotfix(p, line) ? full(p) : manifest(p);
};

/**
 * 'train' → <major>.<phase>.<x+1>.0; 'manual' → y+1 on the train line and in the system's own repository, NN+1 on an older one.
 * @param {string | number[]} current
 * @param {{ kind: string, phase?: number | string | null, line?: Line }} options
 */
export function next(current, { kind, phase = null, line }) {
  const c = Array.isArray(current) ? current : parse(current);
  if (!c) throw new Error(`not a version: ${current}`);
  if (kind === 'manual') return isTrainLine(c, line) || (line ?? trainLine()) === SYSTEM_LINE ? [c[0], c[1], c[2], c[3] + 1] : [c[0], c[1], c[2] + 1, 0];
  if (kind !== 'train') throw new Error(`a kind is train or manual, not ${kind}`);
  const given = line ?? trainLine();
  const first = hasNoLine(given) ? /** @type {Line} */ ([c[0], c[1]]) : given;
  const onLine = isTrainLine(c, first);
  const p = phase == null ? (onLine ? c[1] : first[1]) : Number(phase);
  if (!onLine) return [first[0], p, 0, 0];
  if (p > c[1]) return [c[0], p, 0, 0];
  if (p < c[1]) throw new Error(`phase ${p} is behind the current version ${full(c)}`);
  return [c[0], c[1], c[2] + 1, 0];
}

/** Never a gap; a car that starts a newer line starts it at its first release. @param {string} carVersion @param {string} targetVersion @param {Line} [given] */
export function releaseVersion(carVersion, targetVersion, given = trainLine()) {
  const car = parse(carVersion);
  const target = parse(targetVersion);
  if (!car || !target) throw new Error(`not a version: car ${carVersion}, target ${targetVersion}`);
  const line = (v) => v[0] * 1e6 + v[1];
  if (line(car) > line(target)) return full([car[0], car[1], 0, 0]);
  if (line(car) < line(target)) return full(next(target, { kind: given === SYSTEM_LINE && !isHotfix(car, given) ? 'train' : 'manual', line: given }));
  if (!isTrainLine(car, given) && !isHotfix(car, given)) return full(car[2] === target[2] + 1 ? car : [target[0], target[1], target[2] + 1, 0]);
  // A train release keeps its x when it is the next one; a manual release its y.
  if (car[3] === 0) return full(car[2] === target[2] + 1 ? car : next(target, { kind: 'train', line: given }));
  return full(car[2] === target[2] && car[3] === target[3] + 1 ? car : next(target, { kind: 'manual', line: given }));
}

export const SYSTEM_BUMPS = Object.freeze(['patch', 'minor', 'major', 'hotfix']);

/**
 * Every release bumps the patch whatever its kinds; minor, major or a hotfix's fourth part only when `bump` asks.
 * @param {string} current
 * @param {string[]} kinds
 * @param {string} [bump]
 * @returns {string}
 */
export function nextSystem(current, kinds, bump = 'patch') {
  const bumped = bumpSystem(current, bump);
  const odd = kinds.find((k) => !CHANGE_KINDS.includes(k));
  if (odd !== undefined) throw new Error(`a change is ${CHANGE_KINDS.join(', ')}, not ${odd}`);
  return kinds.length ? bumped : String(current).trim();
}

/** The system's next release, whatever its kinds. @param {string} current @param {string} [bump] @returns {string} */
export function bumpSystem(current, bump = 'patch') {
  const from = String(current ?? '').trim();
  if (!isRelease(from)) throw new Error(`not a system version (major.minor.patch[.hotfix]): ${current}`);
  if (!SYSTEM_BUMPS.includes(bump)) throw new Error(`a system bump is ${SYSTEM_BUMPS.join(', ')}, not ${bump}`);
  const [major, minor, patch, hotfix = 0] = from.split('.').map(Number);
  if (bump === 'hotfix') return `${major}.${minor}.${patch}.${hotfix + 1}`;
  if (bump === 'major') return `${major + 1}.0.0`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

/** Fetches origin/main first: a stale ref prints a version already taken. */
export function mainVersion({ run = execFileSync, warn = (l) => process.stderr.write(`${l}\n`), file = releaseFiles().version } = {}) {
  if (!file) throw new Error(noVersionFile('versions.mjs next'));
  try {
    run('git', ['fetch', '-q', 'origin', 'main'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 });
  } catch (error) {
    const said = String(error?.stderr ?? error?.message ?? error).split('\n').map((l) => l.trim()).find(Boolean) ?? 'no answer';
    warn(`!! versions: origin/main could not be fetched (${said.slice(0, 120)}); this reads the local origin/main, which may be behind`);
  }
  return String(run('git', ['show', `origin/main:${file}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).trim();
}

/**
 * The product's version file and its manifest, as a release writes them; both texts made before either is written.
 * @param {string} version
 * @param {{ line?: Line, release?: ReturnType<typeof releaseFiles>, root?: string, readFile?: (f: string) => string, writeFile?: (f: string, t: string) => void }} [o]
 * @returns {string[]} the files written
 */
export function writeVersion(version, { line = trainLine(), release = releaseFiles(), root = REPO_ROOT, readFile = (f) => fs.readFileSync(f, 'utf8'), writeFile = (f, t) => fs.writeFileSync(f, t) } = {}) {
  const v = parse(version);
  if (!v) throw new Error(`not a version: ${version}`);
  if (!release.version) throw new Error(noVersionFile('versions.mjs write'));
  const at = (/** @type {string} */ f) => path.resolve(root, f);
  const writes = [[release.version, `${written(v, line)}\n`]];
  for (const [file, three] of manifestVersions(withOrca(release, (f) => fs.existsSync(at(f))), manifestOf(v, line))) writes.push([file, withManifestVersion(readFile(at(file)), three, file)]);
  for (const [file, text] of writes) writeFile(at(file), text);
  return writes.map(([file]) => file);
}

const USAGE = 'usage: versions.mjs next --train [--phase 5] | --manual  [--from <version>; default origin/main:VERSION] | write --version <version>\n';

if (isMain(import.meta.url)) {
  const { values: a, positionals } = parseArgs({ allowPositionals: true, options: { train: { type: 'boolean', default: false }, manual: { type: 'boolean', default: false }, phase: { type: 'string' }, from: { type: 'string' }, version: { type: 'string' } } });
  const writing = positionals[0] === 'write' && a.version != null;
  if (!writing && (positionals[0] !== 'next' || a.train === a.manual)) {
    process.stderr.write(USAGE);
    process.exit(2);
  }
  let line;
  try {
    line = trainLine();
    if (writing) {
      const files = writeVersion(/** @type {string} */ (a.version), { line });
      console.log(`wrote ${written(/** @type {string} */ (a.version), line)} into ${files.join(', ')}`);
    }
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    process.stderr.write(`!! versions: ${error.message}\n`);
    process.exit(1);
  }
  if (!writing) console.log(written(next(a.from ?? mainVersion(), { kind: a.train ? 'train' : 'manual', phase: a.phase ?? null, line }), line));
}
