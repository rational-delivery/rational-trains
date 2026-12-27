// dependency-cruiser over the static scope (RT_STATIC_SOURCE): each rule of the app's .dependency-cruiser.cjs, read from
// its forbidden list, and import-not-followed, as counts. One finding is one import; an import is in a cycle when its
// target leads back to its file, whatever the walk's order.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { BASELINE_DIRS, readBaseline } from './ratchet.mjs';
import { holds, inApp, product, staticScope } from '../../lib/product.mjs';
import { copyPrefix, inCopy } from '../../lib/system-root.mjs';

const APP = product().appDir;
/** What it runs from the app's node_modules: without them it is not applicable. */
export const FROM_APP = ['dependency-cruiser', 'typescript'];
/** @public the analysis classes it serves (#2589): run.mjs and declare.mjs read it through import(), which knip cannot follow */
export const CLASSES = Object.freeze([{ class: 'boundaries', metric: '*', unit: 'findings', direction: 'lower' }]);
const CONFIG = '.dependency-cruiser.cjs';
/** The config it is started with: without it, not applicable. */
export const FROM_ROOT = [inApp(CONFIG, APP)];
/** @public FROM_ROOT of another tree (#2659): run.mjs reads it through import(), which knip cannot follow @param {{ appDir: string }} tree */
export const fromRootOf = ({ appDir }) => [inApp(CONFIG, appDir)];
/** Unset, the app's src. */
const OLD_SCOPE = Object.freeze({ folders: Object.freeze(['src']), extensions: null });
/**
 * The folders it cruises, from the app's, whole: RT_STATIC_EXTENSIONS is not passed, since a glob argument skips the config's exclude
 * and doNotFollow (dependency-cruiser's expandGlob): the config narrows the kinds of file. #879
 * @param {(key: string) => string | null} [fact]
 */
export const foldersOf = (fact) => staticScope(OLD_SCOPE, fact).folders.map((folder) => path.posix.relative(APP, folder));
/** A path of the report, which is from the app's folder (a sibling's opens with `../`), from the repository's root. @param {string} source */
const fromRoot = (source) => path.posix.join(APP, source);
/** Vite's other name for src ('@/x' is src/x): tsconfig.json has no path for it, so this tool cannot follow it. */
const SRC_ALIAS = '@/';
export const NOT_FOLLOWED = 'import-not-followed';
const NOT_IN_ALLOWED = 'not-in-allowed';
const SEVERITY = { error: 'error', warn: 'warning', info: 'info' };

const whole = (value) => Number.isInteger(value) && value >= 0;
const text = (value) => typeof value === 'string' && value !== '';

function rulesOf(list, at) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new Error(`depcruise's report: the rules of ${at} are not a list`);
  return list.map((rule) => {
    if (rule === null || typeof rule !== 'object' || !text(rule.name)) throw new Error(`depcruise's report names no rule for a finding of ${at}`);
    return { name: rule.name, severity: SEVERITY[rule.severity] };
  });
}

const plural = (list, one, many) => `${list.length === 1 ? one : many} ${list.join(', ')}`;

/**
 * The names of a config's forbidden list, in its order, one that several entries share once: the rules a run must apply. #882
 * @param {{ forbidden?: Array<{ name?: string }> } | null | undefined} config
 */
export function ruleNames(config, at = inApp(CONFIG, APP)) {
  const forbidden = config?.forbidden;
  if (!Array.isArray(forbidden) || forbidden.length === 0) throw new Error(`${at} names no rule in its forbidden list`);
  const names = forbidden.map((rule, i) => {
    if (!text(rule?.name)) throw new Error(`rule ${i + 1} of the forbidden list in ${at} has no name`);
    return rule.name;
  });
  return [...new Set(names)];
}

/** Every rule the report applied, with its severity; throws on one of `rules` it lacks, or one the baseline holds. */
function appliedRules(summary, rules, held) {
  const { forbidden, required, allowed, allowedSeverity } = summary.ruleSetUsed ?? {};
  if (!Array.isArray(forbidden)) throw new Error("depcruise's report does not say which rules it applied");
  const named = [...forbidden, ...(Array.isArray(required) ? required : [])];
  const applied = new Map(named.filter((rule) => text(rule?.name)).map((rule) => [rule.name, SEVERITY[rule.severity]]));
  if (Array.isArray(allowed) && allowed.length) applied.set(NOT_IN_ALLOWED, SEVERITY[allowedSeverity]);
  const lost = rules.filter((rule) => !applied.has(rule));
  if (lost.length) throw new Error(`depcruise ran without ${plural(lost, 'the rule', 'the rules')}: check ${inApp(CONFIG, APP)}`);
  const gone = held.filter((rule) => rule !== NOT_FOLLOWED && !applied.has(rule));
  if (gone.length) {
    throw new Error(`depcruise's baseline holds ${plural(gone, 'the rule', 'the rules')}, which ${inApp(CONFIG, APP)} no longer names: a rule taken out of the config leaves the baseline in the same change`);
  }
  return applied;
}

