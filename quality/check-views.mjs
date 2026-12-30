#!/usr/bin/env node
// node rational-trains/quality/check-views.mjs [--dry-run-only [--for FILE ...]] [--stale-days N]: every view's and registered query's dry run, its fixtures and its live rows.
// --for: the views and queries those system-relative files define. Exit 2 when BigQuery could not be asked.
// node rational-trains/quality/check-views.mjs --unchanged [VIEW ...] [--against DIR]: run before `setup.sh --views`.
// A view whose table or column the activation's machine step has not made yet is WAIT, never FAIL. Exit 1 on any FAIL.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { dryRun, gcloudToken, query, writeStore } from './journal.mjs';
import { config, zoneName } from '../lib/config.mjs';
import { gateSql, repoColumnSql } from './journal-check.mjs';
import { addedOf, asFiles, compareView, haveOf, pendingColumnsSql, pendingIn } from './check-views/unchanged.mjs';
import { askFirst, dryRunAll, pendingTable, repoPending, selectFor } from './check-views/queries.mjs';
import { checkLatestCap, checkLatestRepair, crossReviewCases, doubled, latestRepoSql, latestRepoWant, ofRepo, SECOND_REPO, secondOf } from './check-views/repo.mjs';
import { checkRailgun } from './railgun-check.mjs';
import { checkPrSize } from './pr-size-check.mjs';
import { GATE_COLUMNS } from './testRuns.mjs';
import { isMain } from '../lib/main.mjs';
import { body, FIRST_REPO, Q, rowsOf, stamp, structs, viewName, wall } from './check-views/fixture.mjs';
import { TRAIN_COLUMNS, TRAIN_RECORDED_COLUMNS, trainRecordedRow, trainRow, TRAINS_CASE, TRAINS_RECORDED_CASE, trainsLatestInvariantsSql, trainsRecordedWant, trainsSql, trainStateOf, trainStatesSql, trainStatesWant, trainsUnchangedSql, trainsWant } from './check-views/trains.mjs';
import { COMPUTE_WANT, computeCostsSql, computeRow, costRow, COSTS_CASE, costsSql } from './check-views/costs.mjs';
import { DORA_COLUMNS, DORA_WANT, doraRow, doraSql } from './check-views/dora.mjs';
import { AVAILABILITY_COLUMNS, AVAILABILITY_WANT, availabilityRow, availabilitySql } from './check-views/availability.mjs';
import { SYSTEM_VERSIONS_WANT, rtVersionsRow, rtVersionsSql } from './check-views/rt-versions.mjs';
import { checkTestScope } from './check-views/scope.mjs';
import { checkTestIdentity } from './check-views/identity.mjs';
import { checkCarIdentity } from './check-views/car-identity.mjs';
import { checkCarStages } from './check-views/car-stages.mjs';
import { checkSizeEffect } from './check-views/size-effect.mjs';
import { checkManualKinds } from './check-views/manual-kinds.mjs';
import { ACTIVATION, checkRows, historyNote, installStart, trainsLiveVerdict, verdictMark } from './check-views/provenance.mjs';
import { checkCoupling } from './check-views/coupling.mjs';
import { checkFreshness } from './check-views/freshness.mjs';
import { SCORECARD_CASE, SCORECARD_COLUMNS, SCORECARD_RELEASED_CASE, SCORECARD_STATE_COLUMNS, SCORECARD_STATES_CASE, scorecardDiff, scorecardInvariantsSql, scorecardReleasedWant, scorecardRow, scorecardSql, scorecardStateRow, scorecardStatesDiff, scorecardStatesUnruled, scorecardWant } from './check-views/scorecard.mjs';
export { body, viewName } from './check-views/fixture.mjs';
export { pendingTable, repoPending } from './check-views/queries.mjs';
export { FIXTURE_TYPES, PLANNING_SOURCES, TRAIN_COLUMNS, TRAIN_RECORDED_COLUMNS, TRAIN_STATE_CASE, trainRow, TRAINS_CASE, TRAINS_RECORDED_CASE, trainsLatestInvariantsSql, trainsRecordedWant, trainsSql, trainStateOf, trainStatesSql, trainStatesWant, trainsUnchangedSql, trainsWant } from './check-views/trains.mjs';
export { COSTS_CASE, costsSql } from './check-views/costs.mjs';
export { SCORECARD_CASE, SCORECARD_COLUMNS, SCORECARD_FIGURES, SCORECARD_STATE_COLUMNS, SCORECARD_STATES_CASE, SCORECARD_STATES_WANT, SCORECARD_TYPES, scorecardDiff, scorecardInvariantsSql, scorecardReleasedWant, scorecardRow, scorecardSql, scorecardStateRow, scorecardStatesDiff, scorecardWant } from './check-views/scorecard.mjs';

const here = path.dirname(new URL(import.meta.url).pathname);
const VIEWS = path.join(here, 'views');

/** The flaky rule's fixture: each case and what it must give. */
export const FLAKY_CASE = {
  runs: [
    { id: 'r1', dirty: false, coverage_build: false },
    { id: 'r2', dirty: false, coverage_build: false },
    { id: 'r3', dirty: false, coverage_build: false },
    { id: 'r4', dirty: false, coverage_build: false },
    { id: 'r5', dirty: true, coverage_build: false },
    { id: 'r6', dirty: true, coverage_build: false },
    { id: 'r7', dirty: false, coverage_build: true },
    { id: 'r8', dirty: false, coverage_build: false },
  ],
  files: [
    // a: flaky on c1 and on c2: two commits.
    ['a.test.js', 'c1', 'r1', 'failed'],
    ['a.test.js', 'c1', 'r2', 'passed'],
    ['a.test.js', 'c2', 'r3', 'failed'],
    ['a.test.js', 'c2', 'r4', 'passed'],
    // b: failed on c1, passed on c2: a fix, not a flake.
    ['b.test.js', 'c1', 'r1', 'failed'],
    ['b.test.js', 'c2', 'r3', 'passed'],
    // c: both on c3, but in runs of uncommitted changes.
    ['c.test.js', 'c3', 'r5', 'failed'],
    ['c.test.js', 'c3', 'r6', 'passed'],
    // d: the fail is a coverage build's timeout.
    ['d.test.js', 'c4', 'r7', 'failed'],
    ['d.test.js', 'c4', 'r8', 'passed'],
    // e: two fails and a pass on c1 still count once.
    ['e.test.js', 'c1', 'r1', 'failed'],
    ['e.test.js', 'c1', 'r2', 'failed'],
    ['e.test.js', 'c1', 'r3', 'passed'],
  ],
  want: [
    { path: 'a.test.js', flaky_commits: 2, failed_runs: 2, passed_runs: 2 },
    { path: 'e.test.js', flaky_commits: 1, failed_runs: 2, passed_runs: 1 },
  ],
};

export function flakySql(flakyView, filesView, c = FLAKY_CASE) {
  const files = c.files.map(([p, commit, runId, status]) => `STRUCT('${p}' AS path, '' AS suite, '' AS component, '' AS target, '${commit}' AS \`commit\`, '${runId}' AS run_id, '${status}' AS status, TIMESTAMP '2026-10-05 10:00:00' AS started_at, '${FIRST_REPO}' AS repo)`).join(',\n    ');
  const runs = c.runs.map((r) => `STRUCT('${r.id}' AS run_id, ${r.dirty} AS dirty, ${r.coverage_build} AS coverage_build, CAST(NULL AS STRING) AS scope, '${FIRST_REPO}' AS repo)`).join(',\n    ');
  const swap = (sql) =>
    body(sql)
      .replaceAll(`\`${Q}.test_files_latest\``, 'fx_files')
      .replaceAll(`\`${Q}.test_runs_latest\``, 'fx_runs')
      .replaceAll(`\`${Q}.test_files_flaky\``, 'fx_flaky');
  return [
    'WITH fx_files AS (SELECT * FROM UNNEST([',
    `    ${files}`,
    '  ])),',
    'fx_runs AS (SELECT * FROM UNNEST([',
    `    ${runs}`,
    '  ])),',
    `fx_flaky AS (${swap(flakyView)})`,
    `SELECT path, flaky_commits, failed_runs, passed_runs FROM (${swap(filesView)}) ORDER BY path`,
  ].join('\n');
}

