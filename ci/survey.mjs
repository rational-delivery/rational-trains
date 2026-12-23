#!/usr/bin/env node
// @ts-check
// node rational-trains/ci/survey.mjs [--cloud] (bin rt-survey): every product collector once in report mode, the suite's
// coverage within a limit, a report and draft baselines, committed to a new branch survey/<date>, never the current one.
// It gates nothing: exit 0 whatever it found, 1 when the survey could not be taken, 2 for a usage error.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { COVERAGE_SCOPE, coverageTotals, METRICS, readCoverage } from './coverage.mjs';
import { managerOf } from './runner-tag.mjs';
import { BASELINE_DIR, fetchRun, formatBaseline, ROOT, SURVEY_BASELINES, verdict, withoutPlaces } from './static/ratchet.mjs';
import { onPath } from './static/on-path.mjs';
import { readingOf } from './static/reading.mjs';
import { productAdapters } from './static/registry.mjs';
import { concurrencyOf, notApplicable, recordClasses, resultOf, runStage, stopOnSignal, waitsForTests } from './static/run.mjs';
import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { readJson } from '../lib/files.mjs';
import { CMD, NONE, product, productFact } from '../lib/product.mjs';
import { CLASS_STATE } from '../lib/seams/classes.mjs';
import { ANALYSIS_CLASSES } from '../lib/seams/validate.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { systemPrefix, systemRoot } from '../lib/system-root.mjs';
import { gcloudToken } from '../quality/journal.mjs';

const STATIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'static');
const USAGE = `node ${systemPrefix()}ci/survey.mjs [--cloud]`;
/** Where the drafts go when the product names no baseline folder (RT_STATIC_BASELINES=none). */
export const DRAFT_DIR = '.rational/baseline';
/** `timeout`'s exit at its limit (run-tests.sh), and the one this file gives a suite it stopped. */
const TIMED_OUT = 124;

export const coverageLimitMs = () => Number(loadSettings().get('surveyCoverageMinutes')) * 60_000;

/**
 * The product's collectors, from the adapters themselves (never baseline files), SYSTEM_ONLY ones left out (#741: a
 * generic tool may keep a system baseline too), each with its FROM_PATH commands and whether it waits for the tests;
 * the registry's product adapters too, read as their declarations and never imported, each in place of the system's (#461).
 * @param {{ staticDir?: string, adapters?: import('./static/registry.mjs').Adapters }} [options]
 * @returns {Promise<{ tool: string, fromPath: string[], afterTests: boolean }[]>}
 */
export async function collectors({ staticDir = STATIC_DIR, adapters = productAdapters() } = {}) {
  const out = [...adapters.tools].map(([tool, own]) => ({ tool, fromPath: own.declaration?.spec.applicable?.onPath ?? [], afterTests: false }));
  for (const file of fs.readdirSync(staticDir).filter((f) => /^[a-z][a-z0-9-]*\.mjs$/.test(f) && !adapters.tools.has(f.slice(0, -'.mjs'.length)))) {
    const tool = file.slice(0, -'.mjs'.length);
    const adapter = await import(pathToFileURL(path.join(staticDir, file)).href);
    if (typeof adapter.run === 'function' && adapter.SYSTEM_ONLY !== true) out.push({ tool, fromPath: adapter.FROM_PATH ?? [], afterTests: await waitsForTests(tool, { staticDir }) });
  }
  return out.sort((a, b) => (a.tool < b.tool ? -1 : 1));
}

/**
 * Every collector of one pass once, in report mode, through the stage; `local`: this machine's pass, where a missing
 * FROM_PATH is not applicable; `afterTests`: the AFTER_TESTS collectors, over the LCOV the coverage left in `reportDir`.
 * @param {{ reportDir: string, root?: string, staticDir?: string, appDir?: string, local?: boolean, afterTests?: boolean, has?: (bin: string) => boolean, running?: Set<() => void> | null, log?: (line: string) => void, adapters?: import('./static/registry.mjs').Adapters, limitMs?: number, scale?: number }} options
 */
