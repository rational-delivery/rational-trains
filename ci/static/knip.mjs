// knip: unused files, exports and dependencies in the app (#674), a tool of
// the static stage, by the app's knip.config.mjs. This file is also knip's reporter: knip's JSON gives no count of
// files read, and a run that read none would look clean.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inApp, product, staticScope } from '../../lib/product.mjs';

const APP = product().appDir;
/** What it runs from the app's node_modules: without them it is not applicable. */
export const FROM_APP = ['knip'];
/** @public the analysis classes it serves (#2589): run.mjs and declare.mjs read it through import(), which knip cannot follow */
export const CLASSES = Object.freeze([
  { class: 'dead-code', metric: 'unused-files', unit: 'findings', direction: 'lower' },
  { class: 'dead-code', metric: 'unused-exports', unit: 'findings', direction: 'lower' },
  { class: 'dependency-hygiene', metric: 'unused-dependencies', unit: 'findings', direction: 'lower' },
  { class: 'dependency-hygiene', metric: 'unlisted-dependencies', unit: 'findings', direction: 'lower' },
]);
/** Unset, the app's own source, which `project` in the config covers whole. */
export const OLD_SCOPE = Object.freeze({ folders: Object.freeze(['src']), extensions: Object.freeze(['.js', '.jsx', '.ts', '.tsx']) });
/** The scope's folders from the root, and its extensions. @param {(key: string) => string | null} [fact] */
export function sourceOf(fact) {
  const { folders, extensions } = staticScope(OLD_SCOPE, fact);
  return { folders: folders.map((folder) => inApp(folder, APP)), extensions: /** @type {string[]} */ (extensions) };
}
const CONFIG = 'knip.config.mjs';
/** The config it is started with: without it, not applicable. */
export const FROM_ROOT = [inApp(CONFIG, APP)];
/** @public FROM_ROOT of another tree (#2659): run.mjs reads it through import(), which knip cannot follow @param {{ appDir: string }} tree */
export const fromRootOf = ({ appDir }) => [inApp(CONFIG, appDir)];
const SELF = fileURLToPath(import.meta.url);
const REPORT = 'knip-report.json';

/** knip's kinds of issue, as the rule each is counted under. */
const RULES = {
  files: 'unused-files',
  exports: 'unused-exports',
  types: 'unused-exports',
  dependencies: 'unused-dependencies',
  devDependencies: 'unused-dependencies',
  optionalPeerDependencies: 'unused-dependencies',
  unlisted: 'unlisted-dependencies',
  binaries: 'unlisted-dependencies',
};

/** The kinds every run must have looked for (`include` in the config); a dropped one would read as a rule at 0. */
const REQUIRED = ['files', 'exports', 'types', 'dependencies', 'devDependencies', 'unlisted', 'binaries'];

const whole = (value) => Number.isInteger(value) && value >= 0;

/** @param {string} dir @param {readonly string[]} [extensions] */
export function sourceFiles(dir, extensions = OLD_SCOPE.extensions) {
  let n = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) n += entry.name === 'node_modules' ? 0 : sourceFiles(path.join(dir, entry.name), extensions);
    else if (entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext))) n += 1;
  }
  return n;
}

/**
 * knip's reporter (its documented custom-reporter interface): what knip found,
 * as the small JSON file `read` below takes. One entry per finding, with its
 * file and line and nothing else, and knip's counters as they are.
 * `--reporter-options '{"out": "<file>"}'` says where it goes.
 */
export default function reporter({ report, issues, counters, options }) {
  const { out } = JSON.parse(options);
  const kinds = {};
  for (const [kind, on] of Object.entries(report)) {
    if (!on) continue;
    // issues[kind] is { <file>: { <symbol>: issue } }.
    kinds[kind] = Object.values(issues[kind] ?? {}).flatMap((bySymbol) => Object.values(bySymbol).map((issue) => ({ file: issue.filePath, line: issue.line })));
  }
  fs.writeFileSync(out, JSON.stringify({ counters, kinds }));
}

