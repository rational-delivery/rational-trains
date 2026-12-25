// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { renderReport, summarise, summaryLines } from '../report.mjs';
import { localCheck } from '../static/local.mjs';
import { logLines, verdict } from '../static/ratchet.mjs';
import { productAdapters } from '../static/registry.mjs';
import { runStage, tally } from '../static/run.mjs';
import { normalize } from '../static/sarif.mjs';
import { declarationProblems } from '../../lib/seams/validate.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(here, 'fixtures/seams/static');
const FOLDER = '.rational/static';
const sarif = (name) => JSON.parse(fs.readFileSync(path.join(FIXTURES, `${name}.sarif`), 'utf8'));
const made = [];
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const scratch = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const sh = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString('utf8').trim();

/** @param {unknown} log @param {string[]} [declared] @param {string} [root] */
function counted(log, declared = [], root = '/home/dev/shop') {
  const { findings, ...rest } = normalize(log, { declared });
  const { rules, total } = tally(findings, { root });
  return { ...rest, total, counts: Object.fromEntries(Object.entries(rules).map(([rule, r]) => [rule, r.count])), rules };
}

/** A SARIF declaration of `tool`: `argv` runs from the tree's root, its ./ arguments from the adapters folder. */
const declaration = (tool, argv, { sarif: profile = {}, invoke = {}, spec = {} } = {}) => ({ contract: 1, kind: 'declaration', seam: 'static', adapter: { id: tool, version: '1' }, invoke: { profile: 'command', argv, ...invoke }, enforcement: 'enforce', spec: { tool, format: 'sarif', sarif: profile, ...spec } });

/** A committed product repository: `tools` maps a tool to its declaration and baseline, `files` adds the adapters folder's files. */
function product(tools, files = {}) {
  const root = scratch('rt-sarif-');
  fs.mkdirSync(path.join(root, FOLDER), { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(root, FOLDER, name), text);
  }
  for (const [tool, { decl, mode = 'enforce', rules = {} }] of Object.entries(tools)) {
    fs.mkdirSync(path.join(root, 'baseline'), { recursive: true });
    fs.writeFileSync(path.join(root, FOLDER, `${tool}.json`), JSON.stringify(decl));
    fs.writeFileSync(path.join(root, 'baseline', `${tool}.json`), JSON.stringify({ tool, mode, rules }));
  }
  fs.mkdirSync(path.join(root, 'static'));
  sh(root, 'init', '-q', '-b', 'main');
  for (const [key, value] of [['user.name', 'SARIF Test'], ['user.email', 'sarif@example.invalid'], ['commit.gpgsign', 'false']]) sh(root, 'config', key, value);
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'the base');
  return { root, staticDir: path.join(root, 'static'), baselineDir: [path.join(root, 'baseline')], adapters: productAdapters({ root, folder: FOLDER, record: null }) };
}

