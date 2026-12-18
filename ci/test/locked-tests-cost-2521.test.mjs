import { test } from 'node:test';
import assert from 'node:assert/strict';

import { figuresOf, journalCost } from '../../train/locked-tests.mjs';

const spent = (cost) => ({ seconds: 3, cost, tokens: { input: 1, cached: 0, output: 2 }, billing: 'subscription' });
const places = (n) => (String(n).split('.')[1] ?? '').length;

// protects: a cost with float noise refused by the journal's NUMERIC, leaving a lock, none, revision or flag row unrecorded
test('every cost the locked-test step writes fits NUMERIC\'s nine places', () => {
  for (const [noisy, want] of [[0.54168630000000006, 0.5416863], [0.49191159999999995, 0.4919116], [1.0000000004, 1], [0.42, 0.42]]) {
    const row = figuresOf(spent(noisy));
    assert.equal(row.cost_usd, want);
    assert.ok(places(row.cost_usd) <= 9, `${row.cost_usd} has more than nine places`);
  }
  assert.equal(figuresOf(spent(null)).cost_usd, null);
  assert.equal(journalCost(null), null);
});
