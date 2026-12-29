#!/usr/bin/env node
// @ts-check
//   node rational-trains/ci/merge-parts.mjs <part report dir>... --out <dir> [--failed <why>]... [--expired <part>]...   (from the workspace the parts ran in)
//   node rational-trains/ci/merge-parts.mjs --record <file> [--app <dir>] [--vitest=<word>]... [--coverage=<arg>]...
// The parts of one run (#2225) as one report folder that report.mjs reads as one run's, once every part has arrived: the
// pass after the tests deferred by every part runs here once, on the merged coverage, then the one report and its verdict.
// --record is run-tests.sh's, in each part: the whole run's settings before the part narrows them. Exit 0 passed, 1 failed
// or not run (#2230: an --expired part never ran, its wait for room past its limit).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { mergeLaneLcov } from './lcov.mjs';
import { summaryLines, writeReport } from './report.mjs';
import { CLASS_TOOLS_FILE } from './static/classes.mjs';
import { stageLimits } from './static/run.mjs';
import { mergeUnfinished } from './unfinished.mjs';
import { isMain } from '../lib/main.mjs';
import { readJson } from '../lib/files.mjs';
import { productFact } from '../lib/product.mjs';
import { NOT_RUN } from '../lib/test-executor/port.mjs';

const RT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const RECORD = 'part-run.json';
const SETTINGS = ['SUITE_COMMAND', 'SUITE_REPORT', 'PRODUCT_LANES', 'SYSTEM_LANES', 'APP_SRC', 'RT_GATES', 'RT_STATIC_MISSING'];

/** @typedef {{ dir: string, plan: { part: number, parts: number, inputs: string, owners?: Record<string, number>, files?: Record<string, number[]> }, settings: Record<string, any>, summary: Record<string, any> }} Part */

/** @param {string} dir @param {string} name */
const read = (dir, name) => (fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), 'utf8') : null);
/** @param {string} dir @param {string} name */
const statusOf = (dir, name) => (read(dir, `${name}.status`) ?? '').trim();

/** One status for several parts: theirs where all agree, else the first failing exit; a missing or garbled one fails. @param {string[]} values */
export function mergedStatus(values) {
  if (values.every((v) => v === values[0])) return values[0] ?? '';
  return values.find((v) => /^\d+$/.test(v) && v !== '0') ?? '1';
}

/** What its own files leave missing from a part, or null: its summary, its record, or the blob of a Vitest share it ran. @param {Part} p */
function unread(p) {
  const name = !p.summary ? 'summary.json' : !p.settings ? RECORD : null;
  if (name) return `its ${name} is missing or unreadable`;
  const ranVitest = Number(p.plan.files?.vitest?.[p.plan.part - 1]) > 0;
  return ranVitest && !fs.existsSync(path.join(p.dir, 'vitest-blob')) ? 'it ran Vitest and left no blob report (vitest-blob/)' : null;
}

/** Why `p` stays out of the merge whose reference part is `first`, or null. @param {Part} p @param {Part} first @param {Part[]} taken */
function problemOf(p, first, taken) {
  const name = `part ${p.plan.part}/${p.plan.parts}`;
  if (p.plan.inputs !== first.plan.inputs || p.plan.parts !== first.plan.parts) return `${name} (${p.dir}) was split from other inputs than part ${first.plan.part}/${first.plan.parts}`;
  const missing = unread(p);
  if (missing) return `${name} left no report of its own: ${missing} (${p.dir})`;
  if (p.summary.commit !== first.summary?.commit) return `${name} tested ${p.summary.commit ?? 'no named commit'}, not ${first.summary?.commit ?? 'no named commit'}`;
  return taken.some((q) => q.plan.part === p.plan.part) ? `${name} arrived twice (${p.dir})` : null;
}

/**
 * The parts that arrived whole, in order, and what keeps any other out: a part of n missing, twice, of another split or
 * commit, or with no report of its own.
 * @param {string[]} dirs @returns {{ count: number | null, parts: Part[], problems: string[] }}
 */
