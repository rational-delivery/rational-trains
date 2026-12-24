// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { LIMIT_MS, MAX_LIMIT_MS, MAX_PLACES, limitOf, logLine, relTo, runStage, runTool, shape, tally } from '../static/run.mjs';
import {
  BASELINE_DIRS,
  baselineFile,
  brief,
  buildContext,
  changedFiles,
  fetchRun,
  fileOf,
  formatBaseline,
  listTools,
  logLines,
  missingOnly,
  parseBaseline,
  readBaseline,
  readContext,
  update,
  updateLines,
  verdict,
  withoutPlaces,
} from '../static/ratchet.mjs';
import { renderReport, summarise, summaryLines } from '../report.mjs';
import { staticRows } from '../../quality/testRuns.mjs';
import { staticInsertId, writeTestRun } from '../../quality/write-test-run.mjs';
import { writersColumns } from '../../quality/journal.mjs';
import { VIEWS } from '../../quality/journal-install.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { inApp } from '../../lib/product.mjs';
import { notHeld, readProduct } from './fixtures/product.mjs';

// The report's links here are the journal's bucket, wherever this run keeps its own report: rt#2495
delete process.env.REPORTS_BUCKET;

const here = path.dirname(fileURLToPath(import.meta.url));
const root = productRoot();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const STANDIN = path.join(here, 'fixtures/static-standin.mjs');
const RATCHET = path.join(systemRoot(), 'ci/static/ratchet.mjs');
/** The checkout's RT_GATES never reaches a fixture's tool: with the facts off every tool is gated (#878). */
const FIXTURE_GATES = { ...process.env, RT_PRODUCT_FACTS: 'off' };
const RUN = '2026-10-13T18-00-00Z_feat-670-static-stage_abc1234_0a1b2c';
const APPROVAL = 'https://github.com/example-owner/example-repo/issues/1704#issuecomment-4242';
const DECLARATIONS = ['FROM_APP', 'FROM_ROOT', 'FROM_SOURCES', 'FROM_PATH', 'SYSTEM_ONLY', 'REPORT_ONLY', 'NOT_LOCAL', 'AFTER_TESTS', 'LIMIT_MS'];
/** An adapter exports run(); a helper (edn.mjs, on-path.mjs) none, and none of an adapter's declarations either. */
const kindOf = (name, exported) => {
  if (typeof exported.run === 'function') return 'adapter';
  const declared = DECLARATIONS.filter((d) => d in exported);
  if (declared.length) throw new Error(`${name}.mjs declares ${declared.join(', ')} and exports no run(): a broken adapter, not a helper`);
  return 'helper';
};

const FINDINGS = [
  { rule: 'complexity', severity: 'warning', file: 'src/b.js', line: 3 },
  { rule: 'complexity', severity: 'warning', file: 'src/a.js', line: 10 },
  { rule: 'max-lines', severity: 'warning', file: 'src/big.js' },
  { rule: 'duplicated-lines', count: 40, file: 'src/a.js', line: 100 },
];
const FOUND = { version: '9.9.9', findings: FINDINGS, metrics: { 'duplication-pct': 3.25 } };

