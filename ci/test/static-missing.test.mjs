// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { renderReport, summarise, summaryLines } from '../report.mjs';
import { brief, logLines, missingOnly, verdict } from '../static/ratchet.mjs';
import { notInstalled, runStage } from '../static/run.mjs';
import { FROM_DIRS } from '../static/semgrep.mjs';

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

/** A scratch stage: `tools` is { name: { mode, adapter } }, each adapter's source written as it is. */
function stage(tools) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'static-missing-'));
  made.push(dir);
  const staticDir = path.join(dir, 'static');
  const baselineDir = path.join(staticDir, 'baseline');
  const reportDir = path.join(dir, 'report');
  fs.mkdirSync(baselineDir, { recursive: true });
  for (const [tool, { mode, adapter }] of Object.entries(tools)) {
    fs.writeFileSync(path.join(staticDir, `${tool}.mjs`), `${adapter}\nexport async function run() { return { version: '1', findings: [] }; }\n`);
    fs.writeFileSync(path.join(baselineDir, `${tool}.json`), `${JSON.stringify({ tool, mode, rules: {} }, null, 2)}\n`);
  }
  const run = (has) => runStage({ root: dir, staticDir, baselineDir, reportDir, appDir: '.', changed: null, log: () => {}, has });
  const judge = (missing, release = false) => verdict({ reportDir, baselineDir, release, missing });
  return { staticDir, baselineDir, reportDir, run, judge };
}

const NO_RULES = path.join(os.tmpdir(), 'rt-745-no-such-rules');
const TOOLS = {
  binary: { mode: 'report', adapter: "export const FROM_PATH = ['rt-745-scanner'];" },
  rules: { mode: 'enforce', adapter: `export const FROM_PATH = ['rt-745-here']; export const FROM_DIRS = () => [${JSON.stringify(NO_RULES)}];` },
  quiet: { mode: 'off', adapter: "export const FROM_PATH = ['rt-745-scanner'];" },
  present: { mode: 'enforce', adapter: "export const FROM_PATH = ['rt-745-here'];" },
  absent: { mode: 'enforce', adapter: "export const FROM_PATH = ['rt-745-scanner']; export const FROM_ROOT = ['.absent.yml'];" },
};
const has = (bin) => bin === 'rt-745-here';

test('#745 the stage names what is not installed: a command off the PATH, a folder not there', async () => {
  const s = stage(TOOLS);
  const by = Object.fromEntries((await s.run(has)).map((r) => [r.tool, r]));
  assert.deepEqual([by.binary.status, by.binary.reason, by.binary.notInstalled], ['did not run', 'not installed on this machine: rt-745-scanner', 'rt-745-scanner']);
  assert.deepEqual([by.rules.status, by.rules.notInstalled], ['did not run', NO_RULES]);
  assert.deepEqual([by.quiet.status, by.present.status], ['off', 'ok']);
  assert.deepEqual([by.absent.status, by.absent.reason], ['not applicable', 'the repository has no .absent.yml'], 'a tool that cannot apply is never "not installed"');
  assert.equal(await notInstalled('present', { staticDir: s.staticDir, has }), null);

  fs.writeFileSync(path.join(s.staticDir, 'broken.mjs'), "export const FROM_DIRS = ['/opt'];\nexport async function run() {}\n");
  await assert.rejects(notInstalled('broken', { staticDir: s.staticDir, has }), /FROM_DIRS to something that is not a function/);
  assert.deepEqual([FROM_DIRS({ RT_SEMGREP_RULES: '/x/rules' }), FROM_DIRS({})], [['/x/rules'], ['/opt/semgrep-rules']], "semgrep's rules folder is its FROM_DIRS");
});

