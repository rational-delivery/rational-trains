// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { productLanesOf, renderReport, suiteOf, summarise, summaryLines } from '../report.mjs';
import { runRow } from '../../quality/testRuns.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { copySystem, PRODUCT } from './fixtures/product.mjs';

// The report's links here are the journal's bucket, wherever this run keeps its own report: rt#2495
delete process.env.REPORTS_BUCKET;

const here = path.dirname(fileURLToPath(import.meta.url));
const RUN_TESTS = fs.readFileSync(path.join(systemRoot(), 'ci/run-tests.sh'), 'utf8');
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const vitest = (failed) => ({
  numTotalTests: 2,
  numPassedTests: 2 - failed,
  numFailedTests: failed,
  numPendingTests: 0,
  numTodoTests: 0,
  startTime: 1000,
  testResults: [
    { name: '/app/apps/web/src/test/a.test.js', status: 'passed', startTime: 1000, endTime: 2000, assertionResults: [{ fullName: 'a works', status: 'passed' }] },
    { name: '/app/apps/web/src/test/b.test.js', status: failed ? 'failed' : 'passed', startTime: 1000, endTime: 3000, assertionResults: [{ fullName: 'b works', status: failed ? 'failed' : 'passed', failureMessages: failed ? ['Expected 1'] : [] }] },
  ],
});
const runDir = (json, lanes = {}) => {
  const dir = tmp('rt-1547-');
  if (json) fs.writeFileSync(path.join(dir, 'vitest.json'), JSON.stringify(json));
  fs.writeFileSync(path.join(dir, 'lint.txt'), '');
  for (const l of ['reviewer', 'ci', 'services']) fs.writeFileSync(path.join(dir, `${l}.txt`), 'ℹ tests 3\nℹ pass 3\nℹ fail 0\n');
  for (const [name, [text, status]] of Object.entries(lanes)) {
    fs.writeFileSync(path.join(dir, `lane-${name}.txt`), text);
    if (status !== undefined) fs.writeFileSync(path.join(dir, `lane-${name}.status`), `${status}\n`);
  }
  return dir;
};
const green = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', RUN_SECONDS: '100', RUN_DIR: 'run-1' };
const options = { baselineDir: tmp('rt-1547-baseline-'), changed: null, release: false, typingContext: null };
const judge = (dir, env) => summarise(dir, { ...green, ...env }, options);

/** The fixture product with the system as its `rational-trains/`: the boundary tests run alike at the root and in a product (#94). */
let staged;
const product = () => {
  if (staged) return staged;
  const dir = tmp('rt-1547-product-');
  fs.cpSync(PRODUCT, dir, { recursive: true });
  copySystem(path.join(dir, 'rational-trains'), { tests: false });
  return (staged = dir);
};
after(() => staged && fs.rmSync(staged, { recursive: true, force: true }));

test('#1547 the keys unset: the report is today\'s', () => {
  for (const extra of [{}, { SUITE_COMMAND: '', SUITE_REPORT: '', PRODUCT_LANES: '' }]) {
    const s = judge(runDir(vitest(0)), extra);
    assert.equal(s.verdict, 'PASSED');
    assert.ok(!('suite' in s) && !('productLanes' in s), 'no new field in the summary');
    assert.equal(suiteOf({ ...green, ...extra }), null);
    const html = renderReport(s);
    assert.match(html, /<div class="l">tests passed<\/div>/);
    assert.doesNotMatch(html, /main suite|product lane|No tests ran/);
    assert.match(summaryLines(s)[0], /: tests 2\/2 passed, 0 failed, 0 files failed; lint/);
    const crashed = judge(runDir(null), { ...extra, VITEST_STATUS: '1' });
    assert.equal(crashed.verdict, 'FAILED');
    assert.match(renderReport(crashed), /<h2>Vitest did not finish<\/h2>/);
  }
});

