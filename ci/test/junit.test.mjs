// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { REGISTRY } from '../../lib/settings.mjs';
import { lanesOf } from '../../lib/seams/lanes.mjs';
import { keep, parseXml, profileOf, readJunit } from '../junit.mjs';
import { productLanesOf, renderReport, summarise, summaryLines } from '../report.mjs';
import { runScope } from '../run-scope.mjs';
import { rowsFor } from '../../quality/write-test-run.mjs';
import { junitRows, runRow } from '../../quality/testRuns.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-459-'));
  made.push(dir);
  return dir;
};
/** A kept folder as junit.mjs --keep leaves it: each report under its numbered name, the inventory beside them. */
function kept(reports, inventory = null, dir = tmp()) {
  fs.mkdirSync(dir, { recursive: true });
  reports.forEach((xml, i) => fs.writeFileSync(path.join(dir, `000${i + 1}-r${i}.xml`), xml));
  if (inventory) fs.writeFileSync(path.join(dir, 'inventory.txt'), inventory);
  return dir;
}
const PYTEST = (file) => `<?xml version="1.0" encoding="utf-8"?>
<testsuites><testsuite name="pytest" errors="0" failures="1" skipped="1" tests="4" time="0.5">
<testcase classname="tests.test_calc" name="test_add"${file('tests/test_calc.py')} time="0.10"/>
<testcase classname="tests.test_calc.TestDiv" name="test_zero"${file('tests/test_calc.py')} time="0.20"><failure message="ZeroDivisionError: x &lt; 1">trace &amp; more</failure></testcase>
<testcase classname="tests.test_io" name="test_read[a-b]"${file('tests/test_io.py')} time="0.05"><skipped type="pytest.skip" message="no disk">skip</skipped></testcase>
<testcase classname="tests.test_io" name="test_write"${file('tests/test_io.py')} time="0.15"/>
</testsuite></testsuites>`;
const XUNIT1 = PYTEST((f) => ` file="${f}" line="3"`);
const XUNIT2 = PYTEST(() => '');
const COLLECTED = 'tests/test_calc.py::test_add\ntests/test_calc.py::TestDiv::test_zero\ntests/test_io.py::test_read[a-b]\ntests/test_io.py::test_write\n\n4 tests collected in 0.01s\n';
const PYTEST_FILES = [
  { path: 'tests/test_calc.py', suite: null, component: null, target: null, status: 'failed', seconds: 0.3, tests: 2, tests_failed: 1, tests_skipped: 0 },
  { path: 'tests/test_io.py', suite: null, component: null, target: null, status: 'passed', seconds: 0.2, tests: 2, tests_failed: 0, tests_skipped: 1 },
];
const GRADLE = (target, adds) => `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="com.acme.CalcTest" tests="3" skipped="1" failures="0" errors="0" time="0.3">
  <properties><property name="component" value="core"/><property name="target" value="${target}"/></properties>
  <testcase name="adds()" classname="com.acme.CalcTest" time="0.1">${adds}</testcase>
  <testcase name="flaky()" classname="com.acme.CalcTest" time="0.2"><flakyFailure message="boom" type="AssertionError">at x</flakyFailure></testcase>
  <testcase name="later()" classname="com.acme.CalcTest$Nested" time="0"><skipped/></testcase>
  <system-out><![CDATA[out <with> brackets & </testsuite>]]></system-out>
</testsuite>`;
const JEST = `<testsuites name="jest tests" tests="3" failures="1" time="1.2">
  <testsuite name="Calc" tests="2" failures="1" time="0.8">
    <testcase classname="Calc adds" name="Calc adds" time="0.3" file="/app/src/calc.test.js"/>
    <testcase classname="Calc adds" name="Calc adds" time="0.1" file="/app/src/calc.test.js"><failure>Error: expected 2</failure></testcase>
  </testsuite>
  <testsuite name="IO" tests="1" time="0.4"><testcase classname="IO reads" name="IO reads" time="0.4" file="src/io.test.js"/></testsuite>
</testsuites>`;
const pytest = profileOf('junit-xml:pytest:reports/*.xml');

