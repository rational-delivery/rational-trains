// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CONTEXT_FILE } from '../static/context.mjs';
import { declarationOf, wrapped } from '../static/declare.mjs';
import { SYSTEM_BASELINE_DIR, listTools } from '../static/ratchet.mjs';
import { classTools, runStage } from '../static/run.mjs';
import { asExports } from '../static/registry.mjs';
import { ANALYSIS_CLASSES, declarationProblems, grantedEnv, resultProblems } from '../../lib/seams/validate.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const STATIC = path.join(here, '..', 'static');
const VALIDATE = path.join(here, '..', '..', 'lib', 'seams', 'validate.mjs');
const STANDIN = path.join(here, 'fixtures', 'static-standin.mjs');
const FOUND = { version: '9.9.9', findings: [{ rule: 'complexity', severity: 'warning', file: 'src/a.js', line: 3 }, { rule: 'complexity', file: 'src/b.js', line: 1 }], metrics: { files: 2 } };
const DIGEST = 'a'.repeat(40);

const made = [];
const scratch = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'static-declare-'));
  made.push(dir);
  return dir;
};
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

/** A file the validator reads, and its run with the fixtures' gates (#878). @param {object} declaration */
function validated(declaration) {
  const file = path.join(scratch(), 'declaration.json');
  fs.writeFileSync(file, JSON.stringify(declaration));
  return spawnSync(process.execPath, [VALIDATE, file], { encoding: 'utf8', env: { ...process.env, RT_PRODUCT_FACTS: 'off' } });
}

/** One stand-in tool, its baseline and what it does. @param {object} baseline @param {object} behaviour */
function standIn(baseline, behaviour = FOUND) {
  const dir = scratch();
  const [staticDir, baselineDir, report] = ['static', 'baseline', 'report'].map((name) => path.join(dir, name));
  for (const d of [staticDir, baselineDir, report]) fs.mkdirSync(d);
  fs.copyFileSync(STANDIN, path.join(staticDir, 'probe.mjs'));
  fs.writeFileSync(path.join(staticDir, 'probe.behaviour.json'), JSON.stringify(behaviour));
  fs.writeFileSync(path.join(baselineDir, 'probe.json'), JSON.stringify({ tool: 'probe', ...baseline }));
  const invocation = { contract: 1, kind: 'invocation', seam: 'static', adapter: { id: 'probe', version: '1.0.0' }, source: { commit: DIGEST, tree: DIGEST }, scope: { mode: 'full' }, component: null, target: null, environment: null, channel: null, dry: true, report };
  const answer = () => wrapped('probe', invocation, { root: dir, staticDir, baselineDir: [baselineDir], gates: null });
  return { dir, staticDir, baselineDir: [baselineDir], report, answer };
}

test('a tool that waits for the tests runs on the LCOV in the report folder, and without it is not applicable', async () => {
  // protects: an AFTER_TESTS adapter is executed through the wrapper when coverage is there, never skipped as clean
  const world = standIn({ mode: 'report', rules: { complexity: 2 } });
  fs.renameSync(path.join(world.staticDir, 'probe.behaviour.json'), path.join(world.staticDir, 'standin.behaviour.json'));
  fs.renameSync(path.join(world.staticDir, 'probe.mjs'), path.join(world.staticDir, 'standin.mjs'));
  fs.writeFileSync(path.join(world.staticDir, 'probe.mjs'), "export { run } from './standin.mjs';\nexport const AFTER_TESTS = 'it reads the LCOV';\n");
  const bare = await world.answer();
  assert.deepEqual([bare.state, bare.reason], ['not-applicable', 'no coverage on this run']);
  fs.mkdirSync(path.join(world.report, 'coverage'));
  fs.writeFileSync(path.join(world.report, 'coverage', 'lcov.info'), 'SF:src/a.js\nend_of_record\n');
  assert.equal((await world.answer()).state, 'passed');
});

test('every shipped adapter, read as a declaration, passes the seam validator', async () => {
  // protects: #455's done-when, each adapter in ci/static/ through lib/seams/validate.mjs, its dry run included
  const tools = listTools([SYSTEM_BASELINE_DIR]);
  assert.ok(tools.length >= 13, tools.join(', '));
  for (const tool of tools) {
    const declaration = await declarationOf(tool);
    assert.deepEqual(declarationProblems(declaration), [], tool);
    const r = validated(declaration);
    assert.equal(r.status, 0, `${tool}: ${r.stderr}`);
  }
});

