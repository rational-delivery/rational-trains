import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { config } from '../../lib/config.mjs';
import { bqIso } from '../../lib/time.mjs';
import { FLAKY_CASE, LATEST_CASE, LATEST_RUN_COLUMNS, latestRow, latestWant } from '../../quality/check-views.mjs';
import { LATEST_REPO_CASE, latestRepoWant } from '../../quality/check-views/repo.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { SCOPE_BASE, SCOPE_COUNTS, SCOPE_WITH_AFFECTED } from '../../quality/check-views/scope.mjs';
import { readCar } from '../../quality/car-summary.mjs';
import { recordDoneOnce } from '../../quality/prod-verify.mjs';
import { carRideEvents, updateTrainStatus } from '../../quality/train-status.mjs';
import { momentsSql } from '../../train/watch/train-railgun.mjs';
import { carLastRun } from '../../train/queue-skip.mjs';

const at = (hm) => `2026-10-20T${hm}:00Z`;
const stamp = (c) => `format_timestamp('%Y-%m-%dT%H:%M:%SZ', ${c}) AS ${c}`;
const sourced = (rows) => Object.fromEntries(Object.entries(rows).map(([table, list]) => [table, list.map((r) => ({ source: 'fixture', ...r }))]));
const journal = (rows) => fixtureJournal({ rows: sourced(rows) });
const reader = (db, seen = []) => async (sql, o = {}) => {
  const rows = db.query(sql, o.params ?? null);
  seen.push([sql, rows]);
  return rows;
};

// protects: a twin answering check-views.mjs's own BigQuery case otherwise on SQLite
test("check-views.mjs's LATEST_CASE, LATEST_REPO_CASE, FLAKY_CASE and SCOPE_COUNTS give their want on the twins", () => {
  const runs = journal({ review_runs: LATEST_CASE.runs });
  const got = runs.query(`SELECT pr, head, reviewer, ${stamp('recorded_at')}, ${stamp('train_run_at')}, kept, verified_real, harness FROM review_runs_latest ORDER BY pr, head, recorded_at DESC`);
  assert.deepEqual(got.map((r) => latestRow(r, LATEST_RUN_COLUMNS)), latestWant()[0]);

  const cars = journal({ cars: LATEST_REPO_CASE.rows });
  assert.deepEqual(cars.query('SELECT repo, title FROM cars_latest ORDER BY repo, pr').map((r) => [r.repo, r.title]), latestRepoWant(config().repo));

  const flaky = journal({
    test_runs: FLAKY_CASE.runs.map((r) => ({ run_id: r.id, recorded_at: at('10:00'), verdict: 'PASSED', from_summary: true, dirty: r.dirty, coverage_build: r.coverage_build })),
    test_files: FLAKY_CASE.files.map(([path, commit, run_id, status]) => ({ path, commit, run_id, status, started_at: at('10:00'), recorded_at: at('10:00') })),
  });
  const files = flaky.query('SELECT path, COUNT(*) AS flaky_commits, SUM(failed_runs) AS failed_runs, SUM(passed_runs) AS passed_runs FROM test_files_flaky GROUP BY repo, path ORDER BY path');
  assert.deepEqual(files.map((r) => ({ path: r.path, flaky_commits: Number(r.flaky_commits), failed_runs: Number(r.failed_runs), passed_runs: Number(r.passed_runs) })), FLAKY_CASE.want);

  const [base, affected] = [SCOPE_BASE, SCOPE_WITH_AFFECTED].map(journal);
  for (const view of ['test_runs_latest', 'test_files_latest', 'test_runs_cars']) {
    const [before, after] = [base, affected].map((db) => Number(db.query(`SELECT ${SCOPE_COUNTS[view][0]} AS n FROM ${view}`)[0].n));
    assert.equal(after - before, SCOPE_COUNTS[view][1], view);
  }
  const health = (db) => db.query('SELECT path, "commit", failed_runs, passed_runs FROM test_files_flaky ORDER BY path');
  assert.ok(health(base).length > 0);
  assert.deepEqual(health(affected), health(base), 'an affected run is no flake');
  for (const db of [runs, cars, flaky, base, affected]) db.close();
});

