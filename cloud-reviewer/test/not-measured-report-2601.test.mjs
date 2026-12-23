// Imported first: the made-up names and this file's own HOME, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { postedData, renderCar, renderTrain } from '../car-report.mjs';
import { findingsOf } from '../lib/report-findings.mjs';

const HEAD = '1'.repeat(40);
const WHY = 'no tool: no baselines (RT_STATIC_BASELINES=none)';
const RUN = { commit: HEAD.slice(0, 7), run: '2026_x_1111111_ff', verdict: 'PASSED', tests: { passed: 10, total: 10 }, files: { failed: 0, total: 2 }, lint: { errors: 0, warnings: 0 }, seconds: 10, wallSeconds: 20, costUsd: 0.1, report: null };
const NOTHING = { ...RUN, tests: { total: null, passed: null, failed: null, skipped: null, counted: false }, staticAnalysis: { verdict: 'NOT MEASURED', line: WHY, tools: [] } };
const sonnet = { kind: 'claude-review', model: 'claude-sonnet-5-5', effort: 'high', head: HEAD, gate: 'PASS (no findings)', kept: [], dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 60, costUsd: 0.2 };
const car = (pr, tests) => renderCar({ pr, head: HEAD, tests, sonnet, rows: findingsOf({ sonnet }), version: null });
const testsOf = (body) => body.split('\n').find((l) => l.startsWith('**Tests '));

// protects: [2601-c3e60d] a car report or a train report that reads as measured where a run measured nothing
test('[2601-c3e60d] the reports name a run whose static analysis was not measured, and a count nobody took', () => {
  const [quiet, measured] = [car(7, NOTHING), car(8, { ...RUN, staticAnalysis: { verdict: 'PASSED', line: '3 ran', tools: [] } })];
  assert.ok(testsOf(quiet).includes(` · static analysis not measured: ${WHY} · `), testsOf(quiet));
  assert.match(testsOf(quiet), /PASSED · test count unknown · /);
  assert.doesNotMatch(testsOf(measured), /not measured|count unknown/);
  assert.match(testsOf(measured), / · 10\/10 tests · /);

  const train = (...bodies) => testsOf(renderTrain(bodies.map(postedData)));
  assert.match(train(quiet, measured), /2 of 2 cars' last runs passed · static analysis not measured on 1 \(#7\) · /);
  assert.doesNotMatch(train(measured), /not measured/);
});
