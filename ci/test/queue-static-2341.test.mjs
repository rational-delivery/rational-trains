// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { inDir, shIn, trainCar } from '../../cloud-reviewer/test/fixtures/queue-car.mjs';
import { systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { brief, verdict } from '../static/ratchet.mjs';
import { materialize, productAdapters, TRUSTED_FILE } from '../static/registry.mjs';
import { runStage } from '../static/run.mjs';
import { carLastRun, skipIfPassed } from '../../train/queue-skip.mjs';
import { cloudRunCache, releaseCar, runCloudTests } from '../../train/release-queue.mjs';
import { oneSide } from './fixtures/product.mjs';

const CLOUD_TEST = `${systemPrefix()}ci/cloud-test.sh`;
const TRAIN = 'train/0.8.10';
const HEAD = 'abcdef0123456789abcdef0123456789abcdef01';
const TIMED_OUT = 'timed out after 250 s';
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

const ran = (tool) => ({ tool, mode: 'enforce', state: 'ok', failed: false });
const unread = (tool, o = {}) => ({ tool, mode: 'enforce', state: 'did not run', reason: TIMED_OUT, failed: false, ...o });
const recordOf = (run, tools, o = {}) => ({ run, commit: 'abcdef01', verdict: 'PASSED', exit: 0, staticAnalysis: { tools }, ...o });
/** States that are no missing result: a second run would give the same. */
const NO_MISS = [ran('eslint'), unread('osv', { reason: 'osv-scanner is not installed', notInstalled: 'osv-scanner' }), { tool: 'crapper', mode: 'enforce', state: 'not applicable', reason: 'no coverage', failed: false }, unread('mutator', { mode: 'report' })];

/** The queue's skip on a car's last run, from the journal's row and the record on this machine. */
async function skipOn({ row = null, record = null }) {
  const said = [];
  const sh = (_, args) => (args[0] === 'branch' ? 'fix/9-car\n' : `${HEAD}\n`);
  const lastRun = (branch) => carLastRun(branch, { cacheFile: 'stand-in', queryImpl: async () => (row ? [row] : []), token: () => 't', readCache: () => record, lanesRun: () => false });
  const skipped = await skipIfPassed({ sh, target: TRAIN, head: HEAD, carHead: HEAD, lastRun, pr: 9, log: (l) => said.push(l), recordImpl: async () => {} });
  return { skipped: skipped?.run ?? null, said };
}

/** The queue's runs into `target`, each a record, or a record with `fails`; null leaves none. */
function queue(runs, target = TRAIN) {
  const said = [];
  let calls = 0;
  let cache = { run: 'older', verdict: 'PASSED' };
  const sh = () => {
    const next = runs[calls++];
    if (next) cache = next;
    if (next?.fails) throw Object.assign(new Error('cloud-test.sh exited 1'), { evidence: { report: null } });
    return '';
  };
  let error = null;
  try {
    runCloudTests({ sh, target, log: (l) => said.push(l), readCache: () => cache, cacheFile: 'stand-in' });
  } catch (e) {
    error = e;
  }
  return { calls, said, error };
}

// protects: [2341-c5e408] a car whose semgrep timed out merging on that run's overall PASSED (unit)
test('[2341-c5e408] a run without an enforced tool\'s result is not reused, and a whole one is', async () => {
  const held = await skipOn({ record: recordOf('r1', [ran('eslint'), unread('semgrep'), unread('rt-tsc')]) });
  assert.deepEqual(held, { skipped: null, said: [`== run r1 passed on abcdef01 and is not reused: semgrep did not run (${TIMED_OUT}); rt-tsc did not run (${TIMED_OUT}); the tests run (#2341)`] });
  assert.equal((await skipOn({ record: recordOf('r1', [ran('eslint'), ran('semgrep')]) })).skipped, 'r1');

  const row = { run_id: 'r2', commit: 'abcdef01', verdict: 'PASSED', exit_code: 0, scope: 'full' };
  assert.equal((await skipOn({ row, record: recordOf('r2', [ran('semgrep')]) })).skipped, 'r2');
  assert.equal((await skipOn({ row, record: recordOf('r2', [unread('semgrep')]) })).skipped, null);
  for (const record of [null, recordOf('r1', [ran('semgrep')])]) {
    const other = await skipOn({ row, record });
    assert.equal(other.skipped, null, "the journal's row says nothing of its tools");
    assert.match(other.said[0], /its own record is not on this machine/);
  }
});

// protects: [2341-c5e408] a car run made before its PR, compared with main, whose lowered baseline no check saw (unit)
test('[2341-c5e408] a run whose static analysis compared with another base than the target is not reused', async () => {
  const against = (base) => skipOn({ record: { ...recordOf('r1', []), staticAnalysis: { base, tools: [ran('semgrep')] } } });
  assert.equal((await against(`origin/${TRAIN}`)).skipped, 'r1');
  const early = await against('origin/main');
  assert.equal(early.skipped, null);
  assert.match(early.said[0], /its static analysis compared with origin\/main, not origin\/train\/0\.8\.10; the tests run/);
  assert.equal((await against(null)).skipped, null, 'a base nobody knows');
});

// protects: [2341-d48244] a machine without a tool, or a product without its files, holding every car (unit)
test('[2341-d48244] a tool only not installed, not applicable or not enforced neither blocks the skip nor runs the queue again', async () => {
  assert.equal((await skipOn({ record: recordOf('r1', NO_MISS) })).skipped, 'r1');
  assert.equal((await skipOn({ record: recordOf('r1', []) })).skipped, 'r1');
  assert.equal((await skipOn({ record: { ...recordOf('r1', []), staticAnalysis: undefined, source: 'ci' } })).skipped, 'r1', "a product's own CI has no static record");
  for (const tools of [NO_MISS, []]) {
    const r = queue([recordOf('r1', tools)]);
    assert.deepEqual([r.error, r.calls, r.said], [null, 1, []]);
  }
});

// protects: [2742-2030ef] the car's own run of a tool it adds refused by the queue, or reused with no word of it (unit)
test('[2742-2030ef] a run whose one missing tool is new in the car is reused, the tool named; beside another missing one it is not', async () => {
  const added = unread('ruff', { reason: 'it has no adapter', newTool: true });
  const reused = await skipOn({ record: recordOf('r1', [ran('eslint'), added]) });
  assert.equal(reused.skipped, 'r1');
  assert.equal(reused.said[0], '== static: ruff is new on this branch, its declaration not at the merge base yet: no result of it is asked for before the merge (#2742)');
  const held = await skipOn({ record: recordOf('r1', [unread('semgrep'), added]) });
  assert.equal(held.skipped, null);
  assert.match(held.said[0], /not reused: semgrep did not run/);
  assert.doesNotMatch(held.said[0], /ruff/);
});

// protects: [2742-2030ef] a tool the branch only moved, or added with a declaration no run could take, let through as a new one (integration)
test('[2742-2030ef] a tool is new only where the branch adds it whole: not one moved from elsewhere, nor one whose declaration breaks its contract', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'new-tool-2742-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (file, value) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), JSON.stringify(value));
  };
  const declaration = { contract: 1, kind: 'declaration', seam: 'static', adapter: { id: 'ruff', version: '1.0.0' }, invoke: { profile: 'command', argv: ['ruff'] }, enforcement: 'enforce', spec: { tool: 'ruff', format: 'findings' } };
  const baselineDir = [path.join(root, 'baseline')];
  put('baseline/ruff.json', { tool: 'ruff', mode: 'enforce', rules: {} });
  materialize({ folder: 'tools', rev: 'a'.repeat(40), file: path.join(root, TRUSTED_FILE), git: () => Buffer.from('') });
  const markOf = async (said, removed) => {
    put('tools/ruff.json', said);
    const [result] = await runStage({ root, staticDir: path.join(root, 'none'), baselineDir, reportDir: path.join(root, 'report'), adapters: productAdapters({ root }), log: () => {}, changed: { files: [], removed }, record: {} });
    assert.equal(result.status, 'did not run');
    return result.newTool === true;
  };
  assert.equal(await markOf(declaration, ['docs/ruff.md']), true);
  for (const moved of ['old/tools/ruff.json', 'ci/static/ruff.mjs']) assert.equal(await markOf(declaration, [moved]), false, moved);
  for (const broken of [{ ...declaration, invoke: {} }, { ...declaration, invoke: { ...declaration.invoke, argv: ['node', '../../outside.mjs'] } }, { ...declaration, spec: { ...declaration.spec, tool: 'other' } }, null]) assert.equal(await markOf(broken, []), false, JSON.stringify(broken));
  const released = () => {
    const [row] = brief(verdict({ reportDir: path.join(root, 'report'), baselineDir, adapters: productAdapters({ root }), record: { classes: {}, problem: null }, checks: {}, release: true })).tools;
    return [row.newTool, row.failed];
  };
  assert.deepEqual(released(), [undefined, true], 'a release still needs the result of any other enforced tool');
  await markOf(declaration, []);
  assert.deepEqual(released(), [true, false], "main gets the train's new tool only by this release");
});

