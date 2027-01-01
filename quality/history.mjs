#!/usr/bin/env node
//   node rational-trains/quality/history.mjs [--post]
// The issue is found by its label AND its body's first line (HISTORY_MARK): the label alone once pointed at another issue.
import path from 'node:path';
import { parseArgs } from 'node:util';

import { gcloudToken, journalName, ofRepo, query, writeStore } from './journal.mjs';
import { syncGeminiRuns } from './gemini-runs.mjs';
import { filingTracker, portsOn, whyOf } from './host.mjs';
import { sourceRepo, valueOf, webOf } from '../lib/code-host/hosts.mjs';
import { HISTORY_MARK, renderHistory, trainColumns } from './summary.mjs';
import { metricsPage } from './train-reviews.mjs';
import { config, timeZone } from '../lib/config.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { productLabel } from '../lib/product.mjs';
import { discoveryComment, historySection, median, postDiscovery, readRailgun } from './railgun-report.mjs';
import { isMain } from '../lib/main.mjs';
import { bqIso, bqMs } from '../lib/time.mjs';
import { CAR_KEYS, SCORECARD_SERIES } from '../lib/reviewers.mjs';
import { LARGE_CODE_LINES } from './pr-size.mjs';
import { boundedRead, CLOUD_BUDGET, OVER_BUDGET, READ_BUDGET } from './bounded-read.mjs';
import { notReadLine } from './read-refusals.mjs';
import { PUBLIC_SOURCE } from '../lib/system-root.mjs';

const Q = '`{{project}}.{{dataset}}';
// Two reads stay totals on purpose: the project's bill (billing_export rows, repo NULL) and v_gemini_reconcile.
const MINE = ofRepo();
const LABEL = 'quality-history';
/** @typedef {import('./host.mjs').Tracker} Tracker */

export const NOT_MEASURED = 'not measured';
// GitHub caps an issue's body at 65,536 characters.
export const SCORECARD_TRAINS = 10;
const WORSE = ' ⚠️';
const scorecardDoc = () => metricsPage('the-scorecard-one-row-of-figures-per-train-663');
const scorecardLegend = () => `⚠️ is worse than the last train before it that has the figure; "${NOT_MEASURED}" is no data, never 0; "not run", "off by policy" and "incomplete" say why a figure is missing ([what each figure means](${scorecardDoc()}))`;
const REVIEWERS = SCORECARD_SERIES;
// Beside the cars' pairs, never added in.
const CLOSE_OUT = [['codex_closeout', 'Codex'], ['deepseek_closeout', 'DeepSeek']];

const known = (v) => v != null && v !== '';
const yes = (v) => v === true || v === 'true';

/** `from: 'write'` reads the write store, past a local copy over its budget (#1599). @param {typeof query} queryImpl @param {'read' | 'write'} [from] @returns {typeof query} */
const fromStore = (queryImpl, from) => (from === 'write' ? (sql, o) => queryImpl(sql, { ...o, from }) : queryImpl);

/** @param {{ token?: string, queryImpl?: typeof query, from?: 'read' | 'write' }} [opts] @returns {Promise<import('./journal.mjs').Row[]>} */
export async function readScorecard({ token, queryImpl: given = query, from } = {}) {
  const queryImpl = fromStore(given, from);
  const rows = await queryImpl(`SELECT * FROM ${Q}.v_train_scorecard\` WHERE ${MINE} ORDER BY started_at, train_issue`, { token });
  return rows.map((r) => ({ ...r, started_at: bqIso(r.started_at), static_run_at: bqIso(r.static_run_at), coverage_at: bqIso(r.coverage_at), crap_run_at: bqIso(r.crap_run_at) }));
}

// A listing, never a search: the search index lags, and an issue filed a minute ago must be read as it is.
const readKnownIssues = (/** @type {Tracker} */ tracker) => valueOf(tracker.issues({ state: 'all', labels: ['P3'], limit: 500 }, ['number', 'title', 'state', 'createdAt', 'body']));

// A closed issue has none open, whatever its boxes say; the lines carry no date, so the oldest is as old as its issue.
export function knownIssuesByTrain(issues, { now = new Date().toISOString() } = {}) {
  const out = new Map();
  for (const i of Array.isArray(issues) ? issues : []) {
    const text = String(i?.body ?? '');
    const train = Number(text.match(/<!-- known-issues train=(\d+) -->/)?.[1] ?? String(i?.title ?? '').match(/^Known issues from train #(\d+)\b/)?.[1]);
    if (!Number.isInteger(train) || train <= 0) continue;
    const open = String(i.state ?? '').toUpperCase() === 'OPEN' ? text.split('\n').filter((line) => /^- \[ \] /.test(line)).length : 0;
    const days = Math.floor((Date.parse(now) - Date.parse(i.createdAt)) / 86_400_000);
    const before = out.get(train);
    const oldest = [before?.oldestDays, open > 0 && Number.isFinite(days) ? Math.max(0, days) : null].filter((d) => d != null);
    out.set(train, { issue: before?.issue ?? Number(i.number), open: (before?.open ?? 0) + open, oldestDays: oldest.length ? Math.max(...oldest) : null });
  }
  return out;
}

// Marked as the view marks its own: worse when more are open than for the last train before it that has the figure.
export function withKnownIssues(rows, byTrain) {
  let last = null;
  return rows.map((row) => {
    const k = byTrain?.get(Number(row.train_issue)) ?? null;
    const out = { ...row, known_issues_open: k?.open ?? null, known_issues_oldest_days: k?.oldestDays ?? null, known_issues_issue: k?.issue ?? null, known_issues_open_worse: k && last != null ? k.open > last : null };
    if (k) last = k.open;
    return out;
  });
}

const whole = (v) => Number(v).toLocaleString('en-US', { maximumFractionDigits: 0 });
const fixedTo = (digits) => (v) => Number(v).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const fig = (row, name, { format = whole, unit = '', mark = name } = {}) => (known(row[name]) ? `${format(row[name])}${unit}${yes(row[`${mark}_worse`]) ? WORSE : ''}` : null);
const together = (parts, glue = ' / ') => (parts.every((p) => p == null) ? NOT_MEASURED : parts.map((p) => p ?? NOT_MEASURED).join(glue));
const one = (part) => part ?? NOT_MEASURED;
const quoted = (id) => `\`${String(id).replace(/`/g, "'")}\``;
export function missingAs(row, key) {
  const state = row?.[`${key}_state`];
  if (!known(state) || state === 'measured') return null;
  const note = row[`${key}_note`];
  return `${state}${known(note) ? ` (${String(note).replace(/\s*[|\n]+\s*/g, ' ').trim()})` : ''}`;
}