// protects: [2589-2e7ffc] a shipped analyser that serves no class, so what it measures is known by its name alone
test("[2589-2e7ffc] every shipped adapter serves classes of the catalogue, its declaration carries them, and the registry reads them back", async () => {
  const ids = ANALYSIS_CLASSES.map((c) => c.id);
  const serves = {};
  for (const tool of listTools([SYSTEM_BASELINE_DIR])) {
    const { CLASSES } = await import(`../static/${tool}.mjs`);
    assert.ok(Array.isArray(CLASSES) && CLASSES.length && CLASSES.every((c) => ids.includes(c.class)), tool);
    const declaration = await declarationOf(tool);
    assert.deepEqual([declaration.spec.classes, asExports(declaration).CLASSES], [CLASSES, CLASSES], tool);
    serves[tool] = [...new Set(CLASSES.map((c) => c.class))];
  }
  assert.deepEqual(serves, {
    crapper: ['coverage', 'complexity'], depcruise: ['boundaries'], deps: ['dependency-hygiene'], eslint: ['lint', 'complexity'], gitleaks: ['secrets'], jscpd: ['duplication'],
    knip: ['dead-code', 'dependency-hygiene'], mutator: ['mutation'], osv: ['vulnerabilities'], 'rt-jscpd': ['duplication'], 'rt-max-lines': ['lint'], 'rt-tsc': ['types'], semgrep: ['patterns', 'secrets'],
  });
  assert.deepEqual([...new Set(Object.values(serves).flat())].sort(), [...ids].sort(), 'the shipped tools serve every class');
  const said = await classTools({ checks: [] });
  assert.deepEqual(said.map((t) => t.tool).sort(), Object.keys(serves).sort(), 'the stage collects them from the adapters, with no list');
});

test("the declaration carries the adapter's own exports", async () => {
  // protects: no export of the module contract is lost on the way into the declaration
  const deps = await declarationOf('deps');
  assert.equal(deps.enforcement, 'report');
  assert.deepEqual(deps.spec.applicable.files, [['pnpm-lock.yaml', 'package-lock.json']]);
  assert.match(deps.spec.module.notLocal, /network/);
  const semgrep = await declarationOf('semgrep', { env: { RT_SEMGREP_RULES: '/opt/rules' } });
  assert.equal(semgrep.enforcement, 'enforce');
  assert.equal(semgrep.spec.limitMs, 300_000);
  assert.deepEqual(semgrep.spec.applicable.onPath, ['semgrep']);
  assert.deepEqual(semgrep.spec.applicable.dirs, ['/opt/rules']);
  // protects: [1833-2f0eed] a semgrep declaration run through validate.mjs losing RT_SEMGREP_RULES for the image's default
  assert.deepEqual(grantedEnv(semgrep.invoke, { dir: os.tmpdir(), from: { PATH: '/bin', RT_SEMGREP_RULES: '/opt/rules', OTHER: 'x' } }), { PATH: '/bin', RT_SEMGREP_RULES: '/opt/rules' });
  assert.equal((await declarationOf('eslint')).invoke.env, undefined);
  assert.equal((await declarationOf('rt-tsc')).spec.applicable.systemOnly, true);
  assert.match((await declarationOf('mutator')).spec.module.afterTests, /LCOV/);
  assert.deepEqual((await declarationOf('eslint')).spec.applicable.packages, ['eslint', 'eslint-plugin-sonarjs']);
});

test("the wrapped result's raw artifact is the stage's own result file", async () => {
  // protects: the wrapper changes nothing the stage writes, byte for byte but the run's seconds
  const world = standIn({ mode: 'report', rules: { complexity: 2 } });
  const result = await world.answer();
  assert.deepEqual(resultProblems(result), []);
  assert.equal(result.state, 'passed');
  assert.deepEqual(result.payload.rules.complexity.places, ['src/a.js:3', 'src/b.js:1']);
  assert.equal(result.tool.version, '9.9.9');
  const wrappedText = fs.readFileSync(path.join(world.report, result.raw), 'utf8');
  const stageReport = path.join(world.dir, 'stage');
  await runStage({ root: world.dir, staticDir: world.staticDir, baselineDir: world.baselineDir, reportDir: stageReport, log: () => {}, changed: null });
  const stageText = fs.readFileSync(path.join(stageReport, 'static', 'probe.json'), 'utf8');
  const unclocked = (text) => text.replace(/"seconds": [\d.]+/, '"seconds": 0');
  assert.equal(unclocked(wrappedText), unclocked(stageText));
});

test('each stage status maps to its envelope state', async () => {
  // protects: a rule over an enforced baseline is failed, an adapter that throws unavailable, an off baseline disabled
  const over = await standIn({ mode: 'enforce', rules: { complexity: 1 } }).answer();
  assert.equal(over.state, 'failed');
  const threw = await standIn({ mode: 'report', rules: {} }, { throws: 'the tool broke' }).answer();
  assert.deepEqual([threw.state, threw.reason, 'payload' in threw], ['unavailable', 'the tool broke', false]);
  const off = await standIn({ mode: 'off', rules: {} }).answer();
  assert.deepEqual([off.state, off.reason], ['disabled', 'its baseline is off']);
  for (const result of [over, threw, off]) assert.deepEqual(resultProblems(result), [], result.state);
});