export async function surveyStatic({ reportDir, root = ROOT, staticDir = STATIC_DIR, appDir, local = false, afterTests = false, has = onPath, running = null, log = () => {}, adapters = productAdapters({ root }), limitMs, scale }) {
  const baselineDir = path.join(reportDir, SURVEY_BASELINES);
  fs.mkdirSync(path.join(reportDir, 'static'), { recursive: true });
  fs.mkdirSync(baselineDir, { recursive: true });
  const every = await collectors({ staticDir, adapters });
  for (const { tool } of every) fs.writeFileSync(path.join(baselineDir, `${tool}.json`), formatBaseline({ tool, mode: 'report', rules: {}, reportOnly: {} }));
  const all = every.filter((c) => c.afterTests === afterTests);
  const missing = all.map((c) => ({ tool: c.tool, absent: local ? c.fromPath.filter((bin) => !has(bin)) : [] })).filter((c) => c.absent.length);
  const runnable = all.map((c) => c.tool).filter((tool) => !missing.some((m) => m.tool === tool));
  const concurrency = local ? concurrencyOf() : Infinity;
  const ran = runnable.length ? await runStage({ root, staticDir, baselineDir, reportDir, appDir, only: runnable, local, afterTests, running, concurrency, changed: null, log, has, gates: null, adapters, limitMs, scale, whole: true, record: {} }) : [];
  const absent = await Promise.all(
    missing.map(async (m) => {
      const files = await notApplicable(m.tool, { root, staticDir, appDir, adapters }).catch(() => null);
      return resultOf(m.tool, 'report', { notApplicable: true, reason: [files, `${m.absent.join(', ')} not installed`].filter(Boolean).join('; ') });
    })
  );
  for (const r of absent) fs.writeFileSync(path.join(reportDir, 'static', `${r.tool}.json`), `${JSON.stringify(r, null, 2)}\n`);
  return [...ran, ...absent].sort((a, b) => (a.tool < b.tool ? -1 : 1));
}

/**
 * `cmd` in a process group of its own, stopped whole at `ms`: its exit code (127: it could not be started), or
 * 'timed out'. @param {string} cmd @param {string[]} args @param {{ cwd: string, ms: number, running?: Set<() => void> | null }} options
 * @returns {Promise<number | 'timed out'>}
 */
const limited = (cmd, args, { cwd, ms, running = null }) =>
  new Promise((resolve) => {
    if (ms <= 0) return resolve('timed out');
    const child = spawn(cmd, args, { cwd, detached: true, stdio: ['ignore', 'ignore', 'inherit'] });
    const kill = () => {
      if (Number.isInteger(child.pid) && /** @type {number} */ (child.pid) > 1) {
        try {
          process.kill(-(/** @type {number} */ (child.pid)), 'SIGKILL');
        } catch {
          // Already gone.
        }
      }
    };
    running?.add(kill);
    const done = (/** @type {number | 'timed out'} */ answer) => {
      clearTimeout(timer);
      running?.delete(kill);
      resolve(answer);
    };
    const timer = setTimeout(() => {
      kill();
      done('timed out');
    }, ms);
    child.on('error', () => done(127));
    child.on('exit', (code, signal) => done(code ?? 128 + (signal ? os.constants.signals[signal] : 0)));
  });

/** @param {string | null} command @param {string | null} report */
const notVitest = (command, report) => command === NONE || report === NONE || !!command?.startsWith(CMD) || !!report?.startsWith('junit-xml:');

/**
 * The product's suite once with v8 coverage as the cloud run takes it, within `limitMs`: totals and exit, or why none.
 * @param {{ dir: string, limitMs: number, root?: string, appDir?: string, fact?: (key: string) => string | null, running?: Set<() => void> | null }} options
 * @returns {Promise<{ totals?: ReturnType<typeof coverageTotals>, reason?: string, exit: number | null }>}
 */
