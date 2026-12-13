// Imported first: the made-up names and a HOME of its own, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { espreeAt, findEspree } from '../static/comment-only.mjs';
import { stateDir } from '../../lib/files.mjs';
import { scoped, valuesOf } from '../../train/ingest.mjs';
import { admit, heartbeatLeases, leases, localStore, queueLanes } from '../../train/lease.mjs';
import { manualStep } from '../../train/manual-step.mjs';
import { CARS, coveredOf, digestOf, GO_EDIT, goVerdict, GRANT, PLAN } from '../../train/plan-digest.mjs';
import { tripwireItems } from '../../train/plan-lint.mjs';
import { heldMark, heldPast } from '../../train/queue-held.mjs';
import { releaseCar, startCheck } from '../../train/release-queue.mjs';
import { stepOf } from '../../train/render.mjs';
import { standIn } from '../../train/touches.mjs';
import { addedSkips, checkTripwire, expectedOf } from '../../train/tripwire.mjs';
import { pathTrips, predictTrips, productPaths, scopeValue } from '../../train/tripwire-scope.mjs';
import { inDir, shIn, trainCar } from '../../cloud-reviewer/test/fixtures/queue-car.mjs';
import { oneSide } from './fixtures/product.mjs';

process.env.RT_GCP_PROJECT = 'none';

const TRAIN = 7;
const READY = 'Ready for Deployment';
const NOW = '2026-12-11T09:00:00.000Z';
const GO = '2026-12-10T10:00:00Z';
const ON = { RT_QUALITY_OFF: '' };
const WHERE = { prefix: '', migrations: 'supabase/migrations', extra: productPaths('infra/**') };
const ROOT = pathTrips(WHERE);
const ESPREE = findEspree(fileURLToPath(new URL('../..', import.meta.url)), '.').espree;
const CONF = 'rational-trains.product.conf';

/** The journal's manual steps, newest row per step. @param {Map<string, string>} [go] */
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
  if (oneSide()) car.w('changelog.d/9.md', '**Change:** fix\n\n- **A car.** It does a thing (#9).\n');
  car.g('add', '-A');
  car.g('commit', '-qm', message);
}

/** @param {ReturnType<typeof trainCar>} car @param {any} tripwire @param {{ lanes?: any, log?: (line: string) => void }} [o] */
function release(car, tripwire, { lanes, log = () => {} } = {}) {
  const { sh, calls } = shIn(car.work);
  const run = inDir(car.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', target: 'train/0.5.x', train: TRAIN, sh, tripwire, lanes, recordImpl: async () => ({ ok: true }), log }));
  return Object.assign(run, { calls });
}

/** @param {Promise<unknown>} run @param {(message: string) => void} check */
const held = (run, check) =>
  assert.rejects(run, (/** @type {any} */ error) => {
    assert.deepEqual([error.step, error.tripwire], ['start', true], error.message);
    check(String(error.message));
    return true;
  });

/** A repository whose commits hold each of `trees` in turn; their shas in order. @param {import('node:test').TestContext} t @param {Record<string, string>[]} trees */
function commits(t, ...trees) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tripwire-2167-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  sh('git', ['init', '-q']);
  const shas = trees.map((files) => {
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), text);
    }
    sh('git', ['add', '-A']);
    sh('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x', '--allow-empty']);
    return sh('git', ['rev-parse', 'HEAD']).trim();
  });
  const files = (/** @type {string} */ a, /** @type {string} */ b) => sh('git', ['diff', '--name-only', a, b]).split('\n').filter(Boolean);
  return { sh, shas, files };
}

/** What `base` to `head` trips, in the hold's words, or `nothing`. @param {ReturnType<typeof commits>} r @param {number} base @param {number} head @param {Record<string, any>} [more] */
async function tripped(r, base, head, more = {}) {
  /** @type {string[]} */
  const said = [];
  const [b, h] = [r.shas[base], r.shas[head]];
  try {
    await checkTripwire({ car: 9, train: TRAIN, pr: 9, base: b, head: h, files: r.files(b, h), sh: r.sh, log: (l) => said.push(l), env: ON, owners: null, kindOf: ROOT, steps: async () => [], inputs: async () => new Map(), write: async () => ({ ok: true }), now: NOW, autopilot: 'soft', parser: () => ESPREE, ...more });
  } catch (error) {
    return /it changes (.*?)\. Its step/.exec(String(/** @type {Error} */ (error).message))?.[1] ?? String(error);
  }
  return said.includes('== tripwire: nothing in the diff trips it') ? 'nothing' : said.join('\n');
}

