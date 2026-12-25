// crapper: CRAP per function, CC² × (1 − coverage)³ + CC, from the coverage build's LCOV (#743). Never crapper's own
// coverage run (#551), and nothing written into the tree: it runs in a scratch root under ctx.tmp.
import fs from 'node:fs';
import path from 'node:path';

import { COVERAGE_SCOPE } from '../coverage.mjs';
import { parseEdn } from './edn.mjs';
import { SYSTEM_DIR } from './ratchet.mjs';
import { mergeLcov } from '../lcov.mjs';
import { product } from '../../lib/product.mjs';

export { mergeLcov, sourceOf } from '../lcov.mjs';

export const AFTER_TESTS = 'it scores each function by the LCOV the coverage build leaves';
export const FROM_PATH = ['crapper'];
/** @public the analysis classes it serves (#2589): run.mjs and declare.mjs read it through import(), which knip cannot follow */
export const CLASSES = Object.freeze([
  { class: 'coverage', metric: 'crap-over-30', unit: 'functions over CRAP 30', direction: 'lower' },
  { class: 'complexity', metric: 'crap-over-30', unit: 'functions over CRAP 30', direction: 'lower' },
]);

const BAR = 30;
export const RULE = `crap-over-${BAR}`;
/** tsconfig.json's scope, the one rt-tsc checks. */
const SYSTEM_SCOPE = Object.freeze({ include: ['**/*.{js,mjs,cjs,ts,mts}'], exclude: ['**/test/**', '**/fixtures/**', '**/coverage/**', '**/*.d.ts'] });
const PRODUCT_SCOPE = Object.freeze({
  include: COVERAGE_SCOPE.filter((a) => a.startsWith('--coverage.include=')).map((a) => a.slice('--coverage.include='.length)),
  exclude: COVERAGE_SCOPE.filter((a) => a.startsWith('--coverage.exclude=')).map((a) => a.slice('--coverage.exclude='.length)),
});
const TEST_FILE = /(?:^|\/)(?:tests?|specs?|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;
const SCRIPT = /\.(?:tsx|mts|cts|jsx|mjs|cjs|ts|js)$/;

const posix = (file) => file.split(path.sep).join('/');

function walk(dir, rel = '') {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const next = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) return e.name.startsWith('.') || e.name === 'node_modules' ? [] : walk(dir, next);
    return e.isFile() ? [next] : [];
  });
}

/** The folder the measured sources are under, and which paths in it are. @param {{ systemDir: string, appDir: string }} options */
function scopeOf({ systemDir, appDir }) {
  const own = systemDir === '.';
  const scope = own ? SYSTEM_SCOPE : PRODUCT_SCOPE;
  const inScope = (/** @type {string} */ rel) => scope.include.some((g) => path.matchesGlob(rel, g)) && !scope.exclude.some((g) => path.matchesGlob(rel, g)) && !TEST_FILE.test(rel);
  return { base: own ? '.' : appDir, inScope };
}

/**
 * @param {string} root @param {{ systemDir?: string, appDir?: string }} [options] @returns {string[]}
 */
export function measuredSources(root, { systemDir = SYSTEM_DIR, appDir = product().appDir } = {}) {
  const { base, inScope } = scopeOf({ systemDir, appDir });
  const dir = path.join(root, base);
  if (!fs.existsSync(dir)) return [];
  return walk(dir)
    .filter(inScope)
    .map((rel) => posix(path.join(base, rel)))
    .sort();
}

/**
 * What a coverage tool reads, a JavaScript manifest or a measured source (#2649): null where the repository has one, else
 * what it lacks, and those of `removed` that were one.
 * @public run.mjs reads it through import(), which knip cannot follow
 * @param {string} root @param {{ systemDir: string, appDir: string, removed: string[] }} options @returns {{ lacks: string, gone: string[] } | null}
 */
export function FROM_SOURCES(root, { systemDir, appDir, removed }) {
  const manifests = [...new Set(['package.json', path.posix.join(appDir, 'package.json')])];
  if (manifests.some((f) => fs.existsSync(path.join(root, f))) || measuredSources(root, { systemDir, appDir }).length) return null;
  const { base, inScope } = scopeOf({ systemDir, appDir });
  return {
    lacks: `the repository has no ${manifests.join(' or ')}, and no JavaScript or TypeScript source to measure in ${base === '.' ? 'the root' : base}`,
    gone: removed.filter((f) => manifests.includes(f) || inScope(path.posix.relative(base, f))),
  };
}

/**
 * The scratch root a coverage tool runs in (crapper here, mutator next): the measured files copied as real files at
 * their paths, and the lanes' LCOV merged into its `target/coverage/lcov.info`.
 * @param {{ root: string, tmp: string, files: string[], lcov: string[], appDir?: string }} options
 * @returns {{ dir: string, covered: number }}
 */
export function stage({ root, tmp, files, lcov, appDir = '.' }) {
  const dir = path.join(tmp, 'root');
  for (const rel of files) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.copyFileSync(path.join(root, rel), path.join(dir, rel));
  }
  const merged = mergeLcov(
    lcov.map((f) => fs.readFileSync(f, 'utf8')),
    new Set(files),
    appDir
  );
  fs.mkdirSync(path.join(dir, 'target/coverage'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'target/coverage/lcov.info'), merged.text);
  return { dir, covered: merged.files };
}

/** crapper's TypeScript module name for a file: `src/` and what precedes it dropped, the extension too, `/` as `.`. */
export function moduleOf(rel) {
  const at = rel.startsWith('src/') ? 4 : rel.includes('/src/') ? rel.indexOf('/src/') + 5 : 0;
  return rel.slice(at).replace(SCRIPT, '').replaceAll('/', '.');
}