/** Throws on a folder beside the app with no module cruised: an `exclude` of `../` drops it with no word. @param {string[]} roots @param {{ source: string }[]} files */
function checkBeside(roots, files) {
  const dropped = roots.filter((folder) => !holds(APP, folder) && !files.some((m) => holds(folder, fromRoot(m.source))));
  if (dropped.length) throw new Error(`depcruise cruised no file of ${dropped.join(' ')}: check \`exclude\` in ${inApp(CONFIG, APP)}`);
}

/**
 * A dependency-cruiser JSON report as the adapter's result, without the version; throws unless it is a whole cruise of the
 * folders under every rule of `rules` (the config's) and of `held` (the baseline's). Each applied rule has a row, 0 or more.
 */
export function read(report, { lineOf = () => undefined, copy = copyPrefix(), folders = foldersOf(), rules = [], held = [] } = {}) {
  const roots = folders.map(fromRoot);
  const folderOf = (source) => roots.find((folder) => holds(folder, fromRoot(source)));
  if (report === null || typeof report !== 'object' || !Array.isArray(report.modules)) throw new Error("depcruise's report has no list of modules");
  const summary = report.summary;
  if (summary === null || typeof summary !== 'object' || !Array.isArray(summary.violations)) throw new Error("depcruise's report has no summary");

  // Without TypeScript the tool reads a JSX `.js` file with a parser that guesses, silently.
  if (summary.optionsUsed?.parser !== 'tsc') throw new Error(`depcruise was not told to read the files with TypeScript's parser: check \`parser\` in ${inApp(CONFIG, APP)}`);
  const transpilers = summary.environment?.transpilersFound;
  if (!Array.isArray(transpilers) || transpilers.find((t) => t?.name === 'typescript')?.available !== true) {
    throw new Error("depcruise did not find TypeScript, whose parser it reads the files with: its count would be a guess");
  }

  const applied = appliedRules(summary, rules, held);

  // The app's own files, and the first part of their paths under their folder: what a bare import of the app's code begins with.
  const files = report.modules.filter((m) => text(m?.source) && folderOf(m.source) && Array.isArray(m.dependencies));
  if (!whole(summary.totalCruised) || summary.totalCruised === 0 || files.length === 0) throw new Error(`depcruise cruised no file of ${roots.join(' ')}`);
  checkBeside(roots, files);
  const own = new Set(files.map((m) => fromRoot(m.source).slice(folderOf(m.source).length + 1).split('/')[0].replace(/\.[^.]+$/, '')));
  const inFolder = (specifier) => folders.some((folder) => `${specifier}/`.startsWith(`${folder}/`));
  const isOwn = (specifier) => /^[./]/.test(specifier) || own.has(specifier.split('/')[0]) || inFolder(specifier);

  const found = new Map();
  const add = (key, finding) => {
    if (!found.has(key)) found.set(key, finding);
  };
  let imports = 0;
  let unresolved = 0;
  const unfollowed = [];
  for (const m of report.modules) {
    if (m === null || typeof m !== 'object' || !text(m.source)) throw new Error("depcruise's report has a module with no name");
    if (!Array.isArray(m.dependencies)) throw new Error(`depcruise's report has no list of imports for ${m.source}`);
    const file = fromRoot(m.source);
    // The import metrics count the app's own modules, never one followed into the copy: rt#404
    const mine = folderOf(m.source) !== undefined;
    // A rule about a file and not about an import (none today): counted at the file.
    for (const rule of rulesOf(m.rules, m.source)) add(`${rule.name}\n${m.source}`, { rule: rule.name, severity: rule.severity, file });
    for (const d of m.dependencies) {
      if (d === null || typeof d !== 'object' || !text(d.resolved) || !text(d.module)) throw new Error(`depcruise's report has an import of ${m.source} with no name`);
      if (mine) imports += 1;
      if (d.couldNotResolve === true && !inCopy(file, copy)) {
        if (mine) unresolved += 1;
        if (isOwn(d.module)) unfollowed.push(`${m.source} imports ${d.module}`);
        // The app's own code by its '@/' name: a finding, allowed 0, so the report names the file and line.
        else if (d.module.startsWith(SRC_ALIAS)) add(`${NOT_FOLLOWED}\n${m.source}\n${d.module}`, { rule: NOT_FOLLOWED, severity: 'error', file, line: lineOf(m.source, d.module) });
      }
      for (const rule of rulesOf(d.rules, m.source)) {
        add(`${rule.name}\n${m.source}\n${d.resolved}`, { rule: rule.name, severity: rule.severity, file, line: lineOf(m.source, d.module) });
      }
    }
  }
  // An unfollowed import of the app's own code is the tool's resolving broken (tsconfig.json's baseUrl): such a build never starts.
  if (unfollowed.length) {
    throw new Error(`depcruise could not follow ${unfollowed.length} import${unfollowed.length === 1 ? '' : 's'} of the app's own files (the first: ${unfollowed[0]}): check how it resolves them in ${inApp(CONFIG, APP)}`);
  }

  // The tool's own list must be inside what was counted: a kind of rule this adapter does not count would make it short.
  for (const v of summary.violations) {
    const name = v?.rule?.name;
    if (v === null || typeof v !== 'object' || !text(name) || !text(v.from)) throw new Error("depcruise's report lists a finding with no rule or no file");
    const key = v.type === 'dependency' || v.type === 'cycle' ? `${name}\n${v.from}\n${v.to}` : v.type === 'module' ? `${name}\n${v.from}` : null;
    if (key === null) throw new Error(`depcruise reports a finding of a kind this adapter does not count (${String(v.type)}, rule ${name})`);
    if (!found.has(key)) throw new Error(`depcruise's report disagrees with itself: its summary lists a finding of ${name} in ${v.from} that its modules do not have`);
  }

  const zeros = [...applied, [NOT_FOLLOWED, 'error']].map(([rule, severity]) => ({ rule, severity, count: 0 }));
  return {
    findings: [...zeros, ...found.values()],
    metrics: { modules: files.length, imports, unresolved },
  };
}

