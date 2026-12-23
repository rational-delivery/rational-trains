// The Factory Center's money and usage figures on its fixture: an unknown value stays unknown, never 0 or low (#1370).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import '../../lib/test-names.mjs';
import { allViews, trainDetail } from '../../train/ops/core/model.mjs';
import { qualityTrends, qualityView } from '../../train/ops/core/quality.mjs';

const raw = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/ops/raw.json'), 'utf8'));
const ARRIVED = 9102;
const carsOf = (/** @type {any} */ r) => r.calls.board.data.trains.find((/** @type {any} */ t) => t.train === ARRIVED);

// protects: C2 and C3, an unknown price is never $0 in a train's API total or a reviewer's cost per real finding
test('an unknown price stays unknown: the API total over the cars that have one, cost per real finding over priced rows', () => {
  const r = structuredClone(raw);
  carsOf(r).cars = [{ car: 1, values: { 'Cost (USD)': 2, 'API price (USD)': null } }];
  assert.deepEqual(trainDetail(r, ARRIVED).cost, { to_pay: { usd: null, known: 0, unknown: 1 }, reviews_tests: { usd: 2, known: 1, unknown: 0 }, api: { usd: null, known: 0, unknown: 1 }, missing: [], priced: 0, of: 1 });
  carsOf(r).cars.push({ car: 2, values: { 'Cost (USD)': 1, 'API price (USD)': 3 } });
  assert.deepEqual(trainDetail(r, ARRIVED).cost.api, { usd: 3, known: 1, unknown: 1 });
  r.calls.review_yield.data.reviewers = [
    { train_issue: 1, reviewer: 'sonnet', reviews: 1, verified_real: 1, verified_false: 0, cost_usd: 2, cost_unknown: 0 },
    { train_issue: 2, reviewer: 'sonnet', reviews: 3, verified_real: 4, verified_false: 0, cost_usd: null, cost_unknown: 3 },
    { train_issue: 3, reviewer: 'kimi', reviews: 1, verified_real: 2, verified_false: 0, cost_usd: null },
    { train_issue: 4, reviewer: 'sonnet', reviews: 3, verified_real: 6, verified_false: 0, cost_usd: 2, cost_unknown: 1 },
    { train_issue: 5, reviewer: 'sonnet', reviews: 2, verified_real: 1, verified_false: 0, cost_usd: 4, cost_unknown: 0, verdicts_unknown: 1 },
  ];
  const [sonnet, kimi] = qualityView(r).reviewers;
  assert.deepEqual([sonnet.real, sonnet.cost, sonnet.cost_unknown, sonnet.per_real], [12, 8, 4, 2], 'a partly priced or partly verdicted row is out of the quotient');
  assert.deepEqual([kimi.cost, kimi.cost_unknown, kimi.per_real], [null, 1, null]);
});

// protects: L3, the API price per car divides by the cars that worked and have one
test('API price per car: a no-PR car is outside it, a car with no API price makes the point partial', () => {
  const r = structuredClone(raw);
  r.calls.status.data.status.trains.find((/** @type {any} */ t) => t.train === ARRIVED).kind = 'standard';
  carsOf(r).cars = [
    { car: 1, values: { 'Cost (USD)': 1, 'API price (USD)': 4 } },
    { car: 2, values: { 'Cost (USD)': 1, 'API price (USD)': null } },
    { car: 3, values: { 'Cost (USD)': null, 'API price (USD)': 6 }, why: { 'Cost (USD)': 'a car with no PR in this train' } },
  ];
  const p = qualityTrends(r).find((s) => s.key === 'api_per_car').points.find((x) => x.n === ARRIVED);
  assert.deepEqual([p.v, p.priced], [4, '1/2']);
  assert.match(p.partial, /^1 of 2 cars have no price/);
});

// protects: L21, a reading from before its window's reset never shows the window low
test('usage: a window whose reset is past is unknown, never below its reserve', () => {
  const s = structuredClone(raw);
  Object.assign(s.calls.status.data.status.machine.windows.five_hour, { left: 5, resets_at: '2026-11-17T11:59:00.000Z' });
  const { five, week } = allViews(s).usage;
  assert.deepEqual([five.left_pct, five.left_why, five.below_reserve, week.left_pct], [null, 'reset since', false, 40]);
});