/** A run's report folder with every other lane green, for summarise. @param {string} dir */
function green(dir) {
  fs.writeFileSync(path.join(dir, 'vitest.json'), JSON.stringify({ numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, startTime: 1, testResults: [] }));
  for (const lane of ['reviewer', 'ci', 'services']) fs.writeFileSync(path.join(dir, `${lane}.txt`), 'ℹ tests 1\nℹ pass 1\nℹ fail 0\n');
  return { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', PRODUCT_LANES: '' };
}

/** The stage, the static verdict and the run's final one, a car's or a release's. */
async function judged(p, { release = false } = {}) {
  const reportDir = scratch('rt-sarif-report-');
  const results = await runStage({ root: p.root, staticDir: p.staticDir, baselineDir: p.baselineDir, reportDir, log: () => {}, changed: null, gates: null, adapters: p.adapters });
  const v = verdict({ reportDir, baselineDir: p.baselineDir, adapters: p.adapters, noBaselines: false, gates: null, release });
  const run = summarise(reportDir, green(reportDir), { gates: null, baselineDir: p.baselineDir, adapters: p.adapters, changed: null, release });
  return { reportDir, by: Object.fromEntries(results.map((r) => [r.tool, r])), v, row: (tool) => v.tools.find((t) => t.tool === tool), run };
}

const failedLog = () => {
  const log = sarif('bandit');
  log.runs[0].invocations = [{ executionSuccessful: false, exitCode: 2, toolExecutionNotifications: [{ level: 'error', message: { text: 'bandit.yaml: unknown test B999' } }] }];
  return JSON.stringify(log);
};

test('#463 the ruff, bandit and detekt fixtures give the counts a hand count gives', () => {
  // protects: the done-when, whole counts per rule from three analysers' own SARIF
  const ruff = counted(sarif('ruff'), ['F401', 'E501', 'F841']);
  assert.deepEqual([ruff.version, ruff.total, ruff.counts], ['0.8.4', 6, { E501: 2, E711: 1, F401: 3, F841: 0 }]);
  assert.deepEqual([ruff.rules.F401.places, ruff.rules.F401.severity], [['app/main.py:1', 'app/main.py:2', 'app/util.py:3'], 'error']);
  const bandit = counted(sarif('bandit'));
  assert.deepEqual([bandit.version, bandit.total, bandit.counts, bandit.failed], ['1.7.10', 4, { B101: 2, B105: 1, B602: 1 }, undefined]);
  assert.deepEqual([bandit.rules.B602.severity, bandit.rules.B101.severity, bandit.rules.B101.places], ['error', 'note', ['app/auth.py:12', 'app/auth.py:20']]);
  const detekt = counted(sarif('detekt'));
  assert.deepEqual([detekt.version, detekt.total], ['1.23.7', 5]);
  assert.deepEqual(detekt.counts, { 'detekt.complexity.LongMethod': 1, 'detekt.potential-bugs.UnsafeCallOnNullableType': 1, 'detekt.style.MagicNumber': 2, 'detekt.style.MaxLineLength': 1 });
  assert.deepEqual(detekt.rules['detekt.style.MagicNumber'].places, ['src/main/kotlin/shop/Cart.kt:17', 'src/main/kotlin/shop/Cart.kt:31']);
  assert.deepEqual([ruff.metrics, bandit.metrics, detekt.metrics], [{ suppressed: 0 }, { suppressed: 0 }, { suppressed: 0 }]);
});

test('#463 an empty results array is zero findings, the declared rules at 0', () => {
  // protects: the done-when's second line, a clean run is a count of 0 per declared rule, never no count
  const clean = counted({ version: '2.1.0', runs: [{ tool: { driver: { name: 'ruff', version: '0.8.4' } }, results: [] }] }, ['F401', 'E501']);
  assert.deepEqual([clean.total, clean.counts, clean.failed], [0, { E501: 0, F401: 0 }, undefined]);
});

test('#463 the profile: suppressions counted apart, a passing result left out, a rule by its index, an invocation that failed', () => {
  // protects: what the ratchet holds is the results a reader would count, and a failed invocation is never a clean zero
  const at = (uri, line) => [{ physicalLocation: { artifactLocation: { uri }, region: { startLine: line } } }];
  const log = { version: '2.1.0', runs: [{ tool: { driver: { name: 'scan', rules: [{ id: 'S1', defaultConfiguration: { level: 'error' } }] } }, results: [
    { ruleIndex: 0, message: { text: 'one' }, locations: at('src/a%20b.py', 3) },
    { ruleId: 'S1', suppressions: [{ kind: 'inSource' }], locations: at('src/a.py', 4) },
    { ruleId: 'S1', suppressions: [{ kind: 'external', status: 'rejected' }], level: 'warning', locations: at('src/a.py', 5) },
    { ruleId: 'S1', kind: 'pass' },
    { message: { text: 'no rule' } },
  ] }] };
  const got = counted(log);
  assert.deepEqual([got.counts, got.metrics, got.rules.S1.severity, got.rules.S1.places], [{ '(no rule id)': 1, S1: 2 }, { suppressed: 1 }, 'error', ['src/a b.py:3', 'src/a.py:5']]);
  assert.deepEqual(counted(JSON.parse(failedLog())).failed, 'bandit.yaml: unknown test B999');
  assert.equal(counted({ version: '2.1.0', runs: [{ invocations: [{ executionSuccessful: false, exitCode: 3 }] }] }).failed, 'exit 3');
  assert.throws(() => normalize({ version: '2.0.0', runs: [] }), /no SARIF 2\.1\.0 log/);
  assert.throws(() => normalize({ version: '2.1.0', runs: [{ tool: {} }] }), /run 0 has no "results" array/);
});

test('#463 a declared analyser runs by the profile, stdout or its output file, and its raw SARIF is kept', async () => {
  // protects: a product's analyser with no JavaScript of its own is counted and judged like any adapter
  const p = product(
    {
      ruff: { decl: declaration('ruff', ['cat', './ruff.sarif'], { sarif: { rules: ['F841'] } }), rules: { E501: 2, E711: 1, F401: 3 } },
      bandit: { decl: declaration('bandit', ['cp', './bandit.sarif', 'bandit-out.sarif'], { sarif: { output: 'bandit-out.sarif' } }), mode: 'report' },
    },
    { 'ruff.sarif': fs.readFileSync(path.join(FIXTURES, 'ruff.sarif'), 'utf8'), 'bandit.sarif': fs.readFileSync(path.join(FIXTURES, 'bandit.sarif'), 'utf8') },
  );
  const { reportDir, by, v } = await judged(p);
  assert.deepEqual([by.ruff.status, by.ruff.version, by.ruff.total, by.ruff.rules.F841.count, by.ruff.metrics], ['ok', '0.8.4', 6, 0, { suppressed: 0 }]);
  assert.deepEqual([by.bandit.status, by.bandit.total, by.bandit.rules.B602.places], ['ok', 4, ['app/jobs.py:8']]);
  assert.deepEqual([v.verdict, v.tools.map((t) => [t.tool, t.state, t.failed])], ['PASSED', [['bandit', 'ok', false], ['ruff', 'ok', false]]]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(reportDir, 'static/raw/ruff/ruff.sarif'), 'utf8')), sarif('ruff'));
  assert.ok(fs.existsSync(path.join(reportDir, 'static/raw/bandit/bandit.sarif')));
});