export const SCORECARD_CELLS = {
  manual: (r) => one(fig(r, 'manual_releases_after')),
  knownIssues: (r) => {
    const open = fig(r, 'known_issues_open');
    if (open == null) return NOT_MEASURED;
    const where = [known(r.known_issues_oldest_days) ? `oldest ${whole(r.known_issues_oldest_days)} d` : null, known(r.known_issues_issue) ? `#${r.known_issues_issue}` : null].filter(Boolean).join(', ');
    return `${open}${where ? ` (${where})` : ''}`;
  },
  knownFiled: (r) => (known(r.known_issues_left) || known(r.known_issues_fixed_in_ride) ? `${whole(r.known_issues_fixed_in_ride ?? 0)} fixed in the ride / ${whole(r.known_issues_left ?? 0)} left as known issues` : NOT_MEASURED),
  coverage: (r) => {
    const parts = [fig(r, 'coverage_lines_pct', { format: fixedTo(2), unit: '%' }), fig(r, 'coverage_branches_pct', { format: fixedTo(2), unit: '%' })];
    if (parts.every((p) => p == null)) return missingAs(r, 'coverage') ?? NOT_MEASURED;
    return `${together(parts)}${r.coverage_source === 'nightly on main' && known(r.coverage_note) ? ` (${r.coverage_note})` : ''}`;
  },
  changedCoverage: (r) => together([fig(r, 'coverage_changed_lines_pct', { format: fixedTo(2), unit: '%' }), fig(r, 'coverage_changed_branches_pct', { format: fixedTo(2), unit: '%' })]),
  typeChecked: (r) => one(fig(r, 'type_checked_pct', { format: fixedTo(1), unit: '%' })),
  typing: (r) => together([fig(r, 'tsc_errors'), fig(r, 'tsc_strict_errors')]),
  // The build is named where crapper did not measure in it: never an older build's figure in its place.
  crap: (r) => fig(r, 'crap_over_30') ?? (known(r.crap_run_id) ? `${NOT_MEASURED} (no crapper result in ${quoted(r.crap_run_id)})` : NOT_MEASURED),
  // A rule moving into the ratchet raises both the held figure and the rules held.
  eslint: (r) => {
    const held = together([fig(r, 'eslint_findings'), fig(r, 'sonarjs_findings')]);
    if (!known(r.eslint_rules_held)) return held;
    const rules = Number(r.eslint_rules_held);
    return `${held} over ${whole(rules)} rule${rules === 1 ? '' : 's'} held · report-only ${known(r.eslint_reported) ? whole(r.eslint_reported) : NOT_MEASURED}`;
  },
  duplication: (r) => {
    const [lines, share] = [fig(r, 'duplicated_lines'), fig(r, 'duplication_pct', { format: fixedTo(2), unit: '%' })];
    return lines == null && share == null ? NOT_MEASURED : `${one(lines)} (${one(share)})`;
  },
  bigFiles: (r) => one(fig(r, 'files_over_800_lines')),
  complexity: (r) => together([fig(r, 'complexity_max'), fig(r, 'cognitive_max'), fig(r, 'cognitive_p90', { format: fixedTo(2) })]),
  unusedExports: (r) => one(fig(r, 'unused_exports')),
  cycleImports: (r) => one(fig(r, 'cycle_imports')),
  osv: (r) => together([fig(r, 'osv_critical'), fig(r, 'osv_high')]),
  semgrep: (r) => {
    const total = fig(r, 'semgrep_findings');
    return total == null ? NOT_MEASURED : `${total} (${together([fig(r, 'semgrep_error'), fig(r, 'semgrep_warning'), fig(r, 'semgrep_info')])})`;
  },
  toolsNotRun: (r) => {
    const count = fig(r, 'static_tools_not_run');
    if (count == null) return NOT_MEASURED;
    return `${count}${known(r.static_tools) ? ` of ${whole(r.static_tools)}` : ''}${known(r.static_tools_not_run_names) ? ` (${String(r.static_tools_not_run_names).replace(/[|\s]+/g, ' ').trim()})` : ''}`;
  },
  devTime: (r) => one(fig(r, 'dev_time_per_car_min', { format: fixedTo(1), unit: ' min' })),
  releaseTime: (r) => one(fig(r, 'median_release_time_min', { unit: ' min' })),
  rounds: (r) => one(fig(r, 'rounds_per_car', { format: fixedTo(2) })),
  size: (r) => {
    const parts = [fig(r, 'median_bare_code_lines_per_car'), fig(r, 'large_cars_pct', { format: fixedTo(0), unit: '%' })];
    if (parts.every((p) => p == null)) return NOT_MEASURED;
    const prs = Number(r.sized_cars);
    const beside = [
      known(r.median_code_lines_per_car) ? `with them ${whole(r.median_code_lines_per_car)}` : null,
      known(r.median_total_lines_per_car) ? `all lines ${whole(r.median_total_lines_per_car)}` : null,
      known(r.sized_cars) ? `${whole(prs)} car PR${prs === 1 ? '' : 's'}` : null,
    ]
      .filter(Boolean)
      .join(', ');
    return `${together(parts)}${beside ? ` (${beside})` : ''}`;
  },
  // No mark: the spend follows the cars shipped.
  compute: (r) => {
    const runs = Number(r.compute_runs);
    if (!known(r.compute_runs) || !(runs > 0)) return NOT_MEASURED;
    const unpriced = Number(r.compute_unpriced_runs) || 0;
    const runsText = `${whole(runs)} run${runs === 1 ? '' : 's'}`;
    if (!known(r.compute_cost_usd)) return `${runsText}, none with a price`;
    return `$${fixedTo(2)(r.compute_cost_usd)} over ${runsText}${unpriced ? ` (${whole(unpriced)} with no price)` : ''}`;
  },
  // A window with no session has neither figure, said once: never a 0 beside it (an older view still sends one).
  reliability: (r) => {
    const share = fig(r, 'prod_exception_session_pct', { format: fixedTo(2), unit: '%' });
    const types = fig(r, 'prod_new_error_types');
    const open = r.prod_reliability_state === 'window open';
    const read = open || r.prod_reliability_state === 'measured';
    if (share == null && types == null && !read) return missingAs(r, 'prod_reliability') ?? NOT_MEASURED;
    const note = known(r.prod_reliability_note) ? String(r.prod_reliability_note).replace(/\s*[|\n]+\s*/g, ' ').trim() : null;
    const after = open || note ? ` (${[open ? 'window open' : null, note].filter(Boolean).join(': ')})` : '';
    if (share == null && read) return `${NOT_MEASURED} (no session)${after}`;
    return `${share ?? `${NOT_MEASURED} (no session)`} / ${one(types)}${after}`;
  },
  reviewer: (r, key) => (known(r[`${key}_real`]) && known(r[`${key}_false`]) ? `${whole(r[`${key}_real`])} / ${whole(r[`${key}_false`])}${yes(r[`${key}_precision_worse`]) ? WORSE : ''}` : missingAs(r, key) ?? NOT_MEASURED),
};

