// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import './fixtures/as-product.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { coverageRows, fileRows, planBackfill, runRow, startedAt, wrapperRow } from '../../quality/testRuns.mjs';
import { coverageByDir, coverageTotals, dirOf } from '../coverage.mjs';
import { renderReport, summarise } from '../report.mjs';
import { writeTestRun } from '../../quality/write-test-run.mjs';

// The report's links here are the journal's bucket, wherever this run keeps its own report: rt#2495
delete process.env.REPORTS_BUCKET;

const here = path.dirname(fileURLToPath(import.meta.url));
const VITEST = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/vitest-small.json'), 'utf8'));
const COVERAGE = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/coverage-summary-small.json'), 'utf8'));
const RUN = '2026-10-07T02-48-09Z_fix-536-valuables-tails_a95f3d39_496eaa';
const SUMMARY = {
  kind: 'app-tests',
  verdict: 'PASSED',
  label: null,
  branch: 'fix/536-valuables-tails',
  commit: 'a95f3d39',
  version: '0.1.203.0',
  buildId: '1f9a3b09-d711-429f-a0bb-bc00516d2f41',
  run: RUN,
  tests: { total: 4517, passed: 4517, failed: 0, skipped: 0 },
  files: { total: 327, failed: 0 },
  vitest: { status: 0, seconds: 141, wroteReport: true },
  lint: { status: 0, errors: 0, warnings: 3 },
  reviewer: { present: true, status: 0, pass: 124, fail: 0 },
  ci: { present: true, status: 0, pass: 5, fail: 0 },
  seconds: 143,
  failures: [],
  brokenFiles: [],
};

// protects: [2495-18854b] the ci lane passes wherever the run keeps its report
test('a summary becomes its run row', () => {
  const row = runRow(SUMMARY, { runId: RUN, source: 'build', recordedAt: '2026-10-07T02:52:00.000Z' });
  assert.deepEqual(
    { ...row },
    {
      run_id: RUN,
      recorded_at: '2026-10-07T02:52:00.000Z',
      source: 'build',
      started_at: '2026-10-07T02:48:09Z',
      build_id: SUMMARY.buildId,
      branch: 'fix/536-valuables-tails',
      commit: 'a95f3d39',
      dirty: false,
      pr: null,
      version: '0.1.203.0',
      label: null,
      verdict: 'PASSED',
      exit_code: null,
      from_summary: true,
      coverage_build: null,
      survey: null,
      scope: null,
      files_selected: null,
      tests_total: 4517,
      tests_passed: 4517,
      tests_failed: 0,
      tests_skipped: 0,
      files_total: 327,
      files_failed: 0,
      lint_errors: 0,
      lint_warnings: 3,
      reviewer_lane_present: true,
      reviewer_lane_pass: 124,
      reviewer_lane_fail: 0,
      runner_lane_present: true,
      runner_lane_pass: 5,
      runner_lane_fail: 0,
      vitest_seconds: 141,
      run_seconds: 143,
      wall_seconds: null,
      build_seconds: null,
      provision_seconds: null,
      cost_usd: null,
      coverage_lines_pct: null,
      coverage_statements_pct: null,
      coverage_branches_pct: null,
      coverage_functions_pct: null,
      coverage_changed_lines_pct: null,
      coverage_changed_branches_pct: null,
      coverage_changed_base: null,
      type_checked_pct: null,
      type_checked_files: null,
      type_checked_total: null,
      failed_gates: null,
      typing_failed: null,
      format_status: null,
      typecheck_errors: null,
      services_status: null,
      cpu_cores: null,
      cpu_busy_avg: null,
      tests_retried: null,
      report_url: `https://storage.cloud.google.com/example-project-test-reports/${RUN}/report.html`,
      log_url: `https://console.cloud.google.com/cloud-build/builds;region=europe-central2/${SUMMARY.buildId}?project=example-project`,
    }
  );
  assert.equal(startedAt('2026-10-05T14-01-13Z_feat-468-cloud-tests_08a0893-dirty'), '2026-10-05T14:01:13Z');
  assert.equal(runRow({ ...SUMMARY, commit: '08a0893-dirty' }, { runId: '2026-10-05T14-01-13Z_feat-468_08a0893-dirty' }).dirty, true);
  assert.equal(runRow(SUMMARY, { runId: '2026-10-07T02-48-09Z_fix-123-dirty_a95f3d39_496eaa' }).dirty, false);
});