test('#1547 vitest-json: green passes, red fails, a missing report fails the run', () => {
  for (const command of ['test', '']) {
    const env = { SUITE_COMMAND: command, SUITE_REPORT: 'vitest-json' };
    const ok = judge(runDir(vitest(0)), env);
    assert.equal(ok.verdict, 'PASSED', command);
    assert.deepEqual(ok.suite, { command: command || null, report: 'vitest-json', ran: true });
    assert.deepEqual(ok.tests, { total: 2, passed: 2, failed: 0, skipped: 0 }, 'the lanes stay out of a main suite\'s counts');
    assert.equal(runRow(ok, { runId: 'run-1' }).tests_total, 2);
    const red = judge(runDir(vitest(1)), { ...env, VITEST_STATUS: '1' });
    assert.equal(red.verdict, 'FAILED');
    assert.deepEqual(red.failures.map((f) => f.name), ['b works']);
    assert.equal(judge(runDir(vitest(0)), { ...env, VITEST_STATUS: '1' }).verdict, 'FAILED');
    const missing = judge(runDir(null), env);
    assert.equal(missing.verdict, 'FAILED', 'exit 0 and no report: the run fails');
    assert.equal(missing.vitest.wroteReport, false);
    assert.match(renderReport(missing), /<h2>The main suite wrote no report<\/h2>/);
    assert.ok(summaryLines(missing).some((l) => /^ {3}SUITE wrote no vitest-json report, which fails the run/.test(l)));
  }
  assert.deepEqual(suiteOf({ SUITE_COMMAND: 'test' }), { command: 'test', report: 'vitest-json', ran: true });
  assert.equal(judge(runDir(null), { SUITE_COMMAND: 'test' }).verdict, 'FAILED');
});

test('#1547 none: "no tests ran", or the command judged by its exit status', () => {
  const noLanes = { REVIEWER_STATUS: 'absent', CI_STATUS: 'absent', SERVICES_STATUS: 'absent' };
  for (const env of [{ SUITE_REPORT: 'none' }, { SUITE_COMMAND: 'none', SUITE_REPORT: 'none' }]) {
    const s = judge(runDir(null), { ...env, ...noLanes, VITEST_STATUS: 'none' });
    assert.equal(s.verdict, 'PASSED', JSON.stringify(env));
    assert.equal(s.suite.ran, false);
    assert.equal(s.vitest.wroteReport, false, 'BigQuery takes no counts from it');
    assert.match(summaryLines(s)[0], /: tests: no tests ran; lint/);
    const html = renderReport(s);
    assert.match(html, /<div class="v">no tests ran<\/div><div class="l">main suite<\/div>/);
    assert.match(html, /<h2>No tests ran<\/h2>/);
    assert.doesNotMatch(html, /"l">tests passed<|Vitest did not finish/);
  }
  const env = { SUITE_COMMAND: 'test:jest', SUITE_REPORT: 'none' };
  const ok = judge(runDir(vitest(1)), env);
  assert.equal(ok.verdict, 'PASSED', 'a reported 0 passes; the stale JSON left in the folder is not read');
  assert.deepEqual([ok.tests, ok.failures.length], [{ total: null, passed: null, failed: null, skipped: null, counted: false }, 0]);
  assert.match(summaryLines(ok)[0], /tests: count unknown \(RT_TEST_REPORT=none\): `test:jest` exited 0; lint/);
  for (const status of ['1', '', 'none', undefined]) {
    const red = judge(runDir(null), { ...env, VITEST_STATUS: status });
    assert.equal(red.verdict, 'FAILED', `status ${status}`);
    assert.match(renderReport(red), /<h2>The main suite failed<\/h2>/);
    assert.ok(summaryLines(red).some((l) => /^ {3}SUITE count unknown .*, which fails the run/.test(l)));
  }
  assert.equal(judge(runDir(null), { SUITE_COMMAND: 'none', VITEST_STATUS: 'none' }).verdict, 'PASSED');
});

