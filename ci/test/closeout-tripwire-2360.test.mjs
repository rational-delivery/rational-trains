// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ingestInputs, scoped, STATE_FILE, valuesOf } from '../../train/ingest.mjs';
import { CARS, coveredOf, digestOf, GO_EDIT, goVerdict, GRANT, PLAN } from '../../train/plan-digest.mjs';
import { addedSkips, checkTripwire, expectedOf } from '../../train/tripwire.mjs';
import { pathTrips, uncovered } from '../../train/tripwire-scope.mjs';

const TRAIN = 7;
const CAR = 9;
const GO = '2026-12-11T09:00:00Z';
const NOW = '2026-12-11T10:00:00Z';
const BODY = '**Tripwire:** expected';
const FLOW = '.github/workflows/ci.yml';
const TEST = 'test/car.test.mjs';
const OWNERS = ['example-owner'];
/** @type {Record<number, string[]>} */
const TOUCHES = { 9: ['ci.yml'], 10: ['src/plain.mjs'] };
const KIND = pathTrips({ prefix: '', migrations: null, extra: [] });
const TRIP = /** @type {import('../../train/tripwire-scope.mjs').Trip} */ ({ kind: 'workflow', path: FLOW });

/** @param {import('node:test').TestContext} t */
function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'closeout-tripwire-2360-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** @param {import('node:test').TestContext} t @param {string} file @param {string[]} versions */
function history(t, file, versions) {
  const dir = tempDir(t);
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  sh('git', ['init', '-q']);
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  const shas = versions.map((text) => {
    fs.writeFileSync(path.join(dir, file), text);
    sh('git', ['add', '--', file]);
    sh('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'fixture']);
    return sh('git', ['rev-parse', 'HEAD']).trim();
  });
  return { sh, base: shas[0], head: shas[1] };
}

function stationInput() {
  return {
    train: TRAIN,
    planned: [9, 10],
    go: [{ name: 'Lanes: 2', ticked: true }],
    roster: [9, 10].map((car) => ({ car, title: null, depends: [] })),
    planTouches: TOUCHES,
    cars: [9, 10].map((issue) => ({ issue, lines: {}, effective: scoped({ tripwire: 'expected' }, TOUCHES[issue], BODY) })),
  };
}

const liveRows = () => new Map(valuesOf([stationInput()]).map((v) => [v.input, v.value]));

/** @param {Map<string, string>} plan @param {string} [edit] */
function grant(plan, edit = 'E1') {
  return new Map([
    [GO_EDIT, edit],
    [`${GRANT}${edit}`, `digest ${digestOf(plan)} at ${GO} by ${OWNERS[0]}`],
    [`${PLAN}${edit}`, JSON.stringify(Object.fromEntries(plan))],
  ]);
}

// An immutable snapshot from the old writer: every scope was empty and omitted (#2360).
const oldPlan = () => new Map([
  [CARS, '9 10'], ['lanes', '2'],
  ['plan:9:depends', 'none'], ['plan:9:touches', 'ci.yml'], ['effective:9:tripwire', 'expected'],
  ['plan:10:depends', 'none'], ['plan:10:touches', 'src/plain.mjs'], ['effective:10:tripwire', 'expected'],
]);

/** @param {import('node:test').TestContext} t */
async function refreshOldGrant(t) {
  const original = grant(oldPlan());
  const rows = new Map([...oldPlan(), ...original, ['effective:9:tripwire_scope', 'none'], ['effective:10:tripwire_scope', 'none']]);
  const result = await ingestInputs({
    file: path.join(tempDir(t), STATE_FILE),
    read: () => [stationInput()],
    latest: async () => [...rows].map(([input, value]) => ({ train_issue: TRAIN, input, value })),
    write: async (written) => { for (const row of written) rows.set(row.input, row.value); },
    now: () => new Date(NOW),
  });
  assert.equal(result.unsaved, null);
  for (const key of [`${GRANT}E1`, `${PLAN}E1`]) {
    assert.equal(rows.get(key), original.get(key), 'a live scope refresh preserves the immutable grant and snapshot');
    assert.ok(!result.written.some((row) => row.input === key), 'the refresh never rewrites an immutable record');
  }
  for (const car of [9, 10]) assert.equal(rows.get(`effective:${car}:tripwire_scope`), liveRows().get(`effective:${car}:tripwire_scope`));
  return rows;
}

/** @param {import('node:test').TestContext} t @param {Map<string, string>} inputs */
async function queueHolds(t, inputs) {
  const repo = history(t, FLOW, ['on: push\njobs: {}\n', 'on: [push, pull_request]\njobs: {}\n']);
  /** @type {Record<string, any>[]} */
  const written = [];
  await assert.rejects(checkTripwire({
    car: CAR, train: TRAIN, pr: 19, ...repo, files: [FLOW],
    log: () => {}, env: { RT_QUALITY_OFF: '' }, owners: OWNERS, kindOf: KIND,
    steps: async () => [], inputs: async () => inputs,
    write: async (rows) => { written.push(...rows); return { ok: true }; },
    now: NOW, autopilot: 'soft',
  }), (/** @type {any} */ error) => {
    assert.equal(error.step, 'start');
    assert.equal(error.tripwire, true);
    assert.match(error.message, /a CI workflow/);
    return true;
  }, 'the queue must hold the undeclared workflow trip for the owner');
  assert.deepEqual(written.map((row) => row.status), ['open']);
}

test('[2360-59802c] adding todo beside an unchanged skip marker trips the changed line', (t) => {
  const repo = history(t, TEST, [
    "test('x', { skip: !db }, () => {});\n",
    "test('x', { skip: !db, todo: true }, () => {});\n",
  ]);
  assert.deepEqual(addedSkips({ ...repo, files: [TEST] }), [{ kind: 'skip', path: TEST, line: 1 }]);
});

test('[2360-59802c] a changed second marker condition trips even when the first marker is unchanged', (t) => {
  const repo = history(t, TEST, [
    "test('x', { skip: !db, todo: pending }, () => {});\n",
    "test('x', { skip: !db, todo: true }, () => {});\n",
  ]);
  assert.deepEqual(addedSkips({ ...repo, files: [TEST] }), [{ kind: 'skip', path: TEST, line: 1 }]);
});

test('[2360-59802c] one removed marker cannot excuse two matching markers on the added line', (t) => {
  const repo = history(t, TEST, [
    "test('x', { skip: !db }, () => {});\n",
    "test('x', { skip: !db }, () => {}); test('y', { skip: !db }, () => {});\n",
  ]);
  assert.deepEqual(addedSkips({ ...repo, files: [TEST] }), [{ kind: 'skip', path: TEST, line: 1 }]);
});

test('[2360-59802c] title-only edits beside one or several unchanged markers remain cosmetic', (t) => {
  for (const options of ['skip: !db', 'skip: !db, todo: pending']) {
    const repo = history(t, TEST, [
      `test('old title', { ${options} }, () => {});\n`,
      `test('new title', { ${options} }, () => {});\n`,
    ]);
    assert.deepEqual(addedSkips({ ...repo, files: [TEST] }), []);
  }
});

test('[2360-9544f9] an ingested empty scope survives plan coverage and means no approved trips', () => {
  const rows = liveRows();
  const plan = coveredOf(rows);
  for (const car of [9, 10]) {
    const key = `effective:${car}:tripwire_scope`;
    assert.ok(rows.has(key), 'ingestion supplies the empty scope');
    assert.ok(plan.has(key), 'the go snapshot must retain the empty scope');
    assert.equal(plan.get(key), rows.get(key));
    assert.deepEqual(uncovered([TRIP], { scope: plan.get(key), touches: plan.get(`plan:${car}:touches`) }), [TRIP]);
  }
});

test('[2360-9544f9] a fresh empty-scoped go rejects a workflow matched only by the ci.yml touch', () => {
  const rows = liveRows();
  const inputs = new Map([...rows, ...grant(coveredOf(rows), 'FRESH')]);
  const valid = goVerdict(inputs, { train: TRAIN, owners: OWNERS, autopilot: 'soft' });
  assert.equal(valid.ok, true, valid.text);
  const expected = expectedOf(CAR, inputs, OWNERS, [TRIP]);
  assert.equal(expected.ok, false, expected.said);
});

test('[2360-9544f9] refreshing an all-empty legacy grant requires a fresh go in soft mode', async (t) => {
  const rows = await refreshOldGrant(t);
  const verdict = goVerdict(rows, { train: TRAIN, owners: OWNERS, autopilot: 'soft' });
  assert.equal(verdict.ok, false, verdict.text);
  assert.notEqual(digestOf(coveredOf(rows)), digestOf(oldPlan()), 'the live empty-scoped plan has a new digest');
  const fresh = new Map([...rows, ...grant(coveredOf(rows), 'FRESH')]);
  const renewed = goVerdict(fresh, { train: TRAIN, owners: OWNERS, autopilot: 'soft' });
  assert.equal(renewed.ok, true, renewed.text);
  assert.equal(expectedOf(CAR, fresh, OWNERS, [TRIP]).ok, false, 'fresh approval of an empty scope still approves no trip');
});

test('[2360-9544f9] the original missing-scope snapshot cannot establish approval of an undeclared workflow', () => {
  const inputs = grant(oldPlan());
  const expected = expectedOf(CAR, inputs, OWNERS, [TRIP]);
  assert.equal(expected.ok, false, expected.said);
});

test('[2360-9544f9] the queue holds an undeclared workflow after refreshing an all-empty grant', async (t) => {
  await queueHolds(t, await refreshOldGrant(t));
});

test('[2360-9544f9] the queue holds an undeclared workflow under a fresh empty-scoped go', async (t) => {
  const rows = liveRows();
  await queueHolds(t, new Map([...rows, ...grant(coveredOf(rows), 'FRESH')]));
});