function scorecardSources(r) {
  const run = known(r.static_run_id)
    ? `Static figures: ${r.static_run_of === 'release' ? "its release PR's cloud run" : "the release queue's cloud run for the last car that landed"}, ${quoted(r.static_run_id)}.`
    : 'Static figures: no cloud run of this train has them.';
  const id = known(r.coverage_run_id) ? quoted(r.coverage_run_id) : null;
  const build = !id
    ? ` Coverage: ${known(r.coverage_note) ? `${r.coverage_note}.` : 'no coverage build of its own yet (the close-out takes one).'}`
    : r.coverage_source === 'nightly on main'
      ? ` Coverage: no build of its own; the nightly on main, ${id}${known(r.coverage_note) ? ` (${String(r.coverage_note).replace(/^nightly on main, /, '')})` : ''}.`
      : ` Coverage: its own build, ${id}.`;
  return `_${run}${build}${crapSource(r)}_`;
}

const crapSource = (r) => (known(r.crap_run_id) ? ` CRAP: ${r.crap_source === 'nightly on main' ? 'no coverage build of its own; the nightly on main' : 'its own coverage build'}, ${quoted(r.crap_run_id)}.` : '');

/** The caps the share counted (#801), read off the rows, never today's setting; a view from before them counted 250. @param {Record<string, any>[]} rows */
export function capsCounted(rows) {
  const caps = rows.flatMap((r) => (!('large_cap_min' in r) ? [LARGE_CODE_LINES] : [r.large_cap_min, r.large_cap_max])).filter(known).map(Number);
  if (!caps.length) return "each car's cap";
  const [low, high] = [Math.min(...caps), Math.max(...caps)];
  return low === high ? String(low) : `each car's cap (${low} to ${high})`;
}

export function scorecardBlock(row) {
  if (!row) return '';
  const c = SCORECARD_CELLS;
  return [
    `**Scorecard${yes(row.released) ? '' : ' so far'}** (this train's row of \`v_train_scorecard\`; ${scorecardLegend()}):`,
    '',
    `- **Escaped:** manual releases after it ${c.manual(row)} · known issues open ${c.knownIssues(row)} · known issues filed ${c.knownFiled(row)}`,
    `- **Code health:** coverage, lines / branches ${c.coverage(row)} · coverage of the changed lines, lines / branches ${c.changedCoverage(row)} · files type-checked ${c.typeChecked(row)} · rt-tsc errors / strict ${c.typing(row)} · functions above CRAP 30 ${c.crap(row)} · ESLint findings / of them sonarjs ${c.eslint(row)} · duplicated lines (share) ${c.duplication(row)} · files over 800 lines ${c.bigFiles(row)} · function complexity max / cognitive max / cognitive p90 ${c.complexity(row)} · unused exports ${c.unusedExports(row)} · imports in a cycle ${c.cycleImports(row)}${known(row.static_other_tools) ? ` · the other tools' findings ${row.static_other_tools}` : ''}`,
    `- **Security:** OSV critical / high ${c.osv(row)} · Semgrep findings (error / warning / info) ${c.semgrep(row)} · static tools that did not run ${c.toolsNotRun(row)}`,
    `- **Delivery:** Dev Time a car ${c.devTime(row)} · Release Time, the cars' median ${c.releaseTime(row)} · review rounds a car ${c.rounds(row)} · code lines a car without comments and blanks, median / share over ${capsCounted([row])} ${c.size(row)} · test compute ${c.compute(row)} · real / false findings: ${REVIEWERS.map(([key, name]) => `${name} ${c.reviewer(row, key)}`).join(', ')} · over the whole train at its close-out: ${CLOSE_OUT.map(([key, name]) => `${name} ${c.reviewer(row, key)}`).join(', ')}`,
    `- **Reliability in production:** sessions with an exception / new error types, the 7 days after the release ${c.reliability(row)}`,
    '',
    scorecardSources(row),
  ].join('\n');
}

/**
 * @param {Record<string, any> | undefined} t
 */
export function systemVersion(t) {
  const all = (Array.isArray(t?.rt_versions) ? t.rt_versions : []).map((v) => v?.v ?? v).filter(Boolean);
  const shown = all.length ? all : [t?.rt_version].filter(Boolean);
  return shown.length ? `RT ${shown.join(', ')}` : '';
}

/** @param {any[] | null} rows @param {{ limit?: number, trains?: any[], why?: string }} [o] `why`: a refused or over-budget read's line */
export function scorecardSection(rows, { limit = SCORECARD_TRAINS, trains = [], why } = {}) {
  const head = '## Scorecard, by train';
  if (rows == null) return [head, '', why ? `_The scorecard was ${why}._` : '_The scorecard could not be read at this refresh._'].join('\n');
  if (!rows.length) return '';
  const shown = [...rows].reverse().slice(0, limit);
  const c = SCORECARD_CELLS;
  const train = (r) => {
    const version = trainColumns(r).versions;
    const system = systemVersion(trains.find((t) => String(t.train_issue) === String(r.train_issue)));
    return `[#${r.train_issue}](${config().repoUrl}/issues/${r.train_issue}) ${version === '–' ? (yes(r.released) ? '' : 'running') : version}${system ? ` · ${system}` : ''}`.trim();
  };
  const table = (columns, cells) => [`| train | ${columns.join(' | ')} |`, `|---|${columns.map(() => '---').join('|')}|`, ...shown.map((r) => `| ${train(r)} | ${cells(r).join(' | ')} |`)];
  return [
    head,
    '',
    `_One row of \`v_train_scorecard\` per train, the last ${shown.length} of ${rows.length}, newest first: each figure at the train's release (a running train: so far). ${scorecardLegend()}. Known issues are read from each train's known-issues issue on GitHub, as they stand today._`,
    '',
    '**Escaped defects and delivery**',
    '',
    ...table(
      ['manual releases after it', 'known issues open', 'known issues filed', 'Dev Time a car', "Release Time, cars' median", 'review rounds a car', `code lines a car without comments and blanks, median / share over ${capsCounted(shown)}`, 'test compute', ...REVIEWERS.map(([, name]) => `${name} real / false`), ...CLOSE_OUT.map(([, name]) => `${name} at the close-out real / false`)],
      (r) => [c.manual(r), c.knownIssues(r), c.knownFiled(r), c.devTime(r), c.releaseTime(r), c.rounds(r), c.size(r), c.compute(r), ...REVIEWERS.map(([key]) => c.reviewer(r, key)), ...CLOSE_OUT.map(([key]) => c.reviewer(r, key))],
    ),
    '',
    '**Code health**',
    '',
    ...table(
      ['coverage, lines / branches', 'coverage of the changed lines, lines / branches', 'files type-checked', 'rt-tsc errors / strict', 'functions above CRAP 30', 'ESLint findings / of them sonarjs', 'duplicated lines (share)', 'files over 800 lines', 'function complexity max / cognitive max / cognitive p90', 'unused exports', 'imports in a cycle'],
      (r) => [c.coverage(r), c.changedCoverage(r), c.typeChecked(r), c.typing(r), c.crap(r), c.eslint(r), c.duplication(r), c.bigFiles(r), c.complexity(r), c.unusedExports(r), c.cycleImports(r)],
    ),
    '',
    '**Security**',
    '',
    ...table(['OSV critical / high', 'Semgrep findings (error / warning / info)', 'static tools that did not run'], (r) => [c.osv(r), c.semgrep(r), c.toolsNotRun(r)]),
    '',
    '**Reliability in production**',
    '',
    ...table(['sessions with an exception / new error types, the 7 days after the release'], (r) => [c.reliability(r)]),
  ].join('\n');
}

