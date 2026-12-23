// @ts-check
// The journal's quality views as named tools (#1268): chosen columns of one view, this deployment's rows, each store's values alike.
import { bqIso } from '../../lib/time.mjs';
import { ofRepo } from '../../quality/journal.mjs';
import { SCORECARD_FIGURES } from '../../quality/check-views/scorecard.mjs';

/** @typedef {Record<string, any>} Row */
/** @typedef {(view: string, sql: string) => Promise<{ journal: Row, rows: Row[] }>} Ask */

const T = (/** @type {string} */ table) => `\`{{project}}.{{dataset}}.${table}\``;
const TIMES = new Set(['started_at', 'released_at', 'first_run_at', 'last_run_at', 'recorded_at', 'train_run_at', 'first_seen', 'last_seen']);
const NUMBER = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i;
/** Text that may look like a number: a short sha such as 4e183920 stays a string (#1375). */
const TEXT = Object.freeze(new Set(['commit', 'head', 'version', 'run_id', 'branch', 'rule']));

/** BigQuery's REST answer and the SQLite twin's alike: a repeated column is [{ v }], a bool 'true' or 'false' (a twin's unmarked one '1' or '0'). @param {string} k @param {unknown} v @param {Set<string>} bools */
function plain(k, v, bools) {
  if (Array.isArray(v)) return v.map((e) => (e !== null && typeof e === 'object' && 'v' in e ? e.v : e));
  if (v == null) return null;
  if (bools.has(k)) return v === true || v === 'true' || v === 1 || v === '1';
  if (TIMES.has(k)) return bqIso(v);
  return typeof v === 'string' && !TEXT.has(k) && NUMBER.test(v) ? Number(v) : v;
}

/**
 * One view's columns as a tool reads them; `where` gives the condition for a call's settled arguments, or null; `most` rows when no train is named, or as many as `most(args)` says.
 * @param {string} view @param {readonly string[]} columns @param {(args: Row) => string | null} where
 * @param {{ from?: string, order: string, most?: number | ((args: Row) => number), bools?: readonly string[] }} o
 * @returns {(ask: Ask, args: Row) => Promise<{ journal: Row, rows: Row[] }>}
 */
export function viewTool(view, columns, where, { from = T(view), order, most, bools = [] }) {
  const flags = new Set(bools);
  return async (ask, args) => {
    const [only, cap] = [where(args), typeof most === 'function' ? most(args) : args.train != null ? null : most];
    const got = await ask(view, `SELECT ${columns.join(', ')} FROM ${from} AS v WHERE ${ofRepo('v', { raw: true })}${only ? ` AND ${only}` : ''} ORDER BY ${order}${cap == null ? '' : ` LIMIT ${Number(cap)}`}`);
    return { journal: got.journal, rows: got.rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, plain(k, v, flags)]))) };
  };
}

const ofTrain = (/** @type {Row} */ { train }) => (train == null ? null : `v.train_issue = ${Number(train)}`);
const WORSE = SCORECARD_FIGURES.map(([name]) => `${name}_worse`);

export const scorecard = viewTool('v_train_scorecard', ['train_issue', 'release_version', 'started_at', 'released', 'released_at', 'cars', 'merged', 'coverage_state', 'coverage_source', 'compute_runs', 'compute_cost_usd', 'compute_unpriced_runs', 'static_tools_not_run_names', 'known_issues_fixed_in_ride', 'known_issues_left', 'prod_reliability_state', ...SCORECARD_FIGURES.map(([name]) => name), ...WORSE], ofTrain, { order: 'v.started_at DESC, v.train_issue DESC', most: 20, bools: ['released', ...WORSE] });

// #1996: a finding with a round is a car's, its car the view's car_issue (its PR's car row where the view does not
// resolve one); a train-level review's names its train and no car.
// #1767: a finding older than its review's newest run is superseded, as review_runs_facts drops it.
const findingsFrom = (/** @type {boolean} */ keyed, /** @type {boolean} */ owned) => `(SELECT f.repo, f.pr, f.head, f.finding_id, f.round, f.reviewer, f.kind, f.severity, f.verdict, f.place, f.title, f.overlap_ids, f.train_run_at, f.recorded_at,${keyed ? ' f.finding_key,' : ''} COALESCE(f.train_issue, c.train_issue) AS train_issue, IF(f.round IS NULL, NULL, ${owned ? 'COALESCE(f.car_issue, c.car_issue)' : 'c.car_issue'}) AS car_issue
FROM ${T('findings_latest')} AS f LEFT JOIN ${T('cars_latest')} AS c ON c.pr = f.pr AND c.repo = f.repo
LEFT JOIN ${T('review_runs_latest')} AS r ON r.repo = f.repo AND r.pr IS NOT DISTINCT FROM f.pr AND r.head = f.head AND r.reviewer = f.reviewer
  AND COALESCE(f.train_run_at, IF(r.round IS NULL, f.recorded_at, NULL)) IS NOT DISTINCT FROM r.train_run_at
WHERE r.recorded_at IS NULL OR f.recorded_at >= r.recorded_at)`;
const FINDING_COLUMNS = ['train_issue', 'car_issue', 'pr', 'head', 'round', 'finding_id', 'reviewer', 'kind', 'severity', 'verdict', 'place', 'title', 'overlap_ids', 'train_run_at', 'recorded_at'];
const findingsOrder = 'v.pr, v.round, v.finding_id';
/** @param {boolean} keyed @param {boolean} owned */
const findingsRead = (keyed, owned) => viewTool('findings_latest', keyed ? [...FINDING_COLUMNS, 'finding_key'] : FINDING_COLUMNS, ofTrain, { from: findingsFrom(keyed, owned), order: findingsOrder });
const FINDING_READS = [findingsRead(true, true), findingsRead(true, false), findingsRead(false, false)];
/** Either store's refusal of a column the table lacks, by its name. */
const lacks = (/** @type {unknown} */ error, /** @type {string} */ column) => {
  const said = String(/** @type {any} */ (error)?.message ?? error);
  return said.includes(column) && /no such (column|field)|unrecognized name|not found inside/i.test(said);
};

