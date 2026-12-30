#!/usr/bin/env node
// @ts-check
//   node rational-trains/quality/suite-time.mjs --train <issue>     the train report's section, printed
// A train's test time against RT_TEST_SECONDS_BUDGET (#2855), from the journal's rows alone. A record, never a gate: nothing reads a verdict from it.
import { parseArgs } from 'node:util';

import { profileOf } from '../ci/junit.mjs';
import { productFact } from '../lib/product.mjs';
import { lanesOf } from '../lib/seams/lanes.mjs';
import { loadSettings, NONE } from '../lib/settings.mjs';
import { isMain } from '../lib/main.mjs';
import { productRoot, SYSTEM_FOLDER } from '../lib/system-root.mjs';
import { bqIso } from '../lib/time.mjs';
import { ofRepo, query, readToken } from './journal.mjs';
import { median, NOT_MEASURED } from './railgun-report.mjs';
import { notReadLine } from './read-refusals.mjs';

/** @typedef {import('./journal.mjs').Row} Row */
/** @typedef {{ seconds: number, cases: number | null }} FileTime */
/** @typedef {{ seconds: number, cases: number | null, files: Map<string, FileTime>, elsewhere: number }} Reading a run's; `elsewhere`: cases no file row holds */
/** @typedef {{ found: number, runs: number, seconds: number | null, cases: number | null, elsewhere: number, files: Map<string, FileTime> }} Side `found` runs, of them `runs` with every file timed */
/** @typedef {{ before: Side, after: Side, budget: number | null, unfiled: string[] | null }} TestTime `unfiled`: the lanes with no per-file report, null where they could not be read */

const Q = '`{{project}}.{{dataset}}';
const RUNS = 3;
const NAMED = 5;
const DAY = 86_400_000;
const CARS_DAYS = 180;
const RUNS_DAYS = 30;
const LANES = ['reviewer', 'ci'];

/** The releases whose JUnit rows keep an unknown time NULL, 0.8.14 on: an earlier one wrote it as 0. report/queries.sql, query 32, holds the same text. */
export const TIMED_RELEASE = '^(0[.]8[.](1[4-9]|[2-9][0-9]|[1-9][0-9][0-9]+)|0[.](9|[1-9][0-9]+)[.][0-9]+|[1-9][0-9]*[.][0-9]+[.][0-9]+)([.]|$)';

/** @param {number} at @param {(since: string) => string} text */
const since = (at, text) => {
  const day = new Date(at).toISOString();
  return { bigquery: text(`TIMESTAMP('${day}')`), sqlite: text(`unixepoch('${day}')`) };
};

/** @public check-views/queries.mjs reads the three queries through import(), which knip cannot follow. `version` is the train's: a car's own title has none @param {number} at */
export const carsSql = (at) => since(at, (from) => `SELECT c.pr, c.car_issue, c.train_issue, c.branch, c.opened_at, c.merged_at, t.version
FROM ${Q}.cars_latest\` AS c LEFT JOIN ${Q}.trains_latest\` AS t ON t.train_issue = c.train_issue AND ${ofRepo('t')}
WHERE c.opened_at >= ${from} AND ${ofRepo('c')}`);

/** @public The full, clean runs that passed: one stopped at its limit holds a part of its files. @param {number} at */
export const runsSql = (at) =>
  since(at, (from) => `SELECT run_id, car_pr, branch, started_at, tests_total, vitest_seconds FROM ${Q}.test_runs_cars\`
WHERE started_at >= ${from} AND verdict = 'PASSED' AND IFNULL(scope, 'full') = 'full'
  AND NOT IFNULL(coverage_build, FALSE) AND NOT IFNULL(dirty, FALSE) AND NOT IFNULL(survey, FALSE) AND ${ofRepo()}
ORDER BY started_at DESC, run_id DESC`);

