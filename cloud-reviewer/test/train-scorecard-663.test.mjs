// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { carsSaid } from '../../ci/test/fixtures/issue-gh.mjs';
import { fileURLToPath } from 'node:url';

import { SCORECARD_CASE, SCORECARD_COLUMNS, SCORECARD_FIGURES, SCORECARD_TYPES, scorecardDiff, scorecardInvariantsSql, scorecardReleasedWant, scorecardRow, scorecardSql, scorecardWant } from '../../quality/check-views.mjs';
import { NOT_MEASURED, SCORECARD_TRAINS, insertBefore, knownIssuesByTrain, scorecardBlock, scorecardRows, scorecardSection, updateHistory, withKnownIssues } from '../../quality/history.mjs';
import { STATUS_MARK } from '../../quality/ride.mjs';
import { configuredRules, pluginsOf } from '../../ci/static/eslint.mjs';
import { inApp, product } from '../../lib/product.mjs';
import { trainScorecard, updateTrainStatus } from '../../quality/train-status.mjs';
import { productRoot } from '../../lib/system-root.mjs';
import { notHeld } from '../../ci/test/fixtures/product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const view = fs.readFileSync(path.resolve(here, '../../quality/views/v_train_scorecard.sql'), 'utf8');
const code = view.replace(/^\s*--.*$/gm, '');
const NOW = '2026-10-14T08:00:00.000Z';
const REPO = 'https://github.com/example-owner/example-repo';

