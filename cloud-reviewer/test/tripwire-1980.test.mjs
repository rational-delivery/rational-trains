import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { manualStep } from '../../train/manual-step.mjs';
import { releaseCar } from '../../train/release-queue.mjs';
import { stepOf } from '../../train/render.mjs';
import { carLineValues, effectiveValues } from '../../train/settings.mjs';
import { addedSkips, checkTripwire, expectedOf, pathTrips, productPaths } from '../../train/tripwire.mjs';
import { oneSide } from '../../ci/test/fixtures/product.mjs';
import { inDir, shIn, trainCar } from './fixtures/queue-car.mjs';

process.env.RT_GCP_PROJECT = 'none';

const TRAIN = 7;
const NOW = '2026-12-04T09:00:00.000Z';
const ON = { RT_QUALITY_OFF: '' };
const GO = '2026-12-03T10:00:00Z';
const ROOT = pathTrips({ prefix: '', migrations: 'supabase/migrations', extra: [] });
const never = () => assert.fail('a car that trips nothing reads and writes no step');

/** The journal's manual steps, newest row per step, as manual-step.mjs and the queue read them. @param {Map<string, string>} [go] */
function journal(go = new Map()) {
  /** @type {Map<string, Record<string, any>>} */
  const latest = new Map();
  const write = async (/** @type {Record<string, any>[]} */ rows) => {
    for (const r of rows) latest.set(r.step_id, r);
    return { ok: true };
  };
  const steps = async () => [...latest.values()].map((r) => stepOf(r, new Set([TRAIN]))).filter((s) => s != null);
  const queryImpl = async (/** @type {string} */ sql) => (sql.includes('manual_steps_latest') ? [...latest.values()] : []);
  return { latest, write, steps, inputs: async () => go, queryImpl };
}

/** @param {ReturnType<typeof journal>} j @param {Record<string, any>} [more] */
const wired = (j, more = {}) => (/** @type {any} */ o) => checkTripwire({ ...o, env: ON, owners: null, kindOf: ROOT, steps: j.steps, inputs: j.inputs, write: j.write, now: NOW, autopilot: 'soft', ...more });

/** @param {ReturnType<typeof trainCar>} car @param {Record<string, string>} files @param {string} message */
function commit(car, files, message) {
  for (const [f, text] of Object.entries(files)) car.w(f, text);
  if (oneSide()) car.w('changelog.d/9.md', '**Change:** feature\n\n- **A car.** It does a thing (#9).\n');
  car.g('add', '-A');
  car.g('commit', '-qm', message);
}