// protects: a product with no main suite recording NULL test counts, a crashed lane's 0/0 recorded as no tests, or an absent lane counted
test('#237 no main suite: the tests are the present node --test lanes summed, and the row carries them; a crashed lane leaves them NULL', () => {
  const env = { SUITE_COMMAND: 'none', VITEST_STATUS: 'none' };
  const dir = runDir(null);
  fs.writeFileSync(path.join(dir, 'ci.txt'), 'ℹ tests 10\nℹ pass 5\nℹ fail 1\nℹ cancelled 1\nℹ skipped 2\nℹ todo 1\n');
  const s = judge(dir, { ...env, CI_STATUS: '1' });
  assert.equal(s.verdict, 'FAILED');
  assert.deepEqual(s.tests, { total: 13, passed: 8, failed: 2, skipped: 3, from: 'lanes' }, "the ci lane's 10 tests, a cancelled one failed and a todo one skipped, as Vitest counts them");
  const row = runRow(s, { runId: 'run-1' });
  assert.deepEqual([row.tests_total, row.tests_passed, row.tests_failed, row.tests_skipped, row.files_total], [13, 8, 2, 3, null]);
  assert.match(summaryLines(s)[0], /: tests 8\/13 passed, 2 failed, from the node --test lanes \(no main suite\); lint/);
  const html = renderReport(s);
  assert.match(html, /<div class="v">8 \/ 13<\/div><div class="l">tests passed, the lanes summed<\/div>/);
  const timedOut = runDir(null);
  fs.writeFileSync(path.join(timedOut, 'reviewer.txt'), 'ℹ tests 1\nℹ pass 0\nℹ fail 0\nℹ cancelled 1\n');
  assert.deepEqual(judge(timedOut, { ...env, REVIEWER_STATUS: '1' }).tests, { total: 4, passed: 3, failed: 1, skipped: 0, from: 'lanes' }, 'a lane whose one test timed out counts it failed');
  assert.match(html, /<h2>No main suite<\/h2>/);
  assert.doesNotMatch(html, /No tests ran|no tests ran/);
  assert.equal(judge(runDir(null), { ...env, REVIEWER_STATUS: 'absent' }).tests.total, 3, 'an absent lane is left out');
  for (const [file, status] of [['reviewer.txt', '1'], ['ci.txt', '']]) {
    const broken = runDir(null);
    fs.writeFileSync(path.join(broken, file), 'Error: Cannot find module\n');
    const crashed = judge(broken, { ...env, [file === 'ci.txt' ? 'CI_STATUS' : 'REVIEWER_STATUS']: status });
    assert.equal(crashed.tests.from, undefined, file);
    assert.deepEqual([runRow(crashed, { runId: 'run-1' }).tests_total, runRow(crashed, { runId: 'run-1' }).tests_passed], [null, null], file);
  }
});

// protects: a lane chaining two node --test runs counted for its first only, or a lane with no node --test summary counted as 0 tests
test('#506 no main suite: every summary of a lane is summed, and a lane with none leaves the counts NULL', () => {
  const env = { SUITE_COMMAND: 'none', VITEST_STATUS: 'none', REVIEWER_STATUS: 'absent', CI_STATUS: 'absent', SERVICES_STATUS: 'absent', PRODUCT_LANES: 'qa=test:qa' };
  const chained = judge(runDir(null, { qa: ['ℹ tests 2\nℹ pass 2\nℹ fail 0\nnext run\nℹ tests 2\nℹ pass 1\nℹ fail 1\n', 1] }), env);
  assert.deepEqual(chained.tests, { total: 4, passed: 3, failed: 1, skipped: 0, from: 'lanes' });
  assert.deepEqual([chained.productLanes[0].pass, chained.productLanes[0].fail], [3, 1]);
  const playwright = judge(runDir(null, { qa: ['Running 5 tests using 2 workers\n  5 passed (3.2s)\n', 0] }), env);
  assert.equal(playwright.verdict, 'PASSED');
  assert.equal(playwright.tests.from, undefined);
  assert.deepEqual([runRow(playwright, { runId: 'run-1' }).tests_total, runRow(playwright, { runId: 'run-1' }).tests_passed], [null, null]);
});

// protects: [2495-18854b] the ci lane passes wherever the run keeps its report
test('#1547 extra lanes: green passes, red or unreported fails, each on the report', () => {
  const lanes = 'qa=test:qa e2e-smoke=test:smoke';
  const ok = judge(runDir(vitest(0), { qa: ['ℹ pass 4\nℹ fail 0\n', 0], 'e2e-smoke': ['all good\n', 0] }), { PRODUCT_LANES: lanes });
  assert.equal(ok.verdict, 'PASSED');
  assert.deepEqual(ok.productLanes, [
    { name: 'qa', script: 'test:qa', status: 0, pass: 4, fail: 0 },
    { name: 'e2e-smoke', script: 'test:smoke', status: 0, pass: null, fail: null },
  ]);
  assert.match(summaryLines(ok)[0], /; product lane qa 4 pass, 0 fail; product lane e2e-smoke passed; \d+s$/);
  const html = renderReport(ok);
  assert.match(html, /<div class="tile"><div class="v">4 pass, 0 fail<\/div><div class="l">product lane qa<\/div>/);
  assert.match(html, /example-project-test-reports\/run-1\/lane-e2e-smoke\.txt/);

  const red = judge(runDir(vitest(0), { qa: ['ℹ pass 3\nℹ fail 1\n', 1], 'e2e-smoke': ['x\n', 0] }), { PRODUCT_LANES: lanes });
  assert.equal(red.verdict, 'FAILED');
  assert.match(renderReport(red), /<div class="tile bad"><div class="v">3 pass, 1 fail \(exit 1\)<\/div><div class="l">product lane qa<\/div>/);
  assert.ok(summaryLines(red).includes('   LANE qa (test:qa) 3 pass, 1 fail (exit 1), which fails the run (lane-qa.txt has its output)'));
  const silent = judge(runDir(vitest(0), { qa: ['', undefined], 'e2e-smoke': ['x\n', '0x'] }), { PRODUCT_LANES: lanes });
  assert.equal(silent.verdict, 'FAILED');
  assert.deepEqual(silent.productLanes.map((l) => l.status), [null, null]);
  assert.deepEqual(productLanesOf(runDir(null), ''), []);
});

