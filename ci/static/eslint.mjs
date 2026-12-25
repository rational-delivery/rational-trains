// ESLint with eslint-plugin-sonarjs over the static scope (RT_STATIC_SOURCE) by the app's config, every rule's count held by
// the ratchet: the lint lane fails on an error by itself, this makes a warning count. docs/designs/static-analysis/eslint.md has the rules.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { excessOf } from './excess.mjs';
import { fileKinds } from '../../lib/line-kinds.mjs';
import { HALSTEAD_ID, HALSTEAD_RULE, maintainability, volumesOf } from '../../lib/maintainability.ts';
import { holds, product, productFact, staticScope } from '../../lib/product.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';

const APP = product().appDir;
export const FROM_APP = ['eslint', 'eslint-plugin-sonarjs'];
/** @public its own time limit: run.mjs reads it through import(), which knip cannot follow */
export const LIMIT_MS = 240_000;
/** @public the analysis classes it serves (#2589): run.mjs and declare.mjs read it through import(), which knip cannot follow */
export const CLASSES = Object.freeze([
  { class: 'lint', metric: '*', unit: 'findings', direction: 'lower' },
  { class: 'complexity', metric: 'complexity', unit: 'findings', direction: 'lower' },
  { class: 'complexity', metric: 'sonarjs/cognitive-complexity', unit: 'findings', direction: 'lower' },
]);
export function pluginsOf(pkg) {
  return Object.keys(pkg?.devDependencies ?? {})
    .filter((name) => /^(eslint-plugin-|@[^/]+\/eslint-plugin)/.test(name))
    .sort();
}

/** Unset, the files the first product's `pnpm run lint` reads (its package.json): the two must stay the same. */
export const OLD_SCOPE = Object.freeze({ folders: Object.freeze(['src']), extensions: Object.freeze(['.js', '.jsx']) });
/** @param {(key: string) => string | null} [fact] */
export const scopeOf = (fact) => /** @type {{ folders: string[], extensions: string[] }} */ (staticScope(OLD_SCOPE, fact));
const inTheApp = (/** @type {string} */ folder) => holds(APP, folder);
/** ESLint's arguments for a run from `cwd`: unset, the app's own. @param {(key: string) => string | null} [fact] @param {{ cwd?: string, folders?: string[] }} [run] */
export function lintArgs(fact, { cwd = APP, folders = scopeOf(fact).folders.filter(inTheApp) } = {}) {
  return [...folders.map((folder) => path.posix.relative(cwd, folder) || '.'), '--ext', scopeOf(fact).extensions.join(',')];
}

/** The product's config (RT_ESLINT_CONFIG), absolute, or undefined: ESLint's own lookup. @param {string} cwd @param {(key: string) => string | null} [fact] */
export function configFile(cwd, fact = productFact) {
  const file = fact('eslintConfig');
  return file == null ? undefined : path.resolve(cwd, file);
}

const eslintOf = (/** @type {string} */ app) => createRequire(path.join(app, 'package.json'))('eslint').ESLint;

/** The config ESLint's own lookup finds for the app, absolute. @param {string} app @returns {Promise<string>} */
async function lookedUp(app) {
  const file = await new (eslintOf(app))({ cwd: app }).findConfigFile?.();
  if (!file) throw new Error(`eslint finds no config for ${APP}, which the folders outside it are linted by: name it in RT_ESLINT_CONFIG`);
  return file;
}

/** The nearest folder at or above `folder` with a package.json, never one that holds the app; else its parent. @param {string} root @param {string} folder */
function packageOf(root, folder) {
  for (let dir = folder; !holds(dir, APP); dir = path.posix.dirname(dir)) if (fs.existsSync(path.join(root, dir, 'package.json'))) return dir;
  return path.posix.dirname(folder);
}

/** @typedef {{ cwd: string, config: string | undefined, args: string[] }} LintRun  cwd from the root; config undefined: ESLint's own lookup */

/**
 * The app's folders in one run from the app, each other folder in its own from its package (#2452), so a config's `src/**` means the
 * same there; a config the lookup finds above both keeps its own folder, which its patterns are written from.
 * @param {string} root @param {(key: string) => string | null} [fact] @returns {Promise<LintRun[]>}
 */