// REVIEWERS_WANT is the definition, as docs/designs/quality-metrics.md words it. The times are the deployment's wall
// clock, so a landing at 00:30 on the 21st is the 21st's wherever UTC's day is.
const W = wall('2026-10-24T14:00');
const U = (dayTime) => wall(`2026-10-${dayTime}`);
const reviewRun = (pr, head, reviewer, o = {}) => ({
  pr, head, reviewer, recorded_at: W, source: 'car-report', round: 1, model: { sonnet: 'claude-sonnet-5-5', gemini: 'gemini-3.1-pro-preview', deepseek: 'deepseek-v4-pro', codex: 'gpt-6-sol' }[reviewer], effort: reviewer === 'gemini' ? null : 'high',
  kept: 0, verified_real: 0, verified_false: 0, design: 0, pending: 0, real_critical: 0, dropped: 0, same_place: 0, changed_read: 1, changed_files: 1, seconds: 60, cost_usd: null,
  billing: { sonnet: 'subscription', gemini: 'credits' }[reviewer] ?? 'platform key', late: false, train_issue: null, train_run_at: null, ...o,
});
// No verdicts: review_runs_latest serves its run as its recorded_at.
const closeOut = (recordedAt, model, kept, cost) => reviewRun(9403, 'c1', 'codex', { recorded_at: recordedAt, source: 'codex-train', round: null, model, kept, verified_real: null, verified_false: null, design: null, pending: kept, real_critical: null, same_place: null, cost_usd: cost, train_run_at: recordedAt });
const trainLevel = (pr, head, reviewer, runAt, o = {}) => reviewRun(pr, head, reviewer, { source: { codex: 'codex-train', deepseek_agentic: 'deepseek-train' }[reviewer] ?? `${reviewer}-train`, round: null, model: reviewer === 'codex' ? 'gpt-6.1-sol' : 'deepseek-v4-pro', train_issue: 9003, train_run_at: runAt, ...o });
const planning = (source, head, runAt, o = {}) => reviewRun(null, head, 'codex', { source, round: null, model: 'gpt-6.1-sol', kept: null, verified_real: null, verified_false: null, design: null, pending: null, real_critical: null, dropped: null, same_place: null, changed_read: null, changed_files: null, recorded_at: runAt, train_run_at: runAt, ...o });
const finding = (pr, head, id, reviewer, severity, verdict, overlap = [], o = {}) => ({ pr, head, finding_id: id, recorded_at: W, reviewer, kind: 'kept', severity, verdict, overlap_ids: overlap, ...o });
const landing = (pr, reviewer, head, dayTime) => ({ pr, reviewer, head, stage: 'review_landed', ts: U(dayTime) });
export const REVIEWERS_CASE = {
  runs: [
    reviewRun(9401, 'a1', 'sonnet', { kept: 4, verified_real: 3, verified_false: 1, real_critical: 1, same_place: 2, cost_usd: '1.00' }),
    reviewRun(9401, 'a1', 'gemini', { model: ' Gemini-3.1-Pro-Preview ', kept: 3, verified_real: 2, verified_false: 1, real_critical: 1, same_place: 2, cost_usd: '2.00' }),
    reviewRun(9401, 'a1', 'deepseek', { kept: 2, verified_real: 2, same_place: 2, late: true }),
    reviewRun(9401, 'a2', 'sonnet', { round: 2, effort: 'xhigh', kept: 1, verified_real: 1, cost_usd: '0.50' }),
    reviewRun(9402, 'b1', 'sonnet', { source: 'backfill', recorded_at: U('25T01:00'), model: null, effort: null, kept: 2, verified_real: 2, cost_usd: '0.40' }),
    reviewRun(9402, 'b1', 'deepseek', { kept: 1, verified_real: 1, cost_usd: '0.20' }),
    reviewRun(9403, 'c0', 'codex', { kept: 1, verified_real: 1, cost_usd: '0.30' }),
    closeOut(U('19T22:00'), 'gpt-6-sol', 2, '1.20'),
    closeOut(U('23T01:30'), 'gpt-6.1-sol', 1, '0.90'),
    reviewRun(9404, 'd1', 'gemini', { kept: 2, verified_real: 2, cost_usd: '4.00' }),
    reviewRun(9404, 'd1', 'sonnet', { cost_usd: '0.80' }),
    reviewRun(9405, 'e1', 'gemini', { kept: 1, verified_real: 1, same_place: 1, cost_usd: '3.00' }),
    reviewRun(9405, 'e1', 'sonnet', { model: null, kept: 1, pending: 1, same_place: 1, cost_usd: '0.10' }),
    trainLevel(9406, 'm6', 'codex', U('24T10:00'), { kept: 2, verified_real: 1, verified_false: 1, real_critical: 1, same_place: 1, cost_usd: '1.00' }),
    trainLevel(9407, 'm7', 'codex', U('24T10:00'), { kept: 1, verified_real: 1, cost_usd: '0.50' }),
    trainLevel(9406, 'm6', 'deepseek_agentic', U('24T11:00'), { kept: 2, verified_real: 2, real_critical: 1, same_place: 1, cost_usd: '0.30' }),
    trainLevel(9408, 'm8', 'codex', U('25T11:00'), { recorded_at: U('25T13:00'), train_issue: 9004, kept: 1, verified_real: 1, cost_usd: '1.00' }),
    trainLevel(9409, 'm9', 'codex', U('25T11:00'), { recorded_at: U('25T13:00'), train_issue: 9004, kept: 2, verified_real: null, verified_false: null, design: null, pending: null, real_critical: null, cost_usd: '0.50' }),
    trainLevel(9408, 'm8', 'codex', U('25T12:00'), { recorded_at: U('25T13:00'), train_issue: 9004, kept: 1, verified_false: 1, cost_usd: '0.40' }),
    reviewRun(9410, 'k1', 'deepseek', { kept: 1, verified_real: 1, same_place: 1, cost_usd: '0.15' }),
    reviewRun(9410, 'k1', 'deepseek_agentic', { model: 'deepseek-v4-pro', kept: 2, verified_real: 2, real_critical: 1, same_place: 1, cost_usd: '0.12' }),
    reviewRun(9411, 't1', 'gemini', { kept: 1, verified_real: 1, same_place: 1, cost_usd: '2.00' }),
    reviewRun(9411, 't1', 'gemini_toolless', { model: 'gemini-3.1-pro-preview', effort: null, billing: 'credits', kept: 2, verified_real: 1, verified_false: 1, same_place: 1, cost_usd: '0.40' }),
    trainLevel(null, 'w1', 'deepseek_agentic', U('28T11:00'), { train_issue: 9007, kept: 2, verified_real: 1, verified_false: 1, real_critical: 1, same_place: 1, cost_usd: '0.60' }),
    trainLevel(null, 'w1', 'codex', U('28T12:00'), { train_issue: 9007, kept: 1, verified_real: 1, real_critical: 1, same_place: 1, cost_usd: '0.40' }),
    // Failed with no usage returned: its cost is not an unknown.
    reviewRun(9412, 'f1', 'deepseek', { gate: 'FAIL (the stream broke: terminated, empty answer)' }),
    // A quote-gate FAIL had an answer: its missing cost stays an unknown, never "failed, no usage returned".
    reviewRun(9412, 'f1', 'sonnet', { gate: 'FAIL (reviewed without reading any file)' }),
    // A killed Codex run writes zeroed usage: failed with no usage too, not an unknown.
    reviewRun(9412, 'f1', 'codex', { gate: 'FAIL (killed by SIGTERM, empty answer)', tokens_input: 0, tokens_output: 0 }),
    reviewRun(9413, 'l1', 'gemini', { kept: 3, verified_real: 3, real_critical: 1, cost_usd: '1.00', late: true }),
    reviewRun(9413, 'l1', 'deepseek', { kept: 4, verified_real: 4, real_critical: 1, cost_usd: '0.40', late: true }),
    trainLevel(9414, 'n1', 'codex', U('31T09:00'), { train_issue: 9010, kept: 1, verified_real: 1, cost_usd: '0.50' }),
    trainLevel(9414, 'n1', 'codex', U('31T10:00'), { train_issue: 9010, kept: 1, verified_real: 1, same_place: 1, cost_usd: '0.50' }),
    trainLevel(9414, 'n1', 'deepseek_agentic', U('31T11:00'), { train_issue: 9010, kept: 1, verified_real: 1, same_place: 1, cost_usd: '0.30' }),
    // An overlap_ids entry of a close-out run is resolved by its place, not by its id alone.
    trainLevel(9415, 'n2', 'codex', U('17T10:00'), { train_issue: 9011, kept: 1, verified_real: 1, cost_usd: '0.50' }),
    trainLevel(9415, 'n2', 'codex', U('17T11:00'), { train_issue: 9011, kept: 1, verified_real: 0, verified_false: 1, same_place: 1, cost_usd: '0.50' }),
    trainLevel(9415, 'n2', 'deepseek_agentic', U('17T12:00'), { train_issue: 9011, kept: 1, verified_real: 1, same_place: 1, cost_usd: '0.30' }),
    // Two grills of 9010 on one commit, the second on the key after the plan's limit, and an ad-hoc review of no train:
    // their own series, in no close-out or car figure (rt#292).
    planning('grill', 'g1', U('31T13:00'), { train_issue: 9010, billing: 'subscription', cost_usd: '0.70', plan_limit_hit: false, fallback: false }),
    planning('grill', 'g1', U('31T14:00'), { train_issue: 9010, cost_usd: '0.40', plan_limit_hit: true, fallback: true, plan_cost_usd: '0.05' }),
    planning('review', 'h9', U('30T11:00'), { billing: 'subscription', cost_usd: '0.40' }),
  ],
  findings: [
    finding(9401, 'a1', 'S1', 'sonnet', 'P1', 'real', ['G3']),
    finding(9401, 'a1', 'S2', 'sonnet', 'P2', 'real', ['G1']),
    finding(9401, 'a1', 'S3', 'sonnet', 'P2', 'false'),
    finding(9401, 'a1', 'S4', 'sonnet', 'P2', 'real'),
    finding(9401, 'a1', 'SS1', 'sonnet', 'P1', 'false', [], { kind: 'stray' }),
    finding(9401, 'a1', 'G1', 'gemini', 'P2', 'real', ['S2']),
    finding(9401, 'a1', 'G2', 'gemini', 'P1', 'real'),
    finding(9401, 'a1', 'G3', 'gemini', 'P2', 'false', ['S1']),
    finding(9401, 'a1', 'R1D1', 'deepseek', 'P2', 'real', ['S2']),
    finding(9401, 'a1', 'R1D2', 'deepseek', 'P2', 'real', ['S4']),
    finding(9401, 'a2', 'S1', 'sonnet', 'P2', 'real'),
    finding(9401, 'a2', 'S2', 'sonnet', 'P1', 'real', [], { recorded_at: wall('2026-10-24T13:00') }),
    finding(9402, 'b1', 'D1', 'deepseek', 'P2', 'real'),
    finding(9403, 'c0', 'C1', 'codex', 'P2', 'real'),
    finding(9404, 'd1', 'G1', 'gemini', 'P2', 'real'),
    finding(9404, 'd1', 'G2', 'gemini', 'P3', 'real'),
    finding(9405, 'e1', 'G1', 'gemini', 'P2', 'real', ['S1']),
    finding(9405, 'e1', 'S1', 'sonnet', 'P2', 'pending', ['G1']),
    finding(9406, 'm6', 'C1', 'codex', 'P1', 'real', ['A1'], { train_run_at: U('24T10:00') }),
    finding(9406, 'm6', 'C2', 'codex', 'P2', 'false', [], { train_run_at: U('24T10:00') }),
    finding(9407, 'm7', 'C3', 'codex', 'P2', 'real', [], { train_run_at: U('24T10:00') }),
    finding(9406, 'm6', 'A1', 'deepseek_agentic', 'P1', 'real', ['C1'], { train_run_at: U('24T11:00') }),
    finding(9406, 'm6', 'A2', 'deepseek_agentic', 'P2', 'real', [], { train_run_at: U('24T11:00') }),
    finding(9408, 'm8', 'C1', 'codex', 'P2', 'real', [], { recorded_at: U('25T13:00'), train_run_at: U('25T11:00') }),
    finding(9409, 'm9', 'C2', 'codex', 'P2', null, [], { recorded_at: U('25T13:00'), train_run_at: U('25T11:00') }),
    finding(9409, 'm9', 'C3', 'codex', 'P1', null, [], { recorded_at: U('25T13:00'), train_run_at: U('25T11:00') }),
    finding(9408, 'm8', 'C4', 'codex', 'P2', 'false', [], { recorded_at: U('25T13:00'), train_run_at: U('25T12:00') }),
    finding(9410, 'k1', 'D1', 'deepseek', 'P2', 'real', ['A1']),
    finding(9410, 'k1', 'A1', 'deepseek_agentic', 'P2', 'real', ['D1']),
    finding(9410, 'k1', 'A2', 'deepseek_agentic', 'P1', 'real'),
    finding(9411, 't1', 'G1', 'gemini', 'P2', 'real', ['T1']),
    finding(9411, 't1', 'T1', 'gemini_toolless', 'P2', 'real', ['G1']),
    finding(9411, 't1', 'T2', 'gemini_toolless', 'P1', 'false'),
    finding(null, 'w1', 'A1', 'deepseek_agentic', 'P1', 'real', ['C1'], { train_run_at: U('28T11:00') }),
    finding(null, 'w1', 'A2', 'deepseek_agentic', 'P2', 'false', [], { train_run_at: U('28T11:00') }),
    finding(null, 'w1', 'C1', 'codex', 'P1', 'real', ['A1'], { train_run_at: U('28T12:00') }),
    finding(9413, 'l1', 'R1G1', 'gemini', 'P1', 'real', [], { place: 'src/a.js:40' }),
    finding(9413, 'l1', 'R1G2', 'gemini', 'P2', 'real', [], { place: 'src/a.js:100' }),
    finding(9413, 'l1', 'R1G3', 'gemini', 'P2', 'real', [], { place: '(no file named)' }),
    finding(9413, 'l1', 'R1D1', 'deepseek', 'P1', 'real', [], { place: 'src/a.js:52' }),
    finding(9413, 'l1', 'R1D2', 'deepseek', 'P2', 'real', [], { place: 'src/a.js:116' }),
    finding(9413, 'l1', 'R1D3', 'deepseek', 'P2', 'real', [], { place: 'src/b.js:40' }),
    finding(9413, 'l1', 'R1D4', 'deepseek', 'P2', 'real', [], { place: '(no file named)' }),
    finding(9414, 'n1', 'C1', 'codex', 'P2', 'real', [], { train_run_at: U('31T09:00'), place: 'src/a.js:40' }),
    finding(9414, 'n1', 'C1', 'codex', 'P2', 'real', [], { train_run_at: U('31T10:00'), place: 'src/b.js:100' }),
    finding(9414, 'n1', 'A1', 'deepseek_agentic', 'P2', 'real', [], { train_run_at: U('31T11:00'), place: 'src/b.js:108' }),
    finding(9415, 'n2', 'C1', 'codex', 'P2', 'real', [], { train_run_at: U('17T10:00'), place: 'src/a.js:40' }),
    finding(9415, 'n2', 'C1', 'codex', 'P2', 'false', ['A1'], { train_run_at: U('17T11:00'), place: 'src/b.js:100' }),
    finding(9415, 'n2', 'A1', 'deepseek_agentic', 'P2', 'real', ['C1'], { train_run_at: U('17T12:00'), place: 'src/b.js:108' }),
  ],
  cars: [
    { pr: 9401, train_issue: 9001, opened_at: U('20T10:00') },
    { pr: 9402, train_issue: 9001, opened_at: U('18T11:00') },
    { pr: 9403, train_issue: 9002, opened_at: U('19T12:00') },
    { pr: 9404, train_issue: 9002, opened_at: U('21T10:00') },
    { pr: 9405, train_issue: null, opened_at: U('22T10:00') },
    { pr: 9406, train_issue: 9003, opened_at: U('23T10:00') },
    // A close-out fix car with no train of its own: its close-out review is still the train's.
    { pr: 9407, train_issue: null, opened_at: U('23T11:00') },
    { pr: 9408, train_issue: 9004, opened_at: U('24T10:00') },
    { pr: 9409, train_issue: 9004, opened_at: U('24T11:00') },
    { pr: 9410, train_issue: 9005, opened_at: U('26T09:00') },
    { pr: 9411, train_issue: 9006, opened_at: U('27T09:00') },
    { pr: 9412, train_issue: 9008, opened_at: U('29T09:00') },
    { pr: 9413, train_issue: 9009, opened_at: U('30T09:00') },
    { pr: 9414, train_issue: 9010, opened_at: U('31T08:00') },
    { pr: 9415, train_issue: 9011, opened_at: U('17T09:00') },
  ],
  events: [
    landing(9401, 'sonnet', 'a1', '20T10:30'),
    landing(9401, 'gemini', 'a1', '19T22:00'),
    landing(9401, 'gemini', 'a1', '20T10:40'),
    landing(9401, 'deepseek', 'a1', '21T00:30'),
    landing(9401, 'sonnet', 'a2', '21T08:00'),
    { pr: 9402, reviewer: null, head: 'b1', stage: 'round_recorded', ts: U('25T01:00') },
    landing(9402, 'deepseek', 'b1', '18T14:00'),
    landing(9403, 'codex', 'c0', '19T13:00'),
    landing(9404, 'gemini', 'd1', '21T12:00'),
    landing(9404, 'sonnet', 'd1', '21T12:05'),
    landing(9405, 'gemini', 'e1', '22T10:30'),
    { pr: 9405, reviewer: null, head: 'e1', stage: 'round_recorded', ts: U('22T11:00') },
    landing(9410, 'deepseek', 'k1', '26T10:00'),
    landing(9410, 'deepseek_agentic', 'k1', '26T10:10'),
    landing(9411, 'gemini', 't1', '27T10:00'),
    landing(9411, 'gemini_toolless', 't1', '27T10:05'),
    landing(9412, 'deepseek', 'f1', '29T10:00'),
    landing(9412, 'sonnet', 'f1', '29T10:10'),
    landing(9412, 'codex', 'f1', '29T10:20'),
    { pr: 9413, reviewer: null, head: 'l1', stage: 'round_recorded', ts: U('30T09:30') },
    landing(9413, 'gemini', 'l1', '30T10:00'),
    landing(9413, 'deepseek', 'l1', '30T10:30'),
  ],
  discounts: [
    { name: 'fx-half', reviewer: 'gemini', model: 'gemini-3.1-pro-preview', factor: '0.5', valid_from: '2026-10-21', valid_until: '2026-10-21' },
    { name: 'fx-fifth', reviewer: 'gemini', model: 'gemini-3.1-pro-preview', factor: '0.8', valid_from: '2026-10-21', valid_until: '2026-10-21' },
    // Recorded and not in force: no first day.
    { name: 'fx-no-start', reviewer: 'gemini', model: 'gemini-3.1-pro-preview', factor: '0.1', valid_from: null, valid_until: '2026-12-31' },
    // Another model's: never Gemini 3.1 Pro's.
    { name: 'fx-other-model', reviewer: 'gemini', model: 'gemini-other', factor: '0.1', valid_from: '2026-10-01', valid_until: '2026-12-31' },
    // On the model's price whichever harness ran it.
    { name: 'fx-27th', reviewer: 'gemini', model: 'gemini-3.1-pro-preview', factor: '0.5', valid_from: '2026-10-27', valid_until: '2026-10-27' },
  ],
};
const RUN_TYPES = {
  pr: 'INT64', head: 'STRING', reviewer: 'STRING', recorded_at: 'TIMESTAMP', source: 'STRING', round: 'INT64', model: 'STRING', effort: 'STRING',
  kept: 'INT64', verified_real: 'INT64', verified_false: 'INT64', design: 'INT64', pending: 'INT64', real_critical: 'INT64', dropped: 'INT64', same_place: 'INT64',
  changed_read: 'INT64', changed_files: 'INT64', seconds: 'INT64', cost_usd: 'NUMERIC', billing: 'STRING', late: 'BOOL', train_issue: 'INT64', train_run_at: 'TIMESTAMP',
  gate: 'STRING', tokens_input: 'INT64', tokens_output: 'INT64', fallback: 'BOOL', plan_limit_hit: 'BOOL', plan_cost_usd: 'NUMERIC',
};
const FINDING_TYPES = { pr: 'INT64', head: 'STRING', finding_id: 'STRING', recorded_at: 'TIMESTAMP', reviewer: 'STRING', kind: 'STRING', severity: 'STRING', verdict: 'STRING', overlap_ids: 'ARRAY<STRING>', train_run_at: 'TIMESTAMP', place: 'STRING' };
const REVIEW_CAR_TYPES = { pr: 'INT64', train_issue: 'INT64', opened_at: 'TIMESTAMP' };
const REVIEW_EVENT_TYPES = { pr: 'INT64', reviewer: 'STRING', head: 'STRING', stage: 'STRING', ts: 'TIMESTAMP' };
const DISCOUNT_TYPES = { name: 'STRING', reviewer: 'STRING', model: 'STRING', factor: 'NUMERIC', valid_from: 'DATE', valid_until: 'DATE' };