test('#1547 the CLI: summary.json carries the suite and the lanes, the status follows them', () => {
  const script = path.join(systemRoot(), 'ci/report.mjs');
  for (const [lane, expected] of [[0, '0\n'], [2, '1\n']]) {
    const dir = runDir(null, { qa: ['out\n', lane] });
    execFileSync(process.execPath, [script, dir], { env: { ...process.env, ...green, VITEST_STATUS: 'none', SUITE_REPORT: 'none', SUITE_COMMAND: '', PRODUCT_LANES: 'qa=test:qa' }, stdio: 'ignore' });
    assert.equal(fs.readFileSync(path.join(dir, 'status'), 'utf8'), expected, `lane exit ${lane}`);
    const short = JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf8'));
    assert.deepEqual(short.suite, { command: null, report: 'none', ran: false });
    assert.equal(short.productLanes[0].status, lane);
    const printed = execFileSync(process.execPath, [script, '--print'], { input: JSON.stringify(short), encoding: 'utf8' });
    assert.match(printed, /tests: no tests ran; lint .*; product lane qa (passed|failed \(exit 2\)); /, 'a lane with no node --test summary counts nothing');
  }
});

function block(open, close) {
  const lines = RUN_TESTS.split('\n');
  const from = lines.findIndex((l) => l === open);
  assert.ok(from >= 0, `run-tests.sh has ${open}`);
  const to = lines.findIndex((l, i) => i > from && l === close);
  assert.ok(to > from, `and closes it with ${close}`);
  return lines.slice(from, to + 1).join('\n');
}

// A stand-in pnpm records each call and exits STUB_EXIT, or the code STUB_<script> names for `pnpm run <script>`.
function runBlock(code, vars, stub = {}) {
  const dir = tmp('rt-1547-sh-');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(dir, 'app'));
  fs.mkdirSync(path.join(dir, 'report'));
  const calls = path.join(dir, 'calls.txt');
  fs.writeFileSync(
    path.join(bin, 'pnpm'),
    `#!/usr/bin/env bash\necho "$(basename "$PWD") $*" >> ${JSON.stringify(calls)}\necho "output of $*"\nkey="STUB_\${2//[^A-Za-z0-9]/_}"\nexit "\${!key:-\${STUB_EXIT:-0}}"\n`,
    { mode: 0o755 },
  );
  const assign = Object.entries(vars)
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join('\n');
  const body = `set -uo pipefail\nsrc=${JSON.stringify(dir)}\napp=${JSON.stringify(path.join(dir, 'app'))}\npm=pnpm\nrun_sep=\nvitest_bin=(pnpm exec vitest)\nvitest_mode=(run)\nvitest_args=(--maxWorkers=28 --reporter=json "--outputFile.json=$src/report/vitest.json")\n${assign}\n${code}\necho "VITEST=\${vitest:-}"\n`;
  const out = spawnSync('bash', ['-c', body], { cwd: dir, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, ...stub } });
  assert.equal(out.status, 0, out.stderr);
  const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : null);
  return { stdout: out.stdout, calls: (read('calls.txt') ?? '').trim().split('\n').filter(Boolean), read: (f) => read(path.join('report', f)), dir };
}

