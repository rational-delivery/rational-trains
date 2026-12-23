#!/usr/bin/env node
// @ts-check
// node rational-trains/lib/seams/validate.mjs <declaration> [--tree <dir>]: the declaration against the envelope and its
// seam's table, one dry invocation of its adapter on a copy of <dir> (a one-file tree without it) in a temporary folder,
// in the environment it declares, and the result it writes against both; a product adapter (#1935) against
// adapter.schema.json alone. Exit 0 when all hold, 1 with every problem, 2 on a usage error.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMain } from '../../cloud-reviewer/lib/main.mjs';
import { readJson } from '../files.mjs';
import { servesMutation } from './mutation.mjs';

/** @typedef {Record<string, any>} Doc */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENVELOPE = 'envelope.schema.json';
const ADAPTER = 'adapter.schema.json';
const USAGE = 'usage: node rational-trains/lib/seams/validate.mjs <declaration> [--tree <dir>]';
const DRY_RUN_MS = 120_000;
/** As the stage's MAX_OUTPUT (ci/static/run.mjs), never spawnSync's 1 MiB. */
const DRY_RUN_OUTPUT = 256 * 1024 * 1024;
const ANSWERS = Object.freeze(['contract', 'seam', 'adapter', 'source', 'scope', 'component', 'target', 'environment', 'channel']);
const OWN = /^\.\.?\//;
const MODULE_HOST = path.join(HERE, '..', '..', 'ci', 'static', 'declare.mjs');
const SARIF_HOST = path.join(HERE, '..', '..', 'ci', 'static', 'sarif.mjs');
/** What every product adapter is given whatever it declares: where its tools are, its home, its temporary folder, its locale (#462). */
const BASE_ENV = Object.freeze(['PATH', 'HOME', 'TMPDIR', 'LANG']);

/** @param {unknown} error */
const why = (error) => (error instanceof Error ? error.message : String(error));
/** @type {Map<string, Doc>} */
const tables = new Map();
/** @param {string} name a file of this folder @returns {Doc} */
function tableOf(name) {
  if (!tables.has(name)) tables.set(name, readJson(path.join(HERE, path.basename(name))));
  return /** @type {Doc} */ (tables.get(name));
}

/** @type {Readonly<Record<string, Doc>>} */
export const STATES = Object.freeze(readJson(path.join(HERE, 'states.json')).states);
/** @type {readonly string[]} */
const SEAMS = tableOf(ENVELOPE).$defs.seam.enum;
/** The catalogue of the analysis classes (#2589). @type {readonly { id: string, measures: string, result: { kind: 'count' | 'figure', direction?: 'lower' | 'higher' } }[]} */
export const ANALYSIS_CLASSES = Object.freeze(tableOf('analysis-classes.json').classes);

/** @param {unknown} v @returns {string} */
const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
/** @param {unknown} v */
const shown = (v) => JSON.stringify(v);

/**
 * The part of JSON Schema the seam tables use: $ref (into $defs, here or in a sibling table), type, enum, const, pattern,
 * minLength, maxLength, minimum, minItems, required, properties, additionalProperties, items.
 * @param {unknown} value @param {Doc} s @param {string} file the table s is read from @param {string} at
 * @returns {string[]} one line per breach
 */
function check(value, s, file, at) {
  if (s.$ref) {
    const [other, pointer = ''] = String(s.$ref).split('#');
    const table = other || file;
    const target = pointer.split('/').filter(Boolean).reduce((node, key) => node[key], tableOf(table));
    return check(value, target, table, at);
  }
  const got = typeOf(value);
  const types = [s.type ?? []].flat();
  if (types.length && !types.some((t) => t === got || (t === 'number' && got === 'integer'))) return [`${at}: ${got}, not ${types.join(' or ')}`];
  if (s.enum && !s.enum.includes(value)) return [`${at}: ${shown(value)}, not one of ${s.enum.map(shown).join(', ')}`];
  if ('const' in s && value !== s.const) return [`${at}: ${shown(value)}, not ${shown(s.const)}`];
  return [...scalar(value, s, at), ...members(value, s, file, at), ...elements(value, s, file, at)];
}

/** @param {unknown} value @param {Doc} s @param {string} at @returns {string[]} */
function scalar(value, s, at) {
  if (typeof value === 'string' && value.length < (s.minLength ?? 0)) return [`${at}: shorter than ${s.minLength}`];
  if (typeof value === 'string' && value.length > (s.maxLength ?? Infinity)) return [`${at}: longer than ${s.maxLength}`];
  if (typeof value === 'string' && s.pattern && !new RegExp(s.pattern, 'u').test(value)) return [`${at}: ${shown(value)} does not match ${s.pattern}`]; // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- the pattern is a table of this folder, never a document's input
  if (typeof value === 'number' && value < (s.minimum ?? -Infinity)) return [`${at}: ${value} is below ${s.minimum}`];
  return [];
}

