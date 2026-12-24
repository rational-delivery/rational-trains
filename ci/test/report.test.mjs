// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import './fixtures/as-product.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { failedGatesOf, summarise, summaryLines, renderReport } from '../report.mjs';

// The report's links here are the journal's bucket, wherever this run keeps its own report: rt#2495
delete process.env.REPORTS_BUCKET;

const runDir = (vitest) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-'));
  if (vitest) fs.writeFileSync(path.join(dir, 'vitest.json'), JSON.stringify(vitest));
  fs.writeFileSync(path.join(dir, 'lint.txt'), '✖ 6 problems (0 errors, 6 warnings)\n');
  fs.writeFileSync(path.join(dir, 'typecheck.txt'), '');
  fs.writeFileSync(path.join(dir, 'reviewer.txt'), 'ℹ tests 63\nℹ pass 63\nℹ fail 0\n');
  fs.writeFileSync(path.join(dir, 'ci.txt'), 'ℹ tests 3\nℹ pass 3\nℹ fail 0\n');
  fs.writeFileSync(path.join(dir, 'services.txt'), 'ℹ tests 44\nℹ pass 44\nℹ fail 0\n');
  return dir;
};
const vitest = {
  numTotalTestSuites: 3, numFailedTestSuites: 2, numTotalTests: 3, numPassedTests: 2, numFailedTests: 1, numPendingTests: 0, numTodoTests: 0,
  startTime: 1000,
  testResults: [
    { name: '/app/apps/web/src/test/a.test.js', status: 'passed', startTime: 1000, endTime: 3000, assertionResults: [{ fullName: 'a works', status: 'passed' }, { fullName: 'a too', status: 'passed' }] },
    { name: '/app/apps/web/src/test/b.test.js', status: 'failed', startTime: 1000, endTime: 9000, assertionResults: [{ fullName: 'b <img src=x> renders', status: 'failed', failureMessages: ['\u001b[31mExpected <b>1</b>\u001b[39m'] }] },
    { name: '/app/apps/web/src/test/c.test.js', status: 'failed', startTime: 1000, endTime: 1500, message: 'Missing VITE_SUPABASE_URL', assertionResults: [] },
  ],
};
const env = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '1', RUN_SECONDS: '200', RUN_BRANCH: 'feat/x', RUN_COMMIT: 'abc1234', BUILD_ID: 'b-1', RUN_DIR: 'run-1' };

test('a failed run lists failing tests and files that never ran', () => {
  const s = summarise(runDir(vitest), env);
  assert.equal(s.verdict, 'FAILED');
  assert.deepEqual(s.tests, { total: 3, passed: 2, failed: 1, skipped: 0 });
  assert.deepEqual(s.failures.map((f) => [f.file, f.name]), [['src/test/b.test.js', 'b <img src=x> renders']]);
  assert.equal(s.failures[0].message, 'Expected <b>1</b>');
  assert.deepEqual(s.brokenFiles.map((f) => f.file), ['src/test/c.test.js']);
  assert.deepEqual(s.lint, { status: 0, errors: 0, warnings: 6 });
  assert.deepEqual(s.reviewer, { present: true, status: 0, pass: 63, fail: 0 });
  assert.deepEqual(s.files, { total: 3, failed: 2 });
  assert.equal(s.slowest[0].file, 'src/test/b.test.js');
  assert.equal(s.vitest.seconds, 8);
});

