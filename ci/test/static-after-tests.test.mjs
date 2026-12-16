// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { lcovFiles, NO_COVERAGE, runStage } from '../static/run.mjs';
import { verdict } from '../static/ratchet.mjs';
import { summarise } from '../report.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { product, side } from './run-side.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const RUN_TESTS = fs.readFileSync(path.join(systemRoot(), 'ci/run-tests.sh'), 'utf8');
const made = [];
const scratch = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

/** A stage of two tools: `standin`, enforced and above its baseline, and `covers`, which waits for the tests. */
function stage() {
  const dir = scratch('rt-741-');
  const staticDir = path.join(dir, 'static');
  const baselineDir = path.join(dir, 'baseline');
  const reportDir = path.join(dir, 'report');
  for (const d of [staticDir, baselineDir, reportDir]) fs.mkdirSync(d);
  fs.copyFileSync(path.join(here, 'fixtures/static-standin.mjs'), path.join(staticDir, 'standin.mjs'));
  fs.writeFileSync(path.join(staticDir, 'standin.behaviour.json'), JSON.stringify({ version: '9.9.9', findings: [{ rule: 'complexity', file: 'src/a.js', line: 1 }, { rule: 'complexity', file: 'src/b.js', line: 2 }] }));
  fs.copyFileSync(path.join(here, 'fixtures/static/after-tests/covers.mjs'), path.join(staticDir, 'covers.mjs'));
  fs.writeFileSync(path.join(baselineDir, 'standin.json'), JSON.stringify({ tool: 'standin', mode: 'enforce', rules: { complexity: 1 } }));
  fs.writeFileSync(path.join(baselineDir, 'covers.json'), JSON.stringify({ tool: 'covers', mode: 'report', rules: {} }));
  const run = (options = {}) => runStage({ root: dir, staticDir, baselineDir, reportDir, appDir: '.', changed: null, log: () => {}, ...options });
  const results = () => fs.readdirSync(path.join(reportDir, 'static')).sort();
  return { reportDir, baselineDir, run, results, result: (tool) => JSON.parse(fs.readFileSync(path.join(reportDir, 'static', `${tool}.json`), 'utf8')) };
}

test('#741 an AFTER_TESTS tool is left out of the first pass, and the pass after the tests runs it alone, given the LCOV', async () => {
  const s = stage();
  assert.deepEqual((await s.run()).map((r) => r.tool), ['standin']);
  assert.deepEqual(s.results(), ['standin.json']);
  const first = s.result('standin');

  const none = await s.run({ afterTests: true });
  assert.deepEqual(none.map((r) => [r.tool, r.status, r.reason]), [['covers', 'not applicable', NO_COVERAGE]]);
  assert.equal(NO_COVERAGE, 'no coverage on this run');

  const coverage = path.join(s.reportDir, 'coverage');
  fs.mkdirSync(coverage);
  fs.writeFileSync(path.join(coverage, 'lcov.info'), 'SF:src/a.js\nend_of_record\n');
  fs.writeFileSync(path.join(coverage, 'system-ci.lcov'), 'SF:ci/a.mjs\nend_of_record\n');
  fs.writeFileSync(path.join(coverage, 'system-reviewer.lcov'), '');
  fs.writeFileSync(path.join(coverage, 'coverage-final.json'), '{}');
  assert.deepEqual(lcovFiles(s.reportDir), [path.join(coverage, 'lcov.info'), path.join(coverage, 'system-ci.lcov')], 'the app’s and each lane’s, an empty one left out');
  assert.deepEqual(lcovFiles(scratch('rt-741-none-')), []);

  const [covers] = await s.run({ afterTests: true });
  assert.deepEqual([covers.tool, covers.status, covers.total, covers.rules['lcov-file'].places, covers.metrics.files], ['covers', 'ok', 2, ['lcov.info', 'system-ci.lcov'], 2]);
  assert.deepEqual(s.results(), ['covers.json', 'standin.json']);
  assert.deepEqual(s.result('standin'), first, "the first pass's result stays as it was");

  const judged = verdict({ reportDir: s.reportDir, baselineDir: s.baselineDir });
  assert.deepEqual(judged.tools.map((t) => [t.tool, t.state, t.failed]), [['covers', 'ok', false], ['standin', 'ok', true]]);
  const vitest = { numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, startTime: 1000, testResults: [] };
  fs.writeFileSync(path.join(s.reportDir, 'vitest.json'), JSON.stringify(vitest));
  const env = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', RUN_SECONDS: '1' };
  for (const name of ['lint', 'typecheck', 'reviewer', 'ci', 'services']) fs.writeFileSync(path.join(s.reportDir, `${name}.txt`), '');
  const report = summarise(s.reportDir, env, { baselineDir: s.baselineDir, changed: null, release: false });
  assert.equal(report.verdict, 'FAILED', 'the first pass’s finding above its enforced baseline still fails the run');
  assert.deepEqual(report.staticAnalysis.tools.map((t) => [t.tool, t.state]), [['covers', 'ok'], ['standin', 'ok']]);

  await s.run();
  assert.deepEqual(s.results(), ['covers.json', 'standin.json'], "the first pass again leaves the after-tests pass's result");
});