export function partsOf(dirs) {
  const problems = [];
  /** @type {Part[]} */
  const found = [];
  for (const dir of dirs) {
    const plan = readJson(path.join(dir, 'part.json'));
    if (Number.isInteger(plan?.part)) found.push({ dir, plan, settings: readJson(path.join(dir, RECORD)), summary: readJson(path.join(dir, 'summary.json')) });
    else problems.push(`${dir} is no part: its part.json is missing or unreadable`);
  }
  if (!found.length) return { count: null, parts: [], problems: [...problems, 'no part arrived'] };
  const first = found.find((p) => !unread(p)) ?? found[0];
  const count = first.plan.parts;
  /** @type {Part[]} */
  const parts = [];
  for (const p of found) {
    const problem = problemOf(p, first, parts);
    if (problem) problems.push(problem);
    else parts.push(p);
  }
  for (let k = 1; k <= count; k += 1) if (!found.some((p) => p.plan.part === k && p.plan.inputs === first.plan.inputs)) problems.push(`part ${k}/${count} is missing`);
  return { count, parts: parts.sort((x, y) => x.plan.part - y.plan.part), problems };
}

/** The pass after the tests (AFTER_TESTS) on the merged LCOV, as run-tests.sh starts it in a run in one piece. @param {string} out @param {Record<string, any>} settings */
export function runAfterTests(out, settings) {
  const env = { ...process.env, RT_STATIC_LIMIT_MS: process.env.RUN_STATIC_LIMIT_MS ?? '', RT_IMPORT_ROOTS: process.env.RUN_IMPORT_ROOTS ?? '', RT_PRODUCT_ADAPTER: process.env.RUN_PRODUCT_ADAPTER ?? '', RT_GATES: settings.RT_GATES ?? '' };
  const r = spawnSync(process.execPath, [path.join(RT, 'ci/static/run.mjs'), '--report', out, '--after-tests'], { env, encoding: 'utf8', timeout: (stageLimits().stageSeconds + 10) * 1000 });
  fs.appendFileSync(path.join(out, 'static.txt'), `${r.stdout ?? ''}${r.stderr ?? ''}the after-tests pass's exit status: ${r.status ?? r.signal}\n`);
}

/**
 * Vitest's own merge of the parts' blob reports, their coverage with them, by the command each part ran it with.
 * @param {Part[]} parts @param {string} out @param {Record<string, any>} settings
 */
function mergeVitest(parts, out, settings) {
  const blobs = path.join(out, 'vitest-blob');
  for (const p of parts) if (fs.existsSync(path.join(p.dir, 'vitest-blob'))) fs.cpSync(path.join(p.dir, 'vitest-blob'), blobs, { recursive: true });
  const into = '--coverage.reportsDirectory=';
  const coverage = (settings.coverage ?? []).filter((/** @type {string} */ a) => !a.startsWith(into));
  const [bin, ...words] = settings.vitest ?? [];
  const args = [...words, `--merge-reports=${blobs}`, ...(coverage.length ? [...coverage, `${into}${path.join(out, 'coverage')}`] : []), '--reporter=default', '--reporter=json', `--outputFile.json=${path.join(out, 'vitest.json')}`, `--reporter=${path.join(RT, 'ci/vitest-retries.mjs')}`];
  const r = bin ? spawnSync(bin, args, { cwd: settings.app ?? '.', encoding: 'utf8', env: { ...process.env, VITEST_RETRIES: path.join(out, 'vitest-retries.json') } }) : { status: null, stdout: '', stderr: 'no Vitest command was recorded' };
  const said = parts.map((p) => `== part ${p.plan.part}: ${read(p.dir, 'vitest.txt') ?? 'no output'}`).join('\n');
  fs.writeFileSync(path.join(out, 'vitest.txt'), `${said}\n== the merge of their blob reports\n${r.stdout ?? ''}${r.stderr ?? ''}`);
  const ran = parts.map((p) => statusOf(p.dir, 'vitest')).filter((s) => s !== 'none');
  fs.writeFileSync(path.join(out, 'vitest.status'), `${mergedStatus([...ran, String(r.status ?? 1)])}\n`);
}

