import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { cacheRecord, normalise } from '../ci-status.mjs';
import { carLastRun, skipIfPassed } from '../../train/queue-skip.mjs';

const HEAD = 'a'.repeat(40);

async function skip(record, lanesRun) {
  const lines = [];
  const lastRun = (branch) => carLastRun(branch, {
    cacheFile: 'fixture', readCache: () => record, queryImpl: async () => [], token: () => 'fixture', lanesRun: () => lanesRun,
  });
  const result = await skipIfPassed({
    sh: (_cmd, args) => args[0] === 'branch' ? 'fix/9-car\n' : `${HEAD}\n`,
    target: 'train/0.8.10', head: HEAD, carHead: HEAD, lastRun, pr: 9,
    log: (line) => lines.push(line), recordImpl: async () => {},
  });
  return { result, lines };
}

// protects: [2742-cad25a] a passed cloud run losing all static results being reused as complete (unit)
test('[2742-cad25a] missing staticAnalysis forces another run and explains why', async () => {
  const lost = { run: 'r1', commit: HEAD, verdict: 'PASSED', exit: 0 };
  const { result, lines } = await skip(lost, true);
  assert.equal(result, null, 'an overall pass does not prove that semgrep ran');
  assert.match(lines.join('\n'), /not reused.*static/i);
  assert.equal((await skip({ ...lost, staticAnalysis: { tools: [] } }, true)).result?.run, 'r1');
});

test('[2742-cad25a] the code host own run remains reusable without a staticAnalysis record', async () => {
  const reading = normalise([{ name: 'test', sha: HEAD, state: 'passed', conclusion: 'success', url: 'https://ci.example/test' }], HEAD, ['test']);
  const record = cacheRecord(reading, 'fix/9-car', { host: 'github', at: new Date('2026-12-25T10:00:00Z'), suffix: 'fixture' });
  assert.equal(record.staticAnalysis, undefined);
  const { result } = await skip(record, true);
  assert.equal(result?.run, record.run);
});