// protects: [2341-130bf5] the queue's own run into a train branch passing with no result of an enforced tool (unit)
test('[2341-130bf5] into a train branch a run without an enforced tool\'s result runs once more, and a second one throws', () => {
  const missing = (run) => recordOf(run, [ran('eslint'), unread('semgrep')]);
  const words = `the queue's run into ${TRAIN} has no result of semgrep (${TIMED_OUT})`;
  const once = queue([missing('r1'), recordOf('r2', [ran('eslint'), ran('semgrep')])]);
  assert.deepEqual([once.error, once.calls, once.said], [null, 2, [`== ${words}; running the cloud tests once more (#2341)`]]);
  const twice = queue([missing('r1'), missing('r2')]);
  assert.deepEqual([twice.error?.message, twice.calls], [`${words} twice`, 2]);

  const failing = (run, o = {}) => recordOf(run, [ran('eslint'), unread('semgrep', { failed: true })], { verdict: 'FAILED', exit: 1, onlyStaticFailed: true, report: `https://x/${run}`, fails: true, ...o });
  const underFail = queue([failing('r1'), failing('r2')]);
  assert.deepEqual([underFail.error?.message, underFail.error?.evidence, underFail.calls], [`${words} twice`, { report: 'https://x/r2' }, 2], 'RT_STATIC_MISSING=fail');
  const tests = queue([failing('r1', { onlyStaticFailed: false })]);
  assert.deepEqual([tests.error?.message, tests.calls], ['cloud-test.sh exited 1', 1], 'a failure of anything else stops at once');

  const unsummed = (run) => ({ run, commit: 'abcdef01', exit: 0 });
  const lost = queue([unsummed('r1'), unsummed('r2')]);
  assert.deepEqual([lost.error?.message, lost.calls], [`the queue's run into ${TRAIN} has no result of the static analysis (the run's summary could not be read) twice`, 2]);

  const noRecord = queue([null]);
  assert.deepEqual([noRecord.error, noRecord.calls], [null, 1]);
  assert.match(noRecord.said[0], /left no record of its own/);
  assert.deepEqual([queue([missing('r1')], 'main').calls, queue([missing('r1')], 'main').said], [1, []], "a release's own run fails on it");
});

