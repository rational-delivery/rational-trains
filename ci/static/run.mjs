#!/usr/bin/env node
// node rational-trains/ci/static/run.mjs [--report <dir>] [--after-tests] [<tool> ...] | --explicit-limit | --night-mutation: every not-off tool of the baseline
// folders, each in its own process, its result in <report>/static/<tool>.json; the verdict is ratchet.mjs's. A tool whose
// adapter exports AFTER_TESTS runs only in the --after-tests pass, which run-tests.sh starts once the tests have ended.
// The adapter's contract (run(ctx), its { notApplicable } return, FROM_APP, FROM_ROOT, FROM_SOURCES, FROM_PATH, FROM_DIRS, SYSTEM_ONLY, REPORT_ONLY, NOT_LOCAL, AFTER_TESTS, LIMIT_MS, CLASSES): docs/designs/static-analysis.md.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { CLASS_TOOLS_FILE, classRecord } from './classes.mjs';
import { isExcess } from './excess.mjs';
import { lcovFiles } from '../lcov.mjs';
import { onPath } from './on-path.mjs';
import { CLASSES_OFF, modeUnder } from './policy.mjs';
import { BASELINE_DIRS, CONTEXT_FILE, NOT_INSTALLED, ROOT, SYSTEM_DIR, baselineFile, listTools, newOf, readBaseline, readContextFile } from './ratchet.mjs';
import { NOT_RUN, SCOPE, asExports, boundsMutation, configDigest, declared, invoke, mutationRun, noAdapter, productAdapters, scopeAsked, scratchCopy } from './registry.mjs';
import { readJson } from '../../lib/files.mjs';
import { product, productFact } from '../../lib/product.mjs';
import { checksOf } from '../../lib/seams/checks.mjs';
import { isMetric, servesMutation } from '../../lib/seams/mutation.mjs';
import { grantedEnv } from '../../lib/seams/validate.mjs';
import { NOT_GATED, REGISTRY, gateOn, loadSettings } from '../../lib/settings.mjs';
import { copyPrefix, inCopy, systemPrefix } from '../../lib/system-root.mjs';

export { lcovFiles } from '../lcov.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SELF = fileURLToPath(import.meta.url);
const RT = systemPrefix();
/** The most an adapter may set as its own limit: below the stage's `timeout` in run-tests.sh, so the tool is killed first. */
export const MAX_LIMIT_MS = 600_000;
/** The most RT_STATIC_LIMIT_MS may set, as lib/settings.mjs reads it. */
const SETTING_MAX_MS = 300_000;
/** A tool's limit unless its adapter sets its own: RT_STATIC_LIMIT_MS. */
export const LIMIT_MS = (() => {
  const ms = Number(loadSettings().get('staticLimitMs'));
  if (!Number.isInteger(ms) || ms <= 0 || ms > SETTING_MAX_MS) throw new Error(`RT_STATIC_LIMIT_MS is not set, or is not a whole number of milliseconds from 1 to ${SETTING_MAX_MS}: ${RT}settings.defaults.conf holds its default`);
  return ms;
})();
/** The cores the limits above were set for: RT_TEST_MACHINE's E2_HIGHCPU_32 (#2220). */
export const REFERENCE_CORES = 32;
/** The most a slow machine stretches them. */
export const MAX_SCALE = 4;
/** The stage's `timeout` in run-tests.sh at a scale of 1: above MAX_LIMIT_MS, so a tool is stopped by its own timer first. */
export const STAGE_MS = 630_000;
/** The most the stage has on any machine: the first pass stays inside the shortest build's 1800 s; run-tests.sh gives the second what is left (#2810). */
export const MAX_STAGE_MS = 1_320_000;
/** What the stage keeps past its longest tool, which its own timer stops first. */
const STAGE_MARGIN_MS = 30_000;

/** @param {number} [cores] */
export const scaleOf = (cores = os.availableParallelism()) => Math.min(MAX_SCALE, Math.max(1, REFERENCE_CORES / Math.max(1, cores)));

/** @param {number} scale */
const stageMsAt = (scale) => Math.min(MAX_STAGE_MS, STAGE_MS * scale);

/**
 * RT_STATIC_LIMIT_MS set above the system's level is kept as set, its default's value included (#2220).
 * @param {{ settings?: { get: (key: string) => string | null, sourceOf: (key: string) => { level: string } | null }, cores?: number }} [options]
 */
export function stageLimits({ settings = loadSettings(), cores } = {}) {
  const scale = scaleOf(cores);
  const explicit = settings.sourceOf('staticLimitMs')?.level !== 'system';
  const ms = Number(settings.get('staticLimitMs'));
  return { scale, explicit, limitMs: explicit ? ms : Math.round(ms * scale), stageSeconds: Math.ceil(stageMsAt(scale) / 1000) };
}

/**
 * Tools run at once here: half the cores the machine's load leaves free (other lanes, a dev server), at least 1.
 * @param {number} [cores] @param {number} [load] the 1-minute load average @returns {number}
 */
export function concurrencyOf(cores = os.availableParallelism(), load = os.loadavg()[0]) {
  return Math.max(1, Math.floor((cores - Math.max(0, load || 0)) / 2));
}

/** In an adapter's tmp, the process groups it starts apart from its own, one per line: its stop kills them too (rt#823). */
export const GROUPS = 'groups';
/** A name every process an adapter starts inherits, one per run so a nested stage keeps the outer's: on Linux its stop kills whatever still carries it. */
const RUN_MARK = 'STATIC_RUN_MARK';
/** Places kept per rule in a result; the count is always whole. */
export const MAX_PLACES = 500;
/** A description's characters, and descriptions kept per tool (#751). */
export const DESCRIPTION_MAX = 200;
export const MAX_DESCRIPTIONS = 200;
/** A drift finding's note: a package, its version and an advisory's id, never a tool's words. */
const NOTE = /^@?[\w.-]+(?:\/[\w.-]+)?@[\w.+-]+ [\w.:-]+$/;
/** What one command may write before the adapter is stopped: a tool's JSON over a whole app is tens of MB. */
const MAX_OUTPUT = 256 * 1024 * 1024;
const REASON_MAX = 600;
export const SYSTEM_ONLY_REASON = "the system's own code is measured in its own repository";
export const NO_COVERAGE = 'no coverage on this run';

const CUT_MARK = ' [cut]';
const why = (error) => String(error?.message ?? error).trim().slice(0, REASON_MAX) || 'no reason given';
const posix = (file) => String(file).split(path.sep).join('/');

