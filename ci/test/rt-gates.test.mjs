// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { enforced, failedGatesOf, gatesInEffect, summarise, summaryLines, SYSTEM_CHECKS } from '../report.mjs';
import { verdict } from '../static/ratchet.mjs';
import { runStage } from '../static/run.mjs';
import { localCheck } from '../static/local.mjs';
import { blankSmoke, READ_CHECKS } from '../system-smoke.mjs';
import { loadFacts } from '../../lib/product.mjs';
import { ENV_FILE, GATE_NAMES, gateOn, isGates, loadSettings, NOT_GATED, PRODUCT_FILE, REGISTRY } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { proposedGates } from '../../train/setup/steps/40-product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const STANDIN = path.join(here, 'fixtures/static-standin.mjs');
const NO_PROBES = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
const read = (rel) => fs.readFileSync(path.join(systemRoot(), rel), 'utf8');

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const scratch = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};

function factsOf(lines, env = {}) {
  const dir = scratch('rt-gates-conf-');
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, PRODUCT_FILE), lines);
  fs.writeFileSync(path.join(dir, ENV_FILE), '');
  return loadFacts({ env, settings: loadSettings({ env, root: dir, repoRoot: dir, localDir: null, probes: NO_PROBES }) });
}

// protects: RT_GATES is one validated product fact, unset and RT_PRODUCT_FACTS=off both the whole set
test('#73 RT_GATES: a product fact at the project level, its names validated, unset and off the whole set', () => {
  const e = REGISTRY.find((r) => r.variable === 'RT_GATES');
  assert.deepEqual([e?.key, e?.levels, e?.productFact], ['gates', ['project'], true]);
  for (const ok of ['none', 'tests', 'tests lint eslint osv', 'lanes rt-max-lines', 'tests ruff']) assert.equal(isGates(ok), true, ok);
  for (const bad of ['', 'tests  lint', 'tests tests', 'none lint', 'rt-eslnt', 'Tests', 'reviewer', 'system-smoke', 'copy-integrity', 'taboo']) assert.equal(isGates(bad), false, bad);
  assert.equal(factsOf('RT_GATES=tests eslint\n').get('gates'), 'tests eslint');
  assert.equal(factsOf('').get('gates'), null, 'unset: every gate');
  assert.equal(factsOf('RT_GATES=lint\n', { RT_GATES: 'none' }).get('gates'), 'none', 'the environment wins over the file');
  assert.equal(factsOf('RT_GATES=lint\n', { RT_PRODUCT_FACTS: 'off' }).get('gates'), null, 'off: the old path, the whole set');
  assert.throws(() => factsOf('RT_GATES=tests rt-eslnt\n').get('gates'), /RT_GATES\) is not names separated by single spaces/);
  assert.deepEqual([gateOn(null, 'x'), gateOn('none', 'tests'), gateOn('tests lint', 'lint'), gateOn('tests lint', 'format')], [true, false, true, false]);
});

// protects: the tool names RT_GATES takes are the system's adapters, split as SYSTEM_ONLY splits them
test("#73 GATE_NAMES's tools are ci/static's adapters, the system's own apart", async () => {
  const dir = path.join(systemRoot(), 'ci/static');
  const found = { tools: [], system: [] };
  for (const file of fs.readdirSync(dir).filter((f) => /^[a-z][a-z0-9-]*\.mjs$/.test(f)).sort()) {
    const adapter = await import(pathToFileURL(path.join(dir, file)).href);
    if (typeof adapter.run === 'function') found[adapter.SYSTEM_ONLY === true ? 'system' : 'tools'].push(file.slice(0, -'.mjs'.length));
  }
  assert.deepEqual({ tools: [...GATE_NAMES.tools], system: [...GATE_NAMES.system] }, found);
  assert.equal(GATE_NAMES.gates.some((g) => found.tools.includes(g) || found.system.includes(g)), false, 'a gate and a tool never share a name');
});

const findings = (n) => ({ version: '1.0.0', findings: Array.from({ length: n }, (_, i) => ({ rule: 'unused', file: `src/f${i}.js`, line: i + 1 })) });

