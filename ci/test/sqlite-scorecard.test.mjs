import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { config } from '../../lib/config.mjs';
import { GATE_NAMES, PRODUCT_FILE, parseEnvFile } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { readScorecard } from '../../quality/history.mjs';
import { readJournal } from '../../quality/reliability.mjs';
import { staticRows } from '../../quality/testRuns.mjs';
import {
  SCORECARD_CASE,
  SCORECARD_COLUMNS,
  SCORECARD_RELEASED_CASE,
  SCORECARD_SCHEMA,
  SCORECARD_STATE_COLUMNS,
  SCORECARD_STATES_CASE,
  SCORECARD_STATES_WANT,
  SCORECARD_TYPES,
  scorecardDiff,
  scorecardReleasedWant,
  scorecardRow,
  scorecardStateRow,
  scorecardStatesDiff,
  scorecardStatesUnruled,
  scorecardWant,
  SC_POLICY,
} from '../../quality/check-views/scorecard.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { SCORECARD_SCOPE_CASE } from '../../quality/check-views/scope.mjs';
import { classMatrix } from '../static/classes.mjs';
import { ANALYSIS_CLASSES } from '../../lib/seams/validate.mjs';

const REPO = config().repo;
const RECORDED = '2026-11-01T00:00:00Z';
const FIVE_MINUTES = 5 * 60 * 1000;
const epoch = (iso) => (iso == null ? null : Date.parse(iso) / 1000);
const typed = (rows, types) => (rows ?? []).map((r) => ({ repo: REPO, ...Object.fromEntries(Object.entries(r).map(([k, v]) => [k, types[k] === 'TIMESTAMP' ? epoch(v) : types[k] === 'NUMERIC' && v != null ? Number(v) : v])) }));
const spanOf = ({ from, to }) => Array.from({ length: (Date.parse(to) - Date.parse(from)) / FIVE_MINUTES + 1 }, (_, i) => ({ recorded_at: new Date(Date.parse(from) + i * FIVE_MINUTES).toISOString(), target: 'app' }));

function scorecardJournal(c) {
  const t = SCORECARD_TYPES;
  const probes = [...(c.probes ?? []), ...(c.probeSpans ?? []).flatMap(spanOf)];
  return fixtureJournal({
    rows: {
      car_events: (c.rawEvents ?? c.events ?? []).map((e) => ({ ...e, recorded_at: e.ts, source: 'fixture' })),
      test_runs: c.runs.map(({ car_pr, ...r }) => ({ ...r, pr: car_pr, recorded_at: r.started_at, source: 'fixture', from_summary: true })),
      static_findings: (c.static ?? []).map((s) => ({ ...s, recorded_at: RECORDED, source: 'fixture' })),
      probe_runs: probes.map((p) => ({ ...p, ok: true, latency_ms: 100 })),
      policy_moments: (c.policy ?? []).map((p) => ({ repo: REPO, ...p, recorded_at: RECORDED, source: 'fixture' })),
    },
    asRows: {
      v_trains: typed(c.trains, t.trains),
      v_cars: typed(c.cars, t.cars),
      v_reviewer_stats: typed(c.reviewers, t.reviewers),
      review_runs_facts: typed(c.briefs, t.briefs),
      car_events_latest: typed(c.events, t.events),
      v_compute_costs: typed(c.compute, t.compute),
      train_events_latest: typed(c.reliability, t.reliability),
      v_pr_size: typed(c.sizes, t.sizes),
      v_incidents: typed(c.incidents, t.incidents),
    },
  });
}

const scorecardOf = (c, columns) => {
  const db = scorecardJournal(c);
  const got = db.query(`SELECT ${columns.join(', ')} FROM v_train_scorecard ORDER BY train_issue`);
  db.close();
  return got;
};

// protects: a scorecard figure or a `_worse` mark worked out otherwise on SQLite than the BigQuery view's fixture wants
test("v_train_scorecard gives SCORECARD_CASE's, SCORECARD_RELEASED_CASE's and SCORECARD_SCOPE_CASE's wants", () => {
  for (const [c, want] of [[SCORECARD_CASE, scorecardWant()], [SCORECARD_RELEASED_CASE, scorecardReleasedWant()], [SCORECARD_SCOPE_CASE, scorecardWant()]]) {
    assert.deepEqual(scorecardDiff(scorecardOf(c, SCORECARD_COLUMNS).map(scorecardRow), want), []);
  }
});

const READS_AS = { INTEGER: /^-?\d+$/, FLOAT: /^-?\d+(\.\d+)?(e-?\d+)?$/, NUMERIC: /^-?\d+(\.\d+)?$/, TIMESTAMP: /^\d+(\.\d+)?$/, BOOLEAN: /^(true|false)$/, STRING: /^/ };