export async function lintRuns(root, fact = productFact) {
  const app = path.resolve(root, APP);
  const named = configFile(app, fact);
  const { folders } = scopeOf(fact);
  const beside = folders.filter((folder) => !inTheApp(folder));
  const runs = beside.length < folders.length ? [{ cwd: APP, config: named, args: lintArgs(fact) }] : [];
  if (!beside.length) return runs;
  const config = named ?? (await lookedUp(app));
  const base = named ? APP : path.relative(root, path.dirname(config)).split(path.sep).join('/') || '.';
  const cwdOf = (/** @type {string} */ folder) => (holds(base, folder) ? base : packageOf(root, folder));
  return [...runs, ...beside.map((folder) => ({ cwd: cwdOf(folder), config, args: lintArgs(fact, { cwd: cwdOf(folder), folders: [folder] }) }))];
}

/** A message with no rule (a file ESLint could not parse, an unused disable comment) as a rule held at 0. */
function unnamed(message) {
  if (message.fatal) return 'eslint/fatal';
  if (/^Unused eslint-disable directive/.test(String(message.message ?? ''))) return 'eslint/unused-disable-directive';
  return 'eslint/unnamed';
}

/** ESLint's JSON results as findings, one per message: no message text and no source leaves. Throws on anything else. */
export function findingsOf(results, rel = (file) => file) {
  if (!Array.isArray(results)) throw new Error("ESLint's output is not a list of files");
  const findings = [];
  for (const file of results) {
    if (file === null || typeof file !== 'object' || typeof file.filePath !== 'string' || !Array.isArray(file.messages)) {
      throw new Error("ESLint's output has an entry that is not a file's result");
    }
    for (const message of file.messages) {
      if (message === null || typeof message !== 'object') throw new Error("ESLint's output has a message that is not an object");
      findings.push({
        rule: typeof message.ruleId === 'string' && message.ruleId ? message.ruleId : unnamed(message),
        severity: message.severity === 2 ? 'error' : 'warning',
        file: rel(file.filePath),
        line: Number.isInteger(message.line) ? message.line : undefined,
      });
    }
  }
  return findings;
}

/** Runs ESLint and reads its JSON results: findings, files read, findings suppressed; rt-max-lines.mjs shares it. */
export async function lint(ctx, { command, args, cwd, env = {} }) {
  // Into a file, not stdout: the JSON is several MB.
  const out = path.join(ctx.tmp, 'eslint.json');
  fs.rmSync(out, { force: true });
  const [cmd, ...pre] = command;
  const { code, signal } = await ctx.exec(cmd, [...pre, ...args, '--format', 'json', '--output-file', out], { cwd, env });
  // 0: nothing above a warning; 1: an error, counted like the rest; anything else is ESLint itself broken.
  if (code !== 0 && code !== 1) throw new Error(`eslint ${signal ? `was killed by ${signal}` : `exited ${code}`}: it broke before it could report`);
  let results;
  try {
    results = JSON.parse(fs.readFileSync(out, 'utf8'));
  } catch (error) {
    throw new Error(`eslint's JSON output cannot be read (${error.code ?? error.name})`);
  }
  const findings = findingsOf(results, ctx.rel);
  // A run that read no file found nothing because it looked at nothing.
  if (results.length === 0) throw new Error('eslint read no file: its list of results is empty');
  const suppressed = results.reduce((n, file) => n + (Array.isArray(file.suppressedMessages) ? file.suppressedMessages.length : 0), 0);
  return { findings, files: results.length, suppressed, paths: results.map((file) => file.filePath), results };
}

/**
 * Every rule the app's config turns on for the files read, as a finding of count 0: a held rule with none gets its row.
 * @param {string[]} paths the files ESLint read, absolute
 * @param {string} app the app's folder, absolute @param {{ cwd: string, config: string | undefined }} [run] its cwd absolute
 */
export async function configuredRules(paths, app, { cwd, config } = { cwd: app, config: configFile(app) }) {
  const eslint = new (eslintOf(app))({ cwd, overrideConfigFile: config });
  const on = new Map();
  for (const file of paths) {
    for (const [rule, entry] of Object.entries((await eslint.calculateConfigForFile(file))?.rules ?? {})) {
      const level = Array.isArray(entry) ? entry[0] : entry;
      if (level !== 0 && level !== 'off' && !on.has(rule)) on.set(rule, level === 2 || level === 'error' ? 'error' : 'warning');
    }
  }
  return [...on].map(([rule, severity]) => ({ rule, severity, count: 0 }));
}

/** A file whose comment lines are more than this share of its lines is counted in `files_over_40pct_comments`. */
export const COMMENTS_OVER_PCT = 40;

/** @param {number[]} sorted ascending @param {number} p in [0, 1]: interpolated, as BigQuery's PERCENTILE_CONT */
function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const at = (sorted.length - 1) * p;
  const lo = Math.floor(at);
  return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (at - lo);
}