test('a run with no Vitest report has no counts', () => {
  const crashed = runRow({ ...SUMMARY, verdict: 'FAILED', tests: { total: 0, passed: 0, failed: 0, skipped: 0 }, files: { total: 0, failed: 0 }, vitest: { status: 1, seconds: 3, wroteReport: false } }, { runId: RUN });
  assert.deepEqual([crashed.tests_total, crashed.tests_passed, crashed.tests_failed, crashed.tests_skipped, crashed.files_total, crashed.files_failed], [null, null, null, null, null, null]);
  assert.equal(crashed.verdict, 'FAILED');
  assert.equal(crashed.lint_warnings, 3);

  const broken = runRow({ ...SUMMARY, lint: { status: 2, errors: 0, warnings: 0 }, reviewer: { present: true, status: 1, pass: 0, fail: 0 } }, { runId: RUN });
  assert.deepEqual([broken.lint_errors, broken.lint_warnings, broken.reviewer_lane_pass, broken.reviewer_lane_fail], [null, null, null, null]);
  const failing = runRow({ ...SUMMARY, lint: { status: 1, errors: 2, warnings: 0 }, ci: { present: true, status: 1, pass: 4, fail: 1 } }, { runId: RUN });
  assert.deepEqual([failing.lint_errors, failing.runner_lane_pass, failing.runner_lane_fail], [2, 4, 1]);
  assert.equal(runRow({ ...SUMMARY, ci: { present: false, status: null, pass: 0, fail: 0 } }, { runId: RUN }).runner_lane_pass, 0);
});

test("the wrapper's row, with a summary and with the exit code alone", () => {
  const cache = { commit: 'a95f3d39', branch: 'fix/536-valuables-tails', ...SUMMARY, run: RUN, exit: 0, wallSeconds: 212, buildSeconds: 136, provisionSeconds: 51, costUsd: 0.18241, report: 'x' };
  const full = wrapperRow(cache, { pr: 542, recordedAt: '2026-10-07T02:53:00.000Z' });
  assert.equal(full.source, 'wrapper');
  assert.equal(full.from_summary, true);
  assert.equal(full.tests_passed, 4517);
  assert.equal(full.exit_code, 0);
  assert.equal(full.pr, 542);
  assert.equal(full.wall_seconds, 212);
  assert.equal(full.build_seconds, 136);
  assert.equal(full.provision_seconds, 51);
  assert.equal(full.cost_usd, '0.182');

  const bare = wrapperRow({ commit: 'abc1234', branch: 'feat/x', run: '2026-10-07T05-00-00Z_feat-x_abc1234_aaaaaa', exit: 1, wallSeconds: 90, buildSeconds: null, costUsd: null, report: null });
  assert.equal(bare.from_summary, false);
  assert.equal(bare.verdict, 'FAILED');
  assert.equal(bare.exit_code, 1);
  assert.equal(bare.tests_total, null);
  assert.equal(bare.report_url, null);
  assert.equal(bare.commit, 'abc1234');
  assert.equal(bare.started_at, '2026-10-07T05:00:00Z');
  assert.equal(wrapperRow({ run: '2026-10-07T05-00-00Z_feat-x_abc1234_aaaaaa', exit: 0 }).verdict, 'PASSED');
  assert.equal(wrapperRow({ run: '2026-10-07T05-00-00Z_feat-x_abc1234_aaaaaa', exit: 1, coverageBuild: true }).coverage_build, true);
  assert.equal(bare.coverage_build, null);
  assert.throws(() => runRow(null, {}), /run id/);
});