/**
 * @param {{ day: string, run_id: string, verdict: string | null }[] | null} runs newest first
 * @returns {string}
 */
export function nightlyLine(runs) {
  if (runs == null) return 'Nightly coverage: _could not be read at this refresh._';
  const read = runs.filter((r) => r.verdict === 'PASSED' || r.verdict === 'FAILED');
  const green = read.findIndex((r) => r.verdict === 'PASSED');
  const red = green < 0 ? read : read.slice(0, green);
  if (!read.length) return `Nightly coverage: ${NOT_MEASURED}`;
  if (!red.length) return 'Nightly coverage: green';
  const days = new Set(red.map((r) => String(r.day))).size;
  return `Nightly coverage: red ${days} day${days === 1 ? '' : 's'} in a row (since ${red.at(-1).day}, last \`${String(red[0].run_id).replace(/`/g, "'")}\`)`;
}

export function insertBefore(body, section, before) {
  if (!section) return body;
  const lines = String(body).split('\n');
  const at = lines.findIndex((line) => before.some((start) => line.startsWith(start)));
  if (at < 0) return `${body}\n\n${section}`;
  return [...lines.slice(0, at), ...section.split('\n'), '', ...lines.slice(at)].join('\n');
}

// A failed GitHub read leaves the known issues not measured: it never loses the rest of the row.
/** @param {import('./journal.mjs').Row[] | null} rows @param {{ ghImpl?: import('./host.mjs').Gh, tracker?: Tracker, now?: string }} [opts] */
export function scorecardRows(rows, { ghImpl, tracker, now } = {}) {
  if (!rows?.length) return rows ?? null;
  let byTrain = null;
  try {
    byTrain = knownIssuesByTrain(readKnownIssues(tracker ?? portsOn(ghImpl).tracker), { now });
  } catch (error) {
    process.stderr.write(`== scorecard: the known issues were not read from GitHub (${whyOf(error)}); they read "${NOT_MEASURED}"\n`);
  }
  return withKnownIssues(rows, byTrain);
}

const nightlyText = (day) => `SELECT ${day} AS day, run_id, verdict FROM ${Q}.test_runs_latest\` WHERE coverage_build AND label = 'coverage-daily' AND ${MINE} ORDER BY started_at DESC LIMIT 90`;
export const nightlySql = () => ({ bigquery: nightlyText(`DATE(started_at, '${timeZone()}')`), sqlite: nightlyText(`date_tz(started_at, '${timeZone()}')`) });

// #1737: one row per car; a car of several PRs sums them, its executor the line they were written under.
export const lanesSql = () => `WITH escaped AS (
  SELECT repo, pr, COUNT(DISTINCT event_id) AS n FROM ${Q}.car_events_latest\` WHERE stage = 'known_issue_filed' AND ${MINE} GROUP BY repo, pr
),
car AS (
  SELECT c.repo, c.train_issue, IFNULL(c.car_issue, -c.pr) AS car_key, MAX(c.set_developer_executor) AS executor,
    IF(COUNTIF(c.rounds IS NOT NULL) = 0, NULL, SUM(IFNULL(c.rounds, 0))) AS rounds,
    IF(COUNTIF(c.rounds IS NOT NULL) = 0, NULL, SUM(${CAR_KEYS.map((k) => `IFNULL(c.${k}_real, 0)`).join(' + ')})) AS findings_real,
    SUM(IFNULL(k.n, 0)) AS escapes,
    IF(COUNTIF(c.api_price_usd IS NULL) > 0, NULL, SUM(c.api_price_usd)) AS cost_usd
  FROM ${Q}.v_cars\` AS c
  LEFT JOIN escaped AS k ON k.repo = c.repo AND k.pr = c.pr
  WHERE c.train_issue IS NOT NULL AND NOT STARTS_WITH(IFNULL(c.branch, ''), 'train/') AND ${ofRepo('c')}
  GROUP BY c.repo, c.train_issue, car_key
)
SELECT car.train_issue, car.executor, car.rounds, car.findings_real, car.escapes, car.cost_usd, r.code_add, r.go_to_ready_min
FROM car
LEFT JOIN ${Q}.v_railgun\` AS r ON r.repo = car.repo AND IFNULL(r.car_issue, -r.first_pr) = car.car_key AND NOT r.release_pr AND r.merged_at IS NOT NULL AND ${ofRepo('r')}
ORDER BY car.train_issue, car.executor`;

const LANE_TRAINS = 5;
const EXECUTORS = [['claude', 'Claude'], ['codex', 'Codex']];
const mean = (/** @type {number[]} */ xs) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null);
const numbers = (cars, name) => cars.map((c) => c[name]).filter(known).map(Number);
const or = (v, format) => (v == null ? NOT_MEASURED : format(v));
const sumOf = (cars, name) => cars.reduce((s, c) => s + Number(c[name] ?? 0), 0);
function perHundred(cars) {
  const counted = cars.filter((c) => known(c.findings_real) && Number(c.code_add) > 0);
  return counted.length ? fixedTo(1)((100 * sumOf(counted, 'findings_real')) / sumOf(counted, 'code_add')) : NOT_MEASURED;
}
function costPerCar(cars) {
  const priced = numbers(cars, 'cost_usd');
  return priced.length ? `$${fixedTo(2)(mean(priced))}${priced.length < cars.length ? ` (${priced.length} of ${cars.length} priced)` : ''}` : NOT_MEASURED;
}
/** @type {[string, (cars: Record<string, any>[]) => string][]} */
const LANE_MEASURES = [
  ['cars', (cars) => String(cars.length)],
  ['review rounds a car', (cars) => or(mean(numbers(cars, 'rounds')), fixedTo(1))],
  ['verified real findings per 100 code lines', perHundred],
  ['escapes: known issues filed', (cars) => (cars.length ? whole(sumOf(cars, 'escapes')) : NOT_MEASURED)],
  ['cost a car, at API prices', costPerCar],
  ['GO → Ready, median', (cars) => or(median(numbers(cars, 'go_to_ready_min')), (m) => `${fixedTo(1)(m / 60)} h`)],
];