test('#1547 run-tests.sh: the suite block runs what the keys say, and its exit status reaches the report', () => {
  const suite = block('if [ -z "$suite_command" ] && [ -z "$suite_report" ]; then', 'fi');
  const today = ['app run pretest', 'app exec vitest run --maxWorkers=28 --reporter=json --outputFile.json=REPORT/vitest.json'];
  const cases = [
    [{ suite_command: '', suite_report: '' }, today, '3'],
    [{ suite_command: '', suite_report: 'vitest-json' }, today, '3'],
    [{ suite_command: 'test', suite_report: 'vitest-json' }, ['app run test --maxWorkers=28 --reporter=json --outputFile.json=REPORT/vitest.json'], '3'],
    [{ suite_command: 'test', suite_report: '' }, ['app run test --maxWorkers=28 --reporter=json --outputFile.json=REPORT/vitest.json'], '3'],
    [{ suite_command: 'test:jest', suite_report: 'none' }, ['app run test:jest'], '3'],
    [{ suite_command: 'none', suite_report: 'none' }, [], 'none'],
    [{ suite_command: 'none', suite_report: '' }, [], 'none'],
    [{ suite_command: '', suite_report: 'none' }, [], 'none'],
  ];
  for (const [vars, calls, status] of cases) {
    // Every script exits 3, but pretest, so today's commands reach Vitest.
    const r = runBlock(suite, vars, { STUB_EXIT: '3', STUB_pretest: '0' });
    assert.deepEqual(
      r.calls.map((c) => c.replaceAll(path.join(r.dir, 'report'), 'REPORT')),
      calls,
      JSON.stringify(vars),
    );
    assert.match(r.stdout, new RegExp(`^VITEST=${status}$`, 'm'), JSON.stringify(vars));
    assert.ok(r.read('vitest.txt') !== null, 'the suite always leaves its output');
  }
  assert.match(runBlock(suite, { suite_command: '', suite_report: 'none' }).read('vitest.txt'), /^no tests ran: RT_TEST_COMMAND is unset and RT_TEST_REPORT none$/m);
  assert.match(runBlock(suite, { suite_command: 'test', suite_report: '' }, { STUB_EXIT: '0' }).stdout, /^VITEST=0$/m);
});

test('#1547 run-tests.sh: the lanes loop runs every lane and keeps each status', () => {
  const loop = block("  while IFS= read -r -d '' name && IFS= read -r -d '' run; do", '  done < "$lane_list"');
  const list = (text) => {
    const file = path.join(tmp('rt-1547-lanes-'), 'lanes');
    fs.writeFileSync(file, text);
    return file;
  };
  const r = runBlock(loop, { lane_list: list('qa\0test:qa\0e2e-smoke\0test:smoke\0') }, { STUB_test_qa: '0', STUB_test_smoke: '5' });
  assert.deepEqual(r.calls, [`${path.basename(r.dir)} run test:qa`, `${path.basename(r.dir)} run test:smoke`], 'from the root, one after another');
  assert.deepEqual([r.read('lane-qa.status'), r.read('lane-e2e-smoke.status')], ['0\n', '5\n']);
  assert.equal(r.read('lane-e2e-smoke.txt'), 'output of run test:smoke\n');
  const none = runBlock(loop, { lane_list: list('') });
  assert.deepEqual([none.calls, fs.readdirSync(path.join(none.dir, 'report'))], [[], []]);
});

test('#1547 run-tests.sh reads the facts through product.mjs and hands them to the report', () => {
  for (const [variable, key, env] of [
    ['suite_command', 'testCommand', 'TEST_COMMAND'],
    ['suite_report', 'testReport', 'TEST_REPORT'],
    ['product_lanes', 'testLanes', 'TEST_LANES'],
  ]) {
    assert.match(RUN_TESTS, new RegExp(`^${variable}=\\$\\(RT_${env}=\\$\\{RUN_${env}:-\\} node \\$rt/lib/product\\.mjs --fact ${key}\\) \\|\\| exit 1$`, 'm'));
  }
  assert.match(RUN_TESTS, /\) &\nlanes=\$!/);
  assert.match(RUN_TESTS, /^wait "\$lanes"$/m);
  const report = RUN_TESTS.replace(/\\\n/g, ' ')
    .split('\n')
    .find((l) => l.includes('node $rt/ci/report.mjs "$src/report"'));
  for (const pass of ['SUITE_COMMAND=$suite_command', 'SUITE_REPORT=$suite_report', 'PRODUCT_LANES=$product_lanes', 'VITEST_STATUS=$vitest']) assert.ok(report?.includes(` ${pass} `), pass);
  assert.doesNotMatch(RUN_TESTS, /^\s*export\s+(SUITE_|PRODUCT_LANES)/m, 'never exported: the lanes do not inherit them');
});

