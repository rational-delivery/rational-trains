import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { checksOff } from '../../lib/seams/checks.mjs';
import { suiteOf } from '../report.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-checks-off-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'app'));
  return root;
}

const manifest = (root, file, scripts) => fs.writeFileSync(path.join(root, file), JSON.stringify({ scripts }));
/** Each check off as `name: why`, with no class read. */
const off = (root, values = {}, more = {}) => checksOff({ app: 'app', root, fact: (key) => values[key] ?? null, classes: [], own: false, ...more }).map((o) => `${o.check}: ${o.why}`);
const ALL = { lint: 'cmd:ruff check .', formatCheck: 'cmd:ruff format --check .', typecheck: 'cmd:mypy app' };

test('[2104-cb847b] explicit none lists each skipped check, even when scripts exist', (t) => {
  const root = fixture(t);
  for (const file of ['package.json', 'app/package.json']) manifest(root, file, { lint: 'lint', 'format:check': 'format', typecheck: 'types' });
  assert.deepEqual(off(root, { lint: 'none', formatCheck: 'none', typecheck: 'none' }), ['lint: RT_LINT=none', 'format: RT_FORMAT_CHECK=none', 'typecheck: RT_TYPECHECK=none']);
});

test('[2104-cb847b] missing scripts name the app and root manifests; runnable commands, scripts and declarations are omitted', (t) => {
  const root = fixture(t);
  assert.deepEqual(off(root), ['lint: no lint script in app/package.json', 'format: no format:check script in package.json', 'typecheck: no typecheck script in app/package.json']);
  manifest(root, 'package.json', { 'format:check': 'format' });
  manifest(root, 'app/package.json', { lint: 'lint', typecheck: 'types' });
  assert.deepEqual(off(root), []);
  fs.writeFileSync(path.join(root, 'types.json'), JSON.stringify({ check: 'types', command: 'mypy app' }));
  assert.deepEqual(off(root, { ...ALL, typecheck: 'types.json' }), []);
});

test('[2104-cb847b] an unreadable declaration is reported without throwing or losing other off checks', (t) => {
  const root = fixture(t);
  for (const contents of [null, '{ invalid json']) {
    if (contents != null) fs.writeFileSync(path.join(root, 'lint.json'), contents);
    assert.deepEqual(off(root, { lint: 'lint.json', formatCheck: 'none', typecheck: 'none' }), ['lint: its declaration cannot be read', 'format: RT_FORMAT_CHECK=none', 'typecheck: RT_TYPECHECK=none']);
  }
});

// protects: [2602-f5a075] a suite nobody counts said to be on, or one counted by its summary or its lanes held as off
test('[2602-f5a075] the test count is off where no report and no node --test summary counts the suite, as the run itself reads it', (t) => {
  const root = fixture(t);
  manifest(root, 'app/package.json', { test: 'node --test test/', e2e: 'playwright test', summary: 'node --test-reporter=tap x.mjs', apponly: 'node --test' });
  manifest(root, 'package.json', { api: 'node --test api/', pages: 'playwright test', apponly: 'playwright test' });
  const count = (values, more) => off(root, { ...ALL, ...values }, more).join();
  const NONE = "test count: RT_TEST_REPORT=none, and the suite's command prints no node --test summary to count it by";
  const NO_LANE = 'test count: RT_TEST_COMMAND=none: no suite runs, and no lane counts a test';
  for (const [values, want] of [
    [{}, ''],
    [{ testCommand: 'e2e' }, ''],
    [{ testCommand: 'cmd:pytest', testReport: 'junit-xml:pytest:r.xml' }, ''],
    [{ testCommand: 'e2e', testReport: 'none' }, NONE],
    [{ testCommand: 'summary', testReport: 'none' }, NONE],
    [{ testCommand: 'test', testReport: 'none' }, ''],
    [{ testCommand: 'cmd:node --import ./x.mjs --test', testReport: 'none' }, ''],
    [{ testCommand: 'cmd:pytest' }, NONE.replace('=none', ' unset')],
    [{ testCommand: 'gone', testReport: 'none' }, NONE],
    [{ testReport: 'none' }, 'test count: RT_TEST_REPORT=none: no suite runs, and no lane counts a test'],
    [{ testCommand: 'cmd:node --test --test-reporter=tap', testReport: 'none' }, NONE],
    [{ testCommand: "cmd:node --test --test-reporter 'junit' --test-reporter-destination=r.xml", testReport: 'none' }, NONE],
    [{ testCommand: 'cmd:node --test --test-reporter=spec --test-reporter-destination=r.txt', testReport: 'none' }, NONE],
    [{ testCommand: 'cmd:node --test --test-reporter=junit --test-reporter-destination=r.xml --test-reporter=spec --test-reporter-destination=stdout', testReport: 'none' }, ''],
    [{ testCommand: 'none', testLanes: 'api=api' }, ''],
    [{ testCommand: 'none', testLanes: 'api=api', gates: 'lanes lint format typecheck' }, ''],
    [{ testCommand: 'none', testLanes: 'api=api', gates: 'tests lint format typecheck' }, 'test lanes: left out by RT_GATES, so it fails nothing'],
    [{ testCommand: 'none', testLanes: 'api=api pages=pages' }, NO_LANE],
    [{ testCommand: 'none', testLanes: 'api=apponly' }, NO_LANE],
    [{ gates: 'lint format typecheck' }, 'test count: left out by RT_GATES, so it fails nothing'],
  ]) {
    assert.equal(count(values), want, JSON.stringify(values));
    const suite = suiteOf({ SUITE_COMMAND: values.testCommand, SUITE_REPORT: values.testReport });
    if (!values.gates && (!suite || (suite.ran && suite.report !== 'none'))) assert.equal(want, '', 'on wherever a report is read');
  }
  assert.equal(count({ testCommand: 'none' }, { own: true }), '', "the system's own lanes count its tests");
  fs.rmSync(path.join(root, 'app/package.json'));
  assert.equal(count({ testCommand: 'test', testReport: 'none' }), "test count: how the suite's result is read cannot be read");
});