const noCodexSaid = (alone, shown) => (!alone.length ? '' : alone.length === shown ? ' No train here had a Codex lane: each shows its Claude column alone.' : ` ${alone.join(', ')} had no Codex lane: ${alone.length === 1 ? 'its' : 'each shows its'} Claude column alone.`);

/** A train with no Codex car has its Claude column alone. @param {Record<string, any>[] | null} rows @param {{ limit?: number }} [o] */
export function lanesSection(rows, { limit = LANE_TRAINS } = {}) {
  const head = '## Lanes, by executor';
  if (rows == null) return [head, '', '_The lanes could not be read at this refresh._'].join('\n');
  const byTrain = new Map();
  for (const r of rows) byTrain.set(Number(r.train_issue), [...(byTrain.get(Number(r.train_issue)) ?? []), { ...r, executor: r.executor ?? 'claude' }]);
  const trains = [...byTrain.keys()].sort((a, b) => b - a).slice(0, limit);
  if (!trains.length) return '';
  const codex = (t) => byTrain.get(t).some((c) => c.executor === 'codex');
  const columns = trains.flatMap((t) => EXECUTORS.filter(([key]) => key === 'claude' || codex(t)).map(([key, name]) => ({ label: `[#${t}](${config().repoUrl}/issues/${t}) ${name}`, cars: byTrain.get(t).filter((c) => c.executor === key) })));
  const alone = trains.filter((t) => !codex(t)).map((t) => `#${t}`);
  return [
    head,
    '',
    `_The cars of ${trains.length === 1 ? 'the last train' : `the last ${trains.length} trains, newest first`}, by the executor their developer ran on (\`v_cars.set_developer_executor\`, the train's **Developer executor:** line). Escapes are the known issues filed from a car's PRs; a car's cost is its reviews, tests and developer (its session, or its turns on another executor); code lines and GO → Ready are \`v_railgun\`'s, merged cars only. "${NOT_MEASURED}" is no data, never 0.${noCodexSaid(alone, trains.length)}_`,
    '',
    `| measure | ${columns.map((c) => c.label).join(' | ')} |`,
    `|---|${columns.map(() => '---').join('|')}|`,
    ...LANE_MEASURES.map(([name, cell]) => `| ${name} | ${columns.map((c) => cell(c.cars)).join(' | ')} |`),
  ].join('\n');
}

// #1743: the locked-tests A/B, every bug-fix car since the tool shipped (docs/designs/locked-tests.md §6).
export const lockedSql = () => `SELECT * FROM ${Q}.v_locked_tests\` WHERE ${MINE}`;

const TRIAL_CARS = 30;
const TRIAL_DAYS = 56;
const ARMS = [['locked', 'locked (even)'], ['control', 'control (odd)']];
const isTrue = (v) => yes(v) || v === 1 || v === 1n;
const count = (cars, name) => cars.filter((c) => isTrue(c[name])).length;
const meanOf = (cars, name, format) => {
  const xs = numbers(cars, name);
  return xs.length ? `${format(mean(xs))}${xs.length < cars.length ? ` (${xs.length} of ${cars.length})` : ''}` : NOT_MEASURED;
};
const dollars = (v) => `$${fixedTo(2)(v)}`;
/** @type {[string, (cars: Record<string, any>[]) => string][]} */
const LOCKED_MEASURES = [
  ['bug-fix cars', (cars) => String(cars.length)],
  ['settled cars', (cars) => String(count(cars, 'settled'))],
  ['blocked cars', (cars) => String(count(cars, 'blocked'))],
  ["the developer's test lines a car, added / deleted", (cars) => `${meanOf(cars, 'test_lines_added', fixedTo(1))} / ${meanOf(cars, 'test_lines_deleted', fixedTo(1))}`],
  ['flags / revisions / keeps', (cars) => ['flags', 'revisions', 'keeps'].map((k) => whole(sumOf(cars, k))).join(' / ')],
  ['review rounds a car', (cars) => meanOf(cars, 'rounds', fixedTo(1))],
  ['verified real findings per 100 code lines', (cars) => perHundred(cars.map((c) => ({ findings_real: c.real_findings, code_add: c.code_lines })))],
  ['escapes, of the settled cars', (cars) => `${count(cars.filter((c) => isTrue(c.settled)), 'escaped')} of ${count(cars, 'settled')}`],
  ["cost a car, at API prices (the author's runs in it)", (cars) => meanOf(cars, 'api_price_usd', dollars)],
  ["the test author's runs a car", (cars) => meanOf(cars, 'test_author_cost_usd', dollars)],
  ['GO → Ready, median', (cars) => or(median(numbers(cars, 'go_to_ready_min')), (m) => `${fixedTo(1)(m / 60)} h`)],
];

/** 30 settled cars in each arm, or eight weeks after the first car, whichever comes first. @param {Record<string, any>[][]} arms @param {string} now */
function readWhen(arms, now) {
  const first = Math.min(...arms.flat().map((c) => bqMs(c.opened_at) ?? Infinity));
  const settled = arms.map((cars) => count(cars, 'settled'));
  const due = Number.isFinite(first) ? new Date(first + TRIAL_DAYS * 86_400_000) : null;
  const ready = settled.every((n) => n >= TRIAL_CARS) || (due != null && Date.parse(now) >= due.getTime());
  const when = `${TRIAL_CARS} settled cars in each arm (locked ${settled[0]}, control ${settled[1]})${due ? ` or ${due.toISOString().slice(0, 10)}, eight weeks after the first car` : ''}, whichever comes first`;
  return ready ? `**Due now:** read it against the bars below (${when}).` : `Read it at ${when}.`;
}

/** What the row of a car the arm was off for says of RT_TEST_ONE; its file's name alone, never this machine's path. @param {Record<string, any>} r */
function offSaid(r) {
  const at = /^RT_TEST_ONE=none in (\S.*?): no locked test/.exec(String(r.none_reason ?? ''))?.[1];
  if (at) return `none in ${path.basename(at)}`;
  return r.none_cause === 'unset' ? 'unset' : 'unset or none (its record is from before the two were told apart)';
}