// protects: the profile's value held to its grammar in the setting and the reader alike
test('#459 RT_TEST_REPORT takes junit-xml:<dialect>:<path or glob>[:<inventory>], three dialects, no absolute path', () => {
  const entry = REGISTRY.find((e) => e.variable === 'RT_TEST_REPORT');
  for (const v of ['vitest-json', 'none', 'junit-xml:pytest:reports/junit.xml', 'junit-xml:gradle:**/build/test-results/test/*.xml:tests.inventory', 'junit-xml:jest-junit:junit.xml']) {
    assert.ok(entry.valid.test(v), v);
    assert.equal(profileOf(v) !== null, v.startsWith('junit-xml:'), v);
  }
  for (const v of ['junit', 'junit-xml:pytest', 'junit-xml:nose:r.xml', 'junit-xml:pytest:/abs/r.xml', 'junit-xml:pytest:a b.xml']) assert.ok(!entry.valid.test(v) && !profileOf(v), v);
  assert.deepEqual(profileOf('junit-xml:gradle:out/*.xml:inv.txt'), { dialect: 'gradle', glob: 'out/*.xml', inventory: 'inv.txt' });
});

// protects: the done-when: pytest's file-bearing profile, or its inventory, gives the rows a hand count gives
test('#459 pytest: xunit1 file attributes or an inventory give the hand-counted rows; neither is file identity unsupported', () => {
  const totals = { total: 4, passed: 2, failed: 1, skipped: 1 };
  const xunit1 = readJunit(kept([XUNIT1]), pytest);
  assert.deepEqual([xunit1.state, xunit1.totals, xunit1.files, xunit1.unsupported], ['read', totals, PYTEST_FILES, 0]);
  assert.deepEqual(xunit1.failures, [{ file: 'tests/test_calc.py', name: 'test_zero', message: 'ZeroDivisionError: x < 1' }]);
  const inventoried = readJunit(kept([XUNIT2], COLLECTED), pytest);
  assert.deepEqual([inventoried.totals, inventoried.files, inventoried.unsupported], [totals, PYTEST_FILES, 0]);
  const bare = readJunit(kept([XUNIT2]), pytest);
  assert.deepEqual([bare.state, bare.totals, bare.files, bare.unsupported], ['read', totals, [], 4]);
  assert.equal(bare.failures[0].file, 'tests.test_calc.TestDiv', 'a failure with no file is named by its class, never a made-up path');
  const ambiguous = readJunit(kept([XUNIT2], 'tests/test_calc.py::a\ntests/test_calc::b\ntests/test_io.py::c\n'), pytest);
  assert.deepEqual([ambiguous.files.map((f) => f.path), ambiguous.unsupported], [['tests/test_io.py'], 2]);
  const rerun = readJunit(kept([`<testsuite name="pytest"><testcase classname="t.a" name="x" file="t/a.py"><failure/></testcase><testcase classname="t.a" name="x" file="t/a.py" time="1"/></testsuite>`]), pytest);
  assert.deepEqual([rerun.totals, rerun.retried, rerun.files[0].status], [{ total: 1, passed: 1, failed: 0, skipped: 0 }, 1, 'passed']);
  const twice = readJunit(kept(['<testsuite><testcase classname="t.a" name="x" file="t/a.py"><failure/></testcase></testsuite>', '<testsuite><testcase classname="t.a" name="x" file="t/a.py"/></testsuite>']), pytest);
  assert.deepEqual([twice.totals, twice.retried, twice.files[0].status], [{ total: 2, passed: 1, failed: 1, skipped: 0 }, 0, 'failed'], 'one case in two reports is two runs, never a retry that hides the failure');
});