export const REVIEWER_COLUMNS = ['series', 'reviews', 'effort', 'model_unrecorded', 'verified_real', 'verdicts_unknown', 'unique_real', 'unique_real_critical', 'unique_real_p1', 'unique_real_p2', 'unique_real_alone', 'unique_unknown', 'cost_usd', 'cost_unknown', 'cost_per_real', 'cost_per_unique_p1', 'cost_per_unique_p2', 'cost_effective_usd', 'discount', 'discount_until', 'late_landings', 'cost_failed', 'failed_runs'];
const REVIEWER_KEY = { v_reviewer_stats: 'train_issue', v_reviewer_daily: 'day' };
const SONNET = 'sonnet · claude-sonnet-5-5';
const GEMINI = 'gemini · gemini-3.1-pro-preview';
const DEEPSEEK = 'deepseek · deepseek-v4-pro';
const AGENTIC = 'deepseek_agentic · deepseek-v4-pro';
const TOOLLESS = 'gemini_toolless · gemini-3.1-pro-preview';
// [key, series, reviews, effort, model_unrecorded, real, verdicts_unknown, unique, critical, p1, p2, alone, unknown, cost, cost_unknown, $/real, $/unique P1, $/unique P2, effective, discount, until, late, failed, failed runs]
const N = null;
const WANT_ROWS = {
  v_reviewer_stats: [
    [9001, SONNET, 3, 'high, xhigh', 1, 6, 0, 2, 2, 1, 1, 1, 2, 1.9, 0, 0.3167, 1.9, 1.9, 1.9, N, N, 0, 0, 0],
    [9001, GEMINI, 1, N, 0, 2, 0, 1, 1, 1, 0, 0, 0, 2, 0, 1, 2, N, 2, N, N, 0, 0, 0],
    // One of its two reviews has no cost: $0.20 over the ONE real finding of the priced review, not over all three.
    [9001, DEEPSEEK, 2, 'high', 0, 3, 0, 1, 1, 0, 1, 0, 0, 0.2, 1, 0.2, N, 0.2, 0.2, N, N, 1, 0, 0],
    [9002, 'codex · gpt-6-sol', 1, 'high', 0, 1, 0, 1, 1, 0, 1, 1, 0, 0.3, 0, 0.3, N, 0.3, 0.3, N, N, 0, 0, 0],
    [9002, 'codex close-out · gpt-6-sol', 1, 'high', 0, N, 1, N, N, N, N, N, N, 1.2, 0, N, N, N, 1.2, N, N, 0, 0, 0],
    [9002, 'codex close-out · gpt-6.1-sol', 1, 'high', 0, N, 1, N, N, N, N, N, N, 0.9, 0, N, N, N, 0.9, N, N, 0, 0, 0],
    [9002, GEMINI, 1, N, 0, 2, 0, 2, 1, 0, 1, 0, 0, 4, 0, 2, N, 4, 2, 'fx-half', '2026-10-21', 0, 0, 0],
    [9002, SONNET, 1, 'high', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.8, 0, N, N, N, 0.8, N, N, 0, 0, 0],
    [9003, 'codex close-out · gpt-6.1-sol', 2, 'high', 0, 2, 0, 1, 1, 0, 1, 1, 0, 1.5, 0, 0.75, N, 1.5, 1.5, N, N, 0, 0, 0],
    [9003, 'deepseek_agentic close-out · deepseek-v4-pro', 1, 'high', 0, 2, 0, 1, 1, 0, 1, 0, 0, 0.3, 0, 0.15, N, 0.3, 0.3, N, N, 0, 0, 0],
    [9004, 'codex close-out · gpt-6.1-sol', 3, 'high', 0, 1, 1, 1, 1, 0, 1, 1, 0, 1.9, 0, 1.4, N, 1.4, 1.9, N, N, 0, 0, 0],
    [9005, DEEPSEEK, 1, 'high', 0, 1, 0, 0, 0, 0, 0, 0, 0, 0.15, 0, 0.15, N, N, 0.15, N, N, 0, 0, 0],
    [9005, AGENTIC, 1, 'high', 0, 2, 0, 1, 1, 1, 0, 0, 0, 0.12, 0, 0.06, 0.12, N, 0.12, N, N, 0, 0, 0],
    [9006, GEMINI, 1, N, 0, 1, 0, 0, 0, 0, 0, 0, 0, 2, 0, 2, N, N, 1, 'fx-27th', '2026-10-27', 0, 0, 0],
    [9006, TOOLLESS, 1, N, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0.4, 0, 0.4, N, N, 0.2, 'fx-27th', '2026-10-27', 0, 0, 0],
    [9007, 'codex close-out · gpt-6.1-sol', 1, 'high', 0, 1, 0, 0, 0, 0, 0, 0, 0, 0.4, 0, 0.4, N, N, 0.4, N, N, 0, 0, 0],
    [9007, 'deepseek_agentic close-out · deepseek-v4-pro', 1, 'high', 0, 1, 0, 0, 0, 0, 0, 0, 0, 0.6, 0, 0.6, N, N, 0.6, N, N, 0, 0, 0],
    [9008, 'codex · gpt-6-sol', 0, 'high', 0, 0, 0, 0, 0, 0, 0, 0, 0, N, 1, N, N, N, N, N, N, 0, 1, 1],
    [9008, DEEPSEEK, 0, 'high', 0, 0, 0, 0, 0, 0, 0, 0, 0, N, 1, N, N, N, N, N, N, 0, 1, 1],
    [9008, SONNET, 0, 'high', 0, 0, 0, 0, 0, 0, 0, 0, 0, N, 1, N, N, N, N, N, N, 0, 0, 1],
    [9009, DEEPSEEK, 1, 'high', 0, 4, 0, 3, 3, 0, 3, 0, 0, 0.4, 0, 0.1, N, 0.1333, 0.4, N, N, 1, 0, 0],
    [9009, GEMINI, 1, N, 0, 3, 0, 2, 2, 0, 2, 0, 0, 1, 0, 0.3333, N, 0.5, 1, N, N, 1, 0, 0],
    [9010, 'codex close-out · gpt-6.1-sol', 2, 'high', 0, 2, 0, 1, 1, 0, 1, 0, 0, 1, 0, 0.5, N, 1, 1, N, N, 0, 0, 0],
    [9010, 'deepseek_agentic close-out · deepseek-v4-pro', 1, 'high', 0, 1, 0, 0, 0, 0, 0, 0, 0, 0.3, 0, 0.3, N, N, 0.3, N, N, 0, 0, 0],
    [9010, 'codex grill · gpt-6.1-sol', 2, 'high', 0, N, 2, N, N, N, N, N, N, 1.1, 0, N, N, N, 1.1, N, N, 0, 0, 0],
    [9011, 'codex close-out · gpt-6.1-sol', 2, 'high', 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, N, 1, 1, N, N, 0, 0, 0],
    [9011, 'deepseek_agentic close-out · deepseek-v4-pro', 1, 'high', 0, 1, 0, 1, 1, 0, 1, 0, 0, 0.3, 0, 0.3, N, 0.3, 0.3, N, N, 0, 0, 0],
    [N, GEMINI, 1, N, 0, 1, 0, 0, 0, 0, 0, 0, 0, 3, 0, 3, N, N, 3, N, N, 0, 0, 0],
    [N, 'sonnet · model not recorded', 1, 'high', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.1, 0, N, N, N, 0.1, N, N, 0, 0, 0],
    [N, 'codex ad-hoc · gpt-6.1-sol', 1, 'high', 0, N, 1, N, N, N, N, N, N, 0.4, 0, N, N, N, 0.4, N, N, 0, 0, 0],
  ],
  v_reviewer_daily: [
    ['2026-10-17', 'codex close-out · gpt-6.1-sol', 2, 'high', 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, N, 1, 1, N, N, 0, 0, 0],
    ['2026-10-17', 'deepseek_agentic close-out · deepseek-v4-pro', 1, 'high', 0, 1, 0, 1, 1, 0, 1, 0, 0, 0.3, 0, 0.3, N, 0.3, 0.3, N, N, 0, 0, 0],
    ['2026-10-18', DEEPSEEK, 1, 'high', 0, 1, 0, 1, 1, 0, 1, 0, 0, 0.2, 0, 0.2, N, 0.2, 0.2, N, N, 0, 0, 0],
    ['2026-10-18', SONNET, 1, N, 1, 2, 0, 0, 0, 0, 0, 0, 2, 0.4, 0, 0.2, N, N, 0.4, N, N, 0, 0, 0],
    ['2026-10-19', 'codex · gpt-6-sol', 1, 'high', 0, 1, 0, 1, 1, 0, 1, 1, 0, 0.3, 0, 0.3, N, 0.3, 0.3, N, N, 0, 0, 0],
    ['2026-10-19', 'codex close-out · gpt-6-sol', 1, 'high', 0, N, 1, N, N, N, N, N, N, 1.2, 0, N, N, N, 1.2, N, N, 0, 0, 0],
    ['2026-10-20', GEMINI, 1, N, 0, 2, 0, 1, 1, 1, 0, 0, 0, 2, 0, 1, 2, N, 2, N, N, 0, 0, 0],
    ['2026-10-20', SONNET, 1, 'high', 0, 3, 0, 1, 1, 1, 0, 0, 0, 1, 0, 0.3333, 1, N, 1, N, N, 0, 0, 0],
    ['2026-10-21', DEEPSEEK, 1, 'high', 0, 2, 0, 0, 0, 0, 0, 0, 0, N, 1, N, N, N, N, N, N, 1, 0, 0],
    ['2026-10-21', GEMINI, 1, N, 0, 2, 0, 2, 1, 0, 1, 0, 0, 4, 0, 2, N, 4, 2, 'fx-half', '2026-10-21', 0, 0, 0],
    ['2026-10-21', SONNET, 2, 'high, xhigh', 0, 1, 0, 1, 1, 0, 1, 1, 0, 1.3, 0, 1.3, N, 1.3, 1.3, N, N, 0, 0, 0],
    ['2026-10-22', GEMINI, 1, N, 0, 1, 0, 0, 0, 0, 0, 0, 0, 3, 0, 3, N, N, 3, N, N, 0, 0, 0],
    ['2026-10-22', 'sonnet · model not recorded', 1, 'high', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.1, 0, N, N, N, 0.1, N, N, 0, 0, 0],
    ['2026-10-23', 'codex close-out · gpt-6.1-sol', 1, 'high', 0, N, 1, N, N, N, N, N, N, 0.9, 0, N, N, N, 0.9, N, N, 0, 0, 0],
    ['2026-10-24', 'codex close-out · gpt-6.1-sol', 2, 'high', 0, 2, 0, 1, 1, 0, 1, 1, 0, 1.5, 0, 0.75, N, 1.5, 1.5, N, N, 0, 0, 0],
    ['2026-10-24', 'deepseek_agentic close-out · deepseek-v4-pro', 1, 'high', 0, 2, 0, 1, 1, 0, 1, 0, 0, 0.3, 0, 0.15, N, 0.3, 0.3, N, N, 0, 0, 0],
    ['2026-10-25', 'codex close-out · gpt-6.1-sol', 3, 'high', 0, 1, 1, 1, 1, 0, 1, 1, 0, 1.9, 0, 1.4, N, 1.4, 1.9, N, N, 0, 0, 0],
    ['2026-10-26', DEEPSEEK, 1, 'high', 0, 1, 0, 0, 0, 0, 0, 0, 0, 0.15, 0, 0.15, N, N, 0.15, N, N, 0, 0, 0],
    ['2026-10-26', AGENTIC, 1, 'high', 0, 2, 0, 1, 1, 1, 0, 0, 0, 0.12, 0, 0.06, 0.12, N, 0.12, N, N, 0, 0, 0],
    ['2026-10-27', GEMINI, 1, N, 0, 1, 0, 0, 0, 0, 0, 0, 0, 2, 0, 2, N, N, 1, 'fx-27th', '2026-10-27', 0, 0, 0],
    ['2026-10-27', TOOLLESS, 1, N, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0.4, 0, 0.4, N, N, 0.2, 'fx-27th', '2026-10-27', 0, 0, 0],
    ['2026-10-28', 'codex close-out · gpt-6.1-sol', 1, 'high', 0, 1, 0, 0, 0, 0, 0, 0, 0, 0.4, 0, 0.4, N, N, 0.4, N, N, 0, 0, 0],
    ['2026-10-28', 'deepseek_agentic close-out · deepseek-v4-pro', 1, 'high', 0, 1, 0, 0, 0, 0, 0, 0, 0, 0.6, 0, 0.6, N, N, 0.6, N, N, 0, 0, 0],
    ['2026-10-29', 'codex · gpt-6-sol', 0, 'high', 0, 0, 0, 0, 0, 0, 0, 0, 0, N, 1, N, N, N, N, N, N, 0, 1, 1],
    ['2026-10-29', DEEPSEEK, 0, 'high', 0, 0, 0, 0, 0, 0, 0, 0, 0, N, 1, N, N, N, N, N, N, 0, 1, 1],
    ['2026-10-29', SONNET, 0, 'high', 0, 0, 0, 0, 0, 0, 0, 0, 0, N, 1, N, N, N, N, N, N, 0, 0, 1],
    ['2026-10-30', DEEPSEEK, 1, 'high', 0, 4, 0, 3, 3, 0, 3, 0, 0, 0.4, 0, 0.1, N, 0.1333, 0.4, N, N, 1, 0, 0],
    ['2026-10-30', GEMINI, 1, N, 0, 3, 0, 2, 2, 0, 2, 0, 0, 1, 0, 0.3333, N, 0.5, 1, N, N, 1, 0, 0],
    ['2026-10-30', 'codex ad-hoc · gpt-6.1-sol', 1, 'high', 0, N, 1, N, N, N, N, N, N, 0.4, 0, N, N, N, 0.4, N, N, 0, 0, 0],
    ['2026-10-31', 'codex close-out · gpt-6.1-sol', 2, 'high', 0, 2, 0, 1, 1, 0, 1, 0, 0, 1, 0, 0.5, N, 1, 1, N, N, 0, 0, 0],
    ['2026-10-31', 'deepseek_agentic close-out · deepseek-v4-pro', 1, 'high', 0, 1, 0, 0, 0, 0, 0, 0, 0, 0.3, 0, 0.3, N, N, 0.3, N, N, 0, 0, 0],
    ['2026-10-31', 'codex grill · gpt-6.1-sol', 2, 'high', 0, N, 2, N, N, N, N, N, N, 1.1, 0, N, N, N, 1.1, N, N, 0, 0, 0],
  ],
};

