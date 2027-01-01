import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CARS, coveredOf, digestOf, GO_EDIT, goVerdict, GRANT, PLAN, wholesaleOf } from '../../train/plan-digest.mjs';
import { autopilotAt, checkTripwire, pathTrips, settingsRisks } from '../../train/tripwire.mjs';

const CAR = 2193;
const TRAIN = 7;
const CONF = 'rational-trains.product.conf';
const WORKFLOW = '.github/workflows/ci.yml';
const FLOW = 'permissions:\n  contents: read\njobs:\n  test:\n    steps:\n      - run: npm test\n';
const ROOT = pathTrips({ prefix: '', migrations: null, extra: [] });
const EVERY = 'tests lint format typecheck typing lanes crapper depcruise deps eslint gitleaks jscpd knip mutator osv semgrep rt-jscpd rt-max-lines rt-tsc';

/** A repository whose base commit holds `base` and whose head holds `head`. @param {import('node:test').TestContext} t @param {Record<string, string>} base @param {Record<string, string>} head */
function repo(t, base, head) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tripwire-2193-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const commit = (/** @type {Record<string, string>} */ files) => {
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), text);
    }
    sh('git', ['add', '-A']);
    sh('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x', '--allow-empty']);
    return sh('git', ['rev-parse', 'HEAD']).trim();
  };
  sh('git', ['init', '-q']);
  const b = commit(base);
  const h = commit(head);
  return { base: b, head: h, sh, files: sh('git', ['diff', '--name-only', b, h]).split('\n').filter(Boolean) };
}

/** checkTripwire over `change`, its journal a list; resolves to the rows written and the lines said, or rejects with the hold. @param {ReturnType<typeof repo>} change @param {Record<string, any>} [more] */
async function run(change, more = {}) {
  /** @type {Record<string, any>[]} */
  const rows = [];
  /** @type {string[]} */
  const said = [];
  const go = new Map([[`plan:${CAR}:touches`, 'train/release-queue.mjs test/car.test.mjs']]);
  await checkTripwire({ ...change, car: CAR, train: TRAIN, pr: 9, log: (l) => said.push(l), env: { RT_QUALITY_OFF: '' }, owners: null, kindOf: ROOT, steps: async () => [], inputs: async () => go, write: async (r) => (rows.push(...r), { ok: true }), now: '2026-12-09T00:00:00Z', ...more });
  return { rows, said };
}

const policyAndSkip = { 'train/release-queue.mjs': 'export const x = 2;\n', 'test/car.test.mjs': "test('later', { skip: 'not yet' }, () => {});\n" };