test('#745 RT_STATIC_MISSING: warn says it, fail fails the run, an off tool says nothing', async () => {
  const s = stage(TOOLS);
  await s.run(has);
  const warned = s.judge('warn');
  assert.equal(warned.verdict, 'PASSED');
  assert.deepEqual(warned.tools.filter((t) => t.notInstalled).map((t) => [t.tool, t.failed]), [['binary', false], ['rules', false]]);
  const log = logLines(warned).join('\n');
  assert.match(log, /^== static analysis: PASSED: 2 did not run \(enforced: rules; 2 not installed on this machine\), 1 not applicable, 1 ran, 1 off$/m);
  assert.match(log, /^ {3}binary {5}report {3}not installed on this machine: rt-745-scanner \(a warning; RT_STATIC_MISSING=fail fails the run\)$/m);
  assert.doesNotMatch(log, /quiet.*installed/);
  const lines = summaryLines({ verdict: 'PASSED', tests: { passed: 1, total: 1, failed: 0 }, files: { failed: 0 }, lint: { errors: 0, warnings: 0 }, seconds: 1, staticAnalysis: brief(warned) });
  assert.ok(lines.includes('   STATIC binary not installed on this machine: rt-745-scanner (a warning; RT_STATIC_MISSING=fail fails the run)'), lines.join('\n'));
  assert.ok(lines.includes(`   STATIC rules not installed on this machine: ${NO_RULES} (a warning; RT_STATIC_MISSING=fail fails the run)`), lines.join('\n'));

  const failed = s.judge('fail');
  assert.equal(failed.verdict, 'FAILED');
  const binary = failed.tools.find((t) => t.tool === 'binary');
  assert.deepEqual([binary.failed, binary.reason], [true, 'not installed on this machine: rt-745-scanner, and RT_STATIC_MISSING=fail fails the run']);
  assert.ok(logLines(failed).includes(`!! binary did not run: ${binary.reason}`), logLines(failed).join('\n'));
  assert.equal(missingOnly({ verdict: 'FAILED', onlyStaticFailed: true, staticAnalysis: brief(failed) }), null, 'a second run installs nothing: the queue does not retry it');
  const summary = summarise(s.reportDir, green(s.reportDir), { baselineDir: s.baselineDir, changed: null, release: false });
  assert.equal(summary.verdict, 'PASSED', 'the system default is warn');
  assert.match(renderReport(summary), /<div class="tile bad"><div class="v">2 not installed on this machine<\/div>/);
});

test('#745 a release whose baseline enforces the tool holds under both values', async () => {
  const s = stage(TOOLS);
  await s.run(has);
  for (const missing of ['warn', 'fail']) {
    const release = s.judge(missing, true);
    const rules = release.tools.find((t) => t.tool === 'rules');
    assert.deepEqual([release.verdict, rules.failed], ['FAILED', true], missing);
    assert.match(rules.reason, /^not installed on this machine: .+, and a release into main does not open without every enforced tool's result$/);
  }
  assert.equal(s.judge('warn', true).tools.find((t) => t.tool === 'binary').failed, false, 'a report tool holds no release under warn');
});

/** A run whose every lane passed, in `dir`: its environment. */
function green(dir) {
  const vitest = { numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, startTime: 1000, testResults: [{ name: '/app/src/a.test.js', status: 'passed', startTime: 1000, endTime: 2000, assertionResults: [{ fullName: 'a', status: 'passed' }] }] };
  fs.writeFileSync(path.join(dir, 'vitest.json'), JSON.stringify(vitest));
  for (const name of ['lint', 'typecheck', 'reviewer', 'ci', 'services']) fs.writeFileSync(path.join(dir, `${name}.txt`), '');
  return { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', RUN_SECONDS: '1', RUN_BRANCH: 'feat/745', RUN_COMMIT: 'abc1234', RUN_DIR: '2026-11-09T00-00-00Z_feat-745_abc1234_0a1b2c' };
}

// protects: a survey reads every collector in report mode on any machine, so RT_STATIC_MISSING=fail never fails it
test('#823 C10 a survey under RT_STATIC_MISSING=fail: a missing tool is a warning, and the run passes', async () => {
  const s = stage({ binary: TOOLS.binary });
  await s.run(has);
  const was = process.env.RT_STATIC_MISSING;
  process.env.RT_STATIC_MISSING = 'fail';
  try {
    const judged = (env) => summarise(s.reportDir, env, { baselineDir: s.baselineDir, changed: null, release: false }).verdict;
    assert.deepEqual([judged(green(s.reportDir)), judged({ ...green(s.reportDir), RUN_SURVEY: '1' })], ['FAILED', 'PASSED']);
  } finally {
    if (was === undefined) delete process.env.RT_STATIC_MISSING;
    else process.env.RT_STATIC_MISSING = was;
  }
});