/** Two stand-in tools, both enforced: lintish above its baseline, knipish within it. */
function stage() {
  const dir = scratch('rt-gates-stage-');
  const staticDir = path.join(dir, 'static');
  const baselineDir = path.join(staticDir, 'baseline');
  fs.mkdirSync(baselineDir, { recursive: true });
  for (const [tool, n] of [['lintish', 3], ['knipish', 1]]) {
    fs.copyFileSync(STANDIN, path.join(staticDir, `${tool}.mjs`));
    fs.writeFileSync(path.join(staticDir, `${tool}.behaviour.json`), JSON.stringify(findings(n)));
    fs.writeFileSync(path.join(baselineDir, `${tool}.json`), `${JSON.stringify({ tool, mode: 'enforce', rules: { unused: 2 } })}\n`);
  }
  const reportDir = path.join(dir, 'report');
  const loaded = (tool) => fs.existsSync(path.join(staticDir, `${tool}.loaded`));
  const cloud = async (gates, release = false) => {
    for (const tool of ['lintish', 'knipish']) fs.rmSync(path.join(staticDir, `${tool}.loaded`), { force: true });
    const results = await runStage({ root: dir, staticDir, baselineDir, reportDir, log: () => {}, changed: null, gates });
    return { results, judged: verdict({ reportDir, baselineDir, release, gates, noBaselines: false }) };
  };
  return { dir, staticDir, baselineDir, loaded, cloud, local: (gates) => localCheck({ root: dir, staticDir, baselineDir, concurrency: 2, gates }) };
}
const states = (v) => Object.fromEntries(v.tools.map((t) => [t.tool, [t.state, t.failed, t.reason]]));

// protects: unset runs and holds every tool, a subset runs only what it names, none runs nothing, in a car's and a release's run
test('#73 the static stage and the ratchet: unset, a subset and none, ordinary and release', async () => {
  const s = stage();
  const unset = await s.cloud(null);
  assert.equal(unset.judged.verdict, 'FAILED');
  assert.deepEqual(states(unset.judged).lintish.slice(0, 2), ['ok', true]);
  assert.ok(s.loaded('lintish') && s.loaded('knipish'));

  for (const release of [false, true]) {
    const subset = await s.cloud('knipish', release);
    assert.deepEqual(subset.results.find((r) => r.tool === 'lintish'), { tool: 'lintish', mode: 'off', status: 'off', reason: NOT_GATED, version: null, seconds: null, total: null, rules: {}, metrics: {} });
    assert.equal(s.loaded('lintish'), false, 'a tool left out is never loaded');
    assert.deepEqual(states(subset.judged).lintish, ['off', false, NOT_GATED], `release ${release}: left out is no missing result`);
    assert.equal(subset.judged.verdict, release ? 'FAILED' : 'PASSED', 'a release still leaves the named tool no slack');
    const none = await s.cloud('none', release);
    assert.deepEqual([none.judged.verdict, Object.values(states(none.judged)).map((t) => t[0])], ['NOT MEASURED', ['off', 'off']]);
    assert.equal(s.loaded('knipish') || s.loaded('lintish'), false);
  }
  fs.writeFileSync(path.join(s.staticDir, 'knipish.behaviour.json'), JSON.stringify(findings(2)));
  assert.equal((await s.cloud('knipish', true)).judged.verdict, 'PASSED');
});

// protects: the check before the upload takes the same selection as the cloud stage
test('#73 the local preflight: unset fails as the cloud would, a subset and none pass with the tool left out named', async () => {
  const s = stage();
  assert.equal((await s.local(null)).verdict, 'FAILED');
  for (const [gates, word] of [['knipish', 'PASSED'], ['none', 'NOT MEASURED']]) {
    const r = await s.local(gates);
    assert.equal(r.verdict, word, gates);
    assert.equal(r.judged.tools.find((t) => t.tool === 'lintish')?.reason, NOT_GATED, gates);
    assert.deepEqual(r.skipped, [], 'left out is not "skipped here": the cloud skips it too');
  }
});

