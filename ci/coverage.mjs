// A cloud run's coverage, read from its json-summary or its LCOV, for report.mjs and the quality writer: no threshold, no gate.
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from '../lib/files.mjs';
import { appRelative, product } from '../lib/product.mjs';
import { laneOf, lcovFiles, lcovSummary } from './lcov.mjs';

export const METRICS = ['lines', 'statements', 'branches', 'functions'];

/** What a coverage run measures: code by its extension in src and functions/; survey-1757.test.mjs holds run-tests.sh's equal. */
export const COVERAGE_SCOPE = Object.freeze(['--coverage.include=src/**/*.{js,jsx,mjs,cjs,ts,tsx}', '--coverage.include=functions/**/*.{js,mjs,ts}', '--coverage.exclude=src/test/**', '--coverage.exclude=**/*.generated.*', '--coverage.exclude=**/*.d.ts']);

/**
 * A report folder's coverage as a json-summary, or null when it was not taken: Vitest's own where it wrote one, else
 * the merged LCOV of the run over the `measured` files (#1539), its `lcov` naming the lanes and the files not loaded.
 * @param {string} dir @param {{ measured?: (() => string[]) | null, appDir?: string }} [options]
 */
export function readCoverage(dir, { measured = null, appDir = product().appDir } = {}) {
  const vitest = readJson(path.join(dir, 'coverage', 'coverage-summary.json'));
  if (vitest || !measured) return vitest;
  const files = lcovFiles(dir);
  if (!files.length) return null;
  try {
    const summary = lcovSummary(files.map((f) => fs.readFileSync(f, 'utf8')), new Set(measured()), appDir);
    return { ...summary, lcov: { lanes: files.map(laneOf).filter(Boolean), ...summary.lcov } };
  } catch {
    return null;
  }
}

const pct = (covered, total) => (total > 0 ? Math.round((covered / total) * 10000) / 100 : null);

/** A metric the source does not carry (null) stays null in every part, never 0 of 0. */
const figure = (entry) => (entry === null ? { pct: null, covered: null, total: null } : { pct: pct(entry?.covered ?? 0, entry?.total ?? 0), covered: entry?.covered ?? 0, total: entry?.total ?? 0 });

export function coverageTotals(summary) {
  if (!summary?.total) return null;
  return Object.fromEntries(METRICS.map((metric) => [metric, figure(summary.total[metric])]));
}

/** The directory a source file counts under: its first folder in src, a page's own folder under pages, else "(root)". */
export function dirOf(file, appDir = product().appDir) {
  const own = appRelative(file, appDir);
  const rel = (appDir !== '.' && own.startsWith(`${appDir}/`) ? own.slice(appDir.length + 1) : own).replace(/^src\//, '');
  const parts = rel.split('/');
  if (parts.length === 1) return '(root)';
  if (parts[0] === 'pages' && parts.length > 2) return `pages/${parts[1]}`;
  return parts[0];
}

/** v8's per-file data as istanbul's json reporter writes it (coverage-final.json), or null when it was not taken. */
const readCoverageFinal = (dir) => readJson(path.join(dir, 'coverage', 'coverage-final.json'));

const readChangedLines = (file) => (file ? readJson(file) : null);

/**
 * The coverage of the changed lines `context` names, lines and branches by istanbul's rule, over the files measured:
 * a pct is null when nothing changed was measured, never 0 or 100; `{ error }` when the context has no base.
 */
export function changedCoverage(final, context, root = process.cwd()) {
  if (!final || !context) return null;
  if (!context.files) return { error: context.error ?? 'the changed lines name no files' };
  const lines = { covered: 0, total: 0 };
  const branches = { covered: 0, total: 0 };
  let files = 0;
  for (const [key, data] of Object.entries(final)) {
    const ranges = context.files[path.isAbsolute(key) ? path.relative(root, key) : key];
    if (!ranges) continue;
    const changed = (line) => ranges.some(([first, last]) => line >= first && line <= last);
    const hits = new Map();
    for (const [id, loc] of Object.entries(data.statementMap ?? {})) {
      const line = loc?.start?.line;
      if (changed(line)) hits.set(line, Math.max(hits.get(line) ?? 0, data.s?.[id] ?? 0));
    }
    let counted = hits.size;
    lines.total += hits.size;
    lines.covered += [...hits.values()].filter((n) => n > 0).length;
    for (const [id, branch] of Object.entries(data.branchMap ?? {})) {
      (branch.locations ?? []).forEach((loc, i) => {
        if (!changed(loc?.start?.line ?? branch.line)) return;
        counted += 1;
        branches.total += 1;
        if ((data.b?.[id]?.[i] ?? 0) > 0) branches.covered += 1;
      });
    }
    if (counted) files += 1;
  }
  return { base: context.base ?? null, files, lines: figure(lines), branches: figure(branches) };
}

const NOT_FILES = new Set(['total', 'lcov']);

export function coverageByDir(summary) {
  const dirs = new Map();
  for (const [file, entry] of Object.entries(summary ?? {})) {
    if (NOT_FILES.has(file)) continue;
    const dir = dirOf(file);
    const acc = dirs.get(dir) ?? { dir, files: 0, ...Object.fromEntries(METRICS.map((m) => [m, null])) };
    acc.files += 1;
    for (const metric of METRICS) {
      if (entry?.[metric] === null) continue;
      acc[metric] = { covered: (acc[metric]?.covered ?? 0) + (entry?.[metric]?.covered ?? 0), total: (acc[metric]?.total ?? 0) + (entry?.[metric]?.total ?? 0) };
    }
    dirs.set(dir, acc);
  }
  return [...dirs.values()]
    .map((acc) => ({ dir: acc.dir, files: acc.files, ...Object.fromEntries(METRICS.map((m) => [m, figure(acc[m])])) }))
    .sort((a, b) => (a.dir < b.dir ? -1 : 1));
}

/** A run summary's coverage fields from its report folder and the summary readCoverage made (null: not taken). */
export function coverageOf(dir, env, coverageSummary, survey) {
  return {
    coverage: coverageTotals(coverageSummary),
    ...(coverageSummary?.lcov ? { coverageSource: { ...coverageSummary.lcov, not_loaded: coverageSummary.lcov.not_loaded.length }, coverageNotLoaded: coverageSummary.lcov.not_loaded } : {}),
    // Set by the build, never by a label the caller chose.
    coverageBuild: env.VITEST_COVERAGE === '1',
    ...(survey ? { survey: true } : {}),
    changedCoverage: coverageSummary ? changedCoverage(readCoverageFinal(dir), readChangedLines(env.CHANGED_LINES)) : null,
  };
}