test('#463 a failed invocation of an enforced analyser fails a car run and a release, and is reported under report', async () => {
  // protects: the grill's case, executionSuccessful false never reads as zero findings or a run that merely did not happen
  const tools = (mode) => ({ bandit: { decl: declaration('bandit', ['cat', './failed.sarif']), mode, rules: { B101: 2, B105: 1, B602: 1 } } });
  const enforced = product(tools('enforce'), { 'failed.sarif': failedLog() });
  for (const release of [false, true]) {
    const { by, v, row, run } = await judged(enforced, { release });
    assert.deepEqual([by.bandit.status, by.bandit.total, by.bandit.reason], ['failed', 4, 'its invocation did not succeed: bandit.yaml: unknown test B999']);
    assert.deepEqual([v.verdict, row('bandit').state, row('bandit').failed, v.counts.runFailed, row('bandit').total], ['FAILED', 'failed', true, 1, null]);
    assert.deepEqual([run.verdict, run.failedGates], ['FAILED', ['static']], `release ${release}`);
    assert.ok(logLines(v).some((line) => /^!! bandit failed its run \([\d.]+ s\): its invocation did not succeed: bandit\.yaml: unknown test B999$/.test(line)));
    assert.ok(summaryLines({ ...run, failures: [], brokenFiles: [] }).includes('   STATIC bandit failed its run (which fails the run): its invocation did not succeed: bandit.yaml: unknown test B999'));
  }
  const reported = await judged(product(tools('report'), { 'failed.sarif': failedLog() }));
  assert.deepEqual([reported.v.verdict, reported.row('bandit').failed, reported.run.verdict], ['NOT MEASURED', false, 'PASSED']);
  assert.match(logLines(reported.v)[0], /1 failed its run/);
  assert.match(renderReport({ ...reported.run, failures: [], brokenFiles: [] }), /failed its run \(reported, not enforced\): its invocation did not succeed/);
});

test('#463 an unavailable analyser is red under either policy, in a car run as at a release', async () => {
  // protects: the matrix's red policy, a configured analyser that gave no SARIF never passes as not run
  const p = product({
    garbled: { decl: declaration('garbled', ['cat', './notes.txt']), mode: 'report' },
    missing: { decl: declaration('missing', ['/no/such/analyser']), mode: 'report' },
    secretless: { decl: declaration('secretless', ['cat', './notes.txt'], { invoke: { secrets: ['RT_TEST_SARIF_NO_SUCH_SECRET'] } }), mode: 'enforce' },
  }, { 'notes.txt': 'not SARIF\n' });
  const { by, v, run } = await judged(p);
  assert.deepEqual(Object.values(by).map((r) => [r.tool, r.status]), [['garbled', 'unavailable'], ['missing', 'unavailable'], ['secretless', 'unavailable']]);
  assert.match(by.garbled.reason, /^it says unavailable: its SARIF is not JSON \([\s\S]*; exit 0: \)$/);
  assert.match(by.missing.reason, /\/no\/such\/analyser cannot be started \(ENOENT\)/);
  assert.match(by.secretless.reason, /its secret RT_TEST_SARIF_NO_SUCH_SECRET is not set/);
  assert.deepEqual([v.verdict, v.tools.every((t) => t.state === 'unavailable' && t.failed), v.counts.unavailable, v.counts.didNotRun], ['FAILED', true, 3, 0]);
  assert.deepEqual([run.verdict, run.failedGates], ['FAILED', ['static']]);
  assert.ok(logLines(v).some((line) => line.startsWith('!! garbled is unavailable')));
});

