#!/usr/bin/env node
// node rational-trains/ci/static/registry.mjs --materialize --flag-context <file> --record <file.json>: RT_STATIC_ADAPTERS's
// files as the merge base has them, in the folder beside the record, which names their revision and digest, for
// cloud-test.sh's upload. Imported: the static seam's registry (#461), the system's adapters, then the product's.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { isMain } from '../../cloud-reviewer/lib/main.mjs';
import { readJson } from '../../lib/files.mjs';
import { answered, argvOf, declarationProblems, STATES } from '../../lib/seams/validate.mjs';
import { GATE_NAMES, isProductTool, loadSettings, NONE } from '../../lib/settings.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';

/** The merge base's copy of the product's adapters in the uploaded tree, and its record: cloud-test.sh writes both, gitignored. */
const TRUSTED_DIR = `${systemPrefix()}ci/static-adapters`;
export const TRUSTED_FILE = `${TRUSTED_DIR}.json`;
const USAGE = 'usage: node rational-trains/ci/static/registry.mjs --materialize --flag-context <file> --record <file.json>';
const DECLARATION = /^([a-z][a-z0-9-]*)\.json$/;
/** A doctor check's file: its id is an envelope name; any other .json there is refused, never passed over. */
const DOCTOR_FILE = /^([a-z0-9][a-z0-9._-]*)\.json$/;
const OWN = /^\.\.?\//;
/** Why a tool did not run, as its result records it apart from its reason (#2220): RT_STATIC_MISSING reads these two. */
export const NOT_RUN = Object.freeze({ timedOut: 'timed out', noResult: 'no result' });
/** A result file's cause, kept only on a tool that did not run. @param {Record<string, unknown>} data */
export const causeOf = (data) => (data.status === 'did not run' && Object.values(NOT_RUN).some((cause) => cause === data.cause) ? { cause: data.cause } : {});

/**
 * @typedef {{ file: string, at?: string, declaration?: Record<string, any>, refused?: string }} ProductAdapter
 * @typedef {{ commit: string, tree: string }} Source
 * @typedef {{ folder: string | null, revision: string | null, digest: string | null, source: Source | null, tampered: string | null, tools: Map<string, ProductAdapter>, shadows: string[], names: string[] }} Adapters
 * @typedef {(args: string[]) => Buffer} Git
 */

const why = (/** @type {any} */ error) => String(error?.stderr || error?.message || error).trim().split('\n')[0];
const gitIn = (/** @type {string} */ root) => /** @type {Git} */ ((args) => execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000, maxBuffer: 64 * 1024 * 1024 }));

/** RT_STATIC_ADAPTERS's folder; null for none or unset. @param {{ get: (key: string) => string | null | undefined }} [settings] */
function folderOf(settings = loadSettings()) {
  const value = settings.get('staticAdapters');
  return value && value !== NONE ? value.replace(/\/+$/, '') : null;
}

/** @param {Git} git @returns {Source | null} the commit a run goes up from, and its tree */
function sourceOf(git) {
  try {
    const [commit, tree] = git(['rev-parse', 'HEAD', 'HEAD^{tree}']).toString('utf8').trim().split('\n');
    return { commit, tree };
  } catch {
    return null;
  }
}

/** @param {string} folder @param {unknown} argv @returns {string[]} the repository paths a declaration's argv names from its folder */
const ownPaths = (folder, argv) =>
  (Array.isArray(argv) ? argv : [])
    .filter((a) => typeof a === 'string' && OWN.test(a))
    .map((a) => path.posix.normalize(`${folder}/${a}`))
    .filter((rel) => rel !== '.' && !rel.startsWith('..'));

/** @typedef {{ list: (rel: string) => string[], read: (file: string) => Buffer }} Reader */

