// @ts-check
// The test reach map (#1511): what each system lane test reached in a traced full run (ci/reach-trace.mjs), one file.
//   node rational-trains/ci/reach-map.mjs --collect <reach dir>… --commit <sha> --out <map> [--root <system>]
//   node rational-trains/ci/reach-map.mjs --summary <map>
//   node rational-trains/ci/reach-map.mjs --keep <map> [--into <file>]   (the machine's copy, replaced by a newer commit's only)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../lib/main.mjs';
import { stateDir } from '../lib/files.mjs';
import { systemRoot } from '../lib/system-root.mjs';

const MAP_VERSION = 1;
/** Each lane's records folder, `reach-<lane>`, and its test folder from the system's root. */
const LANE_TESTS = Object.freeze({ reviewer: 'cloud-reviewer/test', ci: 'ci/test' });

/** @typedef {{ path: string, suite: string, component: null, target: null, files: string[], dirs: string[], opaque: string[], exit: number | null, bounded: boolean }} Reach */

/** @param {string} file @returns {Record<string, any>[]} a line cut by a killed process is left out */
function records(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .flatMap((line) => {
      try {
        return line ? [JSON.parse(line)] : [];
      } catch {
        return [];
      }
    });
}

/** @typedef {{ suite: string, files: Set<string>, dirs: Set<string>, opaque: Set<string>, exit: number | null }} Traced */

/** A lane's test files, from the system's root: run-tests.sh's two globs. @param {string} root @param {string} suite */
function laneTests(root, suite) {
  const folder = LANE_TESTS[/** @type {keyof typeof LANE_TESTS} */ (suite)];
  if (!folder || !fs.existsSync(path.join(root, folder))) return [];
  return fs
    .readdirSync(path.join(root, folder))
    .filter((f) => /\.test\.(?:mjs|ts)$/.test(f))
    .map((f) => `${folder}/${f}`);
}

/** One process's records into its test's: the exit only from the test file's own process. @param {Traced} t @param {Record<string, any>} head @param {Record<string, any>[]} rest */
function add(t, head, rest) {
  for (const r of rest) {
    if (r.f) t.files.add(r.f);
    if (r.d) t.dirs.add(r.d);
    if (r.o) t.opaque.add(r.o);
    if (head.root && 'exit' in r) t.exit = r.exit;
  }
}

/**
 * One entry per lane test: the tests of each lane's folder and every owner its records name. Unbounded: an opaque spawn,
 * a test file's own process that failed or left no exit, or no record at all.
 * @param {{ dirs: string[], commit: string, root?: string, now?: Date }} options
 */
export function collect({ dirs, commit, root = systemRoot(), now = new Date() }) {
  /** @type {Map<string, Traced>} */
  const tests = new Map();
  const entry = (/** @type {string} */ owner, /** @type {string} */ suite) => {
    if (!tests.has(owner)) tests.set(owner, { suite, files: new Set(), dirs: new Set(), opaque: new Set(), exit: null });
    return /** @type {Traced} */ (tests.get(owner));
  };
  for (const dir of dirs) {
    const suite = path.basename(dir).replace(/^reach-/, '');
    for (const test of laneTests(root, suite)) entry(test, suite);
    for (const name of fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.ndjson')) : []) {
      const [head, ...rest] = records(path.join(dir, name));
      if (head?.owner) add(entry(head.owner, suite), head, rest);
    }
  }
  /** @type {Reach[]} */
  const out = [...tests]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([p, t]) => ({ path: p, suite: t.suite, component: null, target: null, files: [...t.files].sort(), dirs: [...t.dirs].sort(), opaque: [...t.opaque].sort(), exit: t.exit, bounded: t.exit === 0 && t.opaque.size === 0 }));
  return { version: MAP_VERSION, commit, recorded_at: now.toISOString(), tests: out };
}

/** @param {{ tests: Reach[] }} map */
export function summary(map) {
  const all = map.tests.length;
  const bounded = map.tests.filter((t) => t.bounded).length;
  const opaque = map.tests.filter((t) => !t.bounded && t.opaque.length).length;
  return `reach: ${all} lane tests traced, ${bounded} bounded, ${all - bounded} unbounded (${opaque} opaque, ${all - bounded - opaque} failed)`;
}

/** @param {string} file */
const readMap = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