test('#741 run.mjs takes --after-tests, and on a run with no coverage its tools read not applicable', () => {
  const run = path.join(systemRoot(), 'ci/static/run.mjs');
  const report = scratch('rt-741-cli-');
  const r = spawnSync(process.execPath, [run, '--report', report, '--after-tests'], { cwd: systemRoot(), encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(fs.readdirSync(path.join(report, 'static')).sort(), ['crapper.json', 'mutator.json'], 'crapper (#743) and mutator (#744), the AFTER_TESTS tools');
  for (const tool of ['crapper', 'mutator']) {
    const result = JSON.parse(fs.readFileSync(path.join(report, `static/${tool}.json`), 'utf8'));
    assert.deepEqual([result.status, result.reason], ['not applicable', NO_COVERAGE], tool);
  }
  const bad = spawnSync(process.execPath, [run, '--after-test'], { cwd: systemRoot(), encoding: 'utf8', timeout: 60_000 });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /not a tool or an option: --after-test\n.*\[--after-tests\]/);
});

test('#741 run-tests.sh: LCOV only in a coverage build, and the after-tests pass once the tests have ended, in the first pass budget', () => {
  assert.match(RUN_TESTS, / --coverage\.reporter=lcovonly --coverage\.reportsDirectory="\$src\/report\/coverage"/);
  const lines = RUN_TESTS.split('\n');
  const at = (pattern) => lines.findIndex((l) => pattern.test(l));
  const budget = (pattern) => lines[at(pattern)].match(/timeout -k 10 (\S+) /)[1];
  assert.ok(at(/^wait "\$static"$/) > at(/^wait "\$side"$/) && at(/--after-tests/) > at(/^wait "\$static"$/));
  assert.deepEqual([budget(/--after-tests/), budget(/run\.mjs --report "\$src\/report" > /)], ['"$after_seconds"', '"$static_seconds"']);
  assert.ok(at(/^for file in "\$src"\/report\/system-\*\.lcov/) > at(/^wait "\$side"$/), 'the lanes’ LCOV moves once Vitest has ended');

  const lcovOf = (env) => {
    const dir = product({ stub: true, conf: 'RT_SYSTEM_LANES=run\n' });
    fs.writeFileSync(path.join(dir, 'rational-trains/ci/one.mjs'), 'export const one = () => 1;\n');
    fs.writeFileSync(path.join(dir, 'rational-trains/ci/test/a.test.mjs'), "import { test } from 'node:test';\nimport { one } from '../one.mjs';\ntest('a', () => one());\n");
    const ran = side(dir, env);
    assert.deepEqual([ran.statuses.reviewer, ran.statuses.ci], ['0', '0']);
    assert.match(ran.at('ci.txt'), /^ℹ pass 1$/m, 'the lane prints as it did');
    const move = spawnSync('bash', ['-c', `src=${JSON.stringify(dir)}\n${lines[at(/^for file in "\$src"\/report\/system-\*\.lcov/)]}`], { encoding: 'utf8' });
    assert.equal(move.stderr, '');
    return { lcov: lcovFiles(ran.report).map((f) => path.basename(f)), ci: fs.existsSync(path.join(ran.report, 'coverage/system-ci.lcov')) ? fs.readFileSync(path.join(ran.report, 'coverage/system-ci.lcov'), 'utf8') : '' };
  };
  const covered = lcovOf({ VITEST_COVERAGE: '1' });
  assert.deepEqual(covered.lcov, ['system-ci.lcov', 'system-reviewer.lcov']);
  assert.match(covered.ci, /^SF:.*rational-trains\/ci\/one\.mjs$/m);
  assert.deepEqual(lcovOf({}).lcov, [], 'a run without coverage writes none');
});