// protects: an unknown time read as 0 seconds, and a measured 0 lost, on the way to the journal's row (unit)
test('[2855-a7d119] an absent or partly absent time stays null through the retries, the file and the row; a measured zero stays 0', () => {
  const timed = (cases) => readJunit(kept([`<testsuite name="s">${cases.map(([name, time]) => `<testcase classname="t.a" name="${name}" file="t/a.py"${time === null ? '' : ` time="${time}"`}/>`).join('')}</testsuite>`]), pytest).files;
  const secondsOf = (cases) => timed(cases)[0].seconds;
  assert.equal(secondsOf([['x', null], ['y', null]]), null, 'no time at all');
  assert.equal(secondsOf([['x', '1.5'], ['y', null]]), null, 'one case of two');
  assert.equal(secondsOf([['x', null], ['x', '1.5']]), null, 'one attempt of two');
  assert.deepEqual(['', ' ', 'NaN', '-1', '1,234.5'].map((t) => secondsOf([['x', t]])), [null, null, null, null, null], 'no number of seconds');
  assert.deepEqual([secondsOf([['x', '0'], ['y', '0.000']]), secondsOf([['x', '0'], ['x', '1.5']])], [0, 1.5]);
  const rows = junitRows([...timed([['x', null]]), ...timed([['x', '0']])], { runId: '2026-12-29T10-00-00Z_x_abc1234_0a1b2c' });
  assert.deepEqual(rows.map((r) => r.seconds), [null, 0]);
});

// protects: Gradle's flakyFailure is one passed case, and two targets of one file are two rows with their own outcomes
test('#459 gradle: retries inside one case, the identity from the suite properties, the file from the inventory', () => {
  const gradle = profileOf('junit-xml:gradle:build/*.xml');
  const inventory = 'src/test/java/com/acme/CalcTest.java::com.acme.CalcTest\n';
  const r = readJunit(kept([GRADLE('jvm17', ''), GRADLE('jvm21', '<failure message="2 != 3"/>')], inventory), gradle, { suite: 'jvm' });
  const row = (target, status, failed) => ({ path: 'src/test/java/com/acme/CalcTest.java', suite: 'jvm', component: 'core', target, status, seconds: 0.3, tests: 3, tests_failed: failed, tests_skipped: 1 });
  assert.deepEqual([r.state, r.totals, r.retried, r.unsupported], ['read', { total: 6, passed: 3, failed: 1, skipped: 2 }, 2, 0]);
  assert.deepEqual(r.files, [row('jvm17', 'passed', 0), row('jvm21', 'failed', 1)]);
  assert.equal(readJunit(kept([GRADLE('jvm17', '')]), gradle).unsupported, 3, 'Gradle names no file: none without an inventory');
});

// protects: jest-junit's repeated names are two tests, its absolute file attribute made relative to the app
test('#459 jest-junit: each case counts, the file attribute read, a case with none unsupported', () => {
  const r = readJunit(kept([JEST]), profileOf('junit-xml:jest-junit:junit.xml'));
  assert.deepEqual([r.totals, r.retried], [{ total: 3, passed: 2, failed: 1, skipped: 0 }, null], 'jest-junit writes no rerun (#1840)');
  assert.deepEqual(r.files.map((f) => [f.path, f.status, f.tests, f.tests_failed]), [['src/calc.test.js', 'failed', 2, 1], ['src/io.test.js', 'passed', 1, 0]]);
});

// protects: the done-when: a malformed file is unavailable, never passed
test('#459 a malformed, foreign or missing report is unavailable, with its reason', () => {
  for (const [xml, why] of [
    ['<testsuite><testcase name="a"></testsuite>', /^r0\.xml: a stray closing tag/],
    ['<testsuite><testcase name="a"/>', /the element testsuite is never closed/],
    ['<html><body/></html>', /its root element is html, not testsuites/],
    ['<testsuite><testcase classname="x"/></testsuite>', /a <testcase> with no name/],
    ['<!DOCTYPE x [<!ENTITY a "b">]><testsuite/>', /a markup declaration/],
    ['<testsuite a="&nope;"/>', /an unknown entity &nope;/],
    ['oops <testsuite/>', /text outside the root/],
    ['', /no root element/],
  ]) {
    const r = readJunit(kept([xml]), pytest);
    assert.equal(r.state, 'unavailable', xml);
    assert.match(r.reason, why);
    assert.deepEqual([r.totals, r.files], [null, []]);
  }
  assert.match(readJunit(path.join(tmp(), 'none'), pytest).reason, /no report this run wrote matches reports\/\*\.xml/);
  assert.equal(parseXml('<?xml version="1.0"?><!-- c --><a x=\'1\'><b/></a>\n').children[0].name, 'b');
});