export function reviewersWant(view) {
  const key = REVIEWER_KEY[view];
  return WANT_ROWS[view].map((row) => Object.fromEntries([key, ...REVIEWER_COLUMNS].map((name, i) => [name, row[i]])));
}

/** @param {Record<string, Array<Record<string, any>>>} [c] */
export function reviewersSql(sql, view, c = REVIEWERS_CASE, columns = REVIEWER_COLUMNS) {
  const swap = (text) =>
    body(text)
      .replaceAll(`\`${Q}.review_runs_latest\``, 'fx_runs')
      .replaceAll(`\`${Q}.findings_latest\``, 'fx_findings')
      .replaceAll(`\`${Q}.cars_latest\``, 'fx_review_cars')
      .replaceAll(`\`${Q}.car_events_latest\``, 'fx_review_events')
      .replaceAll(`\`${Q}.reviewer_discounts\``, 'fx_discounts')
      .replaceAll(`\`${Q}.review_runs_facts\``, 'fx_facts');
  const cte = (name, rows, types) => `${name} AS (SELECT * FROM UNNEST([\n    ${structs(rows, types)}\n  ]))`;
  const key = REVIEWER_KEY[view];
  return [
    `WITH ${cte('fx_runs', c.runs, RUN_TYPES)},`,
    `${cte('fx_findings', c.findings, FINDING_TYPES)},`,
    `${cte('fx_review_cars', c.cars, REVIEW_CAR_TYPES)},`,
    `${cte('fx_review_events', c.events, REVIEW_EVENT_TYPES)},`,
    `${cte('fx_discounts', c.discounts, DISCOUNT_TYPES)},`,
    `fx_facts AS (${swap(sql.review_runs_facts)})`,
    `SELECT ${key === 'day' ? 'CAST(day AS STRING) AS day' : key}, ${columns.map((name) => (name === 'discount_until' ? 'CAST(discount_until AS STRING) AS discount_until' : name)).join(', ')} FROM (${swap(sql[view])}) ORDER BY ${key} NULLS LAST, series`,
  ].join('\n');
}

