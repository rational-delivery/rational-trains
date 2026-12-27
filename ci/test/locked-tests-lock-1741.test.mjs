import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { renderCar } from '../../cloud-reviewer/car-report.mjs';
import { withLockedTest } from '../../cloud-reviewer/claude-pr.mjs';
import { buildPrompt } from '../../cloud-reviewer/lib/prompt.mjs';
import { findingsOf } from '../../cloud-reviewer/lib/report-findings.mjs';
import { inDir, shIn, trainCar } from '../../cloud-reviewer/test/fixtures/queue-car.mjs';
import { append, query } from '../../quality/journal.mjs';
import { record } from '../../quality/record.mjs';
import { lockedFocus, lockedReport } from '../../train/locked-reports.mjs';
import { main } from '../../train/locked-tests.mjs';
import { checkLockedTests, lockedTestRefusal } from '../../train/queue-locked-tests.mjs';
import { releaseCar } from '../../train/release-queue.mjs';

process.env.RT_GCP_PROJECT = 'none';
delete process.env.RT_QUALITY_OFF;

const ON = { ...process.env, RT_QUALITY_OFF: '0' };
const TRAIN = 1751;
const AUTHOR = 'codex:0f1e2d3c-4b5a-4968-8776-655443322110';
const DEVELOPER = { id: 'claude-code:5d6c7b8a-1111-4222-8333-944455556666/a1b2c3', host: 'claude-code', session: '5d6c7b8a-1111-4222-8333-944455556666', agent: 'a1b2c3', model: null, role: 'developer' };
const FAILS = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('the bug', () => assert.equal(1 + 1, 3));\n";
const QUEUE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../train/release-queue.mjs');

const asked = (/** @type {string} */ sql) => query(sql, { token: 'sqlite', from: 'write' });
let at = 0;
const stamp = () => new Date(Date.UTC(2026, 10, 28, 10, 0, at++)).toISOString();
const go = (/** @type {number} */ car, o = {}) => append('gate_runs', [{ run_id: `g${car}-${at}`, source: 'gate', verdict: 'GO', train_issue: TRAIN, car_issue: car, bug_fix: true, locked_test: null, recorded_at: stamp(), ...o }], { token: 'sqlite' });
const lockRow = (/** @type {number} */ car, /** @type {Record<string, unknown>} */ o) => ({ car_issue: car, revision: 1, recorded_at: stamp(), source: 'locked-test', state: 'locked', train_issue: TRAIN, author: AUTHOR, author_model: 'gpt-6.1-sol', harness: 'codex', ...o });

/** @param {number} car */
function lockedCar(car) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `rt-1741-${car}-`));
  const g = (/** @type {string[]} */ ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const w = (/** @type {string} */ f, /** @type {string} */ text) => (fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }), fs.writeFileSync(path.join(dir, f), text));
  g('init', '-q', '-b', 'train/0.7.43');
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false']]) g('config', k, v);
  w('lib/sum.mjs', 'export const sum = (a, b) => a + b + 1;\n');
  w('ci/test/old.test.mjs', FAILS);
  g('add', '-A');
  g('commit', '-qm', 'start');
  g('checkout', '-qb', `fix/${car}-the-bug`);
  const file = `ci/test/bug-${car}.test.mjs`;
  w(file, FAILS);
  g('add', '-A');
  g('commit', '-qm', `test(#${car}): reproduce the bug`, '-m', `Locked-Test-Author: ${AUTHOR}`);
  const commit = g('rev-parse', 'HEAD');
  const blob = g('rev-parse', `HEAD:${file}`);
  w('lib/sum.mjs', 'export const sum = (a, b) => a + b;\n');
  g('commit', '-qam', 'fix: the sum');
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { dir, g, w, sh, file, commit, blob, rows: [lockRow(car, { path: file, commit, blob })] };
}

/** @param {number} car @param {{ sh: (cmd: string, args: string[]) => string }} c @param {Record<string, unknown>} [o] */
async function verdictOf(car, c, o = {}) {
  /** @type {string[]} */
  const lines = [];
  const why = await lockedTestRefusal({ car, train: TRAIN, head: c.sh('git', ['rev-parse', 'HEAD']).trim(), sh: c.sh, env: ON, log: (l) => lines.push(l), authors: () => [DEVELOPER], ...o });
  return { why, lines };
}

