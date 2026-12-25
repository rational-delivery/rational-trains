import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BASELINE_DIRS, ROOT } from '../../ci/static/ratchet.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { check, coverageCache, crapGate } from '../../train/queue-crap.mjs';

const HEAD = 'a'.repeat(40);
const CAR = 'fix/2342-coverage';
const TRAIN = 'train/0.8.10';
const RULE = 'crap-over-30';
const FN = { name: 'unchangedRoute', namespace: 'lib.calc', file: 'lib/calc.mjs', line: 7, crap: 839 };
const BASE = { run: 'baseline-coverage', commit: 'b'.repeat(7), uncovered: 1, list: [] };
const record = (run, { files = 455, uncovered = 56, failed = true, slack = false } = {}) => ({
  run, commit: HEAD, coverageBuild: true, exit: 0,
  staticAnalysis: { tools: [{
    tool: 'crapper', state: 'ok', mode: 'enforce', failed, metrics: { files, files_uncovered: uncovered },
    increases: failed ? [{ rule: RULE, count: 879, baseline: 199 }] : [],
    lowerable: slack ? [{ rule: RULE, count: 198, baseline: 199 }] : [], functions: failed ? [FN] : [],
  }] },
});

function gate({ before = null, builds = [], base = BASE, build = true, release = false } = {}) {
  const calls = [];
  const lines = [];
  const sh = (cmd, args) => {
    assert.equal(cmd, `${systemPrefix()}ci/cloud-test.sh`);
    assert.deepEqual(args, ['--coverage', 'release-queue']);
    calls.push([cmd, ...args]);
    assert.ok(calls.length <= builds.length, 'the queue must stop after the supplied coverage builds');
    return '';
  };
  const readCache = (file) => {
    assert.equal(file, coverageCache(CAR));
    return calls.length ? builds[calls.length - 1] : before;
  };
  return { calls, lines, run: () => crapGate({ sh, head: HEAD, branch: CAR, base, build, release, readCache, log: (line) => lines.push(line) }) };
}

function incomplete(error, uncovered = 56, files = 455, base = BASE) {
  assert.match(error.message, /an incomplete coverage build/);
  assert.ok(error.message.includes(`${uncovered} of ${files} measured files have no coverage`), error.message);
  assert.ok(error.message.includes(`against ${base.uncovered} in the baseline's build ${base.run}`), error.message);
  assert.match(error.message, /take it again/);
  assert.doesNotMatch(error.message, /unchangedRoute|lib\.calc|lib\/calc\.mjs|new over 30|above its baseline|below its baseline/);
  return true;
}

// protects: incomplete LCOV blaming unchanged functions for excess CRAP instead of asking for a fresh coverage build (unit)
test('[2342-7b5619] incomplete coverage is refused before CRAP counts and names no function', () => {
  const g = gate({ before: record('partial'), build: false });
  assert.throws(g.run, (error) => {
    incomplete(error);
    assert.ok(error.message.includes(`${systemPrefix()}ci/cloud-test.sh --coverage`), error.message);
    return true;
  });
  assert.equal(g.calls.length, 0);
});

// protects: a partial run allowed through because its CRAP count passes or is below the release baseline (unit)
test('[2342-7b5619] even passing counts and release slack cannot hide an incomplete build', () => {
  for (const release of [false, true]) {
    const g = gate({ before: record('partial-but-low', { failed: false, slack: true }), build: false, release });
    assert.throws(g.run, (error) => incomplete(error));
  }
});

// protects: the margin using the smaller allowance, an absolute cutoff, or rounding two percent up to another whole file (unit)
test('[2342-7b5619] the margin is the larger of five files and two percent of measured files, above the baseline count', async (t) => {
  for (const [files, old, edge] of [[100, 3, 8], [455, 1, 10], [1000, 7, 27], [455, 50, 59]]) {
    await t.test(`[2342-7b5619] ${files} measured, ${old} baseline uncovered`, () => {
      const base = { ...BASE, uncovered: old };
      const at = gate({ before: record('within-margin', { files, uncovered: edge, failed: false }), base, build: false });
      assert.equal(at.run(), 'within-margin');
      const above = gate({ before: record('outside-margin', { files, uncovered: edge + 1, failed: false }), base, build: false });
      assert.throws(above.run, (error) => incomplete(error, edge + 1, files, base));
    });
  }
});