// protects: a column of the scorecard lost, renamed, moved or retyped on SQLite by the BigQuery view's rewrite (#2179)
test('[2179-20cbce] the SQLite twin returns every column the scorecard had before #2179, in order, each read as its BigQuery type', () => {
  const rows = [SCORECARD_CASE, SCORECARD_STATES_CASE].flatMap((c) => scorecardOf(c, ['*']));
  assert.deepEqual(Object.keys(rows[0]), SCORECARD_SCHEMA.map(([name]) => name));
  const misread = SCORECARD_SCHEMA.flatMap(([name, type]) => rows.filter((r) => r[name] != null && !READS_AS[type].test(String(r[name]))).map((r) => `#${r.train_issue} ${name} ${type}: ${r[name]}`));
  assert.deepEqual(misread, []);
  const filled = SCORECARD_SCHEMA.filter(([name, type]) => type !== 'STRING' && rows.some((r) => r[name] != null)).length;
  assert.ok(filled > 90, `only ${filled} typed columns hold a value on the fixtures`);
});

const scorecardView = () => fs.readFileSync(path.join(systemRoot(), 'quality', 'views', 'v_train_scorecard.sql'), 'utf8');
const trainOf = (rows, train) => rows.find((r) => String(r.train_issue) === String(train));

// protects: a SARIF tool that came back unavailable or failed, which turns the run red, read as a tool that ran (#1256)
test('[1824-3914cc] tools_not_run and its names count a tool that is unavailable or failed beside one that did not run, in the view and its twin', () => {
  const row = trainOf(scorecardOf(SCORECARD_CASE, ['train_issue', 'static_tools', 'static_tools_not_run', 'static_tools_not_run_names']), 9503);
  assert.deepEqual([row.static_tools, row.static_tools_not_run, row.static_tools_not_run_names].map(String), ['11', '3', 'bandit, ruff, semgrep']);
  for (const column of ['tools_not_run', 'tools_not_run_names']) assert.match(scorecardView(), new RegExp(`s\\.status IN \\('did not run', 'unavailable', 'failed'\\)[^\\n]* AS ${column},`), column);
});

// protects: an ESLint `<rule>:excess` row, a sum of distances above a limit, added into the finding counts (#1292)
test("[1824-0cbcc3] L13: the scorecard's four ESLint and sonarjs sums leave `:excess` rows out, in the view and its twin", () => {
  assert.equal(SCORECARD_CASE.static.filter((s) => s.run_id === 'r-9504-queue' && s.rule.endsWith(':excess')).length, 2, 'a held and a reported excess');
  const row = trainOf(scorecardOf(SCORECARD_CASE, ['train_issue', 'eslint_findings', 'eslint_reported', 'eslint_rules_held', 'sonarjs_findings']), 9504);
  assert.deepEqual([row.eslint_findings, row.eslint_reported, row.eslint_rules_held, row.sonarjs_findings].map(Number), [20, 245, 2, 0]);
  for (const column of ['eslint_findings', 'eslint_reported', 'eslint_rules_held', 'sonarjs_findings']) assert.match(scorecardView(), new RegExp(`AND NOT ENDS_WITH\\(s\\.rule, ':excess'\\)[^\\n]* AS ${column},`), column);
});

// protects: a reviewer's, the coverage's or the reliability's state and note, or the known issues, read otherwise on SQLite
test('v_train_scorecard gives SCORECARD_STATES_WANT on SCORECARD_STATES_CASE', () => {
  assert.deepEqual(scorecardStatesDiff(scorecardOf(SCORECARD_STATES_CASE, SCORECARD_STATE_COLUMNS).map(scorecardStateRow)), []);
});

const OTHER = 'fx-owner/second-deployment';
const UNRULED = 'fx-owner/third-deployment';
/** @param {Record<string, any>} c @param {string} repo */
const ofRepo = (c, repo) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, Array.isArray(v) ? v.map((r) => ({ ...r, repo })) : v]));
const EARLY = SC_POLICY.map((p) => ({ ...p, at: '2026-01-01T00:00:00Z' }));
const notRun = (note) => ['not run', note];
const pairs = (o) => Object.fromEntries(Object.entries(o).flatMap(([k, [state, note]]) => [[`${k}_state`, state], [`${k}_note`, note]]));
const EARLY_WANT = SCORECARD_STATES_WANT.map((w) => ({
  ...w,
  ...({
    9700: pairs({ codex: ['off by policy', '#479: no per-car Codex'], deepseek: notRun('no review of its cars recorded'), deepseek_closeout: notRun('no close-out review recorded'), prod_reliability: notRun('no reading recorded yet') }),
    9701: pairs({ deepseek_closeout: notRun('no close-out review recorded') }),
  }[w.train_issue] ?? {}),
}));