/** @param {unknown} value @param {Doc} s @param {string} file @param {string} at @returns {string[]} */
function members(value, s, file, at) {
  if (typeOf(value) !== 'object') return [];
  const o = /** @type {Doc} */ (value);
  /** @type {string[]} */
  const required = s.required ?? [];
  const missing = required.filter((k) => !Object.hasOwn(o, k)).map((k) => `${at}.${k}: missing`);
  return missing.concat(
    Object.entries(o).flatMap(([k, v]) => {
      const sub = Object.hasOwn(s.properties ?? {}, k) ? s.properties[k] : s.additionalProperties;
      if (sub === false) return [`${at}.${k}: not in the contract`];
      return sub && sub !== true ? check(v, sub, file, `${at}.${k}`) : [];
    }),
  );
}

/** @param {unknown} value @param {Doc} s @param {string} file @param {string} at @returns {string[]} */
function elements(value, s, file, at) {
  if (!Array.isArray(value)) return [];
  const short = value.length < (s.minItems ?? 0) ? [`${at}: fewer than ${s.minItems} items`] : [];
  return short.concat(s.items ? value.flatMap((v, i) => check(v, s.items, file, `${at}[${i}]`)) : []);
}

/** @param {unknown} doc @param {string} part the field its seam's table checks @param {string} def that table's definition @returns {string[]} */
function seamPart(doc, part, def) {
  const d = /** @type {Doc} */ (doc);
  if (typeOf(doc) !== 'object' || !SEAMS.includes(d.seam) || typeOf(d[part]) !== 'object') return [];
  return check(d[part], { $ref: `#/$defs/${def}` }, `${d.seam}.schema.json`, `$.${part}`);
}

/** @param {unknown} value @param {string} table a file of this folder @param {string} def its definition @returns {string[]} */
export const tableProblems = (value, table, def) => check(value, { $ref: `#/$defs/${def}` }, table, '$');

/** @param {unknown} doc @returns {string[]} its breaches of the envelope and of its seam's table, none when it holds */
export function declarationProblems(doc) {
  const own = check(doc, { $ref: '#/$defs/declaration' }, ENVELOPE, '$').concat(seamPart(doc, 'spec', 'declaration'));
  const d = /** @type {Doc} */ (doc);
  if (own.length) return own;
  const sarif = d.seam !== 'static' || (d.spec.format === 'sarif' ? d.invoke.profile === 'command' : !d.spec.sarif) ? [] : ['$.spec: the SARIF profile (format sarif, its spec.sarif) runs by the command profile alone'];
  // A factory adapter (spec.module) picks its own files.
  const sources = d.seam === 'static' && servesMutation(d.spec.classes) && !d.spec.sources && !d.spec.module ? ['$.spec.sources: missing, and a tool that serves mutation names the files it mutates (#2604)'] : [];
  if (d.invoke.profile !== 'module') return sarif.concat(sources);
  const one = d.invoke.argv.length === 1 && OWN.test(d.invoke.argv[0]) ? [] : ["$.invoke.argv: the module profile names one module, from the declaration's folder (./ or ../)"];
  return (d.seam === 'static' ? [] : [`$.invoke.profile: module, which only the static seam runs`]).concat(one, sarif, sources);
}

/**
 * A product adapter's breaches of adapter.schema.json, then of what the table cannot say: each manager it names declared,
 * each lockfile once (#1935). @param {unknown} doc @returns {string[]} none when it holds
 */
export function adapterProblems(doc) {
  const own = check(doc, { $ref: '#/$defs/adapter' }, ADAPTER, '$');
  if (own.length) return own;
  const d = /** @type {Doc} */ (doc);
  const undeclared = (/** @type {string} */ name, /** @type {string} */ at) => (Object.hasOwn(d.managers, name) ? [] : [`${at}: ${shown(name)}, not a manager the adapter declares`]);
  /** @type {string[]} */
  const files = d.lockfiles.map((/** @type {Doc} */ l) => l.file);
  return [
    ...d.lockfiles.flatMap((/** @type {Doc} */ l, /** @type {number} */ i) => undeclared(l.manager, `$.lockfiles[${i}].manager`)),
    ...undeclared(d.scripts, '$.scripts'),
    ...files.flatMap((f, i) => (files.indexOf(f) === i ? [] : [`$.lockfiles[${i}].file: ${shown(f)} is declared twice`])),
  ];
}