/** @param {Git} git @param {string} rev @returns {Reader} */
const atRevision = (git, rev) => ({
  list: (rel) => git(['ls-tree', '-r', '-z', '--name-only', rev, '--', rel]).toString('utf8').split('\0').filter(Boolean),
  read: (file) => git(['cat-file', 'blob', `${rev}:${file}`]),
});

/** @param {Git} git @param {string} rev @param {string[]} files @returns {Set<string>} those of `files` git keeps executable (100755) at `rev` */
function executablesAt(git, rev, files) {
  const entries = files.length ? git(['ls-tree', '-r', '-z', rev, '--', ...files]).toString('utf8').split('\0') : [];
  const wanted = new Set(files);
  return new Set(entries.filter((e) => e.startsWith('100755 ')).map((e) => e.slice(e.indexOf('\t') + 1)).filter((f) => wanted.has(f)));
}

/** @param {string} root @returns {Reader} */
const inTree = (root) => ({
  list: (rel) => {
    const at = path.join(root, rel);
    const stat = fs.statSync(at, { throwIfNoEntry: false });
    if (!stat?.isDirectory()) return stat?.isFile() ? [rel] : [];
    const files = fs.readdirSync(at, { recursive: true, withFileTypes: true }).filter((d) => d.isFile());
    return files.map((d) => path.relative(root, path.join(d.parentPath, d.name)).split(path.sep).join('/'));
  },
  read: (file) => fs.readFileSync(path.join(root, file)),
});

/** The folder's files and each file its declarations' argv names from it, sorted, and one digest of them. @param {string} folder @param {Reader} reader */
function collect(folder, { list, read }) {
  const files = new Set(list(folder));
  for (const file of [...files].filter((f) => DECLARATION.test(path.posix.relative(folder, f)))) {
    let argv;
    try {
      argv = JSON.parse(read(file).toString('utf8'))?.invoke?.argv;
    } catch {
      // Not JSON: the registry refuses it, and it names nothing to run.
    }
    for (const rel of ownPaths(folder, argv)) if (list(rel).join('\0') === rel) files.add(rel);
  }
  const sorted = [...files].sort();
  return { files: sorted, digest: digestOf(sorted, read) };
}

/** @param {string[]} files sorted @param {(file: string) => Buffer} read @returns {string} */
function digestOf(files, read) {
  const hash = createHash('sha256');
  for (const file of files) hash.update(`${file}\0`).update(read(file)).update('\0');
  return `sha256:${hash.digest('hex')}`;
}

/**
 * The product's adapters as `rev` has them, in the folder beside `file` that is its name without .json, and their record
 * in `file`: the upload's TRUSTED_FILE. @param {{ folder: string | null, rev: string | null, file: string, git: Git, tested?: Source | null }} options
 */
