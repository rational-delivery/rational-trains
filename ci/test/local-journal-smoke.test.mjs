import '../../lib/test-names.mjs';
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { OLD_PRODUCT_LABEL } from '../../lib/product.mjs';
import { copySystem } from './fixtures/product.mjs';
import { git, localInstall, stubCalls } from './lib/local-install.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const TRAIN = 9242;
const [ONE, TWO] = [9243, 9244];
const BRANCH = 'feat/242-smoke';
const LIMIT_MS = 180_000;

// Not the cloud-test.sh wrapper's own: a nested `node --test` must not report to this file's runner.
const WRAPPER_NAMES = Object.keys(process.env).filter((k) => /^(RUN_|VITEST_|NODE_TEST_CONTEXT$|REPORTS_BUCKET$|BUILD_ID$|RT_TEST_|XDG_)/.test(k));
const install = localInstall('rt-242-', { env: { RT_GCP_PROJECT: null, RT_BOARD_NUMBER: null, RT_LEASES_OFF: null, ...Object.fromEntries(WRAPPER_NAMES.map((k) => [k, null])) } });
const { root, home, box, journal, rows } = install;
const PRODUCT = path.join(root, 'product');
const STUBS = path.join(root, 'bin');
const GITHUB = path.join(root, 'github.json');
const GH_LOG = path.join(root, 'gh-calls');
const ENV = { PATH: `${STUBS}${path.delimiter}${install.env.PATH}`, SMOKE_GITHUB: GITHUB, SMOKE_GH_LOG: GH_LOG, GATE_LEFT_PCT: '80', GATE_LOADAVG: '0.01 0.01 0.01' };
/** @param {string[]} args */
const node = (args) => install.node(PRODUCT, args, ENV);
/** @param {string} text */
const script = (text) => install.script(PRODUCT, text, ENV);

const SUITE = `import fs from 'node:fs';
const out = process.argv.find((a) => a.startsWith('--outputFile.json=')).slice('--outputFile.json='.length);
fs.writeFileSync(out, JSON.stringify({ numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, startTime: Date.now(), success: true,
  testResults: [{ name: process.cwd() + '/a.test.js', status: 'passed', startTime: Date.now(), endTime: Date.now(), assertionResults: [{ fullName: 'a', status: 'passed' }] }] }));
`;
const LANE_TEST = path.join(PRODUCT, 'rational-trains/ci/test/a.test.mjs');
const lane = (/** @type {boolean} */ ok) => fs.writeFileSync(LANE_TEST, `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('a', () => assert.ok(${ok}));\n`);

const TABLE = ['| # | car | depends on | touches | lane | status |', '|---|---|---|---|---|---|', `| 1 | #${ONE}: one | — | \`suite.mjs\` | A | ⏳ |`, `| 2 | #${TWO}: two | — | \`package.json\` | B | ⏳ |`].join('\n');
const BODY = ['**Kind:** standard', '**Short name:** Smoke', '**Version:** 0.9.1', '**State:** draft', '**Manual:** none', '', "## Before the start: Owner's go", '', '- [x] **Authority** as below.', '- [x] **Lanes: 2.**', '', TABLE, '', "## What's new", '', 'A smoke.'].join('\n');
const CAR = '**Developer effort:** medium\n**Size:** about 80 code lines';
const ISSUES = {
  [TRAIN]: { number: TRAIN, title: 'Autopilot train: Smoke 0.9.1', body: BODY, cars: [ONE, TWO], labels: ['P2', OLD_PRODUCT_LABEL] },
  // #2602: the product runs no check yet, so its first train is led by the break-in car.
  [ONE]: { number: ONE, title: 'Break-in: one', body: CAR, labels: ['P2', 'rational-trains'] },
  [TWO]: { number: TWO, title: 'two', body: CAR, labels: ['P2', 'rational-trains'] },
};