/** A declaration's own argv, its ./ and ../ arguments from its folder. @param {string} file the declaration's @param {Doc} decl @returns {string[]} */
export const ownArgv = (file, decl) => decl.invoke.argv.map((/** @type {string} */ a) => (OWN.test(a) ? path.resolve(path.dirname(file), a) : a));

/**
 * The command a declaration runs: its own argv; a module by ci/static/declare.mjs --module (#462), a SARIF analyser's
 * argv by ci/static/sarif.mjs, which reads its SARIF and answers in the envelope (#463).
 * @param {string} file the declaration's @param {Doc} decl @returns {string[]}
 */
export function argvOf(file, decl) {
  if (decl.seam === 'static' && decl.spec?.format === 'sarif') return [process.execPath, SARIF_HOST, '--declaration', path.resolve(file)];
  const argv = ownArgv(file, decl);
  return decl.invoke.profile === 'module' ? [process.execPath, MODULE_HOST, '--module', ...argv] : argv;
}

/**
 * A product adapter's whole environment (#462): BASE_ENV and its declared `env` as `from` has them, and each declared
 * secret as a handle, RT_SECRET_<name>, the file in `dir` that holds it, never its value; throws on a secret `from` lacks.
 * @param {{ env?: string[], secrets?: string[] }} invoke @param {{ dir: string, from?: NodeJS.ProcessEnv }} where
 * @returns {Record<string, string>}
 */
export function grantedEnv({ env = [], secrets = [] }, { dir, from = process.env }) {
  const names = [...BASE_ENV, ...env].filter((k) => !secrets.includes(k) && from[k] !== undefined);
  /** @type {Record<string, string>} */
  const out = Object.fromEntries(names.map((k) => [k, String(from[k])]));
  for (const name of secrets) {
    if (!from[name]) throw new Error(`its secret ${name} is not set where the factory runs it`);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, name), String(from[name]), { mode: 0o600 });
    out[`RT_SECRET_${name}`] = path.join(dir, name);
  }
  return out;
}

/** @param {unknown} doc @returns {string[]} its breaches of the envelope, of the state matrix and of its seam's table */
export function resultProblems(doc) {
  const own = check(doc, { $ref: '#/$defs/result' }, ENVELOPE, '$');
  const d = /** @type {Doc} */ (doc);
  if (typeOf(doc) !== 'object' || !Object.hasOwn(STATES, d.state)) return own;
  const state = STATES[d.state];
  const has = (/** @type {string} */ k) => Object.hasOwn(d, k);
  if (state.reason && !has('reason')) own.push(`$.reason: missing, and the state ${d.state} says why`);
  if (!state.executed && has('payload')) own.push(`$.payload: the state ${d.state} ran nothing, so it carries none`);
  if (state.executed && !has('payload')) own.push(`$.payload: missing, and the state ${d.state} carries the seam's`);
  return state.executed ? own.concat(seamPart(doc, 'payload', 'result')) : own;
}

/** @param {unknown} a @param {unknown} b @returns {boolean} */
function same(a, b) {
  if (typeOf(a) !== typeOf(b)) return false;
  if (a === null || typeof a !== 'object') return a === b;
  const [x, y] = /** @type {Doc[]} */ ([a, b]);
  return Object.keys({ ...x, ...y }).every((k) => same(x[k], y[k]));
}

