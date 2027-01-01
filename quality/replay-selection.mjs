#!/usr/bin/env node
// @ts-check
// The test selection replayed over the last red full car runs, read-only: would an affected run have caught every file its full run failed?
//   node rational-trains/quality/replay-selection.mjs [--runs 50] [--always <globs>] [--triggers <globs>] [--json <file>]
// Each run's commit is checked out in one scratch worktree, removed at the end; Markdown on stdout.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { gcloudToken, ofRepo, query } from './journal.mjs';
import { portsOn } from './host.mjs';
import { valueOf } from '../lib/code-host/hosts.mjs';
import { isMain } from '../lib/main.mjs';
import { REPO_ROOT, loadProduct } from '../lib/product.mjs';
import { bqMs } from '../lib/time.mjs';
import { systemRoot } from '../lib/system-root.mjs';

const Q = '`{{project}}.{{dataset}}';
const SELECTOR = path.join(systemRoot(), 'ci', 'select-tests.mjs');
export const CANDIDATE = Object.freeze({
  always: 'src/test/doctrine/**',
  triggers: 'vite.config.mjs src/test/setup.js src/test/utils/** **/__mocks__/** **/*.generated.*',
});
const NEAR_MS = 48 * 3600 * 1000;

/**
 * The suite's files alone, the empty identity: a lane's (#459, #2223) is no file Vitest's selection could pick.
 * A journal whose views predate `scope` (setup.sh --views not run) has no affected run to leave out.
 * @param {number} limit @param {{ scoped?: boolean }} [o]
 */
export const redRunsSql = (limit, { scoped = true } = {}) => `
SELECT r.run_id, r.started_at, r.branch, r.\`commit\`, r.car_pr AS pr, ARRAY_AGG(f.path ORDER BY f.path) AS failed
FROM ${Q}.test_runs_cars\` AS r
JOIN ${Q}.test_files_latest\` AS f ON f.repo = r.repo AND f.run_id = r.run_id AND f.status = 'failed' AND IFNULL(f.suite, '') = ''
WHERE ${ofRepo('r')} AND r.verdict = 'FAILED' AND NOT IFNULL(r.dirty, FALSE) AND NOT IFNULL(r.coverage_build, FALSE)
  AND r.car_pr IS NOT NULL AND r.\`commit\` IS NOT NULL AND r.branch != 'main' AND NOT STARTS_WITH(r.branch, 'train/')${scoped ? " AND IFNULL(r.scope, 'full') = 'full'" : ''}
GROUP BY 1, 2, 3, 4, 5
ORDER BY r.started_at DESC
LIMIT ${Math.trunc(limit)}`;

export const evidenceSql = `
SELECT f.path, f.\`commit\`, f.status, r.branch, r.started_at
FROM ${Q}.test_files_latest\` AS f
JOIN ${Q}.test_runs_latest\` AS r ON r.repo = f.repo AND r.run_id = f.run_id
WHERE ${ofRepo('f')} AND NOT IFNULL(r.dirty, FALSE) AND NOT IFNULL(r.coverage_build, FALSE)
  AND f.path IN UNNEST(SPLIT(@paths, ',')) AND (f.status = 'failed' OR f.\`commit\` IN UNNEST(SPLIT(@commits, ',')))`;

/**
 * The failed files `selected` leaves out, each with the journal's evidence about it.
 * @param {{ branch: string, commit: string, started_at: string, failed: string[] }} run
 * @param {{ scope: string }} selection @param {string[]} selected
 * @param {{ path: string, commit: string, status: string, branch: string, started_at: string }[]} evidence
 */
export function missesOf(run, selection, selected, evidence) {
  if (selection.scope !== 'affected') return [];
  const at = bqMs(run.started_at) ?? 0;
  return run.failed
    .filter((file) => !selected.includes(file))
    .map((file) => {
      const mine = evidence.filter((e) => e.path === file);
      const flaky = mine.some((e) => e.commit === run.commit && e.status === 'passed');
      const near = (/** @type {typeof mine[number]} */ e) => e.status === 'failed' && e.branch !== run.branch && Math.abs((bqMs(e.started_at) ?? 0) - at) <= NEAR_MS;
      return { file, flaky, elsewhere: [...new Set(mine.filter(near).map((e) => e.branch))].sort() };
    });
}

/** @param {any[]} results */
export function render(results) {
  const replayed = results.filter((r) => r.selection);
  const misses = replayed.flatMap((r) => r.misses.map((/** @type {any} */ m) => ({ ...m, run: r })));
  const full = replayed.filter((r) => r.selection.scope === 'full').length;
  const lines = [
    `Runs replayed: ${replayed.length} (${full} full by the selector's own rules, ${replayed.length - full} affected); skipped: ${results.length - replayed.length}.`,
    `Failed files: ${replayed.reduce((n, r) => n + r.failed.length, 0)}; misses: ${misses.length} (flaky on their commit: ${misses.filter((m) => m.flaky).length}; red on another branch within 48 h: ${misses.filter((m) => !m.flaky && m.elsewhere.length).length}; neither: ${misses.filter((m) => !m.flaky && !m.elsewhere.length).length}).`,
    '',
    '| run | PR | scope | ran | failed | missed |',
    '|---|---|---|---|---|---|',
    ...results.map((r) =>
      r.selection
        ? `| \`${r.run_id}\` | #${r.pr} | ${r.selection.scope === 'full' ? `full (${r.selection.reason.replaceAll('|', '\\|')})` : `affected (${r.selection.changed.length} changed)`} | ${r.selection.scope === 'full' ? 'all' : r.selected.length} | ${r.failed.length} | ${r.misses.map((/** @type {any} */ m) => `\`${m.file}\`${m.flaky ? ' (flaky)' : m.elsewhere.length ? ` (red on ${m.elsewhere.length} other branches)` : ''}`).join('<br>') || '-'} |`
        : `| \`${r.run_id}\` | #${r.pr} | skipped: ${r.skipped} | | ${r.failed.length} | |`,
    ),
  ];
  return lines.join('\n');
}