test('PASSED needs every lane green and a vitest report', () => {
  const green = { ...env, VITEST_STATUS: '0' };
  assert.equal(summarise(runDir({ ...vitest, numFailedTests: 0 }), green).verdict, 'PASSED');
  assert.equal(summarise(runDir(null), green).verdict, 'FAILED');
  assert.equal(summarise(runDir(vitest), { ...green, LINT_STATUS: '1' }).verdict, 'FAILED');
  assert.equal(summarise(runDir({ ...vitest, numFailedTests: 0 }), { ...green, CI_STATUS: '' }).verdict, 'FAILED');
  assert.equal(summarise(runDir({ ...vitest, numFailedTests: 0 }), { ...green, REVIEWER_STATUS: '0x' }).verdict, 'FAILED');
  const retired = summarise(runDir({ ...vitest, numFailedTests: 0 }), { ...green, SERVICES_STATUS: '1' });
  assert.deepEqual([retired.verdict, 'services' in retired], ['PASSED', false], 'the services lane left the run (#493)');
  const absent = summarise(runDir({ ...vitest, numFailedTests: 0 }), { ...green, REVIEWER_STATUS: 'absent' });
  assert.equal(absent.verdict, 'PASSED');
  assert.match(renderReport(absent), /not on this branch/);
});

// protects: [2495-18854b] the ci lane passes wherever the run keeps its report
test('the report escapes everything a run produced', () => {
  const html = renderReport(summarise(runDir(vitest), env));
  assert.doesNotMatch(html, /<img src=x>|<b>1<\/b>/);
  assert.match(html, /b &lt;img src=x&gt; renders/);
  assert.match(html, /Expected &lt;b&gt;1&lt;\/b&gt;/);
  assert.match(html, /cloud-build\/builds;region=europe-central2\/b-1/);
  assert.match(html, /example-project-test-reports\/run-1\/vitest\.txt/);
  assert.match(html, /example-project-test-reports\/run-1\/ci\.txt/);
  assert.doesNotMatch(html, /services\.txt|services lane/);
});

test('the generator writes the status file from its verdict', async () => {
  const { execFileSync } = await import('node:child_process');
  const script = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'report.mjs');
  const pass = runDir({ ...vitest, numFailedTests: 0 });
  execFileSync(process.execPath, [script, pass], { env: { ...process.env, ...env, VITEST_STATUS: '0' }, stdio: 'ignore' });
  assert.equal(fs.readFileSync(path.join(pass, 'status'), 'utf8').trim(), '0');
  const fail = runDir(vitest);
  execFileSync(process.execPath, [script, fail], { env: { ...process.env, ...env }, stdio: 'ignore' });
  assert.equal(fs.readFileSync(path.join(fail, 'status'), 'utf8').trim(), '1');
  assert.ok(fs.existsSync(path.join(fail, 'report.html')));
});

test('the type check is in the verdict, and its errors are in the report', () => {
  const green = { ...env, VITEST_STATUS: '0' };
  const passing = { ...vitest, numFailedTests: 0 };
  const dir = runDir(passing);
  assert.equal(summarise(dir, green).verdict, 'PASSED');
  assert.deepEqual(summarise(dir, green).typecheck, { status: 0, errors: 0 });
  fs.writeFileSync(
    path.join(dir, 'typecheck.txt'),
    "src/pages/property/propertyApi.js(21,13): error TS2345: Argument of type 'string' is not assignable to parameter of type 'number'.\nsrc/pages/x.js(3,1): error TS7006: Parameter 'a' implicitly has an 'any' type.\n"
  );
  const failed = summarise(dir, { ...green, TYPECHECK_STATUS: '2' });
  assert.equal(failed.verdict, 'FAILED');
  assert.deepEqual(failed.typecheck, { status: 2, errors: 2 });
  assert.match(renderReport(failed), /Type check<\/h2><pre>src\/pages\/property\/propertyApi\.js\(21,13\): error TS2345/);
  assert.equal(summarise(runDir(passing), { ...green, TYPECHECK_STATUS: undefined }).verdict, 'FAILED');
  assert.equal(summarise(runDir(passing), { ...green, TYPECHECK_STATUS: '0x' }).verdict, 'FAILED');
});