export async function surveyCoverage({ dir, limitMs, root = ROOT, appDir = product().appDir, fact = productFact, running = null }) {
  const [command, report] = [fact('testCommand'), fact('testReport')];
  if (notVitest(command, report)) return { reason: `the suite is not Vitest's own (RT_TEST_COMMAND ${command ?? 'unset'}, RT_TEST_REPORT ${report ?? 'unset'}), and the coverage read here is Vitest's`, exit: null };
  const app = path.join(root, appDir);
  const pkg = readJson(path.join(app, 'package.json'), {});
  let pm;
  try {
    pm = managerOf(root);
  } catch (error) {
    return { reason: String(/** @type {Error} */ (error).message), exit: null };
  }
  if (!command && !Object.hasOwn({ ...pkg?.dependencies, ...pkg?.devDependencies }, 'vitest')) return { reason: `the app (${appDir}) does not install vitest, and RT_TEST_COMMAND names no suite`, exit: null };
  const args = ['--coverage.enabled', '--coverage.provider=v8', '--coverage.reportOnFailure', '--coverage.reporter=json-summary', '--coverage.reporter=lcovonly', `--coverage.reportsDirectory=${path.join(dir, 'coverage')}`, ...COVERAGE_SCOPE, '--testTimeout=15000'];
  const end = Date.now() + limitMs;
  const timedOut = { reason: `timed out after ${limitMs / 60_000} min`, exit: TIMED_OUT };
  if (!command && pkg?.scripts?.pretest) {
    const pre = await limited(pm, ['run', 'pretest'], { cwd: app, ms: end - Date.now(), running });
    if (pre === 'timed out') return timedOut;
    if (pre !== 0) return { reason: `its pretest exited ${pre}`, exit: pre };
  }
  const [cmd, argv] = command ? [pm, ['run', command, ...(pm === 'npm' ? ['--'] : []), ...args]] : pm === 'npm' ? ['npx', ['--no', 'vitest', 'run', ...args]] : ['pnpm', ['exec', 'vitest', 'run', ...args]];
  const exit = await limited(cmd, argv, { cwd: app, ms: end - Date.now(), running });
  if (exit === 'timed out') return timedOut;
  const totals = coverageTotals(readCoverage(dir));
  return totals ? { totals, exit } : { reason: `the suite left no coverage (${exit === 127 ? `${cmd} could not be started` : `exit ${exit}`})`, exit };
}

/**
 * The draft baseline of every collector that ran, with the reading its counts came from (#2603); an existing baseline file is kept, as a draft over it would be a raise.
 * @param {({ tool: string, status: string, rules: Record<string, { count: number }> } & import('./static/reading.mjs').Taken)[]} results
 * @param {{ root?: string, dir: string, date: string, commit: string }} options  `dir` relative to the root
 * @returns {{ tool: string, file: string, text?: string, rules?: [string, number][], kept?: boolean }[]}
 */
export function drafts(results, { root = ROOT, dir, date, commit }) {
  return results
    .filter((r) => r.status === 'ok')
    .map((r) => {
      const file = `${dir}/${r.tool}.json`;
      if (fs.existsSync(path.join(root, file))) return { tool: r.tool, file, kept: true };
      const rules = /** @type {[string, number][]} */ (Object.entries(r.rules).map(([rule, v]) => [rule, v.count]));
      const note = `a draft of rt-survey's, ${date} at ${commit}: that day's counts, held in report for the first train (#1757)`;
      return { tool: r.tool, file, text: formatBaseline({ tool: r.tool, mode: 'report', note, reading: readingOf({ commit, date }, r), rules: Object.fromEntries(rules), reportOnly: {} }), rules };
    });
}