/** @param {string} dir @param {string[]} args @returns {string} */
function git(dir, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const own = ['-c', 'user.name=seam validator', '-c', 'user.email=validator@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];
  const r = spawnSync('git', ['-C', dir, ...own, ...args], { encoding: 'utf8', env });
  if (r.status !== 0) throw new Error(`git ${args[0]}: ${(r.stderr || why(r.error)).trim()}`);
  return r.stdout.trim();
}

/** @param {string} work @param {string | undefined} tree @returns {{ commit: string, tree: string }} the tree as one commit of a fresh repository */
function sourceOf(work, tree) {
  // The link's target, never the link: git would commit in the checkout it points at (#1315).
  if (tree) fs.cpSync(fs.realpathSync(tree), work, { recursive: true, filter: (from) => path.basename(from) !== '.git' });
  else fs.mkdirSync(work);
  if (!tree) fs.writeFileSync(path.join(work, 'README.md'), "A one-file tree for a seam's dry run.\n");
  git(work, ['init', '-q']);
  git(work, ['add', '-A']);
  git(work, ['commit', '-q', '--allow-empty', '-m', 'the dry run']);
  const [commit, root] = git(work, ['rev-parse', 'HEAD', 'HEAD^{tree}']).split('\n');
  return { commit, tree: root };
}

/** @param {Doc} invocation @param {string} text the result file's text @returns {string[]} */
export function answered(invocation, text) {
  let result;
  try {
    result = JSON.parse(text);
  } catch (error) {
    return [`the result is not JSON: ${why(error)}`];
  }
  const own = resultProblems(result);
  if (typeOf(result) !== 'object') return own;
  const other = ANSWERS.filter((k) => Object.hasOwn(result, k) && !same(result[k], invocation[k]));
  const raw = typeof result.raw === 'string' && !fs.existsSync(path.join(invocation.report, result.raw)) ? [`$.raw: ${result.raw} is not in the report folder`] : [];
  return own.concat(other.map((k) => `$.${k}: ${shown(result[k])}, not the invocation's ${shown(invocation[k])}`), raw);
}

/** @param {string} file @param {Doc} decl a declaration that holds @param {string | undefined} tree @param {number} [ms] @returns {string[]} */
export function dryRun(file, decl, tree, ms = DRY_RUN_MS) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-seam-'));
  try {
    const [work, report, asked, answer] = ['tree', 'report', 'invocation.json', 'result.json'].map((name) => path.join(tmp, name));
    fs.mkdirSync(report);
    const { contract, seam, adapter } = decl;
    const invocation = { contract, kind: 'invocation', seam, adapter, source: sourceOf(work, tree), scope: { mode: 'full' }, component: null, target: null, environment: null, channel: null, dry: true, report };
    const own = check(invocation, { $ref: '#/$defs/invocation' }, ENVELOPE, '$invocation');
    if (own.length) return own;
    fs.writeFileSync(asked, `${JSON.stringify(invocation, null, 2)}\n`);
    const argv = argvOf(file, decl);
    const env = { ...grantedEnv(decl.invoke, { dir: path.join(tmp, 'secrets') }), RT_SEAM_INVOCATION: asked, RT_SEAM_RESULT: answer };
    const run = spawnSync(argv[0], argv.slice(1), { cwd: work, encoding: 'utf8', timeout: ms, env, stdio: ['ignore', 'ignore', 'pipe'], maxBuffer: DRY_RUN_OUTPUT });
    const timedOut = /** @type {NodeJS.ErrnoException | undefined} */ (run.error)?.code === 'ETIMEDOUT';
    const cut = timedOut ? `timed out after ${ms / 1000} s` : run.error ? why(run.error) : run.signal && `killed by ${run.signal}`;
    const wrote = fs.existsSync(answer);
    if (wrote && cut) return [`the adapter wrote a result but did not finish (${cut}): a run cut short holds nothing`];
    if (wrote) return answered(invocation, fs.readFileSync(answer, 'utf8'));
    return [`the adapter wrote no result to RT_SEAM_RESULT (${cut || `exit ${run.status ?? run.signal}: ${String(run.stderr).trim().split('\n').at(-1)}`})`];
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** @param {string[]} argv @returns {{ file?: string, tree?: string, wrong?: string }} */
function parsed(argv) {
  /** @type {{ file?: string, tree?: string }} */
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--tree' && argv[i + 1]) out.tree = argv[++i];
    else if (!argv[i].startsWith('-') && !out.file) out.file = argv[i];
    else return { wrong: `not understood: ${argv[i]}` };
  }
  if (!out.file) return { wrong: 'no declaration named' };
  if (!fs.existsSync(out.file)) return { wrong: `no declaration at ${out.file}` };
  return out.tree && !fs.statSync(out.tree, { throwIfNoEntry: false })?.isDirectory() ? { wrong: `no folder at ${out.tree}` } : out;
}

/** @param {string} file @param {string | undefined} tree @returns {string[]} */
function problemsOf(file, tree) {
  let decl;
  try {
    decl = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    return [`not JSON: ${why(error)}`];
  }
  if (decl?.kind === 'product-adapter') return adapterProblems(decl);
  const own = declarationProblems(decl);
  if (own.length) return own;
  try {
    return dryRun(file, decl, tree);
  } catch (error) {
    return [`the dry run did not start: ${why(error)}`];
  }
}

/** @param {string} file @returns {boolean} whether it declares a product adapter */
function adapterFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))?.kind === 'product-adapter';
  } catch {
    return false;
  }
}

/** @param {string[]} argv @returns {number} the exit code */
function main(argv) {
  const { file, tree, wrong } = parsed(argv);
  if (wrong || !file) {
    console.error(`${wrong}\n${USAGE}`);
    return 2;
  }
  const problems = problemsOf(file, tree);
  for (const problem of problems) console.error(`${file}: ${problem}`);
  if (!problems.length) console.log(`${file}: ${adapterFile(file) ? 'the product adapter holds adapter.schema.json' : 'the declaration, its dry run and the result it wrote hold the envelope'}`);
  return problems.length ? 1 : 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
