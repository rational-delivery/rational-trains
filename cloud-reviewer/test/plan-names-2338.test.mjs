// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { treeFiles } from '../../lib/boundary.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';
import { planOf } from '../../train/dispatch.mjs';
import { checkPlan } from '../../train/plan-check.mjs';
import { lintMakeUp } from '../../train/plan-lint.mjs';
import { COMPANIONS, nodeTestCollects } from '../../train/plan-names.mjs';

const RT = systemPrefix();
const PAGE = 'docs/designs/rational-trains-settings.md';
const TYPES = `${RT}types/journal.generated.d.ts`;
const COPY = '.claude/skills/train-groom/SKILL.md';
const MAIN = [
  ...['VERSION', 'lib/boundary.mjs', 'lib/settings.mjs', 'lib/test-names.mjs', 'train/signal.mjs', 'train/settings.mjs', 'types/journal.generated.d.ts', 'quality/schema/cars.json', 'quality/schema/tests.json', 'quality/journal.mjs', 'skills/train-groom/SKILL.md', 'skills/factory/SKILL.md'].map((f) => `${RT}${f}`),
  PAGE,
  COPY,
  '.claude/skills/factory/SKILL.md',
  'ci/test/fixtures/lib/settings.mjs',
  'ci/test/fixtures/train/test-helper.mjs',
];

/** The lint's words on one car's touches, its plan checked against main's files as a train's is. @param {string[]} touches @param {{ files?: string[], recent?: () => any[] }} [main] */
function lintOf(touches, { files = MAIN, recent = () => [] } = {}) {
  const cell = touches.map((t) => '`' + t + '`').join(', ');
  const plan = planOf(['**Kind:** standard', '**Version:** 0.5.27.', '', '| # | car | depends on | touches | developer effort | status |', '|---|---|---|---|---|---|', `| 1 | #9001: one | — | ${cell} | high (issue) | ⏳ |`].join('\n'), 1900);
  const r = lintMakeUp({
    train: 1900,
    head: { state: 'draft', stateWord: 'draft', kind: 'standard', version: '0.5.27', shortName: 'Names', manual: 'none' },
    whatsNew: { found: true, text: 'x' },
    lanes: 1,
    milestone: 'M',
    plan,
    subIssues: [{ number: 9001, open: true }],
    cars: { 9001: { title: 'one', open: true, effort: 'high', size: { lines: 50 }, refused: [], labels: ['P2', 'rational-trains'], milestone: 'M', onBoard: true, status: 'Todo' } },
    vehicles: [],
    prs: [],
    check: checkPlan(plan, { head: () => 'c0ffee00', files: () => files, recent, version: () => '0.5.26' }),
    files,
  }, { board: true });
  const items = r.sections.find((/** @type {any} */ s) => s.name === 'The cars').items;
  return { ready: r.ready, said: (/** @type {string} */ level) => items.filter((/** @type {any} */ i) => i.level === level).map((/** @type {any} */ i) => i.text) };
}

// protects: [2338-893cf0] a planned name a product's bare `node --test` would run, found in the middle of the train, or a good name that stops a groom (unit)
test('a planned new file a bare node --test collects is an error that names it; a near miss, a test and a file on main are not', () => {
  for (const name of ['train/test-one.mjs', 'train/locked-test.mjs', 'lib/run_test.mjs', 'train/test.mjs', 'train/one.test.mts', 'train/test-helper.mjs']) {
    const { ready, said } = lintOf([`${RT}train/signal.mjs`, `${RT}${name}`]);
    assert.equal(ready, false, name);
    assert.deepEqual(said('error'), [`#9001 (one): \`${RT}${name}\` is a name a bare \`node --test\` collects as a test file, so a product's copy would run it at its root: name it otherwise (#1740)`]);
  }
  const fine = ['train/one-test-run.mjs', 'train/locked-tests.mjs', 'ci/test/x-1.test.mjs', 'lib/test-names.mjs', 'train/test-one.md', 'lib/latest.mjs'].map((f) => `${RT}${f}`);
  const { ready, said } = lintOf([...fine, 'test-names.mjs', `./${RT}lib/test-names.mjs`, `${RT}train/test-*.mjs`, 'packages/test-one.js']);
  assert.deepEqual([ready, said('error')], [true, []]);
});