const strings = (/** @type {unknown} */ v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
const why = (/** @type {any} */ error) => String(error?.stderr || error?.message || error).trim().split('\n')[0].slice(0, 200);

/**
 * The map a car's selection reads (#1512), with what differs between its commit and the head (`--no-renames`: a rename is its
 * old path and its new); `{ none }` saying why for a map that is missing, unreadable, of another version, of a commit the
 * checkout lacks, or whose diff fails.
 * @param {{ file: string, git: (args: string[]) => string }} options
 * @returns {import('./covering-tests.mjs').Reach | { none: string }}
 */
export function readReach({ file, git }) {
  const name = path.basename(file);
  if (!fs.existsSync(file)) return { none: `no ${name} is recorded on this machine` };
  const map = readMap(file);
  const tests = map?.tests;
  if (!Array.isArray(tests) || typeof map.commit !== 'string' || !tests.every((t) => typeof t?.path === 'string' && strings(t.files) && strings(t.dirs))) return { none: `${name} cannot be read` };
  if (map.version !== MAP_VERSION) return { none: `${name} is version ${JSON.stringify(map.version)}, not ${MAP_VERSION}` };
  const commit = map.commit;
  try {
    if (!/^[0-9a-f]{7,40}$/.test(commit)) throw new Error('not a commit');
    git(['cat-file', '-e', `${commit}^{commit}`]);
  } catch {
    return { none: `its commit ${commit.slice(0, 12)} is not in the checkout` };
  }
  let diff;
  try {
    diff = git(['diff', '--name-status', '--no-renames', '-z', commit, 'HEAD', '--']).split('\0');
  } catch (error) {
    return { none: `the diff from its commit ${commit.slice(0, 8)} failed: ${why(error)}` };
  }
  /** @type {string[]} */
  const differ = [];
  const added = new Set();
  for (let i = 0; i + 1 < diff.length; i += 2) {
    differ.push(diff[i + 1]);
    if (diff[i] === 'A' || diff[i] === 'D') added.add(diff[i + 1]);
  }
  return { commit, tests: new Map(tests.map((t) => [t.path, t])), differ, added };
}

/** A commit's time, by the checkout's git; null where it does not know the commit. @param {string} commit */
function commitTime(commit) {
  try {
    return Number(execFileSync('git', ['show', '-s', '--format=%ct', String(commit)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()) || null;
  } catch {
    return null;
  }
}

/**
 * The newest map on this machine: `map` replaces `into` only when its commit is newer (an older map, or one whose commit
 * this checkout does not know, by its recorded time), and never from a dirty tree, whose reach is of code no commit holds
 * and which readReach refuses. @param {{ map: string, into: string, time?: (commit: string) => number | null }} options
 */
export function keep({ map, into, time = commitTime }) {
  const next = readMap(map);
  if (!next?.commit || !Array.isArray(next.tests)) return `not kept: ${map} holds no map`;
  if (/-dirty$/.test(String(next.commit))) return `not kept: a dirty tree's map (${next.commit}), so ${into} stays as it was`;
  const had = readMap(into);
  if (had?.commit) {
    const [then, now] = [time(had.commit), time(next.commit)];
    const newer = then != null && now != null ? now > then : String(next.recorded_at) > String(had.recorded_at);
    if (!newer) return `not kept: ${into} is of ${had.commit}, not older than ${next.commit}`;
  }
  fs.mkdirSync(path.dirname(into), { recursive: true });
  fs.copyFileSync(map, `${into}.tmp`);
  fs.renameSync(`${into}.tmp`, into);
  return `kept: ${into} is ${next.commit}'s`;
}

/** @param {string} file @param {(s: string) => void} print */
function summaryOf(file, print) {
  const map = readMap(file);
  print(map ? summary(map) : `reach: no map in ${file}`);
  return map ? 0 : 1;
}

/** @param {string[]} argv @param {{ print?: (s: string) => void, warn?: (s: string) => void }} [io] */
export function main(argv, { print = console.log, warn = console.error } = {}) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { collect: { type: 'boolean' }, commit: { type: 'string' }, out: { type: 'string' }, root: { type: 'string' }, summary: { type: 'string' }, keep: { type: 'string' }, into: { type: 'string' } } });
  if (values.collect && values.out && positionals.length) {
    const map = collect({ dirs: positionals, commit: values.commit ?? 'unknown', root: values.root });
    fs.writeFileSync(values.out, `${JSON.stringify(map)}\n`);
    print(summary(map));
    return 0;
  }
  if (values.summary) return summaryOf(values.summary, print);
  if (values.keep) {
    print(`== reach map ${keep({ map: values.keep, into: values.into ?? path.join(stateDir(), 'test-reach.json') })}`);
    return 0;
  }
  warn('usage: reach-map.mjs --collect <reach dir>… --commit <sha> --out <map> [--root <system>] | --summary <map> | --keep <map> [--into <file>]');
  return 64;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