export function materialize({ folder, rev, file, git, tested = null }) {
  let record = { version: 1, folder, revision: folder ? rev : null, tested };
  if (folder && !rev) record = { ...record, error: 'there is no merge base to read them at' };
  else if (folder && rev) {
    try {
      const reader = atRevision(git, rev);
      const { files, digest } = collect(folder, reader);
      const executable = executablesAt(git, rev, files);
      for (const one of files) {
        const to = path.join(file.replace(/\.json$/, ''), one);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.writeFileSync(to, reader.read(one));
        if (executable.has(one)) fs.chmodSync(to, 0o755);
      }
      record = { ...record, digest, files };
    } catch (error) {
      record = { ...record, error: `git could not read them at ${rev.slice(0, 8)} (${why(error)})` };
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

/** @param {string} tool @param {string} folder @param {string} base @returns {ProductAdapter} */
function declared(tool, folder, base) {
  const file = `${folder}/${tool}.json`;
  const at = path.join(base, file);
  let declaration;
  try {
    declaration = JSON.parse(fs.readFileSync(at, 'utf8'));
  } catch (error) {
    return { file, refused: `${file} cannot be read as JSON (${why(error)})` };
  }
  const problems = declarationProblems(declaration);
  if (!problems.length) {
    const { seam, spec, invoke } = declaration;
    if (seam !== 'static') problems.push(`$.seam: ${seam}, not static`);
    if (spec.tool !== tool) problems.push(`$.spec.tool: ${spec.tool}, not ${tool}, its file's name`);
    const outside = invoke.argv.find((/** @type {string} */ a) => OWN.test(a) && !ownPaths(folder, [a]).length);
    if (outside) problems.push(`$.invoke.argv: ${outside} is outside the repository`);
  }
  return problems.length ? { file, refused: `${file} does not hold the static seam's contract: ${problems.slice(0, 3).join('; ')}` } : { file, at, declaration };
}

/** @param {string} dir @returns {string[]} the tools whose declarations, <tool>.json, are in `dir` */
function namesIn(dir) {
  try {
    return fs.readdirSync(dir).flatMap((f) => DECLARATION.exec(f)?.[1] ?? []);
  } catch {
    return [];
  }
}

/**
 * Where a run reads the declarations (`base`; null: nowhere, `error` says why), which ones (`listed`), and what it records:
 * the cloud run's merge-base copy, which must hold its record's files and no other (a branch may commit files there, which
 * the upload carries) and match its digest, or a checkout's working tree.
 * @param {string} root @param {Record<string, any> | null} record @param {string} folder @param {Git} git
 */
function trustedOf(root, record, folder, git) {
  const none = { base: null, listed: [], tampered: false, revision: record?.revision ?? null, digest: record?.digest ?? null, source: record?.tested ?? null };
  if (!record) {
    if (!fs.existsSync(path.join(root, '.git'))) return { ...none, error: 'this run has no copy of them at the merge base, which cloud-test.sh puts in' };
    return { base: root, listed: namesIn(path.join(root, folder)), error: null, tampered: false, revision: null, digest: collect(folder, inTree(root)).digest, source: sourceOf(git) };
  }
  if (record.error) return { ...none, error: record.error };
  const base = path.join(root, TRUSTED_DIR);
  const files = Array.isArray(record.files) ? record.files.filter((f) => typeof f === 'string').sort() : [];
  if (inTree(base).list('.').sort().join('\0') !== files.join('\0')) return { ...none, error: `${TRUSTED_DIR}/ holds a file its record does not name, or lacks one it does: a branch never puts its own there`, tampered: true };
  if (digestOf(files, inTree(base).read) !== record.digest) return { ...none, error: `${TRUSTED_DIR}/ does not match its record's digest: a branch never puts its own there`, tampered: true };
  return { ...none, base, listed: files.flatMap((f) => (path.posix.dirname(f) === folder ? (DECLARATION.exec(path.posix.basename(f))?.[1] ?? []) : [])), error: null };
}

/**
 * The product's adapters, each a declaration (<tool>.json, a module's too: never imported here, #462), as this run runs them: a cloud
 * run's from the merge base's copy its launcher put in the tree (TRUSTED_FILE), a checkout's from the working tree. The
 * tree's names are read too: a shadow among them fails the run, and RT_GATES may name a tool the base has not got yet.
 * @param {{ root?: string, record?: Record<string, any> | null, folder?: string | null, git?: Git }} [options] @returns {Adapters}
 */
export function productAdapters({ root = productRoot(), record = readJson(path.join(root, TRUSTED_FILE), null), folder = record ? (record.folder ?? null) : folderOf(), git = gitIn(root) } = {}) {
  /** @type {Adapters} */
  const out = { folder, revision: null, digest: null, source: null, tampered: null, tools: new Map(), shadows: [], names: [] };
  if (!folder) return out;
  const { base, listed: declarations, error, tampered, ...recorded } = trustedOf(root, record, folder, git);
  Object.assign(out, recorded, { tampered: tampered ? error : null });
  out.names = [...new Set([...declarations, ...namesIn(path.join(root, folder))])].sort();
  for (const tool of out.names) {
    if (!isProductTool(tool)) out.shadows.push(tool);
    else if (declarations.includes(tool)) out.tools.set(tool, declared(tool, folder, /** @type {string} */ (base)));
    else if (error) out.tools.set(tool, { file: `${folder}/${tool}.json`, refused: error });
  }
  return out;
}

/**
 * A declaration `at` in the run's trusted copy (under `root`), as it lies in a scratch copy of that copy in `dir`, modes kept:
 * an adapter that writes beside itself (a Python import's __pycache__) never changes what the tamper check reads. A
 * checkout's declaration is its own. @param {string} at @param {string} root @param {string} dir @returns {string}
 */
export function scratchCopy(at, root, dir) {
  const trusted = path.join(root, TRUSTED_DIR);
  const rel = path.relative(trusted, at);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return at;
  fs.cpSync(trusted, dir, { recursive: true });
  return path.join(dir, rel);
}

/** A declaration's spec as the module contract's exports, which the stage reads alike. @param {Record<string, any>} declaration */
export function asExports({ enforcement, spec }) {
  const on = spec.applicable ?? {};
  return { LIMIT_MS: spec.limitMs, REPORT_ONLY: enforcement === 'report' ? 'its declaration says enforcement: report' : undefined, NOT_LOCAL: spec.module?.notLocal, SYSTEM_ONLY: on.systemOnly, FROM_ROOT: on.files, FROM_APP: on.packages, FROM_PATH: on.onPath, FROM_DIRS: on.dirs && (() => on.dirs) };
}

/** Why a tool has no adapter, in either place. @param {string} tool @param {{ folder: string | null } | null} [adapters] */
export const noAdapter = (tool, adapters = null) => `it has no adapter (${systemPrefix()}ci/static/${tool}.mjs${adapters?.folder ? `, nor ${adapters.folder}/${tool}.json at the merge base; a product's module runs only by its declaration` : ''})`;

/**
 * The first `drift` of `findings` counted as drift, the one that straddles it split, and each note as a drift finding of
 * its own, counting 0, since tally() keeps one note per finding. @param {Record<string, any>[]} findings @param {number} drift @param {string[]} notes
 */
function drifted(findings, drift, notes) {
  let left = drift;
  const out = [];
  for (const f of findings) {
    const n = f.count ?? 1;
    const d = Math.min(n, left);
    left -= d;
    if (d === 0) out.push(f);
    else if (d === n) out.push({ ...f, drift: true });
    else out.push({ ...f, count: d, drift: true }, { ...f, count: n - d });
  }
  const [{ rule, severity }] = findings;
  return [...out, ...(drift > 0 ? notes.map((note) => ({ rule, severity, count: 0, drift: true, note })) : [])];
}

/** @param {Record<string, any>} rules a static payload's @returns {Record<string, any>[]} its counts as findings, one a place and the rest in one, its drift and notes kept */
const findingsOf = (rules) =>
  Object.entries(rules).flatMap(([rule, r]) => {
    const placed = (r.places ?? []).slice(0, r.count).map((/** @type {string} */ p) => {
      const m = /^(.+?):(\d+)(?::\d+)?$/.exec(p);
      return { rule, severity: r.severity, file: m ? m[1] : p, ...(m ? { line: Number(m[2]) } : {}) };
    });
    const findings = [...placed, ...(r.count > placed.length || !placed.length ? [{ rule, severity: r.severity, count: r.count - placed.length }] : [])];
    return drifted(findings, Number.isInteger(r.drift) ? r.drift : 0, Array.isArray(r.notes) ? r.notes : []);
  });

/**
 * A declaration's invocation, written in `tmp`, and the command that answers it. @param {string} file
 * @param {{ seam: string, tmp: string, source: Source | null, report: string }} o
 */
function asked(file, { seam, tmp, source, report }) {
  if (!source) throw new Error('there is no commit to run it on');
  const declaration = JSON.parse(fs.readFileSync(file, 'utf8'));
  const [question, answer] = ['invocation.json', 'result.json'].map((name) => path.join(tmp, name));
  fs.rmSync(report, { recursive: true, force: true });
  fs.mkdirSync(report, { recursive: true });
  const invocation = { contract: 1, kind: 'invocation', seam, adapter: declaration.adapter, source, scope: { mode: 'full' }, component: null, target: null, environment: null, channel: null, dry: false, report };
  fs.writeFileSync(question, JSON.stringify(invocation));
  return { declaration, argv: argvOf(file, declaration), invocation, env: { RT_SEAM_INVOCATION: question, RT_SEAM_RESULT: answer }, answer };
}

/** The result written to `answer`, held to the contract; it throws where there is none or it breaks it. @param {Record<string, any>} invocation @param {string} answer @param {{ code: number | null, signal: string | null, stderr: string }} ran */
function answerOf(invocation, answer, ran) {
  if (!fs.existsSync(answer)) throw new Error(`it wrote no result to RT_SEAM_RESULT (exit ${ran.code ?? ran.signal}: ${ran.stderr.trim().split('\n').at(-1) ?? ''})`, { cause: NOT_RUN.noResult });
  const text = fs.readFileSync(answer, 'utf8');
  const problems = answered(invocation, text);
  if (problems.length) throw new Error(`its result does not hold the contract: ${problems.slice(0, 3).join('; ')}`);
  return JSON.parse(text);
}

/**
 * The product's doctor checks (#1506): `<folder>/doctor/<id>.json` in the working tree, the doctor running on this machine;
 * the static stage reads `<folder>/<tool>.json` alone, so it never reads one. @param {{ root: string, settings: { get: (key: string) => string | null | undefined } | null }} o
 * @returns {{ id: string, file: string, at: string, declaration?: Record<string, any>, refused?: string }[]}
 */
export function doctorDeclarations({ root, settings }) {
  const folder = settings ? folderOf(settings) : null;
  if (!folder) return [];
  let names;
  try {
    names = fs.readdirSync(path.join(root, folder, 'doctor')).filter((f) => f.endsWith('.json')).sort();
  } catch {
    return [];
  }
  return names.map((name) => {
    const id = DOCTOR_FILE.exec(name)?.[1] ?? name.slice(0, -'.json'.length);
    const file = `${folder}/doctor/${name}`;
    const at = path.join(root, file);
    if (!DOCTOR_FILE.test(name)) return { id, file, at, refused: 'its file name is not a name (lowercase letters, digits, dots, dashes and underscores, then .json)' };
    let declaration;
    try {
      declaration = JSON.parse(fs.readFileSync(at, 'utf8'));
    } catch (error) {
      return { id, file, at, refused: `it cannot be read as JSON (${why(error)})` };
    }
    const problems = declarationProblems(declaration);
    if (!problems.length && declaration.seam !== 'doctor') problems.push(`$.seam: ${declaration.seam}, not doctor`);
    return problems.length ? { id, file, at, refused: `it does not hold the doctor seam's contract: ${problems.slice(0, 3).join('; ')}` } : { id, file, at, declaration };
  });
}

/**
 * A doctor declaration's command run once by the command profile, as `run` starts it (its granted environment, its folder,
 * its limit), and its result held to the contract; it throws where that fails (#1506). @param {string} file
 * @param {{ run: (cmd: string, args: string[], o: { env: Record<string, string> }) => { code: number | null, signal: string | null, stderr: string }, tmp: string, source: Source | null }} o
 */
export function invokeDoctor(file, { run, tmp, source }) {
  const { argv: [cmd, ...args], invocation, env, answer } = asked(file, { seam: 'doctor', tmp, source, report: path.join(tmp, 'report') });
  return answerOf(invocation, answer, run(cmd, args, { env }));
}

/**
 * A declaration's command run on the tree, by the command profile, its result read as an adapter's run() returns it; it
 * throws where the result breaks the contract or ran nothing. `file` is the declaration's trusted copy, whose folder its
 * ./ and ../ arguments name; `report` the folder its raw artifact is kept in. @param {string} file
 * @param {{ exec: (cmd: string, args: string[], options: { env: Record<string, string> }) => Promise<{ code: number | null, signal: string | null, stderr: string }>, tmp: string, source: Source | null, report?: string }} ctx
 */
export async function invoke(file, { exec, tmp, source, report = path.join(tmp, 'report') }) {
  const { declaration, argv: [cmd, ...args], invocation, env, answer } = asked(file, { seam: 'static', tmp, source, report });
  const result = answerOf(invocation, answer, await exec(cmd, args, { env }));
  if (result.state === 'not-applicable') return { notApplicable: result.reason };
  if (!STATES[result.state].executed) throw new Error(`it says ${result.state}: ${result.reason ?? 'no reason given'}`);
  // #463: a SARIF run's failed is its invocation's, never the ratchet's judgement, so it stays a state of its own.
  const failed = result.state === 'failed' && declaration.spec.format === 'sarif' ? { state: 'failed', reason: result.reason ?? 'its invocation did not succeed' } : {};
  return { version: result.tool.version, findings: findingsOf(result.payload.rules), metrics: result.payload.metrics, ...failed };
}

/**
 * What fails the static verdict for the registry's sake: a shadow, and an RT_GATES name that is no gate, and no tool with
 * an adapter or a baseline (`listed`), so nothing would run under it.
 * @param {Adapters} adapters @param {string | null} gates @param {readonly string[]} [listed] @returns {{ tool: string, reason: string }[]}
 */
export function registryProblems({ folder, shadows, names, tampered = null }, gates, listed = []) {
  const known = new Set([...Object.values(GATE_NAMES).flat(), ...names, ...listed]);
  const unknown = gates == null || gates === NONE ? [] : gates.split(' ').filter((name) => !known.has(name));
  return [
    ...(tampered ? [{ tool: String(folder), reason: tampered }] : []),
    ...shadows.map((tool) => ({ tool, reason: `${folder}/${tool}.json takes a name no product's tool may (rt-*, a gate's, a system check's, the copy check's or the taboo gate's): the system's own runs, and the run fails until it is renamed` })),
    ...unknown.map((tool) => ({ tool, reason: `RT_GATES names ${tool}, which is no gate, and no tool has an adapter or a baseline of that name: not the system's (${systemPrefix()}ci/static/)${folder ? `, nor the product's (${folder}/)` : ''}` })),
  ];
}

/**
 * What the verdict records of the product's adapters, apart from the tested commit, and the count of what it refused.
 * @param {Adapters} adapters @param {number} refused
 */
export const recordOf = ({ folder, revision, digest, names }, refused) => ({ record: folder ? { adapters: { folder, revision, digest, tools: names } } : {}, counts: refused ? { registry: refused } : {} });

/** @param {string[]} argv @returns {number} the exit code */
function main(argv) {
  const at = (/** @type {string} */ name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const [context, file] = [at('--flag-context'), at('--record')];
  if (argv[0] !== '--materialize' || !context || !file?.endsWith('.json') || argv.length !== 5) {
    console.error(USAGE);
    return 2;
  }
  const git = gitIn(productRoot());
  const record = materialize({ folder: folderOf(), rev: readJson(context, null)?.base?.mergeBase ?? null, file, git, tested: sourceOf(git) });
  if (record.folder) console.log(record.error ? `== static adapters: ${record.folder}: ${record.error}: each reads as did not run` : `== static adapters: ${record.folder} at ${String(record.revision).slice(0, 8)}, ${record.files.length} file${record.files.length === 1 ? '' : 's'}, ${record.digest}`);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