// protects: a deployment's scorecard judged by another deployment's rulings, or its trains lost where it has none
test("[1986-59a195] on SQLite each deployment's scorecard reads its own policy moments: the first's, another's earlier ones, and none", () => {
  const cases = [ofRepo({ ...SCORECARD_STATES_CASE, policy: SC_POLICY }, REPO), ofRepo({ ...SCORECARD_STATES_CASE, policy: EARLY }, OTHER), ofRepo({ ...SCORECARD_STATES_CASE, policy: [] }, UNRULED)];
  const all = Object.fromEntries(Object.keys(SCORECARD_STATES_CASE).map((k) => [k, Array.isArray(SCORECARD_STATES_CASE[k]) ? cases.flatMap((c) => c[k]) : SCORECARD_STATES_CASE[k]]));
  const db = scorecardJournal({ ...all, policy: cases.flatMap((c) => c.policy) });
  try {
    for (const [repo, want] of [[REPO, SCORECARD_STATES_WANT], [OTHER, EARLY_WANT], [UNRULED, scorecardStatesUnruled()]]) {
      const got = db.query(`SELECT ${SCORECARD_STATE_COLUMNS.join(', ')} FROM v_train_scorecard WHERE repo = '${repo}' ORDER BY train_issue`);
      assert.deepEqual(scorecardStatesDiff(got.map(scorecardStateRow), want), [], repo);
    }
  } finally {
    db.close();
  }
});

// protects: the marks and booleans coming back as BigQuery's 'true'/'false', and ROUND(2.405, 2) of a NUMERIC as 2.41
test("v_train_scorecard's booleans read as BigQuery's, and compute_cost_usd rounds as NUMERIC does", () => {
  const got = scorecardOf(SCORECARD_CASE, ['train_issue', 'released', 'released_once', 'coverage_lines_pct_worse', 'compute_cost_usd']);
  assert.deepEqual(
    got.map((r) => [r.train_issue, r.released, r.released_once, r.coverage_lines_pct_worse, r.compute_cost_usd]),
    [['9500', 'true', 'false', null, null], ['9501', 'true', 'false', null, null], ['9502', 'true', 'true', 'false', '2.41'], ['9503', 'true', 'true', 'true', '2.41'], ['9504', 'false', 'true', null, null]],
  );
});

const FACTORY_COLUMNS = {
  eslint: ['eslint_findings', 'sonarjs_findings', 'complexity_max', 'cognitive_max', 'cognitive_p90'],
  'rt-max-lines': ['files_over_800_lines'],
  jscpd: ['duplicated_lines', 'duplication_pct'],
  knip: ['unused_exports'],
  depcruise: ['cycle_imports'],
  osv: ['osv_critical', 'osv_high'],
  deps: ['dependabot_open', 'outdated_major'],
  'rt-tsc': ['tsc_errors', 'tsc_strict_errors'],
  crapper: ['crap_over_30'],
  semgrep: ['semgrep_findings', 'semgrep_error', 'semgrep_warning', 'semgrep_info'],
};
const NO_COLUMN = ['gitleaks', 'mutator'];

// protects: a static gate of the factory whose scorecard column comes back NULL on a train whose runs hold its rows (#887)
test("#887 every static gate the factory's RT_GATES names fills its scorecard columns on SCORECARD_CASE's full train", () => {
  const gates = parseEnvFile(fs.readFileSync(path.join(systemRoot(), PRODUCT_FILE), 'utf8'), PRODUCT_FILE).RT_GATES.split(' ');
  const tools = new Set([...GATE_NAMES.tools, ...GATE_NAMES.system]);
  assert.deepEqual(gates.filter((g) => tools.has(g)).sort(), [...Object.keys(FACTORY_COLUMNS), ...NO_COLUMN].sort());
  const columns = Object.values(FACTORY_COLUMNS).flat();
  const [row] = scorecardOf(SCORECARD_CASE, ['train_issue', ...columns]).filter((r) => String(r.train_issue) === '9502');
  assert.deepEqual(columns.filter((c) => row[c] == null), []);
});

