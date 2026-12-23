// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ConfigError, ENV_FILE, loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { loadFacts, OLD_PLACES } from '../../lib/product.mjs';
import { brief, buildContext, EMPTY_OLD_PLACE, formatBaseline, logLines, NO_BASELINES, productBaselines, ROOT, SYSTEM_BASELINE_DIR, verdict } from '../static/ratchet.mjs';
import { localLines } from '../static/local.mjs';
import { renderReport, summarise, summaryLines } from '../report.mjs';
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { copySystem } from './fixtures/product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = productRoot();
const NO_PROBES = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
const made = [];
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

function factsOf(product, env = {}) {
  const dir = tmp('rt-1811-facts-');
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, PRODUCT_FILE), product);
  fs.writeFileSync(path.join(dir, ENV_FILE), '');
  const settings = loadSettings({ env, root: dir, repoRoot: dir, localDir: null, probes: NO_PROBES });
  return loadFacts({ env, settings });
}

function product(conf) {
  const dir = tmp('rt-1811-product-');
  copySystem(path.join(dir, 'rational-trains'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'site', scripts: {} }));
  fs.writeFileSync(path.join(dir, 'app/package.json'), JSON.stringify({ name: 'site', scripts: {} }));
  fs.writeFileSync(path.join(dir, PRODUCT_FILE), `RT_APP_DIR=app\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_TEST_COMMAND=none\n${conf}`);
  return dir;
}
const run = (dir, args, input) => spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', input, env: { PATH: process.env.PATH, HOME: dir, ...NAMES_ENV } });

const found = (reportDir, tool, rules) => {
  fs.mkdirSync(path.join(reportDir, 'static'), { recursive: true });
  fs.writeFileSync(path.join(reportDir, 'static', `${tool}.json`), JSON.stringify({ tool, status: 'ok', seconds: 1, rules: Object.fromEntries(Object.entries(rules).map(([rule, n]) => [rule, { count: n, places: [] }])) }));
};
const systemAtBaseline = (reportDir, systemDir = SYSTEM_BASELINE_DIR) => {
  for (const file of fs.readdirSync(systemDir).filter((f) => f.endsWith('.json'))) {
    const b = JSON.parse(fs.readFileSync(path.join(systemDir, file), 'utf8'));
    found(reportDir, b.tool, b.rules ?? {});
  }
};

test('none loads for RT_STATIC_BASELINES and RT_HOT_FILES; unset and a path as today', () => {
  const none = factsOf('RT_STATIC_BASELINES=none\nRT_HOT_FILES=none\n');
  for (const key of /** @type {const} */ (['staticBaselines', 'hotFiles'])) {
    assert.equal(none.calibrationPlace(key), null, key);
    assert.equal(none.calibrationNone(key), true, key);
  }
  assert.equal(productBaselines(none).dir, null);

  const set = factsOf('RT_STATIC_BASELINES=.rational/baseline\nRT_HOT_FILES=.rational/hot-files.json\n');
  assert.deepEqual([set.calibrationPlace('staticBaselines'), set.calibrationPlace('hotFiles')], ['.rational/baseline', '.rational/hot-files.json']);
  assert.deepEqual([set.calibrationNone('staticBaselines'), set.calibrationNone('hotFiles')], [false, false]);
  assert.equal(productBaselines(set).dir, path.join(ROOT, '.rational/baseline'));

  const unset = factsOf('');
  assert.deepEqual([unset.calibrationPlace('staticBaselines'), unset.calibrationNone('staticBaselines')], [null, false]);
  const old = tmp('rt-1811-old-');
  assert.deepEqual(productBaselines(unset, null, old), { dir: null, note: EMPTY_OLD_PLACE }, 'unset, the old folder holding none (#878): said, never unreadable');
  fs.writeFileSync(path.join(old, 'eslint.json'), formatBaseline({ tool: 'eslint', mode: 'enforce', note: null, rules: { complexity: 2 }, reportOnly: {} }));
  assert.equal(productBaselines(unset, null, old).dir, old, 'unset is the old folder, never none');

  const off = factsOf('RT_STATIC_BASELINES=none\nRT_HOT_FILES=none\n', { RT_PRODUCT_FACTS: 'off' });
  assert.deepEqual([off.calibrationPlace('staticBaselines'), off.calibrationPlace('hotFiles')], [OLD_PLACES.staticBaselines, OLD_PLACES.hotFiles]);
  assert.equal(off.calibrationNone('staticBaselines'), false, 'off is the old place, whatever the file says');

  assert.throws(() => factsOf('RT_STATIC_BASELINES=../elsewhere\n').calibrationPlace('staticBaselines'), ConfigError);
  assert.throws(() => none.calibrationNone(/** @type {any} */ ('qaDir')), ConfigError);
});