/** A go given on `plan` by an owner, as the journal holds it. @param {Record<string, string>} plan */
const goWith = (plan) => new Map([['go_edit', 'E1'], ['go_grant:E1', `digest 0f3a9c1d2e4b5a69 at ${GO} by example-owner`], ['go_plan:E1', JSON.stringify(plan)]]);

// protects: [2362-2cc63f] a held car idling its lane until a beat, or a freed lane letting an overlapping car start beside it
test('[2167-71e6d7] a car the tripwire holds frees its lane at the hold: the next car starts in it, no beat renews it, and its touches still hold an overlapping car', async () => {
  const dir = stateDir();
  const store = localStore({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'leases-2167-')), 'leases.db') });
  let clock = Date.parse('2026-12-11T08:00:00Z');
  const now = () => clock;
  /** @type {Record<string, any>[]} */
  const rows = [];
  const write = async (/** @type {Record<string, any>[]} */ r) => (rows.push(...r), { ok: true });
  const own = async (/** @type {number} */ car) => (await leases({ store })).filter((l) => l.lease?.car === car).map((l) => l.lane);
  assert.equal((await admit({ store, lane: '1', train: TRAIN, car: 9, cap: 1, ttlMs: 60 * 60_000, now, deployment: null })).outcome, 'taken');

  const car = trainCar();
  try {
    commit(car, { '.github/workflows/ci.yml': 'on: push\n' }, 'a workflow');
    /** @type {string[]} */
    const lines = [];
    await held(release(car, wired(journal()), { lanes: queueLanes({ store, cap: async () => 1, dir, now, write, deployment: () => null }), log: (l) => lines.push(l) }), (m) => assert.match(m, /Its step 7:m1 is open/));
    assert.deepEqual(await own(9), [], 'freed at the hold, before any beat');
    assert.equal(heldMark({ train: TRAIN, car: 9, dir })?.lane, '1', 'the mark stays, so its next queue run takes a lane again');
    assert.ok(lines.some((l) => l.startsWith('== lease: car #9 is held by the tripwire for the owner: lane 1 freed now')), lines.join('\n'));
    assert.deepEqual(rows.map((r) => [r.stage, r.car_issue, r.detail]), [['lease_released', 9, 'as car #9 is held by the tripwire for the owner']]);
  } finally {
    fs.rmSync(car.dir, { recursive: true, force: true });
  }

  assert.equal((await admit({ store, lane: '1', train: TRAIN, car: 12, cap: 1, ttlMs: 60 * 60_000, now, deployment: null })).outcome, 'taken', 'a cap of one: the held car counts as no running lane');
  clock += 30 * 60_000;
  const beat = await heartbeatLeases({ train: TRAIN, statuses: { 9: READY, 12: 'In Progress' }, store, now, write, cap: async () => 1, held: async () => heldPast(TRAIN, new Date(clock).toISOString(), { dir }) });
  assert.deepEqual([beat.length, beat[0]?.startsWith('lane 1: renewed for car #12 until ')], [1, true], beat.join('\n'));
  assert.deepEqual(await own(9), [], 'no beat renews a lease of the held car');

  const plan = ['**Version:** 0.5.x', '', '| # | car | depends on | touches |', '|---|---|---|---|', '| 1 | #9 | — | `.github/workflows/ci.yml`, `src/shared.js` |', '| 2 | #13 | — | `src/shared.js` |'].join('\n');
  const start = startCheck({ train: TRAIN, car: 13, ...standIn({ body: plan, cars: [9, 13], statuses: { 9: READY } }) });
  assert.deepEqual(start.held.map((m) => [m.car, m.status]), [[9, READY]], "the held car's touches still hold an overlapping car at the gate");

  const unread = async () => {
    throw new Error('the journal is away');
  };
  await assert.rejects(checkTripwire({ car: 9, train: TRAIN, pr: 9, base: 'b', head: 'h', files: ['.github/workflows/ci.yml'], sh: () => 'x', log: () => {}, env: ON, owners: null, kindOf: ROOT, steps: unread, autopilot: 'soft' }), (/** @type {any} */ e) => e.tripwire === false && /could not be read/.test(e.message), 'a retry keeps its lane');
});