// protects: [2341-130bf5] a hold that names the tool and merges the car all the same (integration)
test('[2341-130bf5] the held car is not pushed and not merged', async () => {
  const car = trainCar();
  made.push(car.dir);
  if (oneSide()) {
    car.w('changelog.d/9.md', '**Change:** feature\n\n- **A car.** It does a thing (#9).\n');
    car.g('add', '-A');
    car.g('commit', '-qm', "the car's kind");
  }
  const cache = cloudRunCache('feat/9-car');
  made.push(cache);
  const { sh, calls } = shIn(car.work);
  let runs = 0;
  const queueSh = (cmd, args, opts) => {
    if (cmd !== CLOUD_TEST) return sh(cmd, args, opts);
    fs.mkdirSync(path.dirname(cache), { recursive: true });
    fs.writeFileSync(cache, JSON.stringify(recordOf(`run-${(runs += 1)}`, [unread('semgrep')])));
    return '';
  };
  const error = await inDir(car.work, () => releaseCar({ pr: 9, target: 'train/0.5.x', train: 7, releaseDate: () => '2026-12-24', localTests: false, log: () => {}, recordImpl: async () => {}, sh: queueSh })).catch((e) => e);
  assert.equal(error?.message, `cloud tests on the tree being merged: the queue's run into train/0.5.x has no result of semgrep (${TIMED_OUT}) twice`);
  assert.deepEqual([runs, error.merged], [2, false]);
  assert.deepEqual(calls.filter((c) => c.includes('merge') && c[0] === 'gh').concat(calls.filter((c) => c[0] === 'git' && c[1] === 'push')), []);
});

// protects: [2341-6f926c] the queue or the ratchet growing past the limit rt-max-lines holds (unit)
test('[2341-6f926c] release-queue.mjs and ratchet.mjs stay within 800 code lines', () => {
  for (const file of ['train/release-queue.mjs', 'ci/static/ratchet.mjs']) {
    const text = fs.readFileSync(path.join(systemRoot(), file), 'utf8').replace(/^\s*\/\*[\s\S]*?\*\/[ \t]*$/gm, '');
    const code = text.split('\n').filter((l) => l.trim() && !l.trim().startsWith('//')).length;
    assert.ok(code > 100 && code <= 800, `${file}: ${code} code lines`);
  }
});