const made = [];
function scratch(prefix) {
  made.push(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  return made.at(-1);
}
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

// `tools` is { name: { baseline, behaviour, adapter } }; `adapter: false` leaves the tool without an adapter file.
function stage(tools) {
  const dir = scratch('static-');
  const staticDir = path.join(dir, 'static');
  const baselineDir = path.join(staticDir, 'baseline');
  const reportDir = path.join(dir, 'report');
  fs.mkdirSync(baselineDir, { recursive: true });
  fs.mkdirSync(reportDir);
  const baselineOf = (tool) => path.join(baselineDir, `${tool}.json`);
  const setBaseline = (tool, baseline) => fs.writeFileSync(baselineOf(tool), typeof baseline === 'string' ? baseline : `${JSON.stringify({ tool, ...baseline }, null, 2)}\n`);
  const setBehaviour = (tool, behaviour) => fs.writeFileSync(path.join(staticDir, `${tool}.behaviour.json`), JSON.stringify(behaviour));
  for (const [tool, { baseline, behaviour = FOUND, adapter = true }] of Object.entries(tools)) {
    if (adapter) fs.copyFileSync(STANDIN, path.join(staticDir, `${tool}.mjs`));
    setBehaviour(tool, behaviour);
    setBaseline(tool, baseline);
  }
  const log = [];
  return {
    dir,
    staticDir,
    baselineDir,
    reportDir,
    log,
    baselineOf,
    setBaseline,
    setBehaviour,
    run: (options = {}) => runStage({ root: dir, staticDir, baselineDir, reportDir, log: (line) => log.push(line), ...options }),
    judge: (changed = null) => verdict({ reportDir, baselineDir, changed }),
    result: (tool) => JSON.parse(fs.readFileSync(path.join(reportDir, 'static', `${tool}.json`), 'utf8')),
  };
}

function greenReport(dir) {
  const vitest = { numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, startTime: 1000, testResults: [{ name: '/app/apps/web/src/test/a.test.js', status: 'passed', startTime: 1000, endTime: 2000, assertionResults: [{ fullName: 'a', status: 'passed' }] }] };
  fs.writeFileSync(path.join(dir, 'vitest.json'), JSON.stringify(vitest));
  for (const name of ['lint', 'typecheck', 'reviewer', 'ci', 'services']) fs.writeFileSync(path.join(dir, `${name}.txt`), '');
  return { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', RUN_SECONDS: '100', RUN_BRANCH: 'feat/x', RUN_COMMIT: 'abc1234', RUN_DIR: RUN };
}

const until = async (check, what) => {
  for (let i = 0; i < 1500; i += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`never happened: ${what}`);
};
/** A promise that must settle: a stage that never returns fails its test in half a minute instead of holding the lane. */
const within = (promise, what, ms = 30_000) => {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`never settled: ${what}`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('the stage runs each tool that is not off through its adapter and writes its result', async () => {
  const s = stage({ standin: { baseline: { mode: 'report' } }, sleeper: { baseline: { mode: 'off' } } });
  const results = await s.run();
  assert.deepEqual(results.map((r) => [r.tool, r.status]), [['sleeper', 'off'], ['standin', 'ok']]);
  const loaded = (tool) => fs.existsSync(path.join(s.staticDir, `${tool}.loaded`));
  assert.deepEqual([loaded('standin'), loaded('sleeper')], [true, false]);

  const result = s.result('standin');
  assert.deepEqual(Object.keys(result), ['tool', 'mode', 'status', 'reason', 'version', 'seconds', 'total', 'rules', 'metrics', 'classes', 'config', 'scope']);
  assert.deepEqual([result.tool, result.mode, result.status, result.reason, result.version, result.total, result.classes, result.config, result.scope], ['standin', 'report', 'ok', null, '9.9.9', 43, [], null, { mode: 'full' }]);
  assert.ok(typeof result.seconds === 'number' && result.seconds >= 0);
  assert.deepEqual(result.rules, {
    complexity: { count: 2, severity: 'warning', places: ['src/a.js:10', 'src/b.js:3'] },
    'duplicated-lines': { count: 40, severity: null, places: ['src/a.js:100'] },
    'max-lines': { count: 1, severity: 'warning', places: ['src/big.js'] },
  });
  assert.deepEqual(result.metrics, { 'duplication-pct': 3.25 });
  assert.deepEqual(s.result('sleeper'), { tool: 'sleeper', mode: 'off', status: 'off', reason: null, version: null, seconds: null, total: null, rules: {}, metrics: {} });

  assert.match(s.log.find((line) => line.includes('standin')), /^== static: standin {4}ok +\d+\.\d s {2}43 findings in 3 rules, version 9\.9\.9$/);
  assert.equal(s.log.find((line) => line.includes('sleeper')), '== static: sleeper    off');
  assert.equal(LIMIT_MS, 120_000);

  assert.deepEqual(fs.readdirSync(path.join(s.reportDir, 'static')), ['sleeper.json', 'standin.json']);
  assert.deepEqual((await s.run({ only: ['sleeper'] })).map((r) => r.tool), ['sleeper']);
  assert.deepEqual(fs.readdirSync(path.join(s.reportDir, 'static')), ['sleeper.json']);
  assert.deepEqual([s.judge().tools.find((t) => t.tool === 'standin').state, s.judge().tools.find((t) => t.tool === 'standin').reason], ['did not run', 'the stage left no result for it']);

  const e = stage({ standin: { baseline: { mode: 'report' }, behaviour: { exec: [process.execPath, ['-e', 'process.stdout.write("7.0.0\\n"); process.exit(3)']] } } });
  await e.run();
  assert.deepEqual([e.result('standin').status, e.result('standin').version, e.result('standin').rules['exit-code']], ['ok', '7.0.0', { count: 3, severity: null, places: ['a/b.js'] }]);

  const l = stage({ standin: { baseline: { mode: 'report' }, behaviour: { ...FOUND, linger: true } } });
  await l.run();
  assert.deepEqual([l.result('standin').status, l.result('standin').reason, l.result('standin').total], ['ok', null, 43]);
});

test('an increase fails the run and names the rule, the two numbers and the places', async () => {
  const s = stage({ standin: { baseline: { mode: 'enforce', rules: { complexity: 1, 'max-lines': 1, 'duplicated-lines': 40 } } } });
  await s.run();

  const v = s.judge({ files: ['src/b.js', 'src/other.js'] });
  assert.equal(v.verdict, 'FAILED');
  assert.deepEqual(v.counts, { tools: 1, off: 0, ok: 1, didNotRun: 0, invalid: 0, increases: 1, lowerable: 0 });
  const [tool] = v.tools;
  assert.deepEqual([tool.state, tool.failed, tool.total, tool.held], ['ok', true, 43, { count: 43, baseline: 42, delta: 1 }]);
  assert.deepEqual(tool.increases.map((r) => [r.rule, r.count, r.baseline, r.delta, r.newPlaces]), [['complexity', 2, 1, 1, ['src/b.js:3']]]);
  const lines = logLines(v).join('\n');
  assert.match(lines, /^== static analysis: FAILED: 1 rule above the baseline, 1 ran$/m);
  assert.match(lines, /^!! standin · complexity: 2 findings, the baseline allows 1 \(\+1\)$/m);
  assert.match(lines, /^ {6}in the files this branch changed: src\/b\.js:3$/m);
  assert.doesNotMatch(lines, /src\/a\.js:10/);

  const unknown = logLines(s.judge(null)).join('\n');
  assert.match(unknown, /its places \(which of them are new is not known here: the changed files were not given\): src\/a\.js:10, src\/b\.js:3$/m);
  assert.match(logLines(s.judge({ files: ['docs/x.md'] })).join('\n'), /none of its places is in a file this branch changed; its places: src\/a\.js:10, src\/b\.js:3$/m);
  assert.equal(fileOf('apps/web/src/a.js:12'), 'apps/web/src/a.js');
  assert.equal(fileOf('apps/web/src/a.js:12:3'), 'apps/web/src/a.js');
  assert.equal(fileOf('apps/web/src/a.js'), 'apps/web/src/a.js');

  const env = greenReport(s.reportDir);
  const failed = summarise(s.reportDir, env, { baselineDir: s.baselineDir, changed: { files: ['src/b.js'] } });
  assert.equal(failed.verdict, 'FAILED');
  assert.equal(summarise(s.reportDir, env, { baselineDir: fs.mkdtempSync(path.join(s.dir, 'no-tool-')), changed: null }).verdict, 'PASSED', 'the same run with no tool is green: nothing else failed it');
  assert.equal(summarise(s.reportDir, env, { baselineDir: path.join(s.dir, 'no-such-folder'), changed: null }).verdict, 'FAILED');
  const html = renderReport(failed);
  assert.match(html, /<h2>Static analysis<\/h2>/);
  assert.match(html, /<code>standin · complexity<\/code> 2 found, the baseline allows 1 \(\+1\)<\/summary><pre>in the files this branch changed:\nsrc\/b\.js:3<\/pre>/);
  assert.match(html, /<td class="bad">above its baseline<\/td>/);
  assert.match(html, /<div class="tile bad"><div class="v">1 above baseline<\/div><div class="l">static analysis<\/div>/);
});

test('a decrease passes and says the baseline can be lowered, with the command', async () => {
  const s = stage({ standin: { baseline: { mode: 'enforce', rules: { complexity: 5, 'max-lines': 1, 'duplicated-lines': 40, 'gone-rule': 2 } } } });
  await s.run();
  const v = s.judge();
  assert.equal(v.verdict, 'PASSED');
  assert.deepEqual(v.tools[0].lowerable.map((r) => [r.rule, r.baseline, r.count]), [['complexity', 5, 2], ['gone-rule', 2, 0]]);
  assert.deepEqual(v.tools[0].held, { count: 43, baseline: 48, delta: -5 });
  assert.match(logLines(v).join('\n'), new RegExp(`^ {6}the baseline can be lowered \\(complexity 5 → 2, gone-rule 2 → 0\\): node ${systemPrefix()}ci/static/ratchet\\.mjs --update standin$`, 'm'));
  assert.match(logLines(v, { run: RUN }).join('\n'), new RegExp(`node ${systemPrefix()}ci/static/ratchet\\.mjs --update standin --run ${RUN}$`, 'm'));

  const env = greenReport(s.reportDir);
  const summary = summarise(s.reportDir, env, { baselineDir: s.baselineDir });
  assert.equal(summary.verdict, 'PASSED');
  assert.match(renderReport(summary), new RegExp(`the baseline can be lowered \\(complexity 5 → 2, gone-rule 2 → 0\\): <code>node ${systemPrefix()}ci/static/ratchet\\.mjs --update standin --run ${RUN}</code>`));
});

test('a rule missing from the baseline fails: its baseline is 0', async () => {
  const s = stage({ standin: { baseline: { mode: 'enforce', rules: { complexity: 2, 'duplicated-lines': 40 } } } });
  await s.run();
  const v = s.judge();
  assert.equal(v.verdict, 'FAILED');
  assert.deepEqual(v.tools[0].increases.map((r) => [r.rule, r.count, r.baseline]), [['max-lines', 1, 0]]);
  assert.match(logLines(v).join('\n'), /^!! standin · max-lines: 1 finding, the baseline allows 0 \(\+1\)$/m);
  s.setBaseline('standin', { mode: 'enforce' });
  assert.deepEqual(s.judge().tools[0].increases.map((r) => r.rule), ['complexity', 'duplicated-lines', 'max-lines']);
});

test('a tool that broke is "did not run", with the reason, and fails nothing', async () => {
  const enforced = { mode: 'enforce' };
  const s = stage({
    thrower: { baseline: enforced, behaviour: { throws: 'the OSV database could not be reached' } },
    exiter: { baseline: enforced, behaviour: { exit: 3 } },
    shapeless: { baseline: enforced, behaviour: { returns: { version: '1', findings: [{ severity: 'high' }] } } },
    nothing: { baseline: enforced, behaviour: { returns: null } },
    orphan: { baseline: enforced, adapter: false },
    nocmd: { baseline: enforced, behaviour: { exec: ['no-such-command-670', []] } },
  });
  await s.run();
  const reason = (tool) => [s.result(tool).status, s.result(tool).reason];
  assert.deepEqual(reason('thrower'), ['did not run', 'the OSV database could not be reached']);
  assert.equal(reason('exiter')[0], 'did not run');
  assert.match(reason('exiter')[1], /^it crashed \(exit 3\)/);
  assert.deepEqual(reason('shapeless'), ['did not run', 'finding 0 names no rule']);
  assert.deepEqual(reason('nothing'), ['did not run', 'the adapter returned nothing']);
  assert.deepEqual(reason('orphan'), ['did not run', `it has no adapter (${systemPrefix()}ci/static/orphan.mjs)`]);
  assert.deepEqual(reason('nocmd'), ['did not run', 'no-such-command-670 cannot be started (ENOENT)']);
  for (const tool of ['thrower', 'exiter', 'shapeless', 'nothing', 'orphan', 'nocmd']) assert.deepEqual([s.result(tool).total, s.result(tool).rules], [null, {}], tool);

  const v = s.judge();
  assert.equal(v.verdict, 'NOT MEASURED');
  assert.deepEqual([v.counts.didNotRun, v.counts.ok, v.counts.increases], [6, 0, 0]);
  assert.ok(v.tools.every((t) => t.state === 'did not run' && t.failed === false && t.total === null));
  const lines = logLines(v).join('\n');
  assert.match(lines, /^== static analysis: NOT MEASURED: 6 did not run \(enforced: exiter, nocmd, nothing, orphan, shapeless, thrower\)$/m);
  assert.match(lines, /^ {3}thrower {4}enforce {2}DID NOT RUN \(\d+\.\d s\) the OSV database could not be reached \(fails nothing\)$/m);

  const env = greenReport(s.reportDir);
  const summary = summarise(s.reportDir, env, { baselineDir: s.baselineDir });
  assert.equal(summary.verdict, 'PASSED');
  const html = renderReport(summary);
  assert.match(html, /<td class="bad">did not run: the OSV database could not be reached<\/td>/);
  assert.match(html, /<div class="tile warn"><div class="v">not measured: 6 did not run [^<]*<\/div><div class="l">static analysis<\/div>/);

  const none = stage({ standin: { baseline: enforced } });
  const empty = none.judge();
  assert.deepEqual([empty.verdict, empty.tools[0].state, empty.tools[0].reason], ['NOT MEASURED', 'did not run', 'the stage left no result for it']);
  fs.mkdirSync(path.join(none.reportDir, 'static'));
  fs.writeFileSync(path.join(none.reportDir, 'static', 'standin.json'), '{ "status": "ok", "rules": { "x": { "count": "many" } } }');
  assert.deepEqual([none.judge().verdict, none.judge().tools[0].reason], ['NOT MEASURED', 'its result has no whole count for rule "x"']);
  fs.writeFileSync(path.join(none.reportDir, 'static', 'standin.json'), 'not json');
  assert.match(none.judge().tools[0].reason, /^its result cannot be read/);
});

test('an enforced tool with no result fails a release run, and only a release run', async () => {
  const s = stage({ standin: { baseline: { mode: 'enforce' }, behaviour: { throws: 'the OSV database could not be reached' } } });
  await s.run();
  const judge = (release) => verdict({ reportDir: s.reportDir, baselineDir: s.baselineDir, release });
  const car = judge(false);
  assert.deepEqual([car.verdict, car.tools[0].state, car.tools[0].failed, car.tools[0].reason, car.counts.missing], ['NOT MEASURED', 'did not run', false, 'the OSV database could not be reached', undefined]);
  assert.match(logLines(car).join('\n'), /^ {3}standin {4}enforce {2}DID NOT RUN \(\d+\.\d s\) the OSV database could not be reached \(fails nothing\)$/m);

  const release = judge(true);
  const rule = "the OSV database could not be reached, and a release into main does not open without every enforced tool's result";
  assert.deepEqual([release.verdict, release.tools[0].state, release.tools[0].failed, release.tools[0].reason, release.counts.missing], ['FAILED', 'did not run', true, rule, 1]);
  const log = logLines(release).join('\n');
  assert.match(log, /^== static analysis: FAILED: 1 did not run \(1 enforced, which fails a release\)$/m);
  assert.ok(log.split('\n').some((l) => new RegExp(`^!! standin did not run \\(\\d+\\.\\d s\\): `).test(l) && l.endsWith(rule)), log);

  const env = greenReport(s.reportDir);
  const summary = summarise(s.reportDir, env, { baselineDir: s.baselineDir, changed: null, release: true });
  assert.deepEqual([summary.verdict, summary.onlyStaticFailed], ['FAILED', true]);
  const short = { ...summary, staticAnalysis: brief(summary.staticAnalysis) };
  const [kept] = short.staticAnalysis.tools;
  assert.deepEqual([kept.tool, kept.state, kept.failed, kept.reason, short.staticAnalysis.counts.missing], ['standin', 'did not run', true, rule, 1]);
  assert.ok(summaryLines(short).includes(`   STATIC standin did not run (which fails the run): ${rule}`));
  assert.deepEqual(missingOnly(short), [{ tool: 'standin', reason: rule }]);
  const html = renderReport(summary);
  assert.ok(html.includes(`<td class="bad">did not run, which fails the run: ${rule.replace("'", '&#39;')}</td>`));
  assert.match(html, /<div class="tile bad"><div class="v">1 enforced did not run at a release<\/div><div class="l">static analysis<\/div>/);
  const lintFailed = summarise(s.reportDir, { ...env, LINT_STATUS: '1' }, { baselineDir: s.baselineDir, changed: null, release: true });
  assert.deepEqual([lintFailed.verdict, lintFailed.onlyStaticFailed, missingOnly({ ...lintFailed, staticAnalysis: brief(lintFailed.staticAnalysis) })], ['FAILED', undefined, null]);
  const carRun = summarise(s.reportDir, env, { baselineDir: s.baselineDir, changed: null, release: false });
  assert.deepEqual([carRun.verdict, carRun.onlyStaticFailed], ['PASSED', undefined]);
  assert.ok(summaryLines({ ...carRun, staticAnalysis: brief(carRun.staticAnalysis) }).includes('   STATIC standin did not run (fails nothing): the OSV database could not be reached'));

  s.setBaseline('standin', { mode: 'report' });
  assert.deepEqual([judge(true).verdict, judge(true).tools[0].failed, judge(true).tools[0].reason], ['NOT MEASURED', false, 'the OSV database could not be reached']);
  s.setBaseline('standin', { mode: 'off' });
  assert.equal(judge(true).verdict, 'NOT MEASURED');
  s.setBaseline('standin', { mode: 'enforce' });
  fs.writeFileSync(path.join(s.reportDir, 'static', 'standin.json'), JSON.stringify({ status: 'not applicable', reason: 'the app does not install it' }));
  assert.deepEqual([judge(true).verdict, judge(true).tools[0].state, judge(true).tools[0].failed], ['NOT MEASURED', 'not applicable', false]);
});

test('a tool that runs out of time is killed with what it started, and is "did not run"', async () => {
  const s = stage({ hanger: { baseline: { mode: 'enforce' } } });
  const pidFile = path.join(s.dir, 'pid');
  s.setBehaviour('hanger', { hang: pidFile });
  let fire = null;
  let scheduled = null;
  const timers = {
    setTimeout: (fn, ms) => {
      fire = fn;
      scheduled = ms;
      return 1;
    },
    clearTimeout: () => {},
  };
  const stale = path.join(s.reportDir, 'static', 'hanger.json');
  fs.mkdirSync(path.dirname(stale));
  fs.writeFileSync(stale, JSON.stringify({ tool: 'hanger', mode: 'enforce', status: 'ok', rules: {}, total: 0 }));
  // Whatever this test started is stopped when it ends, pass or fail: a failure here must not leave a
  // process holding the lane open, or running on the machine.
  const running = new Set();
  let pid = null;
  try {
    const pending = s.run({ timers, running });
    await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').length > 0, 'the stand-in started its own process');
    pid = Number(fs.readFileSync(pidFile, 'utf8'));
    assert.ok(alive(pid));
    assert.equal(scheduled, 120_000);
    assert.equal(fs.existsSync(stale), false);
    assert.deepEqual([s.judge().tools[0].state, s.judge().tools[0].reason], ['did not run', 'the stage left no result for it']);
    fire();
    const [result] = await within(pending, 'the stage, once the limit struck');
    assert.deepEqual([result.status, result.reason, result.total], ['did not run', 'timed out after 120 s', null]);
    await until(() => !alive(pid), 'the process the tool started is gone');
    const v = s.judge();
    assert.deepEqual([v.verdict, v.tools[0].state, v.tools[0].failed], ['NOT MEASURED', 'did not run', false]);
    assert.match(logLine(result), /^== static: hanger {5}DID NOT RUN \(\d+\.\d s\) timed out after 120 s$/);
  } finally {
    for (const kill of running) kill();
    if (pid && alive(pid)) process.kill(pid, 'SIGKILL');
  }

  s.setBehaviour('hanger', { throws: 'boom' });
  assert.deepEqual(Object.keys(await runTool('hanger', { root: s.dir, staticDir: s.staticDir })).sort(), ['ok', 'reason', 'seconds']);
});

test("a tool's own LIMIT_MS is its limit alone, and one the stage cannot use is \"did not run\"", async () => {
  const s = stage({ slow: { baseline: { mode: 'report' } }, plain: { baseline: { mode: 'report' } }, broken: { baseline: { mode: 'report' } }, sleeper: { baseline: { mode: 'off' } } });
  const withLimit = (tool, value) => fs.writeFileSync(path.join(s.staticDir, `${tool}.mjs`), `${fs.readFileSync(STANDIN, 'utf8')}\nexport const LIMIT_MS = ${value};\n`);
  withLimit('slow', '240_000');
  withLimit('broken', '"240 s"');
  s.setBehaviour('slow', { hang: path.join(s.dir, 'slow.pid') });
  const scheduled = new Map();
  const fires = [];
  const timers = {
    setTimeout: (fn, ms) => {
      fires.push(fn);
      scheduled.set(fires.length, ms);
      return fires.length;
    },
    clearTimeout: () => {},
  };
  const running = new Set();
  try {
    const pending = s.run({ timers, running });
    await until(() => fs.existsSync(path.join(s.dir, 'slow.pid')) && fs.readFileSync(path.join(s.dir, 'slow.pid'), 'utf8').length > 0, 'the slow tool started its own process');
    // Two timers: slow's own 240 s, and plain's 120 s. broken never started, and off is not loaded.
    assert.deepEqual([...scheduled.values()].sort((a, b) => a - b), [120_000, 240_000]);
    fires[[...scheduled].find(([, ms]) => ms === 240_000)[0] - 1]();
    const results = await within(pending, "the stage, once slow's limit struck");
    const of = (tool) => results.find((r) => r.tool === tool);
    assert.deepEqual([of('slow').status, of('slow').reason], ['did not run', 'timed out after 240 s']);
    assert.equal(of('plain').status, 'ok');
    assert.equal(of('broken').status, 'did not run');
    assert.equal(of('broken').reason, `${systemPrefix()}ci/static/broken.mjs sets LIMIT_MS "240 s": a whole number of milliseconds, above 0 and at most ${MAX_LIMIT_MS}`);
    assert.equal(of('sleeper').status, 'off');
  } finally {
    for (const kill of running) kill();
  }

  assert.equal(await limitOf('plain', { staticDir: s.staticDir }), LIMIT_MS);
  assert.equal(await limitOf('nothing-here', { staticDir: s.staticDir, fallback: 7 }), 7);
  assert.equal(await limitOf('slow', { staticDir: s.staticDir }), 240_000);
  for (const [i, bad] of [String(MAX_LIMIT_MS + 1), '0', '1.5', '-1'].entries()) {
    withLimit(`bad${i}`, bad);
    await assert.rejects(limitOf(`bad${i}`, { staticDir: s.staticDir }), /sets LIMIT_MS/);
  }

  for (const tool of listTools(BASELINE_DIRS)) {
    const ms = await limitOf(tool);
    assert.ok(ms >= LIMIT_MS && ms <= MAX_LIMIT_MS, `${tool}'s limit ${ms} is not between ${LIMIT_MS} and ${MAX_LIMIT_MS}`);
  }
  const stageSeconds = Number(/^\[ "\$static_seconds" -lt (\d+) \] && static_seconds=\1$/m.exec(read(`${systemPrefix()}ci/run-tests.sh`))?.[1]);
  assert.ok(stageSeconds >= MAX_LIMIT_MS / 1000 + 20, `the stage's timeout (${stageSeconds} s) is not above the largest tool limit (${MAX_LIMIT_MS / 1000} s) with room`);
});

// protects: [2603-7421ef] a mode judged otherwise where the record names no policy: this file's fixtures name none, and read as before
test('a tool in report never fails', async () => {
  const s = stage({ standin: { baseline: { mode: 'report' } } });
  await s.run();
  const v = s.judge();
  assert.equal(v.verdict, 'PASSED');
  const [tool] = v.tools;
  assert.deepEqual([tool.state, tool.failed, tool.increases.length, tool.lowerable.length], ['ok', false, 0, 0]);
  assert.deepEqual(tool.rules.map((r) => [r.rule, r.count, r.baseline, r.held, r.change]), [
    ['complexity', 2, 0, false, 'increase'],
    ['duplicated-lines', 40, 0, false, 'increase'],
    ['max-lines', 1, 0, false, 'increase'],
  ]);
  assert.match(logLines(v).join('\n'), /^ {3}standin {4}report +\d+\.\d s +43 findings, baseline 0 \(\+43\), version 9\.9\.9$/m);
  s.setBaseline('standin', { mode: 'report', rules: { complexity: 1 } });
  assert.equal(s.judge().verdict, 'PASSED');
  assert.equal(summarise(s.reportDir, greenReport(s.reportDir), { baselineDir: s.baselineDir }).verdict, 'PASSED');
  s.setBaseline('standin', { mode: 'enforce', rules: { complexity: 1 } });
  assert.equal(s.judge().verdict, 'FAILED');
  s.setBaseline('standin', { mode: 'off', rules: { complexity: 1 } });
  assert.deepEqual([s.judge().verdict, s.judge().tools[0].state, s.judge().tools[0].total], ['NOT MEASURED', 'off', null]);
  assert.deepEqual(logLines(s.judge()), ['== static analysis: NOT MEASURED: every tool is off', '   standin    off']);
});

test("--update rewrites the tool's file, and lowers only", async () => {
  const baseline = { mode: 'enforce', note: 'kept as it is', rules: { 'max-lines': 1, complexity: 5, 'gone-rule': 2 }, reportOnly: { 'duplicated-lines': 'the ratchet holds lines elsewhere' } };
  const s = stage({ standin: { baseline }, other: { baseline: { mode: 'off', rules: { x: 9 } } } });
  await s.run();
  const otherBefore = fs.readFileSync(s.baselineOf('other'), 'utf8');

  const done = update({ reportDir: s.reportDir, baselineDir: s.baselineDir });
  assert.equal(done.ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(s.baselineOf('standin'), 'utf8')), { tool: 'standin', mode: 'enforce', note: 'kept as it is', rules: { complexity: 2, 'max-lines': 1 }, reportOnly: { 'duplicated-lines': 'the ratchet holds lines elsewhere' } });
  assert.equal(fs.readFileSync(s.baselineOf('standin'), 'utf8'), formatBaseline(readBaseline(s.baselineDir, 'standin')), 'written in the one format');
  assert.equal(fs.readFileSync(s.baselineOf('other'), 'utf8'), otherBefore, "another tool's file is not touched");
  const lines = updateLines(done).join('\n');
  assert.match(lines, /^ {3}standin: lowered complexity 5 → 2, gone-rule 2 → 0 \(\/.+\/static\/baseline\/standin\.json rewritten\)$/m);
  assert.match(lines, /^ {3}other: passed over: it is off/m);
  assert.equal(s.judge().verdict, 'PASSED');
  const again = update({ reportDir: s.reportDir, baselineDir: s.baselineDir, tools: ['standin'] });
  assert.deepEqual([again.ok, again.entries[0].wrote], [true, false]);
  assert.match(updateLines(again).join('\n'), /standin: nothing to lower$/);

  s.setBaseline('standin', { ...baseline, rules: { complexity: 1, 'max-lines': 4 } });
  const refused = update({ reportDir: s.reportDir, baselineDir: s.baselineDir, tools: ['standin'] });
  assert.equal(refused.ok, false);
  assert.deepEqual(readBaseline(s.baselineDir, 'standin').rules.complexity, 1);
  assert.deepEqual(readBaseline(s.baselineDir, 'standin').rules['max-lines'], 1, 'what could be lowered was lowered');
  assert.match(updateLines(refused).join('\n'), /^!! standin: NOT raised: complexity 1 → 2\. A new finding is fixed, not written into the baseline\./m);
  assert.equal(s.judge().verdict, 'FAILED');
  const raised = update({ reportDir: s.reportDir, baselineDir: s.baselineDir, tools: ['standin'], raise: true });
  assert.equal(raised.ok, true);
  assert.equal(readBaseline(s.baselineDir, 'standin').rules.complexity, 2);
  assert.match(updateLines(raised).join('\n'), /RAISED complexity 1 → 2/);
  assert.equal(s.judge().verdict, 'PASSED');

  const named = update({ reportDir: s.reportDir, baselineDir: s.baselineDir, tools: ['other', 'nobody'] });
  assert.equal(named.ok, false);
  assert.match(updateLines(named).join('\n'), /^!! other: not updated: it is off/m);
  assert.match(updateLines(named).join('\n'), /^!! nobody: not updated: no baseline file for it/m);

  s.setBaseline('standin', { mode: 'report' });
  const cli = (...args) => spawnSync(process.execPath, [RATCHET, '--update', 'standin', '--report', s.reportDir, '--baseline', s.baselineDir, ...args], { encoding: 'utf8', env: FIXTURE_GATES });
  const first = cli();
  assert.equal(first.status, 1);
  assert.match(first.stdout, /NOT raised: complexity 0 → 2, duplicated-lines 0 → 40, max-lines 0 → 1/);
  assert.deepEqual({ ...readBaseline(s.baselineDir, 'standin').rules }, {}, 'nothing was written');
  const refusedRaise = cli('--raise');
  assert.equal(refusedRaise.status, 1);
  assert.match(refusedRaise.stderr, /^!! not updated: --raise needs --approved <link>, the link to the CEO's comment approving the raise on an issue, PR or Discussion of https:\/\/github\.com\/example-owner\/example-repo \(#1704\)$/m);
  assert.equal(cli('--raise', '--approved', 'https://github.com/someone-else/repo/issues/1#issuecomment-1').status, 1, "another repository's comment approves nothing");
  assert.equal(cli('--raise', '--approved', 'https://github.com/example-owner/example-repo/issues/1704').status, 1, 'an issue is not a comment');
  assert.deepEqual({ ...readBaseline(s.baselineDir, 'standin').rules }, {}, 'nothing was written');
  assert.equal(cli('--approved', APPROVAL).status, 2, 'lowering needs no approval, so --approved alone is a mistake');
  const written = cli('--raise', '--approved', APPROVAL);
  assert.equal(written.status, 0);
  assert.match(written.stdout, new RegExp(`^Ratchet-Raise-Approved: ${APPROVAL.replace(/[.?#/]/g, '\\$&')}$`, 'm'));
  assert.deepEqual({ ...readBaseline(s.baselineDir, 'standin').rules }, { complexity: 2, 'duplicated-lines': 40, 'max-lines': 1 });
  assert.equal(readBaseline(s.baselineDir, 'standin').mode, 'report', 'the mode is switched by hand, never by --update');
  assert.equal(spawnSync(process.execPath, [RATCHET, '--nonsense'], { encoding: 'utf8' }).status, 2);

  const calls = [];
  const dir = fetchRun(RUN, { exec: (cmd, args) => calls.push([cmd, ...args]), tmp: scratch('static-fetch-') });
  assert.deepEqual(calls, [['gcloud', 'storage', 'cp', '--recursive', `gs://example-project-test-reports/${RUN}/static`, dir]]);
  assert.throws(() => fetchRun('a run; rm -rf x', { exec: () => assert.fail('not reached') }), /is not a run's folder name/);
});

test('a baseline file that cannot be read fails the run', async () => {
  const bad = (text, pattern) => assert.throws(() => parseBaseline(typeof text === 'string' ? text : JSON.stringify(text), 'standin'), pattern);
  bad('{ "tool": "standin", "mode": "enforce", }', /not JSON/);
  bad('[]', /not a JSON object/);
  bad({ tool: 'standin', mode: 'enforce', rule: {} }, /unknown key "rule"/);
  bad({ tool: 'other', mode: 'enforce' }, /"tool" is "other", and the file is standin\.json/);
  bad({ tool: 'standin' }, /"mode" is undefined: it is one of off, report, enforce/);
  bad({ tool: 'standin', mode: 'on' }, /"mode" is "on"/);
  bad({ tool: 'standin', mode: 'enforce', rules: { complexity: '3' } }, /rule "complexity" has "3": a baseline is a whole number/);
  bad({ tool: 'standin', mode: 'enforce', rules: { complexity: -1 } }, /whole number, 0 or more/);
  bad({ tool: 'standin', mode: 'enforce', rules: { complexity: 1.5 } }, /whole number/);
  bad({ tool: 'standin', mode: 'enforce', rules: [] }, /"rules" is not an object/);
  bad({ tool: 'standin', mode: 'enforce', reportOnly: { clones: '' } }, /"reportOnly" rule "clones" has no reason/);
  bad({ tool: 'standin', mode: 'enforce', reportOnly: { clones: true } }, /has no reason/);
  bad({ tool: 'standin', mode: 'enforce', rules: { clones: 1 }, reportOnly: { clones: 'why' } }, /under both "rules" and "reportOnly"/);
  assert.throws(() => parseBaseline('{}', 'Stand In'), /is not a tool's name/);
  const good = parseBaseline(JSON.stringify({ tool: 'standin', mode: 'off' }), 'standin');
  assert.deepEqual([good.mode, good.note, { ...good.rules }, { ...good.reportOnly }], ['off', null, {}, {}]);

  const s = stage({ standin: { baseline: '{ "tool": "standin", "mode": "enforce", "rules": { "complexity": 2, } }' }, fine: { baseline: { mode: 'off' } } });
  const [, result] = await s.run();
  assert.equal(result.status, 'did not run');
  assert.match(result.reason, /^its baseline cannot be read: standin\.json: not JSON/);
  const v = s.judge();
  assert.equal(v.verdict, 'FAILED');
  assert.deepEqual([v.counts.invalid, v.tools.find((t) => t.tool === 'standin').state, v.tools.find((t) => t.tool === 'standin').failed], [1, 'invalid', true]);
  assert.match(logLines(v).join('\n'), /^!! standin: its baseline cannot be read, which fails the run: standin\.json: not JSON/m);
  const env = greenReport(s.reportDir);
  const summary = summarise(s.reportDir, env, { baselineDir: s.baselineDir });
  assert.equal(summary.verdict, 'FAILED');
  assert.match(renderReport(summary), /<td class="bad">baseline unreadable, which fails the run: standin\.json: not JSON/);
  assert.equal(update({ reportDir: s.reportDir, baselineDir: s.baselineDir }).ok, false);
});

test('a reportOnly rule is counted and never held', async () => {
  const s = stage({ standin: { baseline: { mode: 'enforce', rules: { complexity: 2, 'max-lines': 1 }, reportOnly: { 'duplicated-lines': 'reported for the scorecard; the ratchet holds clones' } } } });
  await s.run();
  const v = s.judge();
  assert.equal(v.verdict, 'PASSED');
  const row = v.tools[0].rules.find((r) => r.rule === 'duplicated-lines');
  assert.deepEqual([row.count, row.baseline, row.delta, row.held, row.change, row.why], [40, null, null, false, 'reported', 'reported for the scorecard; the ratchet holds clones']);
  assert.deepEqual([v.tools[0].total, v.tools[0].held], [43, { count: 3, baseline: 3, delta: 0 }]);
  update({ reportDir: s.reportDir, baselineDir: s.baselineDir, raise: true });
  assert.deepEqual({ ...readBaseline(s.baselineDir, 'standin').rules }, { complexity: 2, 'max-lines': 1 });
  assert.match(renderReport(summarise(s.reportDir, greenReport(s.reportDir), { baselineDir: s.baselineDir })), /<code>duplicated-lines<\/code><\/td><td><\/td><td class="n">40<\/td><td class="n">not held<\/td>/);
});

test('a rule named like an object member is held like any other', async () => {
  const findings = ['constructor', 'toString', '__proto__', 'hasOwnProperty'].map((rule) => ({ rule, file: 'src/a.js', line: 1 }));
  const s = stage({ standin: { baseline: { mode: 'enforce' }, behaviour: { version: '1', findings } } });
  await s.run();
  assert.deepEqual(Object.keys(s.result('standin').rules), ['__proto__', 'constructor', 'hasOwnProperty', 'toString']);
  assert.equal(Object.hasOwn(tally(findings).rules, '__proto__'), true);
  const v = s.judge();
  assert.equal(v.verdict, 'FAILED');
  assert.deepEqual(v.tools[0].increases.map((r) => [r.rule, r.count, r.baseline]), [['__proto__', 1, 0], ['constructor', 1, 0], ['hasOwnProperty', 1, 0], ['toString', 1, 0]]);
  assert.equal(update({ reportDir: s.reportDir, baselineDir: s.baselineDir, raise: true }).ok, true);
  assert.deepEqual(Object.keys(readBaseline(s.baselineDir, 'standin').rules), ['__proto__', 'constructor', 'hasOwnProperty', 'toString']);
  assert.equal(s.judge().verdict, 'PASSED');
  assert.deepEqual(s.judge().tools[0].held, { count: 4, baseline: 4, delta: 0 });
});

test('findings are counted exactly, or refused', () => {
  const at = path.join(root, 'apps/web/src');
  const counted = tally(
    [
      { rule: 'r', file: path.join(at, 'b.js'), line: 2 },
      { rule: 'r', file: path.join(at, 'a.js'), line: 30 },
      { rule: 'r', file: path.join(at, 'a.js'), line: 4, severity: 'error' },
      { rule: ' lines ', count: 12, file: './apps/web/src/a.js' },
      { rule: 'lines', count: 0 },
      { rule: 'nowhere' },
    ],
    { root }
  );
  assert.deepEqual(counted, {
    rules: {
      lines: { count: 12, severity: null, places: ['apps/web/src/a.js'] },
      nowhere: { count: 1, severity: null, places: [] },
      r: { count: 3, severity: 'error', places: ['apps/web/src/a.js:4', 'apps/web/src/a.js:30', 'apps/web/src/b.js:2'] },
    },
    total: 16,
  });
  assert.equal(relTo('/app', '/app/apps/web/src/a.js'), 'apps/web/src/a.js');
  assert.equal(relTo('/app', '/elsewhere/a.js'), '/elsewhere/a.js');
  assert.deepEqual(tally([]), { rules: {}, total: 0 });
  const many = tally(Array.from({ length: MAX_PLACES + 7 }, (_, i) => ({ rule: 'big', file: 'a.js', line: i + 1 })));
  assert.deepEqual([many.rules.big.count, many.rules.big.places.length, many.rules.big.placesCut], [MAX_PLACES + 7, MAX_PLACES, 7]);
  for (const [bad, pattern] of [
    [undefined, /no findings array/],
    [{}, /no findings array/],
    [[null], /finding 0 is not an object/],
    [[{ rule: '' }], /finding 0 names no rule/],
    [[{ rule: 'r' }, { file: 'a.js' }], /finding 1 names no rule/],
    [[{ rule: 'r', count: -1 }], /count -1: a whole number/],
    [[{ rule: 'r', count: 1.5 }], /a whole number/],
    [[{ rule: 'r', count: '3' }], /a whole number/],
  ]) {
    assert.throws(() => tally(bad), pattern);
  }
  assert.deepEqual(shape({ version: 3, findings: [], metrics: { pct: 1.5 } }), { version: '3', rules: {}, total: 0, metrics: { pct: 1.5 } });
  assert.equal(shape({ findings: [] }).version, null);
  assert.throws(() => shape({ findings: [], metrics: { pct: 'high' } }), /metric "pct" is "high": a number/);
  assert.throws(() => shape(null), /returned nothing/);
});

// protects: [2495-18854b] the ci lane passes wherever the run keeps its report
test('the report page has a Static analysis section, and the summary a short entry per tool', async () => {
  const hostile = [{ rule: '<img src=x onerror=alert(1)>', severity: '<b>high</b>', file: 'src/<i>.js', line: 1 }, ...FINDINGS];
  const s = stage({
    standin: { baseline: { mode: 'enforce', rules: { complexity: 2, 'max-lines': 1, 'duplicated-lines': 40 } }, behaviour: { version: '<9>', findings: hostile, metrics: { 'duplication-pct': 3.25 } } },
    broken: { baseline: { mode: 'report' }, behaviour: { throws: '<script>alert(1)</script>' } },
    sleeper: { baseline: { mode: 'off' } },
  });
  await s.run();
  const env = greenReport(s.reportDir);
  const summary = summarise(s.reportDir, env, { baselineDir: s.baselineDir, changed: { files: ['src/<i>.js'] } });
  const html = renderReport(summary);
  assert.doesNotMatch(html, /<img src=x|<script>alert|<b>high<\/b>|<i>\.js|<9>/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /did not run: &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /<tr><td><code>standin<\/code><\/td><td>enforce<\/td><td class="bad">above its baseline<\/td><td class="n">\d+\.\d s<\/td><td class="n">44<\/td><td class="n">43<\/td><td class="n bad">\+1<\/td><td>&lt;9&gt;<\/td><\/tr>/);
  assert.match(html, /<tr><td><code>sleeper<\/code><\/td><td>off<\/td><td>off<\/td><td class="n">–<\/td><td class="n">–<\/td><td class="n">–<\/td><td class="n">–<\/td><td><\/td><\/tr>/);
  assert.match(html, /<details><summary><code>standin<\/code>: 4 rules · duplication-pct 3\.25<\/summary>/);
  assert.match(html, /<tr><td><code>complexity<\/code><\/td><td>warning<\/td><td class="n">2<\/td><td class="n">2<\/td><td class="n">0<\/td><\/tr>/);
  assert.match(html, new RegExp(`example-project-test-reports/${RUN}/static\\.txt`));
  assert.match(html, new RegExp(`example-project-test-reports/${RUN}/static-verdict\\.json`));

  const short = brief(summary.staticAnalysis);
  assert.deepEqual([short.verdict, short.line, short.counts.tools], ['FAILED', '1 rule above the baseline, 1 did not run, 1 ran, 1 off', 3]);
  assert.deepEqual(short.tools.find((t) => t.tool === 'standin').increases, [{ rule: '<img src=x onerror=alert(1)>', count: 1, baseline: 0 }]);
  assert.deepEqual(Object.keys(short.tools[0]), ['tool', 'mode', 'state', 'reason', 'failed', 'version', 'seconds', 'total', 'baseline', 'delta', 'increases', 'lowerable']);
  assert.doesNotMatch(JSON.stringify(short), /src\//);
  assert.doesNotMatch(JSON.stringify(withoutPlaces(summary.staticAnalysis)), /places|src\//i);
  assert.equal(withoutPlaces(summary.staticAnalysis).tools.find((t) => t.tool === 'standin').rules.length, 4);

  assert.match(renderReport({ ...summary, staticAnalysis: undefined }), /<div class="v">not on this branch<\/div><div class="l">static analysis<\/div>/);

  const real = scratch('static-real-');
  execFileSync(process.execPath, [path.join(systemRoot(), 'ci/report.mjs'), real], { env: { ...process.env, ...greenReport(real) }, stdio: 'ignore' });
  assert.equal(fs.readFileSync(path.join(real, 'status'), 'utf8').trim(), '0');
  const written = JSON.parse(fs.readFileSync(path.join(real, 'summary.json'), 'utf8'));
  assert.equal(written.staticAnalysis.verdict, 'NOT MEASURED', 'no result was left for any listed tool');
  assert.deepEqual(written.staticAnalysis.tools.map((t) => t.tool), listTools());
  const stored = JSON.parse(fs.readFileSync(path.join(real, 'static-verdict.json'), 'utf8'));
  assert.deepEqual(stored.tools.map((t) => t.tool), listTools());
});

test("a run's static_findings rows, and a write that fails", async () => {
  const s = stage({
    standin: { baseline: { mode: 'enforce', rules: { complexity: 1, 'max-lines': 1 }, reportOnly: { 'duplicated-lines': 'held elsewhere' } } },
    broken: { baseline: { mode: 'enforce' }, behaviour: { throws: 'no network' } },
    sleeper: { baseline: { mode: 'off' } },
  });
  await s.run();
  const env = greenReport(s.reportDir);
  const summary = summarise(s.reportDir, env, { baselineDir: s.baselineDir });
  const rows = staticRows(withoutPlaces(summary.staticAnalysis), { runId: RUN, commit: 'abc1234', branch: 'feat/x' }, { recordedAt: '2026-10-13T18:05:00.000Z' });
  const key = (r) => `${r.tool}/${r.kind}/${r.rule}`;
  assert.deepEqual(rows.map(key), ['broken/tool/(tool)', 'sleeper/tool/(tool)', 'standin/tool/(tool)', 'standin/rule/complexity', 'standin/rule/duplicated-lines', 'standin/rule/max-lines', 'standin/metric/duplication-pct']);
  const by = Object.fromEntries(rows.map((r) => [key(r), r]));
  const pick = (r, ...names) => names.map((n) => r[n]);
  assert.deepEqual(pick(by['standin/tool/(tool)'], 'mode', 'status', 'version', 'count', 'baseline', 'failed', 'held', 'change', 'value'), ['enforce', 'ok', '9.9.9', 43, 2, true, null, null, null]);
  assert.deepEqual(pick(by['standin/rule/complexity'], 'severity', 'count', 'baseline', 'held', 'change', 'failed'), ['warning', 2, 1, true, 'increase', true]);
  assert.deepEqual(pick(by['standin/rule/max-lines'], 'count', 'baseline', 'held', 'change', 'failed'), [1, 1, true, 'same', false]);
  assert.deepEqual(pick(by['standin/rule/duplicated-lines'], 'count', 'baseline', 'held', 'change', 'failed'), [40, null, false, 'reported', false]);
  assert.deepEqual(pick(by['standin/metric/duplication-pct'], 'count', 'value'), [null, 3.25]);
  assert.deepEqual(pick(by['broken/tool/(tool)'], 'mode', 'status', 'reason', 'count', 'baseline', 'failed'), ['enforce', 'did not run', 'no network', null, null, false]);
  assert.deepEqual(pick(by['sleeper/tool/(tool)'], 'mode', 'status', 'reason', 'count', 'seconds', 'failed'), ['off', 'off', null, null, null, false]);
  for (const row of rows) {
    assert.deepEqual(pick(row, 'run_id', 'recorded_at', 'source', 'started_at', 'commit', 'branch'), [RUN, '2026-10-13T18:05:00.000Z', 'build', '2026-10-13T18:00:00Z', 'abc1234', 'feat/x']);
  }
  assert.doesNotMatch(JSON.stringify(rows), /src\//, 'no place and no path goes into the store');
  assert.deepEqual(staticRows(null, { runId: RUN }), []);

  const schema = JSON.parse(read(`${systemPrefix()}quality/schema/static_findings.json`));
  for (const row of rows) assert.deepEqual(Object.keys(row).sort(), writersColumns(schema).sort());
  const required = schema.filter((c) => c.mode === 'REQUIRED').map((c) => c.name);
  assert.deepEqual(required, ['run_id', 'tool', 'kind', 'rule', 'recorded_at', 'source', 'status']);
  for (const row of rows) for (const name of required) assert.ok(row[name] !== null && row[name] !== undefined, `${key(row)} has no ${name}`);
  for (const name of ['run_id', 'commit', 'branch', 'tool', 'rule', 'severity', 'count', 'baseline', 'status']) assert.ok(schema.some((c) => c.name === name), name);
  const setup = read(`${systemPrefix()}quality/setup.sh`);
  assert.match(setup, /^table static_findings started_at tool,rule "/m);
  assert.ok(VIEWS.includes('static_findings_latest'));
  assert.match(read(`${systemPrefix()}quality/views/static_findings_latest.sql`), /CREATE OR REPLACE VIEW `\{\{project\}\}\.\{\{dataset\}\}\.static_findings_latest`[\s\S]*PARTITION BY COALESCE\(repo, '\{\{repo\}\}'\), run_id, tool, kind, rule ORDER BY recorded_at DESC[\s\S]*FROM `\{\{project\}\}\.\{\{dataset\}\}\.static_findings`/);

  fs.writeFileSync(path.join(s.reportDir, 'summary.json'), JSON.stringify({ verdict: 'PASSED', run: RUN, commit: 'abc1234', branch: 'feat/x', tests: {}, files: {}, vitest: { wroteReport: true } }));
  fs.writeFileSync(path.join(s.reportDir, 'static-verdict.json'), JSON.stringify(withoutPlaces(summary.staticAnalysis)));
  const sent = [];
  // A deployment named in the checkout's rational-trains.env (a worktree reads the primary's) reads each table's schema first (#94).
  const tableRead = { ok: true, text: async () => JSON.stringify({ schema: { fields: [{ name: 'repo' }, { name: 'rt_version' }] } }) };
  const fine = await writeTestRun({ report: s.reportDir, run: RUN }, {
    token: 't',
    fetchImpl: async (url, init) => {
      if (!init?.method) return tableRead;
      const body = JSON.parse(init.body);
      sent.push([url.split('/tables/')[1], body.rows.length, body.rows.map((r) => r.insertId)]);
      return { ok: true, text: async () => '{}' };
    },
  });
  assert.deepEqual(fine, { ok: true, runs: 1, files: 1, coverage: 0, static: 7, runId: RUN });
  assert.deepEqual(sent.map((c) => c.slice(0, 2)), [['test_runs/insertAll', 1], ['test_files/insertAll', 1], ['static_findings/insertAll', 7]]);
  assert.equal(new Set(sent[2][2]).size, 7);
  assert.deepEqual(sent[2][2], rows.map((row) => staticInsertId({ ...row, recorded_at: 'another moment' })));
  const long = { ...rows[3], run_id: `2026-10-13T18-00-00Z_${'feat-672-semgrep-security-scan-offline-with-the-open-rules'.padEnd(100, 'x')}_abc1234_0a1b2c`, rule: 'javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp' };
  assert.ok(`${long.run_id}:${long.tool}:${long.kind}:${long.rule}:${long.source}`.length > 128);
  assert.equal(staticInsertId(long).length, 64);
  assert.notEqual(staticInsertId(long), staticInsertId({ ...long, rule: `${long.rule}2` }));

  const missing = await writeTestRun({ report: s.reportDir, run: RUN }, {
    token: 't',
    fetchImpl: async (url, init) => (!init?.method ? tableRead : url.includes('/static_findings/') ?{ ok: false, status: 404, text: async () => 'Not found: Table example-project:example_dataset.static_findings' } : { ok: true, text: async () => '{}' }),
  });
  assert.deepEqual([missing.ok, missing.runs, missing.files, missing.static], [true, 1, 1, 0]);
  assert.match(missing.staticError, /static_findings: 404 Not found/);
  const cli = spawnSync(process.execPath, [path.join(systemRoot(), 'quality/write-test-run.mjs'), '--report', path.join(s.dir, 'no-report'), '--run', RUN], { encoding: 'utf8' });
  assert.equal(cli.status, 0);
  assert.match(cli.stdout, /== quality data: not written \(.*summary\.json.*\); the run's verdict is unaffected/);
  assert.match(read(`${systemPrefix()}quality/write-test-run.mjs`), /the static-analysis rows were not written \(\$\{result\.staticError\}\); the run's verdict is unaffected/);
  assert.match(read(`${systemPrefix()}ci/run-tests.sh`), /node \$rt\/quality\/write-test-run\.mjs --report "\$src\/report" --run "\$\{RUN_DIR\}" --uploaded "\$uploaded"( --inbox "\$\{RUN_INBOX:-\}")? \|\| true/);
});

test('the files a branch changed, for naming where an increase is', () => {
  const repo = scratch('static-git-');
  const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(['init', '-q', '-b', 'main']);
  for (const name of ['kept.js', 'edited.js', 'removed.js', 'staged.js']) fs.writeFileSync(path.join(repo, name), `// ${name}\n`);
  fs.writeFileSync(path.join(repo, '.gitignore'), 'ignored.js\n');
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'base']);
  const mergeBase = git(['rev-parse', 'HEAD']).trim();
  fs.writeFileSync(path.join(repo, 'committed.js'), '// new\n');
  git(['add', 'committed.js']);
  git(['commit', '-q', '-m', 'car']);
  fs.writeFileSync(path.join(repo, 'edited.js'), '// edited, not committed\n');
  fs.writeFileSync(path.join(repo, 'staged.js'), '// staged\n');
  git(['add', 'staged.js']);
  fs.rmSync(path.join(repo, 'removed.js'));
  fs.writeFileSync(path.join(repo, 'untracked name.js'), '// untracked\n');
  fs.writeFileSync(path.join(repo, 'ignored.js'), '// ignored\n');
  assert.deepEqual(changedFiles({ mergeBase, git }), ['committed.js', 'edited.js', 'staged.js', 'untracked name.js']);

  const context = buildContext({ flagContext: { base: { ref: 'origin/train/0.5.16', mergeBase } }, git });
  assert.deepEqual([context.version, context.base, context.files.length], [1, { ref: 'origin/train/0.5.16', mergeBase }, 4]);
  assert.deepEqual(context.removed, ['removed.js']);
  assert.deepEqual(buildContext({ flagContext: { base: { error: 'no base to compare with' } }, git }), { version: 1, error: 'no merge base to compare with (no base to compare with)' });
  assert.deepEqual(buildContext({ flagContext: null, git }), { version: 1, error: 'no merge base to compare with' });
  assert.match(buildContext({ flagContext: { base: { mergeBase: 'not-a-commit' } }, git }).error, /\S/);

  const tree = scratch('static-tree-');
  assert.equal(readContext(tree), null);
  fs.mkdirSync(path.join(tree, systemPrefix(), 'ci'), { recursive: true });
  fs.writeFileSync(path.join(tree, systemPrefix(), 'ci/static-context.json'), JSON.stringify(context));
  assert.deepEqual(readContext(tree).files, ['committed.js', 'edited.js', 'staged.js', 'untracked name.js']);
  fs.writeFileSync(path.join(tree, systemPrefix(), 'ci/static-context.json'), JSON.stringify({ version: 1, error: 'x' }));
  assert.equal(readContext(tree), null);

  const wrapper = read(`${systemPrefix()}ci/cloud-test.sh`);
  assert.match(wrapper, /node \$rt\/ci\/static\/ratchet\.mjs --changed --flag-context "\$tmp\/extra\/\$rt\/ci\/flag-context\.json" --out "\$tmp\/extra\/\$rt\/ci\/static-context\.json" \|\|\n\s+echo "== WARNING/);
  assert.ok(wrapper.indexOf('$rt/ci/flag-context.mjs --out') < wrapper.indexOf('ratchet.mjs --changed'), 'after the flag context it reads');
  assert.match(readProduct('.gitignore'), /^rational-trains\/ci\/static-context\.json$/m);
  assert.match(readProduct('.gitignore'), /^\/report\/$/m);
});

test('the tree: one file per tool and no shared list, the stage beside Vitest, every tool pinned', async () => {
  const tools = listTools();
  for (const tool of ['crapper', 'deps', 'gitleaks', 'jscpd', 'mutator', 'osv', 'rt-jscpd', 'rt-max-lines', 'rt-tsc']) assert.ok(tools.includes(tool), `${tool} has no baseline file`);
  const index = read('docs/designs/static-analysis.md');
  for (const tool of tools) {
    const baseline = readBaseline(BASELINE_DIRS, tool);
    assert.equal(baseline.tool, tool);
    assert.ok(fs.existsSync(path.join(systemRoot(), 'ci/static', `${tool}.mjs`)), `rational-trains/ci/static/${tool}.mjs is missing`);
    assert.equal(typeof (await import(`../static/${tool}.mjs`)).run, 'function', `rational-trains/ci/static/${tool}.mjs exports no run()`);
    assert.ok(fs.existsSync(path.join(root, 'docs/designs/static-analysis', `${tool}.md`)), `docs/designs/static-analysis/${tool}.md is missing`);
    assert.ok(index.includes(`(static-analysis/${tool}.md)`), `static-analysis.md does not link ${tool}'s page`);
    assert.equal(fs.readFileSync(baselineFile(BASELINE_DIRS, tool), 'utf8'), formatBaseline(baseline), `${tool}.json is not in the format --update writes`);
  }
  const modules = fs.readdirSync(path.join(systemRoot(), 'ci/static')).filter((f) => f.endsWith('.mjs')).map((f) => f.replace(/\.mjs$/, '')).sort();
  for (const tool of tools) assert.ok(modules.includes(tool), tool);
  assert.equal(kindOf('t', { run() {}, FROM_PATH: ['t'] }), 'adapter');
  assert.equal(kindOf('on-path', { onPath() {} }), 'helper', "#745's on-path.mjs: one function, no declaration");
  assert.throws(() => kindOf('t', { FROM_PATH: ['t'] }), /declares FROM_PATH and exports no run\(\)/);
  const helpers = [];
  for (const name of modules.filter((m) => !['comment-only', 'local', 'ratchet', 'run'].includes(m))) {
    if (kindOf(name, await import(`../static/${name}.mjs`)) === 'adapter') {
      assert.ok(index.includes(`(static-analysis/${name}.md)`), `static-analysis.md does not link ${name}'s page`);
    } else {
      assert.ok(!tools.includes(name), `${name} has a baseline, and its module is no adapter`);
      helpers.push(name);
    }
  }
  for (const name of ['edn', 'on-path']) assert.equal(helpers.includes(name), modules.includes(name), `${name}.mjs is a helper of the adapters, never a tool`);
  for (const file of [`${systemPrefix()}ci/static/run.mjs`, `${systemPrefix()}ci/static/ratchet.mjs`, `${systemPrefix()}ci/static/local.mjs`, `${systemPrefix()}ci/report.mjs`, `${systemPrefix()}ci/run-tests.sh`, `${systemPrefix()}quality/write-test-run.mjs`, `${systemPrefix()}quality/testRuns.mjs`]) {
    for (const tool of tools) assert.doesNotMatch(read(file).replace(/^\s*(\/\/|#).*$/gm, ''), new RegExp(`['"\`]${tool}['"\`]`), `${file} names the tool ${tool} in its code`);
  }

  const run = read(`${systemPrefix()}ci/run-tests.sh`);
  const at = (text) => {
    const i = run.indexOf(text);
    assert.ok(i >= 0, `rational-trains/ci/run-tests.sh has no "${text}"`);
    return i;
  };
  assert.match(run, /^\(\n {2}(?:RT_GITHUB_ALERTS_TOKEN=\$\{alerts_token:-\} )?RT_STATIC_LIMIT_MS=\$\{RUN_STATIC_LIMIT_MS:-\} RT_IMPORT_ROOTS=\$\{RUN_IMPORT_ROOTS:-\} (?:RT_PRODUCT_ADAPTER=\$\{RUN_PRODUCT_ADAPTER:-\} )?(?:RT_GATES=\$\{RUN_GATES:-\} )?timeout -k 10 "\$static_seconds" node \$rt\/ci\/static\/run\.mjs --report "\$src\/report" > "\$src\/report\/static\.txt" 2>&1\n[^)]*\) &\nstatic=\$!$/m);
  assert.ok(at('rm -rf "$src/report/static"') < at('node $rt/ci/static/run.mjs --report'));
  assert.ok(at('static=$!') < at('"${vitest_bin[@]}" "${vitest_mode[@]}"'), 'the stage starts before Vitest, not after it');
  assert.ok(at('"${vitest_bin[@]}" "${vitest_mode[@]}"') < at('wait "$static"'));
  assert.ok(at('wait "$static"') < at('node $rt/ci/static/ratchet.mjs --report "$src/report" || true'));
  assert.ok(at('node $rt/ci/static/ratchet.mjs --report "$src/report" || true') < at('node $rt/ci/report.mjs "$src/report"'));
  assert.doesNotMatch(run, /STATIC_STATUS/, "the stage's exit status is no part of the verdict");

  const image = read(`${systemPrefix()}ci/test-runner.Dockerfile`);
  assert.match(image, /^ARG SEMGREP_VERSION=\d+\.\d+\.\d+$/m);
  assert.match(image, /^ARG SEMGREP_RULES_COMMIT=[0-9a-f]{40}$/m);
  assert.match(image, /^ARG OSV_SCANNER_VERSION=\d+\.\d+\.\d+$/m);
  assert.match(image, /^ARG OSV_SCANNER_SHA256_AMD64=[0-9a-f]{64}$/m);
  assert.match(image, /^ARG GITLEAKS_VERSION=\d+\.\d+\.\d+$/m);
  assert.match(image, /^ARG GITLEAKS_SHA256_AMD64=[0-9a-f]{64}$/m);
  assert.match(image, /semgrep==\$\{SEMGREP_VERSION\}/);
  assert.match(image, /^ARG CRAPPER_COMMIT=[0-9a-f]{40}$/m);
  assert.match(image, /^ARG MUTATOR_COMMIT=[0-9a-f]{40}$/m);
  assert.match(image, /"crapper @ git\+https:\/\/github\.com\/unclebob\/crapper@\$\{CRAPPER_COMMIT\}"/);
  assert.match(image, /"mutator @ git\+https:\/\/github\.com\/unclebob\/mutator@\$\{MUTATOR_COMMIT\}"/);
  assert.match(image, /^ENV TREE_SITTER_LANGUAGE_PACK_CACHE_DIR=\/opt\/unclebob\/grammars$/m);
  assert.match(image, /TREE_SITTER_LANGUAGE_PACK_MANIFEST_URL=http:\/\/127\.0\.0\.1:9 crapper --no-coverage/, 'the build fails when a parse would download a grammar');
  assert.equal(image.match(/sha256sum -c -/g)?.length, 3, "every downloaded binary, oras's (#2227) included, is checked against its checksum");
});

// protects: the product's app pins the npm tools exactly and its lockfile holds them; its docs index links the page
test("the product's own: the npm tools pinned in the app and the lockfile, the page in the index", { skip: notHeld(inApp('package.json'), 'pnpm-lock.yaml', 'docs/README.md') }, () => {
  assert.match(read('docs/README.md'), /\(designs\/static-analysis\.md\)/);
  const dev = JSON.parse(read(inApp('package.json'))).devDependencies;
  const lock = read('pnpm-lock.yaml');
  for (const name of ['eslint-plugin-sonarjs', 'knip', 'jscpd', 'dependency-cruiser']) {
    assert.match(dev[name] ?? '', /^\d+\.\d+\.\d+$/, `${name} is not pinned to one version in ${inApp('package.json')}`);
    assert.ok(lock.includes(`${name}@${dev[name]}`), `${name}@${dev[name]} is not in the lockfile`);
  }
});

test('#1588 a baseline folder that cannot be read fails the run, named', () => {
  const dir = scratch('rt-1588-folders-');
  const reportDir = path.join(dir, 'report');
  fs.mkdirSync(path.join(reportDir, 'static'), { recursive: true });
  const system = path.join(systemRoot(), 'ci/static/system-baseline');
  const gone = path.join(dir, 'baselines');
  const v = verdict({ reportDir, baselineDir: [gone, system] });
  assert.equal(v.verdict, 'FAILED');
  assert.equal(v.counts.invalid, 1);
  const row = v.tools.find((t) => t.state === 'invalid');
  assert.equal(row.tool, gone);
  assert.match(row.reason, /^the baseline folder .*baselines cannot be read \(ENOENT\): no tool whose baseline is there is run or judged, so the run fails$/);
  assert.ok(v.tools.some((t) => t.tool === 'rt-jscpd'), 'the readable folder is judged as before');
  assert.ok(logLines(v).some((l) => l.startsWith(`!! ${gone}: its baseline cannot be read, which fails the run: the baseline folder`)));
  fs.writeFileSync(gone, 'not a folder\n');
  assert.match(verdict({ reportDir, baselineDir: [gone, system] }).tools[0].reason, /cannot be read \(ENOTDIR\)/);
  assert.equal(verdict({ reportDir, baselineDir: [scratch('rt-1588-empty-'), system] }).verdict, 'NOT MEASURED');

  const ratchet = (env) => spawnSync(process.execPath, [RATCHET, '--report', reportDir], { cwd: root, encoding: 'utf8', env: { ...process.env, HOME: dir, RT_PRODUCT_FACTS: 'on', STATIC_CONTEXT: '', ...env } });
  const typo = ratchet({ RT_STATIC_BASELINES: '.rational/baselines' });
  assert.equal(typo.status, 1, typo.stdout + typo.stderr);
  assert.match(typo.stdout, /^!! \.rational\/baselines: its baseline cannot be read, which fails the run: the baseline folder \.rational\/baselines cannot be read \(ENOENT\)/m);
});

test("#1588 the product's committed baseline folder, every tool without a result: did not run, which fails nothing", { skip: notHeld('.rational/baseline') }, () => {
  const dir = scratch('rt-1588-committed-');
  const reportDir = path.join(dir, 'report');
  fs.mkdirSync(path.join(reportDir, 'static'), { recursive: true });
  const right = spawnSync(process.execPath, [RATCHET, '--report', reportDir], { cwd: root, encoding: 'utf8', env: { ...process.env, HOME: dir, RT_PRODUCT_FACTS: 'on', STATIC_CONTEXT: '', RT_STATIC_BASELINES: '.rational/baseline' } });
  assert.equal(right.status, 0, `${right.stdout}${right.stderr}`);
});