// protects: the incomplete-build guard swallowing a genuine CRAP excess from coverage inside the margin (unit)
test('[2342-7b5619] a complete-enough build is still judged by its CRAP counts', () => {
  const g = gate({ before: record('real-excess', { uncovered: 10 }), build: false });
  assert.throws(g.run, (error) => {
    assert.match(error.message, /crap-over-30 879 > 199/);
    assert.match(error.message, /lib\.calc\/unchangedRoute/);
    assert.doesNotMatch(error.message, /incomplete coverage build/);
    return true;
  });
});

// protects: a legacy baseline treated as having zero uncovered files, or silently skipping the new check (unit)
test('[2342-51a3cd] a baseline without an uncovered count skips completeness explicitly and still checks CRAP', () => {
  const { uncovered: _old, ...base } = BASE;
  const g = gate({ before: record('legacy-pass', { failed: false }), base, build: false });
  assert.equal(g.run(), 'legacy-pass');
  const message = g.lines.join('\n');
  assert.match(message, /uncovered|completeness/i);
  assert.match(message, /not checked|no |without |unknown|unavailable|predates|missing/i);
  const over = gate({ before: record('legacy-excess'), base, build: false });
  assert.throws(over.run, /crap-over-30 879 > 199/);
});

// protects: the queue holding its first incomplete build without taking the one permitted replacement (unit)
test('[2342-8493ff] the queue retries its own incomplete build once and accepts complete coverage', () => {
  const g = gate({ builds: [record('partial-1'), record('complete-2', { uncovered: 1, failed: false })] });
  assert.equal(g.run(), 'complete-2');
  assert.equal(g.calls.length, 2);
});

// protects: repeated incomplete builds either retried forever or reported as a function excess (unit)
test('[2342-8493ff] a second incomplete build holds as incomplete with no function blamed', () => {
  const g = gate({ builds: [record('partial-1'), record('partial-2')] });
  assert.throws(g.run, (error) => incomplete(error));
  assert.equal(g.calls.length, 2);
});

// protects: a cached incomplete build consuming the retry allowed for a build the queue itself takes (unit)
test('[2342-8493ff] an incomplete cached build still permits two fresh attempts', () => {
  const g = gate({ before: record('cached-partial'), builds: [record('partial-1'), record('complete-2', { uncovered: 1, failed: false })] });
  assert.equal(g.run(), 'complete-2');
  assert.equal(g.calls.length, 2);
});

// protects: retrying a complete build's real function excess as though it were a missing coverage lane (unit)
test('[2342-8493ff] a fresh complete build with real excess is refused without a retry', () => {
  const g = gate({ builds: [record('real-excess', { uncovered: 1 })] });
  assert.throws(g.run, /crap-over-30 879 > 199/);
  assert.equal(g.calls.length, 1);
});

// protects: 0b naming unchanged functions and prescribing a fix car for coverage that must simply be taken again (integration)
test('[2342-7b5619] 0b reports incomplete coverage with its train-worktree rerun command', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'closeout-completeness-2342-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, path.relative(ROOT, BASELINE_DIRS.at(-1)));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'crapper.json'), JSON.stringify({ tool: 'crapper', mode: 'enforce', rules: { [RULE]: 199 }, functions: BASE }));
  const lines = [];
  const exit = check({ root, branch: TRAIN, commit: HEAD, held: true, log: (line) => lines.push(line), readCache: (file) => {
    assert.equal(file, coverageCache(TRAIN));
    return record('partial-closeout');
  } });
  assert.equal(exit, 1);
  const message = lines.join('\n');
  incomplete({ message });
  assert.ok(message.includes(`${systemPrefix()}ci/coverage-worktree.sh ${TRAIN}`), message);
});