export const BILLING_COLUMNS = ['series', 'billing', 'cost_platform_key_usd', 'cost_subscription_usd', 'cost_credits_usd', 'fallbacks'];
/** BILLING_COLUMNS of trains 9010 and none in v_reviewer_stats, by series: each billing's cost apart, never one picked. */
export const BILLING_WANT = [
  [9010, 'codex close-out · gpt-6.1-sol', 'platform key', 1, N, N, 0],
  [9010, 'codex grill · gpt-6.1-sol', 'platform key, subscription', 0.4, 0.7, N, 1],
  [9010, 'deepseek_agentic close-out · deepseek-v4-pro', 'platform key', 0.3, N, N, 0],
  [N, 'codex ad-hoc · gpt-6.1-sol', 'subscription', N, 0.4, N, 0],
  [N, GEMINI, 'credits', N, N, 3, 0],
  [N, 'sonnet · model not recorded', 'subscription', N, 0.1, N, 0],
];
export const billingRow = (r) => [r.train_issue == null ? null : Number(r.train_issue), String(r.series), r.billing == null ? null : String(r.billing), ...['cost_platform_key_usd', 'cost_subscription_usd', 'cost_credits_usd', 'fallbacks'].map((k) => (r[k] == null ? null : Math.round(Number(r[k]) * 1e4) / 1e4))];

/** [series, reviews, cars] of train 9007 in v_reviewer_stats: a whole-train review is no car. */
export const WHOLE_TRAIN_WANT = [
  ['codex close-out · gpt-6.1-sol', 1, 0],
  ['deepseek_agentic close-out · deepseek-v4-pro', 1, 0],
];

export function reviewerRow(r, view) {
  const key = REVIEWER_KEY[view];
  const text = new Set([key === 'day' ? 'day' : '', 'series', 'effort', 'discount', 'discount_until']);
  return Object.fromEntries([key, ...REVIEWER_COLUMNS].map((name) => [name, r[name] == null ? null : text.has(name) ? String(r[name]) : Math.round(Number(r[name]) * 1e4) / 1e4]));
}

export function reviewerSorted(rows) {
  const k = (r) => `${Object.values(r)[0] ?? '~'}|${r.series}`;
  return [...rows].sort((a, b) => (k(a) < k(b) ? -1 : k(a) > k(b) ? 1 : 0));
}

// A backfill's rewrite of an old close-out run is that run; one finding id in two runs is two rows.
const LT = (dayTime) => `2026-10-${dayTime}:00Z`;
const rawRun = (pr, head, reviewer, recordedAt, o = {}) => ({ pr, head, reviewer, recorded_at: recordedAt, source: 'car-report', round: 1, kept: 1, verified_real: null, harness: null, train_issue: null, train_run_at: null, ...o });
const rawFinding = (pr, head, id, recordedAt, verdict, o = {}) => ({ pr, head, finding_id: id, recorded_at: recordedAt, round: 1, verdict, train_run_at: null, ...o });
export const LATEST_CASE = {
  runs: [
    rawRun(9501, 'h1', 'sonnet', LT('20T10:00'), { verified_real: 0 }),
    rawRun(9501, 'h1', 'sonnet', LT('20T11:00'), { verified_real: 1 }),
    rawRun(9502, 'm2', 'codex', LT('20T10:00'), { source: 'codex-train', round: null, kept: 3 }),
    rawRun(9502, 'm2', 'codex', LT('25T10:00'), { source: 'train-backfill', round: null, kept: 3, verified_real: 2, train_issue: 9500, train_run_at: LT('20T10:00') }),
    rawRun(9502, 'm2', 'codex', LT('21T10:00'), { source: 'codex-train', round: null, kept: 2 }),
    rawRun(9503, 'm3', 'codex', LT('22T10:00'), { source: 'codex-train', round: null, verified_real: 0, train_issue: 9500, train_run_at: LT('22T10:00') }),
    rawRun(9503, 'm3', 'codex', LT('23T10:00'), { source: 'codex-train', round: null, verified_real: 1, train_issue: 9500, train_run_at: LT('22T10:00') }),
    rawRun(9504, 'h4', 'deepseek', LT('20T12:00'), { harness: 'toolless' }),
    rawRun(9504, 'h4', 'deepseek_agentic', LT('20T12:30'), { kept: 2, verified_real: 0, harness: 'agentic' }),
    rawRun(9504, 'h4', 'deepseek_agentic', LT('20T13:00'), { kept: 2, verified_real: 1, harness: 'agentic' }),
  ],
  findings: [
    rawFinding(9501, 'h1', 'S1', LT('20T10:00'), 'pending'),
    rawFinding(9501, 'h1', 'S1', LT('20T11:00'), 'real'),
    rawFinding(9502, 'm2', 'C1', LT('25T10:00'), 'real', { round: null, train_run_at: LT('20T10:00') }),
    rawFinding(9502, 'm2', 'C1', LT('21T10:00'), 'pending', { round: null, train_run_at: LT('21T10:00') }),
  ],
  // [pr, head, reviewer, recorded_at, train_run_at, kept, verified_real, harness]
  wantRuns: [
    [9501, 'h1', 'sonnet', LT('20T11:00'), null, 1, 1, null],
    [9502, 'm2', 'codex', LT('25T10:00'), LT('20T10:00'), 3, 2, null],
    [9502, 'm2', 'codex', LT('21T10:00'), LT('21T10:00'), 2, null, null],
    [9503, 'm3', 'codex', LT('23T10:00'), LT('22T10:00'), 1, 1, null],
    [9504, 'h4', 'deepseek_agentic', LT('20T13:00'), null, 2, 1, 'agentic'],
    [9504, 'h4', 'deepseek', LT('20T12:00'), null, 1, null, 'toolless'],
  ],
  // [pr, head, finding_id, recorded_at, train_run_at, verdict]
  wantFindings: [
    [9501, 'h1', 'S1', LT('20T11:00'), null, 'real'],
    [9502, 'm2', 'C1', LT('25T10:00'), LT('20T10:00'), 'real'],
    [9502, 'm2', 'C1', LT('21T10:00'), LT('21T10:00'), 'pending'],
  ],
};
const RAW_RUN_TYPES = { pr: 'INT64', head: 'STRING', reviewer: 'STRING', recorded_at: 'TIMESTAMP', source: 'STRING', round: 'INT64', kept: 'INT64', verified_real: 'INT64', harness: 'STRING', train_issue: 'INT64', train_run_at: 'TIMESTAMP', car_issue: 'INT64' };
const RAW_FINDING_TYPES = { pr: 'INT64', head: 'STRING', finding_id: 'STRING', recorded_at: 'TIMESTAMP', round: 'INT64', verdict: 'STRING', train_run_at: 'TIMESTAMP', train_issue: 'INT64', car_issue: 'INT64' };
const NO_IDENTITY = { pr: 'INT64', car_issue: 'INT64', train_issue: 'INT64' };
const ts = (column) => `FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', ${column}) AS ${column}`;

function latestSql(sql, c = LATEST_CASE) {
  const fixture = (text, table, rows) => body(text).replaceAll(`\`${Q}.${table}\``, `(${rows})`).replaceAll(`\`${Q}.car_identity\``, `(${rowsOf([], NO_IDENTITY)})`);
  const runs = fixture(sql.review_runs_latest, 'review_runs', `SELECT * FROM UNNEST([\n    ${structs(c.runs, RAW_RUN_TYPES)}\n  ])`);
  const findings = fixture(sql.findings_latest, 'findings', `SELECT * FROM UNNEST([\n    ${structs(c.findings, RAW_FINDING_TYPES)}\n  ])`);
  return [
    `SELECT pr, head, reviewer, ${ts('recorded_at')}, ${ts('train_run_at')}, kept, verified_real, harness FROM (${runs}) ORDER BY pr, head, recorded_at DESC`,
    `SELECT pr, head, finding_id, ${ts('recorded_at')}, ${ts('train_run_at')}, verdict FROM (${findings}) ORDER BY pr, head, recorded_at DESC`,
  ];
}

export const latestRow = (r, columns) => columns.map((name) => (r[name] == null ? null : ['pr', 'kept', 'verified_real'].includes(name) ? Number(r[name]) : String(r[name])));
export const LATEST_RUN_COLUMNS = ['pr', 'head', 'reviewer', 'recorded_at', 'train_run_at', 'kept', 'verified_real', 'harness'];
export const LATEST_FINDING_COLUMNS = ['pr', 'head', 'finding_id', 'recorded_at', 'train_run_at', 'verdict'];
export const latestWant = (c = LATEST_CASE) => {
  const order = (a, b) => a[0] - b[0] || String(a[1]).localeCompare(String(b[1])) || String(b[3]).localeCompare(String(a[3]));
  return [[...c.wantRuns].sort(order), [...c.wantFindings].sort(order)];
};