// protects: the raw XML kept in the report folder, a report from before the run left out
test('#459 keep: the run\'s matching reports copied raw, an older one left out, the inventory beside them', () => {
  const app = tmp();
  fs.mkdirSync(path.join(app, 'reports/sub'), { recursive: true });
  fs.mkdirSync(path.join(app, 'node_modules/x'), { recursive: true });
  for (const f of ['reports/a.xml', 'reports/sub/b.xml', 'node_modules/x/c.xml', 'reports/old.xml']) fs.writeFileSync(path.join(app, f), XUNIT1);
  fs.writeFileSync(path.join(app, 'inv.txt'), COLLECTED);
  const since = Date.now() - 60_000;
  fs.utimesSync(path.join(app, 'reports/old.xml'), new Date(since - 1000), new Date(since - 1000));
  const to = path.join(tmp(), 'junit/suite');
  assert.deepEqual(keep(profileOf('junit-xml:pytest:**/*.xml:inv.txt'), { from: app, to, since }), { kept: 2, stale: 1 });
  assert.deepEqual(fs.readdirSync(to).sort(), ['0001-a.xml', '0002-b.xml', 'inventory.txt']);
  assert.equal(fs.readFileSync(path.join(to, '0001-a.xml'), 'utf8'), XUNIT1);
});

const GREEN = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', RUN_SECONDS: '100', RUN_DIR: 'run-459', RUN_COMMIT: 'abc' };
const OPTIONS = { changed: null, release: false, typingContext: null };
function judged(xml, { status = '0', inventory = null } = {}) {
  const dir = tmp();
  for (const l of ['lint', 'reviewer', 'ci', 'services']) fs.writeFileSync(path.join(dir, `${l}.txt`), '');
  if (xml) kept([xml], inventory, path.join(dir, 'junit/suite'));
  const summary = summarise(dir, { ...GREEN, SUITE_COMMAND: 'cmd:pytest --junitxml=reports/r.xml', SUITE_REPORT: 'junit-xml:pytest:reports/*.xml', VITEST_STATUS: status }, { ...OPTIONS, baselineDir: tmp() });
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary));
  return { dir, summary };
}