// protects: the product's RT_GATES never reaches a library call that names no gates, only the CLI mains read it (#910)
test('#910 RT_GATES=tests as the product fact: the library still runs, judges and checks a stand-in tool', async () => {
  const s = stage();
  const url = (rel) => pathToFileURL(path.join(here, '..', rel)).href;
  const code = `
    const [{ productFact }, { runStage }, { verdict }, { localCheck }] = await Promise.all([${JSON.stringify(url('../lib/product.mjs'))}, ${JSON.stringify(url('static/run.mjs'))}, ${JSON.stringify(url('static/ratchet.mjs'))}, ${JSON.stringify(url('static/local.mjs'))}].map((u) => import(u)));
    const [root, staticDir, baselineDir, reportDir] = process.argv.slice(1);
    const results = await runStage({ root, staticDir, baselineDir, reportDir, log: () => {}, changed: null });
    const judged = verdict({ reportDir, baselineDir, noBaselines: false });
    const local = await localCheck({ root, staticDir, baselineDir, concurrency: 2 });
    console.log(JSON.stringify({ fact: productFact('gates'), stage: results.find((r) => r.tool === 'knipish')?.status, judged: judged.tools.find((t) => t.tool === 'knipish')?.state, local: local.judged.tools.find((t) => t.tool === 'knipish')?.state }));`;
  // The product's root must hold the system, so the fact comes in by the environment, which wins over the file.
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', code, s.dir, s.staticDir, s.baselineDir, path.join(s.dir, 'report')], { encoding: 'utf8', env: { ...process.env, RT_GATES: 'tests' } });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout.trim().split('\n').pop()), { fact: 'tests', stage: 'ok', judged: 'ok', local: 'ok' });
});

// protects: an unapproved baseline raise fails the run though RT_GATES names no static tool, as judgeTool fails it first (#910)
test('#910 RT_GATES=tests and an unapproved raise: the static verdict still fails the run', async () => {
  const s = stage();
  const reportDir = path.join(s.dir, 'report');
  await runStage({ root: s.dir, staticDir: s.staticDir, baselineDir: s.baselineDir, reportDir, log: () => {}, changed: null, gates: null });
  for (const file of ['vitest.json', 'reviewer.txt', 'ci.txt', 'services.txt']) fs.copyFileSync(path.join(runDir(), file), path.join(reportDir, file));
  const green = { ...env, LINT_STATUS: '0', TYPECHECK_STATUS: '0', PRODUCT_LANES: '' };
  const raises = [{ tool: 'knipish', file: 'static/baseline/knipish.json', rule: 'unused', before: 1, after: 2, approved: false }];
  const options = (changed) => ({ gates: 'tests', baselineDir: s.baselineDir, changed, release: false });
  const raised = summarise(reportDir, green, options({ files: [], raises }));
  assert.deepEqual([raised.verdict, raised.failedGates], ['FAILED', ['static']]);
  assert.equal(summarise(reportDir, green, options({ files: [], raises: [{ ...raises[0], approved: true }] })).verdict, 'PASSED', 'approved: the gate left out fails nothing');
});