test('a Vitest report becomes one row per test file', () => {
  const rows = fileRows(VITEST, { runId: RUN, commit: 'a95f3d39' }, { recordedAt: '2026-10-07T02:52:00.000Z' });
  assert.equal(rows.length, 3);
  assert.deepEqual(
    rows.map((r) => [r.path, r.status, r.tests, r.tests_failed, r.tests_skipped]),
    [
      ['src/test/currency/allowedCurrencies.test.js', 'passed', 3, 0, 0],
      ['src/test/currency/format.test.js', 'passed', 3, 0, 0],
      ['src/test/currency/broken.test.jsx', 'failed', 2, 1, 1],
    ]
  );
  for (const row of rows) {
    assert.equal(row.run_id, RUN);
    assert.equal(row.commit, 'a95f3d39');
    assert.equal(row.started_at, '2026-10-07T02:48:09Z');
    assert.ok(row.seconds === null || row.seconds >= 0);
  }
  assert.deepEqual(fileRows(null, { runId: RUN }), []);
  const skipped = { testResults: [{ ...VITEST.testResults[0], status: 'skipped', assertionResults: [] }] };
  assert.equal(fileRows(skipped, { runId: RUN })[0].status, 'skipped');
});

test("a failed write is a warning, and the CLI's exit code stays 0", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q-'));
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(SUMMARY));
  fs.writeFileSync(path.join(dir, 'vitest.json'), JSON.stringify(VITEST));
  const sent = [];
  const ok = await writeTestRun({ report: dir, run: RUN }, {
    token: 't',
    fetchImpl: async (url, init) => {
      sent.push([url.split('/tables/')[1], JSON.parse(init.body).rows.length]);
      return { ok: true, text: async () => '{}' };
    },
  });
  assert.deepEqual(ok, { ok: true, runs: 1, files: 3, coverage: 0, static: 0, runId: RUN });
  assert.deepEqual(sent, [['test_runs/insertAll', 1], ['test_files/insertAll', 3]]);
  fs.mkdirSync(path.join(dir, 'coverage'));
  fs.writeFileSync(path.join(dir, 'coverage', 'coverage-summary.json'), JSON.stringify(COVERAGE));
  sent.length = 0;
  const covered = await writeTestRun({ report: dir, run: RUN }, { token: 't', fetchImpl: async (url, init) => (sent.push([url.split('/tables/')[1], JSON.parse(init.body).rows.length]), { ok: true, text: async () => '{}' }) });
  assert.equal(covered.coverage, 4);
  assert.deepEqual(sent.at(-1), ['coverage_dirs/insertAll', 4]);

  const down = await writeTestRun({ report: dir, run: RUN }, { token: 't', fetchImpl: async () => ({ ok: false, status: 503, text: async () => 'unavailable' }) });
  assert.equal(down.ok, false);
  assert.match(down.error, /503/);
  const refused = await writeTestRun({ report: dir, run: RUN }, {
    token: 't',
    fetchImpl: async () => ({ ok: true, text: async () => JSON.stringify({ insertErrors: [{ index: 0, errors: [{ reason: 'invalid' }] }] }) }),
  });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /refused/);

  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'q-'));
  const out = execFileSync(process.execPath, [path.join(here, '../../quality/write-test-run.mjs'), '--report', empty, '--run', RUN], { encoding: 'utf8' });
  assert.match(out, /== quality data: not written \(.*summary\.json.*\); the run's verdict is unaffected/);
});

test('the backfill skips a run already loaded', () => {
  const folders = [
    { runId: 'a', hasSummary: true },
    { runId: 'b', hasSummary: true },
    { runId: 'c', hasSummary: false },
  ];
  assert.deepEqual(planBackfill(folders, [], []), [
    { runId: 'a', run: true, files: true },
    { runId: 'b', run: true, files: true },
  ]);
  assert.deepEqual(planBackfill(folders, ['a'], ['a']), [{ runId: 'b', run: true, files: true }]);
  assert.deepEqual(planBackfill(folders, ['a', 'b'], ['a', 'b']), []);
  assert.deepEqual(planBackfill(folders, ['a', 'b'], ['a']), [{ runId: 'b', run: false, files: true }]);
});