// protects: a cleared car merged from a stale tree, or held again for what the owner already saw
test('[2167-feb972] after the owner clears its step the queue merges the held car, rebuilt on the moved target and tested first', async () => {
  const car = trainCar();
  try {
    commit(car, { '.github/workflows/ci.yml': 'on: push\n' }, 'a workflow');
    const j = journal();
    await held(release(car, wired(j)), (m) => assert.match(m, /Its step 7:m1 is open/));
    const cleared = await manualStep({ train: TRAIN, action: 'done', step: 'm1', why: 'read the workflow', token: 'sqlite', queryImpl: j.queryImpl, recordImpl: (t) => j.write(t.manual_steps ?? []), gh: () => '[]', now: NOW });
    assert.ok(cleared.ok, cleared.lines.join('\n'));

    car.g('checkout', '-q', 'train/0.5.x');
    car.w('src/other.js', 'export const other = 1;\n');
    car.g('add', '-A');
    car.g('commit', '-qm', 'another car');
    car.g('push', '-q', 'origin', 'train/0.5.x');
    car.g('checkout', '-q', 'feat/9-car');
    commit(car, { 'src/more.js': 'export const more = 2;\n' }, 'its head moves, in a file that did not trip');

    /** @type {string[]} */
    const lines = [];
    const run = release(car, wired(j), { log: (l) => lines.push(l) });
    const out = /** @type {any} */ (await run);
    assert.equal(out.targetSha?.length, 40, 'merged into the train branch');
    assert.ok(lines.includes('== tripwire: a CI workflow (.github/workflows/ci.yml); cleared by its step 7:m1 (read the workflow)'), lines.join('\n'));
    assert.equal(car.g('show', `${out.targetSha}:src/other.js`), 'export const other = 1;\n', 'built on the target as it moved');
    assert.ok(run.calls.some((c) => String(c[0]).endsWith('ci/cloud-test.sh')), 'tested on that tree before the merge');
    assert.equal(j.latest.size, 1, 'no second step');
  } finally {
    fs.rmSync(car.dir, { recursive: true, force: true });
  }
});