const cell = (/** @type {unknown} */ text) => String(text ?? '').replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|');
const plural = (/** @type {number} */ n, /** @type {string} */ word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What a class expects, for whoever maps it: a count of findings, or a figure and which way is better. @param {string} id */
const expected = (id) => ((c) => `${c?.measures}: ${c?.result.kind === 'figure' ? `a figure, ${c.result.direction} is better` : 'a count of findings'}`)(ANALYSIS_CLASSES.find((c) => c.id === id));

/**
 * The classes first (#2589): each with what measured it or why nothing did, then the unmapped to map first. The suite's own
 * coverage, which the survey takes, measures `coverage` where no tool did.
 * @param {import('./static/classes.mjs').ClassState[] | null | undefined} classes @param {string | null} shares
 */
function classSection(classes, shares) {
  if (!classes) return ['## By class', '', 'Not read: the static stage left no record of its tools.', ''];
  const rows = classes.map((c) => (c.class === 'coverage' && shares && ![CLASS_STATE.measured, CLASS_STATE.inapplicable].includes(c.state) ? { ...c, state: CLASS_STATE.measured, reason: `the suite: ${shares}` } : c));
  const unmapped = rows.filter((c) => c.state === CLASS_STATE.unmapped);
  return [
    '## By class',
    '',
    '| class | state | measured by, or why not |',
    '|---|---|---|',
    ...rows.map((c) => `| ${c.class} | ${c.state} | ${cell(c.reason)} |`),
    '',
    ...(unmapped.length ? ['### What to map first', '', ...unmapped.map((c) => `- \`${c.class}\`, ${expected(c.class)}`), '', 'A tool of yours serves a class by its declaration (`spec.classes`, in the folder `RT_STATIC_ADAPTERS` names); a class that does not apply here says why in the record `RT_ANALYSIS_CLASSES` names.', ''] : []),
  ];
}

/**
 * Where the repository stands, as Markdown: the classes, each figure, what was not measurable, the drafts, and what to enforce first.
 * @param {{ date: string, commit: string, where: string, classes?: import('./static/classes.mjs').ClassState[] | null, results: any[], coverage: { totals?: any, reason?: string }, drafts: ReturnType<typeof drafts>, branch: string, dir: string, none: boolean }} s
 */
export function reportText({ date, commit, where, classes, results, coverage, drafts: list, branch, dir, none }) {
  const ok = results.filter((r) => r.status === 'ok');
  const figure = (r) => (r.status === 'ok' ? `${plural(r.total, 'finding')} in ${plural(Object.keys(r.rules).length, 'rule')}${r.version ? `, version ${r.version}` : ''}${r.reason ? `; ${r.reason}` : ''}` : r.reason);
  const shares = coverage.totals ? METRICS.map((m) => `${m} ${coverage.totals[m].pct ?? '–'}%`).join(', ') : null;
  const unmeasured = [...results.filter((r) => r.status !== 'ok').map((r) => `- \`${r.tool}\`: ${r.status}: ${cell(r.reason)}`), ...(shares ? [] : [`- coverage: not measured: ${cell(coverage.reason)}`])];
  const first = ok.filter((r) => !r.reportOnly && !list.some((d) => d.tool === r.tool && d.kept)).sort((a, b) => a.total - b.total || (a.tool < b.tool ? -1 : 1));
  const accept = `On the branch \`${branch}\`, in \`${dir}/\`, mode \`report\`: a pull request that merges the branch accepts them${none ? `, with \`RT_STATIC_BASELINES=${dir}\` in place of \`none\` in rational-trains.product.conf` : ''}.`;
  return [
    `# rt-survey, ${date}`,
    '',
    `Where this repository stands at \`${commit}\`, measured ${where}. Nothing here gates anything: every collector ran in report mode, whatever its baseline says.`,
    '',
    ...classSection(classes, shares),
    '## The figures',
    '',
    '| collector | status | what it found |',
    '|---|---|---|',
    ...results.map((r) => `| ${r.tool} | ${r.status} | ${cell(figure(r))} |`),
    `| coverage | ${shares ? 'measured' : 'not measured'} | ${cell(shares ?? coverage.reason)} |`,
    '',
    '## Not measured, and why',
    '',
    ...(unmeasured.length ? unmeasured : ['Everything was measured.']),
    '',
    '## The draft baselines',
    '',
    list.some((d) => !d.kept) ? accept : list.length ? 'None new: the product has a baseline for every tool that ran.' : 'None: no collector ran.',
    ...list.map((d) => `- \`${d.file}\`: ${d.kept ? 'the product has it already, and keeps it' : d.rules?.length ? d.rules.map(([rule, n]) => `${rule} ${n}`).join(', ') : 'no findings'}`),
    '',
    '## What to switch to enforce first',
    '',
    ...(first.length ? first.map((r, i) => `${i + 1}. \`${r.tool}\`, ${plural(r.total, 'finding')}${r.total ? '' : ': enforcing it holds nothing back, and fails every new finding'}`) : [ok.length ? 'Nothing new: every tool that ran has its baseline already, or is report-only.' : 'Nothing yet: no collector ran.']),
    ...ok.filter((r) => r.reportOnly).map((r) => `- \`${r.tool}\` stays in report: ${r.reportOnly}`),
    '',
  ].join('\n');
}