before(() => {
  fs.mkdirSync(STUBS, { recursive: true });
  fs.writeFileSync(path.join(STUBS, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(here, 'fixtures/scopeless-gh.mjs')}" "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(GITHUB, JSON.stringify({ issues: ISSUES }));
  fs.cpSync(path.join(here, 'fixtures/blank-product'), PRODUCT, { recursive: true });
  copySystem(path.join(PRODUCT, 'rational-trains'), { tests: false });
  for (const dir of ['ci', 'cloud-reviewer']) fs.mkdirSync(path.join(PRODUCT, `rational-trains/${dir}/test`), { recursive: true });
  fs.writeFileSync(path.join(PRODUCT, 'rational-trains/cloud-reviewer/test/a.test.mjs'), "import { test } from 'node:test';\ntest('a', () => {});\n");
  lane(true);
  fs.writeFileSync(path.join(PRODUCT, 'package.json'), JSON.stringify({ name: 'blank-product', private: true, scripts: { test: 'node suite.mjs' } }));
  fs.writeFileSync(path.join(PRODUCT, 'package-lock.json'), JSON.stringify({ name: 'blank-product', lockfileVersion: 3, requires: true, packages: { '': { name: 'blank-product' } } }));
  fs.writeFileSync(path.join(PRODUCT, 'suite.mjs'), SUITE);
  fs.appendFileSync(path.join(PRODUCT, 'rational-trains.product.conf'), '\nRT_STATIC_BASELINES=none\nRT_APP_ENV_SECRET=none\nRT_TEST_COMMAND=test\nRT_TEST_REPORT=vitest-json\nRT_SYSTEM_LANES=run\nRT_OWNERS=owner\n');
  fs.writeFileSync(path.join(PRODUCT, 'rational-trains.env'), 'RT_GCP_PROJECT=none\nRT_BOARD_NUMBER=none\n');
  fs.writeFileSync(path.join(PRODUCT, '.gitignore'), 'rational-trains.env\n');
  git(PRODUCT, 'init', '-q', '-b', 'main');
  git(PRODUCT, 'add', '-A');
  git(PRODUCT, 'commit', '-q', '-m', 'the product');
  git(root, 'init', '-q', '--bare', 'origin.git');
  git(PRODUCT, 'remote', 'add', 'origin', path.join(root, 'origin.git'));
  git(PRODUCT, 'push', '-q', 'origin', 'main');
  git(PRODUCT, 'checkout', '-q', '-b', BRANCH);
});

/** Two rows, as a cloud run's: the build's, which its result file carries, and the wrapper's, with the exit. @param {string} run */
const testRuns = (run) => rows(`SELECT source, verdict, exit_code FROM test_runs WHERE run_id = '${run}' ORDER BY source`);
const cache = () => JSON.parse(fs.readFileSync(path.join(home, '.cache/rt-cloud-test-smoke', `${BRANCH.replace('/', '-')}.json`), 'utf8'));
/** @param {any} c */
const summaryOf = (c) => JSON.parse(fs.readFileSync(path.join(fileURLToPath(path.dirname(c.report)), 'summary.json'), 'utf8'));
const inboxFiles = () => fs.readdirSync(box).filter((f) => f.startsWith('test-run.'));

// protects: a local run that leaves no report, cache, row or result file, or a station that appends a shadow kind's row again
test('cloud-test.sh --full with no Google Cloud: a passing report, the local cache, one test_runs row and one result file; ingestInbox shadows it', { timeout: LIMIT_MS }, async () => {
  const r = await install.run('bash', PRODUCT, ['rational-trains/ci/cloud-test.sh', '--full', 'smoke'], ENV);
  assert.equal(r.code, 0, r.out + r.err);
  const c = cache();
  assert.deepEqual([c.runner, c.verdict, c.exit], ['local', 'PASSED', 0]);
  assert.ok(c.report.startsWith(`file://${home}/`), c.report);
  assert.equal(summaryOf(c).verdict, 'PASSED');
  const PASSED = [{ source: 'build', verdict: 'PASSED', exit_code: null }, { source: 'wrapper', verdict: 'PASSED', exit_code: 0 }];
  assert.deepEqual(testRuns(c.run), PASSED);
  assert.deepEqual(inboxFiles().map((f) => JSON.parse(fs.readFileSync(path.join(box, f), 'utf8')).subject), [{ run_id: c.run, source: 'build' }]);
  const took = await script("import { ingestInbox } from './rational-trains/quality/ingest-inbox.mjs'; console.log(JSON.stringify(await ingestInbox()));");
  assert.deepEqual([took.appended, took.shadowed, took.rejected], [0, 1, []]);
  assert.deepEqual(rows("SELECT kind, outcome FROM inbox_ledger"), [{ kind: 'test-run', outcome: 'shadowed' }]);
  assert.deepEqual(testRuns(c.run), PASSED);
});

// protects: a failing local run that exits 0, or whose row or report reads as a pass
test('the same run with a lane made to fail: exit 1, a failing report, its test_runs row FAILED', { timeout: LIMIT_MS }, async () => {
  lane(false);
  const r = await install.run('bash', PRODUCT, ['rational-trains/ci/cloud-test.sh', '--full', 'smoke'], ENV);
  lane(true);
  assert.equal(r.code, 1, r.out + r.err);
  const c = cache();
  assert.deepEqual([c.verdict, c.exit, summaryOf(c).verdict], ['FAILED', 1, 'FAILED']);
  assert.deepEqual(testRuns(c.run), [{ source: 'build', verdict: 'FAILED', exit_code: null }, { source: 'wrapper', verdict: 'FAILED', exit_code: 1 }]);
});

/** train-board.mjs's moveStatus, in a process of its own (#242). @param {number} issue @param {string} status */
const moveStatus = (issue, status) => script(`import { moveStatus } from './rational-trains/quality/statuses.mjs'; console.log(JSON.stringify(await moveStatus(${issue}, '${status}', { source: 'smoke' })));`);

const MAKE_UP = `
import { spawnSync } from 'node:child_process';
import { makeUpOf } from './rational-trains/train/dispatch.mjs';
import { gitRepo } from './rational-trains/train/plan-check.mjs';
import { lintMakeUp } from './rational-trains/train/plan-lint.mjs';
const f = makeUpOf(${TRAIN}, { repo: gitRepo({ git: (args) => spawnSync('git', args, { encoding: 'utf8' }), fetch: true }) });
const items = lintMakeUp(f).sections.flatMap((s) => s.items.map((i) => i.text));
console.log(JSON.stringify({ cars: Object.fromEntries(Object.entries(f.cars).map(([n, c]) => [n, [c.status, c.onBoard]])), board: items.filter((t) => /board/i.test(t)) }));
`;

const RECORDED_GO = `
import { record } from './rational-trains/quality/record.mjs';
import { trainInputRow } from './rational-trains/quality/journal.mjs';
import { coveredOf, digestOf, grantValue } from './rational-trains/train/plan-digest.mjs';
const plan = coveredOf(new Map());
const saidAt = new Date().toISOString();
const row = (input, value) => trainInputRow({ train: ${TRAIN}, input, value, saidAt });
const rows = [row('go_edit', 'E1'), row('go_grant:E1', grantValue({ digest: digestOf(plan), at: saidAt, by: 'owner' })), row('go_plan:E1', JSON.stringify(Object.fromEntries(plan)))];
console.log(JSON.stringify((await record({ train_inputs: rows })).ok));
`;

// protects: a no-board train the signal finds only by its title, a make-up that asks the board for a Status, or a listed owner's go held (#1979)
test('--set-state ready, then signal.mjs --json: green, found by the journal; the make-up reads both cars from the journal', async () => {
  assert.deepEqual(await moveStatus(ONE, 'In Progress'), { ok: true, moved: true, from: null, to: 'In Progress' });
  const set = await node(['rational-trains/train/signal.mjs', '--set-state', String(TRAIN), 'ready']);
  assert.deepEqual([set.code, set.out.split('\n')[0]], [0, `== #${TRAIN}: draft -> ready (the State line; no board; the journal written)`], set.err);
  const watch = await node(['rational-trains/train/watch-command.mjs', String(TRAIN)]);
  assert.equal(set.out.split('\n').slice(1).join('\n'), watch.out, 'then the two lines watch-command.mjs prints (#2616)');
  assert.deepEqual(rows(`SELECT state FROM trains WHERE train_issue = ${TRAIN}`), [{ state: 'ready' }]);
  assert.equal(await script(RECORDED_GO), true, 'the go as the station records it (#1592)');
  const sig = await node(['rational-trains/train/signal.mjs', '--json']);
  const out = JSON.parse(sig.out.trim().split('\n').at(-1) ?? '');
  assert.deepEqual([sig.code, out.outcome, out.signal, out.train], [0, 'green', '🟢', TRAIN], sig.out + sig.err);
  assert.equal(out.saw, `ready, lowest version first: #${TRAIN} (Smoke 0.9.1); the signal is for #${TRAIN}`, 'no [by its title alone]');
  assert.deepEqual(out.warnings, []);
  assert.deepEqual(await script(MAKE_UP), { cars: { [ONE]: ['In Progress', false], [TWO]: [null, false] }, board: [] });
});

// protects: a Done car's lane held until its TTL with no bucket, or a beat that reads Done from anywhere but the journal
test("lease.mjs take in leases.db, the car's status_done, then one heartbeat.mjs beat releases it", async () => {
  const took = await node(['rational-trains/train/lease.mjs', 'take', '--lane', '1', '--train', String(TRAIN), '--car', String(ONE)]);
  assert.match(took.out, new RegExp(`^lease: lane 1 taken for car #${ONE} of train #${TRAIN} until `), took.err);
  assert.ok(fs.existsSync(path.join(home, '.rational-trains/leases.db')));
  assert.deepEqual(await moveStatus(ONE, 'Done'), { ok: true, moved: true, from: 'In Progress', to: 'Done' });
  const beat = await node(['rational-trains/train/heartbeat.mjs', '--train', String(TRAIN)]);
  assert.match(beat.out, new RegExp(`^== lease: lane 1: released \\(car #${ONE} is Done\\)$`, 'm'), beat.out + beat.err);
  assert.equal((await node(['rational-trains/train/lease.mjs', 'show'])).out, 'lease: no lane is held\n');
  assert.deepEqual(rows(`SELECT stage, car_issue, source FROM train_events WHERE train_issue = ${TRAIN} ORDER BY ts, stage`), [
    { stage: 'lease_taken', car_issue: ONE, source: 'lease' },
    { stage: 'lease_released', car_issue: ONE, source: 'heartbeat' },
  ]);
});

// protects: a journal the signal cannot open read as no train, or as green
test('the journal made unreadable: signal.mjs --json exits 1, outcome error, no light', { skip: process.getuid?.() === 0 && 'root reads a file of mode 000' }, async () => {
  fs.chmodSync(journal, 0o000);
  try {
    const sig = await node(['rational-trains/train/signal.mjs', '--json']);
    const out = JSON.parse(sig.out.trim().split('\n').at(-1) ?? '');
    assert.deepEqual([sig.code, out.outcome, out.signal], [1, 'error', null], sig.out + sig.err);
    assert.match(out.line, /^signal unreadable: the journal's trains \(trains_latest, its write store\) could not be read after \d+\.\d s: the journal could not be read: unable to open database file$/);
  } finally {
    fs.chmodSync(journal, 0o644);
  }
});

// protects: a local path that reached Google Cloud, or a no-board query a default gh login is refused
test('across the file: no gcloud and no bq call, and no board in any gh call', () => {
  assert.deepEqual(stubCalls(install.stubLog).filter((c) => /^(gcloud|bq) /.test(c)), []);
  const calls = stubCalls(GH_LOG);
  assert.ok(calls.length > 0);
  assert.deepEqual(calls.filter((c) => /projectItems|projectv2|addProjectV2ItemById/i.test(c) || c.startsWith('["project"')), []);
  assert.deepEqual(calls.filter((c) => c.startsWith('{"unanswered"')), [], "every call answered as GitHub would");
});