/** #2598: the newest locked-arm cars in a row that no author ran for, as the newest one's record says why; none, no line. @param {Record<string, any>[]} rows */
function emptyArm(rows) {
  const arm = rows.filter((r) => r.arm === 'locked').sort((a, b) => (bqMs(b.opened_at) ?? 0) - (bqMs(a.opened_at) ?? 0));
  const ran = arm.findIndex((r) => !isTrue(r.arm_off));
  const run = ran < 0 ? arm : arm.slice(0, ran);
  if (!run.length) return [];
  return [`**The locked arm is empty: ${run.length} car${run.length === 1 ? '' : 's'} in a row** since ${bqIso(run.at(-1)?.opened_at)?.slice(0, 10) ?? NOT_MEASURED}: RT_TEST_ONE is ${offSaid(run[0])}.`, ''];
}

/** The two arms side by side, the cars outside them counted first, as §6 reads them. @param {Record<string, any>[] | null} rows @param {{ now?: string }} [o] */
export function lockedSection(rows, { now = new Date().toISOString() } = {}) {
  const head = '## Locked tests, the A/B';
  if (rows == null) return [head, '', '_The locked tests could not be read at this refresh._'].join('\n');
  if (!rows.length) return '';
  const arms = ARMS.map(([key]) => rows.filter((r) => r.arm === key && !isTrue(r.author_none) && !isTrue(r.arm_off)));
  // A view from before the column cannot say it: never a 0.
  const off = rows.some((r) => 'arm_off' in r) ? count(rows, 'arm_off') : NOT_MEASURED;
  const outside = (pred) => rows.filter((r) => pred(r.arm == null ? '' : String(r.arm))).length;
  return [
    head,
    '',
    ...emptyArm(rows),
    `_Every bug-fix car since the tool shipped, by its arm: \`locked\` (an even issue number) or \`control\` (odd) ([\`v_locked_tests\`](${metricsPage('the-locked-tests-ab-v_locked_tests-1743')}), [the bars, §6](${webOf(sourceRepo(PUBLIC_SOURCE)).file('docs/designs/locked-tests.md', 'main')}#6-the-ab-how-the-gain-is-measured)). Escapes are a car's own PR reverted after its release reached production, and, where a release's publication is its production, that release reverted or hotfixed before the next vehicle; a car's cost is its reviews, tests, developer and test author. "${NOT_MEASURED}" is no data, never 0._`,
    '',
    `Out of the comparison, read first: ${outside((a) => a.startsWith('none:'))} \`none:\`, ${outside((a) => a === 'late')} \`late\`, ${outside((a) => a === '')} with no arm read, ${count(rows, 'author_none')} \`locked\` with no test (the author's \`none\`), ${off} with the locked arm off: RT_TEST_ONE unset or none. ${readWhen(arms, now)}`,
    '',
    `| measure | ${ARMS.map(([, name]) => name).join(' | ')} |`,
    '|---|---|---|',
    ...LOCKED_MEASURES.map(([name, cell]) => `| ${name} | ${arms.map((cars) => cell(cars)).join(' | ')} |`),
    '',
    "- **A gain:** fewer escapes in `locked`, or fewer verified real findings per 100 lines at the same or fewer rounds, with the developer's deleted test lines down, at a cost per car up by no more than the author's runs.",
    "- **No gain:** neither, or a cost that grows faster than the author's runs (contested tests, blocked cars): the tool stays for the cars the owner names, and option 2 is not started.",
    '- **Either way**, the `none:`, `late` and blocked counts are read first: a trial most cars leave is no trial.',
  ].join('\n');
}

// A name the journal lacks (an older or another deployment's journal) leaves a part out, in SQLite's words or
// BigQuery's; anything else, in a bounded read (#1460), may be the budget running out, which must never post as a
// whole history.
const SCHEMA_GAP = /no such (table|column|function)|SQLite cannot read it|has no twin|Not found: (Table|View|Dataset)|Unrecognized name|Name \S+ not found/i;
/** `unread[key]`, where given, keeps a refused or over-budget part's line for its section (#2111, #2112). @param {string} what @param {boolean} strict @param {Record<string, string>} [unread] @param {string} [key] */
const partial = (what, strict, unread, key) => (/** @type {any} */ error) => {
  const reason = String(error?.message ?? error).split('\n')[0].slice(0, 160);
  const notRead = notReadLine(error);
  if (strict && !notRead && !SCHEMA_GAP.test(reason)) throw error;
  process.stderr.write(`== quality history: ${what} ${notRead ?? `not read (${reason})`}; the rest goes out\n`);
  if (notRead && unread && key) unread[key] = notRead;
  return null;
};

/** @param {{ token?: string, queryImpl?: typeof query }} [opts] */
export const readTrains = async ({ token, queryImpl = query } = {}) => (await queryImpl(`SELECT * FROM ${Q}.v_trains\` WHERE ${MINE}`, { token })).map((t) => ({ ...t, started_at: bqIso(t.started_at) }));
/** @param {{ token?: string, queryImpl?: typeof query }} [opts] */
export const readReviewers = ({ token, queryImpl = query } = {}) => queryImpl(`SELECT * FROM ${Q}.v_reviewer_stats\` WHERE ${MINE}`, { token });

/**
 * `heavy: false` leaves the scorecard, the speed, the trains and the reviewers null, each read apart (#2112).
 * @param {{ token?: string, queryImpl?: typeof query, store?: ReturnType<typeof writeStore>, strict?: boolean, from?: 'read' | 'write', heavy?: boolean }} [opts]
 */
