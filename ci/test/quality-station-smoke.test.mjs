// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { RULE as CRAP } from '../static/crapper.mjs';
import { RULE as SURVIVED } from '../static/mutator.mjs';
import { runStage } from '../static/run.mjs';
import { brief, logLines, verdict, withoutPlaces } from '../static/ratchet.mjs';
import { renderReport, summarise } from '../report.mjs';
import { writeTestRun } from '../../quality/write-test-run.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, 'fixtures/static/station');
const STATIC = path.join(systemRoot(), 'ci/static');
const RUN = '2026-11-09T00-00-00Z_feat-748-station-smoke_abc1234_0a1b2c';
const RUN_TESTS = fs.readFileSync(path.join(systemRoot(), 'ci/run-tests.sh'), 'utf8').split('\n');
const onPath = (bin) => String(process.env.PATH ?? '').split(path.delimiter).some((d) => d && fs.existsSync(path.join(d, bin)));
const installed = onPath('crapper') && onPath('mutator');
const made = [];
const scratch = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

function coverageBuild(dir) {
  const from = RUN_TESTS.indexOf('system_lane() { # system_lane <name> <test dir>');
  const to = RUN_TESTS.indexOf('}', from);
  const move = RUN_TESTS.find((l) => l.startsWith('for file in "$src"/report/system-*.lcov'));
  assert.ok(from >= 0 && to > from && move);
  const code = [`src=${JSON.stringify(dir)}`, 'rt=.', 'mkdir -p "$src/report"', ...RUN_TESTS.slice(from, to + 1), 'system_lane reviewer $rt/cloud-reviewer/test', 'system_lane ci $rt/ci/test', move].join('\n');
  const r = spawnSync('bash', ['-c', code], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, VITEST_COVERAGE: '1' } });
  assert.equal(r.status, 0, r.stderr);
  for (const lane of ['reviewer', 'ci']) assert.equal(fs.readFileSync(path.join(dir, `report/${lane}.status`), 'utf8').trim(), '0', fs.readFileSync(path.join(dir, `report/${lane}.txt`), 'utf8'));
  return path.join(dir, 'report');
}

