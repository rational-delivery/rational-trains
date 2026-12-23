// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { summarise, summaryLines } from '../report.mjs';
import { runRow } from '../../quality/testRuns.mjs';
import { testsLine } from '../../cloud-reviewer/lib/report-tests.mjs';

const runDir = (suiteOutput) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1635-'));
  fs.writeFileSync(path.join(dir, 'vitest.txt'), suiteOutput);
  fs.writeFileSync(path.join(dir, 'lint.txt'), '');
  for (const l of ['reviewer', 'ci', 'services']) fs.writeFileSync(path.join(dir, `${l}.txt`), 'ℹ tests 3\nℹ pass 3\nℹ fail 0\n');
  return dir;
};
const green = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', RUN_SECONDS: '100', RUN_DIR: 'run-1' };
const nodeTest = { SUITE_COMMAND: 'test', SUITE_REPORT: 'none' };
const options = { baselineDir: fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1635-baseline-')), changed: null, release: false, typingContext: null };
const judge = (output, env = {}) => summarise(runDir(output), { ...green, ...nodeTest, ...env }, options);
const NODE_SUMMARY = '✔ sums by key (1.2ms)\nℹ tests 8\nℹ suites 0\nℹ pass 8\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 41\n';
const carLine = (s) => testsLine({ tests: { ...s, exit: 0, seconds: 60, wallSeconds: 90 }, stale: null, head: 'abc1234', source: null });

// protects: [1635-c0c860] a node --test main suite with RT_TEST_REPORT=none is counted from its own summary lines
test('[1635-c0c860] the suite\'s node --test summary is its count in summary.json', () => {
  const s = judge(NODE_SUMMARY);
  assert.deepEqual(s.tests, { total: 8, passed: 8, failed: 0, skipped: 0, from: 'suite' });
  assert.equal(s.verdict, 'PASSED');
  assert.match(summaryLines(s).join('\n'), /tests: 8\/8 passed, 0 failed, from its node --test summary/);
  const row = runRow(s, { runId: 'run-1', exitCode: 0 });
  assert.deepEqual([row.tests_total, row.tests_passed, row.tests_failed], [8, 8, 0]);

  const failing = judge('ℹ tests 3\nℹ pass 1\nℹ fail 1\nℹ cancelled 1\n', { VITEST_STATUS: '1' });
  assert.deepEqual(failing.tests, { total: 3, passed: 1, failed: 2, skipped: 0, from: 'suite' });
  assert.equal(failing.verdict, 'FAILED');
});

// protects: [1635-3bde36] the car report shows the counted suite as N/N tests
test('[1635-3bde36] the car report line shows the real count', () => {
  const line = carLine(judge(NODE_SUMMARY));
  assert.match(line, / · 8\/8 tests · /);
  assert.doesNotMatch(line, /0\/0 tests|count unknown/);
});

// protects: [1635-9122da] a run that printed no count says so, never 0/0
test('[1635-9122da] a suite with no summary says the count is unknown, never 0/0', () => {
  const s = judge('> node --test\nok\n');
  assert.equal(s.tests.from, undefined);
  const line = carLine(s);
  assert.match(line, / · test count unknown · /);
  assert.doesNotMatch(line, /0\/0 tests/);
  assert.match(carLine({ ...s, retried: 2 }), /test count unknown, 2 retried/);
  assert.match(summaryLines(s).join('\n'), /tests: count unknown \(RT_TEST_REPORT=none\)/);
});