export async function readHistory({ token, queryImpl: given = query, store = writeStore(), strict = false, from, heavy = true } = {}) {
  const queryImpl = fromStore(given, from);
  const run = (sql) => queryImpl(sql, { token });
  const billing = (sql) => queryImpl(sql, { token, from: 'write' });
  /** @type {Record<string, string>} */
  const unread = {};
  const part = (/** @type {() => Promise<any>} */ read) => (heavy ? read() : null);
  // The scorecard, the speed and the nightly may each fail alone: the history still goes out, saying so.
  const scorecard = part(() => readScorecard({ token, queryImpl }).catch(partial('the scorecard was', strict, unread, 'scorecard')));
  const railgun = part(() => readRailgun({ token, queryImpl }).catch(partial('the speed figures were', strict, unread, 'railgun')));
  const nightly = queryImpl(nightlySql(), { token }).catch(partial('the nightly coverage builds were', strict));
  const lanes = queryImpl(lanesSql(), { token }).catch(partial('the lanes were', strict));
  const locked = queryImpl(lockedSql(), { token }).catch(partial('the locked tests were', strict));
  const billed = store !== 'sqlite';
  // One Promise.all: a strict read that fails is handled at once, never left pending while the rest are read.
  const [trains, reviewers, testsByDay, coverage, flaky, slowest, costs, gemini, scoredRows, speedRows, nightRows, laneRows, lockedRows] = await Promise.all([
    part(() => readTrains({ token, queryImpl })),
    part(() => readReviewers({ token, queryImpl })),
    run(`SELECT * FROM ${Q}.v_tests_trend\` WHERE ${MINE} ORDER BY day DESC LIMIT 14`),
    run(`SELECT day, AVG(lines_pct) AS lines_pct, AVG(branches_pct) AS branches_pct, AVG(functions_pct) AS functions_pct FROM ${Q}.v_coverage_trend\` WHERE dir = '(all)' AND label = 'coverage-daily' AND ${MINE} GROUP BY day ORDER BY day DESC LIMIT 14`),
    run(`SELECT * FROM ${Q}.v_flaky_files\` WHERE ${MINE} ORDER BY flaky_commits DESC, last_seen DESC LIMIT 20`),
    run(`SELECT * FROM ${Q}.v_slowest_files\` WHERE ${MINE} ORDER BY p90_seconds DESC LIMIT 10`),
    billed ? billing(`SELECT * FROM ${Q}.v_costs\` WHERE source = 'billing_export' AND day >= DATE_SUB(CURRENT_DATE('${timeZone()}'), INTERVAL 14 DAY)`) : null,
    billed ? billing(`SELECT * FROM ${Q}.v_gemini_reconcile\` WHERE day >= DATE_SUB(CURRENT_DATE('${timeZone()}'), INTERVAL 14 DAY) ORDER BY day DESC`) : null,
    scorecard,
    railgun,
    nightly,
    lanes,
    locked,
  ]);
  return {
    trains,
    reviewers,
    testsByDay,
    coverage,
    flaky: flaky.map((f) => ({ ...f, last_seen: bqIso(f.last_seen) })),
    slowest,
    costs,
    gemini,
    scorecard: scoredRows,
    railgun: speedRows,
    nightly: nightRows,
    lanes: laneRows,
    locked: lockedRows,
    unread,
  };
}

// A train with no title read has none here: its number still links.
/** @param {{ train_issue: number }[]} trains @param {Tracker} tracker */
function titles(trains, tracker) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const t of trains) {
    const r = tracker.issue(Number(t.train_issue), ['title']);
    if (r.ok && r.value) out[t.train_issue] = r.value.title.replace(/^Autopilot session /, '');
  }
  return out;
}

// Labelled issues with none marked is a refusal: never a write, never a second history issue beside them.
export function pickHistoryIssue(labelled) {
  const issues = (Array.isArray(labelled) ? labelled : []).filter((i) => Number.isInteger(i?.number) && i.number > 0);
  if (!issues.length) return { create: true };
  const own = issues.filter((i) => String(i.body ?? '').trimStart().startsWith(HISTORY_MARK)).map((i) => i.number).sort((x, y) => x - y);
  if (own.length) return { number: own[0] };
  // By number, never as text, where 100 sorts before 20.
  const named = issues.map((i) => i.number).sort((x, y) => x - y).map((n) => `#${n}`).join(', ');
  return { refuse: `${named} ${issues.length === 1 ? 'carries' : 'carry'} the label ${LABEL}, but no body starts with the history's marker: nothing written; take the label off (#790)` };
}

/** @param {string} body @param {Tracker} tracker */
function historyIssue(body, tracker) {
  const pick = pickHistoryIssue(valueOf(tracker.issues({ state: 'all', labels: [LABEL], limit: 50 }, ['number', 'body'])));
  if (pick.refuse) throw new Error(pick.refuse);
  if (pick.number) return { number: pick.number, created: false };
  // Refused where the label exists already; the pin below is a convenience, and the issue stands without it.
  tracker.createLabel({ name: LABEL, color: '5319E7', description: 'The Quality history issue (rational-trains/quality/history.mjs)' });
  const { number } = valueOf(tracker.createIssue({ title: 'Quality history: every train side by side', labels: [LABEL, 'ops', productLabel()], body }));
  tracker.pinIssue(number);
  return { number, created: true };
}

export const historyOn = ({ settings = loadSettings() } = {}) => settings.get('qualityHistory') !== 'off';
/** The line a caller prints for a history that went out or was left alone. */
export const historyLine = (r) => (r.off ? '== Quality history: not rendered (RT_QUALITY_HISTORY=off)' : `== Quality history: #${r.issue}`);
const discover = (railgun, { now, tracker }) => (railgun?.cars?.length ? postDiscovery(discoveryComment(railgun.cars, { now }), { tracker }) : null);

// #1460: every car's end and the release run this; on the local journal its reads passed 6 GB in that process.
// A stood-in query (a test) is read as it is; the real one inside its budget (quality/bounded-read.mjs).
const RAILGUN = new URL('./railgun-report.mjs', import.meta.url).href;
const HISTORY = import.meta.url;

/** The twins a write here left not current, rebuilt in the bounded child that calls this (#2112), never in the poster. */
/** @param {{ file?: string | null }} [o] another journal than the installation's */
export async function refreshTwins({ file = null } = {}) {
  const { readyJournal, refreshWritten } = await import('./sqlite-journal.mjs');
  return file ? refreshWritten(readyJournal((await import('../lib/sqlite.mjs')).openDatabase(file))) : refreshWritten();
}

/** #2112: on a SQLite journal the heavy parts, one bounded child each, one after another. [key, part, as its line says it, module, export] */
const HEAVY_PARTS = /** @type {const} */ ([
  ['scorecard', 'the scorecard', 'the scorecard was', HISTORY, 'readScorecard'],
  ['railgun', 'the speed figures', 'the speed figures were', RAILGUN, 'readRailgun'],
  ['trains', 'the trains', 'the trains were', HISTORY, 'readTrains'],
  ['reviewers', 'the reviewers', 'the reviewers were', HISTORY, 'readReviewers'],
]);

/**
 * The twins rebuilt first when posting, the light reads in one child, then each heavy part in its own: one over its budget
 * or refused is null with its line, and a posting run records it.
 * @param {typeof boundedRead} readImpl @param {string | undefined} token @param {{ post: boolean, noteImpl: typeof import('./read-refusals.mjs').recordNotRead }} o
 */
async function readParts(readImpl, token, { post, noteImpl }) {
  if (post) {
    await readImpl({ module: HISTORY, name: 'refreshTwins', budget: READ_BUDGET }).catch((error) =>
      process.stderr.write(`== quality history: the materialised twins were not rebuilt (${String(error?.message ?? error).split('\n')[0].slice(0, 160)}): the heavy parts are read live\n`),
    );
  }
  const data = await readImpl({ module: HISTORY, name: 'readHistory', args: { token: token ?? null, strict: true, heavy: false } });
  data.unread ??= {};
  for (const [key, part, said, module, name] of HEAVY_PARTS) {
    data[key] = await readImpl({ module, name, args: { token: token ?? null }, budget: READ_BUDGET }).catch(async (error) => {
      const kept = partial(said, true, data.unread, key)(error);
      if (post && data.unread[key]) await noteImpl({ source: 'history.mjs', part, error, token });
      return kept;
    });
  }
  return data;
}