// protects: the report counts a JUnit suite's tests and fails on a failed case or an unreadable report, whatever the exit
test('#459 the report: a JUnit suite counted, failed by a failed test, and FAILED on a malformed report with exit 0', () => {
  const { summary: red } = judged(XUNIT1);
  assert.deepEqual([red.verdict, red.failedGates, red.tests, red.files], ['FAILED', ['tests'], { total: 4, passed: 2, failed: 1, skipped: 1 }, { total: 2, failed: 1 }]);
  assert.deepEqual(red.failures.map((f) => [f.file, f.name]), [['tests/test_calc.py', 'test_zero']]);
  assert.match(summaryLines(red)[0], /tests 2\/4 passed, 1 failed, 1 files failed/);
  const { summary: green } = judged(XUNIT1.replace(/<failure.*?<\/failure>/, ''));
  assert.deepEqual([green.verdict, green.slowest[0]], ['PASSED', { file: 'tests/test_calc.py', seconds: 0.3 }]);
  for (const xml of ['<testsuite><testcase name="a"></testsuite>', null]) {
    const { summary: broken } = judged(xml);
    assert.deepEqual([broken.verdict, broken.failedGates, broken.vitest.wroteReport, broken.junit.state], ['FAILED', ['suite-crash'], false, 'unavailable']);
    assert.match(summaryLines(broken).join('\n'), /SUITE wrote no junit-xml:pytest:reports\/\*\.xml report \((r0\.xml: a stray closing tag|no report this run wrote).*which fails the run/);
    assert.match(renderReport(broken), /<h2>The main suite wrote no report<\/h2>/);
    assert.deepEqual([runRow(broken, {}).tests_total, runRow(broken, {}).files_total], [null, null]);
  }
  const { summary: bare } = judged(XUNIT2.replace(/<failure.*?<\/failure>/, ''));
  assert.deepEqual([bare.verdict, bare.files, bare.junit.unsupported], ['PASSED', { total: 0, failed: 0, unsupported: 4 }, 4]);
  assert.match(summaryLines(bare).join('\n'), /SUITE 4 tests name no file and no inventory maps them: file identity unsupported/);
  assert.match(renderReport(bare), /<div class="tile bad"><div class="v">4<\/div><div class="l">tests with no file identity<\/div>/);
  assert.deepEqual([runRow(bare, {}).tests_total, runRow(bare, {}).files_total], [4, null]);
});

// protects: the journal's file rows from the kept reports, with the identity, and none for a test with no file
test('#459 write-test-run: the suite\'s and a lane\'s JUnit files are test_files rows, each with its identity', () => {
  const { dir, summary } = judged(XUNIT2, { inventory: COLLECTED });
  kept([GRADLE('jvm17', '')], 'src/test/java/com/acme/CalcTest.java::com.acme.CalcTest\n', path.join(dir, 'junit/lane-jvm'));
  const lanes = path.join(dir, 'lanes.json');
  fs.writeFileSync(lanes, JSON.stringify([{ name: 'jvm', command: 'gradle test', report: { format: 'junit-xml', dialect: 'gradle', path: 'build/*.xml' } }]));
  fs.writeFileSync(path.join(dir, 'lane-jvm.status'), '0\n');
  const productLanes = productLanesOf(dir, lanes, dir);
  assert.deepEqual([productLanes[0].pass, productLanes[0].fail, productLanes[0].junit.state], [2, 0, 'read']);
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ ...summary, productLanes }));
  const { files } = rowsFor({ report: dir, recordedAt: '2026-11-18T00:00:00Z' });
  const at = { run_id: 'run-459', recorded_at: '2026-11-18T00:00:00Z', source: 'build', started_at: null, commit: 'abc' };
  assert.deepEqual(files, [
    { ...at, path: 'tests/test_calc.py', status: 'failed', seconds: 0.3, tests: 2, tests_failed: 1, tests_skipped: 0 },
    { ...at, path: 'tests/test_io.py', status: 'passed', seconds: 0.2, tests: 2, tests_failed: 0, tests_skipped: 1 },
    { ...at, suite: 'jvm', component: 'core', target: 'jvm17', path: 'src/test/java/com/acme/CalcTest.java', status: 'passed', seconds: 0.3, tests: 3, tests_failed: 0, tests_skipped: 1 },
  ]);
  fs.rmSync(path.join(dir, 'junit/lane-jvm'), { recursive: true });
  const unread = productLanesOf(dir, lanes, dir)[0];
  assert.deepEqual([unread.status, unread.junit.state], [0, 'unavailable']);
  assert.match(summaryLines({ ...summary, productLanes: [unread] }).join('\n'), /LANE jvm \(cmd:gradle test\) JUnit report unavailable \(no report this run wrote matches build\/\*\.xml\), exit 0, which fails the run/);
});