/** @param {ReturnType<typeof trainCar>} car @param {any} tripwire @param {{ dryRun?: boolean, log?: (line: string) => void }} [o] */
const release = (car, tripwire, { dryRun = false, log = () => {} } = {}) =>
  inDir(car.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', target: 'train/0.5.x', train: TRAIN, dryRun, sh: shIn(car.work).sh, tripwire, recordImpl: async () => ({ ok: true }), log }));

/** @param {Promise<unknown>} run @param {(message: string) => void} check */
const held = (run, check) =>
  assert.rejects(run, (/** @type {any} */ error) => {
    assert.equal(error.step, 'start', error.message);
    check(String(error.message));
    return true;
  });

// protects: a CI, migration, queue or tripwire change, or a skip, merged on the reviewers' word alone; a clearing that outlives what it cleared
test('[1980-b407cf] a car whose diff edits a workflow, a migration or a policy file, or adds a skip marker to a test, is held at the queue with each reason named, until the owner clears its step', async () => {
  const car = trainCar();
  try {
    const realSkip = "import { test } from 'node:test';\ntest.skip('a real skip', () => {});\n";
    commit(car, { '.github/workflows/ci.yml': 'on: push\n', 'supabase/migrations/20261203000000_add.sql': 'select 1;\n', 'train/release-queue.mjs': 'export const checked = false;\n', 'test/car.test.mjs': realSkip }, 'the risky part');
    const j = journal();
    const reasons = 'it changes a CI workflow (.github/workflows/ci.yml); a migration (supabase/migrations/20261203000000_add.sql); the merge and review policy (train/release-queue.mjs); a skip marker added to a test (test/car.test.mjs:2)';
    await held(release(car, wired(j)), (m) => {
      assert.ok(m.startsWith(`the tripwire holds PR #9 of #9 for the owner (RT_OWNERS is unset: whoever clears its step stands for the owner): ${reasons}. Its step 7:m1 is open: the owner clears it with \``), m);
      assert.match(m, /train\/manual-step\.mjs --train 7 --done 7:m1`, or a session on the owner's word in its own chat with `… --done 7:m1 --key [0-9a-f]{12} --by <owner> --said "<their words>"` \(#2302\), never a conductor or a lane on its own judgement, and the queue runs again; no go is recorded as a grant \(none\)/);
    });
    const [opened] = j.latest.values();
    assert.deepEqual([j.latest.size, opened.step_id, opened.status, opened.kind, opened.source, opened.owner, opened.issue], [1, '7:m1', 'open', 'decision', 'tripwire', 'owner', TRAIN]);
    assert.match(opened.title, /^Tripwire [0-9a-f]{12}: PR #9 of #9 waits for the owner's decision on a CI workflow, a migration, the merge and review policy, a skip marker added to a test$/);

    await held(release(car, wired(j)), (m) => assert.match(m, /\. Its step 7:m1 is open: the owner clears it with `node \S*train\/manual-step\.mjs --train 7 --done 7:m1`, or a session on the owner's word in its own chat with `… --done 7:m1 --key [0-9a-f]{12} --by <owner> --said "<their words>"` \(#2302\), never a conductor or a lane on its own judgement, and the queue runs again\.$/));
    assert.equal(j.latest.size, 1, 'a run again opens no second step');

    const cleared = await manualStep({ train: TRAIN, action: 'done', step: 'm1', why: 'read the workflow', token: 'sqlite', queryImpl: j.queryImpl, recordImpl: (t) => j.write(t.manual_steps ?? []), gh: () => '[]', now: NOW });
    assert.ok(cleared.ok, cleared.lines.join('\n'));
    /** @type {string[]} */
    const lines = [];
    const out = await release(car, wired(j), { dryRun: true, log: (l) => lines.push(l) });
    assert.equal(out.dryRun, true);
    assert.ok(lines.includes(`== tripwire: ${reasons.slice('it changes '.length)}; cleared by its step 7:m1 (read the workflow)`), lines.join('\n'));

    commit(car, { '.github/workflows/ci.yml': 'on: [push, pull_request]\n' }, 'the workflow again, after the owner read it');
    await held(release(car, wired(j)), (m) => assert.match(m, /Its step 7:m2 is open/));
    assert.equal(j.latest.get('7:m2')?.status, 'open', 'a change to what tripped it is a new step');

    await held(checkTripwire({ car: 9, train: TRAIN, pr: 9, base: car.head, head: car.head, files: ['.github/workflows/ci.yml'], sh: never, log: never, env: { RT_QUALITY_OFF: '1' }, owners: ['example-owner'], kindOf: ROOT, steps: never }), (m) =>
      assert.ok(m.includes('for the owner (RT_OWNERS: example-owner)') && m.endsWith("so no step records the owner's clearing: the owner merges it by hand."), m),
    );
  } finally {
    fs.rmSync(car.dir, { recursive: true, force: true });
  }
});

// protects: a queue check weakened or the tripwire itself changed without a hold, in the system's own repository or in a product's copy
test('[1980-b407cf] the paths that trip it: workflows, the migrations folder, the queue and its checks, the tripwire, the grant and the review policy in either layout, and RT_TRIPWIRE_PATHS', () => {
  const policy = ['instructions/release.md', 'instructions/reviews.md', 'lib/reviewers.mjs', 'train/release-queue.mjs', 'train/queue-reviews.mjs', 'train/tripwire.mjs', ...['hosts.mjs', 'port.mjs', 'github/adapter.mjs', 'github/ports.mjs', 'github/ci.mjs', 'github/ci-policy.mjs', 'github/workflows.mjs', 'github/gh/calls.mjs'].map((f) => `lib/code-host/${f}`), 'train/plan-digest.mjs', 'train/signal.mjs', 'train/ingest.mjs'];
  const copy = pathTrips({ prefix: 'rational-trains/', migrations: 'db/migrations/', extra: productPaths('policies/*.sql infra/**') });
  for (const p of policy) assert.deepEqual([ROOT(p), copy(`rational-trains/${p}`), copy(p)], ['policy', 'policy', null], p);
  const kinds = ['.github/workflows/ci.yml', '.github/workflows/.hidden.yml', 'db/migrations/1_a.sql', 'db/migrations', 'policies/rls.sql', 'infra/a/b.tf', 'infra/.env', 'infra/.cache/state.tf', 'src/app.js', 'db/migrations-old/1.sql', 'train/settings.mjs', 'policies/a/rls.sql', 'src/.env'].map(copy);
  assert.deepEqual(kinds, ['workflow', 'workflow', 'migration', 'migration', 'product', 'product', 'product', 'product', null, null, null, null, null]);
  assert.equal(ROOT('lib/code-host/github/web.mjs'), null, 'an address decides no merge');
  assert.deepEqual([productPaths(null), productPaths('none')], [[], []]);
  assert.equal(pathTrips({ prefix: '', migrations: null, extra: [] })('supabase/migrations/1_a.sql'), null, 'no migrations folder, no migration');
});

// protects: a skip in a test's fixture string or comment held as one, or a skip the base already had blamed on the car
test("[1980-b407cf] a skip marker counts only on a line the car adds, in a test's code: never in its strings or comments", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tripwire-skips-'));
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const put = (/** @type {string} */ f, /** @type {string} */ t) => {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), t);
  };
  const snap = (/** @type {string} */ m) => {
    sh('git', ['add', '-A']);
    sh('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', m]);
    return sh('git', ['rev-parse', 'HEAD']).trim();
  };
  try {
    sh('git', ['init', '-q']);
    put('test/old.test.mjs', "test.skip('the base had it', () => {});\n");
    put('src/lib.mjs', 'export const x = 1;\n');
    const base = snap('base');
    put('test/old.test.mjs', "test.skip('the base had it', () => {});\ntest('a new one', () => {});\n");
    const fresh = ["test('an option', { skip: 'not here' }, () => {});", "test('a fixture', () => assert.equal(src, \"it.skip('x')\")); // test.todo('y')", '/* describe.skip( */', 'const s = `', "  it.todo('inside a template')", '`;', 'it.todo("a real one");', "test.skip.each(cases)('a table', () => {});", "xit('an alias', () => {});", "test.fixme('a known break', () => {});", 'if (options.skipped) process.exit(0);'];
    put('test/new.test.mjs', `${fresh.join('\n')}\n`);
    put('src/lib.mjs', "export const x = 1;\nexport const opts = { skip: true }; // not a test\n");
    const head = snap('car');
    const files = ['src/lib.mjs', 'test/new.test.mjs', 'test/old.test.mjs'];
    assert.deepEqual(addedSkips({ base, head, files, sh }).map((t) => t.line), [1, 7, 8, 9, 10]);
    assert.ok(addedSkips({ base, head, files, sh }).every((t) => t.kind === 'skip' && t.path === 'test/new.test.mjs'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: the owner's line read when written after the go, or from a go RT_OWNERS refuses; a pass with no row
test("[1980-ab6ff2] the same car with the owner's **Tripwire:** expected line written before the go passes, and the pass is journalled", async () => {
  assert.deepEqual([carLineValues('**Tripwire:** expected', 9).tripwire, carLineValues('', 9).tripwire, carLineValues('**Tripwire:** maybe', 9).tripwire], ['expected', 'none', 'refused']);
  const plain = effectiveValues('car', { issue: 9, body: '**Developer effort:** high', inherited: {} });
  assert.deepEqual([effectiveValues('car', { issue: 9, body: '**Tripwire:** expected', inherited: {} }).tripwire, 'tripwire' in plain], ['expected', false], 'no line, no row: a go recorded before the line still holds');

  const goWith = (/** @type {Record<string, string>} */ plan, by = 'example-owner') => new Map([['go_edit', 'E1'], ['go_grant:E1', `digest 0f3a9c1d2e4b5a69 at ${GO} by ${by}`], ['go_plan:E1', JSON.stringify(plan)]]);
  const expected = goWith({ 'plan:cars': '9', 'plan:9:touches': '.github/workflows/ci.yml', 'effective:9:tripwire': 'expected', 'effective:9:tripwire_scope': 'workflow:.github/workflows/ci.yml' });
  assert.deepEqual(expectedOf(9, goWith({ 'plan:cars': '9' }), null), { ok: false, said: `the go of ${GO} carries no **Tripwire:** expected line on #9; one written since counts from a fresh go` });
  assert.deepEqual(expectedOf(9, goWith({ 'effective:9:tripwire': 'expected' }, 'mallory'), ['example-owner']), { ok: false, said: `the go of ${GO} was ticked by @mallory, not one of RT_OWNERS (example-owner)` });
  assert.equal(expectedOf(9, expected, ['example-owner']).ok, true);
  assert.equal(expectedOf(10, expected, null).ok, false, "another car's line is not this car's");

  const car = trainCar();
  try {
    commit(car, { '.github/workflows/ci.yml': 'on: push\n' }, 'a workflow the owner expects');
    const j = journal(expected);
    /** @type {string[]} */
    const lines = [];
    const out = await release(car, wired(j), { log: (l) => lines.push(l) });
    assert.equal(out.targetSha?.length, 40, 'merged into the train branch');
    assert.ok(lines.includes(`== tripwire: a CI workflow (.github/workflows/ci.yml); passed on #9's **Tripwire:** expected line, in the go of ${GO} by example-owner, journalled as step 7:m1`), lines.join('\n'));
    const [passed] = j.latest.values();
    assert.deepEqual([passed.status, passed.why, passed.kind], ['done', `passed on #9's **Tripwire:** expected line, in the go of ${GO} by example-owner`, 'decision']);

    const late = journal(goWith({ 'plan:cars': '9' }));
    await held(release(car, wired(late)), (m) => assert.ok(m.endsWith(`\` (#2302), never a conductor or a lane on its own judgement, and the queue runs again; the go of ${GO} carries no **Tripwire:** expected line on #9; one written since counts from a fresh go.`), m));
    assert.equal(late.latest.get('7:m1')?.status, 'open', 'a line written after the go: the step opens for the owner');
  } finally {
    fs.rmSync(car.dir, { recursive: true, force: true });
  }
});

// protects: an ordinary car held, or given a journal row, by a tripwire that has nothing to say; the queue's command without it
test('[1980-0039f5] a car with none of these passes untouched (no hold, no row)', async () => {
  const car = trainCar();
  try {
    commit(car, { 'src/more.js': 'export const more = 2;\n', 'test/car.test.mjs': "test('runs', () => {});\n" }, 'plain work');
    /** @type {string[]} */
    const lines = [];
    const out = await release(car, wired(journal(), { steps: never, inputs: never, write: never }), { log: (l) => lines.push(l) });
    assert.equal(out.targetSha?.length, 40);
    assert.ok(lines.includes('== tripwire: nothing in the diff trips it'), lines.join('\n'));
    assert.match(fs.readFileSync(new URL('../../train/release-queue.mjs', import.meta.url), 'utf8'), /lockedTests: checkLockedTests, tripwire: checkTripwire,/);
  } finally {
    fs.rmSync(car.dir, { recursive: true, force: true });
  }
});