export function relTo(root, file) {
  const text = String(file);
  if (!path.isAbsolute(text)) return posix(path.normalize(text)).replace(/^\.\//, '');
  const rel = path.relative(root, text);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? posix(rel) : posix(text);
}

/** The findings an adapter returned as counts per rule with places; throws on a non-finding, never a quiet zero. */
export function tally(findings, { root = ROOT } = {}) {
  if (!Array.isArray(findings)) throw new Error('the adapter returned no findings array');
  const rules = new Map();
  findings.forEach((f, i) => {
    if (f === null || typeof f !== 'object') throw new Error(`finding ${i} is not an object`);
    const rule = typeof f.rule === 'string' ? f.rule.trim() : '';
    if (!rule) throw new Error(`finding ${i} names no rule`);
    const n = f.count === undefined ? 1 : f.count;
    if (!Number.isInteger(n) || n < 0) throw new Error(`finding ${i} (${rule}) has count ${JSON.stringify(f.count)}: a whole number, 0 or more`);
    const entry = rules.get(rule) ?? { count: 0, severity: null, places: [], drift: 0, notes: new Set(), described: [] };
    entry.count += n;
    if (f.drift === true) entry.drift += n;
    if (f.drift === true && typeof f.note === 'string' && NOTE.test(f.note)) entry.notes.add(f.note);
    if (entry.severity === null && typeof f.severity === 'string' && f.severity.trim()) entry.severity = f.severity.trim();
    const place = typeof f.file === 'string' && f.file ? { file: relTo(root, f.file), line: Number.isInteger(f.line) && f.line > 0 ? f.line : null } : null;
    if (place) entry.places.push(place);
    const text = typeof f.description === 'string' ? f.description.replace(/[\s\p{Cc}]+/gu, ' ').trim() : '';
    if (text) entry.described.push({ ...(place ?? { file: '', line: null }), text: text.length > DESCRIPTION_MAX ? `${text.slice(0, DESCRIPTION_MAX - CUT_MARK.length)}${CUT_MARK}` : text });
    rules.set(rule, entry);
  });
  const out = {};
  let total = 0;
  let room = MAX_DESCRIPTIONS;
  const byPlace = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : (a.line ?? 0) - (b.line ?? 0));
  const shown = (p) => (p.line ? `${p.file}:${p.line}` : p.file || null);
  for (const rule of [...rules.keys()].sort()) {
    const entry = rules.get(rule);
    if (!isExcess(rule)) total += entry.count;
    const places = entry.places.sort(byPlace).map(shown);
    const described = entry.described.sort(byPlace).map((d) => ({ place: shown(d), text: d.text }));
    const kept = described.slice(0, room);
    room -= kept.length;
    // Object.defineProperty, so a rule called "__proto__" is a key like any other.
    Object.defineProperty(out, rule, {
      value: {
        count: entry.count,
        severity: entry.severity,
        places: places.slice(0, MAX_PLACES),
        ...(places.length > MAX_PLACES ? { placesCut: places.length - MAX_PLACES } : {}),
        ...(entry.drift ? { drift: entry.drift, notes: [...entry.notes].sort().slice(0, MAX_PLACES) } : {}),
        ...(kept.length ? { descriptions: kept } : {}),
        ...(described.length > kept.length ? { descriptionsCut: described.length - kept.length } : {}),
      },
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return { rules: out, total };
}

/** Kept whole, never cut: 0b and the release name it (#1430). */
function scored(f, i) {
  if (f === null || typeof f !== 'object' || typeof f.name !== 'string' || typeof f.namespace !== 'string' || !Number.isFinite(f.crap)) throw new Error(`function ${i} is not { name, namespace, crap }`);
  const lines = Array.isArray(f.lines) ? f.lines.filter((n) => Number.isInteger(n) && n > 0) : [];
  return { name: f.name, namespace: f.namespace, file: typeof f.file === 'string' && f.file ? f.file : null, line: Number.isInteger(f.line) && f.line > 0 ? f.line : null, ...(lines.length > 1 ? { lines } : {}), crap: f.crap };
}

export function shape(raw, { root = ROOT, copy = copyPrefix() } = {}) {
  if (raw === null || typeof raw !== 'object') throw new Error('the adapter returned nothing');
  const metrics = {};
  for (const [name, value] of Object.entries(raw.metrics ?? {})) {
    if (!isMetric(name, value)) throw new Error(`metric "${name}" is ${JSON.stringify(value)}: a number`);
    Object.defineProperty(metrics, name, { value, enumerable: true, writable: true, configurable: true });
  }
  const version = raw.version === undefined || raw.version === null || raw.version === '' ? null : String(raw.version).trim();
  const findings = Array.isArray(raw.findings) ? raw.findings.filter((f) => typeof f?.file !== 'string' || !inCopy(relTo(root, f.file), copy)) : raw.findings;
  const left = Array.isArray(raw.findings) ? raw.findings.length - findings.length : 0;
  const said = [typeof raw.reason === 'string' ? raw.reason.trim() : '', left ? `${left} finding${left === 1 ? '' : 's'} in ${copy}, the system's copy, left out: it is measured in its own repository` : ''];
  const reason = said.filter(Boolean).join('; ').slice(0, REASON_MAX) || null;
  return { version, ...tally(findings, { root }), metrics, ...(Array.isArray(raw.functions) ? { functions: raw.functions.map(scored) } : {}), ...(reason ? { reason } : {}) };
}

export function context({ tool, root, tmp, lcov = [], reportDir = null, limitMs = null }) {
  const exec = (cmd, args = [], { cwd = '.', env = {}, input = null } = {}) =>
    new Promise((resolve, reject) => {
      const child = spawn(cmd, args, { cwd: path.resolve(root, cwd), env: { ...process.env, ...env }, stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
      const out = [];
      const err = [];
      let size = 0;
      let over = false;
      const take = (list) => (chunk) => {
        size += chunk.length;
        if (size > MAX_OUTPUT) {
          over = true;
          child.kill('SIGKILL');
        } else list.push(chunk);
      };
      child.stdout.on('data', take(out));
      child.stderr.on('data', take(err));
      child.on('error', (/** @type {NodeJS.ErrnoException} */ error) => reject(new Error(`${cmd} cannot be started (${error.code ?? error.message})`)));
      child.on('close', (code, signal) => {
        if (over) reject(new Error(`${cmd} wrote more than ${MAX_OUTPUT / 1024 / 1024} MB`));
        else resolve({ code, signal, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') });
      });
      if (input !== null) {
        // A command that does not read its input closes the pipe: that is its exit code's business, not a crash here.
        child.stdin.on('error', () => {});
        child.stdin.end(input);
      }
    });
  const npmVersion = (pkg, { from = product().appDir } = {}) => JSON.parse(fs.readFileSync(path.join(root, from, 'node_modules', pkg, 'package.json'), 'utf8')).version;
  const appBin = (name, { from = product().appDir } = {}) => path.join(root, from, 'node_modules', '.bin', name);
  return { tool, root, tmp, lcov, reportDir, limitMs, exec, npmVersion, appBin, rel: (file) => relTo(root, file) };
}

/** Beside `notApplicable`: nothing was due on this run, so its classes wait for no reading (#2589). @param {{ notDue?: unknown }} run */
const notDue = (run) => (run.notDue === true ? { notDue: true } : {});

async function child({ tool, staticDir, root, tmp, out, lcov, declaration, source, scope, rawDir, reportDir, limitMs }) {
  let written;
  try {
    const ctx = context({ tool, root, tmp, lcov, reportDir, limitMs: Number(limitMs) || null });
    const adapter = declaration ? null : await import(pathToFileURL(path.join(staticDir, `${tool}.mjs`)).href);
    if (adapter && typeof adapter.run !== 'function') throw new Error(`${RT}ci/static/${tool}.mjs exports no run(ctx)`);
    const raw = adapter ? await adapter.run(ctx) : await invoke(declaration, { exec: ctx.exec, tmp, source, report: rawDir ?? undefined, scope });
    // An adapter that finds nothing of its kind on this run says so (mutator: no source file changed, #744).
    written = typeof raw?.notApplicable === 'string' && raw.notApplicable.trim() ? { ok: false, notApplicable: true, reason: why(raw.notApplicable), ...notDue(raw) } : { ok: true, ...shape(raw, { root }), ...(raw.state === 'failed' ? { state: 'failed' } : {}) };
  } catch (error) {
    written = { ok: false, reason: error?.code === 'ERR_MODULE_NOT_FOUND' && !declaration && !fs.existsSync(path.join(staticDir, `${tool}.mjs`)) ? noAdapter(tool) : why(error), ...(error?.cause === NOT_RUN.noResult ? { cause: NOT_RUN.noResult } : {}) };
  }
  fs.writeFileSync(out, JSON.stringify(written));
  return written.ok ? 0 : 1;
}

/**
 * A tool's adapter as `{ file, adapter }`: the product's declaration read as the module contract's exports (#461), else
 * ci/static/<tool>.mjs; null where there is neither.
 * @param {string} tool @param {{ staticDir?: string, adapters?: import('./registry.mjs').Adapters | null }} [options]
 * @returns {Promise<{ file: string, adapter: Record<string, any> } | null>}
 */
async function exportsOf(tool, { staticDir = HERE, adapters = null } = {}) {
  const own = adapters?.tools.get(tool);
  if (own) return { file: own.file, adapter: own.declaration ? asExports(own.declaration) : {} };
  const file = path.join(staticDir, `${tool}.mjs`);
  return fs.existsSync(file) ? { file: `${RT}ci/static/${tool}.mjs`, adapter: await import(pathToFileURL(file).href) } : null;
}

/** A tool's time limit, its adapter's LIMIT_MS times `scale`, inside the stage's, or `fallback`; throws on one the stage cannot use, never replacing it. */
export async function limitOf(tool, { staticDir = HERE, fallback = LIMIT_MS, adapters = null, scale = 1 } = {}) {
  const found = await exportsOf(tool, { staticDir, adapters });
  if (found?.adapter.LIMIT_MS === undefined) return fallback;
  const ms = found.adapter.LIMIT_MS;
  if (!Number.isInteger(ms) || ms <= 0 || ms > MAX_LIMIT_MS) {
    throw new Error(`${found.file} sets LIMIT_MS ${JSON.stringify(ms)}: a whole number of milliseconds, above 0 and at most ${MAX_LIMIT_MS}`);
  }
  return Math.min(Math.round(ms * scale), Math.floor(stageMsAt(scale)) - STAGE_MARGIN_MS);
}

/**
 * What an adapter says of itself: REPORT_ONLY, NOT_LOCAL and AFTER_TESTS, each its reason or null; throws on one that is not a reason.
 * @param {string} tool @param {{ staticDir?: string, adapters?: import('./registry.mjs').Adapters | null }} [options] @returns {Promise<{ reportOnly: string | null, notLocal: string | null, afterTests: string | null }>}
 */
export async function declaredBy(tool, { staticDir = HERE, adapters = null } = {}) {
  const found = await exportsOf(tool, { staticDir, adapters });
  if (!found) return { reportOnly: null, notLocal: null, afterTests: null };
  const reason = (name) => {
    if (found.adapter[name] === undefined) return null;
    if (typeof found.adapter[name] !== 'string' || !found.adapter[name].trim()) throw new Error(`${found.file} sets ${name} to something that is not a reason`);
    return found.adapter[name].trim();
  };
  return { reportOnly: reason('REPORT_ONLY'), notLocal: reason('NOT_LOCAL'), afterTests: reason('AFTER_TESTS') };
}

/** Whether a tool waits for the tests (AFTER_TESTS); one that declares it wrongly runs in the first pass, which says why. */
export const waitsForTests = (tool, { staticDir = HERE, adapters = null } = {}) =>
  declaredBy(tool, { staticDir, adapters }).then(
    (declared) => declared.afterTests !== null,
    () => false
  );

/** What an adapter's FROM_SOURCES finds lacking, in words, and which of it the branch removed. @param {Record<string, any>} adapter @param {string} root @param {{ systemDir: string, appDir: string, removed: string[] | null }} o @returns {{ lacks: string, gone: string[] }} */
const lackedBy = (adapter, root, { removed, ...o }) => adapter.FROM_SOURCES?.(root, { ...o, removed: removed ?? [] }) ?? { lacks: '', gone: [] };

/** What an adapter needs of the tree asked about, by that tree's settings, which may not be this checkout's (#2659). @param {Record<string, any>} adapter @param {{ root: string, appDir: string, fact: (key: string) => string | null }} tree */
const fromRoot = (adapter, tree) => adapter.fromRootOf?.(tree) ?? adapter.FROM_ROOT ?? [];

/**
 * Why a tool does not apply (SYSTEM_ONLY where the system is not the root, a FROM_APP package the app lacks, a FROM_ROOT file or the FROM_SOURCES the repository lacks), or null.
 * One of those files the branch removed throws: that tool did not run, never a gate switched off by deleting its config.
 * @param {string} tool @param {{ root?: string, staticDir?: string, appDir?: string, removed?: string[] | null, systemDir?: string, adapters?: import('./registry.mjs').Adapters | null, fact?: (key: string) => string | null }} [options]
 * @returns {Promise<string | null>}
 */
export async function notApplicable(tool, { root = ROOT, staticDir = HERE, appDir = product().appDir, removed = null, systemDir = SYSTEM_DIR, adapters = null, fact = productFact } = {}) {
  const found = await exportsOf(tool, { staticDir, adapters });
  if (!found) return null;
  const { file, adapter } = found;
  if (adapter.SYSTEM_ONLY !== undefined && typeof adapter.SYSTEM_ONLY !== 'boolean') throw new Error(`${file} sets SYSTEM_ONLY to something that is not true or false`);
  if (adapter.SYSTEM_ONLY && systemDir !== '.') return SYSTEM_ONLY_REASON;
  const needs = adapter.FROM_APP ?? [];
  const files = fromRoot(adapter, { root, appDir, fact });
  const names = (list) => Array.isArray(list) && list.every((p) => typeof p === 'string' && p);
  if (!names(needs)) throw new Error(`${file} sets FROM_APP to something that is not a list of package names`);
  if (!Array.isArray(files) || !files.every((f) => [f].flat().length && names([f].flat()))) throw new Error(`${file} sets FROM_ROOT to something that is not a list of paths (each a path, or a list of paths one of which will do)`);
  const app = path.join(root, appDir);
  const manifest = path.join(app, 'package.json');
  const pkg = fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, 'utf8')) : {};
  const declared = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies };
  const missing = needs.filter((p) => !Object.hasOwn(declared, p) && !fs.existsSync(path.join(app, 'node_modules', p, 'package.json')));
  const absent = files.map((f) => [f].flat()).filter((any) => !any.some((f) => fs.existsSync(path.join(root, f))));
  const sources = lackedBy(adapter, root, { systemDir, appDir, removed });
  const gone = [...absent.flat().filter((f) => removed?.includes(f)), ...sources.gone];
  if (gone.length) throw new Error(`this branch removed ${gone.join(', ')}, which ${tool} cannot run without`);
  const reasons = [missing.length ? `the app (${appDir}) does not install ${missing.join(', ')}` : '', absent.length ? `the repository has no ${absent.map((any) => any.join(' or ')).join(', no ')}` : '', sources.lacks];
  return reasons.filter(Boolean).join('; ') || null;
}

/**
 * What a tool runs from this machine and does not find here (#745): its FROM_PATH commands not on the PATH, its FROM_DIRS
 * folders not there; null when nothing is missing. @param {string} tool
 * @param {{ staticDir?: string, has?: (bin: string) => boolean, env?: Record<string, string | undefined>, adapters?: import('./registry.mjs').Adapters | null }} [options] @returns {Promise<string | null>}
 */
export async function notInstalled(tool, { staticDir = HERE, has = onPath, env = process.env, adapters = null } = {}) {
  const found = await exportsOf(tool, { staticDir, adapters });
  if (!found) return null;
  const { file, adapter } = found;
  const bins = adapter.FROM_PATH ?? [];
  if (!Array.isArray(bins) || !bins.every((b) => typeof b === 'string' && b)) throw new Error(`${file} sets FROM_PATH to something that is not a list of commands`);
  if (adapter.FROM_DIRS !== undefined && typeof adapter.FROM_DIRS !== 'function') throw new Error(`${file} sets FROM_DIRS to something that is not a function of the environment`);
  const dirs = adapter.FROM_DIRS?.(env) ?? [];
  if (!Array.isArray(dirs) || !dirs.every((d) => typeof d === 'string' && d)) throw new Error(`${file}'s FROM_DIRS returns something that is not a list of folders`);
  const missing = [...bins.filter((bin) => !has(bin)), ...dirs.filter((dir) => !fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory())];
  return missing.length ? missing.join(', ') : null;
}

/** The app's lint and type check as class tools, by their own names (#460). @param {{ name: string, run: string }[]} checks @returns {import('./classes.mjs').ClassTool[]} */
const checkTools = (checks) =>
  checks.filter((c) => Object.hasOwn(CHECK_CLASSES, c.name)).map((c) => ({ tool: c.name, classes: [{ class: CHECK_CLASSES[c.name], metric: '*', unit: 'findings', direction: 'lower' }], absent: c.run.startsWith('absent:') ? c.run.slice('absent:'.length) : null }));
const CHECK_CLASSES = Object.freeze({ lint: 'lint', typecheck: 'types' });

/**
 * The tools that serve a class (#2589): every adapter that declares one, the product's in place of the system's, and the
 * app's lint and type check, each with why it does not apply here, from the files and the PATH alone: nothing is run.
 * `has` null asks nothing of this machine, where the runs are elsewhere; the system's own tools are no product's.
 * @param {{ root?: string, staticDir?: string, adapters?: import('./registry.mjs').Adapters, appDir?: string, systemDir?: string, has?: ((bin: string) => boolean) | null, checks?: { name: string, run: string }[], fact?: (key: string) => string | null }} [options]
 * @returns {Promise<import('./classes.mjs').ClassTool[]>}
 */
export async function classTools({ root = ROOT, staticDir = HERE, adapters = productAdapters({ root }), appDir = product().appDir, systemDir = SYSTEM_DIR, has = onPath, checks = checksOf({ app: appDir, root }), fact = productFact } = {}) {
  const shipped = fs.readdirSync(staticDir).flatMap((f) => /^([a-z][a-z0-9-]*)\.mjs$/.exec(f)?.[1] ?? []);
  const tools = await Promise.all(
    [...new Set([...adapters.tools.keys(), ...shipped])].map(async (tool) => {
      const adapter = (await exportsOf(tool, { staticDir, adapters }))?.adapter;
      if (!Array.isArray(adapter?.CLASSES) || (adapter.SYSTEM_ONLY && systemDir !== '.')) return [];
      const absent = await notApplicable(tool, { root, staticDir, appDir, systemDir, adapters, fact }).catch(why);
      const missing = has && (await notInstalled(tool, { staticDir, has, adapters }).catch(why));
      return [{ tool, classes: adapter.CLASSES, absent, missing, waits: adapter.AFTER_TESTS !== undefined }];
    })
  );
  return [...tools.flat(), ...checkTools(checks)];
}

/**
 * The stage's record of them in its report, which the verdict reads; one that cannot be made is said, and stops nothing.
 * `keep`: one already there stays, since the pass after the tests may run on the machine that merges a run's parts (#2225).
 * @param {string} reportDir @param {Parameters<typeof classTools>[0] & { keep?: boolean }} [options]
 */
export async function recordClasses(reportDir, { keep = false, ...options } = {}) {
  if (keep && fs.existsSync(path.join(reportDir, CLASS_TOOLS_FILE))) return;
  try {
    const checks = readJson(path.join(reportDir, 'checks.json')) ?? undefined;
    const tools = await classTools({ ...(checks ? { checks } : {}), ...options });
    fs.mkdirSync(reportDir, { recursive: true });
    fs.writeFileSync(path.join(reportDir, CLASS_TOOLS_FILE), `${JSON.stringify(tools, null, 2)}\n`);
  } catch (error) {
    console.log(`== static: the analysis classes were not recorded (${why(error)}): the verdict cannot read them`);
  }
}

const killNow = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
};

/** A stop that cannot wait: each group `file` records, then the adapter's, then on Linux whatever still carries `mark`. */
function killTool({ file, group, mark }) {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    // None recorded.
  }
  for (const g of text.split('\n').map(Number).filter((n) => Number.isInteger(n) && n > 1)) killNow(-g);
  killNow(-group);
  if (!fs.existsSync('/proc/self/environ')) return;
  for (let round = 0; round < 5; round += 1) {
    const left = fs.readdirSync('/proc').filter((pid) => /^\d+$/.test(pid) && Number(pid) !== process.pid && environOf(pid).includes(mark));
    if (!left.length) return;
    for (const pid of left) killNow(Number(pid));
  }
}

function environOf(/** @type {string} */ pid) {
  try {
    return fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
  } catch {
    return [];
  }
}

/**
 * Runs one tool's adapter in its own process; resolves to `{ ok, ... }` with `seconds`, never rejects. `timers`: the tests'.
 * `declaration`: a product's trusted declaration, run by its profile on `source` (#461), in place of the module, in a process
 * whose environment is only what it declares (#462), its secrets resolved here; its raw artifact kept in `rawDir`; one from
 * the trusted copy runs from a scratch copy of it in its tmp; `scope`: what it is asked to read (#2604), all of it for none.
 */
export function runTool(tool, { root = ROOT, staticDir = HERE, limitMs = LIMIT_MS, node = process.execPath, running = null, timers = globalThis, lcov = [], declaration: given = null, source = null, scope = null, rawDir = null, reportDir = null } = {}) {
  return new Promise((resolve) => {
    const started = performance.now();
    const work = fs.mkdtempSync(path.join(os.tmpdir(), `static-${tool}-`));
    const out = path.join(work, 'result.json');
    const tmp = path.join(work, 'tmp');
    fs.mkdirSync(tmp);
    // A file: a car's paths may be more than one argument holds.
    const scopeFile = path.join(work, 'scope.json');
    if (scope) fs.writeFileSync(scopeFile, JSON.stringify(scope));
    let timedOut = false;
    let settled = false;
    let tail = '';
    const mark = `${RUN_MARK}_${randomUUID().replaceAll('-', '')}`;
    let env = process.env;
    let declaration = given;
    try {
      if (declaration) declaration = scratchCopy(declaration, root, path.join(tmp, 'adapters'));
      if (declaration) env = grantedEnv(JSON.parse(fs.readFileSync(declaration, 'utf8')).invoke, { dir: path.join(work, 'secrets') });
    } catch (error) {
      fs.rmSync(work, { recursive: true, force: true });
      return resolve({ ok: false, seconds: 0, reason: why(error) });
    }
    // detached: the adapter leads its own process group, so the limit kills whatever it started too.
    const proc = spawn(node, [SELF, '--child', tool, '--static-dir', staticDir, '--root', root, '--tmp', tmp, '--out', out, '--lcov', JSON.stringify(lcov), '--limit-ms', String(limitMs), ...(reportDir ? ['--report-dir', reportDir] : []), ...(declaration ? ['--declaration', declaration, '--source', JSON.stringify(source), ...(scope ? ['--scope', scopeFile] : []), ...(rawDir ? ['--raw-dir', rawDir] : [])] : [])], { cwd: root, detached: true, env: { ...env, [mark]: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    const killGroup = () => {
      // Never without a pid of its own: a group id of 0 would be this process's group.
      if (!Number.isInteger(proc.pid) || proc.pid <= 1) return;
      killTool({ file: path.join(tmp, GROUPS), group: /** @type {number} */ (proc.pid), mark: `${mark}=1` });
    };
    running?.add(killGroup);
    const keep = (chunk) => {
      tail = (tail + chunk.toString('utf8')).slice(-2000);
    };
    proc.stdout.on('data', keep);
    proc.stderr.on('data', keep);
    const timer = timers.setTimeout(() => {
      timedOut = true;
      killGroup();
    }, limitMs);
    const settle = (how) => {
      if (settled) return;
      settled = true;
      timers.clearTimeout(timer);
      running?.delete(killGroup);
      // Nothing of the tool outlives its turn: whatever it left running is in its group.
      killGroup();
      proc.stdout.destroy();
      proc.stderr.destroy();
      const seconds = Math.round((performance.now() - started) / 100) / 10;
      let left = null;
      try {
        left = JSON.parse(fs.readFileSync(out, 'utf8'));
      } catch {
        // No result file: it never got that far.
      }
      fs.rmSync(work, { recursive: true, force: true });
      // A whole result that landed counts, even one written as the limit struck.
      if (left?.ok === true) return resolve({ ...left, seconds });
      if (timedOut) return resolve({ ok: false, cause: NOT_RUN.timedOut, seconds, reason: `timed out after ${Math.round(limitMs / 1000)} s` });
      if (left?.ok === false) return resolve({ ok: false, ...(left.notApplicable === true ? { notApplicable: true, ...notDue(left) } : {}), ...(left.cause === NOT_RUN.noResult ? { cause: left.cause } : {}), seconds, reason: why(left.reason) });
      const last = tail.trim().split('\n').slice(-3).join(' | ').slice(-REASON_MAX);
      resolve({ ok: false, cause: NOT_RUN.noResult, seconds, reason: `it crashed (${how})${last ? `: ${last}` : ''}` });
    };
    proc.on('error', (/** @type {NodeJS.ErrnoException} */ error) => settle(`could not be started: ${error.code ?? error.message}`));
    proc.on('exit', (code, signal) => settle(signal ? `killed by ${signal}` : `exit ${code}`));
  });
}

export function resultOf(tool, mode, run) {
  const base = { tool, mode };
  if (mode === 'off') return { ...base, status: 'off', reason: run?.reason ?? null, version: null, seconds: null, total: null, rules: {}, metrics: {} };
  if (run.notApplicable) return { ...base, status: 'not applicable', reason: run.reason, ...notDue(run), version: null, seconds: null, total: null, rules: {}, metrics: {} };
  // #745: not installed stays "did not run" in the result and the journal, its missing names beside the reason.
  if (!run.ok) return { ...base, status: run.state ?? 'did not run', reason: run.reason, ...(run.notInstalled ? { notInstalled: run.notInstalled } : {}), ...(run.cause ? { cause: run.cause } : {}), ...newOf(run), version: null, seconds: run.seconds ?? null, total: null, rules: {}, metrics: {} };
  return { ...base, status: run.state ?? 'ok', reason: run.reason ?? null, version: run.version, seconds: run.seconds, total: run.total, rules: run.rules, metrics: run.metrics, ...(run.functions ? { functions: run.functions } : {}) };
}

/** A tool's result file, as the stage writes it: <report>/static/<tool>.json. @param {object} result @returns {string} */
export const resultText = (result) => `${JSON.stringify(result, null, 2)}\n`;

export function logLine(result) {
  const head = `== static: ${result.tool.padEnd(10)}`;
  if (result.status === 'off') return `${head} off${result.reason ? `: ${result.reason}` : ''}`;
  if (result.status === 'not applicable') return `${head} not applicable: ${result.reason}`;
  const seconds = result.seconds == null ? '' : `${result.seconds.toFixed(1)} s`;
  if (result.notInstalled) return `${head} ${result.reason}`;
  if (result.status === 'did not run' || result.status === 'unavailable') return `${head} ${result.status.toUpperCase()} ${seconds ? `(${seconds}) ` : ''}${result.reason}`;
  return `${head} ${result.status === 'failed' ? 'FAILED' : 'ok'} ${seconds.padStart(8)}  ${result.total} finding${result.total === 1 ? '' : 's'} in ${Object.keys(result.rules).length} rule${Object.keys(result.rules).length === 1 ? '' : 's'}${result.version ? `, version ${result.version}` : ''}${result.reason ? `; ${result.reason}` : ''}`;
}

/**
 * `fn` over `items`, at most `limit` at a time, resolving to the results in the items' order.
 * @template T, R @param {T[]} items @param {number} limit @param {(item: T) => Promise<R>} fn @returns {Promise<R[]>}
 */
export async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(items.length, Math.max(1, Math.floor(limit) || 1)) }, lane));
  return out;
}

/** The scope a tool of the system's reads (#2603): the invocation's, and RT_STATIC_SOURCE and RT_STATIC_EXTENSIONS where the settings registry names it their reader. @param {string} tool */
function scopeOf(tool) {
  const reads = (/** @type {string} */ key) => REGISTRY.find((e) => e.key === key)?.readers.some((r) => r.endsWith(`ci/static/${tool}.mjs`));
  const read = Object.entries({ source: 'staticSource', extensions: 'staticExtensions' }).filter(([, key]) => reads(key));
  return { ...SCOPE, ...Object.fromEntries(read.map(([name, key]) => [name, productFact(key)])) };
}

/**
 * What a tool's result says of the tool beside its version (#2603): the classes it serves, the digest of its configuration
 * and its scope. An adapter that cannot be loaded serves none, and a file that cannot be read gives no digest: its run says why.
 * @param {string} tool @param {{ root: string, staticDir: string, adapters: import('./registry.mjs').Adapters | null }} at
 */
async function madeOf(tool, { root, staticDir, adapters }) {
  const own = adapters?.tools.get(tool);
  const adapter = await exportsOf(tool, { staticDir, adapters }).then((found) => found?.adapter ?? {}, () => /** @type {Record<string, any>} */ ({}));
  const config = await Promise.resolve().then(() => configDigest(adapter, root, own)).catch(() => null);
  return { classes: Array.isArray(adapter.CLASSES) ? adapter.CLASSES : [], config, scope: /** @type {import('./reading.mjs').Scope} */ (own ? SCOPE : scopeOf(tool)) };
}

/**
 * Whether the branch adds the tool (#2742), asked of one the registry holds no entry for: a merge base copy it could not read, or
 * one changed, gives each of the tree's an entry that refuses it. One whose declaration, adapter or baseline the branch only moved is not new.
 * @param {string} tool @param {Record<string, any>} options stageTool's
 */
function addedHere(tool, { root, adapters, changed }) {
  if (!adapters?.names.includes(tool)) return false;
  if (changed?.removed?.some((/** @type {string} */ f) => [`${tool}.json`, `${tool}.mjs`].includes(path.posix.basename(f)))) return false;
  return !declared(tool, adapters.folder, root).refused;
}

/** Why a tool that is on has nothing to run; null where it has. @param {string} tool @param {Record<string, any>} options stageTool's */
function lackingRun(tool, { root, staticDir, adapters, changed }) {
  const own = adapters?.tools.get(tool);
  if (own) return own.refused ? { ok: false, reason: own.refused } : null;
  if (fs.existsSync(path.join(staticDir, `${tool}.mjs`))) return null;
  return { ok: false, reason: noAdapter(tool, adapters), ...newOf({ newTool: addedHere(tool, { root, adapters, changed }) }) };
}

/**
 * A tool's mode before it is run, and its run where the files alone settle it: a baseline that cannot be read, RT_GATES, every
 * class of it off (#2603), no adapter. An adapter is loaded only for a tool that is on. @param {string} tool @param {Record<string, any>} options stageTool's
 * @returns {Promise<{ mode: string | null, run?: Record<string, any>, made?: Awaited<ReturnType<typeof madeOf>> }>}
 */
async function standingOf(tool, { root, staticDir, baselineDir, gates, adapters, record, changed }) {
  let mode;
  try {
    mode = readBaseline(baselineDir, tool).mode;
  } catch (error) {
    return { mode: null, run: { ok: false, reason: `its baseline cannot be read: ${why(error)}` } };
  }
  if (!gateOn(gates, tool)) return { mode: 'off', run: { ok: false, reason: NOT_GATED } };
  if (mode === 'off') return { mode };
  const made = await madeOf(tool, { root, staticDir, adapters });
  if (modeUnder({ mode, served: made.classes, record }) === 'off') return { mode: 'off', run: { ok: false, reason: CLASSES_OFF }, made };
  const run = lackingRun(tool, { root, staticDir, adapters, changed });
  return { mode, made, ...(run ? { run } : {}) };
}

/**
 * The product's mutation tools a night asks for a share (#2604): each that a car's run would, so none its baseline, RT_GATES
 * or its classes' policies switch off (#2603). One with no baseline is asked: a car's run reads it once it has one.
 * @param {{ root?: string, adapters?: import('./registry.mjs').Adapters, baselineDir?: readonly string[], fact?: (key: string) => string | null }} [options]
 */
export function nightTools({ root = ROOT, adapters = productAdapters({ root }), baselineDir = BASELINE_DIRS, fact = productFact } = {}) {
  const record = classRecord(root, fact('analysisClasses')).classes;
  const on = (/** @type {string} */ tool, /** @type {any} */ own) => {
    const mode = listTools(baselineDir).includes(tool) ? readBaseline(baselineDir, tool).mode : 'report';
    return gateOn(fact('gates'), tool) && modeUnder({ mode, served: own.declaration.spec.classes, record }) !== 'off';
  };
  return [...adapters.tools].filter(([tool, own]) => boundsMutation(own) && on(tool, own)).map(([tool, own]) => ({ tool, own }));
}

const sarifState = (run) => (run.ok || run.notApplicable || run.cause ? undefined : 'unavailable');

/**
 * One tool's process and the scope it read: a product's as this run asks it, a mutation tool's result held to the profile (#2604).
 * @param {string} tool @param {import('./registry.mjs').ProductAdapter | undefined} own @param {Awaited<ReturnType<typeof madeOf>>} made @param {{ whole?: boolean, changed: { files?: string[] } | null, root: string, source: import('./registry.mjs').Source | null } & Record<string, any>} o
 */
async function turnOf(tool, own, made, { root, whole = readContextFile(path.join(root, CONTEXT_FILE)).release, changed, ...o }) {
  const asked = scopeAsked(own, { whole, changed });
  if (asked.run) return { run: asked.run, scope: asked.scope };
  const bound = boundsMutation(own) ? asked.scope : null;
  const ran = await runTool(tool, { ...o, root, declaration: own?.at ?? null, scope: asked.scope });
  const run = servesMutation(made.classes) ? mutationRun(ran, bound) : ran;
  // #463: a SARIF analyser that ran and gave no count is unavailable, red by the state matrix; one that ran out of time or
  // left no result did not run (#2220).
  if (own?.declaration?.spec.format === 'sarif') run.state ??= sarifState(run);
  return { run, scope: bound ?? (['changed', 'share'].includes(run.metrics?.sample) ? { ...made.scope, mode: 'affected' } : made.scope) };
}

/**
 * One tool's turn in the stage, its result as runStage writes it: the baseline's mode, RT_GATES, the adapter's declarations,
 * then its run; never rejects. The options are runStage's, each given; `adapters` the registry's product side, none if null.
 * @param {string} tool
 * @param {{ root: string, staticDir: string, baselineDir: readonly string[], limitMs: number, scale?: number, running: Set<() => void> | null, timers: typeof globalThis, appDir?: string, local: boolean, changed?: { files?: string[], removed?: string[] } | null, afterTests: boolean, lcov: string[], has: (bin: string) => boolean, gates: string | null, adapters?: import('./registry.mjs').Adapters | null, reportDir?: string | null, whole?: boolean, record?: import('./policy.mjs').ClassRecord }} options
 */
export async function stageTool(tool, { root, staticDir, baselineDir, limitMs, scale, running, timers, appDir, local, changed, afterTests, lcov, has, gates, adapters = null, reportDir = null, whole, record = classRecord(root, productFact('analysisClasses')).classes }) {
  const { mode, made, ...stood } = await standingOf(tool, { root, staticDir, baselineDir, gates, adapters, record, changed });
  let run = stood.run;
  const own = adapters?.tools.get(tool);
  let limit = limitMs;
  if (!run && mode !== 'off') {
    try {
      limit = await limitOf(tool, { staticDir, fallback: limitMs, adapters, scale });
    } catch (error) {
      run = { ok: false, reason: why(error) };
    }
  }
  let reportOnly = null;
  let notLocal = null;
  if (!run && mode !== 'off') {
    try {
      const declared = await declaredBy(tool, { staticDir, adapters });
      ({ reportOnly, notLocal } = declared);
      if (reportOnly && mode === 'enforce') run = { ok: false, reason: `its baseline enforces it, and it is report-only: ${reportOnly}` };
    } catch (error) {
      run = { ok: false, reason: why(error) };
    }
  }
  if (!run && mode !== 'off') {
    try {
      const reason = await notApplicable(tool, { root, staticDir, appDir, removed: changed?.removed ?? null, adapters });
      if (reason) run = { ok: false, notApplicable: true, reason };
      else if (local && notLocal) run = { ok: false, reason: notLocal };
      else if (afterTests && !lcov.length) run = { ok: false, notApplicable: true, notDue: true, reason: NO_COVERAGE };
    } catch (error) {
      run = { ok: false, reason: why(error) };
    }
  }
  if (!run && mode !== 'off') {
    try {
      const missing = await notInstalled(tool, { staticDir, has, adapters });
      if (missing) run = { ok: false, notInstalled: missing, reason: `${NOT_INSTALLED}: ${missing}` };
    } catch (error) {
      run = { ok: false, reason: why(error) };
    }
  }
  if (!run && mode !== 'off') {
    const turn = await turnOf(tool, own, made, { whole, changed, root, staticDir, limitMs: limit, running, timers, lcov, source: adapters?.source ?? null, rawDir: own?.at && reportDir ? path.join(reportDir, 'static', 'raw', tool) : null, reportDir });
    run = turn.run;
    made.scope = turn.scope;
  }
  return { ...resultOf(tool, mode, run), ...(reportOnly ? { reportOnly } : {}), ...made };
}

/**
 * Runs the stage: every not-off tool of `baselineDir` (or only `only`), at most `concurrency` at once, each result
 * written as it lands; never rejects for a tool's sake. `local`: the check before an upload, which skips NOT_LOCAL.
 * `afterTests`: the pass after the tests, of the AFTER_TESTS tools alone, each given `lcov`; the first pass runs the rest.
 * `gates`: RT_GATES's value; a tool it leaves out reads as off, its adapter never loaded. `adapters`: the product's (#461).
 * `scale`: what the machine stretches each adapter's own limit by (stageLimits); `limitMs` comes already stretched.
 * `record`: the operator's of the classes; a tool all of whose classes it switches off is not run (#2603). `whole`: a release
 * run (the tree's context says so) or a survey, whose mutation tool is asked for all the code, a car's for its changed files (#2604).
 * @param {{ root?: string, staticDir?: string, baselineDir?: readonly string[], reportDir?: string, only?: string[] | null, limitMs?: number, scale?: number, log?: (line: string) => void, running?: Set<() => void> | null, timers?: typeof globalThis, appDir?: string, concurrency?: number, local?: boolean, changed?: { files?: string[], removed?: string[] } | null, afterTests?: boolean, lcov?: string[], has?: (bin: string) => boolean, gates?: string | null, adapters?: import('./registry.mjs').Adapters | null, whole?: boolean, record?: import('./policy.mjs').ClassRecord }} [options]
 */
export async function runStage({ root = ROOT, staticDir = HERE, baselineDir = BASELINE_DIRS, reportDir, only = null, limitMs = LIMIT_MS, scale, log = console.log, running = null, timers = globalThis, appDir, concurrency = Infinity, local = false, changed = readContextFile(path.join(root, CONTEXT_FILE)).changed, afterTests = false, lcov = afterTests ? lcovFiles(reportDir) : [], has = onPath, gates = null, adapters = productAdapters({ root }), whole, record } = {}) {
  const dir = path.join(reportDir, 'static');
  fs.mkdirSync(dir, { recursive: true });
  // An off tool stays in the first pass: its adapter is never loaded.
  const waits = async (tool) => {
    try {
      return readBaseline(baselineDir, tool).mode !== 'off' && gateOn(gates, tool) && (await waitsForTests(tool, { staticDir, adapters }));
    } catch {
      return false;
    }
  };
  const all = listTools(baselineDir);
  const waiting = await Promise.all(all.map(waits));
  const phase = all.filter((_, i) => waiting[i] === afterTests);
  const tools = phase.filter((tool) => !only?.length || only.includes(tool));
  // This pass's earlier results go first, one missing reading "did not run"; the other pass's stay (#741).
  for (const tool of phase) fs.rmSync(path.join(dir, `${tool}.json`), { force: true });
  const each = { root, staticDir, baselineDir, limitMs, scale, running, timers, appDir, local, changed, afterTests, lcov, has, gates, adapters, reportDir, whole, record };
  return pool(
    tools,
    concurrency,
    async (tool) => {
      const result = await stageTool(tool, each);
      try {
        fs.writeFileSync(path.join(dir, `${tool}.json`), resultText(result));
      } catch (error) {
        log(`== static: ${tool}: its result could not be written (${why(error)}): it will read as "did not run"`);
        return result;
      }
      log(logLine(result));
      return result;
    }
  );
}

/**
 * The tools still running, each as its kill, killed when this process is stopped from outside (the run's own time
 * limit, Ctrl-C): no tool is left behind.
 * @returns {Set<() => void>}
 */
export function stopOnSignal() {
  const running = new Set();
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
      for (const kill of running) kill();
      process.exit(143);
    });
  }
  return running;
}