test('the failed gates: each failing term alone names exactly its gate, and the verdict is their absence', () => {
  const green = { ...env, VITEST_STATUS: '0' };
  const passing = { ...vitest, numFailedTests: 0 };
  const lane = (dir, name, status) => (fs.writeFileSync(path.join(dir, `lane-${name}.status`), status), dir);
  const cases = [
    ['green', runDir(passing), green, []],
    ['tests', runDir(vitest), env, ['tests']],
    ['suite-crash', runDir(null), green, ['suite-crash']],
    ['lint', runDir(passing), { ...green, LINT_STATUS: '1' }, ['lint']],
    ['format', runDir(passing), { ...green, FORMAT_STATUS: '1' }, ['format']],
    ['typecheck', runDir(passing), { ...green, TYPECHECK_STATUS: '2' }, ['typecheck']],
    ['reviewer', runDir(passing), { ...green, REVIEWER_STATUS: '1' }, ['reviewer']],
    ['ci', runDir(passing), { ...green, CI_STATUS: '' }, ['ci']],
    ['product lane', lane(lane(runDir(passing), 'qa', '1'), 'smoke', '0'), { ...green, PRODUCT_LANES: 'qa=test:qa smoke=test:smoke' }, ['product:qa']],
    ['the suite read from no report', runDir(null), { ...green, VITEST_STATUS: '1', SUITE_COMMAND: 'test:jest', SUITE_REPORT: 'none' }, ['tests']],
    ['two at once', runDir(vitest), { ...env, LINT_STATUS: '1' }, ['tests', 'lint']],
    ['absent stages', runDir(passing), { ...green, LINT_STATUS: 'absent', TYPECHECK_STATUS: 'absent', FORMAT_STATUS: 'absent', SERVICES_STATUS: 'absent' }, []],
    ['no tests ran', runDir(null), { ...green, VITEST_STATUS: 'none', SUITE_COMMAND: 'none' }, []],
  ];
  for (const [name, dir, e, gates] of cases) {
    const s = summarise(dir, e);
    assert.deepEqual(s.failedGates, gates, name);
    assert.equal(s.verdict, gates.length ? 'FAILED' : 'PASSED', name);
    assert.equal(s.onlyStaticFailed, undefined, name);
  }
  const run = summarise(runDir(passing), green);
  assert.deepEqual(failedGatesOf({ ...run, vitestStatus: 0, wroteReport: true, typing: { failed: true } }), ['typing']);
  assert.deepEqual(failedGatesOf({ ...run, vitestStatus: 0, wroteReport: true, typing: { failed: false }, staticAnalysis: { verdict: 'FAILED' } }), ['static']);
  assert.ok(summaryLines(summarise(runDir(vitest), { ...env, LINT_STATUS: '1' })).includes('   FAILED GATES tests, lint'));
  assert.ok(!summaryLines(run).some((l) => /FAILED GATES/.test(l)));
});

// protects: #470 the report's heading in the build, which has no settings file, falling back to the repository's name
test("#470 the run's RUN_SYSTEM_NAME is the report's name, and both launchers hand it in", () => {
  const dir = runDir(vitest);
  const named = summarise(dir, { ...env, RUN_SYSTEM_NAME: 'Acme Rails' });
  assert.equal(named.systemName, 'Acme Rails');
  assert.match(renderReport(named), /<h1>Acme Rails tests: /);
  for (const blank of ['', '  ', 'a`b']) assert.equal('systemName' in summarise(dir, { ...env, RUN_SYSTEM_NAME: blank }), false, JSON.stringify(blank));
  const read = (f) => fs.readFileSync(path.join(import.meta.dirname, '..', f), 'utf8');
  assert.match(read('cloudbuild-tests.yaml'), /- 'RUN_SYSTEM_NAME=\$\{_SYSTEM_NAME\}'[\s\S]*\n {2}_SYSTEM_NAME: ''\n/);
  const launcher = read('cloud-test.sh');
  assert.match(launcher, /RUN_SYSTEM_NAME=\$system_name /, 'the run on this machine');
  assert.match(launcher, /~_SYSTEM_NAME=\$\{system_name\/\/\\~\/-\}/, 'the Cloud Build run, a ~ in the name no split');
});