const pct = (/** @type {number} */ part, /** @type {number} */ whole) => (whole ? Math.round((1000 * part) / whole) / 10 : 0);

/**
 * Each file's line kinds by its path from the root, so a product's root-anchored comment rule matches (#1289).
 * @param {string[]} paths absolute @param {(file: string) => string} rel @param {ReadonlyArray<readonly [RegExp, RegExp]>} [own]
 */
export const kindsOf = (paths, rel, own) => paths.map((file) => fileKinds(rel(file), fs.readFileSync(file, 'utf8'), own));

/**
 * The comment share of the files ESLint read, by lib/line-kinds.mjs: telemetry, never held; counts only, no path.
 * @param {Array<import('../../lib/line-kinds.mjs').FileKinds>} files
 */
export function commentShare(files) {
  const all = { lines: 0, comment: 0, type_comment: 0 };
  const shares = [];
  for (const f of files) {
    const lines = f.code + f.comment + f.blank;
    all.lines += lines;
    all.comment += f.comment;
    all.type_comment += f.type_comment;
    if (lines) shares.push((100 * f.comment) / lines);
  }
  shares.sort((a, b) => a - b);
  return {
    comment_share_pct: pct(all.comment, all.lines),
    comment_share_p90_file: Math.round(10 * percentile(shares, 0.9)) / 10,
    type_comment_share_pct: pct(all.type_comment, all.comment),
    files_over_40pct_comments: shares.filter((share) => share > COMMENTS_OVER_PCT).length,
  };
}

/** The two rules whose value per function is read, and where the value and the threshold are in each one's message. */
export const MEASURED = { complexity: /complexity of (\d+)\. Maximum allowed is (\d+)/, 'sonarjs/cognitive-complexity': /Cognitive Complexity from (\d+) to the (\d+) allowed/ };

/**
 * A rule with a message it cannot read gives no excess: unavailable, never 0.
 * @param {Array<{ filePath: string, messages: object[] }>} results @param {Array<{ rule: string, severity: string }>} rules the measured rules on
 */
export function excessFindings(results, rules, rel = (file) => file) {
  const findings = [];
  const unread = [];
  for (const { rule, severity } of rules) {
    const over = results.flatMap((file) => file.messages.filter((m) => m.ruleId === rule).map((m) => ({ file: rel(file.filePath), line: m.line, read: MEASURED[rule].exec(String(m.message)) })));
    const counts = over.map(({ read }) => (read ? Number(read[1]) - Number(read[2]) : -1));
    if (counts.some((n) => !(n >= 0))) unread.push(excessOf(rule));
    else findings.push({ rule: excessOf(rule), severity, count: 0 }, ...over.map(({ file, line }, i) => ({ rule: excessOf(rule), severity, file, line, count: counts[i] })));
  }
  return { findings, ...(unread.length ? { reason: `${unread.join(', ')} not measured: a message gave no value and threshold` } : {}) };
}
/** The share of the tool's limit (ctx.limitMs, else its setting: importing run.mjs would deadlock) the second pass must end within. */
export const COMPLEXITY_SHARE = 0.85;

/**
 * Each function's value from the second pass's results: cyclomatic per file, cognitive as one list (null: not measured).
 * @param {Array<{ filePath: string, messages: object[], suppressedMessages?: object[] }>} results
 * @param {string[]} rules the measured rules
 */
export function measuresOf(results, rules) {
  const cyclomatic = new Map();
  const cognitive = rules.includes('sonarjs/cognitive-complexity') ? [] : null;
  for (const file of results) {
    for (const message of [...file.messages, ...(file.suppressedMessages ?? [])]) {
      if (!rules.includes(message.ruleId)) continue;
      const value = Number(MEASURED[message.ruleId].exec(String(message.message))?.[1]);
      if (!Number.isInteger(value)) throw new Error(`${message.ruleId} reported a function with no value`);
      if (message.ruleId === 'complexity') cyclomatic.set(file.filePath, [...(cyclomatic.get(file.filePath) ?? []), value]);
      else cognitive.push(value);
    }
  }
  return { cyclomatic, cognitive };
}

const r2 = (/** @type {number} */ n) => Math.round(n * 100) / 100;
const asc = (/** @type {number[]} */ list) => [...list].sort((a, b) => a - b);
const sum = (/** @type {number[]} */ list) => list.reduce((a, b) => a + b, 0);
const spread = (/** @type {string} */ name, /** @type {number[]} */ sorted) => ({ [`${name}-max`]: sorted.at(-1), [`${name}-mean`]: r2(sum(sorted) / sorted.length), [`${name}-p90`]: r2(percentile(sorted, 0.9)) });

