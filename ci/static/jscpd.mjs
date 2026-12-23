// jscpd: copy-paste in the app's source folder (#675), a tool of the static-analysis stage (#670).
// By the app's .jscpd.json: duplicated-lines, duplicated-tokens and clones per clone, and the share. A clone's two places are both findings, the first with its count and the second with 0, so either side of a paste is named.
import fs from 'node:fs';
import path from 'node:path';
import { inApp, product } from '../../lib/product.mjs';
import { copyPrefix, inCopy } from '../../lib/system-root.mjs';

const APP = product().appDir;
/** What it runs from the app's node_modules: without them it is not applicable. */
export const FROM_APP = ['jscpd'];
/** @public the analysis classes it serves (#2589): run.mjs and declare.mjs read it through import(), which knip cannot follow */
export const CLASSES = Object.freeze([
  { class: 'duplication', metric: 'percentage', unit: '%', direction: 'lower' },
  { class: 'duplication', metric: 'duplicated-lines', unit: 'lines', direction: 'lower' },
]);
const CONFIG = '.jscpd.json';
/** The config it is started with: without it, not applicable. */
export const FROM_ROOT = [inApp(CONFIG, APP)];
/** @public FROM_ROOT of another tree (#2659): run.mjs reads it through import(), which knip cannot follow @param {{ appDir: string }} tree */
export const fromRootOf = ({ appDir }) => [inApp(CONFIG, appDir)];
const REPORT = 'jscpd-report.json';

const whole = (value) => Number.isInteger(value) && value >= 0;
const refusal = (copy, config) => `the system's copy, which a product never measures: add "${copy}**" to "ignore" in ${config}`;

/**
 * Whether a config's `path`, from `appDir`, holds the copy with no `ignore` naming it: its share would count the copy's lines.
 * @param {{ path?: string | string[], ignore?: string[] }} config @param {string} appDir @param {string | null} copy
 */