// Each must be 0 on the live rows.
export const reviewerInvariantsSql = (view) =>
  `SELECT COUNT(*) AS n_rows, COUNTIF(unique_real > verified_real) AS unique_over_real, COUNTIF(unique_real_p1 + unique_real_p2 != unique_real_critical OR unique_real_critical > unique_real OR unique_real_alone > unique_real) AS split_broken, COUNTIF((cost_per_real IS NOT NULL AND IFNULL(verified_real, 0) = 0) OR (cost_per_unique_p1 IS NOT NULL AND IFNULL(unique_real_p1, 0) = 0) OR (cost_per_unique_p2 IS NOT NULL AND IFNULL(unique_real_p2, 0) = 0)) AS quotient_of_nothing, COUNTIF(cost_effective_usd > cost_usd) AS effective_over_list FROM \`${Q}.${view}\``;

const GATE_ROW_TYPES = { run_id: 'STRING', recorded_at: 'TIMESTAMP', verdict: 'STRING', train_issue: 'INT64', car_issue: 'INT64' };
export const GATE_RUNS_CASE = {
  rows: [
    { run_id: 'r1', recorded_at: '2026-10-15 12:00:00', verdict: 'WAIT', train_issue: 9001, car_issue: 9101 },
    { run_id: 'r1', recorded_at: '2026-10-15 12:00:05', verdict: 'WAIT', train_issue: 9001, car_issue: 9101 },
    { run_id: 'r2', recorded_at: '2026-10-15 12:10:00', verdict: 'GO', train_issue: 9001, car_issue: 9101 },
  ],
  want: [
    { run_id: 'r1', recorded_at: '2026-10-15T12:00:05Z', verdict: 'WAIT' },
    { run_id: 'r2', recorded_at: '2026-10-15T12:10:00Z', verdict: 'GO' },
  ],
};

function gateRunsSql(view, c = GATE_RUNS_CASE) {
  return [
    `WITH fx_gate_runs AS (${rowsOf(c.rows, GATE_ROW_TYPES)})`,
    `SELECT run_id, ${stamp('recorded_at')}, verdict FROM (${body(view).replaceAll(`\`${Q}.gate_runs\``, 'fx_gate_runs')}) ORDER BY run_id`,
  ].join('\n');
}

const USAGE_ROW_TYPES = { read_id: 'STRING', recorded_at: 'TIMESTAMP', source: 'STRING', usage_from: 'STRING', five_hour_left_pct: 'FLOAT64' };
const USAGE_READS_CASE = {
  rows: [
    { read_id: 'u1', recorded_at: '2026-10-16 09:00:00', source: 'gate', usage_from: 'live', five_hour_left_pct: 80.5 },
    { read_id: 'u1', recorded_at: '2026-10-16 09:00:03', source: 'gate', usage_from: 'live', five_hour_left_pct: 80.5 },
    { read_id: 'u2', recorded_at: '2026-10-16 09:01:10', source: 'watch', usage_from: 'stale', five_hour_left_pct: 79.5 },
  ],
  want: [
    { read_id: 'u1', recorded_at: '2026-10-16T09:00:03Z', usage_from: 'live' },
    { read_id: 'u2', recorded_at: '2026-10-16T09:01:10Z', usage_from: 'stale' },
  ],
};

function usageReadsSql(view, c = USAGE_READS_CASE) {
  return [
    `WITH fx_usage_reads AS (${rowsOf(c.rows, USAGE_ROW_TYPES)})`,
    `SELECT read_id, ${stamp('recorded_at')}, usage_from FROM (${body(view).replaceAll(`\`${Q}.usage_reads\``, 'fx_usage_reads')}) ORDER BY read_id`,
  ].join('\n');
}

/** @param {string} message @param {ReadonlySet<string>} haveGates */
export const gatesPending = (message, haveGates) => !haveGates.has('test_runs') && GATE_COLUMNS.some((c) => String(message ?? '').includes(c));

// `from`: the deployed view, or its file's SELECT in brackets.
export const failedGatesSql = (from = `\`${Q}.test_runs_latest\``) =>
  `SELECT COUNT(*) AS n_failed, COUNTIF(ARRAY_LENGTH(failed_gates) = 0) AS no_gates, ARRAY_TO_STRING(ARRAY_AGG(IF(ARRAY_LENGTH(failed_gates) = 0, run_id, NULL) IGNORE NULLS ORDER BY run_id DESC LIMIT 5), ', ') AS runs FROM ${from} WHERE verdict = 'FAILED' AND from_summary AND (typing_failed IS NOT NULL OR format_status IS NOT NULL OR typecheck_errors IS NOT NULL OR services_status IS NOT NULL)`;

/** @param {string} dir */
const readViews = (dir) => Object.fromEntries(fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => [f.replace(/\.sql$/, ''), fs.readFileSync(path.join(dir, f), 'utf8')]));

