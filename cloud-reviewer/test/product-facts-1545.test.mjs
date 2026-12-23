import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ConfigError, ENV_FILE, isTestLanes, loadSettings, PRODUCT_FILE, REGISTRY, OLD_MACHINE_NAMES } from '../../lib/settings.mjs';
import { FACT_KEYS, IDENTITY_KEYS, loadFacts, NONE, OLD_PLACES, OLD_PRODUCT_LABEL, productLabel, testLanesOf } from '../../lib/product.mjs';
import { renderReport, summarise, summaryLines } from '../../ci/report.mjs';
import { TOP } from '../../lib/boundary.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { notHeld, PRODUCT } from '../../ci/test/fixtures/product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const RT = systemRoot();
const NO_PROBES = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const FACTS = {
  RT_PRODUCT_ADAPTER: ['project', 'js'],
  RT_INSTALL_FILTERS: ['project', '@acme/app... @acme/mcp...'],
  RT_INSTALL_COMMAND: ['project', 'none'],
  RT_RUNNER_DOCKERFILE: ['project', 'ci/runner.Dockerfile'],
  RT_INSTALL_INPUTS: ['project', 'pyproject.toml uv.lock'],
  RT_PREPARE_COMMAND: ['project', 'uv sync'],
  RT_PREPARE_OUTPUTS: ['project', '.venv'],
  RT_SWEEP_BUILD: ['project', 'dist npm run build:site'],
  RT_TEST_COMMAND: ['project', 'test'],
  RT_TEST_REPORT: ['project', 'vitest-json'],
  RT_TEST_LANES: ['project', 'qa=test:qa'],
  RT_LINT: ['project', 'cmd:ruff check .'],
  RT_FORMAT_CHECK: ['project', 'cmd:ruff format --check .'],
  RT_FORMAT_FIX: ['project', 'cmd:ruff format .'],
  RT_TYPECHECK: ['project', 'none'],
  RT_VERSION_FILE: ['project', 'VERSION'],
  RT_VERSION_MANIFEST: ['project', 'apps/web/package.json'],
  RT_NOTES_CHANGELOG: ['project', 'CHANGELOG.md'],
  RT_NOTES_CLIENT: ['project', 'apps/web/src/content/release-notes.md'],
  RT_NOTES_GENERATE: ['project', 'node apps/web/scripts/generate-changelog.mjs'],
  RT_RELEASE_RECORD: ['project', 'npm run release-gate'],
  RT_NOTES_GENERATED: ['project', 'apps/web/src/utils/changelog.generated.json'],
  RT_RELEASE_TEXT_CHECK: ['project', 'apps/web/src/test/doctrine/releaseText.mjs'],
  RT_ANALYTICS_SOURCE: ['project', 'apps/web/src'],
  RT_MIGRATIONS_DIR: ['project', 'supabase/migrations'],
  RT_FUNCTIONS_DIR: ['project', 'supabase/functions'],
  RT_IMPORT_ROOTS: ['project', 'supabase/functions functions'],
  RT_ANALYTICS_LANDING: ['project', 'apps/site/src'],
  RT_ANALYTICS_ELSEWHERE: ['project', '.rational/analytics-elsewhere.json'],
  RT_REPORT_PRODUCT_FOLDERS: ['project', 'tools/qa'],
  RT_PRODUCTION_URL: ['project', 'https://app.acme.example/ bundle'],
  RT_PREVIEW_PROJECT: ['project', 'acme-app'],
  RT_PRODUCT_LABEL: ['project', 'example-product'],
  RT_APP_ENV_SECRET: ['project', 'ci-app-env'],
  RT_GATES: ['project', 'tests lint eslint'],
  RT_ANALYSIS_CLASSES: ['project', 'ci/classes.json'],
  RT_STATIC_SOURCE: ['project', 'src lib'],
  RT_STATIC_EXTENSIONS: ['project', '.mjs,.ts'],
  RT_ESLINT_CONFIG: ['project', 'lint/eslint.config.mjs'],
  RT_CAR_TOKEN_FILE: ['local', `~/.config/${OLD_MACHINE_NAMES.dir}/car-token`],
};
const byVariable = new Map(REGISTRY.map((e) => [e.variable, e]));
const keyOf = (variable) => /** @type {import('../../lib/settings.mjs').Entry} */ (byVariable.get(variable)).key;

/**
 * A throwaway checkout with a product file and a rational-trains.env, read by the loader as a run would.
 * @param {{ product?: string, local?: string, env?: Record<string, string> }} files
 */