test('coverage in the summary, the report and the run row, and a run without it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-'));
  fs.writeFileSync(path.join(dir, 'vitest.json'), JSON.stringify(VITEST));
  const env = { LINT_STATUS: '0', VITEST_STATUS: '0', REVIEWER_STATUS: 'absent', CI_STATUS: 'absent', RUN_DIR: RUN };
  const without = summarise(dir, env);
  assert.equal(without.coverage, null);
  assert.match(renderReport(without), /<h2>Coverage<\/h2><p class="sub">Not taken on this run\.<\/p>/);

  fs.mkdirSync(path.join(dir, 'coverage'));
  fs.writeFileSync(path.join(dir, 'coverage', 'coverage-summary.json'), JSON.stringify(COVERAGE));
  const withIt = summarise(dir, env);
  assert.deepEqual(withIt.coverage.lines, { pct: 6.28, covered: 34, total: 541 });
  const html = renderReport(withIt);
  assert.match(html, /6\.3%/);
  assert.match(html, /coverage\/index\.html/);
  assert.match(html, /<code>pages\/dashboard<\/code>/);
  assert.equal(withIt.coverageBuild, false);
  const built = summarise(dir, { ...env, VITEST_COVERAGE: '1', RUN_LABEL: 'mylabel' });
  assert.equal(built.coverageBuild, true);
  assert.equal(runRow({ ...SUMMARY, ...built, run: RUN }, { runId: RUN }).coverage_build, true);
  const row = runRow({ ...SUMMARY, coverage: withIt.coverage }, { runId: RUN });
  assert.deepEqual([row.coverage_lines_pct, row.coverage_statements_pct, row.coverage_branches_pct, row.coverage_functions_pct], [6.28, 5.87, 3.43, 4.64]);
  assert.equal(coverageTotals(null), null);
});

test('coverage by directory, from a recorded json-summary', () => {
  assert.equal(dirOf('/app/apps/web/src/pages/dashboard/streams.js'), 'pages/dashboard');
  assert.equal(dirOf('/app/apps/web/src/utils/currency/allowedCurrencies.js'), 'utils');
  assert.equal(dirOf('/app/apps/web/src/config.js'), '(root)');
  assert.equal(dirOf('/app/apps/web/src/pages/Foo.js'), 'pages');
  const dirs = coverageByDir(COVERAGE);
  assert.deepEqual(dirs.map((d) => [d.dir, d.files]), [['(root)', 1], ['components', 1], ['pages/dashboard', 2], ['utils', 2]]);
  const utils = dirs.find((d) => d.dir === 'utils');
  const files = Object.entries(COVERAGE).filter(([k]) => /\/src\/utils\//.test(k)).map(([, v]) => v);
  assert.equal(utils.lines.total, files.reduce((n, f) => n + f.lines.total, 0));
  assert.equal(utils.lines.covered, files.reduce((n, f) => n + f.lines.covered, 0));
  const rows = coverageRows(COVERAGE, { runId: RUN, commit: 'a95f3d39' }, { recordedAt: '2026-10-07T07:00:00.000Z' });
  assert.equal(rows.length, 4);
  const r = rows.find((x) => x.dir === 'pages/dashboard');
  assert.equal(r.started_at, '2026-10-07T02:48:09Z');
  assert.equal(r.files, 2);
  assert.ok(r.lines_total > 0 && r.lines_covered <= r.lines_total);
  assert.equal(r.lines_pct, Math.round((r.lines_covered / r.lines_total) * 10000) / 100);
  assert.deepEqual(coverageRows(null, { runId: RUN }), []);
});