const REFUSALS = new URL('./read-refusals.mjs', import.meta.url).href;

/**
 * Written in a bounded child too: a write here rebuilds every stale twin in its own process (journal.mjs, #1602). Never throws.
 * @param {typeof boundedRead} readImpl @returns {typeof import('./read-refusals.mjs').recordNotRead}
 */
const boundedNote = (readImpl) => (o) =>
  readImpl({ module: REFUSALS, name: 'recordNotRead', args: { source: o.source, part: o.part, error: String(/** @type {any} */ (o.error)?.message ?? o.error), token: o.token ?? null }, budget: READ_BUDGET }).catch((error) => {
    process.stderr.write(`== quality history: ${o.part} not recorded (${String(error?.message ?? error).split('\n')[0].slice(0, 160)}); nothing else is affected\n`);
    return { ok: false };
  });

/** @param {typeof query | undefined} queryImpl @param {typeof boundedRead} readImpl @param {typeof import('./read-refusals.mjs').recordNotRead} [noteImpl] */
const readsOf = (queryImpl, readImpl, noteImpl = boundedNote(readImpl)) => ({
  history: (token) => (queryImpl ? readHistory({ token, queryImpl }) : readImpl({ module: import.meta.url, name: 'readHistory', args: { token: token ?? null, strict: true } })),
  cloud: (/** @type {string} */ token) => (queryImpl ? readHistory({ token, queryImpl, strict: true, from: 'write' }) : readImpl({ module: import.meta.url, name: 'readHistory', args: { token: token ?? null, strict: true, from: 'write' }, budget: CLOUD_BUDGET })),
  railgun: (token) => (queryImpl ? readRailgun({ token, queryImpl }) : readImpl({ module: RAILGUN, name: 'readRailgun', args: { token: token ?? null } })),
  parts: queryImpl ? null : (/** @type {string | undefined} */ token, /** @type {boolean} */ post) => readParts(readImpl, token, { post, noteImpl }),
});

const withFooter = (/** @type {string} */ body, /** @type {string | null} */ footer) => (footer ? `${body.trimEnd()}\n\n${footer}\n` : body);

/**
 * The history, and the footer naming BigQuery when the local copy's was over its budget (#1599); on a SQLite journal, read in parts (#2112).
 * @param {ReturnType<typeof readsOf>} reads @param {string} token @param {typeof writeStore} [writes] @param {boolean} [post]
 */
async function historyRead(reads, token, writes = writeStore, post = false) {
  if (reads.parts && writes() === 'sqlite') return { data: await reads.parts(token, post), from: null };
  try {
    return { data: await reads.history(token), from: null };
  } catch (error) {
    const said = String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0];
    if (!OVER_BUDGET.test(said) || writes() === 'sqlite') throw error;
    process.stderr.write(`== quality history: the local copy is over its budget (${said}); read from BigQuery\n`);
    return { data: await reads.cloud(token), from: `_Read from ${journalName(undefined, { from: 'write' })} (BigQuery): the local copy's history is over its budget (${said})._` };
  }
}

/** @param {any} data @param {{ post: boolean, tracker: Tracker, now?: string, synced: { ok?: boolean } | null }} o */
function historyBody(data, { post, tracker, now, synced }) {
  const unread = data.unread ?? {};
  const trains = data.trains ?? [];
  const history = renderHistory({ ...data, unread, titles: post ? titles(trains, tracker) : {}, updated: now, geminiSynced: synced ? synced.ok !== false : true });
  const carded = insertBefore(history, scorecardSection(scorecardRows(data.scorecard, { tracker, now }), { trains, why: unread.scorecard }), ['## Reviewers, by train']);
  const scored = insertBefore(carded, nightlyLine(data.nightly), ['## Reviewers, by train']);
  const spoken = insertBefore(scored, historySection(data.railgun, { why: unread.railgun }), ['## Scorecard, by train', '## Reviewers, by train']);
  const laned = insertBefore(spoken, lanesSection(data.lanes), ['## Scorecard, by train', '## Reviewers, by train']);
  return insertBefore(laned, lockedSection(data.locked, { now }), ['## Scorecard, by train', '## Reviewers, by train']);
}

// Never throws.
/**
 * A history past its budget on the local copy is read once more from BigQuery, where the journal is written (#1599).
 * @param {{ post?: boolean, token?: string, queryImpl?: typeof query, now?: string, syncImpl?: typeof syncGeminiRuns, ghImpl?: import('./host.mjs').Gh, tracker?: Tracker, on?: () => boolean, readImpl?: typeof boundedRead, writes?: typeof writeStore, noteImpl?: typeof import('./read-refusals.mjs').recordNotRead }} [opts]
 */
export async function updateHistory({ post = false, token, queryImpl, now, syncImpl = syncGeminiRuns, ghImpl, tracker: given, on = historyOn, readImpl = boundedRead, writes, noteImpl } = {}) {
  try {
    const tracker = given ?? filingTracker(ghImpl);
    // Before the day's estimate is read; only when posting: a dry run never writes.
    const synced = post ? await syncImpl({ days: 3 }) : null;
    if (!on()) {
      const railgun = post
        ? await readsOf(queryImpl, readImpl).railgun(token).catch((error) => {
            process.stderr.write(`== quality history: off; the speed figures were not read (${String(error?.message ?? error).split('\n')[0].slice(0, 160)}), no discovery comment\n`);
            return null;
          })
        : null;
      return { ok: true, off: true, discovery: post ? discover(railgun, { now, tracker }) : null };
    }
    const { data, from } = await historyRead(readsOf(queryImpl, readImpl, noteImpl), token ?? gcloudToken(), writes, post);
    const body = withFooter(historyBody(data, { post, tracker, now, synced }), from);
    if (!post) return { ok: true, body };
    const issue = historyIssue(body, tracker);
    if (!issue.created) valueOf(tracker.editIssue(issue.number, { body }));
    const discovery = discover(data.railgun, { now, tracker });
    return { ok: true, body, issue: issue.number, discovery };
  } catch (error) {
    const reason = whyOf(error);
    process.stderr.write(`== quality history: not ${post ? 'posted' : 'built'} (${reason}); nothing else is affected\n`);
    return { ok: false, error: reason };
  }
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { post: { type: 'boolean', default: false } } });
  const r = await updateHistory({ post: a.post });
  if (r.ok) process.stdout.write(`${a.post || r.off ? historyLine(r) : r.body}\n`);
  process.exitCode = r.ok ? 0 : 1;
}