test('[2220-68be3a] a SARIF analyser that ran out of time or wrote no SARIF did not run: warn names it, fail fails it, a release fails it under either', async () => {
  // protects: [2709-4605e9] a timeout or an absent result judged by RT_STATIC_MISSING, never red as unavailable nor a quiet pass
  const p = product({
    silent: { decl: declaration('silent', ['true']) },
    slow: { decl: declaration('slow', ['sleep', '30'], { spec: { limitMs: 1500 } }) },
    unwritten: { decl: declaration('unwritten', ['true'], { sarif: { output: 'never.sarif' } }) },
  });
  const reportDir = scratch('rt-sarif-report-');
  const results = await runStage({ root: p.root, staticDir: p.staticDir, baselineDir: p.baselineDir, reportDir, log: () => {}, changed: null, gates: null, adapters: p.adapters });
  assert.deepEqual(results.map((r) => [r.tool, r.status, r.cause]), [['silent', 'did not run', 'no result'], ['slow', 'did not run', 'timed out'], ['unwritten', 'did not run', 'no result']]);
  assert.equal(results[1].reason, 'timed out after 2 s');
  assert.match(results[2].reason, /^it wrote no result to RT_SEAM_RESULT \(exit 3: it wrote no SARIF to never\.sarif \(ENOENT; exit 0: \)\)$/);
  const judge = (missing, release = false) => verdict({ reportDir, baselineDir: p.baselineDir, adapters: p.adapters, noBaselines: false, gates: null, missing, release });
  const warned = judge('warn');
  assert.deepEqual([warned.verdict, warned.tools.map((t) => t.failed), warned.counts.unavailable], ['NOT MEASURED', [false, false, false], undefined]);
  assert.match(logLines(warned)[0], /^== static analysis: NOT MEASURED: 3 did not run \(enforced: silent, slow, unwritten\)$/);
  const failed = judge('fail');
  assert.deepEqual([failed.verdict, failed.tools.map((t) => t.failed)], ['FAILED', [true, true, true]]);
  for (const missing of ['warn', 'fail']) assert.deepEqual([judge(missing, true).verdict, judge(missing, true).tools.map((t) => t.failed)], ['FAILED', [true, true, true]], missing);
});

test('[2220-68be3a] malformed SARIF, a secret not held and a failed invocation keep their states under either RT_STATIC_MISSING', async () => {
  // protects: the timeout's policy never softens an analyser that ran and gave no count
  const p = product({
    broken: { decl: declaration('broken', ['cat', './failed.sarif']), rules: { B101: 2, B105: 1, B602: 1 } },
    garbled: { decl: declaration('garbled', ['cat', './notes.txt']) },
    secretless: { decl: declaration('secretless', ['cat', './notes.txt'], { invoke: { secrets: ['RT_TEST_SARIF_NO_SUCH_SECRET'] } }) },
  }, { 'notes.txt': 'not SARIF\n', 'failed.sarif': failedLog() });
  const reportDir = scratch('rt-sarif-report-');
  await runStage({ root: p.root, staticDir: p.staticDir, baselineDir: p.baselineDir, reportDir, limitMs: 30_000, log: () => {}, changed: null, gates: null, adapters: p.adapters });
  for (const missing of ['warn', 'fail']) {
    const v = verdict({ reportDir, baselineDir: p.baselineDir, adapters: p.adapters, noBaselines: false, gates: null, missing });
    assert.deepEqual(v.tools.map((t) => [t.tool, t.state, t.failed, 'cause' in t]), [['broken', 'failed', true, false], ['garbled', 'unavailable', true, false], ['secretless', 'unavailable', true, false]], missing);
  }
});

test('#463 the check before the upload skips an analyser unavailable here, and the cloud run judges it', async () => {
  // protects: a SARIF analyser not installed on this machine never stops a person's upload, as a module's did not run
  const p = product({ missing: { decl: declaration('missing', ['/no/such/analyser']), mode: 'report' } });
  const r = await localCheck({ root: p.root, staticDir: p.staticDir, baselineDir: p.baselineDir, concurrency: 1, gates: null, adapters: p.adapters });
  assert.deepEqual([r.verdict, r.skipped.map((t) => t.tool), r.judged.tools.length], ['NOT MEASURED', ['missing'], 0]);
});

test('#463 the SARIF profile runs by the command profile alone', () => {
  // protects: a module never takes the SARIF profile, and spec.sarif never sits on a findings adapter unread
  const sarifDecl = declaration('ruff', ['./lint.mjs']);
  assert.deepEqual(declarationProblems(sarifDecl), []);
  assert.ok(declarationProblems({ ...sarifDecl, invoke: { profile: 'module', argv: ['./lint.mjs'] } }).includes('$.spec: the SARIF profile (format sarif, its spec.sarif) runs by the command profile alone'));
  assert.deepEqual(declarationProblems({ ...sarifDecl, spec: { tool: 'ruff', format: 'findings', sarif: {} } }), ['$.spec: the SARIF profile (format sarif, its spec.sarif) runs by the command profile alone']);
  assert.ok(declarationProblems({ ...sarifDecl, spec: { tool: 'ruff', format: 'sarif', sarif: { output: '../out.sarif' } } }).some((p) => p.startsWith('$.spec.sarif.output')));
});