// protects: an owner asked mid-run about a trip the plan foretold, or a go's line approving a trip it never predicted
test('[2167-622b00] the acceptance lists each predicted trip with its proposed line, and a car whose predicted trip carries it passes with no question', async (t) => {
  const f = {
    plan: { touches: { 11: ['train/queue-locked-tests.mjs', 'ci/test/locked.test.mjs'], 12: ['ci/test/linux.test.mjs', 'train/cron.mjs'], 13: ['src/app.js'], 14: ['infra/new.tf'], 15: ['train/'] } },
    cars: { 11: { body: '**Tripwire:** expected\n' }, 12: { body: "Its new tests skip off Linux: `{ skip: os.platform() !== 'linux' && 'Linux crontab fixture' }`." }, 13: { body: '' }, 14: { body: '' }, 15: { body: '' } },
  };
  const items = tripwireItems(f, [11, 12, 13, 14, 15], WHERE);
  assert.deepEqual(items.map((i) => [i.level, i.text.split(':')[0]]), [['ok', '#11'], ['warn', '#12'], ['warn', '#14'], ['warn', '#15']]);
  assert.match(items[0].text, /covers the trips its plan predicts \(`policy:train\/queue-locked-tests\.mjs`\)/);
  assert.match(items[1].text, /predicts trips \(`skip:ci\/test\/linux\.test\.mjs`\): propose `\*\*Tripwire:\*\* expected` on #12, its reason "it changes a skip marker added to a test"/);
  assert.match(items[2].text, /`product:infra\/new\.tf`/, 'a configured glob holds a file the car has yet to write');
  assert.match(items[3].text, /`policy:train\/`/, 'a folder holding a policy file predicts it');

  const scope = scopeValue(predictTrips({ touches: f.plan.touches[11], body: f.cars[11].body, ...WHERE }));
  const ingested = valuesOf([{ train: TRAIN, cars: [11, 13].map((issue) => ({ issue, lines: {}, effective: scoped({ tripwire: issue === 11 ? 'expected' : 'none' }, f.plan.touches[issue], f.cars[issue].body) })) }]);
  assert.deepEqual(ingested.filter((v) => v.input.endsWith('_scope')).map((v) => [v.input, v.value]), [['effective:11:tripwire_scope', scope]], 'recorded for a car with the line, so the go and its digest carry it');
  const policy = commits(t, { 'train/queue-locked-tests.mjs': "export const OWNER = 'a';\n" }, { 'train/queue-locked-tests.mjs': "export const OWNER = 'b';\n" }, { '.github/workflows/ci.yml': 'on: push\n' });
  const skip = commits(t, { 'ci/test/linux.test.mjs': "test('a', () => {});\n" }, { 'ci/test/linux.test.mjs': "test('a', () => {});\ntest('b', { skip: 'not here' }, () => {});\n" });
  const go = goWith({ 'plan:cars': '11 12', 'plan:11:touches': f.plan.touches[11].join(' '), 'effective:11:tripwire': 'expected', 'effective:11:tripwire_scope': scope, 'effective:12:tripwire': 'expected', 'effective:12:tripwire_scope': 'skip:ci/test/linux.test.mjs' });
  const run = async (/** @type {number} */ car, /** @type {ReturnType<typeof commits>} */ r, /** @type {number} */ head) => {
    const j = journal(go);
    /** @type {string[]} */
    const said = [];
    const files = r.files(r.shas[0], r.shas[head]);
    await checkTripwire({ car, train: TRAIN, pr: 9, base: r.shas[0], head: r.shas[head], files, sh: r.sh, log: (l) => said.push(l), env: ON, owners: ['example-owner'], kindOf: ROOT, steps: j.steps, inputs: j.inputs, write: j.write, now: NOW, autopilot: 'soft' });
    return { said, rows: [...j.latest.values()] };
  };
  const passed = await run(11, policy, 1);
  assert.deepEqual(passed.rows.map((row) => row.status), ['done']);
  assert.match(passed.said[0], /^== tripwire: the merge and review policy \(train\/queue-locked-tests\.mjs\); passed on #11's \*\*Tripwire:\*\* expected line/);
  await assert.rejects(run(11, policy, 2), /approved #11's \*\*Tripwire:\*\* expected line for the trips its plan predicted \(policy:train\/queue-locked-tests\.mjs\), not a CI workflow \(\.github\/workflows\/ci\.yml\)/);
  await assert.rejects(run(11, skip, 1), /not a skip marker added to a test \(ci\/test\/linux\.test\.mjs:2\)/, 'a skip the plan did not predict');
  assert.equal((await run(12, skip, 1)).rows[0].status, 'done', "the skip #12's issue asked for, in its own test");

  const old = goWith({ 'plan:cars': '11', 'plan:11:touches': 'train/queue-locked-tests.mjs ci/test/', 'effective:11:tripwire': 'expected' });
  assert.match(expectedOf(11, old, null, [{ kind: 'policy', path: 'train/queue-locked-tests.mjs' }]).said, /for no trip, its plan recording no scope, not the merge and review policy/, "#2360: 0.8.3's go approves no trip, even on a path its touches hold");
  assert.equal(expectedOf(11, goWith({ 'plan:cars': '11', 'effective:11:tripwire': 'expected' }), null, [{ kind: 'policy', path: 'train/x.mjs' }]).ok, false, 'no scope and no touches approve nothing');
  const named = goWith({ 'plan:cars': '16', 'effective:16:tripwire': 'expected', 'effective:16:tripwire_scope': 'skip:*.test.mjs skip:b.test.mjs' });
  const nested = (/** @type {string} */ file) => expectedOf(16, named, null, [{ kind: 'skip', path: file, line: 1 }]).ok;
  assert.deepEqual([nested('ci/test/a.test.mjs'), nested('lib/b.test.mjs'), nested('lib/c.spec.mjs')], [true, true, false], 'a name or a one-part glob holds a file at any depth, as the queue reads touches');

  const approved = new Map([[CARS, '11'], ['plan:11:touches', 'train/queue-locked-tests.mjs'], ['effective:11:tripwire', 'expected']]);
  const rows = (/** @type {Map<string, string>} */ was, /** @type {[string, string][]} */ ...now) => new Map([...approved, ...now, [GO_EDIT, 'e1'], [`${GRANT}e1`, `digest ${digestOf(coveredOf(was))} at ${GO} by owner`], [`${PLAN}e1`, JSON.stringify(Object.fromEntries(coveredOf(was)))]]);
  const scopeRow = /** @type {[string, string]} */ (['effective:11:tripwire_scope', 'policy:train/queue-locked-tests.mjs']);
  assert.match(goVerdict(rows(approved, scopeRow), { train: TRAIN, owners: ['owner'], autopilot: 'soft' }).text, /plan moved after the go .*effective:11:tripwire_scope: \(none\) → policy:train\/queue-locked-tests\.mjs/, "#2360: a go with a **Tripwire:** expected line and no scope asks a fresh go once the station writes the scopes");  const withScope = new Map([...approved, scopeRow]);
  assert.match(goVerdict(rows(withScope, ['effective:11:tripwire_scope', 'policy:train/'] ), { train: TRAIN, owners: ['owner'], autopilot: 'soft' }).text, /plan moved after the go .*effective:11:tripwire_scope: policy:train\/queue-locked-tests\.mjs → policy:train\//, 'a scope the go recorded is covered by its digest');
});

// protects: #2082's held titles; a changed skip condition let through as a title change
test('[2167-0d337f] a changed test title beside an unchanged skip marker and condition does not trip; a changed condition still does', (t) => {
  const line = (/** @type {string} */ title, /** @type {string} */ cond) => `test('${title}', { skip: ${cond} }, () => {});\n`;
  const r = commits(
    t,
    { 'test/a.test.mjs': `${line('#1753 the old name: reads', "process.env.CI && 'no db'")}it.skipIf(slow)('#1753 the old name: runs', () => {});\n` },
    { 'test/a.test.mjs': `${line('#1753 the first product: reads', "process.env.CI && 'no db'")}it.skipIf(slow)('#1753 the first product: runs', () => {});\n` },
    { 'test/a.test.mjs': `${line('#1753 the first product: reads', "'no db'")}it.skipIf(slow || ci)('#1753 the first product: runs', () => {});\n` },
    { 'test/a.test.mjs': "test.skip(false, 'not on this browser');\n" },
    { 'test/a.test.mjs': "test.skip(true, 'not on this browser');\n" },
  );
  const at = (/** @type {number} */ b, /** @type {number} */ h) => addedSkips({ base: r.shas[b], head: r.shas[h], files: ['test/a.test.mjs'], sh: r.sh }).map((s) => s.line);
  assert.deepEqual(at(0, 1), [], 'titles alone');
  assert.deepEqual(at(1, 2), [1, 2], 'its condition changed: the skip is new');
  assert.deepEqual(at(3, 4), [1], "a skip call's arguments are its condition: false to true skips it always");
  const py = 'tests/test_example.py';
  const p = commits(t, { [py]: "@pytest.mark.skipif(False, False, reason='environment')\n" }, { [py]: "@pytest.mark.skipif(False, True, reason='environment')\n" });
  assert.deepEqual(addedSkips({ base: p.shas[0], head: p.shas[1], files: [py], sh: p.sh }).map((s) => s.line), [1], '#2360: a later argument of a skip call is its condition too');
});

// protects: #2085's held comment and message; a directive, a check or a parse changed under a comment's cover
test('[2167-f0228a] a comment-only or Error-wording change in a policy file or workflow does not trip; a changed condition in the same file still does', async (t) => {
  const QUEUE = 'train/release-queue.mjs';
  const FLOW = '.github/workflows/macos-smoke.yml';
  const code = "export function check(x) {\n  if (x > 1) throw new Error(`too many: ${x}`);\n  return x;\n}\n";
  const flow = '# the macOS smoke\non: push\njobs:\n  smoke:\n    steps:\n      - run: |\n          # the script\'s own line\n          npm test\n';
  const r = commits(
    t,
    { [QUEUE]: code, [FLOW]: flow },
    { [QUEUE]: `// the check, said once\n${code.replace('return x;', 'return x; // as it was')}`, [FLOW]: flow.replace('# the macOS smoke', '# the macOS smoke test, on every push') },
    { [QUEUE]: code.replace('too many', 'more than one') },
    { [QUEUE]: code.replace('x > 1', 'x > 2') },
    { [QUEUE]: `// @ts-nocheck\n${code}` },
    { [QUEUE]: code.replace('  if', '  // eslint-disable-next-line no-throw-literal\n  if') },
    { [QUEUE]: code.replace('return x;', 'return /*\n*/ x;') },
    { [FLOW]: flow.replace("# the script's own line", '# another line') },
    { [QUEUE]: code.replace('throw new Error(`too many: ${x}`)', "console.log('too many')") },
    { [QUEUE]: code.replace('throw new Error(`too many: ${x}`)', "console.log('more than one')") },
    { [FLOW]: `${flow}env:\n  V: "one\n    #foo\n    two"\n` },
    { [FLOW]: `${flow}env:\n  V: "one\n    #bar\n    two"\n` },
  );
  assert.equal(await tripped(r, 0, 1), 'nothing', 'ordinary comments in a policy file and a workflow');
  assert.equal(await tripped(r, 0, 2), 'nothing', "an Error's words");
  assert.equal(await tripped(r, 0, 3), `the merge and review policy (${QUEUE})`, 'a changed condition');
  assert.equal(await tripped(r, 0, 4), `the merge and review policy (${QUEUE})`, '@ts-nocheck is a directive');
  assert.equal(await tripped(r, 0, 5), `the merge and review policy (${QUEUE})`, 'an ESLint suppression is a directive');
  assert.equal(await tripped(r, 0, 6), `the merge and review policy (${QUEUE})`, 'a block comment whose line break changes the program');
  assert.equal(await tripped(r, 6, 7), `a CI workflow (${FLOW})`, "a line in a run script is the script's");
  assert.equal(await tripped(r, 8, 9), `the merge and review policy (${QUEUE})`, "a log line's words are no Error's");
  assert.equal(await tripped(r, 0, 1, { parser: () => null }), `the merge and review policy (${QUEUE})`, 'no parser: the JavaScript trips, the workflow is read without one');
  assert.equal(espreeAt(fs.mkdtempSync(path.join(os.tmpdir(), 'no-espree-'))), null);
  assert.equal(await tripped(r, 10, 11), `a CI workflow (${FLOW})`, 'a # line inside a quoted value is the value');
  assert.deepEqual(['ci/static/comment-only.mjs', 'lib/strip-types.mjs'].map(ROOT), ['policy', 'policy'], 'the comparison that clears a trip is policy itself');
});

// protects: a routine full pass reused for a security trip once the base moved; the owner's own clearing lost
test('#2167 a pass RT_AUTOPILOT=full journalled is judged again: a moved base that makes it a security change holds it, and the owner\'s clearing stands', async (t) => {
  const WORKFLOW = '.github/workflows/ci.yml';
  const open = 'permissions: write-all\njobs:\n  a:\n    steps:\n      - run: one\n';
  const r = commits(t, { [CONF]: 'RT_AUTOPILOT=full\n', [WORKFLOW]: open }, { [WORKFLOW]: `${open}      - run: two\n` }, { [WORKFLOW]: open.replace('write-all', '\n  contents: read') });
  const j = journal();
  const run = (/** @type {number} */ base) => checkTripwire({ car: 9, train: TRAIN, pr: 9, base: r.shas[base], head: r.shas[1], files: [WORKFLOW], sh: r.sh, log: () => {}, env: ON, owners: null, kindOf: ROOT, steps: j.steps, inputs: j.inputs, write: j.write, now: NOW });
  await run(0);
  assert.deepEqual([...j.latest.values()].map((row) => [row.status, String(row.why).startsWith('RT_AUTOPILOT=full: ')]), [['done', true]]);
  await held(run(2), (m) => assert.match(m, /widens its permissions.*Its step 7:m2 is open: .*its step 7:m1 passed it on RT_AUTOPILOT=full: .*, which does not hold now/));
  const cleared = await manualStep({ train: TRAIN, action: 'done', step: 'm2', why: 'the owner read it', token: 'sqlite', queryImpl: j.queryImpl, recordImpl: (x) => j.write(x.manual_steps ?? []), gh: () => '[]', now: NOW });
  assert.ok(cleared.ok, cleared.lines.join('\n'));
  await run(2);
  assert.equal(j.latest.size, 2, "the owner's clearing passes it, with no new step");
});