test('#1588 the suite and lanes set in the environment cross the Cloud Build boundary', () => {
  const CLOUD_TEST = fs.readFileSync(path.join(systemRoot(), 'ci/cloud-test.sh'), 'utf8');
  const BUILD = fs.readFileSync(path.join(systemRoot(), 'ci/cloudbuild-tests.yaml'), 'utf8');
  const lines = (text, re) => text.split('\n').filter((l) => re.test(l));
  const launcher = lines(CLOUD_TEST, /^test_(command|report|lanes)=\$\(node \$rt\/lib\/product\.mjs --fact test(Command|Report|Lanes)\) \|\| exit 1$/);
  const runner = lines(RUN_TESTS, /^(suite_command|suite_report|product_lanes)=\$\(RT_TEST_/);
  assert.equal(launcher.length, 3, 'cloud-test.sh resolves the three');
  assert.equal(runner.length, 3, 'run-tests.sh reads the three');
  const home = tmp('rt-1588-home-');
  const root = product();
  const sh = (code, env) => {
    const out = spawnSync('bash', ['-c', `set -uo pipefail\nrt=rational-trains\n${code}`], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, RT_PRODUCT_ROOT: root, RT_PRODUCT_FACTS: 'on', ...env } });
    assert.equal(out.status, 0, out.stderr);
    return out.stdout;
  };
  const across = (env) => {
    const [command, report, lanes] = sh(`${launcher.join('\n')}\nprintf '%s\\n' "$test_command" "$test_report" "$test_lanes"`, env).split('\n');
    const handed = { RUN_TEST_COMMAND: command, RUN_TEST_REPORT: report, RUN_TEST_LANES: lanes, ...(env.RT_PRODUCT_FACTS ? { RT_PRODUCT_FACTS: env.RT_PRODUCT_FACTS } : {}) };
    return { launched: [command, report, lanes], ran: sh(`rt=rational-trains\n${runner.join('\n')}\nprintf '%s\\n' "$suite_command" "$suite_report" "$product_lanes"`, handed).split('\n').slice(0, 3) };
  };
  const asked = across({ RT_TEST_LANES: 'smoke=test:smoke', RT_TEST_REPORT: 'none', RT_TEST_COMMAND: 'test:jest' });
  assert.deepEqual(asked.launched, ['test:jest', 'none', 'smoke=test:smoke']);
  assert.deepEqual(asked.ran, ['test:jest', 'none', 'smoke=test:smoke']);
  assert.deepEqual(across({}).ran, ['test', 'vitest-json', 'qa=test:qa']);
  assert.deepEqual(sh(`rt=rational-trains\n${runner.join('\n')}\nprintf '%s\\n' "$suite_command" "$suite_report" "$product_lanes"`, {}).split('\n').slice(0, 3), ['test', 'vitest-json', 'qa=test:qa']);
  assert.deepEqual(across({ RT_PRODUCT_FACTS: 'off', RT_TEST_LANES: 'smoke=test:smoke' }), { launched: ['', '', ''], ran: ['', '', ''] });
  const refused = spawnSync('bash', ['-c', `set -uo pipefail\nrt=rational-trains\n${launcher[2]}\necho went-up`], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, RT_PRODUCT_ROOT: root, RT_PRODUCT_FACTS: 'on', RT_TEST_LANES: 'qa=test:qa qa=test:qa' } });
  assert.equal(refused.status, 1);
  assert.doesNotMatch(refused.stdout, /went-up/);
  for (const [name, variable] of [
    ['_TEST_COMMAND', 'test_command'],
    ['_TEST_REPORT', 'test_report'],
    ['_TEST_LANES', 'test_lanes'],
  ]) {
    assert.match(CLOUD_TEST, new RegExp(`~${name}=\\$${variable}[~"]`), name);
    assert.match(BUILD, new RegExp(`- 'RUN${name}=\\$\\{${name}\\}'`), name);
    assert.match(BUILD, new RegExp(`^ {2}${name}: ''$`, 'm'), name);
  }
  assert.doesNotMatch(BUILD, /- 'RT_TEST_/, 'the lanes never see RT_TEST_* from the step');
});

