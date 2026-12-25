import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BASELINE_DIRS, ROOT } from '../../ci/static/ratchet.mjs';
import { PRODUCT_FILE } from '../../lib/product.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { coverageTouch } from '../../train/coverage-touch.mjs';
import { coverageCache, crapGate, crapHeld, crapRefusal, crapStep, releaseBaselines } from '../../train/queue-crap.mjs';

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
test('the queue takes a coverage build and the gate into main; a car that leaves coverage as it is hears, into a train branch, where crapper is checked', async () => {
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

const touched = async (t, before, change) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-touch-974-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
  const commit = (name) => (git('add', '-A'), git('commit', '-q', '-m', name));
  git('init', '-q', '-b', 'fix/1-car');
  git('config', 'diff.noprefix', 'true');
  for (const [name, text] of Object.entries(before)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  commit('base');
  git('update-ref', `refs/remotes/origin/${BRANCH}`, 'HEAD');
  change(root);
  commit('car');
  return coverageTouch({ sh: (_cmd, args) => git(...args), target: BRANCH, head: 'HEAD' });
};

// protects: a coverage line lost with its whole file, or read as a patch header, and a file only moved or made executable costing a build (integration)
test('#2342 a deleted file and a line that looks like a header count; a file only moved, a new mode and a Markdown page do not', async (t) => {
  const line = 'delete process.env.NODE_V8_COVERAGE;\n';
  const at = (root, name) => path.join(root, name);
  assert.equal(await touched(t, { 'a test.mjs': line }, (root) => fs.rmSync(at(root, 'a test.mjs'))), `a test.mjs: -${line.trim()}`);
  assert.equal(await touched(t, { 'q.sql': '-- VITEST_COVERAGE\nselect 1;\n' }, (root) => fs.writeFileSync(at(root, 'q.sql'), 'select 1;\n')), 'q.sql: --- VITEST_COVERAGE');
  assert.equal(await touched(t, { 'a.mjs': line }, (root) => fs.renameSync(at(root, 'a.mjs'), at(root, 'b.mjs'))), null);
  assert.equal(await touched(t, { 'a.mjs': line }, (root) => fs.chmodSync(at(root, 'a.mjs'), 0o755)), null);
  assert.equal(await touched(t, { 'a note.md': 'x\n' }, (root) => fs.writeFileSync(at(root, 'a note.md'), line)), null);
  assert.equal(await touched(t, { [`${systemPrefix()}ci/lcov.mjs`]: 'x\n' }, (root) => fs.renameSync(at(root, `${systemPrefix()}ci/lcov.mjs`), at(root, 'lcov.mjs'))), `${systemPrefix()}ci/lcov.mjs`);
});

// protects: a build whose record keeps no uncovered count read as complete in silence, and a dry run lowering from an incomplete one (unit)
test('#2342 a record with no uncovered count says it is not checked, and a dry run leaves an incomplete build to be taken again', () => {
  const base = { run: 'base-1', commit: null, uncovered: 1, list: [] };
  const lines = [];
  const pass = (kept, against) => crapGate({ sh: () => `${BRANCH}\n`, head: HEAD, log: (l) => lines.push(l), readCache: () => kept, base: against });
  assert.equal(pass(record(), base), 'cov-1');
  assert.match(lines[0], /whether the build is complete is not checked: run cov-1 records no uncovered count$/);
  assert.equal(pass(record({}, crapper({ metrics: { files: 455, files_uncovered: 1 } })), base), 'cov-1');
  assert.doesNotMatch(lines[1], /not checked/);
  const partial = record({}, crapper({ metrics: { files: 455, files_uncovered: 56 } }));
  const asked = [];
  releaseBaselines({ commit: HEAD, sh: () => `${BRANCH}\n`, log: (l) => asked.push(l), dryRun: true, held: true, against: base, lower: () => ordinary, readCache: () => partial });
  assert.match(asked[0], /run cov-1 is an incomplete coverage build: 56 of 455 .*: the release takes a coverage build of abcdef12/);
});

// protects: [2742-5820af] many new functions pushing the count of the rest past what the queue's step keeps, or a refusal with no new function naming one (unit)
test("[2742-5820af] the queue's refusal opens with as many whole names as its step keeps and the count of the rest, and its log has them all", () => {
  const base = { run: 'base-1', commit: null, uncovered: 0, list: ['lib.old/kept'] };
  const refused = (functions) => {
    const lines = [];
    let built = false;
    const tool = crapper({ failed: true, increases: [{ rule: 'crap-over-30', count: 9, baseline: 1 }], functions });
    const sh = (cmd) => (cmd === 'git' ? `${BRANCH}\n` : ((built = true), ''));
    const go = () => crapGate({ sh, head: HEAD, log: (l) => lines.push(l), readCache: () => (built ? record({ run: 'cov-2' }, tool) : null), base });
    let message = '';
    assert.throws(go, (error) => Boolean((message = error.message)));
    return { kept: message.slice(0, 300), log: lines.join('\n') };
  };
  const names = Array.from({ length: 12 }, (_, i) => ({ namespace: 'lib.some-module', name: `newFunction${i}`, file: 'lib/some-module.mjs', line: i + 1, crap: 40 }));
  const many = refused(names);
  const shown = many.kept.match(/lib\.some-module\/newFunction\d+(?=[, ])/g) ?? [];
  assert.ok(shown.length > 1 && shown.length < 12, many.kept);
  assert.ok(many.kept.includes(` and ${12 - shown.length} more; crapper is above its baseline in run cov-2: crap-over-30 9 > 1`), many.kept);
  for (const f of names) assert.ok(many.log.includes(`lib.some-module/${f.name} (lib/some-module.mjs:${f.line}) CRAP 40`), f.name);
  const long = refused([{ ...names[0], name: 'n'.repeat(240) }, names[1]]);
  assert.ok(long.kept.includes('n'.repeat(240)), 'one name at least, whole');
  for (const none of [undefined, [{ namespace: 'lib.old', name: 'kept', crap: 50 }]]) assert.match(refused(none).kept, /^crapper is above its baseline in run cov-2/);
});