// protects: a locked file the developer changed, deleted or moved after its author's commit, merged into the train
test('[1741-a20b53] the queue\'s start step holds a car whose locked file at its head differs from the journal\'s record, every change named', async () => {
  const c = lockedCar(9742);
  try {
    await go(9742);
    await record({ locked_tests: c.rows }, { env: {} });
    const held = await verdictOf(9742, c);
    assert.equal(held.why, null);
    assert.deepEqual(held.lines, [`== locked test: 1 file(s) by ${AUTHOR}, revision 1, held at ${c.g('rev-parse', '--short=7', 'HEAD')}`]);

    c.w(c.file, FAILS.replace('1 + 1, 3', '1 + 1, 2'));
    c.g('commit', '-qam', 'loosen the test');
    const changed = await verdictOf(9742, c);
    assert.match(String(changed.why), new RegExp(`^#9742's locked test is not held at [0-9a-f]{7}: changed: ${c.file}: a locked file is its author's alone: put it back as the author's commit has it \\(git checkout <commit> -- <path>\\), and flag a test you think wrong \\(locked-tests\\.mjs flag`));

    c.g('mv', c.file, 'ci/test/moved.test.mjs');
    c.g('commit', '-qm', 'move it');
    assert.match(String((await verdictOf(9742, c)).why), new RegExp(`: deleted or moved: ${c.file}: `));
    c.g('rm', '-q', 'ci/test/moved.test.mjs');
    c.g('commit', '-qm', 'drop it');
    assert.match(String((await verdictOf(9742, c)).why), new RegExp(`: deleted or moved: ${c.file}: `));

    await assert.rejects(checkLockedTests({ car: 9742, train: TRAIN, head: 'HEAD', sh: c.sh, env: ON, log: () => {}, authors: () => [DEVELOPER] }), (e) => /** @type {any} */ (e).step === 'start' && /deleted or moved/.test(/** @type {Error} */ (e).message));
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

// protects: a lock passed whose record the developer could have written, whose commit left the branch or changed code, or whose revision edited a base file
test('[1741-a20b53] the lock holds a snapshot its developer could have recorded, a commit outside the head or touching code, and a revision outside the lock', async () => {
  const c = lockedCar(9744);
  try {
    await go(9744);
    await record({ locked_tests: [lockRow(9744, { path: c.file, commit: c.commit, blob: c.blob, author: DEVELOPER.id.replace('/a1b2c3', '') })] }, { env: {} });
    assert.match(String((await verdictOf(9744, c)).why), new RegExp(`revision 1 was answered by claude-code:5d6c7b8a-1111-4222-8333-944455556666, which could be the car's own developer session`));

    c.g('checkout', '-qb', 'elsewhere', 'train/0.7.43');
    c.w('lib/sum.mjs', 'export const sum = () => 0;\n');
    c.w(c.file, FAILS);
    c.g('add', '-A');
    c.g('commit', '-qm', 'a test commit that also touches code');
    const stray = c.g('rev-parse', 'HEAD');
    c.g('checkout', '-q', 'fix/9744-the-bug');
    await record({ locked_tests: [lockRow(9746, { path: c.file, commit: stray, blob: c.blob })] }, { env: {} });
    await go(9746);
    const elsewhere = String((await verdictOf(9746, c)).why);
    assert.match(elsewhere, new RegExp(`revision 1's commit ${stray.slice(0, 7)} is not in the car's history; revision 1's commit ${stray.slice(0, 7)} changes lib/sum.mjs, outside the locked files and new test files`));

    c.w(c.file, `${FAILS}// sharper\n`);
    c.w('ci/test/more-9748.test.mjs', FAILS);
    c.g('add', '-A');
    c.g('commit', '-qm', 'revise: the lock and a new test');
    const revised = c.g('rev-parse', 'HEAD');
    const blobAt = (/** @type {string} */ f) => c.g('rev-parse', `HEAD:${f}`);
    await go(9748);
    await record({ locked_tests: [lockRow(9748, { path: c.file, commit: c.commit, blob: c.blob }), ...['ci/test/more-9748.test.mjs', c.file].map((f) => lockRow(9748, { revision: 2, path: f, commit: revised, blob: blobAt(f) }))] }, { env: {} });
    assert.equal((await verdictOf(9748, c)).why, null, 'a revision may edit the locked file and add a new test');
    c.w('ci/test/old.test.mjs', `${FAILS}// edited\n`);
    c.g('commit', '-qam', 'a revision that edits a test of the base');
    const outside = c.g('rev-parse', 'HEAD');
    await record({ locked_tests: ['ci/test/more-9748.test.mjs', c.file].map((f) => lockRow(9748, { revision: 3, path: f, commit: outside, blob: blobAt(f) })) }, { env: {} });
    assert.match(String((await verdictOf(9748, c)).why), new RegExp(`revision 3's commit ${outside.slice(0, 7)} changes ci/test/old\\.test\\.mjs, outside the locked files and new test files`));
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

// protects: a lock read where its arm is not locked, a locked car with no record passed, an unread journal passed, a pre-marks journal holding every car
test('[1741-a20b53] the lock reads the arm of the car\'s GO: control, opted out, no fix, no GO and a journal before the marks pass; no record and an unread journal hold', async () => {
  const c = lockedCar(9750);
  try {
    await go(9751);
    await go(9752, { locked_test: 'none: a prompt wording only' });
    await go(9754, { bug_fix: false });
    await go(9750);
    for (const [car, said] of [[9751, 'is not locked (control)'], [9752, 'is not locked (none: a prompt wording only)'], [9754, 'was no bug fix at its GO'], [9756, `has no GO row in train #${TRAIN}`]]) {
      assert.deepEqual(await verdictOf(Number(car), c), { why: null, lines: [`== locked test: #${car} ${said}: no lock to hold`] });
    }
    const older = await verdictOf(9750, c, { queryImpl: async () => [{ run_id: 'g', verdict: 'GO', car_issue: '9750' }] });
    assert.deepEqual(older, { why: null, lines: ['== locked test: #9750 has a GO row from before the marks (gate_runs has no bug_fix column yet; setup.sh --tables adds it): no lock to hold'] });

    assert.match(String((await verdictOf(9750, c)).why), /^#9750 is a bug fix of the locked arm by its GO, and the journal holds no locked test and no none answer for it: .*\(#1775\).*never a pass$/);
    await record({ locked_tests: [lockRow(9750, { path: null, state: 'none', reason: 'codex: none: the bug is a prompt', author: null, harness: null })] }, { env: {} });
    assert.deepEqual(await verdictOf(9750, c), { why: null, lines: ['== locked test: #9750 has none (codex: none: the bug is a prompt): it goes on unlocked'] });
    await record({ locked_tests: c.rows.map((r) => ({ ...r, car_issue: 9750, recorded_at: stamp() })) }, { env: {} });
    assert.deepEqual(await verdictOf(9750, c), { why: null, lines: [`== locked test: 1 file(s) by ${AUTHOR}, revision 1, held at ${c.g('rev-parse', '--short=7', 'HEAD')}`] }, "S3's retried write: its files beside the none row are the lock in force");

    const down = async () => { throw new Error('BigQuery: 503 backend error'); };
    assert.match(String((await verdictOf(9750, c, { queryImpl: down })).why), /^#9750's GO could not be read for its locked test \(BigQuery: 503 backend error\): nothing was released; run the queue again$/);
    let reads = 0;
    const second = async (/** @type {string} */ sql, /** @type {any} */ o) => (++reads === 2 ? down() : query(sql, o));
    assert.match(String((await verdictOf(9750, c, { queryImpl: second })).why), /^#9750's locked test could not be read at [0-9a-f]{7} \(BigQuery: 503 backend error\): nothing was released/);
    const off = [];
    assert.equal(await lockedTestRefusal({ car: 9750, train: TRAIN, head: 'HEAD', sh: c.sh, env: { RT_QUALITY_OFF: '1' }, log: (l) => off.push(l), queryImpl: () => assert.fail('no read with the journal off') }), null);
    assert.deepEqual(off, ['== the locked-test check is off: RT_QUALITY_OFF=1 writes no row, so none is read (#1741)']);
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

// protects: a car held for good by an earlier write of its revision 1, or a lock passed on a host that knows none of the car's developers
test('[1741-a20b53] a revision written twice reads as its newest write, and a car whose developer this host does not know is held', async () => {
  const stale = lockRow(9766, { path: 'ci/test/first-write-9766.test.mjs', commit: 'f'.repeat(40), blob: 'e'.repeat(40) });
  const c = lockedCar(9766);
  try {
    await go(9766);
    await record({ locked_tests: [stale, ...c.rows] }, { env: {} });
    assert.deepEqual((await verdictOf(9766, c)).lines, [`== locked test: 1 file(s) by ${AUTHOR}, revision 1, held at ${c.g('rev-parse', '--short=7', 'HEAD')}`]);
    const tester = { ...DEVELOPER, id: AUTHOR, host: 'codex', session: AUTHOR.slice('codex:'.length), agent: null, role: 'tester' };
    for (const known of [[], [tester]]) {
      assert.match(String((await verdictOf(9766, c, { authors: () => known })).why), /^#9766's locked test is not held at [0-9a-f]{7}: no developer of the car is recorded on this host \(execution-identity\.mjs --author <car>\), so its test cannot be told from its own work: /);
    }
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

// protects: the lock skipped by the queue, run before the Done-when IDs, merged past, or a release into main checked
test('[1741-a20b53] into a train branch the queue runs the lock after the Done-when IDs: a hold stops at start with nothing merged', async () => {
  const opts = { pr: 9, releaseDate: () => '2026-10-08', target: 'train/0.5.x', train: 7, lastRun: async () => null, reviews: async () => {} };
  const r = trainCar();
  r.w('changelog.d/9.md', '**Change:** fix\n\n- **A car.** It mends a thing (#9).\n');
  r.g('commit', '-qam', 'its kind');
  const head = r.g('rev-parse', 'HEAD').trim();
  /** @type {unknown[]} */
  const seen = [];
  const doneIds = async (/** @type {any} */ o) => void seen.push(['doneIds', o.car]);
  const lockedTests = async (/** @type {any} */ o) => {
    seen.push(['lockedTests', o.car, o.train, o.head]);
    throw Object.assign(new Error("#9's locked test is not held at abc1234: changed: ci/test/bug.test.mjs"), { step: 'start' });
  };
  try {
    const { sh, calls } = shIn(r.work);
    const err = await inDir(r.work, () => releaseCar({ ...opts, sh, doneIds, lockedTests, log: () => {} })).catch((e) => e);
    assert.deepEqual([err?.step, seen], ['start', [['doneIds', 9], ['lockedTests', 9, 7, head]]]);
    assert.match(err.message, /changed: ci\/test\/bug\.test\.mjs/);
    assert.equal(r.g('rev-parse', 'HEAD').trim(), head, 'nothing merged');
    assert.ok(!calls.some((x) => (x[0] === 'git' && ['merge', 'push'].includes(x[1])) || (x[0] === 'gh' && x[2] === 'merge')));
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
  assert.match(fs.readFileSync(QUEUE, 'utf8'), /releaseCar\(\{[^\n]*doneIds: checkDoneIds, lockedTests: checkLockedTests,[^\n]*\}\)/, 'the CLI passes the real lock');
});

// protects: a lane that cannot see the queue's verdict on its own head before its PR, or a check that exits 0 where the queue holds
test('[1741-bc069f] locked-tests.mjs check prints the queue\'s verdict on HEAD for a person and exits 1 where it would hold the car', async () => {
  const c = lockedCar(9758);
  try {
    await go(9758);
    await record({ locked_tests: c.rows.map((r) => ({ ...r, car_issue: 9758 })) }, { env: {} });
    let printed = '';
    const run = (/** @type {string[]} */ argv) => main(argv, { out: (s) => void (printed += s), env: ON, ...{ authors: () => [DEVELOPER] } });
    assert.equal(await run(['check', '--car', '9758', '--train', String(TRAIN), '--worktree', c.dir]), 0);
    assert.equal(printed, `== locked test: 1 file(s) by ${AUTHOR}, revision 1, held at ${c.g('rev-parse', '--short=7', 'HEAD')}\n`);
    c.w(c.file, '');
    c.g('commit', '-qam', 'empty the test');
    printed = '';
    assert.equal(await run(['check', '--car', '9758', '--train', String(TRAIN), '--worktree', c.dir]), 1);
    assert.match(printed, new RegExp(`^locked-test: #9758's locked test is not held at [0-9a-f]{7}: changed: ${c.file}: `));
    assert.equal(await run(['check', '--car', '9758']), 64, 'check takes the train');
    assert.equal(await run(['flag', '--car', '9758', '--train', '1']), 64);
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

// protects: a car report silent about its locked test, a Codex finding on Codex's own test unmarked, or a gating prompt that never names the test
test('[1741-1769e9] the car report shows the locked files, their author and the verdict at the head, marks the own model\'s findings, and the gating prompt names them', async () => {
  const c = lockedCar(9760);
  try {
    await record({ locked_tests: c.rows.map((r) => ({ ...r, car_issue: 9760 })) }, { env: {} });
    const head = c.g('rev-parse', 'HEAD');
    const report = await lockedReport({ car: 9760, head, sh: c.sh, env: ON, authors: () => [DEVELOPER] });
    assert.equal(report?.line, `**Locked test:** 1 file by \` ${AUTHOR} \` (\` gpt-6.1-sol \`), revision 1, held at \`${head.slice(0, 7)}\`: \` ${c.file} \`.`);
    assert.deepEqual([report?.mark(c.file, 'codex'), report?.mark(c.file, 'sonnet'), report?.mark('lib/sum.mjs', 'codex')], [" (own model's test)", '', '']);

    const codex = { merge: head, gate: 'FAIL (1 finding)', kept: [{ severity: 'P2', title: 'the test asserts too much', where: `${c.file}:3` }, { severity: 'P2', title: 'the sum is off', where: 'lib/sum.mjs:1' }], dropped: [], stray: [], changedRead: 2, readable: 2, seconds: 60, costUsd: 0.1 };
    const body = renderCar({ pr: 9760, head, tests: null, codex, rows: findingsOf({ codex }), version: null, locked: report });
    assert.ok(body.includes(`${report?.line}\n`), body);
    assert.match(body, /\| C1 \| Codex \| P2 \| ` the test asserts too much ` \(own model's test\) \|/);
    assert.match(body, /\| C2 \| Codex \| P2 \| ` the sum is off ` \| ` lib\/sum\.mjs:1 ` \|/);
    const ran = { ran: true, kept: 1, real: 1, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds: 60, costUsd: 0.1 };
    const r1 = { head: 'a'.repeat(40), sonnet: ran, codex: ran, findings: [{ id: 'C1', model: 'Codex', kind: 'kept', severity: 'P2', title: 'the test asserts too much', where: `${c.file}:3`, verdict: 'real', note: 'flagged' }, { id: 'S1', model: 'Sonnet', kind: 'kept', severity: 'P2', title: 'an imported finding with no place', where: null, verdict: 'false' }] };
    const later = renderCar({ pr: 9760, head, tests: null, sonnet: { kind: 'claude-review', head, gate: 'PASS (no findings)', kept: [], dropped: [], stray: [], changedRead: 2, readable: 2, seconds: 60, costUsd: 0.1 }, rows: [], version: null, earlier: [r1], locked: report });
    assert.match(later, /\| R1C1 \| 1 \/ 3 \| Codex \| P2 \| ` the test asserts too much ` \(own model's test\) \|/, "round 1's findings keep their mark once the head moves on");

    c.w(c.file, '');
    c.g('commit', '-qam', 'empty the test');
    const moved = await lockedReport({ car: 9760, head: c.g('rev-parse', 'HEAD'), sh: c.sh, env: ON, authors: () => [DEVELOPER] });
    assert.match(String(moved?.line), new RegExp(`, revision 1, not held at \`[0-9a-f]{7}\`: \` changed: ${c.file} \`: \` ${c.file} \`\\.$`));
    await record({ locked_tests: [lockRow(9762, { path: null, state: 'none', reason: 'codex: no test shows it', author: null })] }, { env: {} });
    assert.equal((await lockedReport({ car: 9762, head, sh: c.sh, env: ON }))?.line, '**Locked test:** none: ` codex: no test shows it `.');
    const said = [];
    assert.equal(await lockedReport({ car: 9764, head, sh: c.sh, env: ON }), null, 'a car with no locked test has no line');
    assert.equal(await lockedReport({ car: 9760, head, sh: c.sh, env: ON, queryImpl: async () => { throw new Error('no such table: locked_tests_latest'); }, say: (l) => said.push(l) }), null);
    assert.deepEqual(said, ['== the locked test of #9760 was not read (no such table: locked_tests_latest): the report goes out without its line']);

    const focus = await withLockedTest('the money path', { branch: 'fix/9760-the-bug', title: 'fix: the sum is off by one' }, { env: ON });
    assert.equal(focus, `the money path. ${c.file} is this car's locked test (docs/designs/locked-tests.md), written by ${AUTHOR} on gpt-6.1-sol, a session other than the developer's, to fail on the bug before its fix. Read each one: the developer never edits them, so a finding on one is about the test itself, and it goes back to the test's author`);
    assert.ok(buildPrompt({ prLine: 'PR #1: fix (#9760)', focus, diff: '', facts: null, rt: '' }).includes(`Focus: ${focus}`), 'the focus is in the prompt');
    assert.equal(await withLockedTest(undefined, { branch: '', title: 'fix: the sum is off by one (#9760)' }, { env: ON }), focus.slice('the money path. '.length), 'a detached checkout: the title names the car');
    assert.equal(await withLockedTest(undefined, { branch: 'feat/9764-a-thing', title: 'feat: a thing (#9764)' }, { env: ON }), undefined, 'no locked test: the focus is the caller\'s');
    assert.equal(await lockedFocus(9760, { env: ON, queryImpl: async () => { throw new Error('down'); }, say: () => {} }), null);
    assert.match(fs.readFileSync(path.resolve(path.dirname(QUEUE), '../cloud-reviewer/claude-pr.mjs'), 'utf8'), /focus: await withLockedTest\(a\.focus, \{ branch: execFileSync\('git', \['-C', repo, 'branch', '--show-current'\][^\n]*title: view\.title \}\)/, "the review's focus carries it");
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});
