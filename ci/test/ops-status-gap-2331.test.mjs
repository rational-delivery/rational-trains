import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { refreshQuick } from '../../train/ops/core/refresh.mjs';

const NOW = Date.parse('2026-12-24T12:00:00Z');
const at = new Date(NOW).toISOString();
const good = (trains) => ({ ok: true, data: { status: { trains } }, ms: 1 });
const FAILED = { ok: false, error: 'timeout after 30 s', ms: 1 };
const train = (n, state, car) => ({ train: n, state, cars: [{ car: n * 10 + 1, state: car }] });
const BEFORE = good([train(7, 'running', 'In Progress'), train(8, 'arrived', 'Done'), train(9, 'draft', 'Ready')]);
const AFTER = good([train(7, 'running', 'Done'), train(9, 'draft', 'Ready')]);
const PREV = { fetched_at: at, heavy_at: at, health_at: at, calls: { status: BEFORE, board: { ok: true, data: { trains: [] } }, train_quality: { 7: {} } } };

/** Each status answer read in turn, every record kept as the server keeps it, through JSON. */
async function readsOf(prev, answers) {
  const reads = [];
  let record = prev;
  for (const status of answers) {
    const callTool = async (name) => (name === 'status' ? status : { ok: true, data: {}, ms: 1 });
    const log = [];
    record = JSON.parse(JSON.stringify(await refreshQuick(callTool, record, { now: NOW + 1000, log: (l) => log.push(l) })));
    reads.push({ changed: record.changed, due: record.heavy_due?.trains ?? null, plan: log.at(-1), carried: 'status_seen' in record });
  }
  return reads;
}

const MOVED = { changed: [7, 8], due: [7, 8], plan: 'heavy: trains 7,8 (moved: #7 #8)', carried: false };
const QUIET = { changed: [], due: null, plan: 'heavy: nothing due (nothing moved)', carried: true };

// protects: a train that moved or closed while the status read failed waiting for the next full read (unit)
test('[2331-4ec3f7] the first good status after a failed one names the trains that moved meanwhile, once', async () => {
  assert.deepEqual(await readsOf(PREV, [FAILED, AFTER, AFTER]), [QUIET, MOVED, { ...QUIET, carried: false }]);
});

// protects: the last good status lost at the second failed read in a row (unit)
test('[2331-1023c7] two failed status reads in a row still compare the next good one against the last good one', async () => {
  assert.deepEqual(await readsOf(PREV, [FAILED, FAILED, AFTER]), [QUIET, QUIET, MOVED]);
});

// protects: a first read, good or failed, counting every train as moved (unit)
test('[2331-245caa] with no earlier good status nothing moves, on a good read, a failed one or the good one after it', async () => {
  const changed = async (answers) => (await readsOf(null, answers)).map((r) => [r.changed, r.carried]);
  assert.deepEqual(await changed([AFTER]), [[[], false]]);
  assert.deepEqual(await changed([FAILED, AFTER]), [[[], false], [[], false]]);
});
