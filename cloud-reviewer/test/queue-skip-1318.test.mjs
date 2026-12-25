import { test } from 'node:test';
import assert from 'node:assert/strict';

import { carLastRun, passedBefore } from '../../train/queue-skip.mjs';

const HEAD = 'abcdef0123456789abcdef0123456789abcdef01';
const sh = (cmd, args) => (args[0] === 'branch' ? 'feat/9-car\n' : `${HEAD}\n`);
const skip = (lastRun) => passedBefore({ sh, target: 'train/0.5.x', head: HEAD, carHead: HEAD, lastRun });

test('L18 a run whose system lanes ran affected is never skipped; an affected Vitest scope alone still is', async () => {
  // protects: #1229's full queue run into the train branch after a car's narrowed system lanes
  const cached = (selection) => ({ run: '2026-10-27T10-00-00Z_feat-9-car_abcdef01_bbbbbb', commit: 'abcdef01', verdict: 'PASSED', exit: 0, selection, staticAnalysis: { tools: [] } });
  const fromCache = (selection) => (branch) => carLastRun(branch, { queryImpl: async () => [], token: () => 't', readCache: () => cached(selection) });
  const lanes = { scope: 'affected', reason: 'covering tests', total: 300, reviewer: 2, ci: 3 };
  assert.equal(await skip(fromCache({ scope: 'full', reason: 'no app', lanes })), null, "the cache's lanes affected");
  assert.equal((await skip(fromCache({ scope: 'affected', reason: 'related', lanes: { scope: 'full', reason: 'doubt' } })))?.commit, 'abcdef01');
  assert.equal((await skip(fromCache({ scope: 'affected', reason: 'related' })))?.commit, 'abcdef01');
  const row = { run_id: '2026-10-27T10-00-00Z_x', commit: 'abcdef01', verdict: 'PASSED', exit_code: 0, dirty: false, coverage_build: false, scope: 'affected' };
  const fromJournal = (lanesRun) => (branch) => carLastRun(branch, { queryImpl: async () => [row], token: () => 't', readCache: () => ({ run: row.run_id, staticAnalysis: { tools: [] } }), lanesRun });
  assert.equal(await skip(fromJournal(() => true)), null, "the journal's affected row where the system's lanes run");
  assert.equal((await skip(fromJournal(() => false)))?.commit, 'abcdef01', 'a product that skips them: Vitest alone was affected');
});