// protects: a full train still stopping on a routine policy change or a skip; a pass with no journal row or no reason
test('[2193-94c2b6] full, read at the base: a policy-path diff and an added skip marker pass with no open step, journalled done with the reason', async (t) => {
  const change = repo(t, { [CONF]: 'RT_AUTOPILOT=full\n', 'train/release-queue.mjs': 'export const x = 1;\n' }, policyAndSkip);
  assert.equal(autopilotAt({ base: change.base, sh: change.sh }), 'full');
  const { rows, said } = await run(change);
  assert.deepEqual(rows.map((r) => [r.status, r.source, r.kind]), [['done', 'tripwire', 'decision']]);
  assert.equal(rows[0].why, `RT_AUTOPILOT=full: the merge and review policy (train/release-queue.mjs); a skip marker added to a test (test/car.test.mjs:1); #${CAR}, its touches train/release-queue.mjs test/car.test.mjs`);
  assert.match(rows[0].title, /^Tripwire [0-9a-f]{12}: PR #9 of #2193 changes the merge and review policy, a skip marker added to a test, passed on RT_AUTOPILOT=full \(no security change\)$/);
  assert.deepEqual(said, [`== tripwire: the merge and review policy (train/release-queue.mjs); a skip marker added to a test (test/car.test.mjs:1); passed on RT_AUTOPILOT=full (no security change), journalled as step ${TRAIN}:m1`]);
  const off = await run(change, { env: { RT_QUALITY_OFF: '1' }, steps: () => assert.fail('the journal is off') });
  assert.deepEqual([off.rows.length, /passed on RT_AUTOPILOT=full .*the journal is off here/.test(off.said[0])], [0, true]);
});

// protects: RT_AUTOPILOT=full turning off the hold on a dropped gate or a widened workflow token
test('[2193-1abacb] full: a product file that drops a gate from RT_GATES, and a workflow given write-all, still open a step and hold', async (t) => {
  const gates = repo(t, { [CONF]: 'RT_AUTOPILOT=full\nRT_GATES=tests lint\n' }, { [CONF]: 'RT_AUTOPILOT=full\nRT_GATES=tests\n' });
  await assert.rejects(run(gates), (/** @type {any} */ e) => e.step === 'start' && e.message.includes(`it changes the merge and review policy (${CONF}); under RT_AUTOPILOT=full, a security change: ${CONF} drops lint from RT_GATES. Its step ${TRAIN}:m1 is open`));
  const flow = repo(t, { [CONF]: 'RT_AUTOPILOT=full\n', [WORKFLOW]: FLOW }, { [WORKFLOW]: FLOW.replace('permissions:\n  contents: read', 'permissions: write-all') });
  /** @type {Record<string, any>[]} */
  const rows = [];
  await assert.rejects(run(flow, { write: async (/** @type {any[]} */ r) => (rows.push(...r), { ok: true }) }), /a security change: \.github\/workflows\/ci\.yml widens its permissions \(job test: every scope/);
  assert.deepEqual(rows.map((r) => r.status), ['open']);
  const fake = { host: 'fake', owns: () => true, risks: () => [] };
  assert.equal((await run(flow, { ci: { policy: () => ({ ok: true, value: fake }) } })).rows[0].status, 'done', 'the decision is the adapter’s risks, not the YAML');
  assert.deepEqual(settingsRisks(`RT_OWNERS=a\nRT_TRIPWIRE_PATHS=x/**\nRT_GATES=${EVERY}\n`, 'RT_OWNERS=b\nRT_GATES=none\n'), [`${CONF} drops ${EVERY.split(' ').join(', ')} from RT_GATES`, `${CONF} changes RT_OWNERS`, `${CONF} changes RT_TRIPWIRE_PATHS`]);
  assert.deepEqual(settingsRisks('RT_GATES=tests\n', 'RT_AUTOPILOT=full\n'), [`${CONF} changes RT_AUTOPILOT`], 'unset is every gate, so nothing is dropped');
  assert.deepEqual(settingsRisks('', `RT_GATES=${EVERY}\n`), [`${CONF} sets RT_GATES where unset ran every gate and tool, the product's own among them`], 'a product tool unset ran is not in the built-in list');
});

// protects: a car turning full on for the cars after it through the system's defaults, with no hold (PR #2246, S3)
test('[2193-1abacb] the system defaults are policy, and in full a change of their RT_AUTOPILOT still holds', async (t) => {
  const defaults = 'settings.defaults.conf';
  assert.equal(ROOT(defaults), 'policy');
  const soft = repo(t, { [defaults]: 'RT_AUTOPILOT=soft\n' }, { [defaults]: 'RT_AUTOPILOT=full\n' });
  await assert.rejects(run(soft), /it changes the merge and review policy \(settings\.defaults\.conf\)\. Its step 7:m1 is open/);
  const full = repo(t, { [CONF]: 'RT_AUTOPILOT=full\n', [defaults]: 'RT_AUTOPILOT=soft\nRT_STEP_CEILING_MIN=45\n' }, { [defaults]: 'RT_AUTOPILOT=full\nRT_STEP_CEILING_MIN=45\n' });
  await assert.rejects(run(full), /a security change: settings\.defaults\.conf changes RT_AUTOPILOT\./);
  const routine = repo(t, { [CONF]: 'RT_AUTOPILOT=full\n', [defaults]: 'RT_STEP_CEILING_MIN=45\n' }, { [defaults]: 'RT_STEP_CEILING_MIN=60\n' });
  assert.equal((await run(routine)).rows[0].status, 'done');
});

// protects: [2373-2d3cd8] soft drifting from the hold the owner relies on; a car turning on full by its own diff; a base with no line left in soft
test('[2193-63086f] soft, kept by the product file, holds as before: the same diff opens its step, and a car that writes full into its own product file is still soft', async (t) => {
  const bare = repo(t, { 'a.txt': '1\n' }, { 'a.txt': '2\n' });
  assert.equal(autopilotAt({ base: bare.base, sh: bare.sh }), 'full', "no product file: this copy's defaults, full");
  const plain = repo(t, { [CONF]: 'RT_AUTOPILOT=soft\n', 'train/release-queue.mjs': 'export const x = 1;\n' }, policyAndSkip);
  assert.equal(autopilotAt({ base: plain.base, sh: plain.sh }), 'soft', "the product file's soft over the defaults' full");
  const reasons = 'the merge and review policy (train/release-queue.mjs); a skip marker added to a test (test/car.test.mjs:1)';
  await assert.rejects(run(plain), (/** @type {any} */ e) => e.message.startsWith(`the tripwire holds PR #9 of #2193 for the owner (RT_OWNERS is unset: whoever clears its step stands for the owner): it changes ${reasons}. Its step ${TRAIN}:m1 is open`));
  const own = repo(t, { [CONF]: 'RT_AUTOPILOT=soft\n' }, { ...policyAndSkip, [CONF]: 'RT_AUTOPILOT=full\n' });
  assert.equal(autopilotAt({ base: own.base, sh: own.sh }), 'soft');
  await assert.rejects(run(own), /Its step 7:m1 is open/);
  assert.equal(autopilotAt({ base: 'HEAD', sh: () => 'RT_AUTOPILOT=maybe\n' }), 'soft', 'a value that is no mode is soft');
});

const T = '2026-12-09T01:00:00Z';
const APPROVED = new Map([[CARS, '1 2 3 4'], ['lanes', '3'], ['plan:developer_model', 'claude-opus-5-5'], ['plan:1:depends', 'none'], ['effective:1:developer_effort', 'high'], ...[1, 2, 3, 4].map((c) => /** @type {[string, string]} */ ([`plan:${c}:touches`, 'a.mjs']))]);
/** The rows of a go given on `approved`, read with the plan `now`. @param {Map<string, string>} now @param {{ edit?: string, grant?: string }} [o] */
const rowsOf = (now, { edit = 'e1', grant = `digest ${digestOf(coveredOf(APPROVED))} at ${T} by owner` } = {}) =>
  new Map([...now, [GO_EDIT, edit], [`${GRANT}e1`, grant], [`${PLAN}e1`, JSON.stringify(Object.fromEntries(coveredOf(APPROVED)))]]);
const moved = (/** @type {[string, string][]} */ ...pairs) => new Map([...APPROVED, ...pairs]);
const verdict = (/** @type {Map<string, string>} */ rows, /** @type {'soft' | 'full'} */ autopilot) => goVerdict(rows, { train: TRAIN, owners: ['owner'], autopilot });

// protects: full asking a fresh go for every touches cell, or passing a new lane count, model or a replaced plan; soft moving
test('#2193 the go in full: a routine move passes, a wholesale one asks a fresh go, and soft holds every move as before', () => {
  const routine = rowsOf(moved(['plan:1:touches', 'a.mjs b.mjs'], ['effective:1:developer_effort', 'xhigh'], ['plan:1:depends', '2'], [CARS, '1 2 3 4 5'], ['plan:5:touches', 'c.mjs']));
  const full = verdict(routine, 'full');
  assert.equal(full.ok, true, full.text);
  assert.match(full.text, /^given by @owner at \S+ \(edit e1\), plan digest \S+; the plan moved since in routine ways, which RT_AUTOPILOT=full lets pass \(#2193\): effective:1:developer_effort: high → xhigh; plan:1:depends: none → 2; /);
  const soft = verdict(routine, 'soft');
  assert.equal(soft.ok, false);
  assert.match(soft.text, /^train #7's plan moved after the go of \S+ by @owner \(digest \S+, now \S+\): .*plan:cars: 1 2 3 4 → 1 2 3 4 5\. a fresh go is needed: /);
  assert.equal(verdict(rowsOf(APPROVED), 'full').text, verdict(rowsOf(APPROVED), 'soft').text, 'an unmoved plan reads the same in both');
  for (const [pairs, why] of /** @type {[[string, string][], string][]} */ ([
    [[['lanes', '2']], 'lanes changed'],
    [[['plan:developer_model', 'claude-sonnet-5-5']], 'plan:developer_model changed'],
    [[['plan:1:touches', 'unread']], 'plan:1:touches could not be read'],
    [[[CARS, '1 5 6 7']], '6 cars added or moved out, more than half of the 4 it approved'],
  ])) {
    const v = verdict(rowsOf(moved(...pairs)), 'full');
    assert.equal(v.ok, false, why);
    assert.ok(v.text.includes(`RT_AUTOPILOT=full lets a routine move pass, and this one is wholesale: ${why}. a fresh go is needed`), v.text);
  }
  assert.equal(wholesaleOf(APPROVED, moved([CARS, '1 2 3 5'])), null, 'one car out and one in: two of four, half');
});

// protects: full letting a withdrawn, unreadable, unestablished or stranger's go start or release a train
test('#2193 both modes refuse a withdrawn, unread, unestablished or wrong-owner go, in the same words', () => {
  const routine = moved(['plan:1:touches', 'b.mjs']);
  const cases = [rowsOf(routine, { edit: 'none' }), rowsOf(routine, { edit: 'unread' }), rowsOf(routine, { grant: `unestablished at ${T} by owner: its edits were not read` }), rowsOf(routine, { grant: `digest 0123456789abcdef at ${T} by mallory` })];
  for (const rows of cases) {
    const [soft, full] = [verdict(rows, 'soft'), verdict(rows, 'full')];
    assert.deepEqual([soft.ok, full.ok], [false, false], full.text);
    assert.equal(full.text, soft.text);
  }
});