const runDir = () => {
  const dir = scratch('rt-gates-report-');
  fs.writeFileSync(path.join(dir, 'vitest.json'), JSON.stringify({ numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, startTime: 1, testResults: [] }));
  for (const lane of ['reviewer', 'ci', 'services']) fs.writeFileSync(path.join(dir, `${lane}.txt`), 'ℹ tests 1\nℹ pass 1\nℹ fail 0\n');
  fs.writeFileSync(path.join(dir, 'lane-qa.status'), '1');
  return dir;
};
const env = { LINT_STATUS: '1', FORMAT_STATUS: '0', TYPECHECK_STATUS: '2', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', PRODUCT_LANES: 'qa=test:qa' };

// protects: the verdict fails only on what RT_GATES enforces, never on the system's own checks' account
test('#73 the verdict: a gate left out fails nothing and is said; the system checks hold under none', () => {
  const dir = runDir();
  const all = summarise(dir, env, { gates: null, changed: null, release: false });
  assert.deepEqual(all.failedGates, ['lint', 'typecheck', 'product:qa']);
  assert.equal('gates' in all, false, "unset: the summary is the one it always was");
  const lint = summarise(dir, env, { gates: 'tests lint', changed: null, release: false });
  assert.deepEqual([lint.verdict, lint.failedGates, lint.gates, lint.notEnforced], ['FAILED', ['lint'], 'tests lint', ['typecheck', 'product:qa']]);
  assert.ok(summaryLines(lint).includes('   GATES RT_GATES=tests lint: failed where it leaves them out, so failing nothing: typecheck, product:qa'));
  const none = summarise(dir, { ...env, REVIEWER_STATUS: '1' }, { gates: 'none', changed: null, release: false });
  assert.deepEqual([none.verdict, none.failedGates], ['FAILED', ['reviewer']]);
  assert.equal(summarise(dir, env, { gates: 'none', changed: null, release: false }).verdict, 'PASSED');

  const run = { ...all, staticAnalysis: { verdict: 'FAILED' }, systemSmoke: { status: 1 }, copyIntegrity: { status: 1, state: 'differs' } };
  assert.deepEqual(failedGatesOf({ ...run, gates: 'none' }), ['system-smoke', 'copy-integrity']);
  assert.deepEqual(failedGatesOf({ ...run, gates: 'lanes eslint' }), ['system-smoke', 'copy-integrity', 'product:qa', 'static']);
  const ruffDidNotRun = { verdict: 'FAILED', tools: [{ tool: 'ruff', state: 'did not run', failed: true }] };
  assert.deepEqual(failedGatesOf({ ...all, gates: 'ruff', staticAnalysis: ruffDidNotRun }), ['static'], 'an enforced product tool fails static with no adapters folder (#1286)');
  assert.deepEqual([enforced('tests', 'suite-crash'), enforced('typecheck', 'typing'), enforced('lint', 'static'), enforced(null, 'static')], [true, false, false, true]);
  assert.deepEqual(gatesInEffect('tests osv'), { value: 'tests osv', gates: ['tests'], tools: ['osv'], always: SYSTEM_CHECKS });
  assert.deepEqual(gatesInEffect(null).tools, [...GATE_NAMES.tools, ...GATE_NAMES.system]);
});

// protects: the value crosses the launcher, Cloud Build and run-tests.sh to its four readers, and never into a lane's tests
test('#73 the launcher resolves RT_GATES and the build hands it to the static stage, the ratchet and the report alone', () => {
  const launcher = read('ci/cloud-test.sh');
  assert.match(launcher, /^gates=\$\(node \$rt\/lib\/product\.mjs --fact gates\) \|\| exit 1$/m);
  assert.match(launcher, / RUN_GATES=\$gates /);
  assert.match(launcher, /~_GATES=\$gates~/);
  const build = read('ci/cloudbuild-tests.yaml');
  assert.match(build, /^ {6}- 'RUN_GATES=\$\{_GATES\}'$/m);
  assert.match(build, /^ {2}_GATES: ''$/m);
  const runner = read('ci/run-tests.sh');
  assert.equal(runner.split('RT_GATES=${RUN_GATES:-}').length - 1, 4);
  assert.match(runner, /RT_GATES=\$\{RUN_GATES:-\} timeout -k 10 "\$static_seconds" node \$rt\/ci\/static\/run\.mjs --report "\$src\/report" > /);
  assert.match(runner, /RT_GATES=\$\{RUN_GATES:-\} timeout -k 10 "\$after_seconds" node \$rt\/ci\/static\/run\.mjs --report "\$src\/report" --after-tests/);
  assert.match(runner, /RT_GATES=\$\{RUN_GATES:-\} STATIC_CONTEXT=\S+ node \$rt\/ci\/static\/ratchet\.mjs --report/);
  assert.match(runner, /RT_GATES=\$\{RUN_GATES:-\} VITEST_STATUS=\$vitest [^\n]*\\\n {2}node \$rt\/ci\/report\.mjs "\$src\/report"/);
  assert.doesNotMatch(runner, /export RT_GATES|^\s*RT_GATES=[^ ]*$/m, 'never exported, never set for the lanes');

  const fact = (env) => spawnSync(process.execPath, [path.join(systemRoot(), 'lib/product.mjs'), '--fact', 'gates'], { encoding: 'utf8', env: { ...process.env, ...env } });
  assert.deepEqual([fact({ RT_GATES: 'tests eslint' }).stdout, fact({ RT_GATES: 'tests eslint', RT_PRODUCT_FACTS: 'off' }).stdout], ['tests eslint\n', '']);
  const bad = fact({ RT_GATES: 'rt-everything' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /RT_GATES/);
});

// protects: the wizard proposes the gates the scripts give and every product tool, and the blank smoke reads the policy
test("#73 the wizard's proposal, and the blank product's gates: every one, unset", () => {
  const tools = GATE_NAMES.tools.join(' ');
  assert.equal(proposedGates({ test: 'none', app: [], root: [], lanes: false }), tools);
  assert.equal(proposedGates({ test: 'test', app: ['lint', 'typecheck'], root: ['format:check', 'test:services'], lanes: true }), `tests lint format typecheck typing lanes ${tools}`);
  assert.equal(isGates(proposedGates({ test: 'test', app: ['lint'], root: [], lanes: false })), true);

  assert.ok(READ_CHECKS.some((c) => c.name === 'the gates a cloud run enforces'));
  const { results } = blankSmoke({ product: path.join(here, 'fixtures/blank-product'), names: [] });
  assert.deepEqual(results.find((r) => r.name === 'the gates a cloud run enforces'), { name: 'the gates a cloud run enforces', ok: true, detail: '', facts: [] });
});