// protects: [2589-bcb277] a class row counted as a tool, a rule or a metric by a view that knew three kinds
test('[2589-bcb277] a run writes one row per analysis class, and every scorecard and static view gives the same figures with and without them', () => {
  const classes = classMatrix({ tools: [{ tool: 'eslint', classes: [{ class: 'lint', metric: '*', unit: 'findings', direction: 'lower' }] }], rows: [{ tool: 'eslint', state: 'ok', total: 9 }], record: { types: { required: true }, secrets: { inapplicable: 'public' } } });
  const rowsOf = (runId) => staticRows({ verdict: 'PASSED', tools: [], classes }, { runId });
  const rows = rowsOf('r');
  assert.deepEqual(rows.map((r) => [r.kind, r.rule, r.tool]), ANALYSIS_CLASSES.map((c) => ['class', '(class)', c.id]));
  const by = Object.fromEntries(rows.map((r) => [r.tool, [r.status, r.mode, r.reason, r.count, r.value, r.failed]]));
  assert.deepEqual([by.lint, by.types, by.secrets], [['measured', null, 'eslint: 9 findings', null, null, false], ['unmapped', 'required', 'no tool declares it', null, null, false], ['inapplicable', null, 'public', null, null, false]]);
  assert.deepEqual(staticRows({ verdict: 'NOT MEASURED', counts: { tools: 0 }, tools: [], classes }, { runId: 'r' }).map((r) => r.kind).filter((k) => k !== 'class'), ['stage'], 'a run with no tool keeps its stage row');

  const views = ['v_train_scorecard', '_scorecard_static', '_scorecard_crap'];
  const read = (c) => {
    const db = scorecardJournal(c);
    try {
      return [...views.map((v) => db.query(`SELECT * FROM ${v}`)), db.query("SELECT * FROM static_findings_latest WHERE kind != 'class' ORDER BY run_id, tool, kind, rule")];
    } finally {
      db.close();
    }
  };
  for (const c of [SCORECARD_CASE, SCORECARD_RELEASED_CASE, SCORECARD_STATES_CASE]) {
    const runs = [...new Set(c.runs.map((r) => r.run_id))];
    const blank = Object.fromEntries(Object.keys(c.static?.[0] ?? {}).map((k) => [k, null]));
    const added = runs.flatMap((id) => rowsOf(id).map((r) => ({ ...blank, ...Object.fromEntries(Object.entries(r).filter(([k]) => k in blank)) })));
    assert.ok(added.length >= 12);
    assert.deepEqual(read({ ...c, static: [...(c.static ?? []), ...added] }), read(c));
  }
  const versions = fs.readFileSync(path.join(systemRoot(), 'quality/views/v_rt_versions.sql'), 'utf8');
  assert.match(versions, /SELECT repo, rt_version, recorded_at FROM `\{\{project\}\}\.\{\{dataset\}\}\.static_findings`/, "BigQuery's own view reads the rows' version and time alone, whatever their kind");
});

const T = (dayTime) =>`2026-10-${dayTime}:00Z`;
const car = (pr, train, opened, merged, o = {}) => ({ pr, recorded_at: T(opened), source: 'fixture', car_issue: pr + 100, train_issue: train, state: 'MERGED', branch: `feat/${pr + 100}-car`, opened_at: T(opened), merged_at: merged && T(merged), ...o });
const release = (pr, train, at) => car(pr, null, at, at, { car_issue: train, branch: `train/0.5.${train - 9720}`, version: `0.5.${train - 9720}.0` });
const event = (pr, stage, at) => ({ event_id: `${pr}:${stage}`, recorded_at: T(at), source: 'fixture', ts: T(at), stage, pr, detail: 'app' });
const TABLES = {
  cars: [car(9801, 9800, '20T08:00', '20T12:00'), release(9890, 9800, '20T13:00'), car(9811, 9810, '21T08:00', '21T12:00'), release(9891, 9810, '21T13:00'), car(9821, 9820, '22T08:00', null, { state: 'OPEN' })],
  car_events: [event(9890, 'live', '20T14:00'), event(9891, 'live', '21T14:00')],
};

// protects: the Quality history's scorecard and the reliability reading failing, or missing a train, on a journal with no BigQuery
test("on the tables alone, history.mjs's scorecard read and reliability.mjs's read give the fixture's trains", async () => {
  const db = fixtureJournal({ rows: TABLES });
  const queryImpl = async (sql) => db.query(sql);
  try {
    const rows = await readScorecard({ queryImpl });
    assert.deepEqual(
      rows.map((r) => [Number(r.train_issue), r.released, r.started_at]),
      [[9800, 'true', T('20T08:00')], [9810, 'true', T('21T08:00')], [9820, 'false', T('22T08:00')]].map(([n, released, at]) => [n, released, new Date(at).toISOString()]),
    );
    const { released } = await readJournal({ token: 'sqlite', queryImpl });
    assert.deepEqual(released.map((r) => [Number(r.train_issue), Number(r.released_at)]).sort(), [[9800, epoch(T('20T14:00'))], [9810, epoch(T('21T14:00'))]]);
  } finally {
    db.close();
  }
});