export function readsCopy(config, appDir, copy) {
  if (!copy) return false;
  const holds = [config?.path ?? '.'].flat().some((p) => copy.startsWith(`${path.posix.join(appDir, String(p))}/`.replace(/^\.\//, '')));
  return holds && ![config?.ignore ?? []].flat().some((glob) => String(glob).includes(copy.slice(0, -1)));
}

function place(side, at) {
  if (side === null || typeof side !== 'object' || typeof side.name !== 'string' || !side.name) throw new Error(`jscpd's report names no file for ${at}`);
  if (!Number.isInteger(side.start) || side.start < 1) throw new Error(`jscpd's report gives no first line for ${at}`);
  return { file: side.name, line: side.start };
}

/** A jscpd JSON report as the adapter's result, without the version; throws unless the scan read something, or when it read the copy. */
export function read(report, { rel = (file) => file, config = inApp(CONFIG, APP), copy = copyPrefix() } = {}) {
  if (report === null || typeof report !== 'object' || !Array.isArray(report.duplicates)) throw new Error("jscpd's report has no list of clones");
  const total = report.statistics?.total;
  if (total === null || typeof total !== 'object') throw new Error("jscpd's report has no totals");
  for (const key of ['sources', 'lines', 'clones', 'duplicatedLines']) {
    if (!whole(total[key])) throw new Error(`jscpd's report has no whole number of ${key}`);
  }
  if (!Number.isFinite(total.percentage)) throw new Error("jscpd's report has no percentage");
  // The config asks jscpd to fail such a scan itself (failOnEmpty); this is the same question, asked of the report.
  if (total.sources === 0 || total.lines === 0) throw new Error(`jscpd scanned no file: check the scope in ${config}`);
  if (!whole(total.duplicatedTokens)) throw new Error("jscpd's report has no whole number of duplicatedTokens");

  // One entry per place, so a place is named once: a block copied three times is the first place of two clones.
  const places = new Map();
  const at = ({ file, line }) => {
    // A clone's count sits on its first place, and the share is the whole scan's: no filter afterwards can take the copy out.
    if (inCopy(rel(file), copy)) throw new Error(`jscpd scanned ${rel(file)}, in ${copy}, ${refusal(copy, config)}`);
    const key = `${rel(file)}\n${line}`;
    if (!places.has(key)) places.set(key, { file: rel(file), line, lines: 0, tokens: 0, clones: 0 });
    return places.get(key);
  };
  let lines = 0;
  let tokens = 0;
  report.duplicates.forEach((clone, i) => {
    const name = `clone ${i + 1}`;
    if (clone === null || typeof clone !== 'object') throw new Error(`jscpd's report: ${name} is not an object`);
    for (const key of ['lines', 'tokens']) {
      if (!Number.isInteger(clone[key]) || clone[key] < 1) throw new Error(`jscpd's report gives no whole number of ${key} for ${name}`);
    }
    const first = at(place(clone.firstFile, `${name}'s first place`));
    at(place(clone.secondFile, `${name}'s second place`));
    first.lines += clone.lines;
    first.tokens += clone.tokens;
    first.clones += 1;
    lines += clone.lines;
    tokens += clone.tokens;
  });
  const findings = [...places.values()].flatMap((p) => [
    { rule: 'duplicated-lines', file: p.file, line: p.line, count: p.lines },
    { rule: 'duplicated-tokens', file: p.file, line: p.line, count: p.tokens },
    { rule: 'clones', file: p.file, line: p.line, count: p.clones },
  ]);
  // The list must be the whole of what the totals count: one cut short would hold fewer lines and tokens, and pass.
  if (total.clones !== report.duplicates.length || total.duplicatedLines !== lines || total.duplicatedTokens !== tokens) {
    throw new Error(
      `jscpd's report disagrees with itself: its totals say ${total.clones} clones, ${total.duplicatedLines} duplicated lines and ${total.duplicatedTokens} duplicated tokens, its list has ${report.duplicates.length}, ${lines} and ${tokens}`
    );
  }
  // Two decimals, as jscpd prints it: the figure is shown, never compared.
  return { findings, metrics: { percentage: Math.round(total.percentage * 100) / 100 } };
}

/** Runs jscpd with `config` in `cwd` and reads its report, without the version; rt-jscpd.mjs shares it. */
export async function scan(ctx, { command, cwd, config, hint }) {
  const out = path.join(ctx.tmp, 'jscpd');
  const [cmd, ...pre] = command;
  const { code, signal } = await ctx.exec(cmd, [...pre, '--config', config, '--reporters', 'json', '--output', out, '--absolute', '--silent', '--no-tips', '--no-colors'], { cwd });
  // jscpd exits 0 when it has scanned, clones or not: anything else is a scan that failed.
  if (code !== 0) throw new Error(`jscpd ${signal ? `was killed by ${signal}` : `exited ${code}`}: ${hint}`);
  let report;
  try {
    report = JSON.parse(fs.readFileSync(path.join(out, REPORT), 'utf8'));
  } catch (error) {
    throw new Error(`jscpd left no report that can be read (${error.code ?? error.name})`);
  }
  return read(report, { rel: ctx.rel, config: inApp(config, cwd) });
}

export async function run(ctx, { copy = copyPrefix() } = {}) {
  const config = JSON.parse(fs.readFileSync(path.join(ctx.root, APP, CONFIG), 'utf8'));
  if (readsCopy(config, APP, copy)) throw new Error(`jscpd's config scans ${copy}, ${refusal(copy, inApp(CONFIG, APP))}`);
  // #1936: the app's own binary, as eslint's and knip's: an npm product's image has no pnpm to start it with.
  const found = await scan(ctx, { command: [ctx.appBin('jscpd')], cwd: APP, config: CONFIG, hint: `run \`${ctx.appBin('jscpd')}\` in ${APP} to see why` });
  return { version: ctx.npmVersion('jscpd'), ...found };
}
