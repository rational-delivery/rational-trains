#!/usr/bin/env node
// @ts-check
//   node rational-trains/ci/junit.mjs --keep <report dir> --app <app dir> --since <epoch seconds> [--suite <RT_TEST_REPORT>] [--lanes <RT_TEST_LANES>]
// The JUnit XML profile (#459): RT_TEST_REPORT=junit-xml:<dialect>:<path or glob>[:<inventory>], and a lane's junit-xml report.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../lib/main.mjs';
import { appRelative } from '../lib/product.mjs';
import { lanesOf } from '../lib/seams/lanes.mjs';

const DIALECTS = Object.freeze(['pytest', 'gradle', 'jest-junit']);
const INVENTORY = 'inventory.txt';
const RERUNS = Object.freeze(['flakyFailure', 'flakyError', 'rerunFailure', 'rerunError']);
// jest-junit writes no rerun, so its count is unknown, never 0.
const RERUN_DIALECTS = Object.freeze(['pytest', 'gradle']);
export const RETRIED_NAMED = 10;

/** @typedef {{ dialect: string, glob: string, inventory: string | null }} Profile */
/** @typedef {{ name: string, attrs: Record<string, string>, children: Element[] }} Element */
/** @typedef {{ classname: string, name: string, file: string | null, suiteName: string, component: string | null, target: string | null, outcome: string, seconds: number | null, attempts: number, message: string }} Case */
/** @typedef {{ path: string, suite: string | null, component: string | null, target: string | null, status: string, seconds: number | null, tests: number, tests_failed: number, tests_skipped: number }} FileResult */

/** @param {unknown} value @returns {Profile | null} */
export function profileOf(value) {
  const m = /^junit-xml:([a-z-]+):(?!\/)([^:\s]+)(?::(?!\/)([^:\s]+))?$/.exec(String(value ?? ''));
  return m && DIALECTS.includes(m[1]) ? { dialect: m[1], glob: m[2], inventory: m[3] ?? null } : null;
}

/**
 * The run's own reports, raw, into `to`; one older than `since` (ms) is an earlier run's and stays out.
 * @param {Profile} profile @param {{ from: string, to: string, since: number }} where
 */
export function keep(profile, { from, to, since }) {
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(to, { recursive: true });
  const stat = (/** @type {string} */ f) => fs.statSync(f, { throwIfNoEntry: false });
  const found = fs
    .globSync(profile.glob, { cwd: from, exclude: (n) => ['node_modules', '.git'].includes(path.basename(String(n))) })
    .map((f) => path.join(from, f))
    .filter((f) => stat(f)?.isFile())
    .sort();
  const fresh = found.filter((f) => Number(stat(f)?.mtimeMs) >= since);
  fresh.forEach((f, i) => fs.copyFileSync(f, path.join(to, `${String(i + 1).padStart(4, '0')}-${path.basename(f)}`)));
  const inventory = profile.inventory ? path.join(from, profile.inventory) : null;
  if (inventory && stat(inventory)?.isFile()) fs.copyFileSync(inventory, path.join(to, INVENTORY));
  return { kept: fresh.length, stale: found.length - fresh.length };
}

