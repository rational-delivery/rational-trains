import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BASELINE_DIRS, ROOT } from '../../ci/static/ratchet.mjs';
import { PRODUCT_FILE } from '../../lib/product.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { coverageCache, crapGate, crapHeld, crapRefusal, releaseBaselines } from '../../train/queue-crap.mjs';
import { crapStep } from '../../train/release-queue.mjs';

const HEAD = 'abcdef1234567890abcdef1234567890abcdef12';
const BRANCH = 'train/0.7.23';
const crapper = (o = {}) => ({ tool: 'crapper', mode: 'enforce', state: 'ok', reason: null, failed: false, increases: [], lowerable: [], ...o });
const record = (o = {}, tool = crapper()) => ({ run: 'cov-1', commit: 'abcdef1', coverageBuild: true, exit: 0, staticAnalysis: { tools: [tool] }, ...o });
const SLACK = crapper({ lowerable: [{ rule: 'crap-over-30', count: 240, baseline: 251 }] });

const tree = (gates) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crap-held-974-'));
  const dir = path.join(root, path.relative(ROOT, BASELINE_DIRS.at(-1)));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'crapper.json'), JSON.stringify({ tool: 'crapper', mode: 'enforce', rules: { 'crap-over-30': 240 } }));
  fs.writeFileSync(path.join(root, PRODUCT_FILE), `RT_GATES=${gates}\n`);
  return root;
};

// protects: #974 C4, a car cut before the target named crapper in RT_GATES merged on the gates cached before the merge
test("crapHeld reads RT_GATES from the merged tree's own file, not the checkout's cached facts", () => {
  const roots = { named: tree('tests crapper'), left: tree('tests eslint') };
  try {
    assert.equal(crapHeld({ root: roots.named }), true);
    assert.equal(crapHeld({ root: roots.left }), false);
  } finally {
    for (const root of Object.values(roots)) fs.rmSync(root, { recursive: true, force: true });
  }
});

// protects: #974 L4, crapper's slack let into main because the gate's coverage build reads it as no failure
test('into main the gate refuses a crapper below its baseline; into a train branch it holds', () => {
  assert.equal(crapRefusal(record({}, SLACK), HEAD), null);
  assert.equal(crapRefusal(record({}, SLACK), HEAD, true), `crapper is below its baseline in run cov-1: crap-over-30 240 < 251, and a release into main leaves no slack: lower it (node ${systemPrefix()}ci/static/ratchet.mjs --update crapper --run cov-1) and push`);
  assert.equal(crapRefusal(record(), HEAD, true), null, 'at its baseline a release passes');
  let built = 0;
  const sh = (cmd) => (cmd === 'git' ? `${BRANCH}\n` : (built += 1, ''));
  assert.throws(() => crapGate({ sh, head: HEAD, log: () => {}, readCache: () => (built ? record({ run: 'cov-2' }, SLACK) : record({}, SLACK)), release: true }), /below its baseline in run cov-2: crap-over-30 240 < 251/);
  assert.equal(built, 1);
});

const ordinary = { run: 'run-1', lowered: [{ tool: 'jscpd', rule: 'clones', before: 9, after: 8 }], files: ['ci/static/system-baseline/jscpd.json'], writes: [['/x/jscpd.json', 'j']], didNotRun: [], passedOver: [{ tool: 'osv', reason: 'o' }, { tool: 'crapper', reason: 'not applicable' }], above: [], invalid: [] };
const coverage = { run: 'cov-1', lowered: [{ tool: 'jscpd', rule: 'clones', before: 9, after: 7 }, { tool: 'crapper', rule: 'crap-over-30', before: 251, after: 240 }], files: ['ci/static/system-baseline/jscpd.json', 'ci/static/system-baseline/crapper.json'], writes: [['/x/jscpd.json', 'j2'], ['/x/crapper.json', 'c']], didNotRun: [], above: [], invalid: [] };

const lowering = ({ cached, dryRun = false, held = true }) => {
  const asked = [];
  const lines = [];
  const lower = (o) => (asked.push(o.findRunImpl?.() ?? 'latest'), o.findRunImpl ? coverage : ordinary);
  const sh = (cmd) => (cmd === 'git' ? `${BRANCH}\n` : '');
  const out = releaseBaselines({ commit: HEAD, sh, log: (l) => lines.push(l), dryRun, held, lower, readCache: (file) => (assert.equal(file, coverageCache(BRANCH)), cached) });
  return { out, asked, lines };
};

// protects: #974 L4, the release lowering every tool but crapper, which its ordinary run reads not applicable
test("the release lowers crapper from the commit's coverage build and every other tool from its own run", () => {
  const { out, asked } = lowering({ cached: record() });
  assert.deepEqual(asked, ['latest', 'cov-1']);
  assert.equal(out.run, 'run-1 (crapper: cov-1)');
  assert.deepEqual(out.lowered, [ordinary.lowered[0], coverage.lowered[1]]);
  assert.deepEqual(out.files, ['ci/static/system-baseline/jscpd.json', 'ci/static/system-baseline/crapper.json']);
  assert.deepEqual(out.writes, [['/x/jscpd.json', 'j'], ['/x/crapper.json', 'c']]);
  assert.deepEqual(out.passedOver, [{ tool: 'osv', reason: 'o' }], 'crapper was lowered, so it is not said to be passed over');
  assert.equal(lowering({ cached: record(), held: false }).out, ordinary);
  const dry = lowering({ cached: null, dryRun: true });
  assert.equal(dry.out, ordinary);
  assert.deepEqual(dry.lines, ['== CRAP: no coverage build of the tree being merged is recorded: the release takes a coverage build of abcdef12 and lowers crapper from it']);
});

const queueStep = async (target, { held = true, after = record({ run: 'cov-2' }) } = {}) => {
  const steps = [];
  const lines = [];
  const built = [];
  const sh = (cmd, args) => (cmd === 'git' ? `${BRANCH}\n` : (built.push([cmd, ...args].join(' ')), ''));
  const step = async (name, fn) => (steps.push(name), fn());
  const gate = (o) => crapGate({ ...o, readCache: () => (built.length ? after : null) });
  const run = await crapStep({ target, step, sh, head: HEAD, log: (l) => lines.push(l), held: () => held, gate });
  return { run, steps, lines, built };
};

// protects: #1227, a coverage build (~24 min) on every car's merge into the train branch, or the gate lost at the release into main
test('the queue takes a coverage build and the gate into main only; into a train branch it says where crapper is checked', async () => {
  const car = await queueStep(BRANCH);
  assert.deepEqual([car.steps, car.built, car.lines], [[], [], ["== crapper: checked at the train's release into main"]]);
  const release = await queueStep('main');
  assert.equal(release.run, 'cov-2');
  assert.deepEqual(release.steps, ['crapper on a coverage build of the tree being merged']);
  assert.deepEqual(release.built, [`${systemPrefix()}ci/cloud-test.sh --coverage release-queue`]);
  await assert.rejects(queueStep('main', { after: record({ run: 'cov-2' }, SLACK) }), /below its baseline in run cov-2: crap-over-30 240 < 251, and a release into main leaves no slack/);
  await assert.rejects(queueStep('main', { after: record({ run: 'cov-2' }, crapper({ failed: true, increases: [{ rule: 'crap-over-30', count: 241, baseline: 240 }] })) }), /above its baseline in run cov-2: crap-over-30 241 > 240/);
  for (const target of [BRANCH, 'main']) assert.deepEqual(await queueStep(target, { held: false }), { run: undefined, steps: [], lines: [], built: [] });
});