test('a static stage under none passes on the system tools and says no baselines', () => {
  const dir = product('RT_STATIC_BASELINES=none\nRT_HOT_FILES=none\n');
  const probe = run(dir, ['--input-type=module', '-e', "const r = await import('./rational-trains/ci/static/ratchet.mjs'); const q = await import('./rational-trains/train/release-queue.mjs'); console.log(JSON.stringify({ dir: r.BASELINE_DIR, dirs: r.BASELINE_DIRS.map((d) => d.slice(process.cwd().length + 1)), tools: r.listTools(), hot: q.HOT_FILES, hotList: q.hotFiles() }));"]);
  assert.equal(probe.status, 0, probe.stderr);
  assert.deepEqual(JSON.parse(probe.stdout), { dir: null, dirs: [], tools: [], hot: null, hotList: [] }, "the system's folder is the system's own repository's alone (#878)");

  const reportDir = path.join(dir, 'report');
  systemAtBaseline(reportDir, path.join(dir, 'rational-trains/ci/static/system-baseline'));
  const said = run(dir, ['rational-trains/ci/static/ratchet.mjs', '--report', reportDir]);
  assert.equal(said.status, 0, said.stderr);
  assert.match(said.stdout, /^== static analysis: NOT MEASURED: no tool: no baselines \(RT_STATIC_BASELINES=none\)$/m);
  assert.doesNotMatch(said.stdout, /cannot be read/);

  const shown = run(dir, ['rational-trains/lib/product.mjs', '--show']);
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /^RT_STATIC_BASELINES +none +from /m);
  assert.match(shown.stdout, /^RT_HOT_FILES +none +from /m);

  const v = verdict({ reportDir, baselineDir: SYSTEM_BASELINE_DIR, noBaselines: true });
  assert.equal(v.verdict, 'PASSED');
  assert.equal(brief(v).noBaselines, NO_BASELINES);
  assert.match(logLines(v)[0], /no baselines \(RT_STATIC_BASELINES=none\)/);
  assert.match(localLines({ verdict: 'PASSED', seconds: 1, ran: 2, skipped: [], judged: v })[0], /^== static here: PASSED in 1\.0 s: 2 ran; no baselines \(RT_STATIC_BASELINES=none\)$/);
  assert.equal(verdict({ reportDir, baselineDir: SYSTEM_BASELINE_DIR, noBaselines: true, release: true }).verdict, 'PASSED', 'a release lowers nothing and refuses nothing of the product');
  const empty = verdict({ reportDir, baselineDir: [], noBaselines: true });
  assert.deepEqual([empty.verdict, logLines(empty)[0]], ['NOT MEASURED', `== static analysis: NOT MEASURED: no tool: ${NO_BASELINES}`]);

  const green = tmp('rt-1811-report-');
  const vitest = { numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, startTime: 1000, testResults: [{ name: '/app/a.test.js', status: 'passed', startTime: 1000, endTime: 2000, assertionResults: [{ fullName: 'a', status: 'passed' }] }] };
  fs.writeFileSync(path.join(green, 'vitest.json'), JSON.stringify(vitest));
  for (const name of ['lint', 'typecheck', 'reviewer', 'ci', 'services']) fs.writeFileSync(path.join(green, `${name}.txt`), '');
  systemAtBaseline(green);
  const s = summarise(green, { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', RUN_SECONDS: '100' }, { baselineDir: SYSTEM_BASELINE_DIR, changed: null, release: false });
  const withNone = { ...s, staticAnalysis: verdict({ reportDir: green, baselineDir: SYSTEM_BASELINE_DIR, noBaselines: true }) };
  assert.match(renderReport(withNone), /<p>no baselines \(RT_STATIC_BASELINES=none\): the product&#39;s tools are not run|<p>no baselines \(RT_STATIC_BASELINES=none\): the product's tools are not run/);
  assert.equal(s.staticAnalysis.noBaselines, undefined, "ACME's run (a path) says nothing of none");
  assert.doesNotMatch(summaryLines(s).join('\n'), /no baselines/);
});

test('none on a branch is held like a deletion; none at the merge base reads no folder', () => {
  const repo = tmp('rt-1811-raise-');
  const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const commit = (message) => {
    git(['add', '-A']);
    git(['commit', '-q', '-m', message]);
  };
  const write = (dir, tool, rules) => {
    fs.mkdirSync(path.join(repo, dir), { recursive: true });
    fs.writeFileSync(path.join(repo, dir, `${tool}.json`), formatBaseline({ tool, mode: 'enforce', note: null, rules, reportOnly: {} }));
  };
  const system = path.join(repo, 'rational-trains/ci/static/system-baseline');
  write('.rational/baseline', 'standin', { lines: 10 });
  write(OLD_PLACES.staticBaselines, 'oldcopy', { lines: 3 });
  write('rational-trains/ci/static/system-baseline', 'rt-standin', { 'max-lines': 1 });
  fs.writeFileSync(path.join(repo, PRODUCT_FILE), 'RT_STATIC_BASELINES=.rational/baseline\n');
  git(['init', '-q', '-b', 'main']);
  commit('base');
  const raisesFrom = (mergeBase) => buildContext({ flagContext: { base: { ref: 'origin/main', mergeBase } }, git, root: repo, baselineDirs: [system] }).raises;

  const first = git(['rev-parse', 'HEAD']).trim();
  fs.writeFileSync(path.join(repo, PRODUCT_FILE), 'RT_STATIC_BASELINES=none\n');
  commit('no baselines');
  assert.deepEqual(
    raisesFrom(first).map((r) => [r.file, r.unheld, r.approved]),
    [['.rational/baseline/standin.json', 'deleted', false]],
    "a product's enforced baselines dropped by none are held like a deletion",
  );

  const second = git(['rev-parse', 'HEAD']).trim();
  assert.deepEqual(raisesFrom(second), [], 'none at the merge base reads neither a folder named none nor the old place');
});