// protects: a file main deleted called one the car creates, and a tail of the system's folder in a product called a new file (unit)
test('a stale path keeps its one error, and in a product a path written by its tail names the file on main', () => {
  const gone = lintOf([`${RT}train/test-gone.mjs`], { recent: () => [{ status: 'D', from: `${RT}train/test-gone.mjs`, to: null }] });
  assert.deepEqual(gone.said('error'), [`#9001 (one): \`${RT}train/test-gone.mjs\` was deleted from main`]);
  const product = ['rational-trains/lib/test-names.mjs', 'rational-trains/lib/boundary.mjs', 'packages/package.json'];
  assert.deepEqual(lintOf(['lib/test-names.mjs'], { files: product }).said('error'), []);
  assert.match(lintOf(['rational-trains/lib/test-one.mjs'], { files: product }).said('error').join('\n'), /^#9001 \(one\): `rational-trains\/lib\/test-one\.mjs` is a name/);
});

// protects: [2338-a93ec4] the lint's patterns drifting from the names Node itself takes (process)
test('nodeTestCollects takes exactly the files a bare node --test runs, one per pattern and per near miss', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-names-2338-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stems = ['one.test', 'one-test', 'one_test', 'test-one', 'test', '-test', 'test-', 'test-one.d', 'tests', 'test_one', 'test.one', 'onetest', 'one-tests', 'one-test-run', 'one.test.d', '.one-test', '.test'];
  const exts = ['js', 'mjs', 'cjs', 'ts', 'mts', 'cts', 'jsx', 'tsx', 'json'];
  const files = [
    ...stems.flatMap((stem) => exts.map((ext) => `src/${stem}.${ext}`)),
    ...exts.map((ext) => `test/plain.${ext}`),
    ...['test.mjs', 'src/test/deep/er/plain.mjs', 'src/test/.plain.mjs', 'src/test/.dot/plain.mjs', '.dot/one.test.mjs', 'node_modules/p/one.test.mjs', 'src/node_modules/p/test/plain.mjs', 'tests/plain.mjs', 'my-test/plain.mjs', 'one.test/plain.mjs'],
  ];
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), '');
  }
  const { NODE_TEST_CONTEXT: _, NODE_OPTIONS: __, ...env } = process.env;
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap'], { cwd: dir, env, encoding: 'utf8', timeout: 110_000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const ran = [...r.stdout.matchAll(/^# Subtest: (.*)$/gm)].map((m) => m[1].split(path.sep).join('/')).sort();
  assert.ok(ran.length > 0, r.stdout);
  assert.deepEqual(files.filter(nodeTestCollects).sort(), ran);
  assert.equal(nodeTestCollects('./src/test-one.mjs'), true);
});

// protects: [2338-831b06] two cars that write one generated file and look apart in the plan, or a warning that holds the go (unit)
test('a touch with no companion beside it is one warning that names both and the check, and the car stays ready', () => {
  const cases = [
    [`${RT}lib/settings.mjs`, PAGE, `${RT}lib/settings-page.mjs`],
    [`${RT}quality/schema/x.json`, TYPES, `${RT}quality/schema-types.mjs`],
    [`${RT}skills/train-groom/SKILL.md`, COPY, `${RT}lib/skills.mjs`],
  ];
  for (const [touch, also, why] of cases) {
    const alone = lintOf([touch]);
    assert.deepEqual(alone.said('warn'), [`#9001: names \`${touch}\` and not \`${also}\`, which its check changes with it (\`${why}\`): name it, so the plan sees the overlap`]);
    assert.equal(alone.ready, true);
    assert.deepEqual(lintOf([touch, also]).said('warn'), []);
    assert.deepEqual(lintOf([touch, `${path.posix.dirname(also)}/`]).said('warn'), [], 'its folder names it');
  }
  assert.equal(lintOf(cases.map(([touch]) => touch)).said('warn').length, 3);
});

// protects: a warning per schema of one car, a folder of schemas passed in silence, or a wide folder taken for an edit of the registry (unit)
test('a companion several touches miss is one warning, and a folder counts only where every file in it is such a touch', () => {
  assert.deepEqual(lintOf([`${RT}quality/schema/cars.json`, `${RT}quality/schema/tests.json`]).said('warn').map((w) => w.split(', which')[0]), [`#9001: names \`${RT}quality/schema/cars.json\`, \`${RT}quality/schema/tests.json\` and not \`${TYPES}\``]);
  assert.match(lintOf([`${RT}quality/schema/`]).said('warn').join('\n'), /^#9001: names `[^`]*quality\/schema\/` and not `[^`]*journal\.generated\.d\.ts`/);
  assert.deepEqual(lintOf([`${RT}lib/`, `${RT}quality/`]).said('warn'), []);
});

// protects: a companion whose file or check was renamed, so its rule warns of nothing (integration)
test('every companion names files the repository holds', () => {
  const files = treeFiles(productRoot());
  for (const { when, also, why } of COMPANIONS) {
    const hits = files.filter((f) => when.test(f));
    assert.ok(hits.length, String(when));
    assert.deepEqual([...hits.map(also), why].filter((f) => !files.includes(f)), []);
  }
});