/** @typedef {(p: Part | undefined, name: string) => void} Copy */

/** A copier of a part's file or folder into `out`, where it is there. @param {string} out @returns {Copy} */
const copier = (out) => (p, name) => {
  if (!p || !fs.existsSync(path.join(p.dir, name))) return;
  fs.mkdirSync(path.dirname(path.join(out, name)), { recursive: true });
  fs.cpSync(path.join(p.dir, name), path.join(out, name), { recursive: true });
};

/** The checks and lanes: those every part runs whole, the system lanes split across them, the extra lanes from their owners. @param {Part[]} parts @param {string} out @param {Copy} copy @param {(key: string) => Part | undefined} owner */
function mergeLanes(parts, out, copy, owner) {
  // Every part runs these whole: the first part that failed one speaks for it.
  for (const name of ['lint', 'format', 'typecheck', 'smoke', 'copy']) {
    const worst = parts.find((p) => !['0', 'absent', 'skipped'].includes(statusOf(p.dir, name))) ?? parts[0];
    for (const ext of ['txt', 'status', 'json']) copy(worst, `${name}.${ext}`);
  }
  for (const name of ['checks.json', 'test-selection.json']) copy(parts[0], name);
  // The system lanes' files are split: their outputs joined, so the report sums their node --test summaries.
  for (const lane of ['reviewer', 'ci']) {
    fs.writeFileSync(path.join(out, `${lane}.txt`), parts.map((p) => `== part ${p.plan.part}/${p.plan.parts}\n${read(p.dir, `${lane}.txt`) ?? 'no output'}`).join('\n'));
    fs.writeFileSync(path.join(out, `${lane}.status`), `${mergedStatus(parts.map((p) => statusOf(p.dir, lane)))}\n`);
    const files = parts.map((p) => read(p.dir, `${lane}-files.jsonl`));
    if (files.some((f) => f !== null)) fs.writeFileSync(path.join(out, `${lane}-files.jsonl`), files.join(''));
  }
  for (const key of Object.keys(parts[0]?.plan.owners ?? {}).filter((k) => k.startsWith('lane-'))) for (const name of [`${key}.txt`, `${key}.status`, `junit/${key}`]) copy(owner(key), name);
}

/** The main suite: its owner's where one part ran it whole, Vitest's merge where the parts split it, else no suite. @param {Part[]} parts @param {string} out @param {Copy} copy @param {Part | undefined} suite */
function mergeSuite(parts, out, copy, suite) {
  if (suite) for (const name of ['vitest.txt', 'vitest.status', 'vitest.json', 'vitest-retries.json', 'junit/suite', 'coverage']) copy(suite, name);
  else if (parts.some((p) => fs.existsSync(path.join(p.dir, 'vitest-blob')))) mergeVitest(parts, out, parts[0].settings);
  else for (const name of ['vitest.txt', 'vitest.status']) copy(parts[0], name);
}

/** What run-tests.sh hands report.mjs, for the merged folder. @param {string} out @param {Part[]} parts @param {Record<string, any>} settings */
function reportEnv(out, parts, settings) {
  const stage = (/** @type {string} */ name) => statusOf(out, name);
  return {
    ...process.env,
    ...Object.fromEntries(SETTINGS.map((k) => [k, String(settings[k] ?? '')])),
    ...{ LINT_STATUS: stage('lint'), FORMAT_STATUS: stage('format'), TYPECHECK_STATUS: stage('typecheck'), REVIEWER_STATUS: stage('reviewer'), CI_STATUS: stage('ci'), VITEST_STATUS: stage('vitest') },
    ...{ TYPING_CONTEXT: path.join(RT, 'ci/typing-context.json'), CHANGED_LINES: path.join(RT, 'ci/changed-lines.json'), STATIC_CONTEXT: path.join(RT, 'ci/static-context.json') },
    RUN_SECONDS: String(Math.max(0, ...parts.map((p) => Number(p.summary.seconds) || 0))),
    RUN_VERSION: String(parts[0]?.summary.version ?? ''),
  };
}