/** @public @param {number} at @param {string[]} runs */
export const filesSql = (at, runs) => since(at, (from) => `SELECT run_id, path, suite, seconds, tests, rt_version FROM ${Q}.test_files_latest\` WHERE started_at >= ${from} AND run_id IN (${runs.map((r) => `'${r}'`).join(', ')}) AND ${ofRepo()}`);

/** @param {unknown} v */
const number = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
/** @param {unknown} v */
const time = (v) => Date.parse(bqIso(v) ?? '');

/**
 * The newest three runs of each side. A branch's runs are its own and those of the PRs merged into it: the release queue
 * tests a PR's merge under the PR's name, and `main` itself runs coverage alone.
 * @param {number} train @param {Row[]} cars @param {Row[]} runs newest first
 */
export function sidesOf(train, cars, runs) {
  const own = cars.filter((c) => Number(c.train_issue) === train);
  const start = Math.min(...own.map((c) => time(c.opened_at)));
  const ofTrain = (/** @type {Row} */ c) => String(c.branch ?? '').startsWith('train/');
  const landed = cars.filter((c) => time(c.merged_at) <= start);
  const arrived = new Set(landed.filter(ofTrain).map((c) => Number(c.car_issue)));
  const prs = (/** @type {Row[]} */ list) => new Set(list.map((c) => Number(c.pr)));
  const before = prs(landed.filter((c) => ofTrain(c) || c.train_issue == null || arrived.has(Number(c.train_issue))));
  const after = prs([...own.filter((c) => c.merged_at != null), ...cars.filter((c) => ofTrain(c) && Number(c.car_issue) === train)]);
  const branches = new Set(own.filter((c) => c.version).map((c) => `train/${c.version}`));
  return {
    start: Number.isFinite(start) ? start : null,
    before: runs.filter((r) => time(r.started_at) < start && (r.branch === 'main' || before.has(Number(r.car_pr)))).slice(0, RUNS),
    after: runs.filter((r) => time(r.started_at) >= start && (branches.has(r.branch) || after.has(Number(r.car_pr)))).slice(0, RUNS),
  };
}

/** Whether the row's writer kept an unknown time apart from 0: the system's lanes and Vitest always did. @param {Row} f @param {Row} run */
const timed = (f, run) => number(f.seconds) !== null && (LANES.includes(f.suite) || (!f.suite && number(run.vitest_seconds) !== null) || new RegExp(TIMED_RELEASE).test(String(f.rt_version ?? '')));

/** @param {(number | null)[]} values */
const sum = (values) => values.reduce((/** @type {number | null} */ a, b) => (a === null || b === null ? null : a + b), 0);

/** The run's cases no file row holds. `tests_total` counts the main suite alone where one ran (rows with no `suite`), else every lane (ci/report.mjs, testsOf). @param {Row} run @param {Row[]} rows */
function elsewhereOf(run, rows) {
  const total = number(run.tests_total);
  const suite = rows.filter((f) => !f.suite);
  const lanes = sum(rows.map((f) => number(f.tests)));
  const held = suite.length || (total !== null && lanes !== null && total < lanes) ? sum(suite.map((f) => number(f.tests))) : lanes;
  return total === null || held === null ? 0 : Math.max(0, total - held);
}

/** A run's test time, null unless every file's is known; in a product, the system's own files are not its tests. @param {Row} run @param {Row[]} rows @returns {Reading | null} */
function readingOf(run, rows) {
  const own = rows.filter((f) => !String(f.path).startsWith(`${SYSTEM_FOLDER}/`));
  if (!own.length || !own.every((f) => timed(f, run))) return null;
  /** @type {Map<string, FileTime>} */
  const files = new Map();
  for (const f of own) {
    const was = files.get(f.path) ?? { seconds: 0, cases: 0 };
    files.set(f.path, { seconds: was.seconds + Number(f.seconds), cases: sum([was.cases, number(f.tests)]) });
  }
  const each = [...files.values()];
  return { seconds: each.reduce((n, f) => n + f.seconds, 0), cases: sum(each.map((f) => f.cases)), files, elsewhere: elsewhereOf(run, rows) };
}