/** @param {string[]} files */
async function listRelated(files, cwd = process.cwd()) {
  const require = createRequire(path.join(cwd, 'package.json'));
  const { createVitest } = await import(pathToFileURL(require.resolve('vitest/node')).href);
  const vitest = await createVitest('test', { related: files, watch: false, run: true, reporters: [] });
  try {
    return (await vitest.getRelevantTestSpecifications()).map((/** @type {any} */ s) => path.relative(cwd, s.moduleId)).sort();
  } finally {
    await vitest.close();
  }
}

/** @param {any} run @param {{ scratch: string, appDir: string, always: string, triggers: string }} o */
function replay(run, { scratch, appDir, always, triggers }) {
  const git = (/** @type {string[]} */ args, cwd = scratch) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const skip = (/** @type {string} */ skipped) => ({ ...run, skipped });
  let base;
  try {
    git(['checkout', '-q', '--detach', git(['rev-parse', '--verify', `${run.commit}^{commit}`])]);
    base = valueOf(portsOn().codeHost.pr(Number(run.pr), ['baseHead']))?.baseHead;
    git(['cat-file', '-e', `${base}^{commit}`]);
  } catch (error) {
    return skip(`commit or base not here (${String(/** @type {any} */ (error)?.stderr || error).trim().split('\n')[0].slice(0, 80)})`);
  }
  if (git(['status', '--porcelain'])) throw new Error(`the scratch worktree ${scratch} is not clean`);
  const selection = JSON.parse(execFileSync('node', [SELECTOR, '--dry', '--scope', 'affected', '--base', base, '--always', always, '--triggers', triggers], { cwd: scratch, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  if (selection.scope !== 'affected') return { ...run, selection, selected: [], misses: [] };
  const app = path.join(scratch, appDir);
  const modules = path.join(app, 'node_modules');
  fs.symlinkSync(path.join(REPO_ROOT, appDir, 'node_modules'), modules);
  try {
    const files = [...selection.changed, ...selection.always].map((f) => path.join(scratch, f));
    const listed = execFileSync('node', [import.meta.filename, '--list'], { cwd: app, encoding: 'utf8', input: JSON.stringify(files), stdio: ['pipe', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024 });
    return { ...run, selection, selected: JSON.parse(listed.trim().split('\n').at(-1) ?? '[]') };
  } finally {
    fs.unlinkSync(modules);
  }
}

/** @param {string[]} argv */
async function main(argv) {
  const { values } = parseArgs({ args: argv, options: { runs: { type: 'string', default: '50' }, always: { type: 'string', default: CANDIDATE.always }, triggers: { type: 'string', default: CANDIDATE.triggers }, json: { type: 'string' }, list: { type: 'boolean' } } });
  if (values.list) {
    process.stdout.write(`${JSON.stringify(await listRelated(JSON.parse(fs.readFileSync(0, 'utf8'))))}\n`);
    return 0;
  }
  const want = Number(values.runs);
  if (!Number.isInteger(want) || want < 1) throw new Error(`--runs takes a whole number, not ${values.runs}`);
  const token = gcloudToken();
  const red = await query(redRunsSql(want * 2), { token, from: 'write' }).catch((error) => {
    if (!/(?:Unrecognized name: scope|Name scope not found)\b/.test(String(error?.message))) throw error;
    return query(redRunsSql(want * 2, { scoped: false }), { token, from: 'write' });
  });
  /** @type {import('./journal.mjs').Row[]} */
  const runs = red.map((r) => ({ ...r, failed: /** @type {any[]} */ (r.failed).map((f) => f.v ?? f) }));
  const params = { paths: [...new Set(runs.flatMap((r) => r.failed))].join(','), commits: [...new Set(runs.map((r) => r.commit))].join(',') };
  const evidence = /** @type {any[]} */ (await query(evidenceSql, { token, params, from: 'write' }));
  const scratch = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'replay-selection-')), 'tree');
  // Vitest excludes **/node_modules/**: a scratch tree under one would list no test at all.
  if (scratch.split(path.sep).includes('node_modules')) throw new Error(`the scratch worktree ${scratch} is inside a node_modules folder: set TMPDIR elsewhere`);
  execFileSync('git', ['worktree', 'add', '-q', '--detach', scratch, 'HEAD'], { cwd: REPO_ROOT, stdio: 'ignore' });
  const results = [];
  try {
    const { appDir } = loadProduct();
    for (const run of runs) {
      if (results.filter((r) => r.selection).length >= want) break;
      const done = replay(run, { scratch, appDir, always: String(values.always), triggers: String(values.triggers) });
      const misses = done.selection ? missesOf(run, done.selection, done.selected, evidence) : [];
      results.push({ ...done, misses });
      process.stderr.write(`${run.run_id}: ${done.skipped ?? `${done.selection.scope}, ${misses.length} missed`}\n`);
    }
  } finally {
    execFileSync('git', ['worktree', 'remove', '--force', scratch], { cwd: REPO_ROOT, stdio: 'ignore' });
  }
  if (values.json) fs.writeFileSync(values.json, `${JSON.stringify(results, null, 2)}\n`);
  process.stdout.write(`${render(results)}\n`);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