export const gitIn =
  (/** @type {string} */ root) =>
  (/** @type {string[]} */ args, /** @type {{ env?: Record<string, string>, input?: string }} */ { env = {}, input } = {}) =>
    execFileSync('git', args, { cwd: root, env: { ...process.env, ...env }, input, encoding: 'utf8', stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], timeout: 60_000 });

/** The first of survey/<date>, survey/<date>-2, … that names no branch. @param {string} date @param {ReturnType<typeof gitIn>} git */
export function freeBranch(date, git) {
  for (let n = 1; ; n += 1) {
    const name = `survey/${date}${n > 1 ? `-${n}` : ''}`;
    try {
      git(['show-ref', '--verify', '--quiet', `refs/heads/${name}`]);
    } catch {
      return name;
    }
  }
}

/**
 * `files` committed over HEAD as the new branch `branch` through a scratch index: nothing else moves, no branch is moved.
 * @param {{ branch: string, files: [string, string][], message: string, git: ReturnType<typeof gitIn> }} options @returns {string} the commit
 */
export function writeBranch({ branch, files, message, git }) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-survey-index-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(scratch, 'index') };
    git(['read-tree', 'HEAD'], { env });
    for (const [file, text] of files) git(['update-index', '--add', '--cacheinfo', `100644,${git(['hash-object', '-w', '--stdin'], { input: text }).trim()},${file}`], { env });
    const commit = git(['commit-tree', git(['write-tree'], { env }).trim(), '-p', 'HEAD', '-m', message]).trim();
    git(['update-ref', `refs/heads/${branch}`, commit, '']);
    return commit;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** The survey through cloud-test.sh --survey, read back from its report: null when no report came back. */
async function inTheCloud(branch) {
  const { cloudRunCache } = await import('../train/queue-skip.mjs');
  const cacheFile = cloudRunCache(branch).replace(/\.json$/, '.survey.json');
  const before = readJson(cacheFile)?.run;
  spawnSync(path.join(systemRoot(), 'ci', 'cloud-test.sh'), ['--survey'], { cwd: ROOT, stdio: 'inherit' });
  const cache = readJson(cacheFile);
  if (!cache?.verdict || cache.run === before) return null;
  const work = fetchRun(cache.run);
  const results = fs.readdirSync(path.join(work, 'static')).map((f) => readJson(path.join(work, 'static', f))).filter((r) => r?.tool);
  const status = cache.vitest?.status ?? null;
  const reason = status === TIMED_OUT ? `timed out after ${coverageLimitMs() / 60_000} min` : `the cloud run left none (the suite's exit ${status ?? 'unknown'})`;
  return { work, results, classes: cache.staticAnalysis?.classes ?? null, coverage: cache.coverage ? { totals: cache.coverage, exit: status } : { reason, exit: status }, where: `in the cloud, run ${cache.run}${cache.report ? ` (${cache.report})` : ''}` };
}

/**
 * This machine's survey, in the cloud run's order: the first pass, the suite's coverage, then the AFTER_TESTS collectors
 * over its LCOV, every result in `reportDir`. @param {{ reportDir: string, limitMs?: number, has?: (bin: string) => boolean, running?: Set<() => void> | null }} options
 */
export async function surveyHere({ reportDir, limitMs = coverageLimitMs(), has = onPath, running = null }) {
  const first = await surveyStatic({ reportDir, local: true, has, running });
  const coverage = await surveyCoverage({ dir: reportDir, limitMs, running });
  const after = await surveyStatic({ reportDir, local: true, afterTests: true, has, running });
  await recordClasses(reportDir, { has });
  return { classes: judged(reportDir).classes ?? null, results: [...first, ...after].sort((a, b) => (a.tool < b.tool ? -1 : 1)), coverage };
}