// protects: the fold rules of cars_latest, car_events_latest and test_runs_latest drifting from their BigQuery files' comments
test('cars_latest keeps the open PR\'s effort; car_events_latest fills a PR from its branch; test_runs_latest keeps the build\'s figures', () => {
  const db = journal({
    cars: [
      { pr: 9801, recorded_at: at('10:00'), branch: 'feat/9811-a', opened_at: at('09:00'), developer_effort: 'high', developer_model: 'opus' },
      { pr: 9801, recorded_at: at('11:00'), branch: 'feat/9811-a', opened_at: at('09:00'), developer_effort: 'xhigh', developer_model: 'opus', developer_effort_turns: '12' },
      { pr: 9801, recorded_at: at('12:00'), branch: 'feat/9811-a', opened_at: at('09:00'), developer_model: 'opus-2', developer_effort_turns: '3' },
      { pr: 9801, recorded_at: at('13:00'), branch: 'feat/9811-a', opened_at: at('09:00'), merged_at: at('13:00'), state: 'MERGED', developer_effort: 'low', developer_model: 'sonnet', developer_effort_turns: '99' },
      { pr: 9802, recorded_at: at('10:00'), branch: 'feat/9811-a', opened_at: at('10:00'), developer_effort: 'high' },
      { pr: 9802, recorded_at: at('11:00'), branch: 'feat/9811-a', opened_at: at('10:00') },
      { pr: 9802, recorded_at: at('12:00'), branch: 'feat/9811-a', opened_at: at('10:00'), merged_at: at('12:00'), developer_effort: 'low' },
    ],
    car_events: [
      { event_id: 'e1', recorded_at: at('10:00'), ts: at('10:00'), stage: 'tests_start', branch: 'feat/9811-a', rt_version: '0.7.9', detail: 'first' },
      { event_id: 'e1', recorded_at: at('11:00'), ts: at('10:00'), stage: 'tests_start', branch: 'feat/9811-a', rt_version: '0.7.10', detail: 'rewritten' },
      { event_id: 'e2', recorded_at: at('10:00'), ts: at('10:00'), stage: 'opened', pr: 9801, branch: 'feat/9811-a' },
    ],
    test_runs: [
      { run_id: 'w1', recorded_at: at('10:00'), verdict: 'FAILED', from_summary: true, tests_total: 500, coverage_lines_pct: 81.5, dirty: false, failed_gates: ['lint', 'types'] },
      { run_id: 'w1', recorded_at: at('11:00'), source: 'wrapper', verdict: 'ERROR', from_summary: false, exit_code: 1 },
      { run_id: 'w2', recorded_at: at('10:00'), verdict: 'ERROR', from_summary: false, exit_code: 2 },
    ],
  });
  const cars = db.query('SELECT pr, state, developer_effort, developer_model, developer_effort_turns FROM cars_latest ORDER BY pr');
  assert.deepEqual(cars, [
    { pr: '9801', state: 'MERGED', developer_effort: null, developer_model: 'opus-2', developer_effort_turns: '3' },
    { pr: '9802', state: null, developer_effort: 'high', developer_model: null, developer_effort_turns: null },
  ]);
  assert.deepEqual(db.query('SELECT event_id, pr, detail, rt_version FROM car_events_latest ORDER BY event_id'), [
    { event_id: 'e1', pr: '9802', detail: 'rewritten', rt_version: '0.7.9' },
    { event_id: 'e2', pr: '9801', detail: null, rt_version: null },
  ]);
  const runs = db.query(`SELECT run_id, source, ${stamp('recorded_at')}, verdict, exit_code, tests_total, coverage_build, dirty, from_summary, failed_gates FROM test_runs_latest ORDER BY run_id`);
  assert.deepEqual(runs, [
    { run_id: 'w1', source: 'wrapper', recorded_at: at('11:00'), verdict: 'FAILED', exit_code: '1', tests_total: '500', coverage_build: 'true', dirty: 'false', from_summary: 'true', failed_gates: [{ v: 'lint' }, { v: 'types' }] },
    { run_id: 'w2', source: 'fixture', recorded_at: at('10:00'), verdict: 'ERROR', exit_code: '2', tests_total: null, coverage_build: null, dirty: null, from_summary: 'false', failed_gates: [] },
  ]);
  db.close();
});