/**
 * The complexity distribution: max, mean and p90 per function, max and mean per file; one sonarjs did not report counts 0.
 * @param {string[]} files every file ESLint read @param {ReturnType<typeof measuresOf>} measures
 */
export function complexityMetrics(files, { cyclomatic, cognitive }) {
  const functions = asc([...cyclomatic.values()].flat());
  if (functions.length === 0) return {};
  const modules = asc(files.map((file) => sum(cyclomatic.get(file) ?? [])));
  return {
    ...spread('complexity', functions),
    ...(cognitive ? spread('cognitive', asc([...cognitive, ...Array(Math.max(0, functions.length - cognitive.length)).fill(0)])) : {}),
    'module-complexity-max': modules.at(-1),
    'module-complexity-mean': r2(sum(modules) / modules.length),
    'functions-measured': functions.length,
  };
}

/**
 * The Maintainability Index over the files measured (maintainability.ts): telemetry, never held; counts only.
 * @param {string[]} files every file ESLint read @param {Array<import('../../lib/line-kinds.mjs').FileKinds>} kinds in the same order
 * @param {{ cyclomatic: Map<string, number[]>, volumes: Map<string, number> }} measures
 */
export function maintainabilityMetrics(files, kinds, { cyclomatic, volumes }) {
  const measured = files.flatMap((file, i) => {
    const mi = volumes.has(file) ? maintainability(volumes.get(file), sum(cyclomatic.get(file) ?? []), kinds[i].code) : null;
    return mi === null ? [] : [{ mi, volume: volumes.get(file), loc: kinds[i].code }];
  });
  if (measured.length === 0) return {};
  const mis = asc(measured.map((m) => m.mi));
  const mean = (/** @type {number[]} */ list) => r2(sum(list) / list.length);
  return {
    'mi-min': r2(mis[0]),
    'mi-p10': r2(percentile(mis, 0.1)),
    'mi-mean': mean(mis),
    'files-below-20': mis.filter((mi) => mi < 20).length,
    'files-below-10': mis.filter((mi) => mi < 10).length,
    'halstead-volume-max': r2(Math.max(...measured.map((m) => m.volume))),
    'halstead-volume-mean': mean(measured.map((m) => m.volume)),
    'code-lines-mean': mean(measured.map((m) => m.loc)),
    'files-measured': measured.length,
  };
}

/** What the second pass counts and never holds, in the factory's own repository only (#1164): `no-restricted-syntax` selectors by metric. */
const COUNTED = Object.freeze({ null: 'Literal[raw="null"]', 'let-var': 'VariableDeclaration[kind=/^(let|var)$/]' });
export const COUNTED_RULE = ['warn', ...Object.entries(COUNTED).map(([message, selector]) => ({ selector, message }))];

/** @param {Array<{ messages: object[], suppressedMessages?: object[] }>} results the second pass's */
export function countedOf(results) {
  const counts = Object.fromEntries(Object.keys(COUNTED).map((name) => [name, 0]));
  for (const file of results) {
    for (const message of [...file.messages, ...(file.suppressedMessages ?? [])]) {
      if (message.ruleId === 'no-restricted-syntax' && Object.hasOwn(counts, message.message)) counts[message.message] += 1;
    }
  }
  return counts;
}

/**
 * Each count and its density per 1,000 code lines: telemetry, never held.
 * @param {Array<import('../../lib/line-kinds.mjs').FileKinds>} kinds @param {Record<string, number>} counts
 */
export function densityMetrics(kinds, counts) {
  const code = sum(kinds.map((k) => k.code));
  return Object.fromEntries(Object.entries(counts).flatMap(([name, n]) => [[`${name}-count`, n], [`${name}-per-kloc`, code ? r2((1000 * n) / code) : 0]]));
}

/** `promise`, or null once `ms` have passed: the child process exits after its result, so the work left is dropped. */
export function withDeadline(promise, ms) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(resolve, Math.max(0, ms), null);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * The second, report-only pass: the measured rules at limit 0, so every function reports its value, and Halstead counts.
 * @param {string[]} paths the files the first pass read, absolute @param {{ app: string, cwd: string, config: string | undefined }} run its folders absolute @param {string[]} rules
 */