function standIns(tools) {
  const bin = scratch('rt-748-bin-');
  for (const tool of tools) {
    const log = path.join(bin, `${tool}.lcov`);
    fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(FIXTURE, 'stand-in.cjs'))} ${tool} ${JSON.stringify(log)} "$@"\n`, { mode: 0o755 });
  }
  return { bin, handed: (tool) => fs.readFileSync(path.join(bin, `${tool}.lcov`), 'utf8') };
}

async function ride(PATH) {
  const dir = scratch('rt-748-repo-');
  fs.cpSync(path.join(FIXTURE, 'repo'), dir, { recursive: true });
  fs.copyFileSync(path.join(systemRoot(), 'ci/v8-lcov.mjs'), path.join(dir, 'ci/v8-lcov.mjs'));
  const reportDir = coverageBuild(dir);
  fs.rmSync(path.join(dir, 'ci/v8-lcov.mjs'));
  const staticDir = scratch('rt-748-static-');
  const baselineDir = scratch('rt-748-baseline-');
  for (const tool of ['crapper', 'mutator']) {
    fs.symlinkSync(path.join(STATIC, `${tool}.mjs`), path.join(staticDir, `${tool}.mjs`));
    fs.writeFileSync(path.join(baselineDir, `${tool}.json`), JSON.stringify({ tool, mode: 'report', rules: {} }));
  }
  fs.copyFileSync(path.join(here, 'fixtures/static-standin.mjs'), path.join(staticDir, 'standin.mjs'));
  fs.writeFileSync(path.join(staticDir, 'standin.behaviour.json'), JSON.stringify({ version: '9.9.9', findings: [{ rule: 'complexity', file: 'lib/grade.mjs', line: 9 }, { rule: 'complexity', file: 'lib/grade.mjs', line: 1 }] }));
  fs.writeFileSync(path.join(baselineDir, 'standin.json'), JSON.stringify({ tool: 'standin', mode: 'enforce', rules: { complexity: 1 } }));

  const was = process.env.PATH;
  process.env.PATH = PATH;
  let first;
  let later;
  try {
    const stage = (afterTests) => runStage({ root: dir, staticDir, baselineDir, reportDir, appDir: '.', changed: null, afterTests, log: () => {} });
    first = await stage(false);
    later = Object.fromEntries((await stage(true)).map((r) => [r.tool, r]));
  } finally {
    process.env.PATH = was;
  }
  assert.deepEqual(first.map((r) => [r.tool, r.status]), [['standin', 'ok']]);

  fs.writeFileSync(path.join(reportDir, 'vitest.json'), JSON.stringify({ numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, startTime: 1000, testResults: [] }));
  for (const name of ['lint', 'typecheck', 'services']) fs.writeFileSync(path.join(reportDir, `${name}.txt`), '');
  const env = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', RUN_SECONDS: '1', RUN_DIR: RUN, RUN_BRANCH: 'feat/748-station-smoke', RUN_COMMIT: 'abc1234' };
  const summary = summarise(reportDir, env, { baselineDir, changed: null, release: false });
  fs.writeFileSync(path.join(reportDir, 'static-verdict.json'), JSON.stringify(withoutPlaces(summary.staticAnalysis)));
  fs.writeFileSync(path.join(reportDir, 'summary.json'), JSON.stringify({ ...summary, staticAnalysis: brief(summary.staticAnalysis) }));

  const box = scratch('rt-748-inbox-');
  const put = await writeTestRun({ report: reportDir, run: RUN, inbox: `folder:${box}` }, { token: 't', fetchImpl: async () => new Response('no network', { status: 503 }) });
  assert.equal(put.inbox?.ok, true, JSON.stringify(put));
  const [file] = fs.readdirSync(box).filter((f) => f.startsWith('test-run.'));
  const rows = JSON.parse(fs.readFileSync(path.join(box, file), 'utf8')).rows;
  const row = (tool, kind, rule) => rows.static_findings.find((r) => r.tool === tool && r.kind === kind && r.rule === rule);
  return { reportDir, baselineDir, later, summary, rows, row };
}

// protects: the path the train's cars build together: a coverage build's own LCOV read by crapper and mutator, their counts in the journal
test('#748 a coverage build to the journal, with stand-ins: the lanes’ LCOV, both passes, the report, the result file’s rows', async () => {
  const s = standIns(['crapper', 'mutator']);
  const { later, summary, rows, row } = await ride(`${s.bin}${path.delimiter}${process.env.PATH}`);
  for (const tool of ['crapper', 'mutator']) {
    const lcov = s.handed(tool);
    assert.match(lcov, /^SF:lib\/grade\.mjs$/m, tool);
    assert.match(lcov, /^DA:2,[1-9]\d*$/m, `${tool}: the ci lane covered isPositive`);
    assert.match(lcov, /^DA:6,[1-9]\d*$/m, `${tool}: the reviewer lane covered double`);
    assert.match(lcov, /^DA:10,0$/m, `${tool}: label stays uncovered`);
  }
  const { crapper, mutator } = later;
  assert.deepEqual([crapper.status, crapper.total, crapper.rules[CRAP].places, crapper.metrics], ['ok', 1, ['lib/grade.mjs'], { functions: 3, crap_over_10: 1, crap_over_30: 1, crap_max: 72, files: 2, files_uncovered: 0 }]);
  assert.deepEqual([mutator.status, mutator.metrics], ['ok', { files: 1, files_skipped: 0, sites: 10, killed: 2, survived: 1, uncovered: 7, caught: 2, unviable: 0, timed_out: 0, skipped: 0, failed: 0, sample: 'changed', complete: true, baseline: 'passed', score_pct: 66.7 }]);
  assert.deepEqual([mutator.rules[SURVIVED].places, mutator.rules[SURVIVED].descriptions], [['lib/grade.mjs:2'], [{ place: 'lib/grade.mjs:2', text: '> -> >= in isPositive' }]]);

  assert.equal(summary.verdict, 'FAILED', "the first pass's enforced finding above its baseline holds through the after-tests pass");
  assert.deepEqual(summary.staticAnalysis.tools.map((t) => [t.tool, t.state, t.failed]), [['crapper', 'ok', false], ['mutator', 'ok', false], ['standin', 'ok', true]]);
  const html = renderReport(summary);
  assert.match(html, new RegExp(CRAP));
  assert.match(html, /lib\/grade\.mjs:2: &gt; -&gt; &gt;= in isPositive/);

  assert.deepEqual(rows.test_runs.map((r) => [r.run_id, r.verdict]), [[RUN, 'FAILED']]);
  assert.deepEqual([row('crapper', 'rule', CRAP).count, row('crapper', 'metric', 'crap_over_30').value, row('crapper', 'metric', 'crap_max').value], [1, 1, 72]);
  assert.deepEqual([row('mutator', 'rule', SURVIVED).count, row('mutator', 'metric', 'score_pct').value, row('mutator', 'metric', 'survived').value], [1, 66.7, 1]);
  assert.deepEqual([row('standin', 'tool', '(tool)').failed, row('standin', 'rule', 'complexity').failed], [true, true]);
  assert.doesNotMatch(JSON.stringify(rows), /isPositive/, 'the journal holds counts, never a survivor’s words');
});

// protects: the same path with the pinned tools of the runner image, where their numbers are the tools' own
test('#748 the same path with the real crapper and mutator', { skip: !installed && 'crapper or mutator is not installed here (the runner image has both)' }, async () => {
  const { later, row } = await ride(String(process.env.PATH));
  const { crapper, mutator } = later;
  assert.deepEqual([crapper.status, crapper.rules[CRAP]?.places], ['ok', ['lib/grade.mjs']], crapper.reason);
  assert.ok(crapper.metrics.crap_over_30 >= 1 && crapper.metrics.crap_max > 30);
  assert.deepEqual([mutator.status, mutator.metrics.files, mutator.metrics.files_skipped], ['ok', 1, 0], mutator.reason);
  assert.ok(mutator.metrics.survived >= 1 && mutator.rules[SURVIVED].places.includes('lib/grade.mjs:2'));
  assert.equal(row('crapper', 'metric', 'crap_over_30').value, crapper.metrics.crap_over_30);
  assert.equal(row('mutator', 'metric', 'score_pct').value, mutator.metrics.score_pct);
});

// protects: a turned-on analyser missing on the machine said as RT_STATIC_MISSING's warning, never a quiet zero in the journal
test('#748 the same fixture with crapper off the PATH: did not run, the warning, the journal row says why', async () => {
  const s = standIns(['mutator']);
  fs.symlinkSync(process.execPath, path.join(s.bin, 'node'));
  const sh = String(process.env.PATH).split(path.delimiter).map((d) => path.join(d, 'sh')).find((f) => fs.existsSync(f));
  fs.symlinkSync(String(sh), path.join(s.bin, 'sh'));
  const without = String(process.env.PATH).split(path.delimiter).filter((d) => d && !fs.existsSync(path.join(d, 'crapper')));
  const { reportDir, baselineDir, later, row } = await ride([s.bin, ...without].join(path.delimiter));
  assert.deepEqual([later.crapper.status, later.crapper.notInstalled, later.mutator.status], ['did not run', 'crapper', 'ok']);
  const warned = verdict({ reportDir, baselineDir, missing: 'warn' });
  assert.equal(warned.tools.find((t) => t.tool === 'crapper').failed, false);
  assert.ok(logLines(warned).some((l) => /^ {3}crapper +report +not installed on this machine: crapper \(a warning; RT_STATIC_MISSING=fail fails the run\)$/.test(l)), logLines(warned).join('\n'));
  const tool = row('crapper', 'tool', '(tool)');
  assert.deepEqual([tool.status, tool.reason], ['did not run', 'not installed on this machine: crapper']);
  assert.equal(row('crapper', 'metric', 'crap_over_30'), undefined);
});