/**
 * Merges the parts in `dirs` into `out` and writes its report and verdict. `afterTests` and `report` are the tests' stand-ins
 * for the static pass and report.mjs's options; `failed` the launcher's word on parts whose run failed (#2236), `expired`
 * the parts that never ran, their wait for room past its limit, missing by no fault of the run (#2230).
 * @param {string[]} dirs @param {string} into @param {{ afterTests?: (out: string, settings: Record<string, any>) => unknown, report?: Record<string, any>, failed?: string[], expired?: number[] }} [options]
 */
export async function mergeParts(dirs, into, { afterTests = runAfterTests, report = {}, failed = [], expired = [] } = {}) {
  // Absolute, as Vitest's merge runs in the app's folder.
  const out = path.resolve(into);
  const { count, parts, problems: found } = partsOf(dirs);
  const never = new Set(expired.map((k) => `part ${k}/${count} is missing`));
  const problems = found.filter((p) => !never.has(p));
  fs.mkdirSync(out, { recursive: true });
  const settings = parts[0]?.settings ?? {};
  const owner = (/** @type {string} */ key) => parts.find((p) => p.plan.part === parts[0]?.plan.owners?.[key]);
  const copy = copier(out);
  mergeLanes(parts, out, copy, owner);
  mergeSuite(parts, out, copy, owner('suite'));
  // After Vitest's merge, which empties coverage/ as it starts.
  mergeLaneLcov(parts.map((p) => p.dir), out);
  for (const name of ['static', 'static.txt', CLASS_TOOLS_FILE]) copy(owner('static'), name);
  if (problems.length || expired.length) fs.appendFileSync(path.join(out, 'static.txt'), 'the pass after the tests did not run: the parts are not whole (parts.json)\n');
  else await afterTests(out, settings);
  mergeUnfinished(dirs, out);
  const neverRan = expired.map((k) => `part ${k}/${count} never ran: ${NOT_RUN.words}`);
  fs.writeFileSync(path.join(out, 'parts.json'), `${JSON.stringify({ count, inputs: parts[0]?.plan.inputs ?? null, parts: parts.map((p) => ({ part: p.plan.part, dir: p.dir })), problems: [...problems, ...failed], ...(neverRan.length ? { expired: neverRan } : {}) }, null, 2)}\n`);
  const short = writeReport(out, reportEnv(out, parts, settings), { gates: settings.RT_GATES || productFact('gates'), ...report });
  // The Node the parts ran on, read inside them (#2168), never the merging host's (#2236).
  const nodeVersion = parts.find((p) => p.summary.nodeVersion)?.summary.nodeVersion;
  if (!nodeVersion) return short;
  fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify({ ...short, nodeVersion }, null, 2));
  return { ...short, nodeVersion };
}

/** @param {string[]} argv */
async function main(argv) {
  const { values: v, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { out: { type: 'string' }, record: { type: 'string' }, app: { type: 'string', default: '.' }, vitest: { type: 'string', multiple: true, default: [] }, coverage: { type: 'string', multiple: true, default: [] }, failed: { type: 'string', multiple: true, default: [] }, expired: { type: 'string', multiple: true, default: [] } } });
  if (v.record) {
    fs.writeFileSync(v.record, `${JSON.stringify({ ...Object.fromEntries(SETTINGS.map((k) => [k, process.env[k] ?? ''])), RT_STATIC_MISSING: process.env.RUN_STATIC_MISSING ?? '', app: v.app, vitest: v.vitest, coverage: v.coverage }, null, 2)}\n`);
    return 0;
  }
  // No part dir is a run none of whose parts arrived: a failed verdict saying so, never a usage error.
  if (!v.out) throw new Error('<part report dir>... --out <dir> is needed, or --record <file>');
  const short = await mergeParts(positionals, v.out, { failed: v.failed, expired: v.expired.map(Number) });
  process.stdout.write(`${summaryLines(short).join('\n')}\n`);
  return short.verdict === 'PASSED' ? 0 : 1;
}

if (isMain(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`merge-parts: ${error instanceof Error ? error.message : error}\n`);
    return 2;
  });
}