/**
 * #1648: each finding with its finding_key (#1584); a journal before `setup.sh --tables` lacks the column (#1598), and
 * its findings read with the key null, their identity unknown; one without car_issue (#1995), each car by its PR's car row.
 * @param {Ask} ask @param {Row} args
 */
export async function findings(ask, args) {
  for (let at = 0; ; ) {
    try {
      const got = await FINDING_READS[at](ask, args);
      return at < 2 ? got : { ...got, rows: got.rows.map((r) => ({ ...r, finding_key: null })) };
    } catch (error) {
      if (at === 0 && lacks(error, 'car_issue')) at = 1;
      else if (at < 2 && lacks(error, 'finding_key')) at = 2;
      else throw error;
    }
  }
}

export const computeCosts = viewTool(
  'v_compute_costs',
  ['grain', 'train_issue', 'train_version', 'car_pr', 'car_issue', 'branch', 'runs', 'failed_runs', 'unpriced_runs', 'build_seconds', 'cost_usd', 'test_runs', 'test_cost_usd', 'coverage_runs', 'coverage_cost_usd', 'queue_runs', 'queue_cost_usd', 'first_run_at', 'last_run_at'],
  ({ train, grain }) => [ofTrain({ train }), grain == null ? null : `v.grain = '${grain === 'car' ? 'car' : 'train'}'`].filter(Boolean).join(' AND ') || null,
  { order: 'v.last_run_at DESC, v.grain, v.car_pr', most: 60 },
);

/** A name either store reads alike as a quoted literal: no quote, no backslash. */
export const PLAIN = /^[\w./()@+-]{1,200}$/;
const lit = (/** @type {string} */ v) => {
  if (!PLAIN.test(v)) throw new RangeError(`not a plain name: ${JSON.stringify(v)}`);
  return `'${v}'`;
};
const none = () => null;

// `day` is already a DATE in both stores: the SQLite reader refuses DATE().
export const testsTrend = viewTool('v_tests_trend', ['day', 'runs', 'passed', 'pass_rate', 'median_vitest_seconds', 'median_wall_seconds', 'tests_total', 'tests_failed', 'lint_errors', 'max_lint_warnings', 'cost_usd', 'unpriced_runs'], none, { order: 'v.day DESC', most: ({ days }) => days ?? 30 });

export const coverage = viewTool('v_coverage_trend', ['started_at', 'day', 'run_id', 'branch', 'label', 'dir', 'files', 'lines_pct', 'statements_pct', 'branches_pct', 'functions_pct'], ({ dir }) => `v.dir = ${lit(dir ?? '(all)')}`, { order: 'v.started_at DESC, v.run_id', most: ({ runs }) => runs ?? 30 });

/** This repository's full coverage builds, the first one's start and how many recorded a figure, for Telemetry's empty chart (#1539). @param {Ask} ask */
export async function coverageBuilds(ask) {
  const got = await ask('test_runs_latest', `SELECT COUNT(*) AS builds, MIN(v.started_at) AS started_at, SUM(CASE WHEN v.coverage_lines_pct IS NULL THEN 0 ELSE 1 END) AS measured FROM ${T('test_runs_latest')} AS v WHERE ${ofRepo('v', { raw: true })} AND IFNULL(v.coverage_build, FALSE) AND IFNULL(v.scope, 'full') = 'full'`);
  const row = got.rows[0] ?? {};
  const none = new Set();
  return { journal: got.journal, builds: Number(plain('builds', row.builds, none) ?? 0), since: plain('started_at', row.started_at, none), measured: Number(plain('measured', row.measured, none) ?? 0) };
}

export const flakyFiles = viewTool('v_flaky_files', ['path', 'suite', 'component', 'target', 'flaky_commits', 'failed_runs', 'passed_runs', 'first_seen', 'last_seen'], none, { order: 'v.flaky_commits DESC, v.last_seen DESC, v.path, v.suite, v.component, v.target', most: ({ top }) => top ?? 50 });

export const slowestFiles = viewTool('v_slowest_files', ['path', 'runs', 'median_seconds', 'p90_seconds', 'max_seconds', 'tests', 'last_seen'], none, { order: 'v.median_seconds DESC, v.path', most: ({ top }) => top ?? 30 });

const NEWEST_RUN = (/** @type {string} */ branch) => `v.run_id = (SELECT s.run_id FROM ${T('static_findings_latest')} AS s WHERE ${ofRepo('s', { raw: true })} AND s.run_id NOT IN (SELECT t.run_id FROM ${T('test_runs_latest')} AS t WHERE ${ofRepo('t', { raw: true })} AND IFNULL(t.survey, FALSE)) AND s.branch = ${lit(branch)} ORDER BY s.started_at DESC, s.recorded_at DESC LIMIT 1)`;
export const staticAnalysers = viewTool(
  'static_findings_latest',
  ['run_id', 'started_at', '`commit`', 'branch', 'tool', 'kind', 'rule', 'mode', 'status', 'reason', 'version', 'seconds', 'severity', 'count', 'baseline', 'held', 'change', 'failed', 'value'],
  ({ branch }) => NEWEST_RUN(branch ?? 'main'),
  { order: 'v.tool, v.kind, v.rule', bools: ['held', 'failed'] },
);
