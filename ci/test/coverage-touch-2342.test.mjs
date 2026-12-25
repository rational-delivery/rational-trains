import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as queueCrap from '../../train/queue-crap.mjs';
import * as releaseQueue from '../../train/release-queue.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';

const CAR = 'fix/2342-coverage';
const TRAIN = 'train/0.8.10';

async function queued(t, file, [before, after], { held = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-touch-2342-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 }).trim();
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  };
  git('init', '-q', '-b', CAR);
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  write(file, before);
  git('add', '--', file);
  git('commit', '-qm', 'target base');
  git('branch', TRAIN);
  write(file, after);
  git('add', '--', file);
  git('commit', '-qm', 'car change');
  const carHead = git('rev-parse', 'HEAD');
  git('checkout', '-q', TRAIN);
  write('train-only.txt', 'another car\n');
  git('add', '--', 'train-only.txt');
  git('commit', '-qm', 'target advances');
  git('update-ref', `refs/remotes/origin/${TRAIN}`, git('rev-parse', 'HEAD'));
  git('checkout', '-q', CAR);
  git('merge', '-q', '--no-edit', TRAIN);
  const head = git('rev-parse', 'HEAD');
  const files = git('diff', '--name-only', `origin/${TRAIN}...HEAD`).split('\n').filter(Boolean);
  assert.notEqual(head, carHead);
  const steps = [];
  const gates = [];
  const builds = [];
  const lines = [];
  const sh = (cmd, args) => {
    if (cmd === 'git') {
      assert.ok(['diff', 'rev-parse', 'show', 'merge-base', 'ls-files', 'branch'].includes(args[0]), `unexpected git command: ${args.join(' ')}`);
      return git(...args);
    }
    assert.equal(cmd, `${systemPrefix()}ci/cloud-test.sh`);
    assert.deepEqual(args, ['--coverage', 'release-queue']);
    builds.push(git('rev-parse', 'HEAD'));
    return '';
  };
  const record = {
    run: 'car-coverage', commit: head, coverageBuild: true, exit: 0,
    staticAnalysis: { tools: [{ tool: 'crapper', state: 'ok', failed: false, functions: [],
      metrics: { files: 100, files_uncovered: 0 }, increases: [], lowerable: [{ rule: 'crap-over-30', count: 1, baseline: 2 }] }] },
  };
  const gate = (options) => {
    gates.push(options);
    return queueCrap.crapGate({ ...options, base: { run: 'base-coverage', commit: null, uncovered: 0, list: [] }, readCache: (cache) => {
      assert.equal(cache, queueCrap.coverageCache(CAR));
      return builds.length ? record : null;
    } });
  };
  const crapStep = queueCrap.crapStep ?? releaseQueue.crapStep;
  const run = await crapStep({ target: TRAIN, files, head, sh, held: () => held, gate, log: (line) => lines.push(line), step: async (name, fn) => {
    steps.push(name);
    return fn();
  } });
  return { run, head, steps, gates, builds, lines };
}

function checked(out, file) {
  assert.deepEqual(out.builds, [out.head], 'coverage is measured on the tree with the advanced target merged in');
  assert.equal(out.steps.length, 1);
  assert.equal(out.gates.length, 1);
  assert.equal(out.gates[0].head, out.head);
  assert.notEqual(out.gates[0].release, true, 'a car may keep slack below the baseline');
  assert.ok(out.lines.some((line) => line.includes(file)), `the coverage trigger must be logged: ${out.lines.join('\n')}`);
}

const machinery = ['ci/coverage.mjs', 'ci/lcov.mjs', 'ci/v8-lcov.mjs', 'ci/reach-trace.mjs', 'ci/reach-map.mjs', 'ci/coverage-worktree.sh', 'ci/run-tests.sh', 'ci/static/crapper.mjs', 'ci/static/functions.mjs', 'ci/run-scope.mjs', 'ci/cloud-test.sh'].map((file) => `${systemPrefix()}${file}`);