const ENTITIES = Object.freeze({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" });
/** @param {string} s */
const decode = (s) =>
  s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (all, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
    if (!(e in ENTITIES)) throw new Error(`an unknown entity ${all}`);
    return ENTITIES[/** @type {keyof typeof ENTITIES} */ (e)];
  });

const TAG = /<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
const CLOSE = /<\/([\w:.-]+)\s*>/y;

const SKIPPED = Object.freeze([
  ['<?', '?>', 'declaration'],
  ['<!--', '-->', 'comment'],
  ['<![CDATA[', ']]>', 'CDATA section'],
]);

/** @param {string} text @param {number} i @param {Element[]} stack */
function closeTag(text, i, stack) {
  CLOSE.lastIndex = i;
  const m = CLOSE.exec(text);
  if (!m || stack.length < 2 || stack[stack.length - 1].name !== m[1]) throw new Error(`a stray closing tag at offset ${i}`);
  stack.pop();
  return CLOSE.lastIndex;
}

/** @param {string} text @param {number} i @param {Element[]} stack */
function openTag(text, i, stack) {
  TAG.lastIndex = i;
  const m = TAG.exec(text);
  if (!m) throw new Error(`a malformed tag at offset ${i}`);
  if (stack.length === 1 && stack[0].children.length) throw new Error('a second root element');
  const attrs = Object.fromEntries([...m[2].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((a) => [a[1], decode(a[2] ?? a[3])]));
  const el = { name: m[1], attrs, children: [] };
  stack[stack.length - 1].children.push(el);
  if (!m[3]) stack.push(el);
  return TAG.lastIndex;
}

/** The markup at `i`, read; the offset after it. CDATA only inside the root. @param {string} text @param {number} i @param {Element[]} stack */
function markup(text, i, stack) {
  const skip = SKIPPED.find(([open]) => text.startsWith(open, i) && (open !== '<![CDATA[' || stack.length > 1));
  if (skip) {
    const at = text.indexOf(skip[1], i);
    if (at < 0) throw new Error(`an unclosed ${skip[2]}`);
    return at + skip[1].length;
  }
  if (text.startsWith('<!', i)) throw new Error(`a markup declaration at offset ${i}`);
  return text.startsWith('</', i) ? closeTag(text, i, stack) : openTag(text, i, stack);
}

/** A strict reading of the elements and their attributes: anything malformed throws, never half a tree. @param {string} text @returns {Element} */
export function parseXml(text) {
  /** @type {Element[]} */
  const stack = [{ name: '', attrs: {}, children: [] }];
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (stack.length === 1 && text.slice(i, lt < 0 ? text.length : lt).trim()) throw new Error('text outside the root element');
    if (lt < 0) break;
    i = markup(text, lt, stack);
  }
  if (stack.length > 1) throw new Error(`the element ${stack[stack.length - 1].name} is never closed`);
  if (!stack[0].children.length) throw new Error('no root element');
  return stack[0].children[0];
}

/** A case's `time`; an absent, blank or malformed one is null, unknown, never 0 (#2855). @param {string | undefined} time */
const secondsOf = (time) => (time?.trim() && Number(time) >= 0 && Number.isFinite(Number(time)) ? Number(time) : null);
/** @param {number | null} a @param {number | null} b */
const added = (a, b) => (a === null || b === null ? null : a + b);

/** @param {Element} el @param {Omit<Case, 'classname' | 'name' | 'outcome' | 'seconds' | 'attempts' | 'message'>} at @param {Case[]} out */
function collect(el, at, out) {
  const prop = (/** @type {string} */ name) => el.children.find((c) => c.name === 'properties')?.children.find((p) => p.attrs.name === name)?.attrs.value;
  const here = el.name === 'testsuite' ? { suiteName: el.attrs.name ?? at.suiteName, file: el.attrs.file ?? at.file, component: prop('component') ?? at.component, target: prop('target') ?? at.target } : at;
  for (const c of el.children) {
    if (c.name === 'testsuite' || c.name === 'testsuites') collect(c, here, out);
    if (c.name !== 'testcase') continue;
    if (!c.attrs.name) throw new Error('a <testcase> with no name');
    const has = (/** @type {string} */ n) => c.children.find((x) => x.name === n);
    const failed = has('failure') ?? has('error');
    const outcome = failed ? 'failed' : has('skipped') ? 'skipped' : 'passed';
    const reruns = c.children.filter((x) => RERUNS.includes(x.name)).length;
    out.push({ ...here, classname: c.attrs.classname ?? '', name: c.attrs.name, file: c.attrs.file ?? here.file, outcome, seconds: secondsOf(c.attrs.time), attempts: 1 + reruns, message: failed?.attrs.message ?? '' });
  }
}

/** Each declared `<path>::<id>` line, keyed as the dialect names a case: pytest by its module, the others by the id's class. @param {string} dir @param {string} dialect */
function inventoryOf(dir, dialect) {
  /** @type {Map<string, string | null>} */
  const keys = new Map();
  let text = '';
  try {
    text = fs.readFileSync(path.join(dir, INVENTORY), 'utf8');
  } catch {}
  for (const line of text.split('\n').map((l) => l.trim())) {
    const at = line.indexOf('::');
    if (at <= 0) continue;
    const file = line.slice(0, at);
    const key = dialect === 'pytest' ? file.replace(/\.py$/, '').replaceAll('/', '.') : line.slice(at + 2).split('::')[0];
    // Two files under one key map neither: never a guess.
    keys.set(key, keys.has(key) && keys.get(key) !== file ? null : file);
  }
  return keys;
}

/** The longest declared key a case's class or suite name starts with, at a `.` or `$`. @param {Map<string, string | null>} keys @param {string[]} names */
function lookup(keys, names) {
  for (const n of names) {
    for (let end = n.length; end > 0; end = Math.max(n.lastIndexOf('.', end - 1), n.lastIndexOf('$', end - 1))) {
      const key = n.slice(0, end);
      if (keys.has(key)) return keys.get(key) ?? null;
    }
  }
  return null;
}

/** @param {string} reason */
const unavailable = (reason) => ({ state: 'unavailable', reason, reports: 0, totals: null, files: /** @type {FileResult[]} */ ([]), failures: [], unsupported: 0, retried: /** @type {number | null} */ (null), retriedCases: /** @type {{ file: string, name: string }[]} */ ([]) });

/**
 * The reports `keep` left in `dir`, read by the profile's dialect: a case's retries are one case, its last attempt the
 * outcome (a repeated case for pytest and Gradle, Gradle's flakyFailure and rerunFailure inside one); a case whose file
 * no report attribute and no inventory names is counted, never given a path.
 * @param {string} dir @param {Profile} profile @param {{ suite?: string | null }} [options]
 */
export function readJunit(dir, profile, { suite = null } = {}) {
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n !== INVENTORY).sort();
  } catch {}
  if (!names.length) return unavailable(`no report this run wrote matches ${profile.glob}`);
  /** @type {Case[]} */
  const all = [];
  for (const name of names) {
    try {
      // A retry is repeated in its own report: the same case in two reports is two runs of it, each counted.
      all.push(...merged(casesOf(path.join(dir, name)), profile.dialect));
    } catch (error) {
      return unavailable(`${name.slice(5)}: ${/** @type {Error} */ (error).message}`);
    }
  }
  const keys = inventoryOf(dir, profile.dialect);
  const pathOf = (/** @type {Case} */ c) => (c.file ? (path.isAbsolute(c.file) ? appRelative(c.file) : c.file.replace(/^\.\//, '')) : lookup(keys, [c.classname, c.suiteName]));
  const count = (/** @type {string} */ outcome) => all.filter((c) => c.outcome === outcome).length;
  const failures = all.filter((c) => c.outcome === 'failed').map((c) => ({ file: pathOf(c) ?? c.classname, name: c.name, message: c.message }));
  const measured = RERUN_DIALECTS.includes(profile.dialect);
  const again = measured ? all.filter((c) => c.attempts > 1 && c.outcome === 'passed') : [];
  const retriedCases = again.slice(0, RETRIED_NAMED).map((c) => ({ file: pathOf(c) ?? c.classname, name: c.name }));
  return { state: 'read', reason: null, reports: names.length, totals: { total: all.length, passed: count('passed'), failed: count('failed'), skipped: count('skipped') }, files: filesOf(all, pathOf, suite), failures, unsupported: all.filter((c) => !pathOf(c)).length, retried: measured ? again.length : null, retriedCases };
}

/** @param {string} file @returns {Case[]} */
function casesOf(file) {
  const root = parseXml(fs.readFileSync(file, 'utf8'));
  if (root.name !== 'testsuites' && root.name !== 'testsuite') throw new Error(`its root element is ${root.name}, not testsuites or testsuite`);
  /** @type {Case[]} */
  const out = [];
  collect({ name: '', attrs: {}, children: [root] }, { suiteName: '', file: null, component: null, target: null }, out);
  return out;
}

/** @param {Case[]} cases @param {string} dialect @returns {Case[]} */
function merged(cases, dialect) {
  /** @type {Map<string, Case>} */
  const byCase = new Map();
  cases.forEach((c, i) => {
    const key = dialect === 'jest-junit' ? String(i) : JSON.stringify([c.component, c.target, c.classname, c.name, c.file]);
    const before = byCase.get(key);
    byCase.set(key, before ? { ...c, attempts: before.attempts + c.attempts, seconds: added(before.seconds, c.seconds) } : c);
  });
  return [...byCase.values()];
}

/** @param {Case[]} all @param {(c: Case) => string | null} pathOf @param {string | null} suite */
function filesOf(all, pathOf, suite) {
  /** @type {Map<string, FileResult>} */
  const files = new Map();
  for (const c of all) {
    const p = pathOf(c);
    if (!p) continue;
    const id = JSON.stringify([p, c.component, c.target]);
    /** @type {FileResult} */
    const f = files.get(id) ?? { path: p, suite, component: c.component, target: c.target, status: 'passed', seconds: 0, tests: 0, tests_failed: 0, tests_skipped: 0 };
    f.tests += 1;
    f.seconds = added(f.seconds, c.seconds);
    if (c.outcome === 'failed') f.tests_failed += 1;
    if (c.outcome === 'skipped') f.tests_skipped += 1;
    files.set(id, f);
  }
  for (const f of files.values()) {
    f.status = f.tests_failed ? 'failed' : f.tests_skipped === f.tests ? 'skipped' : 'passed';
    if (f.seconds !== null) f.seconds = Math.round(f.seconds * 10) / 10;
  }
  return [...files.values()];
}

/** @param {string[]} argv @param {{ print?: (s: string) => void }} [io] */
function main(argv, { print = (s) => process.stdout.write(`${s}\n`) } = {}) {
  const { values } = parseArgs({ args: argv, options: { keep: { type: 'string' }, app: { type: 'string' }, since: { type: 'string' }, suite: { type: 'string' }, lanes: { type: 'string' } } });
  if (!values.keep || !values.app) {
    print('usage: junit.mjs --keep <report dir> --app <app dir> --since <epoch seconds> [--suite <RT_TEST_REPORT>] [--lanes <RT_TEST_LANES>]');
    return 64;
  }
  const since = Number(values.since ?? 0) * 1000;
  const sources = [{ name: 'suite', profile: profileOf(values.suite), from: values.app }, ...lanesOf(values.lanes || null).map((l) => ({ name: `lane-${l.name}`, profile: profileOf(l.report), from: '.' }))];
  for (const { name, profile, from } of sources) {
    if (!profile) continue;
    const { kept, stale } = keep(profile, { from, to: path.join(values.keep, 'junit', name), since });
    print(`== junit: ${name} kept ${kept} report${kept === 1 ? '' : 's'} matching ${profile.glob}${stale ? `, ${stale} older than the run left out` : ''}`);
  }
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