// protects: [2659-1ae435] every start refused for a suite the run counts, or a script nobody counts read as counted
test('[2659-1ae435] a package script a command calls is followed to what it runs, in the folder it runs in, and a cycle ends', (t) => {
  const root = fixture(t);
  manifest(root, 'app/package.json', {
    test: 'npm run unit', unit: 'node --test test/', e2e: 'playwright test', mute: 'node --test --test-reporter=tap', gone: 'npm run nowhere',
    round: 'npm run trip', trip: 'yarn round && pnpm trip', t: 'playwright test', self: 'npm run self -- x', both: 'npm run round; npm run unit',
  });
  manifest(root, 'package.json', { api: 'node --test api/', pages: 'playwright test', unit: 'playwright test', app: 'npm --prefix app test', all: 'cd app && npm test' });
  const counted = (testCommand) => off(root, { ...ALL, testCommand, testReport: 'none' }).length === 0;
  for (const [command, want] of [
    ['test', true], ['cmd:npm test', true], ['cmd:npm t -s', true], ['cmd:CI=1 pnpm unit | tee log', true], ['cmd:pnpm -C ../app run test', true], ['cmd:yarn --cwd=. unit', true], ['cmd:npm run e2e && (npm run unit)', true], ['both', true],
    ['cmd:(cd .. && npm run pages) && npm test', true], ['cmd:(cd ..; (cd app); npm run unit)', false], ['cmd:npm run unit 2>err.log', true], ['cmd:npm run unit 2>&1', true], ['cmd:npm run unit > /dev/stderr', true], ['cmd:pnpm t', true], ['cmd:yarn t', false],
    ['cmd:npm run unit >results.log', false], ['cmd:npm run unit &> r.log', false], ['cmd:npm run unit 1>>r.log', false], ['cmd:node --test > r.log', false], ['cmd:echo x > r.log && npm run unit', true],
    ['cmd:npm run e2e', false], ['cmd:npm run mute', false], ['gone', false], ['cmd:npm unit', false], ['cmd:npm ci', false], ['cmd:npm run unit --prefix ..', false], ['cmd:cd .. && npm run unit', false],
    ['cmd:npm run unit -- --test-reporter=tap', false], ['cmd:yarn unit --test-reporter=tap', false], ['cmd:pnpm --filter api unit', false], ['cmd:npm run unit -w api', false],
    ['round', false], ['self', false], ['cmd:npm run trip', false],
  ]) assert.equal(counted(command), want, command);
  const lane = (script) => off(root, { ...ALL, testCommand: 'none', testLanes: `x=${script}` }).length === 0;
  for (const [script, want] of [['cmd:npm', false], ['api', true], ['app', true], ['all', true], ['pages', false]]) assert.equal(lane(script), want, script);
  fs.writeFileSync(path.join(root, 'lanes.json'), JSON.stringify([{ name: 'api', command: 'npm run api' }]));
  assert.deepEqual(off(root, { ...ALL, testCommand: 'none', testLanes: 'lanes.json' }), []);
  fs.writeFileSync(path.join(root, 'lanes.json'), JSON.stringify([{ name: 'pages', command: 'npm run pages' }]));
  assert.deepEqual(off(root, { ...ALL, testCommand: 'none', testLanes: 'lanes.json' }), ['test count: RT_TEST_COMMAND=none: no suite runs, and no lane counts a test']);
});