// protects: [1818-fed078] a lane's file rows quietly partial, its cases with no file identity counted nowhere
test("[1818-fed078] a JUnit lane's cases with no file identity are counted and reported as unsupported for that lane", () => {
  const { dir, summary } = judged(XUNIT1);
  kept([GRADLE('jvm17', '')], null, path.join(dir, 'junit/lane-jvm'));
  const lanes = path.join(dir, 'lanes.json');
  fs.writeFileSync(lanes, JSON.stringify([{ name: 'jvm', command: 'gradle test', report: { format: 'junit-xml', dialect: 'gradle', path: 'build/*.xml' } }]));
  fs.writeFileSync(path.join(dir, 'lane-jvm.status'), '0\n');
  const [lane] = productLanesOf(dir, lanes, dir);
  assert.deepEqual([lane.pass, lane.junit.totals.total, lane.junit.unsupported], [2, 3, 3]);
  const s = { ...summary, productLanes: [lane] };
  const lines = summaryLines(s).join('\n');
  assert.match(lines, /^ {3}LANE jvm 3 tests name no file and no inventory maps them: file identity unsupported, counted in the tests and in no file$/m);
  assert.doesNotMatch(lines, /SUITE \d+ tests? names? no file/, 'the suite named its files');
  assert.match(renderReport(s), /<div class="tile bad"><div class="v">3<\/div><div class="l">tests with no file identity in lane jvm<\/div>/);
});

// protects: a lane's junit-xml report names its dialect and a path with no space or colon, a script's JUnit suite takes no selection, and run-tests.sh refuses a report with no command
test('#459 the seams around it: a lane\'s junit-xml report, the selection, the refusal of a report with no command', () => {
  const dir = tmp();
  const write = (report) => fs.writeFileSync(path.join(dir, 'lanes.json'), JSON.stringify([{ name: 'py', command: 'pytest', report }]));
  write({ format: 'junit-xml', dialect: 'pytest', path: 'out/*.xml', inventory: 'inv.txt' });
  assert.deepEqual(lanesOf('lanes.json', dir), [{ name: 'py', script: 'cmd:pytest', report: 'junit-xml:pytest:out/*.xml:inv.txt' }]);
  write({ format: 'junit-xml', path: 'out/*.xml' });
  assert.throws(() => lanesOf('lanes.json', dir), /\$\[0\]\.report: junit-xml names its dialect and its path/);
  write({ format: 'junit-xml', dialect: 'gradle', path: 'build/test results/*.xml' });
  assert.throws(() => lanesOf('lanes.json', dir), { name: 'ConfigError', message: /\$\[0\]\.report\.path: the lane py's junit-xml path holds a space or a colon/ });
  write({ format: 'junit-xml', dialect: 'pytest', path: 'out/*.xml', inventory: 'c:inv.txt' });
  assert.throws(() => lanesOf('lanes.json', dir), { name: 'ConfigError', message: /\$\[0\]\.report\.inventory: the lane py's junit-xml inventory/ });
  const affected = JSON.stringify({ scope: 'affected', reason: 'r', changed: ['a.js'], always: [] });
  assert.match(runScope({ text: affected, root: '/app', command: 'test', report: 'junit-xml:jest-junit:junit.xml', script: 'vitest run' }).selection.reason, /takes no selection; a cmd: command does/);
  assert.equal(runScope({ text: affected, root: '/app', command: 'cmd:pytest', report: 'junit-xml:pytest:r.xml' }).selection.scope, 'affected');
  const lines = fs.readFileSync(path.join(systemRoot(), 'ci/run-tests.sh'), 'utf8').split('\n');
  const from = lines.findIndex((l) => l.startsWith('if [ "${suite_report#junit-xml:}" != "$suite_report" ] && {'));
  assert.ok(from > 0, 'run-tests.sh refuses a JUnit report with no command');
  const check = lines.slice(from, from + 4).join('\n');
  for (const [command, exit] of [['', 1], ['none', 1], ['cmd:pytest', 0]]) {
    const r = spawnSync('bash', ['-c', `suite_command=${JSON.stringify(command)} suite_report=junit-xml:pytest:r.xml\n${check}`], { encoding: 'utf8' });
    assert.equal(r.status, exit, command);
  }
});