/** @param {Row[]} runs @param {Row[]} rows @returns {Side} */
function sideOf(runs, rows) {
  const read = runs.flatMap((r) => readingOf(r, rows.filter((f) => f.run_id === r.run_id)) ?? []);
  const cases = read.map((r) => r.cases);
  const paths = new Set(read.flatMap((r) => [...r.files.keys()]));
  const files = new Map([...paths].map((p) => {
    const of = read.flatMap((r) => r.files.get(p) ?? []);
    return [p, { seconds: Number(median(of.map((f) => f.seconds))), cases: median(of.map((f) => f.cases)) }];
  }));
  return { found: runs.length, runs: read.length, seconds: median(read.map((r) => r.seconds)), cases: cases.includes(null) ? null : median(cases), elsewhere: Number(median(read.map((r) => r.elsewhere)) ?? 0), files };
}

/** The setting's number, null for none. @param {{ get: (key: string) => string | null | undefined }} [settings] */
export const budgetSetting = (settings = loadSettings()) => {
  const value = settings.get('testSecondsBudget');
  return !value || value === NONE ? null : Number(value);
};

/** The product's lanes that write no file row (ci/junit.mjs reads a JUnit report alone), null where RT_TEST_LANES does not read. @param {{ fact?: typeof productFact, root?: string }} [o] @returns {string[] | null} */
export function unfiledLanes({ fact = productFact, root } = {}) {
  try {
    return lanesOf(fact('testLanes'), root ?? productRoot()).filter((l) => !profileOf(l.report)).map((l) => l.name);
  } catch {
    return null;
  }
}

/** Throws when the journal cannot be read: the caller says so. @param {{ train: number | string, budget?: number | null, unfiled?: string[] | null, token?: string, now?: number, queryImpl?: typeof query }} o @returns {Promise<TestTime>} */
export async function readTestTime({ train, budget = budgetSetting(), unfiled = unfiledLanes(), token, now = Date.now(), queryImpl = query }) {
  const t = token ?? readToken();
  const cars = await queryImpl(carsSql(now - CARS_DAYS * DAY), { token: t });
  const { start } = sidesOf(Number(train), cars, []);
  if (start === null) return { before: sideOf([], []), after: sideOf([], []), budget, unfiled };
  const from = start - RUNS_DAYS * DAY;
  const { before, after } = sidesOf(Number(train), cars, await queryImpl(runsSql(from), { token: t }));
  const ids = [...before, ...after].map((r) => String(r.run_id));
  const rows = ids.length ? await queryImpl(filesSql(from, ids), { token: t }) : [];
  return { before: sideOf(before, rows), after: sideOf(after, rows), budget, unfiled };
}