/** The survey's verdict, by the report-mode baselines its stage ran by. @param {string} work */
const judged = (work) => verdict({ reportDir: work, baselineDir: [path.join(work, SURVEY_BASELINES)], noBaselines: false, gates: null, missing: 'warn', survey: true });

/** A local survey's rows: label survey, survey and coverage_build true, so no pass rate counts it; none with no coverage, which freshness would read as a nightly coverage build (#1087). Never throws. */
export async function journal({ work, coverage, branch, commit }) {
  if (!coverage.totals) return "not written (no coverage was measured: a survey's row is a coverage build, and freshness would count this one as the nightly's)";
  const run = `${new Date().toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-')}_${branch.replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 100)}_${commit}_${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(path.join(work, 'static-verdict.json'), JSON.stringify(withoutPlaces(judged(work))));
  const passed = coverage.exit === null || coverage.exit === 0;
  fs.writeFileSync(path.join(work, 'summary.json'), JSON.stringify({ run, branch, commit, label: 'survey', verdict: passed ? 'PASSED' : 'FAILED', coverage: coverage.totals, coverageBuild: true, survey: true }));
  let token;
  try {
    token = gcloudToken();
  } catch (error) {
    return `not written (no gcloud token: ${String(/** @type {Error} */ (error).message).split('\n')[0]})`;
  }
  const { writeTestRun } = await import('../quality/write-test-run.mjs');
  const r = await writeTestRun({ report: work, run, source: 'survey', reportUploaded: false }, { token });
  return r.ok ? `written as ${run}` : `not written (${r.error})`;
}

async function main(argv) {
  const cloud = argv[0] === '--cloud';
  if (argv.length > (cloud ? 1 : 0)) {
    console.error(USAGE);
    return 2;
  }
  const git = gitIn(ROOT);
  const branchNow = git(['branch', '--show-current']).trim() || 'detached';
  const commit = `${git(['rev-parse', '--short', 'HEAD']).trim()}${git(['status', '--porcelain']).trim() ? '-dirty' : ''}`;
  let taken;
  if (cloud) taken = await inTheCloud(branchNow).catch((error) => console.error(`!! survey: ${String(error?.stderr || error?.message || error).trim().split('\n').at(-1)}`));
  else {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-survey-'));
    taken = { work, ...(await surveyHere({ reportDir: work, running: stopOnSignal() })), where: 'on this machine' };
  }
  if (!taken) {
    console.error('!! survey: the cloud run brought no report back (its log is above), or it could not be read: nothing was surveyed');
    return 1;
  }
  const date = new Date().toISOString().slice(0, 10);
  const dir = path.relative(ROOT, BASELINE_DIR ?? path.join(ROOT, DRAFT_DIR)).split(path.sep).join('/');
  const list = drafts(taken.results, { dir, date, commit });
  const branch = freeBranch(date, git);
  const report = reportText({ ...taken, date, commit, drafts: list, branch, dir, none: BASELINE_DIR === null });
  console.log(report);
  try {
    const files = /** @type {[string, string][]} */ ([...list.filter((d) => d.text).map((d) => [d.file, d.text]), [`${branch}/report.md`, report]]);
    const at = writeBranch({ branch, files, message: `rt-survey ${date}: where the repository stands, and draft baselines (#1757)`, git });
    console.log(`== survey: the branch ${branch} (${at.slice(0, 8)}) holds the report and ${plural(files.length - 1, 'draft baseline')}; push it and open a pull request to accept them`);
  } catch (error) {
    console.log(`!! survey: the branch was not written (${String(/** @type {any} */ (error)?.stderr || error).trim().split('\n')[0]}): the report above stands`);
  }
  if (!cloud) console.log(`== survey: the journal: ${await journal({ ...taken, branch: branchNow, commit })}`);
  fs.rmSync(taken.work, { recursive: true, force: true });
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