if (isMain(import.meta.url)) {
  const { values: a, positionals } = parseArgs({ options: { 'dry-run-only': { type: 'boolean', default: false }, for: { type: 'string', multiple: true }, unchanged: { type: 'boolean', default: false }, against: { type: 'string' }, 'stale-days': { type: 'string' } }, allowPositionals: true });
  if (writeStore() === 'sqlite') {
    console.log('NOTE  this journal is SQLite (RT_GCP_PROJECT=none): its views are the SQLite twins, checked offline by node rational-trains/quality/sqlite-views.mjs --check');
    process.exit(0);
  }
  const only = a.for ? selectFor([...a.for, ...positionals]) : null;
  if (only && !only.views.size && !only.queries.length) {
    console.log('NOTE  no view or registered query among these files: nothing to dry-run');
    process.exit(0);
  }
  /** @type {typeof query} */
  const live = (q, o) => query(q, { ...o, from: 'write' });
  const sql = readViews(VIEWS);
  const collected = installStart();
  let failed = 0;
  let none = 0;
  let held = 0;
  /** @param {boolean | null} ok @param {string} line */
  const say = (ok, line) => {
    if (ok === null) none += 1;
    else if (!ok) failed += 1;
    console.log(`${verdictMark(ok)}  ${line}`);
  };
  const tables = fs.readdirSync(path.join(here, 'schema')).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''));
  const [token, haveRepo, have] = await askFirst(async () => {
    const t = gcloudToken();
    return [t, new Set((await query(repoColumnSql(), { token: t, from: 'write' })).map((r) => String(r.table_name))), haveOf(await query(pendingColumnsSql(), { token: t, from: 'write' }))];
  });
  const keyed = [...tables, ...Object.keys(sql).filter((name) => /\brepo\b/.test(body(sql[name])))];
  const haveGates = have.get('failed_gates') ?? new Set();
  if (a.unchanged) {
    // After `setup.sh --views` the deployed views are the files': run it before.
    const [files, against] = [readViews(VIEWS), a.against ? readViews(a.against) : null];
    const other = a.against ? `the files in ${a.against}` : 'the deployed view';
    for (const name of positionals.length ? positionals : Object.keys(files)) {
      if (!(name in files)) {
        say(false, `${name}: no view of that name in rational-trains/quality/views/`);
        continue;
      }
      try {
        const added = addedOf(name, have, { against: Boolean(against) });
        const { ok, line } = await compareView(name, files, { tables, haveRepo, have, against, other, added, run: (q) => query(q, { token, from: 'write' }) });
        say(ok, line);
      } catch (error) {
        if (!against && pendingTable(error.message, [name])) console.log(`NEW   ${name}: not deployed yet, nothing to compare (setup.sh --views makes it)`);
        else if (pendingTable(error.message, tables)) console.log(`WAIT  ${name}: its table ${pendingTable(error.message, tables)} is not created yet (${ACTIVATION} makes it): not compared`);
        else say(false, `${name}: ${error.message}`);
      }
    }
    console.log(failed ? `\n${failed} view(s) differ or could not be compared` : '\nevery view unchanged');
    process.exit(failed ? 1 : 0);
  }
  const hold = (/** @type {string} */ line) => {
    held += 1;
    console.log(`HOLD  ${line}`);
  };
  const queries = await dryRunAll(only, { sql, tables, haveRepo, have, keyed, plan: (q) => dryRun(q, { token, from: 'write' }), say, hold, note: console.log });
  if (!only || only.views.has('test_runs_latest')) {
    try {
      const files = asFiles('test_runs_latest', sql, { tables, haveRepo: new Set(tables) });
      await dryRun(failedGatesSql(`(WITH ${[...files.ctes, `fresh AS (\n${files.select}\n)`].join(',\n')}\nSELECT * FROM fresh)`), { token, from: 'write' });
      say(true, 'test_runs_latest: the FAILED-without-gates check plans over the file');
    } catch (error) {
      if (gatesPending(error.message, haveGates)) console.log(`WAIT  the FAILED-without-gates check: test_runs has no failed_gates yet (${ACTIVATION} adds it): not checked`);
      else if (pendingIn(error.message, have, sql)) console.log(`WAIT  the FAILED-without-gates check: test_runs has no ${pendingIn(error.message, have, sql)} yet (${ACTIVATION} adds it): not checked`);
      else say(false, `the FAILED-without-gates check: ${error.message}`);
    }
  }
  if (!a['dry-run-only'] && !haveGates.has('test_runs_latest')) console.log(`WAIT  test_runs_latest on the live rows: the deployed view has no failed_gates yet (${ACTIVATION} makes it): not checked`);
  else if (!a['dry-run-only']) {
    try {
      const [row] = await query(failedGatesSql(), { token, from: 'write' });
      say(Number(row.no_gates) === 0, `test_runs_latest on the live rows: ${Number(row.no_gates) ? `${row.no_gates} of ${row.n_failed} FAILED run(s) name no failed gate: ${row.runs}` : `every FAILED run written with the gate columns (${row.n_failed}) names its failed gates`}`);
    } catch (error) {
      say(false, `test_runs_latest on the live rows: ${error.message}`);
    }
  }
  if (!a['dry-run-only']) {
    if (collected) console.log(historyNote(collected));
    await checkRailgun({ sql, query: live, token, say, collected });
    await checkFreshness({ run: (q, params = null) => query(q, { token, params, from: 'write' }), say, days: a['stale-days'], collected });
    await checkPrSize({ sql, query: live, token, say });
    await checkRows({ names: Object.keys(sql).filter((n) => n.startsWith('v_')), query: live, token, say, collected, unmade: (message, name) => Boolean(pendingTable(message, [name])) });
    for (const view of Object.keys(DORA_COLUMNS)) {
      try {
        const got = (await query(doraSql(sql, view), { token, from: 'write' })).map((r) => doraRow(r, view));
        const ok = JSON.stringify(got) === JSON.stringify(DORA_WANT[view]);
        say(ok, `${view} on fixtures: ${ok ? "a train release, a cart, a hotfix after a release, a planned direct release after a train, a revert, a car of two PRs, a late review, a release with no production, one with none dated by its publication, and one live only on another project: every figure as its rule gives it, NULL where nothing was recorded" : `got ${JSON.stringify(got)}, want ${JSON.stringify(DORA_WANT[view])}`}`);
      } catch (error) {
        say(false, `${view} on fixtures: ${error.message}`);
      }
    }
    for (const view of Object.keys(AVAILABILITY_COLUMNS)) {
      try {
        const got = (await query(availabilitySql(sql, view), { token, from: 'write' })).map((r) => availabilityRow(r, view));
        const ok = JSON.stringify(got) === JSON.stringify(AVAILABILITY_WANT[view]);
        say(ok, `${view} on fixtures: ${ok ? "a single failure is no outage; an outage across midnight and a week's end is one, restored in the week it ended; an open one has no end, nor one the probe stopped in, and a gap cuts a run of failures in two (#2095); a period with no run is NULL, never 100%; each repository's runs are its own" : `got ${JSON.stringify(got)}, want ${JSON.stringify(AVAILABILITY_WANT[view])}`}`);
      } catch (error) {
        say(false, `${view} on fixtures: ${error.message}`);
      }
    }
    try {
      const got = (await query(flakySql(sql.test_files_flaky, sql.v_flaky_files), { token, from: 'write' })).map((r) => ({ path: r.path, flaky_commits: Number(r.flaky_commits), failed_runs: Number(r.failed_runs), passed_runs: Number(r.passed_runs) }));
      const ok = JSON.stringify(got) === JSON.stringify(FLAKY_CASE.want);
      say(ok, `flaky rule on fixtures: ${ok ? 'a and e count, b, c and d do not' : JSON.stringify(got)}`);
    } catch (error) {
      say(false, `flaky rule on fixtures: ${error.message}`);
    }
    for (const view of ['v_reviewer_stats', 'v_reviewer_daily']) {
      try {
        const got = (await query(reviewersSql(sql, view), { token, from: 'write' })).map((r) => reviewerRow(r, view));
        const [gotRows, wantRows] = [got, reviewersWant(view)].map(reviewerSorted);
        const ok = JSON.stringify(gotRows) === JSON.stringify(wantRows);
        say(ok, `${view} on fixtures: ${ok ? 'unique is real and nobody else brought it; no verdicts or nothing to divide by is NULL; a review belongs to the day it landed in ${zoneName()}; one series per model; a discount holds on its days only and never touches the list price' : `got ${JSON.stringify(gotRows)}, want ${JSON.stringify(wantRows)}`}`);
      } catch (error) {
        say(false, `${view} on fixtures: ${error.message}`);
      }
      try {
        const [row] = await query(reviewerInvariantsSql(view), { token, from: 'write' });
        const broken = ['unique_over_real', 'split_broken', 'quotient_of_nothing', 'effective_over_list'].filter((k) => Number(row[k]) > 0);
        say(broken.length === 0, `${view} on the live rows: ${broken.length ? broken.map((k) => `${row[k]} row(s) ${k.replaceAll('_', ' ')}`).join(', ') : `no row of ${row.n_rows} has more unique findings than real ones, a split that does not add up, or a quotient of nothing`}`);
      } catch (error) {
        say(false, `${view} on the live rows: ${error.message}`);
      }
    }
    try {
      const [runsSql, findingsSql] = latestSql(sql);
      const [wantRuns, wantFindings] = latestWant();
      const gotRuns = (await query(runsSql, { token, from: 'write' })).map((r) => latestRow(r, LATEST_RUN_COLUMNS));
      const gotFindings = (await query(findingsSql, { token, from: 'write' })).map((r) => latestRow(r, LATEST_FINDING_COLUMNS));
      const ok = JSON.stringify(gotRuns) === JSON.stringify(wantRuns) && JSON.stringify(gotFindings) === JSON.stringify(wantFindings);
      say(ok, `latest views on fixtures: ${ok ? "a car's rewrite keeps its newest; each train-level run is its own row, and a run from before #986 and the backfill's rewrite of it are one; DeepSeek's two harnesses on one commit are two reviews, each saying its harness (#1020)" : `got ${JSON.stringify([gotRuns, gotFindings])}, want ${JSON.stringify([wantRuns, wantFindings])}`}`);
    } catch (error) {
      say(false, `latest views on fixtures: ${error.message}`);
    }
    try {
      const got = (await query(trainsSql(sql.v_trains), { token, from: 'write' })).map(trainRow);
      const want = trainsWant();
      const ok = JSON.stringify(got) === JSON.stringify(want);
      say(ok, `trains on fixtures: ${ok ? "a train released once shows its release, its cars' Dev Time summed and their median Release Time, as timings() gives them; a train of per-car releases keeps its columns" : `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
    } catch (error) {
      say(false, `trains on fixtures: ${error.message}`);
    }
    for (const view of Object.keys(SYSTEM_VERSIONS_WANT)) {
      try {
        const got = (await query(rtVersionsSql(sql, view), { token, from: 'write' })).map((r) => rtVersionsRow(r, view));
        const ok = JSON.stringify(got) === JSON.stringify(SYSTEM_VERSIONS_WANT[view]);
        say(ok, `${view} on fixtures, two system versions: ${ok ? 'a car on the version most of its ride ran, one that ran on both marked mixed with both listed; a train across the change once, on the version most of its cars ran; each figure counted once, NULL where nothing was recorded' : `got ${JSON.stringify(got)}, want ${JSON.stringify(SYSTEM_VERSIONS_WANT[view])}`}`);
      } catch (error) {
        say(false, `${view} on fixtures, two system versions: ${error.message}`);
      }
    }
    for (const check of [checkTestScope, checkTestIdentity, checkCarIdentity, checkSizeEffect, checkCarStages, checkManualKinds, checkCoupling]) await check({ sql, run: (q) => query(q, { token, from: 'write' }), say });
    try {
      const got = (await query(trainStatesSql(sql.trains_latest), { token, from: 'write' })).map(trainStateOf);
      const want = trainStatesWant();
      const ok = JSON.stringify(got) === JSON.stringify(want);
      say(ok, `trains_latest on fixtures: ${ok ? "a train's state is the furthest it reached, a stale write after `arrived` moves nothing back, a forced move back starts again from there, as journal.mjs trainState reads it" : `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
    } catch (error) {
      say(false, `trains_latest on fixtures: ${error.message}`);
    }
    try {
      const got = (await query(trainsSql(sql.v_trains, TRAINS_RECORDED_CASE, { latestView: sql.trains_latest, columns: TRAIN_RECORDED_COLUMNS }), { token, from: 'write' })).map(trainRecordedRow);
      const want = trainsRecordedWant();
      const ok = JSON.stringify(got) === JSON.stringify(want);
      say(ok, `trains on fixtures, recorded and not: ${ok ? "a recorded train's state, version and name are its rows'; one not recorded is derived from its cars; a review of the whole train adds to its cost once" : `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
    } catch (error) {
      say(false, `trains on fixtures, recorded and not: ${error.message}`);
    }
    try {
      const [row] = await query(trainsUnchangedSql(sql.v_trains), { token, from: 'write' });
      const ok = trainsLiveVerdict(row, collected);
      say(ok, `v_trains on the live rows: ${ok === null ? `no train yet, no history: this installation began collecting on ${collected}` : ok ? `every train (${row.n_rows}) reads as it does with the journal taken away, and each has a state and where it came from` : `${row.differ} of ${row.n_rows} train(s) differ without the journal, ${row.bad_state} with no state`}`);
    } catch (error) {
      // The file's v_trains reads repo from the deployed views: until setup.sh --views, they have none.
      const column = pendingIn(error.message, have, sql);
      if (repoPending(error.message, keyed, haveRepo)) console.log(`WAIT  v_trains on the live rows: the deployed views have no repo column yet (${ACTIVATION} makes them): not checked`);
      else if (column) console.log(`WAIT  v_trains on the live rows: the deployed views have no ${column} yet (${ACTIVATION} makes them): not checked`);
      else say(false, `v_trains on the live rows: ${error.message}`);
    }
    try {
      const [row] = await query(trainsLatestInvariantsSql(haveRepo.has('trains_latest')), { token, from: 'write' });
      const broken = ['train_twice', 'no_state'].filter((k) => Number(row[k]) > 0);
      say(broken.length === 0, `trains_latest on the live rows: ${broken.length ? broken.map((k) => `${row[k]} row(s) ${k.replaceAll('_', ' ')}`).join(', ') : `one row per train (${row.n_rows}), each with its state`}`);
    } catch (error) {
      say(false, `trains_latest on the live rows: ${error.message}`);
    }
    try {
      const got = (await query(gateRunsSql(sql.gate_runs_latest), { token, from: 'write' })).map((r) => ({ run_id: String(r.run_id), recorded_at: String(r.recorded_at), verdict: String(r.verdict) }));
      const ok = JSON.stringify(got) === JSON.stringify(GATE_RUNS_CASE.want);
      say(ok, `gate_runs_latest on fixtures: ${ok ? 'a run written twice is one row, its newest write' : `got ${JSON.stringify(got)}, want ${JSON.stringify(GATE_RUNS_CASE.want)}`}`);
    } catch (error) {
      const pending = pendingTable(error.message, tables);
      if (pending) console.log(`WAIT  gate_runs_latest on fixtures: its table ${pending} is not created yet: not checked`);
      else say(false, `gate_runs_latest on fixtures: ${error.message}`);
    }
    try {
      const got = (await query(usageReadsSql(sql.usage_reads_latest), { token, from: 'write' })).map((r) => ({ read_id: String(r.read_id), recorded_at: String(r.recorded_at), usage_from: String(r.usage_from) }));
      const ok = JSON.stringify(got) === JSON.stringify(USAGE_READS_CASE.want);
      say(ok, `usage_reads_latest on fixtures: ${ok ? 'a read written twice is one row, its newest write' : `got ${JSON.stringify(got)}, want ${JSON.stringify(USAGE_READS_CASE.want)}`}`);
    } catch (error) {
      const pending = pendingTable(error.message, tables);
      if (pending) console.log(`WAIT  usage_reads_latest on fixtures: its table ${pending} is not created yet: not checked`);
      else say(false, `usage_reads_latest on fixtures: ${error.message}`);
    }
    try {
      await dryRun(gateSql([9001]), { token, from: 'write' });
      say(true, 'journal-check: a gate GO paired with its lease_released plans against gate_runs_latest and train_events_latest');
    } catch (error) {
      const pending = pendingTable(error.message, tables);
      if (pending) console.log(`WAIT  journal-check's gate pairing: ${pending} is not created yet: not checked`);
      else say(false, `journal-check's gate pairing: ${error.message}`);
    }
    try {
      const got = (await query(costsSql(sql.v_costs), { token, from: 'write' })).map(costRow);
      const ok = JSON.stringify(got) === JSON.stringify(COSTS_CASE.want);
      say(ok, `v_costs on fixtures: ${ok ? "a review of the whole train with no PR is its train's once, dated by its run; a PR's is its car's, as before" : `got ${JSON.stringify(got)}, want ${JSON.stringify(COSTS_CASE.want)}`}`);
    } catch (error) {
      say(false, `v_costs on fixtures: ${error.message}`);
    }
    try {
      const got = (await query(computeCostsSql(sql.v_compute_costs), { token, from: 'write' })).map(computeRow);
      const ok = JSON.stringify(got) === JSON.stringify(COMPUTE_WANT);
      say(ok, `v_compute_costs on fixtures: ${ok ? "a run is its car's and its car's train's, a release PR's run its train's own, never by version; a run with no price is counted and never priced; coverage builds apart; one row per branch with no PR" : `got ${JSON.stringify(got)}, want ${JSON.stringify(COMPUTE_WANT)}`}`);
    } catch (error) {
      say(false, `v_compute_costs on fixtures: ${error.message}`);
    }
    try {
      const got = (await query(reviewersSql(sql, 'v_reviewer_stats', REVIEWERS_CASE, ['series', 'reviews', 'cars']), { token, from: 'write' }))
        .filter((r) => Number(r.train_issue) === 9007)
        .map((r) => [String(r.series), Number(r.reviews), Number(r.cars)])
        .sort((a, b) => (a[0] < b[0] ? -1 : 1));
      const ok = JSON.stringify(got) === JSON.stringify(WHOLE_TRAIN_WANT);
      say(ok, `v_reviewer_stats on fixtures, a review of the whole train: ${ok ? 'one review each and no car' : `got ${JSON.stringify(got)}, want ${JSON.stringify(WHOLE_TRAIN_WANT)}`}`);
    } catch (error) {
      say(false, `v_reviewer_stats on fixtures, a review of the whole train: ${error.message}`);
    }
    try {
      const got = (await query(reviewersSql(sql, 'v_reviewer_stats', REVIEWERS_CASE, BILLING_COLUMNS), { token, from: 'write' })).filter((r) => r.train_issue == null || Number(r.train_issue) === 9010).map(billingRow);
      const ok = JSON.stringify(got) === JSON.stringify(BILLING_WANT);
      say(ok, `v_reviewer_stats on fixtures, billings: ${ok ? "each billing's cost apart and the fallbacks counted; a grill and an ad-hoc review their own series" : `got ${JSON.stringify(got)}, want ${JSON.stringify(BILLING_WANT)}`}`);
    } catch (error) {
      say(false, `v_reviewer_stats on fixtures, billings: ${error.message}`);
    }
    try {
      const got = (await query(scorecardSql(sql.v_train_scorecard), { token, from: 'write' })).map(scorecardRow);
      const diff = scorecardDiff(got, scorecardWant());
      say(diff.length === 0, `scorecard on fixtures: ${diff.length ? diff.slice(0, 12).join('; ') : 'a train with every figure, one with none, one worse than the one before it and a running one; no data is NULL and never 0, a tool that found nothing is 0; each mark compares with the last train that has the figure'}`);
    } catch (error) {
      say(false, `scorecard on fixtures: ${error.message}`);
    }
    try {
      const got = (await query(scorecardSql(sql.v_train_scorecard, SCORECARD_RELEASED_CASE), { token, from: 'write' })).map(scorecardRow);
      const diff = scorecardDiff(got, scorecardReleasedWant());
      say(diff.length === 0, `scorecard on fixtures, a released train: ${diff.length ? diff.slice(0, 12).join('; ') : "with no release run in the store it has no static figure, never a car's queue run; a train not released yet takes the queue's"}`);
    } catch (error) {
      say(false, `scorecard on fixtures, a released train: ${error.message}`);
    }
    try {
      const got = (await query(scorecardSql(sql.v_train_scorecard, SCORECARD_STATES_CASE, SCORECARD_STATE_COLUMNS), { token, from: 'write' })).map(scorecardStateRow);
      const diff = scorecardStatesDiff(got);
      say(diff.length === 0, `scorecard on fixtures, the four states (#1088): ${diff.length ? diff.slice(0, 12).join('; ') : 'not run with its reason, off by policy after #479, incomplete naming the unread brief, the nightly on main after the release as the coverage fallback, known issues filed and fixed counted once'}`);
    } catch (error) {
      say(false, `scorecard on fixtures, the four states (#1088): ${error.message}`);
    }
    const first = config().repo;
    try {
      const rows = await query(scorecardSql(sql.v_train_scorecard, doubled(SCORECARD_STATES_CASE, { keep: ['policy'] }), [...SCORECARD_STATE_COLUMNS, 'repo']), { token, from: 'write' });
      const diff = [...scorecardStatesDiff(ofRepo(rows, first).map(scorecardStateRow)), ...scorecardStatesDiff(ofRepo(rows, SECOND_REPO).map(scorecardStateRow), scorecardStatesUnruled()).map((d) => `${SECOND_REPO} ${d}`)];
      say(diff.length === 0, `scorecard on fixtures, a repository with no rulings (#1986): ${diff.length ? diff.slice(0, 12).join('; ') : 'each repository judged by its own rulings alone: with none, every train is there and nothing is off by policy, not there yet or released before the mark'}`);
    } catch (error) {
      say(false, `scorecard on fixtures, a repository with no rulings (#1986): ${error.message}`);
    }
    try {
      const got = (await query(latestRepoSql(sql.cars_latest), { token, from: 'write' })).map((r) => [String(r.repo), String(r.title)]);
      const want = latestRepoWant(first);
      const ok = JSON.stringify(got) === JSON.stringify(want);
      say(ok, `cars_latest on fixtures, two repositories: ${ok ? "one PR number is a car in each; a row with no repo is the first deployment's, its newest kept" : `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
    } catch (error) {
      say(false, `cars_latest on fixtures, two repositories: ${error.message}`);
    }
    await checkLatestCap({ sql, query: live, token, say });
    await checkLatestRepair({ sql, query: live, token, say });
    try {
      // The second's copy a minute later: a join that took the other repository's merge or Done shows in the times.
      const shift = { shiftMs: 60_000 };
      const rows = await query(trainsSql(sql.v_trains, doubled(TRAINS_CASE, shift), { columns: [...TRAIN_COLUMNS, 'repo'] }), { token, from: 'write' });
      const wants = { [first]: trainsWant(), [SECOND_REPO]: trainsWant(secondOf(TRAINS_CASE, shift)) };
      const ok = Object.entries(wants).every(([repo, want]) => JSON.stringify(ofRepo(rows, repo).map(trainRow)) === JSON.stringify(want));
      say(ok, `v_trains on fixtures, two repositories: ${ok ? "the same trains in a second repository, a minute later, read in each exactly as alone: no car's moments are the other repository's" : JSON.stringify(rows.slice(0, 4))}`);
    } catch (error) {
      say(false, `v_trains on fixtures, two repositories: ${error.message}`);
    }
    for (const view of ['v_reviewer_stats', 'v_reviewer_daily']) {
      try {
        const rows = await query(reviewersSql(sql, view, doubled(REVIEWERS_CASE, { keep: ['discounts'] }), [...REVIEWER_COLUMNS, 'repo']), { token, from: 'write' });
        const ok = [first, SECOND_REPO].every((repo) => JSON.stringify(reviewerSorted(ofRepo(rows, repo).map((r) => reviewerRow(r, view)))) === JSON.stringify(reviewerSorted(reviewersWant(view))));
        say(ok, `${view} on fixtures, two repositories: ${ok ? 'the same reviews in a second repository read in each exactly as alone' : JSON.stringify(rows.slice(0, 4))}`);
      } catch (error) {
        say(false, `${view} on fixtures, two repositories: ${error.message}`);
      }
    }
    try {
      // A finding unique in its own repository stays so beside the other's finding at its place (crossReviewCases).
      const cross = crossReviewCases();
      const read = async (c) => (await query(reviewersSql(sql, 'v_reviewer_stats', c, [...REVIEWER_COLUMNS, 'repo']), { token, from: 'write' })).map((r) => ({ ...reviewerRow(r, 'v_reviewer_stats'), repo: String(r.repo) }));
      const [alone1, alone2, together] = [await read(cross.first), await read(cross.second), await read(cross.together)];
      const same = (a, b) => JSON.stringify(reviewerSorted(a)) === JSON.stringify(reviewerSorted(b));
      const sonnet = ofRepo(alone1, first).find((r) => String(r.series).startsWith('sonnet'));
      const ok = Number(sonnet?.unique_real) === 1 && same(ofRepo(together, first), ofRepo(alone1, first)) && same(ofRepo(together, SECOND_REPO), ofRepo(alone2, SECOND_REPO));
      say(ok, `v_reviewer_stats on fixtures, a finding at the other repository's place: ${ok ? 'unique in its own repository, as alone; no finding of one repository is matched with the other' : JSON.stringify({ alone1, alone2, together })}`);
    } catch (error) {
      say(false, `v_reviewer_stats on fixtures, a finding at the other repository's place: ${error.message}`);
    }
    try {
      const rows = await query(scorecardSql(sql.v_train_scorecard, doubled(SCORECARD_CASE), [...SCORECARD_COLUMNS, 'repo']), { token, from: 'write' });
      const diff = [first, SECOND_REPO].flatMap((repo) => scorecardDiff(ofRepo(rows, repo).map(scorecardRow), scorecardWant()).map((d) => `${repo} ${d}`));
      say(diff.length === 0, `scorecard on fixtures, two repositories: ${diff.length ? diff.slice(0, 12).join('; ') : "the same trains in a second repository read in each exactly as alone: each marked against its own repository's train before it"}`);
    } catch (error) {
      say(false, `scorecard on fixtures, two repositories: ${error.message}`);
    }
    try {
      const [row] = await query(scorecardInvariantsSql(haveRepo.has('v_train_scorecard')), { token, from: 'write' });
      const broken = ['train_twice', 'static_without_run', 'crap_without_run', 'mark_without_figure'].filter((k) => Number(row[k]) > 0);
      say(broken.length === 0, `v_train_scorecard on the live rows: ${broken.length ? broken.map((k) => `${row[k]} row(s) ${k.replaceAll('_', ' ')}`).join(', ') : `one row per train (${row.n_rows}), no static figure without its run, no mark without its figure`}`);
    } catch (error) {
      say(false, `v_train_scorecard on the live rows: ${error.message}`);
    }
  }
  const quiet = `${none ? ` (${none} with no history before ${collected})` : ''}; ${queries.planned} of ${queries.total} registered queries dry-run`;
  console.log(failed ? `\n${failed} check(s) failed${quiet}` : held ? `\n${held} check(s) could not ask BigQuery: nothing passes unchecked${quiet}` : `\nall checks passed${quiet}`);
  process.exitCode = failed ? 1 : held ? 2 : 0;
}