function checkout({ product = '', local = '', env = {} } = {}) {
  const dir = tmp('rt-facts-');
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, PRODUCT_FILE), product);
  fs.writeFileSync(path.join(dir, ENV_FILE), local);
  const settings = loadSettings({ env, root: dir, repoRoot: dir, localDir: null, probes: NO_PROBES });
  /** @type {ReturnType<typeof loadFacts> | null} */
  let facts = null;
  return {
    dir,
    settings,
    get facts() {
      return (facts ??= loadFacts({ env, settings }));
    },
  };
}
const projectLines = Object.entries(FACTS)
  .filter(([, [level]]) => level === 'project')
  .map(([v, [, value]]) => `${v}=${value}`)
  .join('\n');
const calibration = 'RT_HOT_FILES=.rational/hot-files.json\nRT_STATIC_BASELINES=.rational/baseline\n';

test('#1545 every fact is registered at its level, with its words, and the switch is local', () => {
  assert.deepEqual(
    FACT_KEYS.map((k) => REGISTRY.find((e) => e.key === k)?.variable),
    Object.keys(FACTS),
    'the facts, in order, are exactly these',
  );
  for (const [variable, [level]] of Object.entries(FACTS)) {
    const e = byVariable.get(variable);
    assert.ok(e, variable);
    assert.deepEqual(e.levels, [level], `${variable}'s level`);
    assert.ok(e.what.length > 15, `${variable} says what it is`);
    assert.equal(e.productFact, true, variable);
  }
  const sw = byVariable.get('RT_PRODUCT_FACTS');
  assert.deepEqual(sw?.levels, ['local']);
  assert.ok(!sw?.productFact, 'the switch is not itself a fact');
  const defaults = fs.readFileSync(path.join(RT, 'settings.defaults.conf'), 'utf8');
  for (const v of [...Object.keys(FACTS), 'RT_PRODUCT_FACTS']) assert.doesNotMatch(defaults, new RegExp(`^${v}=`, 'm'), v);
});

