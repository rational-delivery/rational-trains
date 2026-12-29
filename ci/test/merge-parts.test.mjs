// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { mergedStatus, mergeParts, partsOf, runAfterTests } from '../merge-parts.mjs';
import { summaryLines, writeReport } from '../report.mjs';
import { runStage } from '../static/run.mjs';
import { v8Lcov } from '../v8-lcov.mjs';
import { copySystem } from './fixtures/product.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (/** @type {string} */ prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const write = (/** @type {string} */ file, /** @type {string} */ text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

const SOURCE = "export function pick(n) {\n  if (n === 1) return 'one';\n  if (n === 2) return 'two';\n  return 'many';\n}\n\nexport function never() {\n  return 'never';\n}\n";
const SETTINGS = { SUITE_COMMAND: 'none', SUITE_REPORT: '', PRODUCT_LANES: '', SYSTEM_LANES: 'run', APP_SRC: '', RT_GATES: '', RT_STATIC_MISSING: '' };
const lane = (/** @type {number} */ n) => `ℹ tests ${n}\nℹ pass ${n}\nℹ fail 0\n`;

/** A measured file, three test processes each taking another branch of it, and a static stage of a first-pass tool and one that reads the LCOV. */
function fixture() {
  const root = tmp('rt-2225-');
  write(path.join(root, 'ci/a.mjs'), SOURCE);
  const raw = [1, 2, 3].map((k) => {
    const dir = path.join(root, `raw-${k}`);
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { pick } from ${JSON.stringify(pathToFileURL(path.join(root, 'ci/a.mjs')).href)}; pick(${k});`], { env: { ...process.env, NODE_V8_COVERAGE: dir, NODE_OPTIONS: '' }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return dir;
  });
  const lcovOf = (/** @type {string[]} */ dirs) => {
    const all = path.join(root, `raw-${dirs.map((d) => path.basename(d)).join('+')}`);
    for (const d of dirs) fs.cpSync(d, all, { recursive: true });
    return v8Lcov(all, root);
  };
  const staticDir = path.join(root, 'static');
  const baselineDir = path.join(root, 'baseline');
  fs.mkdirSync(staticDir);
  fs.copyFileSync(path.join(here, 'fixtures/static-standin.mjs'), path.join(staticDir, 'standin.mjs'));
  write(path.join(staticDir, 'standin.behaviour.json'), JSON.stringify({ version: '9.9.9', findings: [{ rule: 'complexity', file: 'ci/a.mjs', line: 1 }] }));
  const lcovModule = JSON.stringify(pathToFileURL(path.join(systemRoot(), 'ci/lcov.mjs')).href);
  write(path.join(staticDir, 'uncovered.mjs'), `import fs from 'node:fs';\nimport { mergeLcov } from ${lcovModule};\nexport const AFTER_TESTS = 'it reads the LCOV the tests leave';\nexport async function run(ctx) {\n  const text = mergeLcov(ctx.lcov.map((f) => fs.readFileSync(f, 'utf8')), new Set(['ci/a.mjs'])).text;\n  const findings = text.split('\\n').filter((l) => /^(DA|BRDA):.*,0$/.test(l)).map((l) => ({ rule: l.startsWith('DA') ? 'uncovered-line' : 'uncovered-branch', file: 'ci/a.mjs', line: Number(l.split(/[:,]/)[1]) }));\n  return { version: '1.0.0', findings };\n}\n`);
  write(path.join(baselineDir, 'standin.json'), JSON.stringify({ tool: 'standin', mode: 'enforce', rules: { complexity: 1 } }));
  write(path.join(baselineDir, 'uncovered.json'), JSON.stringify({ tool: 'uncovered', mode: 'enforce', rules: {} }));
  /** @param {string} dir @param {{ ci: string[], reviewer: string[], part?: number, owner?: boolean }} o */
  const run = async (dir, { ci, reviewer, part, owner = !part }) => {
    for (const name of ['lint', 'format', 'typecheck']) (write(path.join(dir, `${name}.txt`), ''), write(path.join(dir, `${name}.status`), '0\n'));
    for (const [name, procs] of /** @type {[string, string[]][]} */ ([['ci', ci], ['reviewer', reviewer]])) {
      write(path.join(dir, `${name}.txt`), lane(procs.length));
      write(path.join(dir, `${name}.status`), '0\n');
      if (procs.length) write(path.join(dir, `coverage/system-${name}.lcov`), lcovOf(procs));
    }
    write(path.join(dir, 'vitest.txt'), 'no tests ran: RT_TEST_COMMAND is none\n');
    write(path.join(dir, 'vitest.status'), 'none\n');
    if (owner) await runStage({ root, staticDir, baselineDir, reportDir: dir, appDir: '.', changed: null, log: () => {} });
    else write(path.join(dir, 'static.txt'), 'the static stage runs in part 1/3\n');
    if (!part) return dir;
    write(path.join(dir, 'part.json'), JSON.stringify({ part, parts: 3, inputs: 'd1g35t', loads: [3, 2, 2], owners: { static: 1 }, files: { ci: [1, 1, 0], reviewer: [0, 0, 1] } }));
    write(path.join(dir, 'part-run.json'), JSON.stringify({ ...SETTINGS, app: '.', vitest: [], coverage: [] }));
    write(path.join(dir, 'summary.json'), JSON.stringify({ commit: 'c0ffee1', seconds: 10 * part, version: '0.8.6' }));
    return dir;
  };
  const afterTests = (/** @type {string} */ reportDir) => runStage({ root, staticDir, baselineDir, reportDir, appDir: '.', changed: null, afterTests: true, log: () => {} });
  const options = { gates: null, baselineDir, changed: null, release: false, measured: () => ['ci/a.mjs'] };
  return { root, raw, run, afterTests, baselineDir, options };
}

const statuses = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', VITEST_STATUS: 'none' };
const contexts = Object.fromEntries(['TYPING_CONTEXT', 'CHANGED_LINES', 'STATIC_CONTEXT'].map((k, i) => [k, path.join(systemRoot(), `ci/${['typing-context', 'changed-lines', 'static-context'][i]}.json`)]));
/** What a run's verdict and report are made of: its timings left out. @param {Record<string, any>} s */
const judged = (s) => ({ verdict: s.verdict, failedGates: s.failedGates, tests: s.tests, reviewer: s.reviewer, ci: s.ci, coverage: s.coverage, coverageSource: s.coverageSource, static: [s.staticAnalysis.verdict, s.staticAnalysis.line, s.staticAnalysis.tools.map((/** @type {any} */ t) => [t.tool, t.state, t.total, t.failed, t.increases])] });

test('[2225-c7ae96] three parts merge into the report a single run of the same tests gives, their complementary coverage summed and the pass after the tests run once on it', async () => {
  const f = fixture();
  const [one, two, three] = f.raw;
  const single = await f.run(tmp('rt-2225-single-'), { ci: [one, two], reviewer: [three] });
  await f.afterTests(single);
  const uncovered = JSON.parse(fs.readFileSync(path.join(single, 'static/uncovered.json'), 'utf8'));
  write(path.join(f.baselineDir, 'uncovered.json'), JSON.stringify({ tool: 'uncovered', mode: 'enforce', rules: Object.fromEntries(Object.entries(uncovered.rules).map(([rule, r]) => [rule, /** @type {any} */ (r).count])) }));
  const whole = writeReport(single, { ...process.env, ...SETTINGS, ...statuses, ...contexts, RUN_SECONDS: '30', RUN_VERSION: '0.8.6' }, f.options);

  const parts = [await f.run(tmp('rt-2225-p1-'), { ci: [one], reviewer: [], part: 1, owner: true }), await f.run(tmp('rt-2225-p2-'), { ci: [two], reviewer: [], part: 2 }), await f.run(tmp('rt-2225-p3-'), { ci: [], reviewer: [three], part: 3 })];
  const out = path.join(tmp('rt-2225-out-'), 'merged');
  let ran = 0;
  const merged = await mergeParts(parts, out, { afterTests: (/** @type {string} */ dir) => (ran++, f.afterTests(dir)), report: f.options });

  assert.equal(ran, 1, 'the pass after the tests runs once, on the merge');
  assert.deepEqual(judged(merged), judged(whole));
  assert.equal(whole.verdict, 'PASSED', JSON.stringify(whole.failedGates));
  assert.deepEqual([merged.coverage.lines.pct, merged.coverage.branches.covered, merged.coverageSource.lanes], [whole.coverage.lines.pct, whole.coverage.branches.covered, ['ci', 'reviewer']]);
  assert.ok(merged.coverage.branches.covered >= 3 && merged.coverage.lines.covered > 0, 'each part took another branch: all three are covered once merged');
  assert.equal(uncovered.rules['uncovered-line'].count, 2, 'only never() is uncovered in the aggregate');
  const alone = path.join(tmp('rt-2225-alone-'), 'p1');
  fs.cpSync(parts[0], alone, { recursive: true });
  const [part] = await f.afterTests(alone);
  assert.ok(Number(part.total) > Number(uncovered.total), "one part's LCOV alone reads more uncovered: the merge never takes a part's result for the aggregate's");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'parts.json'), 'utf8')).problems, []);
  assert.equal(fs.readFileSync(path.join(out, 'status'), 'utf8'), '0\n');
});

test('[2225-d3dcb0] a missing part fails the merged verdict and names it; a part of another run, or one with no report, too', async () => {
  const f = fixture();
  const [one, , three] = f.raw;
  const p1 = await f.run(tmp('rt-2225-m1-'), { ci: [one], reviewer: [], part: 1, owner: true });
  const p3 = await f.run(tmp('rt-2225-m3-'), { ci: [], reviewer: [three], part: 3 });
  const out = path.join(tmp('rt-2225-missing-'), 'merged');
  let ran = 0;
  const merged = await mergeParts([p1, p3], out, { afterTests: () => ran++, report: f.options });
  assert.deepEqual([merged.verdict, merged.failedGates, merged.parts.problems, ran], ['FAILED', ['parts'], ['part 2/3 is missing'], 0], 'never a pass of the rest, nor its pass after the tests on a partial coverage');
  assert.match(fs.readFileSync(path.join(out, 'report.html'), 'utf8'), /<h2>The parts<\/h2>[^]*part 2\/3 is missing/);

  const cli = spawnSync(process.execPath, [path.join(systemRoot(), 'ci/merge-parts.mjs'), p1, p3, '--out', path.join(tmp('rt-2225-cli-'), 'merged')], { encoding: 'utf8', cwd: systemRoot() });
  assert.equal(cli.status, 1, cli.stderr);
  assert.match(cli.stdout, /^ {3}FAILED GATES .*\bparts\b/m);
  assert.match(cli.stdout, /^ {3}PARTS part 2\/3 is missing$/m);

  const other = await f.run(tmp('rt-2225-o2-'), { ci: [], reviewer: [], part: 2 });
  write(path.join(other, 'summary.json'), JSON.stringify({ commit: 'bad5eed', seconds: 1 }));
  const broken = await f.run(tmp('rt-2225-b2-'), { ci: [], reviewer: [], part: 2 });
  fs.rmSync(path.join(broken, 'summary.json'));
  const stray = tmp('rt-2225-stray-');
  assert.deepEqual(partsOf([p1, other, p3]).problems, ['part 2/3 tested bad5eed, not c0ffee1']);
  assert.deepEqual(partsOf([p1, broken, p3, stray]).problems, [`${stray} is no part: its part.json is missing or unreadable`, `part 2/3 left no report of its own: its summary.json is missing or unreadable (${broken})`]);
  assert.deepEqual(partsOf([p1, p1, p3]).problems, [`part 1/3 arrived twice (${p1})`, 'part 2/3 is missing']);
  assert.deepEqual(partsOf([]).problems, ['no part arrived']);
  assert.deepEqual([mergedStatus(['0', '0']), mergedStatus(['skipped', 'skipped']), mergedStatus(['0', '3', '1']), mergedStatus(['0', '']), mergedStatus(['0', 'skipped'])], ['0', 'skipped', '3', '1', '1']);
});

// protects: a stopped part's explanation lost in the merge, or lost with a part kept out of it (integration)
test('[2810-c44738] a stopped part and one that passed merge into FAILED, the part, the lane, the files and the count of those not started kept', async () => {
  const f = fixture();
  const parts = [];
  for (const k of [1, 2, 3]) parts.push(await f.run(tmp(`rt-2810-p${k}-`), { ci: [], reviewer: [], part: k, owner: k === 1 }));
  write(path.join(parts[1], 'ci.status'), '124\n');
  const ci = { report: 'ci', name: 'ci lane', at: 2761, exit: 124, files: { unfinished: ['ci/test/a.test.mjs', 'ci/test/b.test.mjs'], notStarted: 41 } };
  write(path.join(parts[1], 'unfinished.json'), JSON.stringify({ end: 2760, limit: 3000, stopped: [ci] }));
  const said = "STOPPED part 2/3's ci lane at 2760 s, 240 s before the build's limit: 2 test files had not ended (ci/test/a.test.mjs, ci/test/b.test.mjs); 41 had not started";
  const merge = async () => {
    const out = path.join(tmp('rt-2810-out-'), 'merged');
    const merged = await mergeParts(parts, out, { afterTests: () => {}, report: { ...f.options, baselineDir: tmp('rt-2810-none-') } });
    assert.equal(merged.verdict, 'FAILED');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'unfinished.json'), 'utf8')).stopped, [{ ...ci, part: '2/3' }]);
    assert.deepEqual(summaryLines(merged).filter((l) => l.includes('STOPPED')), [`   ${said}`]);
    assert.ok(fs.readFileSync(path.join(out, 'report.html'), 'utf8').includes(said.replaceAll("'", '&#39;')));
    return merged.failedGates;
  };
  assert.deepEqual(await merge(), ['ci', 'deadline']);
  fs.rmSync(path.join(parts[1], 'part-run.json'));
  assert.deepEqual(await merge(), ['parts', 'deadline'], 'a part the merge leaves out is still explained');
});

test("a suite split by its files is merged by Vitest's own --merge-reports of the parts' blobs, their coverage with them, run as each part ran Vitest", async () => {
  // protects: the parts' Vitest results summed by hand, or merged without the coverage arguments the parts ran with
  const f = fixture();
  const fake = path.join(tmp('rt-2225-vitest-'), 'vitest.mjs');
  write(fake, "import fs from 'node:fs';\nconst args = process.argv.slice(2);\nconst at = (p) => args.find((a) => a.startsWith(p))?.slice(p.length);\nconst blobs = fs.readdirSync(at('--merge-reports=')).sort();\nfs.writeFileSync(process.env.VITEST_RETRIES.replace(/vitest-retries.json$/, 'args.json'), JSON.stringify({ args, blobs, cwd: process.cwd() }));\nconst n = blobs.length * 2;\nfs.writeFileSync(at('--outputFile.json='), JSON.stringify({ numTotalTests: n, numPassedTests: n, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, startTime: 1, testResults: [] }));\n");
  const coverage = ['--coverage.enabled', '--coverage.reportsDirectory=/part/report/coverage', '--coverage.include=src/**/*.{js,ts}'];
  const parts = [];
  for (const k of [1, 2, 3]) {
    const dir = await f.run(tmp(`rt-2225-v${k}-`), { ci: [], reviewer: [], part: k, owner: k === 1 });
    write(path.join(dir, 'part-run.json'), JSON.stringify({ ...SETTINGS, SUITE_COMMAND: '', app: '.', vitest: [process.execPath, fake], coverage }));
    write(path.join(dir, 'vitest.status'), k === 3 ? 'none\n' : '0\n');
    const plan = JSON.parse(fs.readFileSync(path.join(dir, 'part.json'), 'utf8'));
    write(path.join(dir, 'part.json'), JSON.stringify({ ...plan, files: { ...plan.files, vitest: [3, 2, 0] } }));
    if (k < 3) write(path.join(dir, `vitest-blob/blob-${k}.json`), '{}');
    parts.push(dir);
  }
  const out = path.join(tmp('rt-2225-vout-'), 'merged');
  const merged = await mergeParts(parts, out, { afterTests: () => {}, report: { ...f.options, measured: () => [] } });
  const called = JSON.parse(fs.readFileSync(path.join(out, 'args.json'), 'utf8'));
  assert.deepEqual(called.blobs, ['blob-1.json', 'blob-2.json']);
  assert.deepEqual(called.args.filter((/** @type {string} */ a) => a.startsWith('--coverage')), ['--coverage.enabled', '--coverage.include=src/**/*.{js,ts}', `--coverage.reportsDirectory=${path.join(out, 'coverage')}`]);
  assert.deepEqual([merged.tests.total, merged.vitest.status, merged.verdict], [4, 0, 'PASSED']);
  assert.equal(fs.readFileSync(path.join(out, 'vitest.status'), 'utf8'), '0\n');
  fs.rmSync(path.join(parts[1], 'vitest-blob'), { recursive: true });
  assert.deepEqual(partsOf(parts).problems, [`part 2/3 left no report of its own: it ran Vitest and left no blob report (vitest-blob/) (${parts[1]})`], 'a part whose share of Vitest is lost never passes as fewer tests');
});

test("the merge judges by the parts' recorded RT_STATIC_MISSING, and writes where a relative --out names from Vitest's app folder", async () => {
  // protects: R1 C1, a merged run passing an enforced tool that left no result where the parts' launcher said fail; R1 S1 = C2, a relative --out read from the app's folder
  const f = fixture();
  const judge = async (/** @type {string} */ missing) => {
    const parts = [];
    for (const k of [1, 2, 3]) {
      const dir = await f.run(tmp(`rt-2225-s${k}-`), { ci: [], reviewer: [], part: k, owner: k === 1 });
      write(path.join(dir, 'part-run.json'), JSON.stringify({ ...SETTINGS, RT_STATIC_MISSING: missing, app: '.', vitest: [], coverage: [] }));
      parts.push(dir);
    }
    const { RT_STATIC_MISSING: _, ...env } = process.env;
    const saved = process.env;
    process.env = env;
    try {
      return await mergeParts(parts, path.join(tmp('rt-2225-sout-'), 'merged'), { afterTests: () => {}, report: f.options });
    } finally {
      process.env = saved;
    }
  };
  assert.deepEqual([(await judge('fail')).failedGates, (await judge('warn')).failedGates], [['static'], []], 'uncovered, enforced, left no result');

  const ws = tmp('rt-2225-rel-');
  const fake = path.join(ws, 'vitest.mjs');
  write(fake, "import fs from 'node:fs';\nconst at = (p) => process.argv.find((a) => a.startsWith(p)).slice(p.length);\nconst n = fs.readdirSync(at('--merge-reports=')).length;\nfs.writeFileSync(at('--outputFile.json='), JSON.stringify({ numTotalTests: n, numPassedTests: n, numFailedTests: 0, startTime: 1, testResults: [] }));\n");
  fs.mkdirSync(path.join(ws, 'web'));
  const parts = [];
  for (const k of [1, 2, 3]) {
    const dir = await f.run(tmp(`rt-2225-w${k}-`), { ci: [], reviewer: [], part: k, owner: k === 1 });
    write(path.join(dir, 'part-run.json'), JSON.stringify({ ...SETTINGS, SUITE_COMMAND: '', app: 'web', vitest: [process.execPath, fake], coverage: [] }));
    write(path.join(dir, 'vitest.status'), '0\n');
    write(path.join(dir, `vitest-blob/blob-${k}.json`), '{}');
    parts.push(dir);
  }
  const here = process.cwd();
  process.chdir(ws);
  try {
    const merged = await mergeParts(parts, 'merged', { afterTests: () => {}, report: { ...f.options, measured: () => [] } });
    assert.deepEqual([merged.tests.total, fs.existsSync(path.join(ws, 'merged/vitest.json')), fs.existsSync(path.join(ws, 'web/merged'))], [3, true, false]);
  } finally {
    process.chdir(here);
  }
});

/** A product whose system lanes, opaque suite and JUnit extra lane each print what they ran, as test-parts.test.mjs's. */
function product() {
  const src = path.join(tmp('rt-2225-src-'), 'product');
  copySystem(path.join(src, 'rational-trains'), { tests: false, skip: (rel) => rel === 'quality/write-test-run.mjs' });
  fs.cpSync(path.join(here, 'fixtures/blank-product'), src, { recursive: true });
  const one = (/** @type {string} */ name, /** @type {boolean} */ fails) => `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('${name}', () => assert.ok(${!fails}));\n`;
  for (const n of [1, 2, 3]) write(path.join(src, `rational-trains/cloud-reviewer/test/r${n}.test.mjs`), one(`reviewer ${n}`, false));
  for (const n of [1, 2, 3, 4]) write(path.join(src, `rational-trains/ci/test/c${n}.test.mjs`), one(`ci ${n}`, n === 4));
  write(path.join(src, 'suite.mjs'), "console.log('ℹ tests 2\\nℹ pass 2\\nℹ fail 0');\n");
  const cases = [1, 2].map((n) => `<testcase classname="jvm" name="t${n}" file="jvm/t.test.js"/>`).join('');
  write(path.join(src, 'lane.mjs'), `import fs from 'node:fs';\nfs.mkdirSync('out', { recursive: true });\nfs.writeFileSync('out/junit.xml', '<testsuites><testsuite name="jvm" file="jvm/t.test.js">${cases}</testsuite></testsuites>');\n`);
  write(path.join(src, 'lanes.json'), JSON.stringify([{ name: 'jvm', command: 'node lane.mjs', report: { format: 'junit-xml', dialect: 'jest-junit', path: 'out/*.xml' } }]));
  write(path.join(src, 'rational-trains/ci/test-durations.json'), JSON.stringify({ files: {}, units: { suite: 30, 'lane-jvm': 30 } }));
  return src;
}

/** @param {string} src @param {string[]} args @param {Record<string, string>} env @param {string} name @returns {Promise<string>} the run's report folder, moved to name */
function runTests(src, args, env, name) {
  const child = spawn('bash', ['rational-trains/ci/run-tests.sh', '--workspace', tmp('rt-2225-ws-'), ...args], { cwd: src, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let said = '';
  child.stdout.on('data', (d) => (said += d));
  child.stderr.on('data', (d) => (said += d));
  const limit = setTimeout(() => process.kill(-Number(child.pid), 'SIGKILL'), 240_000);
  return new Promise((resolve) =>
    child.on('close', () => {
      clearTimeout(limit);
      assert.ok(fs.existsSync(path.join(src, 'report/summary.json')), said);
      fs.renameSync(path.join(src, 'report'), path.join(src, name));
      resolve(path.join(src, name));
    })
  );
}

test('[2225-c7ae96] in a real coverage build, three parts of run-tests.sh merged give the verdict and counts of the same run in one piece, a failing test kept failing', async () => {
  const src = product();
  const rest = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(RUN_|VITEST_|NODE_TEST_CONTEXT$|NODE_OPTIONS$|NODE_V8_COVERAGE$|REPORTS_BUCKET$|BUILD_ID$|RT_GITHUB_ALERTS_TOKEN$|RT_PRODUCT_ROOT$)/.test(k)));
  const env = { ...rest, HOME: tmp('rt-2225-home-'), TMPDIR: tmp('rt-2225-tmp-'), REPORTS_BUCKET: `folder:${tmp('rt-2225-reports-')}`, RUN_APP_ENV_SECRET: 'none', RUN_SYSTEM_LANES: 'run', RUN_GATES: 'tests lanes', RUN_TEST_COMMAND: 'cmd:node suite.mjs', RUN_TEST_REPORT: 'none', RUN_TEST_LANES: 'lanes.json', VITEST_COVERAGE: '1', RUN_COMMIT: 'c0ffee1' };
  const single = await runTests(src, [], { ...env, RUN_DIR: 'run-2225-whole' }, 'report-whole');
  const parts = [];
  for (const k of [1, 2, 3]) parts.push(await runTests(src, ['--part', `${k}/3`], { ...env, RUN_DIR: `run-2225-${k}` }, `report-${k}`));
  const at = (/** @type {string} */ dir, /** @type {string} */ f) => fs.readFileSync(path.join(dir, f), 'utf8');
  for (const p of parts) assert.match(at(p, 'static.txt'), /^(the static stage runs in part \d\/3|[^]*the pass after the tests waits for the merge of the parts \(#2225\))\n$/, 'no part runs the pass after the tests');
  const merge = spawnSync(process.execPath, ['rational-trains/ci/merge-parts.mjs', ...parts, '--out', path.join(src, 'merged')], { cwd: src, encoding: 'utf8', env: { ...env, RUN_DIR: 'run-2225-merged' } });
  assert.equal(merge.status, 1, merge.stderr);
  const [whole, merged] = [single, path.join(src, 'merged')].map((d) => JSON.parse(at(d, 'summary.json')));
  const counted = (/** @type {any} */ s) => ({ verdict: s.verdict, failedGates: s.failedGates, tests: s.tests, reviewer: [s.reviewer.pass, s.reviewer.fail, s.reviewer.status], ci: [s.ci.pass, s.ci.fail, s.ci.status !== 0], lanes: s.productLanes.map((/** @type {any} */ l) => [l.name, l.pass, l.fail, l.status]), coverage: s.coverage, coverageBuild: s.coverageBuild, commit: s.commit });
  assert.deepEqual(counted(merged), counted(whole));
  assert.deepEqual([whole.verdict, whole.failedGates, whole.ci.fail], ['FAILED', ['ci'], 1], 'the one failing test fails both');
  assert.deepEqual(fs.readdirSync(path.join(src, 'merged/coverage')).filter((n) => n.endsWith('.lcov')).sort(), ['system-ci.lcov', 'system-reviewer.lcov']);
  assert.match(at(path.join(src, 'merged'), 'static.txt'), /the after-tests pass's exit status: 0\n$/);
});

// protects: [2467-7a7d74] runAfterTests reached in-process: the static pass after the tests run on the merged folder with the run's limits, its output and exit kept in static.txt
test('[2467-7a7d74] runAfterTests in-process: the pass after the tests runs on the merged folder, the run\'s RUN_STATIC_LIMIT_MS its limit, its output and exit appended to static.txt', () => {
  const names = ['RUN_STATIC_LIMIT_MS', 'RUN_IMPORT_ROOTS', 'RUN_PRODUCT_ADAPTER'];
  const kept = Object.fromEntries(names.map((k) => [k, process.env[k]]));
  const pass = (/** @type {Record<string, string>} */ env, /** @type {Record<string, any>} */ settings) => {
    const out = tmp('rt-2467-after-');
    write(path.join(out, 'static.txt'), 'the first pass\n');
    for (const k of names) delete process.env[k];
    Object.assign(process.env, env);
    try {
      runAfterTests(out, settings);
    } finally {
      for (const k of names) if (kept[k] === undefined) delete process.env[k];
      else process.env[k] = kept[k];
    }
    return fs.readFileSync(path.join(out, 'static.txt'), 'utf8');
  };
  const plain = pass({}, {});
  assert.match(plain, /^the first pass\n== static: limits /);
  assert.doesNotMatch(plain, /as set/);
  assert.match(plain, /== static: crapper +not applicable: no coverage on this run\n/);
  assert.match(plain, /the after-tests pass's exit status: 0\n$/);
  const limited = pass({ RUN_STATIC_LIMIT_MS: '5000', RUN_IMPORT_ROOTS: '', RUN_PRODUCT_ADAPTER: '' }, { RT_GATES: 'tests' });
  assert.match(limited, /a tool 5 s \(RT_STATIC_LIMIT_MS as set\)/);
  assert.match(limited, /the after-tests pass's exit status: 0\n$/);
});