/** For a report, which it never stops: what went wrong is the answer. @param {number | string} train @param {typeof readTestTime} [read] @returns {Promise<TestTime | Error>} */
export const testTimeOf = async (train, read = readTestTime) => {
  try {
    return await read({ train });
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
};

/** The files whose time grew the most, a new file's whole time its growth. @param {TestTime} data */
export const grownFiles = ({ before, after }) =>
  before.seconds === null || after.seconds === null
    ? []
    : [...after.files]
        .map(([path, f]) => ({ path, seconds: f.seconds - (before.files.get(path)?.seconds ?? 0), fresh: !before.files.has(path) }))
        .filter((f) => f.seconds >= 0.5)
        .sort((a, b) => b.seconds - a.seconds || a.path.localeCompare(b.path))
        .slice(0, NAMED);

/** @param {number} n */
const whole = (n) => Math.round(n).toLocaleString('en-US');
/** @param {number | null} n @param {string} [unit] */
const shown = (n, unit = '') => (n === null ? NOT_MEASURED : `${whole(n)}${unit}`);
/** @param {number | null} a @param {number | null} b @param {string} [unit] */
function growth(a, b, unit = '') {
  if (a === null || b === null) return NOT_MEASURED;
  const by = Math.round(b) - Math.round(a);
  return `${by < 0 ? '−' : '+'}${whole(Math.abs(by))}${unit}${a > 0 ? ` (${by < 0 ? '−' : '+'}${Math.abs((100 * by) / a).toFixed(1)}%)` : ''}`;
}

/** @param {Side} s */
function runsNote({ found, runs }) {
  if (!found) return 'no full run in the journal';
  const untimed = found > runs ? `, ${found - runs} more with a file of unknown time` : '';
  return `${runs} run${runs === 1 ? '' : 's'}${untimed}${runs < RUNS ? `: fewer than ${RUNS}` : ''}`;
}

/** @param {TestTime} data */
function budgetLine({ after, budget }) {
  if (budget === null) return '- **Budget:** none set (`RT_TEST_SECONDS_BUDGET`).';
  const against = `${whole(budget)} s (\`RT_TEST_SECONDS_BUDGET\`)`;
  if (after.seconds === null) return `- **Budget:** ${against}; the train's test time is ${NOT_MEASURED}, so nothing is said against it.`;
  const by = whole(Math.abs(after.seconds - budget));
  return after.seconds > budget ? `- ⚠️ **Over the test budget** by ${by} s: ${whole(after.seconds)} s against ${against}. A candidate for a clean-up in the retrospective; it holds nothing.` : `- **Budget:** ${against}, ${by} s left.`;
}

/** @param {string[] | null} lanes */
function lanesLine(lanes) {
  if (lanes === null) return ['- `RT_TEST_LANES` could not be read, so a lane with no per-file report is not named here.'];
  return lanes.length ? [`- **Lanes with no per-file report:** ${lanes.map((l) => `\`${l}\``).join(', ')}: their time is ${NOT_MEASURED}, so it is not in these seconds.`] : [];
}

/** One train's reading, an Error when the journal could not be read, null with no train named. @param {TestTime | Error | null} data */
export function testTimeSection(data) {
  const head = '### Test time';
  if (data === null) return `${head}\n\n_Not shown: name the train (\`--issue <train issue>\`) and its test time is read from the journal._`;
  if (data instanceof Error) return `${head}\n\n**Not shown:** the test time was ${notReadLine(data) ?? `not read from the journal (${data.message.slice(0, 200)})`}.`;
  const { before, after } = data;
  const grown = grownFiles(data).map((f) => `\`${f.path}\` +${whole(f.seconds)} s${f.fresh ? ' (new)' : ''}`);
  const none = before.seconds === null || after.seconds === null ? NOT_MEASURED : 'no file grew';
  return [
    head,
    '',
    `_The summed seconds of the deployment's own test files, the median of the last ${RUNS} full, clean runs that passed without coverage: before the train, those of what had reached its starting branch; after, those of the train's branch and its merged cars. Seconds move with the machine, so read them beside the cases. A record, never a gate (#2855)._`,
    '',
    '| | before the train | after it | growth |',
    '|---|---|---|---|',
    `| test seconds | ${shown(before.seconds, ' s')} (${runsNote(before)}) | ${shown(after.seconds, ' s')} (${runsNote(after)}) | ${growth(before.seconds, after.seconds, ' s')} |`,
    `| test cases | ${shown(before.cases)} | ${shown(after.cases)} | ${growth(before.cases, after.cases)} |`,
    '',
    budgetLine(data),
    `- **Added the most:** ${grown.join(', ') || none}.`,
    ...(after.elsewhere ? [`- ${whole(after.elsewhere)} more case${after.elsewhere === 1 ? '' : 's'} ran with no file recorded: their time is not in these seconds.`] : []),
    ...lanesLine(data.unfiled),
  ].join('\n');
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { train: { type: 'string' } } });
  if (!a.train) throw new Error('--train <issue>');
  process.stdout.write(`${testTimeSection(await testTimeOf(a.train))}\n`);
}