/** The reporter's file as the adapter's result, without the version; throws unless the run read at least `atLeast` files. */
function read(report, { rel = (file) => file, atLeast = 1, source = sourceOf().folders.join(' ') } = {}) {
  if (report === null || typeof report !== 'object') throw new Error("knip's report is not an object");
  const { counters, kinds } = report;
  if (counters === null || typeof counters !== 'object') throw new Error("knip's report has no counters");
  if (kinds === null || typeof kinds !== 'object' || Array.isArray(kinds)) throw new Error("knip's report has no lists of findings");
  // First: knip's count of files leaves the unused ones out when it was not asked for them.
  for (const kind of REQUIRED) {
    if (!Array.isArray(kinds[kind])) throw new Error(`knip did not look for "${kind}": \`include\` in ${inApp('knip.config.mjs', APP)} must name it`);
  }
  if (!whole(counters.total)) throw new Error("knip's report has no whole number of files read");
  // A file that was not read has no finding, and not because it is clean.
  if (counters.total < atLeast) {
    throw new Error(`knip read ${counters.total} file${counters.total === 1 ? '' : 's'}, and ${source} alone has ${atLeast}: check \`project\` and \`entry\` in ${inApp('knip.config.mjs', APP)}`);
  }

  const findings = [];
  for (const [kind, list] of Object.entries(kinds)) {
    if (!Array.isArray(list)) throw new Error(`knip's report has no list for "${kind}"`);
    // The list must be the whole of what knip counted: one cut short would hold fewer findings, and pass.
    if (counters[kind] !== list.length) {
      throw new Error(`knip's report disagrees with itself: its counters say ${JSON.stringify(counters[kind]) ?? 'nothing'} of "${kind}", its list has ${list.length}`);
    }
    // A kind this file does not know is counted under its own name, allowed 0 until somebody decides.
    const rule = Object.hasOwn(RULES, kind) ? RULES[kind] : `knip/${kind}`;
    list.forEach((item, i) => {
      if (item === null || typeof item !== 'object' || typeof item.file !== 'string' || !item.file) throw new Error(`knip's report names no file for "${kind}" ${i + 1}`);
      findings.push({ rule, file: rel(item.file), line: Number.isInteger(item.line) && item.line > 0 ? item.line : undefined });
    });
  }
  return { findings, metrics: { files: counters.total } };
}

export async function run(ctx) {
  const out = path.join(ctx.tmp, REPORT);
  // No .gitignore is read: the cloud tree has no .git, and knip would read every .gitignore up to the filesystem's root.
  const { code, signal } = await ctx.exec(
    ctx.appBin('knip'),
    ['--config', CONFIG, '--no-gitignore', '--no-progress', '--reporter', SELF, '--reporter-options', JSON.stringify({ out })],
    { cwd: APP }
  );
  // 0: nothing found; 1: something found; anything else is knip broken before it could report.
  if (code !== 0 && code !== 1) {
    throw new Error(`knip ${signal ? `was killed by ${signal}` : `exited ${code}`}: it broke before it could report; run \`node_modules/.bin/knip --no-gitignore\` in ${APP} to see why`);
  }
  let report;
  try {
    report = JSON.parse(fs.readFileSync(out, 'utf8'));
  } catch (error) {
    throw new Error(`knip left no report that can be read (${error.code ?? error.name})`);
  }
  const { folders, extensions } = sourceOf();
  const atLeast = folders.reduce((n, folder) => n + sourceFiles(path.join(ctx.root, folder), extensions), 0);
  const { findings, metrics } = read(report, { rel: ctx.rel, atLeast, source: folders.join(' ') });
  // Each kind was looked for (REQUIRED), so a rule with no finding is a count of 0, as its class reads it (#2589).
  return { version: ctx.npmVersion('knip'), findings: [...findings, ...[...new Set(Object.values(RULES))].map((rule) => ({ rule, count: 0 }))], metrics };
}