// protects: [1810-dd2865] L4: car_events_latest serving a sync's rewrite's provenance beside the ride's first version
test("[1810-dd2865] car_events_latest serves rt_version and the three provenance columns of an event's first row", () => {
  const first = { rt_version: '0.7.9', plugin_version: '0.7.9', node_version: '22.1.0', settings_digest: 'aaaa000011112222' };
  const db = journal({
    car_events: [
      { event_id: 'e1', recorded_at: at('10:00'), ts: at('10:00'), stage: 'tests_start', pr: 9801, ...first, detail: 'first' },
      { event_id: 'e1', recorded_at: at('11:00'), ts: at('10:00'), stage: 'tests_start', pr: 9801, rt_version: '0.7.10', plugin_version: '0.7.10', node_version: '24.1.0', settings_digest: 'bbbb000011112222', detail: 'rewritten' },
    ],
  });
  assert.deepEqual(db.query('SELECT detail, rt_version, plugin_version, node_version, settings_digest FROM car_events_latest'), [{ detail: 'rewritten', ...first }]);
  db.close();
});

const PR = 9901;
const BRANCH = 'feat/9911-car';
const RIDE = {
  cars: [{ pr: PR, recorded_at: at('08:00'), car_issue: 9911, train_issue: 9900, state: 'OPEN', branch: BRANCH, opened_at: at('08:00') }],
  car_events: [
    { event_id: `${PR}:opened`, recorded_at: at('08:00'), ts: at('08:00'), stage: 'opened', pr: PR },
    { event_id: '9911:status_in_progress', recorded_at: at('08:00'), ts: at('07:50'), stage: 'status_in_progress', detail: '#9911' },
    { event_id: '9911:status_ready', recorded_at: at('12:00'), ts: at('12:00'), stage: 'status_ready', detail: '#9911' },
    { event_id: 'other:opened', recorded_at: at('08:00'), ts: at('08:00'), stage: 'opened', pr: 9902, repo: 'fx-owner/second-deployment' },
  ],
  review_runs: [
    { pr: PR, head: 'h1', reviewer: 'sonnet', recorded_at: at('10:00'), round: 1, kept: 2, verified_real: 1, verified_false: 1, cost_usd: 0.5, late: false },
    { pr: PR, head: 'h1', reviewer: 'sonnet', recorded_at: at('10:30'), round: 1, kept: 3, verified_real: 2, verified_false: 1, cost_usd: 0.5, late: false },
  ],
  findings: [{ pr: PR, head: 'h1', finding_id: 'S1', recorded_at: at('10:30'), round: 1, reviewer: 'sonnet', severity: 'P2', verdict: 'real' }],
  test_runs: [
    { run_id: '20261020-0900', recorded_at: at('09:00'), started_at: at('09:00'), branch: BRANCH, commit: 'abc1234', verdict: 'PASSED', from_summary: true, exit_code: 0, wall_seconds: 300, dirty: false },
    { run_id: '20261020-1000', recorded_at: at('10:00'), started_at: at('10:00'), branch: BRANCH, commit: 'abc1234', verdict: 'PASSED', from_summary: true, exit_code: 0, wall_seconds: 300, coverage_build: true },
    { run_id: '20261020-1100', recorded_at: at('11:00'), started_at: at('11:00'), branch: BRANCH, commit: 'abc1235', verdict: 'PASSED', from_summary: true, exit_code: 0, wall_seconds: 300, dirty: true },
  ],
  car_costs: [{ pr: PR, recorded_at: at('12:00'), car_issue: 9911, api_price_usd: 4.5 }],
};