/** The file an entry's namespace (`module` or `module.Class`) came from, or null when no one file is its module. */
export function fileOf(namespace, modules) {
  for (let ns = namespace; ns; ns = ns.includes('.') ? ns.slice(0, ns.lastIndexOf('.')) : '') {
    const files = modules.get(ns);
    if (files) return files.length === 1 ? files[0] : null;
  }
  return null;
}

const DEFINITIONS = [/\bfunction\s*\*?\s*([\w$]+)\s*\(/g, /(?:^|[^\w$])([\w$]+)\s*[:=]\s*(?:async\s+)?(?:function\b|\(|[\w$]+\s*=>)/g, /^\s*(?:(?:static|async|get|set|\*)\s*)*([\w$]+)\s*\([^)]*\)\s*\{/g];

/** @param {string} text @param {string} name @returns {number[]} a declaration's, a bound function's or a method's lines */
export function definedAt(text, name) {
  const defines = (line) => DEFINITIONS.some((def) => [...line.matchAll(def)].some((m) => m[1] === name));
  return text.split('\n').flatMap((line, i) => (defines(line) ? [i + 1] : []));
}

/** @param {string} root @returns {(file: string | null, name: string) => { line: number | null, lines?: number[] }} */
function locator(root) {
  const texts = new Map();
  return (file, name) => {
    if (!file) return { line: null };
    if (!texts.has(file)) texts.set(file, fs.readFileSync(path.join(root, file), 'utf8'));
    const lines = definedAt(texts.get(file), name);
    return lines.length === 1 ? { line: lines[0] } : { line: null, ...(lines.length ? { lines } : {}) };
  };
}

const KEYS = ['complexity', 'coverage', 'crap', 'name', 'namespace'];

/** `.metrics/crap.edn`'s entries; throws on any other shape, and on a function scored without coverage. */
export function crapEntries(text) {
  const data = /** @type {any} */ (parseEdn(text));
  if (data === null || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).join() !== 'entries' || !Array.isArray(data.entries)) {
    throw new Error('crap.edn is not {:entries [...]}');
  }
  return data.entries.map((e, i) => {
    const ok =
      e !== null &&
      typeof e === 'object' &&
      !Array.isArray(e) &&
      Object.keys(e).sort().join() === KEYS.join() &&
      typeof e.name === 'string' &&
      typeof e.namespace === 'string' &&
      Number.isInteger(e.complexity) &&
      e.complexity >= 0;
    if (!ok) throw new Error(`crap.edn entry ${i} is not {:name :namespace :complexity :coverage :crap}`);
    if (!Number.isFinite(e.crap) || !Number.isFinite(e.coverage)) throw new Error(`crap.edn entry ${i} (${e.namespace}/${e.name}) has no coverage: it was scored without the LCOV`);
    return { name: e.name, namespace: e.namespace, complexity: e.complexity, coverage: e.coverage, crap: e.crap };
  });
}

/** @param {{ root: string, tmp: string, lcov: string[], exec: Function }} ctx @param {{ systemDir?: string, appDir?: string }} [options] */
export async function run(ctx, { systemDir = SYSTEM_DIR, appDir = product().appDir } = {}) {
  if (!ctx.lcov.length) throw new Error('no LCOV given: crapper scores only a coverage build');
  const files = measuredSources(ctx.root, { systemDir, appDir });
  if (!files.length) throw new Error(`no source file in the measured scope under ${systemDir === '.' ? 'the root' : appDir}`);
  const { dir, covered } = stage({ root: ctx.root, tmp: ctx.tmp, files, lcov: ctx.lcov, appDir });
  if (!covered) throw new Error(`the LCOV names none of the ${files.length} measured files: every function would read 0% covered`);
  const out = await ctx.exec('crapper', ['--use-existing-coverage', '--root', dir, ...files], { cwd: dir });
  if (out.signal) throw new Error(`crapper was killed by ${out.signal}`);
  if (out.code !== 0) throw new Error(`crapper exited ${out.code}: ${`${out.stderr}\n${out.stdout}`.split('\n').find((l) => l.trim())?.trim() ?? 'it printed nothing'}`);
  const edn = path.join(dir, '.metrics/crap.edn');
  if (!fs.existsSync(edn)) throw new Error('crapper wrote no .metrics/crap.edn');
  const entries = crapEntries(fs.readFileSync(edn, 'utf8'));
  const modules = new Map();
  for (const rel of files) modules.set(moduleOf(rel), [...(modules.get(moduleOf(rel)) ?? []), rel]);
  const at = locator(ctx.root);
  let unmapped = 0;
  const findings = [];
  const functions = [];
  for (const e of entries) {
    const file = fileOf(e.namespace, modules);
    if (file === null) unmapped += 1;
    if (e.crap <= BAR) continue;
    findings.push({ rule: RULE, severity: 'warning', ...(file ? { file } : {}) });
    functions.push({ name: e.name, namespace: e.namespace, file, ...at(file, e.name), crap: e.crap });
  }
  const metrics = {
    functions: entries.length,
    crap_over_10: entries.filter((e) => e.crap > 10).length,
    crap_over_30: entries.filter((e) => e.crap > BAR).length,
    crap_max: entries.reduce((most, e) => Math.max(most, e.crap), 0),
    files: files.length,
    files_uncovered: files.length - covered,
  };
  const reason = unmapped ? `${unmapped} function${unmapped === 1 ? '' : 's'} counted with no file: no one measured file is ${unmapped === 1 ? 'its' : 'their'} module` : undefined;
  return { version: null, findings: findings.length ? findings : [{ rule: RULE, count: 0 }], metrics, functions, ...(reason ? { reason } : {}) };
}