test('#1545 none set: every fact null, the switch on, the calibration where the file says', () => {
  const { dir, facts } = checkout({ product: 'RT_HOT_FILES=rational-trains/train/hot-files.json\n' });
  try {
    assert.equal(facts.on, true);
    for (const variable of Object.keys(FACTS)) assert.equal(facts.get(keyOf(variable)), null, variable);
    assert.equal(facts.calibrationPlace('hotFiles'), 'rational-trains/train/hot-files.json');
    assert.equal(facts.calibrationPlace('staticBaselines'), null, 'the file names none: null, as the loader says');
    assert.match(facts.switchSource(), /unset \(on\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const committed = loadFacts({ env: {}, settings: loadSettings({ env: {}, root: null, localDir: null, repoRoot: PRODUCT, probes: NO_PROBES }) });
  const acme = { ...Object.fromEntries(Object.entries(FACTS).map(([v, [level, value]]) => [v, level === 'project' ? value : null])), RT_RELEASE_TEXT_CHECK: 'apps/web/src/test/doctrine/releaseTextCheck.js', RT_PRODUCT_LABEL: null, RT_PRODUCT_ADAPTER: null, RT_ANALYSIS_CLASSES: null, RT_LINT: null, RT_FORMAT_CHECK: null, RT_FORMAT_FIX: null, RT_TYPECHECK: null, RT_INSTALL_COMMAND: null, RT_RUNNER_DOCKERFILE: null, RT_INSTALL_INPUTS: null, RT_PREPARE_COMMAND: null, RT_PREPARE_OUTPUTS: null, RT_SWEEP_BUILD: null, RT_RELEASE_RECORD: null, RT_GATES: null, RT_STATIC_SOURCE: null, RT_STATIC_EXTENSIONS: null, RT_ESLINT_CONFIG: null };
  const later = new Set(['RT_PRODUCTION_URL', 'RT_PREVIEW_PROJECT']);
  for (const variable of Object.keys(FACTS)) {
    const value = committed.get(keyOf(variable));
    if (later.has(variable) && value == null) continue;
    assert.equal(value, acme[variable], `${variable} as the fixture commits it`);
  }
  assert.equal(productLabel(committed.get), OLD_PRODUCT_LABEL, 'the fixture commits no label: its issues keep the old label');
  assert.equal(committed.calibrationPlace('hotFiles'), '.rational/hot-files.json');
  assert.equal(committed.calibrationPlace('staticBaselines'), '.rational/baseline');
  const off = loadFacts({ env: { RT_PRODUCT_FACTS: 'off' }, settings: loadSettings({ env: { RT_PRODUCT_FACTS: 'off' }, root: null, localDir: null, repoRoot: PRODUCT, probes: NO_PROBES }) });
  assert.deepEqual([off.calibrationPlace('hotFiles'), off.calibrationPlace('staticBaselines')], [OLD_PLACES.hotFiles, OLD_PLACES.staticBaselines]);
});

test('#1545 every fact set: read back as written, none kept as a value', () => {
  const { dir, facts } = checkout({ product: projectLines, local: `RT_CAR_TOKEN_FILE=${FACTS.RT_CAR_TOKEN_FILE[1]}\n` });
  try {
    for (const [variable, [, value]] of Object.entries(FACTS)) assert.equal(facts.get(keyOf(variable)), value, variable);
    assert.deepEqual(testLanesOf(facts.get('testLanes')), [{ name: 'qa', script: 'test:qa' }]);
    assert.deepEqual(testLanesOf(null), []);
    assert.equal(productLabel(facts.get), 'example-product');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const none = checkout({ product: 'RT_NOTES_CLIENT=none\nRT_TEST_REPORT=none\nRT_NOTES_GENERATE=none\nRT_VERSION_FILE=none\n' });
  try {
    for (const k of ['notesClient', 'testReport', 'notesGenerate', 'versionFile']) assert.equal(none.facts.get(k), NONE, k);
  } finally {
    fs.rmSync(none.dir, { recursive: true, force: true });
  }
  assert.throws(() => none.facts.get('appDir'), ConfigError, 'appDir is not a fact: its reader is loadProduct');
});

test('#1545 every fact set and RT_PRODUCT_FACTS=off: every accessor null but the label (#796), the calibration in its old place', () => {
  const token = `RT_CAR_TOKEN_FILE=${FACTS.RT_CAR_TOKEN_FILE[1]}\n`;
  for (const [how, opts] of [
    ['the environment', { product: projectLines + '\n' + calibration, local: token, env: { RT_PRODUCT_FACTS: 'off' } }],
    ['rational-trains.env', { product: projectLines + '\n' + calibration, local: `${token}RT_PRODUCT_FACTS=off\n` }],
  ]) {
    const { dir, facts, settings } = checkout(opts);
    try {
      assert.equal(facts.on, false, how);
      for (const variable of Object.keys(FACTS)) assert.equal(facts.get(keyOf(variable)), IDENTITY_KEYS.includes(keyOf(variable)) ? FACTS[variable][1] : null, `${variable}, off from ${how}`);
      assert.equal(productLabel(facts.get), 'example-product', how);
      assert.equal(facts.calibrationPlace('hotFiles'), OLD_PLACES.hotFiles, how);
      assert.equal(facts.calibrationPlace('staticBaselines'), OLD_PLACES.staticBaselines, how);
      assert.equal(settings.get('testLanes'), 'qa=test:qa');
      assert.equal(settings.get('hotFiles'), '.rational/hot-files.json');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  const on = checkout({ product: calibration, env: { RT_PRODUCT_FACTS: 'on' } });
  try {
    assert.equal(on.facts.calibrationPlace('hotFiles'), '.rational/hot-files.json');
  } finally {
    fs.rmSync(on.dir, { recursive: true, force: true });
  }
});

test('#1545 a bad fact, an unknown name, a fact at the wrong level: one error naming the line', () => {
  /** @param {{ product?: string, local?: string, env?: Record<string, string> }} files @param {RegExp} message */
  const refused = (files, message) => {
    const { dir, settings } = checkout(files);
    try {
      assert.throws(() => settings.check(), (e) => e instanceof ConfigError && message.test(e.message), message.source);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  refused({ product: '# a note\nRT_TEST_LANE=qa=test:qa\n' }, /line 2: RT_TEST_LANE, which no tool reads.*RT_TEST_LANES/);
  refused({ product: 'RT_TEST_LANES=qa=test:qa qa=test:other\n' }, /line 1: .*RT_TEST_LANES.*each name once/);
  refused({ product: 'RT_TEST_REPORT=junit\n' }, /line 1: .*RT_TEST_REPORT.*vitest-json, none/);
  refused({ product: 'RT_NOTES_GENERATE=node x.mjs; rm -rf ~\n' }, /line 1: .*RT_NOTES_GENERATE.*plain words/);
  refused({ product: 'RT_VERSION_FILE=../VERSION\n' }, /line 1: .*RT_VERSION_FILE.*plain path/);
  refused({ product: 'RT_CAR_TOKEN_FILE=~/token\n' }, /line 1: RT_CAR_TOKEN_FILE .*local level/);
  refused({ product: 'RT_PRODUCT_FACTS=off\n' }, /line 1: RT_PRODUCT_FACTS .*local level/);
  refused({ local: 'RT_PRODUCT_FACTS=no\n' }, /line 1: .*RT_PRODUCT_FACTS.*on or off/);
  refused({ local: 'RT_TEST_COMMAND=test\n' }, /line 1: RT_TEST_COMMAND .*project level/);
  refused({ product: 'RT_PRODUCT_LABEL=rational-trains\n' }, /line 1: .*RT_PRODUCT_LABEL.*the system's own rational-trains/);
  refused({ product: 'RT_PRODUCT_LABEL=-ours\n' }, /line 1: .*RT_PRODUCT_LABEL.*label's name/);
  assert.ok(isTestLanes('qa=test:qa e2e=test:e2e') && !isTestLanes('qa=') && !isTestLanes('qa=test:qa  e2e=x') && !isTestLanes('QA=test'));
});

test('#1545 product.mjs --facts and --fact, as a shell reads them', { skip: notHeld('pnpm-lock.yaml') }, () => {
  // The switch pinned on unless a case turns it off: the lane itself may run under RT_PRODUCT_FACTS=off.
  const run = (args, env = {}) => spawnSync(process.execPath, [path.join(RT, 'lib/product.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, RT_PRODUCT_FACTS: 'on', ...env } });
  assert.equal(run(['--facts'], { RT_PRODUCT_FACTS: 'off' }).stdout, 'off\n');
  assert.equal(run(['--facts'], { RT_PRODUCT_FACTS: 'on' }).stdout, 'on\n');
  const unset = run(['--fact', 'testLanes'], { RT_TEST_LANES: '' });
  assert.equal(unset.status, 0);
  assert.equal(unset.stdout, 'qa=test:qa\n');
  assert.equal(run(['--fact', 'testLanes'], { RT_TEST_LANES: 'qa=test:qa' }).stdout, 'qa=test:qa\n');
  assert.equal(run(['--fact', 'testLanes'], { RT_TEST_LANES: 'qa=test:qa', RT_PRODUCT_FACTS: 'off' }).stdout, '', 'off: nothing');
  assert.equal(run(['--fact', 'appDir']).status, 64, 'only a fact');
});

test("#1545 the run's report says which way it read the product's facts", () => {
  const dir = tmp('rt-facts-report-');
  try {
    const base = { LINT_STATUS: '0', VITEST_STATUS: '0', REVIEWER_STATUS: 'absent', CI_STATUS: 'absent', RUN_DIR: 'run-1' };
    const off = summarise(dir, { ...base, RT_PRODUCT_FACTS: 'off' });
    const on = summarise(dir, { ...base, RT_PRODUCT_FACTS: 'on' });
    const older = summarise(dir, base);
    assert.deepEqual([off.productFacts, on.productFacts, older.productFacts], ['off', 'on', null]);
    assert.ok(summaryLines({ ...off, failures: [], brokenFiles: [] }).some((l) => /^ {3}PRODUCT FACTS off \(RT_PRODUCT_FACTS=off\)/.test(l)));
    assert.ok(!summaryLines({ ...on, failures: [], brokenFiles: [] }).some((l) => /PRODUCT FACTS/.test(l)), 'on: the lines as before');
    assert.match(renderReport(off), /Product facts <code>off<\/code>/);
    assert.match(renderReport(on), /Product facts <code>on<\/code>/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const wrapper = fs.readFileSync(path.join(RT, 'ci/cloud-test.sh'), 'utf8');
  assert.match(wrapper, /facts=\$\(node \$rt\/lib\/product\.mjs --facts\)/);
  assert.match(wrapper, /~_PRODUCT_FACTS=\$facts[~"]/);
  const build = fs.readFileSync(path.join(RT, 'ci/cloudbuild-tests.yaml'), 'utf8');
  assert.match(build, /- 'RT_PRODUCT_FACTS=\$\{_PRODUCT_FACTS\}'/);
  assert.match(build, /_PRODUCT_FACTS: 'on'/);
});

test('#1545 .rational/ is on the product side, placed, and since #1550 in the tree', { skip: notHeld('.rational/hot-files.json') }, () => {
  assert.equal(TOP['.rational/']?.side, 'product');
  assert.match(TOP['.rational/'].why, /calibration/);
  assert.equal(TOP['.rational/'].planned, undefined);
  assert.ok(fs.existsSync(path.join(RT, '../.rational/hot-files.json')) && fs.statSync(path.join(RT, '../.rational/baseline')).isDirectory(), '.rational/ is in the tree');
});