// protects: a reader of the car's ride reading other rows, or none, on a SQLite journal
test('the status comment, car summary, prod-verify, train-railgun and queue-skip read the fixture\'s rows on SQLite', async () => {
  const db = journal(RIDE);
  const seen = [];
  const queryImpl = reader(db, seen);

  const ride = await carRideEvents(PR, { branch: BRANCH, token: 't', queryImpl, strict: true });
  assert.deepEqual(ride.map((e) => [e.event_id, e.ts]), [[`${PR}:opened`, '2026-10-20T08:00:00.000Z'], ['20261020-0900:tests_start', '2026-10-20T09:00:00.000Z'], ['20261020-0900:tests_end', '2026-10-20T09:05:00.000Z']]);

  const gh = (args) => (args[0] === 'repo' ? { owner: { login: 'example-owner' }, name: 'example-repo', url: 'https://github.com/example-owner/example-repo' } : { data: { repository: { issue: { subIssues: { nodes: [{ number: 9911, title: 'A car', state: 'OPEN' }] } } } } });
  const status = await updateTrainStatus(9900, { gh, ghRaw: () => '', token: 't', queryImpl, now: at('12:30'), beat: null });
  assert.equal(status.ok, true, status.error);
  const rowsOf = (view) => seen.find(([sql]) => sql.includes(`.${view}\``))?.[1];
  assert.deepEqual(rowsOf('cars_latest').map((r) => [r.pr, r.car_issue, r.branch]), [[String(PR), '9911', BRANCH]]);
  assert.deepEqual(rowsOf('review_runs_latest').map((r) => [r.reviewer, r.rounds, r.kept, r.real]), [['sonnet', '1', '3', '2']]);

  const car = await readCar(PR, { token: 't', queryImpl });
  assert.deepEqual([car.car.car_issue, car.car.train_issue, car.car.opened_at], [9911, 9900, '2026-10-20T08:00:00.000Z']);
  assert.deepEqual(car.reviews.map((r) => [r.round, r.kept, r.late]), [['1', '3', 'false']]);
  assert.deepEqual(car.findings.map((f) => [f.finding_id, f.verdict]), [['S1', 'real']]);
  assert.deepEqual(car.tests.map((t) => [t.run_id, t.started_at]), [['20261020-0900', '2026-10-20T09:00:00.000Z']]);
  assert.deepEqual(car.events.filter((e) => e.stage.startsWith('status_')).map((e) => e.stage).sort(), ['status_in_progress', 'status_ready']);
  assert.equal(car.costs.api_price_usd, 4.5);
  assert.deepEqual([car.railgun.first_pr, bqIso(car.railgun.go_at), car.railgun.code_add], [String(PR), '2026-10-20T07:50:00.000Z', null]);

  const written = [];
  const recordImpl = async (rows) => (written.push(rows), { ok: true });
  assert.deepEqual(await recordDoneOnce({ event_id: '9911:status_ready', detail: '#9911' }, { queryImpl, recordImpl, token: () => 't' }), { written: false, warning: null });
  assert.deepEqual(await recordDoneOnce({ event_id: 'other:opened', detail: '#9902' }, { queryImpl, recordImpl, token: () => 't' }), { written: true, warning: null });
  assert.equal(written.length, 1, "another repository's event is not this one's");

  const moments = db.query(momentsSql([9911]));
  assert.deepEqual(moments.map((m) => [m.stage, bqIso(m.ts)]).sort(), [['status_in_progress', '2026-10-20T07:50:00.000Z'], ['status_ready', '2026-10-20T12:00:00.000Z']]);

  const last = await carLastRun(BRANCH, { cacheFile: null, queryImpl, token: () => 't' });
  assert.deepEqual(last, { source: 'journal', run: '20261020-1100', commit: 'abc1235', verdict: 'PASSED', exit: 0, dirty: true, coverage: false, report: null, narrowed: false, incomplete: 'its own record is not on this machine' });
  db.close();
});