/** The line a file names an import on: the first line with the specifier in quotes; only the number leaves. */
function lines(root) {
  const cache = new Map();
  return (source, specifier) => {
    if (!cache.has(source)) {
      let content = null;
      try {
        content = fs.readFileSync(path.join(root, APP, source), 'utf8').split('\n');
      } catch {
        // No line, then: the file is still the finding's place.
      }
      cache.set(source, content);
    }
    const at = cache.get(source)?.findIndex((line) => ["'", '"', '`'].some((quote) => line.includes(`${quote}${specifier}${quote}`)));
    return at === undefined || at === -1 ? undefined : at + 1;
  };
}

/** What the tool's baseline names, held or report-only: a rule the config loses must leave it too. */
function heldRules() {
  try {
    const { rules, reportOnly } = readBaseline(BASELINE_DIRS, 'depcruise');
    return [...Object.keys(rules), ...Object.keys(reportOnly)];
  } catch {
    // The ratchet refuses a baseline it cannot read, with the reason.
    return [];
  }
}

export async function run(ctx) {
  const rules = ruleNames(createRequire(import.meta.url)(path.join(ctx.root, inApp(CONFIG, APP))));
  // Into a file, not stdout: the JSON is several MB.
  const out = path.join(ctx.tmp, 'depcruise.json');
  const cruised = foldersOf();
  // The JSON report exits 0 whatever it found: anything else is a cruise that failed.
  const { code, signal } = await ctx.exec(ctx.appBin('depcruise'), [...cruised, '--config', CONFIG, '--output-type', 'json', '--output-to', out], { cwd: APP });
  if (code !== 0) throw new Error(`depcruise ${signal ? `was killed by ${signal}` : `exited ${code}`}: run \`node_modules/.bin/depcruise ${cruised.join(' ')} --output-type json --output-to /dev/null\` in ${APP} to see why`);
  let report;
  try {
    report = JSON.parse(fs.readFileSync(out, 'utf8'));
  } catch (error) {
    throw new Error(`depcruise left no report that can be read (${error.code ?? error.name})`);
  }
  return { version: `${ctx.npmVersion('dependency-cruiser')}, typescript ${ctx.npmVersion('typescript')}`, ...read(report, { lineOf: lines(ctx.root), rules, held: heldRules() }) };
}