const limitsLine = (/** @type {ReturnType<typeof stageLimits>} */ l) => `== static: limits x${l.scale.toFixed(2)} for ${os.availableParallelism()} cores (set for ${REFERENCE_CORES}): a tool ${l.limitMs / 1000} s${l.explicit ? ' (RT_STATIC_LIMIT_MS as set)' : ''}, the stage ${l.stageSeconds} s`;

/** The launchers' questions, answered before any stage: the limit as set (#2220), and the night's mutation tools (#2604). */
const ASKED = { '--explicit-limit': () => ((l) => (l.explicit ? l.limitMs : ''))(stageLimits()), '--night-mutation': () => nightTools().map((t) => t.tool).join(' ') };

function flag(argv, name) {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
}

async function main(argv) {
  if (argv[0] === '--child') {
    // Exit once the result is written: whatever the adapter left open must not hold this process until the limit.
    process.exit(await child({ tool: argv[1], staticDir: flag(argv, '--static-dir'), root: flag(argv, '--root'), tmp: flag(argv, '--tmp'), out: flag(argv, '--out'), lcov: JSON.parse(flag(argv, '--lcov') ?? '[]'), declaration: flag(argv, '--declaration') ?? null, source: JSON.parse(flag(argv, '--source') ?? 'null'), scope: readJson(flag(argv, '--scope') ?? '', null), rawDir: flag(argv, '--raw-dir') ?? null, reportDir: flag(argv, '--report-dir') ?? null, limitMs: flag(argv, '--limit-ms') }));
  }
  const reportAt = argv.indexOf('--report');
  const reportDir = path.resolve(reportAt === -1 ? path.join(ROOT, 'report') : (argv[reportAt + 1] ?? ''));
  const afterTests = argv.includes('--after-tests');
  const limits = stageLimits();
  console.log(limitsLine(limits));
  // A survey's cloud run: every product collector in report mode, whatever its baseline.
  if (process.env.RUN_SURVEY === '1') {
    await recordClasses(reportDir, { keep: afterTests });
    const { surveyStatic } = await import('../survey.mjs');
    await surveyStatic({ reportDir, afterTests, running: stopOnSignal(), log: console.log, limitMs: limits.limitMs, scale: limits.scale });
    return 0;
  }
  const only = argv.filter((arg, i) => !arg.startsWith('--') && (reportAt === -1 || i !== reportAt + 1));
  const unknown = [...argv.filter((arg, i) => arg.startsWith('--') && i !== reportAt && arg !== '--after-tests'), ...only.filter((tool) => !listTools().includes(tool))];
  if (unknown.length || (reportAt !== -1 && argv[reportAt + 1] === undefined)) {
    console.error(`${unknown.length ? `not a tool or an option: ${unknown.join(', ')}` : '--report needs a folder'}\nnode ${RT}ci/static/run.mjs [--report <dir>] [--after-tests] [<tool> ...] | --explicit-limit   (the tools: ${listTools().join(', ')})`);
    return 2;
  }
  await recordClasses(reportDir, { keep: afterTests });
  const results = await runStage({ reportDir, only, afterTests, limitMs: limits.limitMs, scale: limits.scale, running: stopOnSignal(), gates: productFact('gates') });
  for (const r of results.filter((x) => only.includes(x.tool) && x.status === 'off')) {
    console.log(r.reason ? `   ${r.tool} is ${r.reason}` : `   ${r.tool} is off (${path.relative(ROOT, baselineFile(BASELINE_DIRS, r.tool))}): set its mode to report to run it`);
  }
  for (const tool of only.filter((t) => !results.some((r) => r.tool === t))) {
    console.log(`   ${tool} ${afterTests ? 'runs in the first pass: run it without' : 'waits for the tests (AFTER_TESTS): run it with'} --after-tests`);
  }
  return 0;
}

// Never a top-level await: survey.mjs imports this module back, and a cycle into a pending top-level await never settles.
if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  const asked = process.argv.length === 3 && Object.hasOwn(ASKED, process.argv[2]) ? ASKED[process.argv[2]] : null;
  (asked ? Promise.resolve(console.log(asked())).then(() => 0) : main(process.argv.slice(2))).then((code) => {
    process.exitCode = code;
  });
}