test('#1633 RT_IMPORT_ROOTS set in the environment crosses the Cloud Build boundary to the OSV stage', () => {
  const CLOUD_TEST = fs.readFileSync(path.join(systemRoot(), 'ci/cloud-test.sh'), 'utf8');
  const BUILD = fs.readFileSync(path.join(systemRoot(), 'ci/cloudbuild-tests.yaml'), 'utf8');
  const launcher = CLOUD_TEST.split('\n').filter((l) => /^import_roots=\$\(node \$rt\/lib\/product\.mjs --fact importRoots\) \|\| exit 1$/.test(l));
  assert.equal(launcher.length, 1, 'cloud-test.sh resolves RT_IMPORT_ROOTS');
  const stage = /^\s*((?:[A-Z_]+=\S* )*)timeout -k \d+ \S+ node \$rt\/ci\/static\/run\.mjs /m.exec(RUN_TESTS);
  assert.ok(stage, 'run-tests.sh starts the static stage');
  const prefix = stage[1];
  assert.match(prefix, /^(?:RT_GITHUB_ALERTS_TOKEN=\$\{alerts_token:-\} )?RT_STATIC_LIMIT_MS=\$\{RUN_STATIC_LIMIT_MS:-\} RT_IMPORT_ROOTS=\$\{RUN_IMPORT_ROOTS:-\} (?:RT_PRODUCT_ADAPTER=\$\{RUN_PRODUCT_ADAPTER:-\} )?(?:RT_GATES=\$\{RUN_GATES:-\} )?$/, "the stage, and only the stage, reads the launcher's value");
  const home = tmp('rt-1633-home-');
  const root = product();
  const sh = (code, env) => {
    const out = spawnSync('bash', ['-c', `set -uo pipefail\nrt=rational-trains\n${code}`], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, RT_PRODUCT_ROOT: root, RT_PRODUCT_FACTS: 'on', ...env } });
    assert.equal(out.status, 0, out.stderr);
    return out.stdout;
  };
  const reader = `node --input-type=module -e "import('./rational-trains/ci/static/osv.mjs').then((m) => process.stdout.write(JSON.stringify(m.importRoots())))"`;
  const across = (env) => {
    const launched = sh(`${launcher[0]}\nprintf '%s' "$import_roots"`, env);
    const handed = { RUN_IMPORT_ROOTS: launched, ...(env.RT_PRODUCT_FACTS ? { RT_PRODUCT_FACTS: env.RT_PRODUCT_FACTS } : {}) };
    return { launched, ran: JSON.parse(sh(`${prefix}${reader}`, handed)) };
  };
  assert.deepEqual(across({ RT_IMPORT_ROOTS: 'supabase/functions functions workers/edge' }), { launched: 'supabase/functions functions workers/edge', ran: ['supabase/functions', 'functions', 'workers/edge'] });
  assert.deepEqual(across({ RT_IMPORT_ROOTS: 'none' }), { launched: 'none', ran: [] });
  assert.deepEqual(across({}), { launched: 'supabase/functions functions', ran: ['supabase/functions', 'functions'] });
  assert.deepEqual(JSON.parse(sh(`${prefix}${reader}`, {})), ['supabase/functions', 'functions']);
  assert.deepEqual(across({ RT_PRODUCT_FACTS: 'off', RT_IMPORT_ROOTS: 'none' }), { launched: '', ran: ['supabase/functions', 'functions'] });
  const refused = spawnSync('bash', ['-c', `set -uo pipefail\nrt=rational-trains\n${launcher[0]}\necho went-up`], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, RT_PRODUCT_ROOT: root, RT_PRODUCT_FACTS: 'on', RT_IMPORT_ROOTS: 'a  b' } });
  assert.equal(refused.status, 1);
  assert.doesNotMatch(refused.stdout, /went-up/);
  assert.match(CLOUD_TEST, /~_IMPORT_ROOTS=\$import_roots[~"]/);
  assert.match(BUILD, /- 'RUN_IMPORT_ROOTS=\$\{_IMPORT_ROOTS\}'/);
  assert.match(BUILD, /^ {2}_IMPORT_ROOTS: ''$/m);
  assert.doesNotMatch(BUILD, /- 'RT_IMPORT_ROOTS/, 'the lanes never see RT_IMPORT_ROOTS from the step');
});