test("the scorecard fixture runs the view's own SQL on fixture rows only", () => {
  const sql = scorecardSql(view);
  assert.ok(!sql.includes('{{project}}.{{dataset}}'), 'a production view is still read');
  assert.ok(!/CREATE OR REPLACE VIEW/.test(sql));
  assert.deepEqual([...new Set([...code.matchAll(/`\{\{project\}\}\.\{\{dataset\}\}\.([A-Za-z0-9_]+)`/g)].map((m) => m[1]))].sort(), ['car_events', 'car_events_latest', 'policy_moments_latest', 'probe_runs_latest', 'review_runs_facts', 'static_findings_latest', 'test_runs_cars', 'train_events_latest', 'v_cars', 'v_compute_costs', 'v_incidents', 'v_pr_size', 'v_reviewer_stats', 'v_train_scorecard', 'v_trains']);
  // The probe's runs every 5 minutes are generated in the query, not sent as rows.
  const { probeSpans, ...sent } = SCORECARD_CASE;
  assert.equal((sql.match(/GENERATE_TIMESTAMP_ARRAY\(/g) ?? []).length, probeSpans.length);
  for (const [name, rows] of Object.entries(sent)) for (const row of rows) for (const key of Object.keys(row)) assert.ok(key in SCORECARD_TYPES[name], `${name} field ${key} has no type`);
  const rowsSent = Object.values(sent).reduce((sum, rows) => sum + rows.length, 0);
  assert.equal((sql.match(/STRUCT\(/g) ?? []).length - (view.match(/STRUCT\(/g) ?? []).length, rowsSent);
  assert.ok(sql.includes(`SELECT ${SCORECARD_COLUMNS.join(', ')} FROM (`));
});

test('each figure has a mark, in its own direction, against the last train that has the figure', () => {
  const plain = [...code.matchAll(/^  f\.([a-z0-9_]+) ([<>]) LAST_VALUE\(f\.([a-z0-9_]+) IGNORE NULLS\) OVER before AS ([a-z0-9_]+)_worse/gm)];
  const gated = [...code.matchAll(/^  IF\(f\.prod_reliability_state = 'measured', f\.([a-z0-9_]+) ([<>]) LAST_VALUE\(IF\(f\.prod_reliability_state = 'measured', f\.([a-z0-9_]+), NULL\) IGNORE NULLS\) OVER before, NULL\) AS ([a-z0-9_]+)_worse/gm)];
  assert.deepEqual(gated.map((m) => m[1]), ['prod_exception_session_pct', 'prod_new_error_types']);
  const marks = [...plain, ...gated].map((m) => ({ figure: m[1], sign: m[2], of: m[3], mark: m[4] }));
  for (const m of marks) assert.deepEqual([m.of, m.mark], [m.figure, m.figure], `${m.mark}_worse does not compare its own figure`);
  assert.deepEqual(marks.map((m) => [m.figure, m.sign === '>' ? 'higher' : 'lower']), SCORECARD_FIGURES);
  assert.equal((code.match(/ AS [a-z0-9_]+_worse\b/g) ?? []).length, SCORECARD_FIGURES.length);
  assert.match(code, /WINDOW before AS \(PARTITION BY f\.repo ORDER BY f\.started_at, f\.train_issue ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING\)/);
  assert.deepEqual(SCORECARD_FIGURES.filter(([, worse]) => worse === 'lower').map(([name]) => name), ['coverage_lines_pct', 'coverage_branches_pct', 'type_checked_pct', 'sonnet_precision', 'gemini_precision', 'gemini_toolless_precision', 'codex_precision', 'deepseek_precision', 'codex_closeout_precision', 'deepseek_closeout_precision']);
});

test('a static figure is gated by its tool having run: not measured is NULL, never 0', () => {
  const gated = { eslint: ['eslint_findings', 'eslint_reported', 'eslint_rules_held', 'sonarjs_findings', 'complexity_max', 'cognitive_max', 'cognitive_p90'], jscpd: ['duplicated_lines', 'duplication_pct'], knip: ['unused_exports'], depcruise: ['cycle_imports'], osv: ['osv_critical', 'osv_high'], semgrep: ['semgrep_findings', 'semgrep_error', 'semgrep_warning', 'semgrep_info'], deps: ['dependabot_open', 'outdated_major'] };
  for (const [tool, figures] of Object.entries(gated)) {
    assert.ok(code.includes(`LOGICAL_OR(s.kind = 'tool' AND s.tool = '${tool}' AND s.status = 'ok') AS ${tool}_ok`), `${tool} has no ok flag`);
    for (const figure of figures) assert.match(code, new RegExp(`IF\\(s\\.${tool}_ok, (IFNULL\\(s\\.${figure}, 0\\)|s\\.${figure}), NULL\\) AS ${figure},`), `${figure} is not gated by ${tool}_ok`);
  }
  for (const figure of ['tsc_errors', 'tsc_strict_errors']) assert.ok(code.includes(`IF(s.rt_tsc_ok, IFNULL(s.${figure}, 0), NULL) AS ${figure},`), `${figure} is not gated by rt-tsc's ok`);
  assert.ok(code.includes("LOGICAL_OR(s.kind = 'tool' AND s.tool = 'rt-tsc' AND s.status = 'ok') AS rt_tsc_ok"));
  assert.ok(code.includes('IF(IF(s.rt_max_lines_applies, s.rt_max_lines_ok, s.eslint_ok), IFNULL(s.files_over_800_lines, 0), NULL) AS files_over_800_lines,'));
  assert.ok(code.includes("s.tool IN ('eslint', 'rt-max-lines') AND s.rule = 'max-lines'"));
  assert.ok(code.includes('IF(t.crap.ok, IFNULL(t.crap.over_30, 0), NULL) AS crap_over_30,'));
  const zeros = code.match(/IFNULL\([a-z0-9_.]+, 0\)/g) ?? [];
  assert.equal(zeros.length, 19);
  assert.equal(zeros.filter((z) => !z.startsWith('IFNULL(s.')).join(), 'IFNULL(m.releases, 0),IFNULL(t.crap.over_30, 0),IFNULL(k.fixed_in_ride, 0),IFNULL(k.left_known, 0),IFNULL(t.outages, 0)');
  assert.ok(code.includes('IF(t.counted, IFNULL(t.outages, 0), NULL) AS prod_outages'));
  assert.ok(code.includes('IF(t.version IS NULL OR t.released_at IS NULL, NULL, IFNULL(m.releases, 0)) AS manual_releases_after'));
  assert.ok(code.includes('IF(s.tools > 0, s.tools_not_run, NULL) AS static_tools_not_run'));
  assert.ok(code.includes("COUNTIF(s.kind = 'tool' AND s.status IN ('did not run', 'unavailable', 'failed')) AS tools_not_run"));
  assert.ok(code.includes('t.run.type_checked_pct AS type_checked_pct,'));
  assert.ok(code.includes("ARRAY_AGG(IF(kind IN ('release', 'queue'), STRUCT(run_id, ts AS started_at, kind AS run_of, type_checked_pct), NULL) IGNORE NULLS ORDER BY tier, ts DESC LIMIT 1)"));
  assert.doesNotMatch(code, /IFNULL\([a-z_.]*type_checked[a-z_]*, 0\)/);
  assert.match(code, /FROM `\{\{project\}\}\.\{\{dataset\}\}\.v_compute_costs`\s+WHERE grain = 'train' AND train_issue IS NOT NULL/);
  assert.doesNotMatch(code, /compute_[a-z_]+_worse/);
});

test("the train's run and its coverage build are picked by the rules the view states", () => {
  assert.match(code, /WHERE verdict = 'PASSED' AND NOT IFNULL\(coverage_build, FALSE\) AND NOT IFNULL\(dirty, FALSE\) AND car_pr IS NOT NULL/);
  assert.match(code, /WHEN 'release' THEN w\.car_pr = t\.release_pr\s/);
  assert.match(code, /JOIN runs AS r ON r\.repo = c\.repo AND r\.car_pr = c\.pr\s+WHERE r\.label = 'release-queue' AND c\.state = 'MERGED'/);
  assert.match(code, /WHEN 'queue' THEN w\.train_issue = t\.train_issue AND t\.release_pr IS NULL\s/);
  assert.match(code, /ORDER BY tier, ts DESC LIMIT 1/);
  assert.match(code, /AND \(NOT t\.released_once OR IFNULL\(w\.branch, ''\) != 'main'\)/);
  assert.match(code, /AND \(NOT t\.released_once OR w\.branch = b\.branch\) AS own,/);
  assert.match(code, /w\.ts >= t\.started_at\s+AND w\.ts <= COALESCE\(t\.released_at, CURRENT_TIMESTAMP\(\)\)/);
  assert.match(code, /t\.released_at IS NOT NULL AND w\.label = 'coverage-daily' AND w\.branch = 'main' AND w\.ts >= t\.released_at AS after,/);
  assert.match(code, /WHERE IFNULL\(r\.coverage_build, FALSE\) AND NOT IFNULL\(r\.dirty, FALSE\) AND IFNULL\(r\.scope, 'full'\) = 'full'\s+GROUP BY r\.repo, r\.run_id/);
  assert.match(code, /ORDER BY IF\(own, 1, 2\), IF\(own, -1, 1\) \* UNIX_MICROS\(ts\) LIMIT 1/);
});

// protects: #883, CRAP read from the train's ordinary run, from an older build in place of a failed one, or from another branch
test("CRAP comes from the train's own coverage build, else the nightly after its release; rt-tsc from the train's run", () => {
  const want = Object.fromEntries([...scorecardWant(), ...scorecardReleasedWant()].map((row) => [row.train_issue, row]));
  const crap = (t) => [want[t].crap_over_30, want[t].crap_run_id, want[t].crap_source, want[t].crap_over_30_worse];
  assert.deepEqual([9500, 9501, 9502, 9503, 9504, 9600, 9601].map(crap), [
    [10, 'c-9500-main', 'own build', null],
    [null, null, null, null],
    [12, 'k-9502', 'own build', true],
    [null, 'c-9503', 'own build', null],
    [null, null, null, null],
    [7, 'n-9600', 'nightly on main', null],
    [null, null, null, null],
  ]);
  const typing = (t) => [want[t].tsc_errors, want[t].tsc_strict_errors, want[t].tsc_errors_worse];
  assert.deepEqual([9502, 9503, 9504, 9601].map(typing), [[40, 2, null], [35, 0, false], [null, null, null], [null, null, null]]);
  assert.equal(SCORECARD_CASE.runs.find((r) => r.run_id === 'k-9502').verdict, 'FAILED', 'a count above the baseline fails the build and is still its count');
});

test("the fixture's answer: every figure, none, worse, and a comparison past a train with no figure", () => {
  const want = Object.fromEntries(scorecardWant().map((row) => [row.train_issue, row]));
  assert.deepEqual(Object.keys(want).map(Number), [9500, 9501, 9502, 9503, 9504]);
  const figures = SCORECARD_FIGURES.map(([name]) => name);
  for (const name of figures) assert.deepEqual([want[9501][name], want[9501][`${name}_worse`]], [null, null], `9501 ${name}`);
  assert.deepEqual(figures.filter((name) => want[9502][name] == null), ['deepseek_precision', 'codex_closeout_precision', 'deepseek_closeout_precision']);
  assert.deepEqual([want[9502].type_checked_pct, want[9502].type_checked_pct_worse, want[9503].type_checked_pct, want[9503].type_checked_pct_worse, want[9504].type_checked_pct, want[9504].type_checked_pct_worse], [40.5, null, 38, true, null, null]);
  assert.deepEqual([9502, 9503, 9504].map((t) => [want[t].compute_runs, want[t].compute_cost_usd, want[t].compute_unpriced_runs]), [[10, 2.41, 0], [12, 2.41, 1], [null, null, null]]);
  assert.deepEqual([9500, 9502, 9503, 9504].map((t) => [want[t].median_bare_code_lines_per_car, want[t].median_bare_code_lines_per_car_worse, want[t].median_code_lines_per_car]), [[null, null, 410], [180, null, 300], [250, true, 401], [null, null, null]]);
  assert.doesNotMatch(code, /median_(code|total)_lines_per_car_worse/);
  assert.deepEqual([want[9502].codex_closeout_real, want[9502].codex_closeout_false], [null, null]);
  assert.deepEqual([want[9502].deepseek_real, want[9502].deepseek_false], [0, 0]);
  for (const name of ['manual_releases_after', 'coverage_lines_pct', 'eslint_findings', 'osv_high', 'static_tools_not_run', 'dev_time_per_car_min', 'sonnet_precision']) assert.equal(want[9503][`${name}_worse`], true, name);
  for (const name of ['coverage_branches_pct', 'sonarjs_findings', 'osv_critical']) assert.equal(want[9503][`${name}_worse`], false, name);
  assert.deepEqual([want[9503].semgrep_findings, want[9503].semgrep_findings_worse, want[9503].static_tools_not_run, want[9503].static_tools_not_run_names], [null, null, 3, 'bandit, ruff, semgrep']);
  assert.deepEqual([want[9503].codex_real, want[9503].codex_false], [null, null]);
  assert.deepEqual([want[9504].released, want[9504].semgrep_findings_worse, want[9504].sonarjs_findings, want[9504].osv_critical, want[9504].unused_exports, want[9504].manual_releases_after], [false, true, 0, 0, null, null]);
  // BigQuery's REST rows are strings.
  const rest = { ...Object.fromEntries(SCORECARD_COLUMNS.map((name) => [name, null])), train_issue: '9503', released: 'true', rounds_per_car: '2.33', coverage_lines_pct: '79.5', static_run_of: 'release', eslint_findings: '25', eslint_findings_worse: 'true', sonarjs_findings_worse: 'false' };
  const read = scorecardRow(rest);
  assert.deepEqual([read.train_issue, read.released, read.rounds_per_car, read.coverage_lines_pct, read.static_run_of, read.eslint_findings, read.eslint_findings_worse, read.sonarjs_findings_worse, read.osv_high_worse], [9503, true, 2.33, 79.5, 'release', 25, true, false, null]);
  assert.deepEqual(scorecardDiff([read], [{ ...read, eslint_findings: 20 }]), ['#9503 eslint_findings: got 25, want 20']);
  assert.match(scorecardInvariantsSql(), /COUNT\(\*\) - COUNT\(DISTINCT train_issue\) AS train_twice/);
  assert.match(scorecardInvariantsSql(), /\(semgrep_findings IS NULL AND semgrep_findings_worse IS NOT NULL\)/);
});

test("ESLint's figure counts the held rules, report-only beside it, and earlier runs keep their figure", () => {
  assert.match(code, /SUM\(IF\(s\.kind = 'rule' AND s\.tool = 'eslint' AND s\.held AND NOT ENDS_WITH\(s\.rule, ':excess'\), s\.count, NULL\)\) AS eslint_findings,/);
  assert.match(code, /SUM\(IF\(s\.kind = 'rule' AND s\.tool = 'eslint' AND NOT s\.held AND NOT ENDS_WITH\(s\.rule, ':excess'\), s\.count, NULL\)\) AS eslint_reported,/);
  assert.match(code, /COUNTIF\(s\.kind = 'rule' AND s\.tool = 'eslint' AND s\.held AND NOT ENDS_WITH\(s\.rule, ':excess'\)\) AS eslint_rules_held,/);
  assert.match(code, /AND s\.held AND STARTS_WITH\(s\.rule, 'sonarjs\/'\)/);
  assert.doesNotMatch(code, /f\.eslint_(reported|rules_held) [<>]/, 'the two beside the figure carry no mark');
  const want = Object.fromEntries(scorecardWant().map((row) => [row.train_issue, row]));
  const tool = (run) => SCORECARD_CASE.static.find((r) => r.run_id === run && r.tool === 'eslint' && r.kind === 'tool').count;
  for (const [train, run] of [[9502, 'r-9502-release'], [9503, 'r-9503-release']]) assert.deepEqual([want[train].eslint_findings, want[train].eslint_reported], [tool(run), 0], String(train));
  assert.deepEqual([tool('r-9504-queue'), want[9504].eslint_findings, want[9504].eslint_reported, want[9504].eslint_rules_held, want[9504].sonarjs_findings, want[9504].eslint_findings_worse], [265, 20, 245, 2, 0, false]);
  assert.equal(want[9501].eslint_reported, null);
});

test("the ESLint tool row's version names every plugin of the app's devDependencies", { skip: notHeld('pnpm-lock.yaml', inApp('package.json')) }, () => {
  assert.deepEqual(pluginsOf({ devDependencies: { '@eslint/js': '1', eslint: '1', 'eslint-config-prettier': '1', 'eslint-plugin-sonarjs': '1', 'eslint-plugin-react-hooks': '1', '@vitest/eslint-plugin': '1', '@eslint-community/eslint-plugin-eslint-comments': '1', react: '1' } }), ['@eslint-community/eslint-plugin-eslint-comments', '@vitest/eslint-plugin', 'eslint-plugin-react-hooks', 'eslint-plugin-sonarjs']);
  assert.deepEqual(pluginsOf({}), []);
  const app = JSON.parse(fs.readFileSync(path.resolve(productRoot(), product().appDir, 'package.json'), 'utf8'));
  assert.ok(pluginsOf(app).includes('eslint-plugin-sonarjs') && pluginsOf(app).includes('eslint-plugin-react-hooks'));
});

test('every rule the config turns on is a finding of count 0', { skip: notHeld('pnpm-lock.yaml', inApp('package.json')) }, async () => {
  const appDir = path.resolve(productRoot(), product().appDir);
  const src = path.join(appDir, 'src');
  const file = path.join(src, fs.readdirSync(src).find((name) => name.endsWith('.js')));
  const rules = await configuredRules([file], appDir);
  const byName = Object.fromEntries(rules.map((r) => [r.rule, r]));
  assert.ok(rules.length > 10 && rules.every((r) => r.count === 0 && ['error', 'warning'].includes(r.severity)));
  assert.equal(new Set(rules.map((r) => r.rule)).size, rules.length);
  assert.ok('no-unused-vars' in byName);
});

const ISSUE = (number, train, { state = 'OPEN', open = 0, done = 0, createdAt = '2026-10-10T08:00:00Z', title = `Known issues from train #${train} (P3)`, mark = true } = {}) => ({
  number,
  title,
  state,
  createdAt,
  body: [mark ? `<!-- known-issues train=${train} -->` : 'By hand.', '## Items', '', ...Array.from({ length: open }, (_, i) => `- [ ] **PR #1 · Sonnet SK${i} at abc** · a line`), ...Array.from({ length: done }, (_, i) => `- [x] **PR #1 · Sonnet S${i} at abc** · done`), '', 'Quoted in a note: `- [ ] not an item`'].join('\n'),
});

test('open known issues come from each train\'s own issue: empty boxes, none when closed', () => {
  const byTrain = knownIssuesByTrain(
    [
      ISSUE(941, 701, { open: 3, done: 2, createdAt: '2026-10-13T18:13:40Z' }),
      ISSUE(717, 707, { state: 'CLOSED', open: 32, done: 13 }),
      ISSUE(573, 565, { mark: false, done: 3, state: 'CLOSED' }),
      ISSUE(837, 827, { mark: false, title: 'Known issues: cart #827 Window Wake (v0.5.10)', open: 4 }),
      ISSUE(950, 900, { open: 1, createdAt: '2026-10-12T08:00:00Z' }),
      ISSUE(951, 900, { open: 2, createdAt: '2026-10-04T08:00:00Z' }),
      { number: 1, title: null, body: null },
    ],
    { now: NOW },
  );
  assert.deepEqual([...byTrain.keys()].sort((a, b) => a - b), [565, 701, 707, 900]);
  assert.deepEqual(byTrain.get(701), { issue: 941, open: 3, oldestDays: 0 });
  assert.deepEqual(byTrain.get(707), { issue: 717, open: 0, oldestDays: null });
  assert.deepEqual(byTrain.get(565), { issue: 573, open: 0, oldestDays: null });
  assert.deepEqual(byTrain.get(900), { issue: 950, open: 3, oldestDays: 10 });
  assert.equal(knownIssuesByTrain(null).size, 0);
});

test('known issues are marked against the last train that has the figure, and not measured without one', () => {
  const rows = [{ train_issue: '565' }, { train_issue: '827' }, { train_issue: '707' }, { train_issue: '701' }];
  const byTrain = new Map([[565, { issue: 573, open: 2, oldestDays: 6 }], [707, { issue: 717, open: 2, oldestDays: 4 }], [701, { issue: 941, open: 3, oldestDays: 0 }]]);
  const marked = withKnownIssues(rows, byTrain);
  assert.deepEqual(marked.map((r) => [r.known_issues_open, r.known_issues_open_worse, r.known_issues_issue]), [[2, null, 573], [null, null, null], [2, false, 717], [3, true, 941]]);
  assert.deepEqual(withKnownIssues(rows, null).map((r) => [r.known_issues_open, r.known_issues_open_worse]), [[null, null], [null, null], [null, null], [null, null]]);
});

// A row as BigQuery's REST API returns it: every value a string or null.
const ROW = {
  train_issue: '701', released: 'false', released_once: 'true', release_version: null, first_version: null, last_version: null, started_at: '2026-10-13T17:35:00.000Z',
  manual_releases_after: null, coverage_lines_pct: '87.38', coverage_branches_pct: '81.5', coverage_changed_lines_pct: '62.5', coverage_changed_branches_pct: null, coverage_run_id: 'cov-1', type_checked_pct: null,
  eslint_findings: '258', eslint_reported: '0', eslint_rules_held: '4', sonarjs_findings: '140', duplicated_lines: '1359', duplication_pct: '1.56', files_over_800_lines: '8', complexity_max: '101', cognitive_max: '152', cognitive_p90: '1', unused_exports: '65', cycle_imports: '6',
  osv_critical: '0', osv_high: '13', semgrep_findings: '65', semgrep_error: '0', semgrep_warning: '65', semgrep_info: '0',
  static_tools: '6', static_tools_not_run: '0', static_tools_not_run_names: null, static_run_id: 'run-1', static_run_of: 'queue',
  dev_time_per_car_min: '53.1', median_release_time_min: '10', rounds_per_car: '1.57', sized_cars: '7', median_bare_code_lines_per_car: '152', median_code_lines_per_car: '272.5', median_total_lines_per_car: '611', large_cars_pct: '42.9', median_bare_code_lines_per_car_worse: 'true', large_cars_pct_worse: 'false', compute_runs: '28', compute_cost_usd: '6.57', compute_unpriced_runs: '1',
  sonnet_real: '1', sonnet_false: '3', gemini_real: '1', gemini_false: '4', codex_real: null, codex_false: null, deepseek_real: '0', deepseek_false: '0',
  coverage_lines_pct_worse: 'true', coverage_branches_pct_worse: 'false', complexity_max_worse: 'true', osv_high_worse: 'true', dev_time_per_car_min_worse: 'true', sonnet_precision_worse: 'true', gemini_precision_worse: 'false',
  known_issues_open: 20, known_issues_oldest_days: 0, known_issues_issue: 941, known_issues_open_worse: true,
};
const BARE = { train_issue: '343', released: 'true', released_once: 'false', first_version: '0.1.172', last_version: '0.1.198', started_at: '2026-10-05T00:44:00.000Z' };

test("a train's scorecard in its status: a line per group, marks where worse, not measured where there is nothing", () => {
  const block = scorecardBlock(ROW);
  const line = (group) => block.split('\n').find((l) => l.startsWith(`- **${group}:**`));
  assert.match(block, /^\*\*Scorecard so far\*\* \(this train's row of `v_train_scorecard`; ⚠️ is worse than the last train before it that has the figure; "not measured" is no data, never 0/);
  assert.equal(line('Escaped'), '- **Escaped:** manual releases after it not measured · known issues open 20 ⚠️ (oldest 0 d, #941) · known issues filed not measured');
  assert.equal(line('Code health'), '- **Code health:** coverage, lines / branches 87.38% ⚠️ / 81.50% · coverage of the changed lines, lines / branches 62.50% / not measured · files type-checked not measured · rt-tsc errors / strict not measured · functions above CRAP 30 not measured · ESLint findings / of them sonarjs 258 / 140 over 4 rules held · report-only 0 · duplicated lines (share) 1,359 (1.56%) · files over 800 lines 8 · function complexity max / cognitive max / cognitive p90 101 ⚠️ / 152 / 1.00 · unused exports 65 · imports in a cycle 6');
  assert.equal(line('Security'), '- **Security:** OSV critical / high 0 / 13 ⚠️ · Semgrep findings (error / warning / info) 65 (0 / 65 / 0) · static tools that did not run 0 of 6');
  assert.equal(line('Delivery'), "- **Delivery:** Dev Time a car 53.1 min ⚠️ · Release Time, the cars' median 10 min · review rounds a car 1.57 · code lines a car without comments and blanks, median / share over 250 152 ⚠️ / 43% (with them 273, all lines 611, 7 car PRs) · test compute $6.57 over 28 runs (1 with no price) · real / false findings: Sonnet 1 / 3 ⚠️, Gemini 1 / 4, Gemini toolless not measured, DeepSeek 0 / 0, Codex not measured · over the whole train at its close-out: Codex not measured, DeepSeek not measured");
  assert.match(scorecardBlock({ ...ROW, gemini_toolless_real: '2', gemini_toolless_false: '1', gemini_toolless_precision_worse: 'true' }), / · real \/ false findings: Sonnet 1 \/ 3 ⚠️, Gemini 1 \/ 4, Gemini toolless 2 \/ 1 ⚠️, DeepSeek 0 \/ 0, Codex not measured · /);
  assert.match(scorecardBlock({ ...ROW, gemini_toolless_state: 'not run', gemini_toolless_note: '#1023: a shadow trial, on no car of this train' }), /, Gemini toolless not run \(#1023: a shadow trial, on no car of this train\), /);
  const delivery = (row) => scorecardBlock(row).split('\n').find((l) => l.startsWith('- **Delivery:**'));
  const SIZE = / · code lines a car without comments and blanks, median \/ share over 250 /;
  assert.match(delivery({ ...ROW, sized_cars: null, median_bare_code_lines_per_car: null, median_code_lines_per_car: null, median_total_lines_per_car: null, large_cars_pct: null }), new RegExp(`${SIZE.source}not measured · `));
  assert.match(delivery({ ...ROW, sized_cars: '1', median_bare_code_lines_per_car: '0', median_code_lines_per_car: '0', median_total_lines_per_car: '12', large_cars_pct: '0', median_bare_code_lines_per_car_worse: 'false' }), new RegExp(`${SIZE.source}0 / 0% \\(with them 0, all lines 12, 1 car PR\\) · `));
  assert.match(delivery({ ...ROW, median_bare_code_lines_per_car: null, median_bare_code_lines_per_car_worse: null, median_code_lines_per_car_worse: 'true' }), new RegExp(`${SIZE.source}not measured / 43% \\(with them 273, all lines 611, 7 car PRs\\) · `));
  assert.match(delivery({ ...ROW, compute_unpriced_runs: '0' }), / · test compute \$6\.57 over 28 runs · /);
  assert.match(delivery({ ...ROW, compute_runs: '1', compute_cost_usd: null, compute_unpriced_runs: '1' }), / · test compute 1 run, none with a price · /);
  assert.match(delivery({ ...ROW, compute_runs: null, compute_cost_usd: null, compute_unpriced_runs: null }), / · test compute not measured · /);
  const closedOut = scorecardBlock({ ...ROW, codex_closeout_real: '6', codex_closeout_false: '0', codex_closeout_precision_worse: 'false', deepseek_closeout_real: '1', deepseek_closeout_false: '2', deepseek_closeout_precision_worse: 'true' });
  assert.match(closedOut, /real \/ false findings: Sonnet 1 \/ 3 ⚠️, Gemini 1 \/ 4, Gemini toolless not measured, DeepSeek 0 \/ 0, Codex not measured · over the whole train at its close-out: Codex 6 \/ 0, DeepSeek 1 \/ 2 ⚠️$/m);
  assert.equal(line('Reliability in production'), '- **Reliability in production:** sessions with an exception / new error types, the 7 days after the release not measured');
  const reliability = (o) => scorecardBlock({ ...ROW, ...o }).split('\n').find((l) => l.startsWith('- **Reliability in production:**')).replace(/^.* the 7 days after the release /, '');
  assert.equal(reliability({ prod_reliability_state: 'not run', prod_reliability_note: 'no reading recorded yet' }), 'not run (no reading recorded yet)');
  assert.equal(reliability({ prod_exception_session_pct: '2.5', prod_new_error_types: '1', prod_exception_session_pct_worse: 'true', prod_new_error_types_worse: 'false', prod_reliability_state: 'measured', prod_reliability_note: '1 of 40 sessions with an exception; 7.0 of 7 days read' }), '2.50% ⚠️ / 1 (1 of 40 sessions with an exception; 7.0 of 7 days read)');
  assert.equal(reliability({ prod_exception_session_pct: '0', prod_new_error_types: '0', prod_reliability_state: 'window open', prod_reliability_note: '0 of 3 sessions with an exception; 0.1 of 7 days read' }), '0.00% / 0 (window open: 0 of 3 sessions with an exception; 0.1 of 7 days read)');
  assert.equal(reliability({ prod_exception_session_pct: null, prod_new_error_types: '0', prod_reliability_state: 'window open', prod_reliability_note: '0 of 0 sessions with an exception; 0.1 of 7 days read' }), 'not measured (no session) (window open: 0 of 0 sessions with an exception; 0.1 of 7 days read)');
  assert.equal(reliability({ prod_exception_session_pct: null, prod_new_error_types: null, prod_reliability_state: 'measured', prod_reliability_note: '0 of 0 sessions with an exception; 7.0 of 7 days read' }), 'not measured (no session) (0 of 0 sessions with an exception; 7.0 of 7 days read)');
  assert.match(block, /_Static figures: the release queue's cloud run for the last car that landed, `run-1`\. Coverage: its own build, `cov-1`\._$/);
  const health = (o) => scorecardBlock({ ...ROW, ...o });
  assert.match(health({ tsc_errors: '130', tsc_strict_errors: '4', tsc_errors_worse: 'true', crap_over_30: '240', crap_run_id: 'k-1', crap_source: 'own build' }), / · rt-tsc errors \/ strict 130 ⚠️ \/ 4 · functions above CRAP 30 240 · .*Coverage: its own build, `cov-1`\. CRAP: its own coverage build, `k-1`\._$/s);
  assert.match(health({ crap_run_id: 'n-1', crap_source: 'nightly on main' }), / · functions above CRAP 30 not measured \(no crapper result in `n-1`\) · .*CRAP: no coverage build of its own; the nightly on main, `n-1`\._$/s);
  const eslint = (o) => scorecardBlock({ ...ROW, ...o }).match(/ESLint findings \/ of them sonarjs (.*?) · duplicated/)[1];
  assert.equal(eslint({ eslint_findings: '20', sonarjs_findings: '0', eslint_rules_held: '1', eslint_reported: '2450' }), '20 / 0 over 1 rule held · report-only 2,450');
  assert.equal(eslint({ eslint_rules_held: undefined, eslint_reported: undefined }), '258 / 140');
  assert.equal(eslint({ eslint_findings: null, sonarjs_findings: null, eslint_rules_held: null, eslint_reported: null }), NOT_MEASURED);
  const timedOut = scorecardBlock({ ...ROW, released: 'true', semgrep_findings: null, semgrep_error: null, semgrep_warning: null, semgrep_info: null, static_tools_not_run: '1', static_tools_not_run_names: 'semgrep', static_tools_not_run_worse: 'true', static_run_of: 'release' });
  assert.match(timedOut, /^\*\*Scorecard\*\* \(/);
  assert.match(timedOut, /Semgrep findings \(error \/ warning \/ info\) not measured · static tools that did not run 1 ⚠️ of 6 \(semgrep\)/);
  assert.match(timedOut, /Static figures: its release PR's cloud run, `run-1`/);
  const bare = scorecardBlock(BARE);
  assert.equal(bare.split(NOT_MEASURED).length - 1, 31);
  assert.doesNotMatch(bare.replace(/never 0/, ''), /\b0\b|null|undefined|NaN/);
  assert.match(bare, /Static figures: no cloud run of this train has them\. Coverage: no coverage build of its own yet/);
  assert.equal(scorecardBlock(undefined), '');
});

test('the history shows the last trains side by side, newest first, a table per group', () => {
  const rows = [BARE, { ...ROW, train_issue: '700', released: 'true', release_version: '0.5.15.0', static_tools_not_run_names: 'semgrep | osv' }, ROW];
  const section = scorecardSection(rows);
  assert.ok(section.startsWith('## Scorecard, by train\n\n_One row of `v_train_scorecard` per train, the last 3 of 3, newest first'));
  const tables = section.split('\n').filter((l) => l.startsWith('| '));
  const firsts = tables.filter((l) => l.startsWith('| [#')).map((l) => l.match(/^\| \[#(\d+)\]\([^)]+\)([^|]*)\|/).slice(1, 3).map((s) => s.trim()));
  assert.deepEqual(firsts.slice(0, 3), [['701', 'running'], ['700', 'v0.5.15.0'], ['343', 'v0.1.172–v0.1.198']]);
  assert.deepEqual(section.split('\n').filter((l) => l.startsWith('**')).map((l) => l.replace(/\*\*/g, '').split(':')[0]), ['Escaped defects and delivery', 'Code health', 'Security', 'Reliability in production']);
  const headers = tables.filter((l) => l.startsWith('| train |'));
  assert.equal(headers.length, 4);
  for (const header of headers) {
    const at = tables.indexOf(header);
    // `tables` holds no separator line (it starts "|---"), so a header's rows follow it directly.
    for (const row of tables.slice(at + 1, at + 1 + rows.length)) assert.equal(row.split('|').length, header.split('|').length, row);
  }
  assert.match(section, /\| 0 of 6 \(semgrep osv\) \|/);
  assert.match(section, new RegExp(`\\[#343\\]\\(${REPO}/issues/343\\) v0\\.1\\.172–v0\\.1\\.198 \\| ${NOT_MEASURED} \\| ${NOT_MEASURED} \\|`));
  const many = Array.from({ length: SCORECARD_TRAINS + 4 }, (_, i) => ({ ...BARE, train_issue: String(100 + i) }));
  const cut = scorecardSection(many);
  assert.match(cut, new RegExp(`the last ${SCORECARD_TRAINS} of ${SCORECARD_TRAINS + 4}, newest first`));
  assert.equal(cut.split('\n').filter((l) => l.startsWith('| [#')).length, 4 * SCORECARD_TRAINS);
  assert.ok(cut.includes(`[#${100 + SCORECARD_TRAINS + 3}]`) && !cut.includes('[#103]'));
  assert.equal(scorecardSection([]), '');
  assert.equal(scorecardSection(null), '## Scorecard, by train\n\n_The scorecard could not be read at this refresh._');
});

test('a section is put before its place, or at the end', () => {
  const body = ['head', '', '| # | car |', '|---|---|', '| 1 | x |', '', '**The ride** (one section per car):', '', 'chart'].join('\n');
  assert.equal(insertBefore(body, 'S1\nS2', ['**The ride**', '_No ride yet']), ['head', '', '| # | car |', '|---|---|', '| 1 | x |', '', 'S1', 'S2', '', '**The ride** (one section per car):', '', 'chart'].join('\n'));
  assert.equal(insertBefore('a\n\n_No ride yet: no car has events._', 'S', ['**The ride**', '_No ride yet']), 'a\n\nS\n\n_No ride yet: no car has events._');
  assert.equal(insertBefore('a', 'S', ['## Reviewers']), 'a\n\nS');
  assert.equal(insertBefore('a', '', ['a']), 'a');
});

const quiet = async (fn) => {
  const errs = [];
  const write = process.stderr.write;
  process.stderr.write = (s) => (errs.push(String(s)), true);
  try {
    return [await fn(), errs.join('')];
  } finally {
    process.stderr.write = write;
  }
};
const KNOWN = JSON.stringify([ISSUE(941, 701, { open: 20, createdAt: '2026-10-13T18:13:40Z' }), ISSUE(908, 700, { open: 12 })]);
const VIEW_ROWS = [{ ...BARE }, { ...ROW, train_issue: '700', released: 'true', release_version: '0.5.15.0', started_at: '1791888780' }, { ...ROW, known_issues_open: undefined, known_issues_open_worse: undefined, started_at: '1791912900' }];

test('the status carries its scorecard under the cars, and never fails for it', async () => {
  const issues = [{ number: 486, title: 'Car', state: 'OPEN' }];
  const sub = () => carsSaid(issues);
  const calls = [];
  const raw = (args) => {
    calls.push(args.slice(0, 2).join(' '));
    raw.asked.push(args);
    return args.includes('P3') ? KNOWN : '';
  };
  raw.asked = [];
  const asksOf = (asked) => asked.filter((args) => args.includes('P3') || args.includes('--search'));
  const queryImpl = async (sql) => (sql.includes('v_train_scorecard') ? VIEW_ROWS : []);
  const r = await updateTrainStatus(701, { gh: sub, ghRaw: raw, token: 't', queryImpl, now: NOW });
  assert.equal(r.ok, true);
  assert.ok(r.body.startsWith(STATUS_MARK));
  const lines = r.body.split('\n');
  const [table, card, ride] = [lines.findIndex((l) => l.startsWith('| # | car |')), lines.findIndex((l) => l.startsWith('**Scorecard so far**')), lines.findIndex((l) => l.startsWith('_No ride yet'))];
  assert.ok(table > 0 && card > table && ride > card, `${table} ${card} ${ride}`);
  assert.equal(lines[table + 3], '');
  assert.ok(!lines.slice(card, ride).some((l) => l.startsWith('|')));
  assert.match(r.body, /known issues open 20 ⚠️ \(oldest 0 d, #941\)/);
  assert.match(r.body, /ESLint findings \/ of them sonarjs 258 \/ 140/);
  assert.equal(calls.filter((c) => c === 'issue list').length, 2, 'the history link and the known issues: one read each');
  // The known issues are listed by their label, never searched: the search index lags behind an issue just filed.
  assert.deepEqual(asksOf(raw.asked), [['issue', 'list', '--repo', 'example-owner/example-repo', '--state', 'all', '--label', 'P3', '--limit', '500', '--json', 'number,title,state,createdAt,body']]);
  const asked = [];
  assert.equal(await trainScorecard(999, { token: 't', queryImpl, gh: (args) => (asked.push(args), '[]'), now: NOW }), '');
  assert.deepEqual(asked, []);
  const [noGitHub, said] = await quiet(() => trainScorecard(701, { token: 't', queryImpl, gh: () => { throw new Error('API rate limit exceeded'); }, now: NOW }));
  assert.match(noGitHub, /known issues open not measured · known issues filed not measured\n/);
  assert.match(noGitHub, /OSV critical \/ high 0 \/ 13 ⚠️/);
  assert.match(said, /the known issues were not read from GitHub \(API rate limit exceeded\)/);
  const [down, why] = await quiet(() => updateTrainStatus(701, { gh: sub, ghRaw: raw, token: 't', queryImpl: async (sql) => { if (sql.includes('v_train_scorecard')) throw new Error('query: 404 Not found: Table v_train_scorecard'); return []; }, now: NOW }));
  assert.equal(down.ok, true);
  assert.ok(!down.body.includes('Scorecard'));
  assert.match(why, /train status: the scorecard was not read \(query: 404 Not found: Table v_train_scorecard\); the status goes out without it/);
});

test('the history carries the scorecard above the reviewers, and still goes out without it', async () => {
  const calls = [];
  const ghImpl = (args) => {
    calls.push(args.slice(0, 2).join(' '));
    return args.includes('P3') ? KNOWN : '[]';
  };
  const dry = await updateHistory({ token: 't', queryImpl: async (sql) => ((sql.bigquery ?? sql).includes('v_train_scorecard') ? VIEW_ROWS : []), syncImpl: async () => ({ ok: true }), now: NOW, ghImpl });
  assert.equal(dry.ok, true);
  const at = (heading) => dry.body.split('\n').indexOf(heading);
  assert.ok(at('## Trains') > 0 && at('## Scorecard, by train') > at('## Trains') && at('## Reviewers, by train') > at('## Scorecard, by train'));
  assert.match(dry.body, /\[#701\]\([^)]+\) running \| not measured \| 20 ⚠️ \(oldest 0 d, #941\) \| not measured \| 53\.1 min ⚠️ \| 10 min \| 1\.57 \| 152 ⚠️ \/ 43% \(with them 273, all lines 611, 7 car PRs\) \| \$6\.57 over 28 runs \(1 with no price\) \|/);
  assert.deepEqual(calls, ['issue list']);
  const none = [];
  const empty = await updateHistory({ token: 't', queryImpl: async () => [], syncImpl: async () => ({ ok: true }), now: NOW, ghImpl: (args) => (none.push(args), '[]') });
  assert.ok(empty.ok && !empty.body.includes('Scorecard'));
  assert.deepEqual(none, []);
  const [down, why] = await quiet(() => updateHistory({ token: 't', queryImpl: async (sql) => { if ((sql.bigquery ?? sql).includes('v_train_scorecard')) throw new Error('query: 404 Not found'); return []; }, syncImpl: async () => ({ ok: true }), now: NOW, ghImpl }));
  assert.equal(down.ok, true);
  assert.match(down.body, /## Scorecard, by train\n\n_The scorecard could not be read at this refresh\._\n\nNightly coverage: not measured\n\n## Reviewers, by train/);
  assert.match(why, /quality history: the scorecard was not read \(query: 404 Not found\); the rest goes out/);
  assert.deepEqual(scorecardRows(null), null);
});