test("the wrapper judges with the tree's branch context: a removed config, an unapproved raise, a release's slack", async () => {
  // protects: #455's round-2 S1, the wrapper reads ci/static-context.json as runStage does, never judging blind
  const world = standIn({ mode: 'enforce', rules: { complexity: 3 } });
  fs.renameSync(path.join(world.staticDir, 'probe.behaviour.json'), path.join(world.staticDir, 'standin.behaviour.json'));
  fs.renameSync(path.join(world.staticDir, 'probe.mjs'), path.join(world.staticDir, 'standin.mjs'));
  fs.writeFileSync(path.join(world.staticDir, 'probe.mjs'), "export { run } from './standin.mjs';\nexport const FROM_ROOT = ['probe.toml'];\n");
  const context = (data) => {
    fs.mkdirSync(path.dirname(path.join(world.dir, CONTEXT_FILE)), { recursive: true });
    fs.writeFileSync(path.join(world.dir, CONTEXT_FILE), JSON.stringify({ version: 1, ...data }));
  };
  const said = async () => ((r) => [r.state, r.reason ?? null, resultProblems(r)])(await world.answer());
  assert.deepEqual(await said(), ['not-applicable', 'the repository has no probe.toml', []]);
  context({ files: [], removed: ['probe.toml'] });
  assert.deepEqual(await said(), ['unavailable', 'this branch removed probe.toml, which probe cannot run without', []]);
  fs.writeFileSync(path.join(world.dir, 'probe.toml'), '');
  context({ files: [] });
  assert.equal((await said())[0], 'passed');
  context({ files: [], release: true });
  assert.equal((await said())[0], 'failed', 'a release leaves the baseline no slack');
  const raise = { tool: 'probe', file: 'baseline/probe.json', rule: 'complexity', before: 1, after: 3, approved: false };
  context({ files: [], raises: [raise] });
  assert.deepEqual((await said()).slice(0, 1), ['failed']);
  fs.writeFileSync(path.join(world.baselineDir[0], 'probe.json'), JSON.stringify({ tool: 'probe', mode: 'off' }));
  context({ files: [], raises: [{ ...raise, rule: '(mode)', before: 0, after: null, unheld: 'the mode, enforce → off' }] });
  const off = await said();
  assert.deepEqual([off[0], off[2]], ['unavailable', []]);
  assert.match(off[1], /raises the mode, enforce → off over the merge base's with no approval/);
});

test('L2 a SIGTERM to the wrapper stops the tool it runs', async () => {
  // protects: killing the declaration's wrapper never leaves its analyser running in a group of its own
  const world = standIn({ mode: 'report', rules: { complexity: 2 } });
  const pidFile = path.join(world.dir, 'tool.pid');
  fs.writeFileSync(path.join(world.staticDir, 'probe.mjs'), "import fs from 'node:fs';\nexport async function run() {\n  fs.writeFileSync(process.env.PROBE_PID, String(process.pid));\n  await new Promise(() => setInterval(() => {}, 1000));\n}\n");
  const [asked, answer] = ['invocation.json', 'result.json'].map((name) => path.join(world.dir, name));
  fs.writeFileSync(asked, JSON.stringify({ contract: 1, kind: 'invocation', seam: 'static', adapter: { id: 'probe', version: '1.0.0' }, source: { commit: DIGEST, tree: DIGEST }, scope: { mode: 'full' }, component: null, target: null, environment: null, channel: null, dry: true, report: world.report }));
  const wrapper = spawn(process.execPath, [path.join(STATIC, 'declare.mjs'), '--run', 'probe', '--static-dir', world.staticDir, '--baseline-dir', world.baselineDir[0]], { cwd: world.dir, stdio: 'ignore', env: { ...process.env, RT_PRODUCT_FACTS: 'off', RT_SEAM_INVOCATION: asked, RT_SEAM_RESULT: answer, PROBE_PID: pidFile } });
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  let pid = 0;
  try {
    for (let i = 0; i < 300 && !fs.existsSync(pidFile); i += 1) await new Promise((r) => setTimeout(r, 100));
    pid = Number(fs.readFileSync(pidFile, 'utf8'));
    const exited = new Promise((r) => wrapper.on('exit', r));
    wrapper.kill('SIGTERM');
    await exited;
    for (let i = 0; i < 50 && alive(pid); i += 1) await new Promise((r) => setTimeout(r, 100));
    assert.equal(alive(pid), false, `the tool ${pid} outlived its wrapper`);
  } finally {
    if (pid && alive(pid)) process.kill(pid, 'SIGKILL');
    if (wrapper.exitCode === null) wrapper.kill('SIGKILL');
  }
});

test('a stand-in tool passes the validator through its declaration, its own folders named', async () => {
  // protects: the command profile's argv carries an injected adapter's folder and baseline to the wrapper
  const world = standIn({ mode: 'report', rules: { complexity: 2 } });
  const declaration = await declarationOf('probe', { staticDir: world.staticDir, baselineDir: world.baselineDir });
  const r = validated(declaration);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(world.staticDir, 'probe.loaded')));
});