for (const file of machinery) {
  // protects: a change to coverage machinery reaching the train before crapper has read its merged tree (integration)
  test(`[2342-ac291a] a change to ${file} takes a coverage build before its train merge`, async (t) => {
    checked(await queued(t, file, ['// old machinery\n', '// changed machinery\n']), file);
  });
}

const tokens = [
  'delete env.NODE_V8_COVERAGE;',
  'delete env.VITEST_COVERAGE;',
  "const flags = ['--experimental-test-coverage'];",
  "coverage.include = ['src/**'];",
  "coverage.exclude = ['src/legacy/**'];",
];
for (const line of tokens) {
  for (const direction of ['added', 'removed']) {
    // protects: changing coverage through a test or configuration line bypassing the pre-merge CRAP check (integration)
    test(`[2342-ac291a] a coverage line ${direction} in a test triggers the train gate: ${line}`, async (t) => {
      const file = 'test/reach.test.mjs';
      const plain = 'const env = {};\n';
      const changed = `${plain}${line}\n`;
      checked(await queued(t, file, [direction === 'added' ? plain : changed, direction === 'added' ? changed : plain]), file);
    });
  }
}

const scope = fs.readFileSync(new URL('../run-scope.mjs', import.meta.url), 'utf8');
const guards = [
  "  if (coverage) return { scope: 'full', reason: 'a coverage build runs every test' };",
  "  const forced = coverage ? 'a coverage build runs every test' : null;",
  '  if (forced) return full(forced);',
];
for (const guard of guards) {
  // protects: a full-suite coverage guard removed without naming one of the coverage environment or command tokens (integration)
  test(`[2342-ac291a] removing the run-scope guard triggers crapper: ${guard.trim()}`, async (t) => {
    assert.ok(scope.includes(`${guard}\n`), 'the fixture removes an existing full-suite guard');
    const changed = scope.replace(`${guard}\n`, '');
    const file = `${systemPrefix()}ci/run-scope.mjs`;
    checked(await queued(t, file, [scope, changed]), file);
  });
}

for (const [file, before, after] of [
  ['lib/calc.mjs', 'export const value = 1;\n', 'export const value = 2;\n'],
  ['docs/coverage.md', 'coverage notes\n', 'NODE_V8_COVERAGE VITEST_COVERAGE --experimental-test-coverage coverage.include coverage.exclude\n'],
  [`${systemPrefix()}ci/merge-parts.mjs`, '// old merge\n', '// changed merge\n'],
  [`${systemPrefix()}ci/run-parts.mjs`, '// old partition\n', '// changed partition\n'],
  ['test/context.test.mjs', 'const keep = process.env.NODE_V8_COVERAGE;\nconst value = 1;\n', 'const keep = process.env.NODE_V8_COVERAGE;\nconst value = 2;\n'],
]) {
  // protects: ordinary cars, Markdown mentions, partition machinery and unchanged coverage context forcing expensive coverage builds (integration)
  test(`[2342-ac291a] ${file} without a coverage-changing diff remains checked at the release`, async (t) => {
    const out = await queued(t, file, [before, after]);
    assert.deepEqual([out.steps, out.gates, out.builds], [[], [], []]);
    assert.match(out.lines.join('\n'), /checked at the train's release into main/);
  });
}

// protects: the new pre-merge coverage check holding a product whose crapper is not enforced (integration)
test('[2342-ac291a] a coverage machinery change takes no build where crapper is not enforced', async (t) => {
  const out = await queued(t, `${systemPrefix()}ci/v8-lcov.mjs`, ['// old\n', '// new\n'], { held: false });
  assert.deepEqual([out.steps, out.gates, out.builds], [[], [], []]);
});

// protects: adding the train-branch coverage rule pushing the release queue above its 800 code-line limit (integration)
test('[2342-53ab55] release-queue remains within 800 code lines', async () => {
  const { Linter } = await import('eslint');
  const source = fs.readFileSync(new URL('../../train/release-queue.mjs', import.meta.url), 'utf8');
  const messages = new Linter().verify(source, { linterOptions: { noInlineConfig: true }, rules: { 'max-lines': ['error', { max: 800, skipBlankLines: true, skipComments: true }] } });
  assert.deepEqual(messages, []);
});