async function complexityPass(paths, { app, cwd, config }, rules) {
  // `files` is needed: an override with none is checked against configs without the plugins, and fails.
  const files = scopeOf().extensions.map((ext) => `**/*${ext}`);
  const [plugin, name] = HALSTEAD_ID.split('/');
  const counting = systemPrefix() === '';
  const counted = counting ? { 'no-restricted-syntax': COUNTED_RULE } : {};
  const overrideConfig = { files, plugins: { [plugin]: { rules: { [name]: HALSTEAD_RULE } } }, rules: { ...Object.fromEntries(rules.map((rule) => [rule, ['warn', 0]])), [HALSTEAD_ID]: 'warn', ...counted } };
  const passes = new Set([HALSTEAD_ID, ...Object.keys(counted), ...rules]);
  const results = await new (eslintOf(app))({ cwd, overrideConfigFile: config, overrideConfig, ruleFilter: ({ ruleId }) => passes.has(ruleId) }).lintFiles(paths);
  return { ...measuresOf(results, rules), volumes: volumesOf(results), counted: counting ? countedOf(results) : {} };
}

/** One run's first pass, with the rules on for its files. @param {any} ctx @param {LintRun} run */
async function firstPass(ctx, { cwd, config, args }) {
  const at = { app: path.resolve(ctx.root, APP), cwd: path.resolve(ctx.root, cwd), config };
  const read = await lint(ctx, { command: [ctx.appBin('eslint')], args: [...args, ...(config ? ['--config', config] : [])], cwd, env: { NODE_ENV: 'development' } });
  const configured = await configuredRules(read.paths, at.app, at);
  if (cwd !== APP && configured.length === 0) throw new Error(`eslint's config turns no rule on for the files of ${args[0]} in ${cwd}: check its \`files\` patterns, which are read from there`);
  // Only a rule the config turns on: its plugin is registered for these files.
  return { ...read, at, configured, measured: configured.map((r) => r.rule).filter((rule) => rule in MEASURED) };
}

/** The runs' first passes as one: a rule is configured once, with its first run's severity. @param {Awaited<ReturnType<typeof firstPass>>[]} passes */
const joined = (passes) => ({
  findings: passes.flatMap((p) => p.findings),
  paths: passes.flatMap((p) => p.paths),
  results: passes.flatMap((p) => p.results),
  suppressed: sum(passes.map((p) => p.suppressed)),
  configured: passes.flatMap((p) => p.configured).filter((r, i, all) => all.findIndex((o) => o.rule === r.rule) === i),
});

/** Each run's second pass, joined; cognitive is null where one run did not measure it. @param {Awaited<ReturnType<typeof firstPass>>[]} passes @param {typeof complexityPass} pass */
async function secondPass(passes, pass) {
  const each = [];
  for (const { paths, at, measured } of passes) each.push(await pass(paths, at, measured));
  return {
    cyclomatic: new Map(each.flatMap((m) => [...m.cyclomatic])),
    cognitive: each.some((m) => m.cognitive === null) ? null : each.flatMap((m) => m.cognitive),
    volumes: new Map(each.flatMap((m) => [...m.volumes])),
    counted: Object.fromEntries(Object.keys(each[0].counted).map((name) => [name, sum(each.map((m) => m.counted[name]))])),
  };
}

export async function run(ctx, pass = complexityPass) {
  const started = performance.now();
  const passes = [];
  for (const one of await lintRuns(ctx.root)) passes.push(await firstPass(ctx, one));
  const { findings, paths, results, suppressed, configured } = joined(passes);
  const pkg = JSON.parse(fs.readFileSync(path.resolve(ctx.root, APP, 'package.json'), 'utf8'));
  const excess = excessFindings(results, configured.filter((r) => r.rule in MEASURED), ctx.rel);
  const kinds = kindsOf(paths, ctx.rel);
  const measures = passes.every((p) => p.measured.includes('complexity')) ? await withDeadline(secondPass(passes, pass), COMPLEXITY_SHARE * (ctx.limitMs ?? Number(loadSettings().get('staticLimitMs'))) - (performance.now() - started)).catch(() => null) : null;
  return {
    version: [ctx.npmVersion('eslint'), ...pluginsOf(pkg).map((name) => `${name} ${ctx.npmVersion(name)}`)].join(', '),
    // After the real findings, so a rule's severity is the one it reported with.
    findings: [...findings, ...configured, ...excess.findings],
    ...(excess.reason ? { reason: excess.reason } : {}),
    metrics: { files: paths.length, suppressed, ...commentShare(kinds), ...(measures ? { ...complexityMetrics(paths, measures), ...maintainabilityMetrics(paths, kinds, measures), ...densityMetrics(kinds, measures.counted) } : {}) },
  };
}
